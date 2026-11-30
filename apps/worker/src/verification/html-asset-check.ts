import path from 'node:path';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';
import type { SelfCheckIssue } from './dev-self-check.js';

export interface HtmlLocalAssetRef {
  readonly tag: 'script' | 'link' | 'img';
  readonly rawRef: string;
  readonly cleanRef: string;
  readonly line: number;
}

export interface HtmlAssetCheckOptions {
  readonly touchedFiles?: readonly string[];
  readonly maxIssues?: number;
}

const DEFAULT_MAX_HTML_ASSET_ISSUES = 15;
const IGNORED_LINK_REL_PATTERN =
  /\b(?:preconnect|dns-prefetch|canonical|alternate|license|author|search|pingback)\b/i;

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function lineAtIndex(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') {
      line += 1;
    }
  }
  return line;
}

function blankNonNewlines(segment: string): string {
  return segment.replace(/[^\n]/g, ' ');
}

function sanitizeHtmlForTagScan(rawHtml: string): string {
  // Preserve line breaks while masking comments and inline script bodies so string templates inside <script>
  // cannot cause false positives for <link> or <img> tag checks.
  const withoutComments = rawHtml.replace(/<!--[\s\S]*?-->/g, blankNonNewlines);
  return withoutComments.replace(
    /<script\b(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?<\/script>/gi,
    blankNonNewlines,
  );
}

export function isExternalOrIgnoredAssetRef(rawRef: string): boolean {
  const trimmed = rawRef.trim();
  if (trimmed.length === 0) {
    return true;
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('//') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('#')
  ) {
    return true;
  }

  if (
    trimmed.includes('{{') ||
    trimmed.includes('}}') ||
    trimmed.includes('${') ||
    trimmed.includes('<%') ||
    trimmed.includes('%>')
  ) {
    return true;
  }

  return false;
}

function extractAttrValue(attrs: string, attrName: 'src' | 'href' | 'rel'): string | null {
  const regex = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = regex.exec(attrs);
  if (match === null) {
    return null;
  }
  return match[1] ?? match[2] ?? null;
}

export function extractHtmlLocalAssetRefs(htmlContent: string): HtmlLocalAssetRef[] {
  const scanned = sanitizeHtmlForTagScan(htmlContent);
  const refs: HtmlLocalAssetRef[] = [];

  const tagRegex = /<(script|link|img)\b([^>]*)>/gi;
  let match: RegExpExecArray | null = tagRegex.exec(scanned);

  while (match !== null) {
    const tagRaw = match[1]?.toLowerCase();
    const attrs = match[2] ?? '';
    const line = lineAtIndex(scanned, match.index);

    if (tagRaw === 'script' || tagRaw === 'img') {
      const srcVal = extractAttrValue(attrs, 'src');
      if (srcVal !== null && !isExternalOrIgnoredAssetRef(srcVal)) {
        const cleanRef = (srcVal.trim().split(/[?#]/)[0] ?? '').trim();
        if (cleanRef.length > 0) {
          refs.push({
            tag: tagRaw,
            rawRef: srcVal.trim(),
            cleanRef,
            line,
          });
        }
      }
    } else if (tagRaw === 'link') {
      const relVal = extractAttrValue(attrs, 'rel') ?? '';
      if (!IGNORED_LINK_REL_PATTERN.test(relVal)) {
        const hrefVal = extractAttrValue(attrs, 'href');
        if (hrefVal !== null && !isExternalOrIgnoredAssetRef(hrefVal)) {
          const cleanRef = (hrefVal.trim().split(/[?#]/)[0] ?? '').trim();
          if (cleanRef.length > 0) {
            refs.push({
              tag: 'link',
              rawRef: hrefVal.trim(),
              cleanRef,
              line,
            });
          }
        }
      }
    }

    match = tagRegex.exec(scanned);
  }

  return refs;
}

function isAlwaysIgnoredHtmlPath(relPath: string): boolean {
  const normalized = toPosix(relPath).replace(/^\.\//, '');
  const segments = normalized.toLowerCase().split('/');
  if (
    segments.includes('node_modules') ||
    segments.includes('.git') ||
    segments.includes(AGENTS_ROOT_DIR.toLowerCase())
  ) {
    return true;
  }
  return normalized.toLowerCase().startsWith('dist/assets/');
}

function buildAssetCandidatePaths(htmlRelPath: string, cleanRef: string): string[] {
  const posixRef = toPosix(cleanRef);
  const htmlDir = path.posix.dirname(toPosix(htmlRelPath).replace(/^\.\//, ''));
  const strippedLeading = posixRef.replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
  const candidates: string[] = [];

  if (posixRef.startsWith('/')) {
    if (strippedLeading.length > 0) {
      candidates.push(strippedLeading);
      if (htmlDir !== '.') {
        candidates.push(path.posix.join(htmlDir, strippedLeading));
      }
      candidates.push(path.posix.join('public', strippedLeading));
      candidates.push(path.posix.join('dist', strippedLeading));
    }
  } else {
    const joined = htmlDir === '.' ? posixRef : path.posix.join(htmlDir, posixRef);
    const normalizedJoined = path.posix.normalize(joined);
    if (normalizedJoined !== '..' && !normalizedJoined.startsWith('../')) {
      candidates.push(normalizedJoined);
    }
    if (!posixRef.startsWith('..') && strippedLeading.length > 0) {
      candidates.push(strippedLeading);
      candidates.push(path.posix.join('public', strippedLeading));
      candidates.push(path.posix.join('dist', strippedLeading));
    }
  }

  return Array.from(new Set(candidates)).filter(
    (candidate) => candidate.length > 0 && candidate !== '.' && !candidate.startsWith('../'),
  );
}

async function resolveTargetHtmlFiles(
  sandbox: FileSandboxTool,
  touchedFiles?: readonly string[],
): Promise<string[]> {
  const allFiles = await sandbox.listFiles();
  const nonIgnoredHtml = allFiles
    .map((f) => toPosix(f))
    .filter((f) => /\.html?$/i.test(f) && !isAlwaysIgnoredHtmlPath(f));

  const touchedHtmlSet = new Set(
    (touchedFiles ?? [])
      .map((f) => toPosix(f).replace(/^\.\//, ''))
      .filter((f) => /\.html?$/i.test(f) && !isAlwaysIgnoredHtmlPath(f)),
  );

  const nonDistHtml = nonIgnoredHtml.filter(
    (f) => !f.toLowerCase().startsWith('dist/') || touchedHtmlSet.has(f),
  );

  if (nonDistHtml.length > 0) {
    return Array.from(new Set(nonDistHtml)).sort();
  }

  return Array.from(new Set(nonIgnoredHtml)).sort();
}

/**
 * Deterministic Local HTML Asset Reference Checker:
 * Scans workspace `.html` files (excluding `.poh-agents/`, `node_modules/`, `.git/`, and `dist/assets/`)
 * for `<script src>`, `<link href>`, and local `<img src>` tags, reporting missing local files with line numbers.
 */
export async function runHtmlAssetCheck(
  sandbox: FileSandboxTool,
  options: HtmlAssetCheckOptions = {},
): Promise<SelfCheckIssue[]> {
  const maxIssues = options.maxIssues ?? DEFAULT_MAX_HTML_ASSET_ISSUES;
  const htmlFiles = await resolveTargetHtmlFiles(sandbox, options.touchedFiles);
  const issues: SelfCheckIssue[] = [];

  for (const htmlRelPath of htmlFiles) {
    if (issues.length >= maxIssues) {
      break;
    }

    let content: string;
    try {
      content = await sandbox.readFile(htmlRelPath);
    } catch {
      continue;
    }

    const refs = extractHtmlLocalAssetRefs(content);
    for (const ref of refs) {
      if (issues.length >= maxIssues) {
        break;
      }

      const candidates = buildAssetCandidatePaths(htmlRelPath, ref.cleanRef);
      let foundExisting = false;

      for (const candidate of candidates) {
        try {
          await sandbox.resolveSafePath(candidate);
          if (await sandbox.exists(candidate)) {
            foundExisting = true;
            break;
          }
        } catch {
          // Ignore unsafe or escaping candidate paths
        }
      }

      if (!foundExisting) {
        const normalizedRef = ref.cleanRef.replace(/^\/+/, '').replace(/^(?:\.\/)+/, '') || ref.cleanRef;
        issues.push({
          category: 'missing_asset',
          file: htmlRelPath,
          line: ref.line,
          message: `Broken local asset reference "${ref.rawRef}" in ${htmlRelPath}:${ref.line}. File does not exist in workspace. Either create "${normalizedRef}" or remove/update this tag.`,
          suggestion: `Either create "${normalizedRef}" or remove/fix the broken <${ref.tag}> tag in "${htmlRelPath}".`,
        });
      }
    }
  }

  return issues;
}
