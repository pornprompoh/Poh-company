import path from 'node:path';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';

export type WorkspaceSnapshotMap = ReadonlyMap<string, string>;

export type RegressionTriggerKind =
  | 'new_pageerror'
  | 'new_blank_page'
  | 'missing_heading'
  | 'new_syntax_error';

export interface StepRuntimeHealthSnapshot {
  readonly pageErrorCount: number;
  readonly consoleErrorCount: number;
  readonly hasBlankPage: boolean;
  readonly hasPrimaryHeading: boolean;
  readonly hasSyntaxError: boolean;
}

export interface SevereRegressionAssessment {
  readonly detected: boolean;
  readonly triggers: readonly RegressionTriggerKind[];
  readonly reason: string;
}

export interface RollbackChangesOptions {
  readonly sandbox: FileSandboxTool;
  readonly snapshot: WorkspaceSnapshotMap;
  readonly preserveExtensions?: readonly string[];
  readonly preserveFiles?: readonly string[];
  readonly reason: string;
}

export interface RollbackExecutionResult {
  readonly rolledBack: boolean;
  readonly restoredFiles: readonly string[];
  readonly preservedFiles: readonly string[];
  readonly reason: string;
  readonly diffSummary: string;
}

export const MAX_SNAPSHOT_FILE_BYTES = 256 * 1024; // 256 KB

const SNAPSHOT_IGNORED_SEGMENTS = new Set<string>([
  'node_modules',
  '.git',
  AGENTS_ROOT_DIR.toLowerCase(),
  '__pycache__',
  'venv',
  '.venv',
  '.pytest_cache',
]);

const BINARY_OR_NON_TEXT_EXTENSIONS = new Set<string>([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.pyc',
  '.pyo',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.wasm',
  '.map',
]);

function toPosix(relPath: string): string {
  return relPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function isProtectedOrIgnoredSnapshotPath(relPath: string): boolean {
  const posix = toPosix(relPath).toLowerCase();
  if (posix.length === 0) {
    return true;
  }
  const segments = posix.split('/');
  if (segments.some((seg) => SNAPSHOT_IGNORED_SEGMENTS.has(seg))) {
    return true;
  }
  const ext = path.posix.extname(posix);
  return BINARY_OR_NON_TEXT_EXTENSIONS.has(ext);
}

/**
 * Captures a lightweight in-memory source snapshot before a `retry` edit pass.
 * Excludes `.git`, `.poh-agents`, `node_modules`, `__pycache__`, `venv`, binary files, and files > 256 KB.
 */
export async function captureWorkspaceSnapshotInRam(
  sandbox: FileSandboxTool,
): Promise<WorkspaceSnapshotMap> {
  const snapshot = new Map<string, string>();
  const allFiles = await sandbox.listFiles();

  for (const rawRel of allFiles) {
    const relPath = toPosix(rawRel);
    if (isProtectedOrIgnoredSnapshotPath(relPath)) {
      continue;
    }
    try {
      const content = await sandbox.readFile(relPath);
      if (Buffer.byteLength(content, 'utf8') > MAX_SNAPSHOT_FILE_BYTES) {
        continue;
      }
      snapshot.set(relPath, content);
    } catch {
      // Skip unreadable/transient files safely.
    }
  }

  return snapshot;
}

/**
 * Detects whether a fix attempt introduced a severe regression that did NOT exist in the prior baseline
 * (new `pageerror`, new blank page, newly lost primary heading, or new syntax error).
 */
export function assessSevereVisualOrRuntimeRegression(
  previous: StepRuntimeHealthSnapshot | null | undefined,
  current: StepRuntimeHealthSnapshot,
): SevereRegressionAssessment {
  if (previous === null || previous === undefined) {
    return {
      detected: false,
      triggers: [],
      reason: 'No previous baseline health snapshot available.',
    };
  }

  const triggers: RegressionTriggerKind[] = [];
  if (previous.pageErrorCount === 0 && current.pageErrorCount > 0) {
    triggers.push('new_pageerror');
  }
  if (!previous.hasBlankPage && current.hasBlankPage) {
    triggers.push('new_blank_page');
  }
  if (previous.hasPrimaryHeading && !current.hasPrimaryHeading) {
    triggers.push('missing_heading');
  }
  if (!previous.hasSyntaxError && current.hasSyntaxError) {
    triggers.push('new_syntax_error');
  }

  if (triggers.length === 0) {
    return {
      detected: false,
      triggers: [],
      reason: 'No severe regression detected compared to prior state.',
    };
  }

  return {
    detected: true,
    triggers,
    reason: `Severe regression introduced after edit: ${triggers.join(', ')}.`,
  };
}

/**
 * Restores modified source files from an in-RAM pre-retry snapshot while optionally preserving
 * safe edited extensions (e.g., keeping `*.css` while rolling back broken `.html`/`.js`).
 * Strictly never modifies `.git/` or `.poh-agents/`.
 */
export async function rollbackBadChangesFromSnapshot(
  options: RollbackChangesOptions,
): Promise<RollbackExecutionResult> {
  const preserveExtSet = new Set(
    (options.preserveExtensions ?? []).map((ext) =>
      ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`,
    ),
  );
  const preserveFileSet = new Set((options.preserveFiles ?? []).map((f) => toPosix(f).toLowerCase()));

  const restoredFiles: string[] = [];
  const preservedFiles: string[] = [];
  const diffLines: string[] = [];

  for (const [rawRelPath, previousContent] of options.snapshot.entries()) {
    const relPath = toPosix(rawRelPath);
    if (isProtectedOrIgnoredSnapshotPath(relPath)) {
      continue;
    }

    const lowerRel = relPath.toLowerCase();
    const ext = path.posix.extname(lowerRel);
    const shouldPreserve = preserveFileSet.has(lowerRel) || preserveExtSet.has(ext);

    let currentContent: string | null = null;
    try {
      if (await options.sandbox.exists(relPath)) {
        currentContent = await options.sandbox.readFile(relPath);
      }
    } catch {
      currentContent = null;
    }

    if (currentContent === previousContent) {
      continue;
    }

    if (shouldPreserve) {
      preservedFiles.push(relPath);
      diffLines.push(`= preserved "${relPath}" (${currentContent === null ? 0 : currentContent.length} chars)`);
      continue;
    }

    await options.sandbox.writeFile(relPath, previousContent, { roleKey: '' });
    restoredFiles.push(relPath);
    const prevLen = previousContent.length;
    const currLen = currentContent === null ? 0 : currentContent.length;
    diffLines.push(`- reverted "${relPath}" (${currLen} -> ${prevLen} chars)`);
  }

  const rolledBack = restoredFiles.length > 0;
  const diffSummary = rolledBack
    ? [
        `Auto-Rollback executed (${options.reason}):`,
        ...diffLines,
      ].join('\n')
    : `No non-preserved files changed relative to pre-retry snapshot (${options.reason}).`;

  return {
    rolledBack,
    restoredFiles,
    preservedFiles,
    reason: options.reason,
    diffSummary,
  };
}
