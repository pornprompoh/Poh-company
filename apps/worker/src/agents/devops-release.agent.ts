import type { GitHubReleaseConfig } from '../config/env-loader.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import type { GitCommitLogEntry } from '../tools/git-manager.tool.js';
import {
  assertAgentToolAllowed,
  parseStructuredLlmJson,
  readNonEmptyString,
} from './tool-guard.js';

const RELEASE_CONTEXT_FILES = [
  'BRIEF.md',
  'SPEC.md',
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

    const userPrompt = [
      `Project: ${context.project.title} (branch: ${branchName})`,
      '',
      'Recent Commits:',
      commitsBlock || '(none)',
      '',
      'Context Reports:',
      contextBlock || '(none)',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "prTitle": "<concise conventional PR title>",',
      '  "prBody": "<structured markdown PR description summarizing features, commits, QA & Visual 1440px/390px results>",',
      '  "summary": "<concise 1-2 sentence release summary for project_messages>"',
      '}',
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
      const completion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        messages: [
          { role: 'system', content: agent.system_prompt },
          { role: 'user', content: userPrompt },
        ],
        jsonMode: true,
        temperature: 0.2,
        maxTokens: 1_200,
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
      if (parsed !== null) {
        prTitle = readNonEmptyString(parsed, 'prTitle') ?? prTitle;
        prBody = readNonEmptyString(parsed, 'prBody') ?? prBody;
        llmSummary = readNonEmptyString(parsed, 'summary');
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

    // 3. Push & Open/Update GitHub PR if target repo + token are configured
    const { token, targetOwner, targetRepo, baseBranch } = this.githubConfig;
    const canPublishRemote =
      githubPrTool.isConfigured() &&
      targetOwner !== undefined &&
      targetOwner.length > 0 &&
      targetRepo !== undefined &&
      targetRepo.length > 0;

    if (canPublishRemote) {
      if (token !== undefined && token.length > 0) {
        const remoteUrl = `https://github.com/${targetOwner}/${targetRepo}.git`;
        await gitManagerTool.pushBranch({
          projectRoot: context.sandbox.projectRoot,
          branchName,
          baseBranch,
          remoteUrl,
          token,
        });
      }

      const prResult = await githubPrTool.openOrUpdatePullRequest({
        owner: targetOwner,
        repo: targetRepo,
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
        `- Mode: **Published to GitHub**`,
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
        note: `branch=${prResult.branchName} pr=#${prResult.prNumber} action=${prResult.action} url=${prResult.prUrl}`,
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

    // 4. Local-only / Dry-run mode when GITHUB_TOKEN or target repo is not configured
    const localReport = [
      '# Release Report (Local Git Only)',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: **Local-only Dry Run** (GitHub push/PR skipped because GITHUB_TOKEN / GITHUB_TARGET_OWNER / GITHUB_TARGET_REPO are not all configured)`,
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
      note: `branch=${branchName} commits=${commitLog.length} (remote push skipped: GitHub config incomplete)`,
    });

    return {
      decision: 'done',
      projectStatusUpdate: 'done',
      summary: `DevOps finalized local branch "${branchName}" (${commitLog.length} commit(s)). Skipped remote PR push (configure GITHUB_TOKEN, GITHUB_TARGET_OWNER, GITHUB_TARGET_REPO to auto-open PRs).`,
      stepStatus: 'completed',
    };
  }
}
