import path from 'node:path';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';

export const DEFAULT_REPO_MAP_MAX_CHARS = 3_500;
export const DEFAULT_REPO_MAP_MAX_FILES = 60;
const MAX_EXPORTS_PER_FILE = 12;
const MAX_FILE_READ_BYTES = 128 * 1024;

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  AGENTS_ROOT_DIR,
  'dist',
  'build',
  '.next',
  '.turbo',
  'coverage',
  '.cache',
]);

const IGNORED_FILENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'worker-run.log',
]);

const IGNORED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.wav',
  '.mp3',
  '.ogg',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.bin',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.log',
]);

const CODE_EXPORT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);

export interface RepoMapPackageSummary {
  readonly moduleType?: string;
  readonly scripts: readonly string[];
  readonly dependencies: readonly string[];
  readonly devDependencies: readonly string[];
}

export interface RepoMapFileEntry {
  readonly path: string;
  readonly lineCount: number;
  readonly exports: readonly string[];
  readonly hasStarReExport: boolean;
}

export interface RepoMapResult {
  readonly packageSummary: RepoMapPackageSummary | null;
  readonly files: readonly RepoMapFileEntry[];
  readonly exportsByPath: ReadonlyMap<string, readonly string[]>;
  readonly starReExportPaths: ReadonlySet<string>;
  readonly totalFilesScanned: number;
  readonly truncated: boolean;
  readonly markdown: string;
}

export interface BuildRepoMapOptions {
  readonly maxChars?: number;
  readonly maxFiles?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function shouldIgnoreRepoMapPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').trim();
  if (normalized.length === 0) {
    return true;
  }
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (IGNORED_PATH_SEGMENTS.has(segment.toLowerCase())) {
      return true;
    }
  }
  const baseName = (segments[segments.length - 1] ?? '').toLowerCase();
  if (IGNORED_FILENAMES.has(baseName)) {
    return true;
  }
  const ext = path.extname(baseName);
  return IGNORED_EXTENSIONS.has(ext);
}

/**
 * Strips single-line and block comments while keeping string literals intact so regex
 * export/import scanners do not produce false positives from commented-out code.
 */
export function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  const len = source.length;
  let quote: '"' | "'" | '`' | null = null;

  while (i < len) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        if (source[i] === '\n') {
          out += '\n';
        }
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export interface ExtractedExportInfo {
  readonly exports: readonly string[];
  readonly hasStarReExport: boolean;
}

/**
 * Zero-dependency static export extractor covering ESM, TypeScript, and CommonJS patterns.
 */
export function extractFileExports(source: string, filePath: string): ExtractedExportInfo {
  const ext = path.extname(filePath).toLowerCase();
  if (!CODE_EXPORT_EXTENSIONS.has(ext)) {
    return { exports: [], hasStarReExport: false };
  }

  const cleaned = stripJsComments(source);
  const found = new Set<string>();
  let hasStarReExport = false;

  // export * from '...' (wildcard re-export makes exact named export list open-ended)
  if (/\bexport\s+\*\s+from\s+['"][^'"]+['"]/g.test(cleaned)) {
    hasStarReExport = true;
  }

  // export * as ns from '...'
  for (const match of cleaned.matchAll(/\bexport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\b/g)) {
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }

  // export [async] function <name>
  for (const match of cleaned.matchAll(
    /\bexport\s+(?:declare\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)/g,
  )) {
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }

  // export const/let/var/class/type/interface/enum <name>
  for (const match of cleaned.matchAll(
    /\bexport\s+(?:declare\s+)?(?:const|let|var|abstract\s+class|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }

  // export default [async] [function|class] [name]
  const defaultNamedRegex =
    /\bexport\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of cleaned.matchAll(defaultNamedRegex)) {
    found.add('default');
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }
  if (/\bexport\s+default\b/.test(cleaned)) {
    found.add('default');
  }

  // export [type] { a, b as c } [from '...']
  for (const match of cleaned.matchAll(/\bexport\s+(?:type\s+)?\{([^}]+)\}/g)) {
    const body = match[1] ?? '';
    for (const rawPart of body.split(',')) {
      const cleanedPart = rawPart.replace(/^\s*type\s+/, '').trim();
      if (cleanedPart.length === 0) {
        continue;
      }
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleanedPart);
      if (asMatch !== null && asMatch[2] !== undefined) {
        found.add(asMatch[2]);
      } else if (/^[A-Za-z_$][\w$]*$/.test(cleanedPart)) {
        found.add(cleanedPart);
      }
    }
  }

  // CommonJS: module.exports = { a, b: ... }
  for (const match of cleaned.matchAll(/\bmodule\.exports\s*=\s*\{([^}]+)\}/g)) {
    found.add('default');
    const body = match[1] ?? '';
    for (const rawPart of body.split(',')) {
      const trimmed = rawPart.trim();
      const keyMatch = /^([A-Za-z_$][\w$]*)(?:\s*:|$)/.exec(trimmed);
      if (keyMatch !== null && keyMatch[1] !== undefined) {
        found.add(keyMatch[1]);
      }
    }
  }

  // CommonJS: module.exports = function/class Name
  for (const match of cleaned.matchAll(
    /\bmodule\.exports\s*=\s*(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    found.add('default');
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }

  // CommonJS: exports.foo = ... / module.exports.foo = ...
  for (const match of cleaned.matchAll(
    /\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g,
  )) {
    if (match[1] !== undefined) {
      found.add(match[1]);
    }
  }

  return {
    exports: Array.from(found),
    hasStarReExport,
  };
}

function parsePackageSummary(rawJson: string): RepoMapPackageSummary | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isRecord(parsed)) {
      return null;
    }
    const moduleType = typeof parsed.type === 'string' ? parsed.type : undefined;
    const scripts = isRecord(parsed.scripts) ? Object.keys(parsed.scripts) : [];
    const dependencies = isRecord(parsed.dependencies) ? Object.keys(parsed.dependencies) : [];
    const devDependencies = isRecord(parsed.devDependencies)
      ? Object.keys(parsed.devDependencies)
      : [];

    return {
      ...(moduleType !== undefined ? { moduleType } : {}),
      scripts,
      dependencies,
      devDependencies,
    };
  } catch {
    return null;
  }
}

function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  return content.split(/\r?\n/).length;
}

function formatFileLine(entry: RepoMapFileEntry): string {
  const base = `- ${entry.path} (${entry.lineCount} lines)`;
  if (entry.exports.length === 0) {
    return base;
  }
  const visible = entry.exports.slice(0, MAX_EXPORTS_PER_FILE);
  const overflow = entry.exports.length - visible.length;
  const exportText =
    overflow > 0 ? `${visible.join(', ')} (+${overflow} more)` : visible.join(', ');
  return `${base} | exports: ${exportText}`;
}

/**
 * Scans a project workspace inside `FileSandboxTool` and builds a compact, token-budgeted
 * Repo Map containing package metadata, file line counts, and extracted JS/TS/CJS exports.
 */
export async function buildRepoMap(
  sandbox: FileSandboxTool,
  options: BuildRepoMapOptions = {},
): Promise<RepoMapResult> {
  const maxChars = options.maxChars ?? DEFAULT_REPO_MAP_MAX_CHARS;
  const maxFiles = options.maxFiles ?? DEFAULT_REPO_MAP_MAX_FILES;

  const rawFiles = await sandbox.listFiles();
  const filteredPaths = rawFiles
    .filter((filePath) => !shouldIgnoreRepoMapPath(filePath))
    .sort((a, b) => a.localeCompare(b));

  let packageSummary: RepoMapPackageSummary | null = null;
  if (filteredPaths.includes('package.json')) {
    try {
      const pkgRaw = await sandbox.readFile('package.json');
      packageSummary = parsePackageSummary(pkgRaw);
    } catch {
      packageSummary = null;
    }
  }

  const exportsByPath = new Map<string, readonly string[]>();
  const starReExportPaths = new Set<string>();
  const entries: RepoMapFileEntry[] = [];
  const filesToScan = filteredPaths.slice(0, maxFiles);

  for (const relPath of filesToScan) {
    try {
      const content = await sandbox.readFile(relPath);
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_READ_BYTES) {
        entries.push({
          path: relPath,
          lineCount: countLines(content),
          exports: [],
          hasStarReExport: false,
        });
        continue;
      }

      const extracted = extractFileExports(content, relPath);
      const entry: RepoMapFileEntry = {
        path: relPath,
        lineCount: countLines(content),
        exports: extracted.exports,
        hasStarReExport: extracted.hasStarReExport,
      };
      entries.push(entry);

      if (extracted.exports.length > 0) {
        exportsByPath.set(relPath, extracted.exports);
      }
      if (extracted.hasStarReExport) {
        starReExportPaths.add(relPath);
      }
    } catch {
      // Skip unreadable files without failing repo map generation
    }
  }

  const headerLines: string[] = [];
  if (packageSummary !== null) {
    const pkgParts: string[] = [];
    if (packageSummary.moduleType !== undefined) {
      pkgParts.push(`type=${packageSummary.moduleType}`);
    }
    pkgParts.push(
      `scripts=[${packageSummary.scripts.length > 0 ? packageSummary.scripts.join(', ') : 'none'}]`,
    );
    if (packageSummary.dependencies.length > 0) {
      pkgParts.push(`deps=[${packageSummary.dependencies.join(', ')}]`);
    }
    if (packageSummary.devDependencies.length > 0) {
      pkgParts.push(`devDeps=[${packageSummary.devDependencies.join(', ')}]`);
    }
    headerLines.push(`Package: ${pkgParts.join(' | ')}`);
  }

  if (entries.length === 0) {
    headerLines.push('Files: (empty workspace)');
    return {
      packageSummary,
      files: [],
      exportsByPath,
      starReExportPaths,
      totalFilesScanned: 0,
      truncated: false,
      markdown: headerLines.join('\n'),
    };
  }

  headerLines.push(`Files (${filteredPaths.length} total):`);
  const outputLines: string[] = [...headerLines];
  let currentLength = outputLines.join('\n').length;
  let renderedCount = 0;
  let truncated = filteredPaths.length > entries.length;

  for (const entry of entries) {
    const line = formatFileLine(entry);
    const remainingAfterThis = filteredPaths.length - (renderedCount + 1);
    const reserveForOverflowNotice = remainingAfterThis > 0 ? 36 : 0;

    if (currentLength + 1 + line.length + reserveForOverflowNotice > maxChars) {
      truncated = true;
      break;
    }

    outputLines.push(line);
    currentLength += 1 + line.length;
    renderedCount += 1;
  }

  const omittedCount = filteredPaths.length - renderedCount;
  if (omittedCount > 0) {
    truncated = true;
    outputLines.push(`... and ${omittedCount} more file(s)`);
  }

  let markdown = outputLines.join('\n');
  if (markdown.length > maxChars) {
    markdown = `${markdown.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
  }

  return {
    packageSummary,
    files: entries,
    exportsByPath,
    starReExportPaths,
    totalFilesScanned: entries.length,
    truncated,
    markdown,
  };
}
