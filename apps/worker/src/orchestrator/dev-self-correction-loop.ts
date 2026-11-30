import { buildRepoMap } from '../context/repo-map-builder.js';
import { appendDpoPreferencePair } from '../memory/dataset-collector.js';
import { extractLessonsDeterministically } from '../memory/lesson-extractor.js';
import { recordLessons } from '../memory/memory-store.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { readFileRangeInSandbox } from '../tools/read-file-range-tool.js';
import {
  runDevSelfCheck,
  type SelfCheckIssue,
  type SelfCheckResult,
} from '../verification/dev-self-check.js';

export const MAX_SELF_CHECK_ATTEMPTS = 3;
const SNIPPET_CONTEXT_RADIUS_LINES = 8;
const MAX_SNIPPET_BLOCKS = 6;
const MAX_SNIPPETS_TOTAL_CHARS = 3_000;

export interface SelfCorrectionFixTurnContext {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly checkResult: SelfCheckResult;
  readonly codeSnippets: string;
  readonly repoMapMarkdown: string;
  readonly focusedFixPrompt: string;
  readonly reportModelOutput?: (rawOutput: string) => void;
}

export interface DevSelfCorrectionMemoryContext {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly stackTags?: readonly string[];
  readonly datasetCollectionEnabled?: boolean;
}

export interface DevSelfCorrectionLoopOptions {
  readonly sandbox: FileSandboxTool;
  readonly touchedFiles: readonly string[];
  readonly roleKey?: string;
  readonly projectPrompt?: string;
  readonly memory?: DevSelfCorrectionMemoryContext;
  readonly maxAttempts?: number;
  readonly isCancelledOrPaused: () => boolean;
  readonly onStatusUpdate?: (message: string) => Promise<void> | void;
  readonly onLog?: (event: string, detail: string) => Promise<void> | void;
  readonly runFixTurn: (context: SelfCorrectionFixTurnContext) => Promise<readonly string[]>;
}

export type DevSelfCorrectionStopReason =
  | 'passed_initial'
  | 'passed_after_fix'
  | 'cancelled_or_paused'
  | 'duplicate_error_signature'
  | 'no_changes_applied'
  | 'max_attempts_reached';

export interface DevSelfCorrectionResult {
  readonly passed: boolean;
  readonly attempts: number;
  readonly stoppedReason: DevSelfCorrectionStopReason;
  readonly finalCheck: SelfCheckResult;
  readonly touchedFiles: readonly string[];
  readonly recordedLessonFingerprints?: readonly string[];
  readonly recordedDpoPairsCount?: number;
}

async function buildIssueCodeSnippets(
  sandbox: FileSandboxTool,
  issues: readonly SelfCheckIssue[],
): Promise<string> {
  const blocks: string[] = [];
  const seenRanges = new Set<string>();
  let totalChars = 0;

  for (const issue of issues) {
    if (blocks.length >= MAX_SNIPPET_BLOCKS) {
      break;
    }

    const startLine = Math.max(1, (issue.line ?? 1) - SNIPPET_CONTEXT_RADIUS_LINES);
    const endLine = (issue.line ?? 20) + SNIPPET_CONTEXT_RADIUS_LINES;
    const rangeKey = `${issue.file}:${startLine}-${endLine}`;
    if (seenRanges.has(rangeKey)) {
      continue;
    }
    seenRanges.add(rangeKey);

    try {
      if (!(await sandbox.exists(issue.file))) {
        continue;
      }
      const range = await readFileRangeInSandbox(sandbox, {
        path: issue.file,
        startLine,
        endLine,
      });
      const block = `\`\`\`\n${range.content}\n\`\`\``;
      if (totalChars + block.length > MAX_SNIPPETS_TOTAL_CHARS) {
        break;
      }
      blocks.push(block);
      totalChars += block.length;
    } catch {
      // Ignore unreadable or missing file snippets
    }
  }

  return blocks.join('\n\n');
}

function buildFocusedFixPrompt(options: {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly checkResult: SelfCheckResult;
  readonly codeSnippets: string;
  readonly repoMapMarkdown: string;
}): string {
  const { attempt, maxAttempts, checkResult, codeSnippets, repoMapMarkdown } = options;

  return [
    `DETERMINISTIC SELF-CHECK REPAIR (${attempt}/${maxAttempts})`,
    'Your code failed fast static/syntax verification before QA handoff. Fix ONLY the reported errors cleanly.',
    '',
    '### Verification Errors',
    checkResult.formattedFeedback,
    ...(codeSnippets.length > 0 ? ['', '### Relevant Code Snippets (±8 lines)', codeSnippets] : []),
    '',
    '### Compact Repo Map',
    repoMapMarkdown,
    '',
    'Respond with ONLY a valid JSON object matching:',
    '{',
    '  "summary": "<concise 1 sentence summary of the fix>",',
    '  "patches": [{ "path": "relative/file.mjs", "search": "<exact lines to replace>", "replace": "<fixed lines>" }],',
    '  "files": [{ "path": "relative/new-file.mjs", "content": "<full contents only if creating a new file>" }]',
    '}',
    'Prefer surgical "patches" (patch_file) with 2-3 surrounding context lines when editing existing files; use "files" (write_file) only when creating a missing file or rewriting a tiny config file.',
  ].join('\n');
}

/**
 * Bounded inner self-correction loop executed right after a coding agent writes/patches files:
 * - Zero extra LLM calls when `runDevSelfCheck` passes immediately.
 * - Up to `MAX_SELF_CHECK_ATTEMPTS` (3) surgical fix iterations with duplicate-error circuit breaker
 *   and immediate Pause/Cancellation compliance.
 */
export async function runDevSelfCorrectionLoop(
  options: DevSelfCorrectionLoopOptions,
): Promise<DevSelfCorrectionResult> {
  const maxAttempts = Math.max(1, Math.min(MAX_SELF_CHECK_ATTEMPTS, options.maxAttempts ?? MAX_SELF_CHECK_ATTEMPTS));
  const touchedSet = new Set<string>(options.touchedFiles);

  let currentCheck = await runDevSelfCheck(options.sandbox, {
    touchedFiles: Array.from(touchedSet),
    ...(options.roleKey !== undefined ? { roleKey: options.roleKey } : {}),
    ...(options.projectPrompt !== undefined ? { projectPrompt: options.projectPrompt } : {}),
  });

  if (currentCheck.passed) {
    return {
      passed: true,
      attempts: 0,
      stoppedReason: 'passed_initial',
      finalCheck: currentCheck,
      touchedFiles: Array.from(touchedSet),
    };
  }

  const initialIssues = [...currentCheck.issues];
  const seenSignatures = new Set<string>();
  const fixTurnRecords: Array<{
    readonly attempt: number;
    readonly prompt: string;
    readonly output?: string;
  }> = [];
  let attempts = 0;

  while (!currentCheck.passed && attempts < maxAttempts) {
    if (options.isCancelledOrPaused()) {
      await options.onLog?.('dev_self_check_cancelled', 'Stopped inner loop due to pause/cancel.');
      return {
        passed: false,
        attempts,
        stoppedReason: 'cancelled_or_paused',
        finalCheck: currentCheck,
        touchedFiles: Array.from(touchedSet),
      };
    }

    if (seenSignatures.has(currentCheck.signature)) {
      await options.onLog?.(
        'dev_self_check_duplicate_signature',
        `Identical self-check error repeated (${currentCheck.signature.slice(0, 140)}); stopping loop.`,
      );
      return {
        passed: false,
        attempts,
        stoppedReason: 'duplicate_error_signature',
        finalCheck: currentCheck,
        touchedFiles: Array.from(touchedSet),
      };
    }
    seenSignatures.add(currentCheck.signature);
    attempts += 1;

    await options.onStatusUpdate?.(
      `Self-check: fixing ${currentCheck.issues.length} syntax/import issue(s) (${attempts}/${maxAttempts})`,
    );

    const [codeSnippets, repoMap] = await Promise.all([
      buildIssueCodeSnippets(options.sandbox, currentCheck.issues),
      buildRepoMap(options.sandbox),
    ]);

    const focusedFixPrompt = buildFocusedFixPrompt({
      attempt: attempts,
      maxAttempts,
      checkResult: currentCheck,
      codeSnippets,
      repoMapMarkdown: repoMap.markdown,
    });

    let capturedFixOutput: string | undefined;
    const newlyTouched = await options.runFixTurn({
      attempt: attempts,
      maxAttempts,
      checkResult: currentCheck,
      codeSnippets,
      repoMapMarkdown: repoMap.markdown,
      focusedFixPrompt,
      reportModelOutput: (rawOutput: string) => {
        capturedFixOutput = rawOutput;
      },
    });
    fixTurnRecords.push({
      attempt: attempts,
      prompt: focusedFixPrompt,
      ...(capturedFixOutput !== undefined ? { output: capturedFixOutput } : {}),
    });

    if (options.isCancelledOrPaused()) {
      return {
        passed: false,
        attempts,
        stoppedReason: 'cancelled_or_paused',
        finalCheck: currentCheck,
        touchedFiles: Array.from(touchedSet),
      };
    }

    if (newlyTouched.length === 0) {
      await options.onLog?.(
        'dev_self_check_no_changes',
        `Fix attempt ${attempts} produced no file updates; stopping inner loop.`,
      );
      return {
        passed: false,
        attempts,
        stoppedReason: 'no_changes_applied',
        finalCheck: currentCheck,
        touchedFiles: Array.from(touchedSet),
      };
    }

    for (const file of newlyTouched) {
      touchedSet.add(file);
    }

    currentCheck = await runDevSelfCheck(options.sandbox, {
      touchedFiles: Array.from(touchedSet),
      ...(options.roleKey !== undefined ? { roleKey: options.roleKey } : {}),
      ...(options.projectPrompt !== undefined ? { projectPrompt: options.projectPrompt } : {}),
    });

    if (currentCheck.passed) {
      await options.onLog?.(
        'dev_self_check_passed_after_fix',
        `Self-check passed after ${attempts} auto-fix attempt(s).`,
      );

      let recordedLessonFingerprints: readonly string[] | undefined;

      // Deterministic 0-LLM episodic memory recording when an initial failure is fixed cleanly
      if (
        options.memory !== undefined &&
        options.roleKey !== undefined &&
        initialIssues.length > 0
      ) {
        try {
          const drafts = extractLessonsDeterministically({
            roleKey: options.roleKey,
            ...(options.memory.stackTags !== undefined
              ? { stackTags: options.memory.stackTags }
              : {}),
            selfCheckIssues: initialIssues,
          });
          if (drafts.length > 0) {
            recordedLessonFingerprints = drafts.map((d) => d.fingerprint);
            const rec = await recordLessons({
              memoryRootDir: options.memory.memoryRootDir,
              companySlug: options.memory.companySlug,
              drafts,
            });
            console.info(
              `[memory] recorded ${drafts.length} lesson(s) for ${options.roleKey} (self-check recovery; total=${rec.totalLessons})`,
            );
            await options.onLog?.(
              'memory_lesson_recorded',
              `Recorded ${drafts.length} lesson(s) for ${options.roleKey} (added=${rec.addedCount}, updated=${rec.updatedCount}).`,
            );
          }
        } catch (memoryErr: unknown) {
          const reason = memoryErr instanceof Error ? memoryErr.message : String(memoryErr);
          console.warn(`[memory] Non-fatal lesson recording warning: ${reason}`);
        }
      }

      let recordedDpoPairsCount = 0;
      if (options.memory !== undefined && attempts >= 2) {
        const failedTurn = fixTurnRecords.find(
          (rec) => rec.attempt < attempts && rec.output !== undefined && rec.output.trim().length > 0,
        );
        const passingTurn = fixTurnRecords[fixTurnRecords.length - 1];
        if (failedTurn?.output !== undefined && passingTurn?.output !== undefined) {
          try {
            const dpoRes = await appendDpoPreferencePair({
              memoryRootDir: options.memory.memoryRootDir,
              companySlug: options.memory.companySlug,
              roleKey: options.roleKey ?? 'dev',
              ...(options.memory.stackTags !== undefined
                ? { stackTags: options.memory.stackTags }
                : {}),
              failureCategory: initialIssues[0]?.category ?? 'syntax',
              prompt: failedTurn.prompt,
              rejected: failedTurn.output,
              chosen: passingTurn.output,
              attempts,
              resolvedBy: 'dev_self_check',
              ...(options.memory.datasetCollectionEnabled !== undefined
                ? { enabled: options.memory.datasetCollectionEnabled }
                : {}),
            });
            if (dpoRes.written) {
              recordedDpoPairsCount = 1;
            }
          } catch (dpoErr: unknown) {
            const reason = dpoErr instanceof Error ? dpoErr.message : String(dpoErr);
            console.warn(`[learning-data] Non-fatal self-check DPO warning: ${reason}`);
          }
        }
      }

      return {
        passed: true,
        attempts,
        stoppedReason: 'passed_after_fix',
        finalCheck: currentCheck,
        touchedFiles: Array.from(touchedSet),
        ...(recordedLessonFingerprints !== undefined ? { recordedLessonFingerprints } : {}),
        ...(recordedDpoPairsCount > 0 ? { recordedDpoPairsCount } : {}),
      };
    }
  }

  return {
    passed: false,
    attempts,
    stoppedReason: 'max_attempts_reached',
    finalCheck: currentCheck,
    touchedFiles: Array.from(touchedSet),
  };
}
