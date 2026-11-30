import type { GitHubReleaseConfig } from '../config/env-loader.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import type { GitCommitLogEntry } from '../tools/git-manager.tool.js';
import { buildSafeRepoName } from '../tools/github-pr.tool.js';
import {
  parsePrerequisiteBlockedStatus,
  resolveBlockedGateStepResult,
} from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  assertAgentToolAllowed,
  containsUnexpectedCjk,
  formatLatestOwnerRequestBlock,
  parseStructuredLlmJson,
  readNonEmptyString,
} from './tool-guard.js';

const RELEASE_CONTEXT_FILES = [
  'BRIEF.md',
  'SPEC.md',
  'ARCHITECTURE.md',
  'FRONTEND_HANDOFF.md',
  'BACKEND_HANDOFF.md',
  'QA_REPORT.md',
  'VISUAL_REPORT.md',
] as const;

export interface DevOpsReleaseAgentOptions {
  readonly githubConfig?: GitHubReleaseConfig;
}

function buildFallbackPrBody(options: {
  readonly projectTitle: string;
  readonly branchName: string;
  readonly commits: readonly GitCommitLogEntry[];
  readonly qaReport?: string;
  readonly visualReport?: string;
}): string {
  const commitLines =
    options.commits.length > 0
      ? options.commits
          .slice(0, 10)
          .map((c) => `- \`${c.hash.slice(0, 7)}\` ${c.message}`)
          .join('\n')
      : '- Initial automated project commits';

  return [
    `## Summary`,
    `Automated release for **${options.projectTitle}** on branch \`${options.branchName}\`.`,
    '',
    '## Commits',
    commitLines,
    '',
    '## QA Verification',
    options.qaReport !== undefined
      ? options.qaReport.slice(0, 800)
      : '_See QA_REPORT.md in workspace._',
    '',
    '## Visual Review (1440px / 390px)',
    options.visualReport !== undefined
      ? options.visualReport.slice(0, 800)
      : '_See VISUAL_REPORT.md in workspace._',
    '',
  ].join('\n');
}

export class DevOpsReleaseAgent implements AgentStepHandler {
  private readonly githubConfig: GitHubReleaseConfig;

  public constructor(options: DevOpsReleaseAgentOptions = {}) {
    this.githubConfig = options.githubConfig ?? {
      repoMode: 'single_repo',
      repoPrefix: 'poh-ai-',
      newRepoPrivate: true,
      baseBranch: 'main',
      authorName: 'Poh-company AI',
      authorEmail: 'ai-worker@poh-company.local',
    };
  }

  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'git_manager', context.roleKey);
    assertAgentToolAllowed(context.agent, 'github_pr', context.roleKey);

    if (context.gitManagerTool === undefined || context.githubPrTool === undefined) {
      throw new Error(
        'DevOpsReleaseAgent requires gitManagerTool and githubPrTool in AgentStepContext.',
      );
    }

    const agent = context.agent!;
    const gitManagerTool = context.gitManagerTool;
    const githubPrTool = context.githubPrTool;

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      RELEASE_CONTEXT_FILES,
      3_000,
    );

    // 1. Ensure isolated repo + working branch + final local commit
    const finalCommit = await gitManagerTool.autoCommitStep({
      projectRoot: context.sandbox.projectRoot,
      companySlug: context.company.slug,
      projectSlug: context.project.slug,
      existingBranchName: context.project.branch_name,
      message: `chore(devops-release): finalize ${context.project.slug} for release`,
    });

    const branchName = finalCommit.branchName;
    await context.updateProjectRelease?.({ branchName });

    const commitLog = await gitManagerTool.getCommitLog(context.sandbox.projectRoot, 15);

    // 2. Draft PR Title & Body via LLM (with deterministic fallback)
    const contextBlock = Object.entries(mdContext)
      .map(([name, content]) => `### ${name}\n${content}`)
      .join('\n\n');

    const commitsBlock = commitLog
      .map((c) => `- ${c.hash.slice(0, 7)} ${c.message}`)
      .join('\n');

    const repoMapSection =
      context.repoMap !== undefined && context.repoMap.trim().length > 0
        ? `\n### Compact Repo Map\n${context.repoMap}\n`
        : '';

    const userPrompt = [
      formatLatestOwnerRequestBlock(
        context.project.prompt,
        'Summarize ONLY verified work present in Recent Commits, FRONTEND_HANDOFF.md, BACKEND_HANDOFF.md, QA_REPORT.md, and VISUAL_REPORT.md. NEVER claim unimplemented features from the prompt or old reports were added if commits/handoffs show no matching change.',
      ),
      '',
      `Project: ${context.project.title} (branch: ${branchName})`,
      `Final Step Commit: committed=${String(finalCommit.committed)}, filesChanged=${finalCommit.filesChanged}`,
      '',
      'Recent Commits:',
      commitsBlock || '(none)',
      '',
      'Context Reports:',
      contextBlock || '(none)',
      repoMapSection,
      context.roleSkills !== undefined && context.roleSkills.length > 0
        ? `\n${context.roleSkills}\n`
        : '',
      context.lessonsLearned !== undefined && context.lessonsLearned.length > 0
        ? `\n${context.lessonsLearned}\n`
        : '',
      context.goldenExample !== undefined &&
      context.goldenExample.length > 0 &&
      context.retryDecision === undefined
        ? `\n${context.goldenExample}\n`
        : '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "prTitle": "<concise Conventional Commit PR title>",',
      '  "prBody": "<structured markdown PR description with: 1. Feature Summary, 2. API Endpoints, 3. Database Migrations, 4. QA Verification, 5. Visual Review (1440px/390px), 6. Local Run Commands>",',
      '  "summary": "<concise 1-2 sentence release summary for project_messages>"',
      '}',
      'If QA/Visual did not PASS, SPEC.md/ARCHITECTURE.md are missing, or leaked secrets exist, output ONLY STATUS: BLOCKED with MISSING_PREREQUISITES, REQUIRED_UPSTREAM_ROLE, and REASON.',
    ].join('\n');

    let prTitle = `feat(${context.project.slug}): ${context.project.title}`;
    let prBody = buildFallbackPrBody({
      projectTitle: context.project.title,
      branchName,
      commits: commitLog,
      qaReport: mdContext['QA_REPORT.md'],
      visualReport: mdContext['VISUAL_REPORT.md'],
    });
    let llmSummary: string | undefined;

    try {
      const mastery = ROLE_MASTERY_PROFILES.devops_release;
      const completion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        messages: [
          {
            role: 'system',
            content: composeSpecialistSystemPrompt('devops_release', agent.system_prompt),
          },
          { role: 'user', content: userPrompt },
        ],
        jsonMode: true,
        temperature: mastery.temperature,
        maxTokens: mastery.maxTokens,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'devops_pr_draft',
        model: {
          provider: completion.provider,
          requestedModel: completion.requestedModel,
          actualModel: completion.actualModel,
          usedFallback: completion.usedFallback,
          ...(completion.fallbackReason !== undefined
            ? { fallbackReason: completion.fallbackReason }
            : {}),
          durationMs: completion.durationMs,
        },
        rawOutput: completion.content,
      });

      const parsed = parseStructuredLlmJson(completion.content);
      const blockedStatus = parsePrerequisiteBlockedStatus(completion.content, parsed);
      if (blockedStatus !== null) {
        return resolveBlockedGateStepResult(context, blockedStatus);
      }
      if (parsed !== null) {
        const candidateTitle = readNonEmptyString(parsed, 'prTitle');
        const candidateBody = readNonEmptyString(parsed, 'prBody');
        const candidateSummary = readNonEmptyString(parsed, 'summary');
        if (candidateTitle !== undefined && !containsUnexpectedCjk(candidateTitle, context.project.prompt)) {
          prTitle = candidateTitle;
        }
        if (candidateBody !== undefined && !containsUnexpectedCjk(candidateBody, context.project.prompt)) {
          prBody = candidateBody;
        }
        if (candidateSummary !== undefined && !containsUnexpectedCjk(candidateSummary, context.project.prompt)) {
          llmSummary = candidateSummary;
        }
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'devops_pr_draft_fallback',
        note: `Using deterministic PR template (${reason}).`,
      });
    }

    // 3. Publish via Hybrid Mode (per-project override takes priority over .env default)
    const {
      token,
      repoMode: envRepoMode,
      repoPrefix,
      newRepoPrivate,
      targetOwner: envTargetOwner,
      targetRepo: envTargetRepo,
      baseBranch,
    } = this.githubConfig;

    const repoMode = context.project.github_repo_mode ?? envRepoMode;
    const rawProjectTargetRepo = context.project.github_target_repo?.trim();
    let targetOwner = envTargetOwner;
    let targetRepo = envTargetRepo;

    if (rawProjectTargetRepo !== undefined && rawProjectTargetRepo.length > 0) {
      const cleaned = rawProjectTargetRepo
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\.git$/i, '')
        .replace(/^\/+|\/+$/g, '');
      const parts = cleaned.split('/').filter((segment) => segment.length > 0);
      if (parts.length >= 2 && parts[0] !== undefined && parts[1] !== undefined) {
        targetOwner = parts[0];
        targetRepo = parts[1];
      } else if (parts[0] !== undefined) {
        targetRepo = parts[0];
      }
    }

    const hasGithubAuth = githubPrTool.isConfigured();

    if (hasGithubAuth && repoMode === 'auto_create') {
      const repoName = buildSafeRepoName(context.project.slug, repoPrefix);
      const repoResult = await githubPrTool.ensureRepositoryExists({
        ...(targetOwner !== undefined ? { owner: targetOwner } : {}),
        repoName,
        isPrivate: newRepoPrivate,
        description: context.project.title,
      });

      if (token !== undefined && token.length > 0) {
        if (
          repoResult.created &&
          (await gitManagerTool.hasLocalBranch(context.sandbox.projectRoot, baseBranch))
        ) {
          await gitManagerTool.pushBranch({
            projectRoot: context.sandbox.projectRoot,
            branchName: baseBranch,
            baseBranch,
            remoteUrl: repoResult.cloneUrl,
            token,
            allowProtectedBranch: true,
          });
        }

        await gitManagerTool.pushBranch({
          projectRoot: context.sandbox.projectRoot,
          branchName,
          baseBranch,
          remoteUrl: repoResult.cloneUrl,
          token,
        });
      }

      const prResult = await githubPrTool.openOrUpdatePullRequest({
        owner: repoResult.owner,
        repo: repoResult.repo,
        headBranch: branchName,
        baseBranch,
        title: prTitle,
        body: prBody,
      });

      await context.updateProjectRelease?.({
        branchName: prResult.branchName,
        prUrl: prResult.prUrl,
      });

      const visibility = repoResult.isPrivate ? 'private' : 'public';
      const releaseReport = [
        '# Release Report',
        '',
        `- Project: ${context.project.title}`,
        `- Mode: **auto_create** (${repoResult.created ? 'new repository created' : 'existing repository reused'})`,
        `- Visibility: \`${visibility}\``,
        `- Repository: ${repoResult.htmlUrl}`,
        `- Branch: \`${prResult.branchName}\``,
        `- Base Branch: \`${baseBranch}\``,
        `- Pull Request (#${prResult.prNumber}, ${prResult.action}): ${prResult.prUrl}`,
        `- Commits in Branch: ${commitLog.length}`,
        '',
        '## PR Description',
        prBody,
        '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'RELEASE_REPORT.md',
        releaseReport,
      );

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'devops_release_pr_published',
        note: `mode=auto_create repo=${repoResult.owner}/${repoResult.repo} created=${String(repoResult.created)} visibility=${visibility} branch=${prResult.branchName} pr=#${prResult.prNumber} action=${prResult.action} url=${prResult.prUrl}`,
      });

      const summary =
        llmSummary ??
        `DevOps ${prResult.action} PR #${prResult.prNumber} in ${visibility} repo "${repoResult.owner}/${repoResult.repo}" on branch "${prResult.branchName}": ${prResult.prUrl}`;

      return {
        decision: 'done',
        projectStatusUpdate: 'done',
        summary,
        stepStatus: 'completed',
      };
    }

    if (
      hasGithubAuth &&
      repoMode === 'single_repo' &&
      targetRepo !== undefined &&
      targetRepo.length > 0
    ) {
      const resolvedTargetRepo = targetRepo;
      const resolvedOwner = await githubPrTool.resolveOwner(targetOwner);
      const remoteUrl = `https://github.com/${resolvedOwner}/${resolvedTargetRepo}.git`;
      const repoHtmlUrl = `https://github.com/${resolvedOwner}/${resolvedTargetRepo}`;

      if (token !== undefined && token.length > 0) {
        await gitManagerTool.pushBranch({
          projectRoot: context.sandbox.projectRoot,
          branchName,
          baseBranch,
          remoteUrl,
          token,
        });
      }

      const prResult = await githubPrTool.openOrUpdatePullRequest({
        owner: resolvedOwner,
        repo: resolvedTargetRepo,
        headBranch: branchName,
        baseBranch,
        title: prTitle,
        body: prBody,
      });

      await context.updateProjectRelease?.({
        branchName: prResult.branchName,
        prUrl: prResult.prUrl,
      });

      const releaseReport = [
        '# Release Report',
        '',
        `- Project: ${context.project.title}`,
        `- Mode: **single_repo**`,
        `- Repository: ${repoHtmlUrl}`,
        `- Branch: \`${prResult.branchName}\``,
        `- Base Branch: \`${baseBranch}\``,
        `- Pull Request (#${prResult.prNumber}, ${prResult.action}): ${prResult.prUrl}`,
        `- Commits in Branch: ${commitLog.length}`,
        '',
        '## PR Description',
        prBody,
        '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'RELEASE_REPORT.md',
        releaseReport,
      );

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'devops_release_pr_published',
        note: `mode=single_repo repo=${resolvedOwner}/${targetRepo} branch=${prResult.branchName} pr=#${prResult.prNumber} action=${prResult.action} url=${prResult.prUrl}`,
      });

      const summary =
        llmSummary ??
        `DevOps ${prResult.action} PR #${prResult.prNumber} on branch "${prResult.branchName}": ${prResult.prUrl}`;

      return {
        decision: 'done',
        projectStatusUpdate: 'done',
        summary,
        stepStatus: 'completed',
      };
    }

    // 4. Local-only / Dry-run mode when GITHUB_TOKEN or single_repo target is not configured
    const missingHint =
      !hasGithubAuth
        ? 'GITHUB_TOKEN is not configured'
        : 'GITHUB_TARGET_REPO is required when GITHUB_REPO_MODE=single_repo';
    const localReport = [
      '# Release Report (Local Git Only)',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: **Local-only Dry Run** (GitHub push/PR skipped because ${missingHint})`,
      `- Local Branch: \`${branchName}\``,
      `- Commits in Branch: ${commitLog.length}`,
      '',
      `## Draft PR Title`,
      prTitle,
      '',
      '## Draft PR Description',
      prBody,
      '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'RELEASE_REPORT.md',
      localReport,
    );

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: 'devops_release_local_only',
      note: `branch=${branchName} commits=${commitLog.length} (remote push skipped: ${missingHint})`,
    });

    return {
      decision: 'done',
      projectStatusUpdate: 'done',
      summary: `DevOps finalized local branch "${branchName}" (${commitLog.length} commit(s)). Skipped remote PR push (${missingHint}).`,
      stepStatus: 'completed',
    };
  }
}
