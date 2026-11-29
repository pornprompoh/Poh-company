import { resolveArtifactReadRelativePath } from '../workspace/artifact-paths.js';
import type { FileSandboxTool } from './file-sandbox.tool.js';

export const MAX_READ_RANGE_LINES = 200;

export interface ReadFileRangeInput {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface ReadFileRangeResult {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number;
  readonly truncated: boolean;
  readonly content: string;
}

/**
 * Reads a bounded line range (`startLine..endLine`, capped at 200 lines) with 1-based line numbers
 * strictly inside `FileSandboxTool`.
 */
export async function readFileRangeInSandbox(
  sandbox: FileSandboxTool,
  input: ReadFileRangeInput,
): Promise<ReadFileRangeResult> {
  // Always enforces Sandbox root & symlink escape protection
  const effectivePath = await resolveArtifactReadRelativePath(sandbox.projectRoot, input.path);
  await sandbox.resolveSafePath(effectivePath);
  const raw = await sandbox.readFile(effectivePath);
  const lines = raw.length === 0 ? [] : raw.split(/\r?\n/);
  const totalLines = lines.length;

  if (totalLines === 0) {
    return {
      path: effectivePath,
      startLine: 0,
      endLine: 0,
      totalLines: 0,
      truncated: false,
      content: `${effectivePath} (empty file, 0 lines)`,
    };
  }

  const normalizedStart = Math.max(1, Math.min(totalLines, Math.floor(input.startLine || 1)));
  const requestedEnd = Math.max(normalizedStart, Math.floor(input.endLine || normalizedStart));
  const cappedEnd = Math.min(totalLines, normalizedStart + MAX_READ_RANGE_LINES - 1, requestedEnd);
  const truncated = requestedEnd > cappedEnd && cappedEnd < totalLines;

  const width = String(cappedEnd).length;
  const numberedLines: string[] = [];
  for (let lineNum = normalizedStart; lineNum <= cappedEnd; lineNum += 1) {
    const text = lines[lineNum - 1] ?? '';
    numberedLines.push(`${String(lineNum).padStart(width, ' ')} | ${text}`);
  }

  const header = `${effectivePath} (lines ${normalizedStart}-${cappedEnd} of ${totalLines}${
    truncated ? '; capped at 200 lines' : ''
  })`;

  return {
    path: effectivePath,
    startLine: normalizedStart,
    endLine: cappedEnd,
    totalLines,
    truncated,
    content: `${header}\n${numberedLines.join('\n')}`,
  };
}
