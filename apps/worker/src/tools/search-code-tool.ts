import path from 'node:path';
import { shouldIgnoreRepoMapPath } from '../context/repo-map-builder.js';
import type { FileSandboxTool } from './file-sandbox.tool.js';

export const DEFAULT_SEARCH_MAX_RESULTS = 30;
const MAX_SNIPPET_CHARS = 160;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;

export interface SearchCodeInput {
  readonly query: string;
  readonly fileExtension?: string;
  readonly maxResults?: number;
}

export interface SearchCodeMatch {
  readonly path: string;
  readonly line: number;
  readonly snippet: string;
}

export interface SearchCodeResult {
  readonly query: string;
  readonly matches: readonly SearchCodeMatch[];
  readonly truncated: boolean;
  readonly formatted: string;
}

function normalizeExtensionFilter(ext: string | undefined): string | null {
  if (ext === undefined) {
    return null;
  }
  const cleaned = ext.trim().toLowerCase();
  if (cleaned.length === 0) {
    return null;
  }
  return cleaned.startsWith('.') ? cleaned : `.${cleaned}`;
}

function clipSnippet(rawLine: string): string {
  const collapsed = rawLine.trim();
  if (collapsed.length <= MAX_SNIPPET_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_SNIPPET_CHARS - 3).trimEnd()}...`;
}

/**
 * Safe ReDoS-free case-insensitive substring code search constrained strictly inside `FileSandboxTool`.
 */
export async function searchCodeInSandbox(
  sandbox: FileSandboxTool,
  input: SearchCodeInput,
): Promise<SearchCodeResult> {
  const query = input.query.trim();
  if (query.length === 0) {
    return {
      query: '',
      matches: [],
      truncated: false,
      formatted: 'No matches (empty query).',
    };
  }

  const maxResults = Math.max(
    1,
    Math.min(100, Math.floor(input.maxResults ?? DEFAULT_SEARCH_MAX_RESULTS)),
  );
  const extFilter = normalizeExtensionFilter(input.fileExtension);
  const needleLower = query.toLowerCase();

  const allFiles = await sandbox.listFiles();
  const candidates = allFiles.filter((filePath) => {
    if (shouldIgnoreRepoMapPath(filePath)) {
      return false;
    }
    if (extFilter !== null && path.extname(filePath).toLowerCase() !== extFilter) {
      return false;
    }
    return true;
  });

  const matches: SearchCodeMatch[] = [];
  let truncated = false;

  for (const relPath of candidates) {
    if (matches.length >= maxResults) {
      truncated = true;
      break;
    }

    let content: string;
    try {
      content = await sandbox.readFile(relPath);
    } catch {
      continue;
    }

    if (Buffer.byteLength(content, 'utf8') > MAX_SEARCH_FILE_BYTES) {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? '';
      if (lineText.toLowerCase().includes(needleLower)) {
        matches.push({
          path: relPath,
          line: i + 1,
          snippet: clipSnippet(lineText),
        });
        if (matches.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    }
  }

  if (matches.length === 0) {
    return {
      query,
      matches: [],
      truncated: false,
      formatted: `No matches for "${query}".`,
    };
  }

  const formattedLines = matches.map((m) => `${m.path}:${m.line}: ${m.snippet}`);
  if (truncated) {
    formattedLines.push(`... (truncated at ${maxResults} matches)`);
  }

  return {
    query,
    matches,
    truncated,
    formatted: formattedLines.join('\n'),
  };
}
