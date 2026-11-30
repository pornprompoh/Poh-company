import { assertSafeGeneratedFilePath } from '../agents/tool-guard.js';
import {
  resolveArtifactReadRelativePath,
  resolveArtifactWriteRelativePath,
} from '../workspace/artifact-paths.js';
import { checkFileWriteOwnership, type RetryScope } from '../workspace/file-ownership-guard.js';
import type { FileSandboxTool } from './file-sandbox.tool.js';

export interface PatchFileInput {
  readonly path: string;
  readonly search: string;
  readonly replace: string;
  readonly roleKey?: string;
  readonly retryScope?: RetryScope;
}

export interface PatchFileResult {
  readonly ok: boolean;
  readonly path: string;
  readonly strategy?: 'exact' | 'normalized_whitespace';
  readonly startLine?: number;
  readonly endLine?: number;
  readonly totalLines?: number;
  readonly ambiguousLines?: readonly number[];
  readonly message: string;
}

function detectEol(content: string): '\r\n' | '\n' {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function normalizeEol(text: string, eol: '\r\n' | '\n'): string {
  return text.replace(/\r\n/g, '\n').replace(/\n/g, eol);
}

function lineNumberAtOffset(content: string, charOffset: number): number {
  let line = 1;
  for (let i = 0; i < charOffset && i < content.length; i += 1) {
    if (content[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function findAllExactMatchOffsets(haystack: string, needle: string): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx === -1) {
      break;
    }
    offsets.push(idx);
    cursor = idx + Math.max(1, needle.length);
  }
  return offsets;
}

function findNormalizedLineMatches(
  fileLines: readonly string[],
  searchLines: readonly string[],
): number[] {
  const matchedStartIndices: number[] = [];
  if (searchLines.length === 0 || searchLines.length > fileLines.length) {
    return matchedStartIndices;
  }

  const trimmedSearch = searchLines.map((line) => line.trim());
  const maxStart = fileLines.length - searchLines.length;

  for (let start = 0; start <= maxStart; start += 1) {
    let allEqual = true;
    for (let offset = 0; offset < trimmedSearch.length; offset += 1) {
      if ((fileLines[start + offset] ?? '').trim() !== trimmedSearch[offset]) {
        allEqual = false;
        break;
      }
    }
    if (allEqual) {
      matchedStartIndices.push(start);
    }
  }

  return matchedStartIndices;
}

/**
 * Surgical Search-and-Replace file patcher constrained strictly inside `FileSandboxTool`.
 * 1. Exact unique match (with EOL normalization).
 * 2. Single whitespace-trimmed line match fallback when exact match finds 0 occurrences.
 * 3. Refuses ambiguous multi-matches (reporting exact line numbers) and missing blocks without corrupting files.
 */
export async function patchFileInSandbox(
  sandbox: FileSandboxTool,
  input: PatchFileInput,
): Promise<PatchFileResult> {
  if (input.search.length === 0) {
    return {
      ok: false,
      path: input.path,
      message: 'Patch rejected: "search" block must not be empty.',
    };
  }

  // Enforces both relative path hygiene (.env/.git/node_modules/traversal) and Sandbox root/symlink guards
  const safeRelativePath = assertSafeGeneratedFilePath(input.path);
  const effectiveReadPath = await resolveArtifactReadRelativePath(
    sandbox.projectRoot,
    safeRelativePath,
  );
  const effectiveWritePath = resolveArtifactWriteRelativePath(safeRelativePath);
  const effectiveRoleKey = input.roleKey ?? sandbox.roleKey;
  const effectiveRetryScope = input.retryScope ?? sandbox.retryScope;
  const ownership = checkFileWriteOwnership(
    effectiveRoleKey,
    effectiveWritePath,
    effectiveRetryScope !== undefined ? { retryScope: effectiveRetryScope } : undefined,
  );
  if (!ownership.allowed) {
    return {
      ok: false,
      path: effectiveWritePath,
      message:
        ownership.reason ??
        `FILE_OWNERSHIP_DENIED: role "${ownership.roleKey}" cannot modify "${effectiveWritePath}".`,
    };
  }
  await sandbox.resolveSafePath(effectiveReadPath);

  if (!(await sandbox.exists(effectiveReadPath))) {
    return {
      ok: false,
      path: effectiveReadPath,
      message: `Patch failed: file "${effectiveReadPath}" does not exist. Use write_file to create new files.`,
    };
  }

  const originalContent = await sandbox.readFile(effectiveReadPath);
  const eol = detectEol(originalContent);
  const normalizedSearch = normalizeEol(input.search, eol);
  const normalizedReplace = normalizeEol(input.replace, eol);

  // Strategy 1: Exact match
  const exactOffsets = findAllExactMatchOffsets(originalContent, normalizedSearch);
  if (exactOffsets.length > 1) {
    const lines = exactOffsets.map((offset) => lineNumberAtOffset(originalContent, offset));
    return {
      ok: false,
      path: effectiveWritePath,
      ambiguousLines: lines,
      message: `Ambiguous match in "${effectiveWritePath}" at lines ${lines.join(', ')}. Include 2-3 surrounding lines in "search".`,
    };
  }

  if (exactOffsets.length === 1) {
    const matchStart = exactOffsets[0]!;
    const startLine = lineNumberAtOffset(originalContent, matchStart);
    const updatedContent =
      originalContent.slice(0, matchStart) +
      normalizedReplace +
      originalContent.slice(matchStart + normalizedSearch.length);

    const replaceLineCount = normalizedReplace.split(eol).length;
    const endLine = startLine + Math.max(0, replaceLineCount - 1);
    const totalLines = updatedContent.length === 0 ? 0 : updatedContent.split(/\r?\n/).length;

    await sandbox.writeFile(
      effectiveWritePath,
      updatedContent,
      effectiveRoleKey !== undefined ? { roleKey: effectiveRoleKey } : undefined,
    );
    return {
      ok: true,
      path: effectiveWritePath,
      strategy: 'exact',
      startLine,
      endLine,
      totalLines,
      message: `Patched "${effectiveWritePath}" lines ${startLine}-${endLine} (exact match; now ${totalLines} lines).`,
    };
  }

  // Strategy 2: Whitespace-trimmed line sequence fallback (only when exact match = 0)
  const fileLines = originalContent.split(/\r?\n/);
  const searchLines = input.search.replace(/\r\n/g, '\n').split('\n');
  // Ignore a single trailing empty line in search if user included trailing newline
  const effectiveSearchLines =
    searchLines.length > 1 && searchLines[searchLines.length - 1] === ''
      ? searchLines.slice(0, -1)
      : searchLines;

  const fuzzyStarts = findNormalizedLineMatches(fileLines, effectiveSearchLines);
  if (fuzzyStarts.length > 1) {
    const lines = fuzzyStarts.map((idx) => idx + 1);
    return {
      ok: false,
      path: effectiveWritePath,
      ambiguousLines: lines,
      message: `Ambiguous whitespace-normalized match in "${effectiveWritePath}" at lines ${lines.join(', ')}. Include 2-3 surrounding lines in "search".`,
    };
  }

  if (fuzzyStarts.length === 1) {
    const startIdx = fuzzyStarts[0]!;
    const replaceLines = input.replace.replace(/\r\n/g, '\n').split('\n');
    const effectiveReplaceLines =
      searchLines.length > 1 &&
      searchLines[searchLines.length - 1] === '' &&
      replaceLines.length > 1 &&
      replaceLines[replaceLines.length - 1] === ''
        ? replaceLines.slice(0, -1)
        : replaceLines;

    const nextLines = [
      ...fileLines.slice(0, startIdx),
      ...effectiveReplaceLines,
      ...fileLines.slice(startIdx + effectiveSearchLines.length),
    ];
    const updatedContent = nextLines.join(eol);
    const startLine = startIdx + 1;
    const endLine = startLine + Math.max(0, effectiveReplaceLines.length - 1);
    const totalLines = nextLines.length;

    await sandbox.writeFile(
      effectiveWritePath,
      updatedContent,
      effectiveRoleKey !== undefined ? { roleKey: effectiveRoleKey } : undefined,
    );
    return {
      ok: true,
      path: effectiveWritePath,
      strategy: 'normalized_whitespace',
      startLine,
      endLine,
      totalLines,
      message: `Patched "${effectiveWritePath}" lines ${startLine}-${endLine} (whitespace-normalized match; now ${totalLines} lines).`,
    };
  }

  return {
    ok: false,
    path: effectiveWritePath,
    message: `Search block not found in "${effectiveWritePath}". Call read_file_range to inspect current file contents before patching.`,
  };
}
