import { assembleBudgetedContext } from '../context/context-budget-guard.js';
import { buildRepoMap } from '../context/repo-map-builder.js';
import { buildCompactContractContext } from '../contracts/contract-loader.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import { runDevSelfCorrectionLoop } from '../orchestrator/dev-self-correction-loop.js';
import { patchFileInSandbox } from '../tools/patch-file-tool.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';
import { FileOwnershipError } from '../workspace/file-ownership-guard.js';
import {
  parsePrerequisiteBlockedStatus,
  resolveBlockedGateStepResult,
} from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  MAX_INTERNAL_SELF_HEAL_ATTEMPTS,
  buildTargetedDiagnosticHint,
  listWorkspaceTreeSummary,
  normalizeErrorFingerprint,
  summarizeCommandFailure,
} from './self-heal-helper.js';
import {
  SURGICAL_EDIT_PROMPT_GUIDANCE,
  assertAgentToolAllowed,
  assertDerivedToolAllowed,
  buildZeroWriteRecoveryPrompt,
  formatLatestOwnerRequestBlock,
  isRecord,
  parseStructuredCodePatch,
  parseStructuredLlmJson,
  sanitizeAgentTextAgainstChinese,
} from './tool-guard.js';

type ParsedCodePatch = NonNullable<ReturnType<typeof parseStructuredCodePatch>>;

const DESIGN_OR_REWRITE_PROMPT_PATTERN =
  /(?:ออกแบบ.*ใหม่|สร้าง.*ใหม่|เวอร์ชันเดิม|กลับไป|ยกเลิก|เอา.*ออก|เพิ่ม|เปลี่ยน|แก้ไขข้อความ|redesign|rebuild|restore|revert|card|กล่อง|ปุ่ม|ข้อความ|สีชมพู|พาสเทล)/i;
const EXPLICIT_VERIFY_ONLY_PATTERN =
  /(?:แค่ตรวจ|ไม่ต้องแก้โค้ด|verify\s+only|audit\s+only|check\s+only)/i;

const FRONTEND_CONTEXT_MARKDOWN = [
  'BRIEF.md',
  'SPEC.md',
  'TASKS.md',
  'ARCHITECTURE.md',
  'DESIGN.md',
  'BACKEND_HANDOFF.md',
  'QA_REPORT.md',
  'VISUAL_REPORT.md',
] as const;

const MAX_EXISTING_FILES = 8;
const MAX_EXISTING_FILE_CHARS = 4_000;
const FRONTEND_FILE_PATTERN = /\.(html|css|scss|js|jsx|ts|tsx|json|mjs|cjs|vue|svelte)$/i;

async function readExistingFrontendFiles(
  context: AgentStepContext,
): Promise<Record<string, string>> {
  const allFiles = await context.sandbox.listFiles();
  const candidates = allFiles
    .filter(
      (filePath) =>
        !filePath.startsWith(`${AGENTS_ROOT_DIR}/`) &&
        FRONTEND_FILE_PATTERN.test(filePath) &&
        !filePath.toLowerCase().endsWith('lock.json') &&
        !filePath.toLowerCase().startsWith('server/') &&
        !filePath.toLowerCase().startsWith('backend/'),
    )
    .slice(0, MAX_EXISTING_FILES);

  const snapshot: Record<string, string> = {};
  for (const filePath of candidates) {
    const content = await context.sandbox.readFile(filePath);
    snapshot[filePath] =
      content.length > MAX_EXISTING_FILE_CHARS
        ? `${content.slice(0, MAX_EXISTING_FILE_CHARS)}\n/* ...truncated */`
        : content;
  }
  return snapshot;
}

async function hasPackageBuildScript(context: AgentStepContext): Promise<boolean> {
  if (!(await context.sandbox.exists('package.json'))) {
    return false;
  }
  try {
    const raw = await context.sandbox.readFile('package.json');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
      return false;
    }
    return typeof parsed.scripts.build === 'string' && parsed.scripts.build.trim().length > 0;
  } catch {
    return false;
  }
}

async function readFilesForFrontendRepair(
  context: AgentStepContext,
  candidatePaths: readonly string[],
): Promise<string> {
  const uniquePaths = Array.from(new Set(candidatePaths)).slice(0, MAX_EXISTING_FILES);
  const blocks: string[] = [];
  for (const filePath of uniquePaths) {
    if (await context.sandbox.exists(filePath)) {
      const content = await context.sandbox.readFile(filePath);
      const clipped =
        content.length > MAX_EXISTING_FILE_CHARS
          ? `${content.slice(0, MAX_EXISTING_FILE_CHARS)}\n/* ...truncated */`
          : content;
      blocks.push(`### CURRENT FILE: ${filePath}\n\`\`\`\n${clipped}\n\`\`\``);
    }
  }
  return blocks.join('\n\n');
}

async function runFrontendBuildSafely(
  context: AgentStepContext,
  patch: ParsedCodePatch | null,
): Promise<{ readonly result: TerminalCommandResult | null; readonly errorMessage: string | null }> {
  const shouldRunBuild =
    patch?.buildCommand !== undefined || (await hasPackageBuildScript(context));
  if (!shouldRunBuild) {
    return { result: null, errorMessage: null };
  }

  assertAgentToolAllowed(context.agent, 'run_build', context.roleKey);
  try {
    const result =
      patch?.buildCommand !== undefined
        ? await context.terminalWhitelist.runCommand({
            command: patch.buildCommand.command,
            args: patch.buildCommand.args,
          })
        : await context.terminalWhitelist.runBuild();
    return { result, errorMessage: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { result: null, errorMessage: message };
  }
}

async function preserveExistingBackendScripts(
  context: AgentStepContext,
  nextPackageJsonRaw: string,
): Promise<string> {
  if (!(await context.sandbox.exists('package.json'))) {
    return nextPackageJsonRaw;
  }
  try {
    const existingParsed: unknown = JSON.parse(await context.sandbox.readFile('package.json'));
    const nextParsed: unknown = JSON.parse(nextPackageJsonRaw);
    if (!isRecord(existingParsed) || !isRecord(nextParsed)) {
      return nextPackageJsonRaw;
    }

    const existingScripts = isRecord(existingParsed.scripts) ? existingParsed.scripts : {};
    const nextScripts: Record<string, unknown> = isRecord(nextParsed.scripts)
      ? { ...nextParsed.scripts }
      : {};
    let changed = false;

    for (const key of ['start', 'dev', 'test'] as const) {
      const existingVal = existingScripts[key];
      const nextVal = nextScripts[key];
      if (
        typeof existingVal === 'string' &&
        existingVal.trim().length > 0 &&
        (typeof nextVal !== 'string' || nextVal.trim().length === 0)
      ) {
        nextScripts[key] = existingVal;
        changed = true;
      }
    }

    const merged: Record<string, unknown> = { ...nextParsed, scripts: nextScripts };
    if (
      typeof existingParsed.type === 'string' &&
      existingParsed.type.trim().length > 0 &&
      typeof nextParsed.type !== 'string'
    ) {
      merged.type = existingParsed.type;
      changed = true;
    }

    return changed ? `${JSON.stringify(merged, null, 2)}\n` : nextPackageJsonRaw;
  } catch {
    return nextPackageJsonRaw;
  }
}

export class FrontendDevAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    const agent = context.agent!;

    const retryDecision = context.retryDecision;
    const isFreshRevisionNoRetry = context.project.retry_count === 0 && retryDecision === undefined;
    const isRedesignOrFeatureRevision =
      retryDecision === undefined &&
      DESIGN_OR_REWRITE_PROMPT_PATTERN.test(context.project.prompt);
    const explicitVerifyOnly = EXPLICIT_VERIFY_ONLY_PATTERN.test(context.project.prompt);
    const suppressGeneralSkills = retryDecision?.suppressGeneralSkills ?? false;
    const includeStyleSpecs = !suppressGeneralSkills || (retryDecision?.allowLayoutStyleSkills ?? false);

    const contextFilesToRead = FRONTEND_CONTEXT_MARKDOWN.filter((fileName) => {
      if (!includeStyleSpecs && fileName === 'DESIGN.md') {
        return false;
      }
      if (isFreshRevisionNoRetry && (fileName === 'QA_REPORT.md' || fileName === 'VISUAL_REPORT.md')) {
        return false;
      }
      return true;
    });

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      contextFilesToRead,
    );
    const workspaceTree = await listWorkspaceTreeSummary(context.sandbox);
    const repoMapMarkdown = context.repoMap ?? (await buildRepoMap(context.sandbox)).markdown;
    const contractContext = includeStyleSpecs
      ? (context.contractContext ??
        (await buildCompactContractContext(context.sandbox, context.roleKey)))
      : '';
    const existingFiles = await readExistingFrontendFiles(context);

    const isFixOrRevision =
      retryDecision !== undefined ||
      mdContext['QA_REPORT.md'] !== undefined ||
      mdContext['VISUAL_REPORT.md'] !== undefined ||
      (mdContext['BRIEF.md']?.includes('## Revision Request') ?? false) ||
      (mdContext['BRIEF.md']?.includes('## Active Owner Order') ?? false) ||
      Object.keys(existingFiles).length > 0;

    const suppressSkillsAndLessonsForRedesign =
      suppressGeneralSkills || (isFreshRevisionNoRetry && isFixOrRevision && isRedesignOrFeatureRevision);

    const mdBlock = Object.entries(mdContext)
      .map(([name, content]) => `### ${name}\n${content}`)
      .join('\n\n');

    const existingBlock = Object.entries(existingFiles)
      .map(([name, content]) => `### EXISTING FILE: ${name}\n\`\`\`\n${content}\n\`\`\``)
      .join('\n\n');

    const targetProvider = context.modelRouter.resolveModelAlias(agent.primary_model);
    const budgetedContext = assembleBudgetedContext({
      taskAndErrors: [
        ...(retryDecision !== undefined ? [retryDecision.focusedRetryPrompt, ''] : []),
        formatLatestOwnerRequestBlock(
          context.project.prompt,
          retryDecision !== undefined
            ? 'Fix ONLY the blocking errors listed above while preserving this Latest Owner Request.'
            : isFixOrRevision
              ? 'Implement this exact Latest Owner Request completely. Treat any older QA/Visual PASS reports in context as historical only.'
              : 'Implement this Latest Owner Request completely.',
        ),
        '',
        `Project: ${context.project.title}`,
        `Mode: ${
          retryDecision !== undefined
            ? `FOCUSED RETRY (Attempt ${retryDecision.sameErrorCount} — fix ONLY blocking errors)`
            : isRedesignOrFeatureRevision
              ? 'REDESIGN / FEATURE REVISION (output COMPLETE updated files in "files")'
              : isFixOrRevision
                ? 'FIX / REVISION (patch existing files cleanly)'
                : 'INITIAL IMPLEMENTATION'
        }`,
        '',
        'Workspace File Tree:',
        workspaceTree.treeText,
        '',
        'Context Documents:',
        mdBlock || '(no markdown docs yet)',
        existingBlock.length > 0 ? `\nExisting Workspace Files:\n${existingBlock}` : '',
      ].join('\n'),
      contracts:
        contractContext.length > 0
          ? `Machine-Readable Contracts (STRICT COMPLIANCE):\n${contractContext}`
          : '',
      repoMap: `Compact Repo Map (Files & Real Exports):\n${repoMapMarkdown}`,
      lessons: suppressSkillsAndLessonsForRedesign ? '' : (context.lessonsLearned ?? ''),
      skills: suppressSkillsAndLessonsForRedesign ? '' : (context.roleSkills ?? ''),
      goldenExample:
        retryDecision !== undefined || suppressSkillsAndLessonsForRedesign
          ? ''
          : (context.goldenExample ?? ''),
      ...(targetProvider.kind === 'llm' ? { targetProvider: targetProvider.provider } : {}),
    });
    if (budgetedContext.trimmedSections.length > 0) {
      console.info(
        `[context-guard] frontend_dev trimmed [${budgetedContext.trimmedSections.join(', ')}] (${budgetedContext.estimatedTokens} estTokens)`,
      );
    }

    const editStrategyRule =
      isFixOrRevision && isRedesignOrFeatureRevision
        ? '4. Full-File Revision Rule: Output COMPLETE updated file contents in "files" (leave "patches": [] empty) so HTML/CSS syntax is 100% valid and directly fulfills the Latest Owner Request (never reply with only a small font-size/media-query tweak).'
        : `4. ${SURGICAL_EDIT_PROMPT_GUIDANCE}`;

    const userPrompt = [
      budgetedContext.assembledContext,
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "summary": "<concise 1-2 sentence English or Thai summary of UI changes (NEVER Chinese)>",',
      '  "patches": [{ "path": "relative/existing-file.js", "search": "<exact lines to replace>", "replace": "<updated lines>" }],',
      '  "files": [{ "path": "public/index.html", "content": "<full file contents>" }],',
      '  "buildCommand": { "command": "pnpm", "args": ["run", "build"] },',
      '  "notes": "<short implementation notes for QA>"',
      '}',
      'Rules:',
      '1. Follow DESIGN.md tokens and responsive rules for BOTH 1440px and 390px (zero horizontal overflow on 390px, include loading/empty/error states). Keep 1 file = 1 responsibility. No any.',
      '2. STRICT API CONTRACT RULE: Match the exact Route Path, HTTP Method, and JSON field names specified in ARCHITECTURE.md and BACKEND_HANDOFF.md. Always call relative API URLs ("/api/...") when served from the same server.',
      '3. ZERO-DEPENDENCY RULE: Use Pure HTML5, CSS3, and Vanilla JS in `public/` (`public/index.html`, `public/styles.css`, `public/app.js`). NEVER create `.jsx`/`.tsx` React files, Vite configs, or browser ES `import` statements for React/third-party packages unless `package.json` actually declares `react` in dependencies, and NEVER wipe existing `start`/`test` scripts from `package.json` (never use Unix-only cp -r, mkdir -p, or rm -rf).',
      editStrategyRule,
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.frontend_dev;
    const specialistSystemPrompt = composeSpecialistSystemPrompt(
      'frontend_dev',
      agent.system_prompt,
    );
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      roleKey: context.roleKey,
      executionPurpose: retryDecision?.shouldEscalateModel ? 'escalate_retry' : 'coding',
      messages: [
        { role: 'system', content: specialistSystemPrompt },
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
      event: 'frontend_dev_generation',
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
      rawPrompt: userPrompt,
      rawOutput: completion.content,
    });

    const rawParsedJson = parseStructuredLlmJson(completion.content);
    const blockedStatus = parsePrerequisiteBlockedStatus(completion.content, rawParsedJson);
    if (blockedStatus !== null) {
      return resolveBlockedGateStepResult(context, blockedStatus);
    }

    let activePatch = parseStructuredCodePatch(completion.content);
    const writtenFilesSet = new Set<string>();
    const patchFailures: string[] = [];

    const applyPatchFiles = async (patchToApply: ParsedCodePatch | null): Promise<string[]> => {
      if (patchToApply === null) {
        return [];
      }
      const touchedThisPass: string[] = [];

      if (patchToApply.patches !== undefined && patchToApply.patches.length > 0) {
        assertDerivedToolAllowed(context.agent, 'patch_file', context.roleKey);
        for (const patchOp of patchToApply.patches) {
          const patchRes = await patchFileInSandbox(context.sandbox, {
            ...patchOp,
            roleKey: context.roleKey,
          });
          if (patchRes.ok) {
            writtenFilesSet.add(patchRes.path);
            touchedThisPass.push(patchRes.path);
          } else {
            patchFailures.push(`${patchOp.path}: ${patchRes.message}`);
            await context.hybridContext.writeRawLog(context.sandbox, {
              projectId: context.project.id,
              nodeId: context.node.id,
              roleKey: context.roleKey,
              event: 'frontend_dev_patch_file_failed',
              note: patchRes.message,
            });
          }
        }
      }

      if (patchToApply.files.length > 0) {
        assertAgentToolAllowed(context.agent, 'write_file', context.roleKey);
        for (const file of patchToApply.files) {
          let contentToWrite = file.content;
          if (file.path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === 'package.json') {
            contentToWrite = await preserveExistingBackendScripts(context, file.content);
          }
          try {
            const result = await context.sandbox.writeFile(file.path, contentToWrite, {
              roleKey: context.roleKey,
            });
            writtenFilesSet.add(result.path);
            touchedThisPass.push(result.path);
          } catch (writeErr: unknown) {
            if (writeErr instanceof FileOwnershipError) {
              patchFailures.push(`${file.path}: ${writeErr.message}`);
              await context.hybridContext.writeRawLog(context.sandbox, {
                projectId: context.project.id,
                nodeId: context.node.id,
                roleKey: context.roleKey,
                event: 'frontend_dev_file_ownership_denied',
                note: writeErr.message,
              });
              continue;
            }
            throw writeErr;
          }
        }
      }

      return touchedThisPass;
    };

    await applyPatchFiles(activePatch);

    if (
      writtenFilesSet.size === 0 &&
      !context.abortSignal.aborted &&
      (patchFailures.length > 0 || (isFixOrRevision && retryDecision === undefined && !explicitVerifyOnly))
    ) {
      const recoveryPrompt = buildZeroWriteRecoveryPrompt({
        prompt: context.project.prompt,
        patchFailures,
        existingBlock,
      });
      const recoveryCompletion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        roleKey: context.roleKey,
        executionPurpose: 'coding',
        messages: [
          { role: 'system', content: specialistSystemPrompt },
          { role: 'user', content: recoveryPrompt },
        ],
        jsonMode: true,
        temperature: mastery.temperature,
        maxTokens: mastery.maxTokens,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'frontend_dev_zero_write_recovery',
        model: {
          provider: recoveryCompletion.provider,
          requestedModel: recoveryCompletion.requestedModel,
          actualModel: recoveryCompletion.actualModel,
          usedFallback: recoveryCompletion.usedFallback,
          ...(recoveryCompletion.fallbackReason !== undefined
            ? { fallbackReason: recoveryCompletion.fallbackReason }
            : {}),
          durationMs: recoveryCompletion.durationMs,
        },
        rawPrompt: recoveryPrompt,
        rawOutput: recoveryCompletion.content,
      });

      const recoveryPatch = parseStructuredCodePatch(recoveryCompletion.content);
      if (recoveryPatch !== null) {
        activePatch = {
          ...recoveryPatch,
          buildCommand: recoveryPatch.buildCommand ?? activePatch?.buildCommand,
        };
        await applyPatchFiles(recoveryPatch);
      }
    }

    // Deterministic Self-Check & Bounded Inner Self-Correction Loop (syntax, JSON, imports/exports)
    let selfCheckAttempts = 0;
    let selfCheckPassed = true;
    let recordedLessonFingerprints: readonly string[] = [];
    let recordedDpoPairsCount = 0;
    if (writtenFilesSet.size > 0 && !context.abortSignal.aborted) {
      const selfCheckLoop = await runDevSelfCorrectionLoop({
        sandbox: context.sandbox,
        touchedFiles: Array.from(writtenFilesSet),
        roleKey: context.roleKey,
        ...(context.memoryRootDir !== undefined
          ? {
              memory: {
                memoryRootDir: context.memoryRootDir,
                companySlug: context.company.slug,
                ...(context.detectedStacks !== undefined
                  ? { stackTags: context.detectedStacks }
                  : {}),
                ...(context.datasetCollectionEnabled !== undefined
                  ? { datasetCollectionEnabled: context.datasetCollectionEnabled }
                  : {}),
              },
            }
          : {}),
        isCancelledOrPaused: () => context.abortSignal.aborted,
        onStatusUpdate: async (statusMsg) => {
          await context.hybridContext.broadcastAgentEvent({
            company_id: context.company.id,
            project_id: context.project.id,
            agent_id: agent.id,
            event: 'agent:working',
            message: statusMsg,
            timestamp: new Date().toISOString(),
          });
        },
        onLog: async (event, detail) => {
          await context.hybridContext.writeRawLog(context.sandbox, {
            projectId: context.project.id,
            nodeId: context.node.id,
            roleKey: context.roleKey,
            event,
            note: detail,
          });
        },
        runFixTurn: async (fixCtx) => {
          const fixCompletion = await context.modelRouter.complete({
            primaryModel: agent.primary_model,
            fallbackModel: agent.fallback_model,
            roleKey: context.roleKey,
            executionPurpose: 'inner_fix',
            messages: [
              { role: 'system', content: specialistSystemPrompt },
              { role: 'user', content: fixCtx.focusedFixPrompt },
            ],
            jsonMode: true,
            temperature: 0.1,
            maxTokens: mastery.maxTokens,
          });

          await context.hybridContext.writeRawLog(context.sandbox, {
            projectId: context.project.id,
            nodeId: context.node.id,
            roleKey: context.roleKey,
            event: `frontend_dev_self_check_fix_${fixCtx.attempt}`,
            rawPrompt: fixCtx.focusedFixPrompt,
            rawOutput: fixCompletion.content,
          });

          fixCtx.reportModelOutput?.(fixCompletion.content);
          const parsedFix = parseStructuredCodePatch(fixCompletion.content);
          return applyPatchFiles(parsedFix);
        },
      });
      selfCheckAttempts = selfCheckLoop.attempts;
      selfCheckPassed = selfCheckLoop.passed;
      if (selfCheckLoop.recordedLessonFingerprints !== undefined) {
        recordedLessonFingerprints = selfCheckLoop.recordedLessonFingerprints;
      }
      recordedDpoPairsCount = selfCheckLoop.recordedDpoPairsCount ?? 0;
    }

    let buildRun = await runFrontendBuildSafely(context, activePatch);
    if (buildRun.result !== null || buildRun.errorMessage !== null) {
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'frontend_dev_build_check',
        rawOutput:
          buildRun.result !== null
            ? `exitCode=${String(buildRun.result.exitCode)}\nSTDOUT:\n${buildRun.result.stdout}\nSTDERR:\n${buildRun.result.stderr}`
            : `ERROR:\n${buildRun.errorMessage ?? 'unknown error'}`,
      });
    }

    // ------------------------------------------------------------------------
    // Internal Self-Healing Build Loop (fixes build/script errors inside this
    // turn without burning Orchestrator QA retry budget!)
    // Includes a Repeat-Error Circuit Breaker so identical errors stop early.
    // ------------------------------------------------------------------------
    let selfHealAttempts = 0;
    let selfHealed = false;
    let lastErrorFingerprint: string | null = null;
    let stoppedByRepeatBreaker = false;

    const isBuildFailing = (): boolean =>
      buildRun.errorMessage !== null ||
      (buildRun.result !== null && (buildRun.result.exitCode !== 0 || buildRun.result.timedOut));

    while (
      isBuildFailing() &&
      selfHealAttempts < MAX_INTERNAL_SELF_HEAL_ATTEMPTS &&
      !context.abortSignal.aborted
    ) {
      const failureDetail =
        buildRun.errorMessage !== null
          ? `Build runner error: ${buildRun.errorMessage}`
          : summarizeCommandFailure(buildRun.result!);

      const currentFingerprint = normalizeErrorFingerprint(failureDetail);
      if (lastErrorFingerprint !== null && currentFingerprint === lastErrorFingerprint) {
        stoppedByRepeatBreaker = true;
        await context.hybridContext.writeRawLog(context.sandbox, {
          projectId: context.project.id,
          nodeId: context.node.id,
          roleKey: context.roleKey,
          event: 'frontend_dev_self_heal_stopped_repeat',
          note: `Identical build error repeated (${currentFingerprint.slice(0, 120)}); stopping internal repair loop.`,
        });
        break;
      }
      lastErrorFingerprint = currentFingerprint;
      selfHealAttempts += 1;

      const latestTree = await listWorkspaceTreeSummary(context.sandbox);
      const diagnosticHints = buildTargetedDiagnosticHint(failureDetail, latestTree.allFiles);
      const currentFilesBlock = await readFilesForFrontendRepair(context, [
        ...writtenFilesSet,
        'package.json',
      ]);

      const repairPrompt = [
        `Project: ${context.project.title}`,
        `SELF-HEALING REPAIR PASS (${selfHealAttempts}/${MAX_INTERNAL_SELF_HEAL_ATTEMPTS})`,
        'Your frontend build verification FAILED. Fix the root cause cleanly right now so the build command exits with code 0.',
        '',
        '### Exact Failure Output',
        failureDetail,
        '',
        '### Targeted Root-Cause Diagnosis',
        diagnosticHints,
        '',
        '### Current Workspace File Tree',
        latestTree.treeText,
        '',
        currentFilesBlock.length > 0 ? `### Current Files\n${currentFilesBlock}` : '',
        '',
        'Respond with ONLY a valid JSON object matching:',
        '{',
        '  "summary": "<concise 1-2 sentence summary of what you fixed>",',
        '  "files": [{ "path": "relative/path", "content": "<full updated file contents>" }],',
        '  "buildCommand": { "command": "node", "args": ["scripts/build.mjs"] },',
        '  "notes": "<short updated notes for QA>"',
        '}',
      ].join('\n');

      const repairCompletion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        messages: [
          { role: 'system', content: specialistSystemPrompt },
          { role: 'user', content: repairPrompt },
        ],
        jsonMode: true,
        temperature: 0.12,
        maxTokens: mastery.maxTokens,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: `frontend_dev_self_heal_attempt_${selfHealAttempts}`,
        model: {
          provider: repairCompletion.provider,
          requestedModel: repairCompletion.requestedModel,
          actualModel: repairCompletion.actualModel,
          usedFallback: repairCompletion.usedFallback,
          ...(repairCompletion.fallbackReason !== undefined
            ? { fallbackReason: repairCompletion.fallbackReason }
            : {}),
          durationMs: repairCompletion.durationMs,
        },
        rawPrompt: repairPrompt,
        rawOutput: repairCompletion.content,
      });

      const repairPatch = parseStructuredCodePatch(repairCompletion.content);
      if (
        repairPatch === null ||
        (repairPatch.files.length === 0 && (repairPatch.patches?.length ?? 0) === 0)
      ) {
        break;
      }

      activePatch = {
        ...activePatch,
        ...repairPatch,
        buildCommand: repairPatch.buildCommand ?? activePatch?.buildCommand,
      };
      await applyPatchFiles(repairPatch);

      buildRun = await runFrontendBuildSafely(context, activePatch);
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: `frontend_dev_self_heal_verify_${selfHealAttempts}`,
        rawOutput:
          buildRun.result !== null
            ? `exitCode=${String(buildRun.result.exitCode)}\nSTDOUT:\n${buildRun.result.stdout}\nSTDERR:\n${buildRun.result.stderr}`
            : `ERROR:\n${buildRun.errorMessage ?? 'unknown error'}`,
      });

      if (!isBuildFailing()) {
        selfHealed = true;
      }
    }

    const writtenFiles = Array.from(writtenFilesSet);
    const buildResult = buildRun.result;
    const buildFailedFinal = isBuildFailing();

    const buildStatusLine =
      buildRun.errorMessage !== null
        ? `FAIL (${buildRun.errorMessage.slice(0, 120)})`
        : buildResult === null
          ? 'Not run (no build script detected)'
          : buildResult.exitCode === 0 && !buildResult.timedOut
            ? `PASS (exit 0 in ${buildResult.durationMs}ms${selfHealed ? `, self-healed in ${selfHealAttempts} pass(es)` : ''})`
            : `FAIL (exit ${String(buildResult.exitCode)})`;

    const handoffMarkdown = [
      '# Frontend Dev Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isFixOrRevision ? 'Fix / Revision' : 'Initial Build'}`,
      `- Build Verification: ${buildStatusLine}`,
      ...(selfCheckAttempts > 0
        ? [
            `- Static Self-Check: ${selfCheckPassed ? `PASS after ${selfCheckAttempts} auto-fix(es)` : `Remaining issues after ${selfCheckAttempts} attempt(s)`}`,
          ]
        : []),
      ...(selfHealAttempts > 0
        ? [
            `- Internal Self-Heal Passes: ${selfHealAttempts} (${selfHealed ? 'Resolved' : stoppedByRepeatBreaker ? 'Stopped by Repeat-Error Breaker' : 'Still Failing'})`,
          ]
        : []),
      '',
      '## Files Written',
      writtenFiles.length > 0
        ? writtenFiles.map((file) => `- \`${file}\``).join('\n')
        : '- (no files changed)',
      activePatch?.notes !== undefined ? `\n## Notes\n${activePatch.notes}\n` : '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'FRONTEND_HANDOFF.md',
      handoffMarkdown,
    );

    const defaultSummary =
      writtenFiles.length > 0
        ? `Frontend Dev updated ${writtenFiles.length} file(s); build: ${buildStatusLine}.`
        : `Frontend Dev made 0 file changes (${patchFailures.length > 0 ? 'patches did not match' : 'no edits generated'}); build: ${buildStatusLine}.`;
    const baseSummary =
      writtenFiles.length === 0
        ? defaultSummary
        : sanitizeAgentTextAgainstChinese(
            activePatch?.summary,
            defaultSummary,
            context.project.prompt,
          );
    const selfCheckSuffix =
      selfCheckAttempts > 0 && selfCheckPassed
        ? ` Self-check passed after ${selfCheckAttempts} auto-fix.`
        : '';
    const summary = selfHealed
      ? `${baseSummary}${selfCheckSuffix} (Self-healed build failure in ${selfHealAttempts} internal pass(es)).`
      : `${baseSummary}${selfCheckSuffix}`;

    return {
      decision: 'next',
      summary,
      stepStatus: buildFailedFinal ? 'warning' : 'completed',
      touchedFiles: writtenFiles,
      ...(recordedLessonFingerprints.length > 0 ? { recordedLessonFingerprints } : {}),
      ...(recordedDpoPairsCount > 0 ? { recordedDpoPairsCount } : {}),
    };
  }
}
