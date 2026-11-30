import path from 'node:path';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';

export type DomSyncIssueCategory = 'dom_sync' | 'build_script' | 'css';

export interface DomSyncIssue {
  readonly category: DomSyncIssueCategory;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly suggestion?: string;
}

export interface RunDomSyncCheckOptions {
  readonly touchedFiles?: readonly string[];
  readonly roleKey?: string;
}

export interface ReferencedDomSelector {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly rawCall: string;
}

export interface ReferencedDomClassSelector {
  readonly className: string;
  readonly file: string;
  readonly line: number;
  readonly rawCall: string;
}

const MIN_CSS_CONTENT_CHARS = 40;
const FRONTEND_EXTENSIONS = new Set(['.js', '.mjs']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const JSX_EXTENSIONS = new Set(['.jsx', '.tsx']);
const IGNORED_PATH_SEGMENTS = new Set(['node_modules', '.git', AGENTS_ROOT_DIR.toLowerCase()]);

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isIgnoredWorkspacePath(relPath: string): boolean {
  const segments = toPosix(relPath).toLowerCase().split('/');
  return segments.some((seg) => IGNORED_PATH_SEGMENTS.has(seg));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

function stripHtmlCommentsPreservingLines(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
}

/**
 * Masks JS single-line (`//`) and block (`/* ... *\/`) comments with spaces while preserving
 * line breaks and string literal contents so regex scans keep accurate line numbers.
 */
export function stripJsCommentsPreservingLines(code: string): string {
  let output = '';
  let i = 0;
  let quote: "'" | '"' | '`' | null = null;
  let escaped = false;

  while (i < code.length) {
    const ch = code[i] ?? '';
    const next = code[i + 1] ?? '';

    if (quote !== null) {
      output += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      output += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      output += '  ';
      i += 2;
      while (i < code.length && code[i] !== '\n') {
        output += ' ';
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      output += '  ';
      i += 2;
      while (i < code.length) {
        const cur = code[i] ?? '';
        const ahead = code[i + 1] ?? '';
        if (cur === '*' && ahead === '/') {
          output += '  ';
          i += 2;
          break;
        }
        output += cur === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    output += ch;
    i += 1;
  }

  return output;
}

function isFrontendJsCandidate(relPath: string): boolean {
  const lower = toPosix(relPath).toLowerCase();
  const ext = path.posix.extname(lower);
  if (!FRONTEND_EXTENSIONS.has(ext)) {
    return false;
  }
  if (
    lower.startsWith('src/server/') ||
    lower.startsWith('backend/') ||
    lower.startsWith('routes/') ||
    lower.startsWith('api/') ||
    lower.startsWith('scripts/') ||
    lower.startsWith('dist/')
  ) {
    return false;
  }
  if (/^(?:src\/)?server\.(?:js|mjs|cjs)$/i.test(lower)) {
    return false;
  }
  if (/^(?:build|vite\.config|next\.config|tailwind\.config)\.(?:js|mjs|cjs)$/i.test(lower)) {
    return false;
  }
  if (/\.(?:test|spec)\.(?:js|mjs|cjs)$/i.test(lower)) {
    return false;
  }
  return true;
}

function isExternalOrIgnoredRef(rawRef: string): boolean {
  const trimmed = rawRef.trim().toLowerCase();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  );
}

function buildCssCandidatePaths(htmlRelPath: string, cleanHref: string): string[] {
  const posixRef = cleanHref.replace(/\\/g, '/').trim();
  const htmlDir = path.posix.dirname(toPosix(htmlRelPath));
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
    (c) => c.length > 0 && c !== '.' && !c.startsWith('../'),
  );
}

function extractAttr(attrs: string, attrName: string): string | null {
  const doubleMatch = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs);
  if (doubleMatch?.[1] !== undefined) {
    return doubleMatch[1];
  }
  const singleMatch = new RegExp(`\\b${attrName}\\s*=\\s*'([^']*)'`, 'i').exec(attrs);
  if (singleMatch?.[1] !== undefined) {
    return singleMatch[1];
  }
  return null;
}

/**
 * Extracts all static HTML `id="..."` / `id='...'` attribute values (ignoring `data-id="..."` and comments).
 */
export function extractHtmlIds(htmlSource: string): Set<string> {
  const ids = new Set<string>();
  const cleanHtml = stripHtmlCommentsPreservingLines(htmlSource);
  const idRegex = /(?:^|[\s<])id\s*=\s*(?:"([^"\s>]+)"|'([^'\s>]+)')/gi;

  let match = idRegex.exec(cleanHtml);
  while (match !== null) {
    const value = (match[1] ?? match[2] ?? '').trim();
    if (value.length > 0) {
      ids.add(value);
    }
    match = idRegex.exec(cleanHtml);
  }
  return ids;
}

/**
 * Extracts element IDs created dynamically inside frontend JavaScript (`.id = '...'`,
 * `.setAttribute('id', '...')`, or inline HTML template literals with `id="..."`).
 */
export function extractDynamicJsIds(jsSource: string): Set<string> {
  const ids = new Set<string>();
  const scrubbed = stripJsCommentsPreservingLines(jsSource);

  const propAssignRegex = /\.id\s*=\s*['"]([A-Za-z_][A-Za-z0-9_:-]*)['"]/g;
  let propMatch = propAssignRegex.exec(scrubbed);
  while (propMatch !== null) {
    if (propMatch[1]) {
      ids.add(propMatch[1]);
    }
    propMatch = propAssignRegex.exec(scrubbed);
  }

  const setAttrRegex = /\.setAttribute\s*\(\s*['"]id['"]\s*,\s*['"]([A-Za-z_][A-Za-z0-9_:-]*)['"]\s*\)/g;
  let setAttrMatch = setAttrRegex.exec(scrubbed);
  while (setAttrMatch !== null) {
    if (setAttrMatch[1]) {
      ids.add(setAttrMatch[1]);
    }
    setAttrMatch = setAttrRegex.exec(scrubbed);
  }

  const templateIdRegex = /(?:[\s<])id\s*=\s*(?:\\?["'])([A-Za-z_][A-Za-z0-9_:-]*)(?:\\?["'])/gi;
  let tplMatch = templateIdRegex.exec(scrubbed);
  while (tplMatch !== null) {
    if (tplMatch[1]) {
      ids.add(tplMatch[1]);
    }
    tplMatch = templateIdRegex.exec(scrubbed);
  }

  return ids;
}

/**
 * Extracts `document.getElementById('...')` and `document.querySelector('#...')` selector references.
 */
export function extractDomIdQueries(
  jsSource: string,
  fileRelPath: string,
  lineOffset = 0,
): ReferencedDomSelector[] {
  const refs: ReferencedDomSelector[] = [];
  const scrubbed = stripJsCommentsPreservingLines(jsSource);

  const byIdRegex = /\bdocument\.getElementById\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_:-]*)['"]\s*\)/g;
  let idMatch = byIdRegex.exec(scrubbed);
  while (idMatch !== null) {
    if (idMatch[1]) {
      refs.push({
        id: idMatch[1],
        file: fileRelPath,
        line: lineOffset + lineAtIndex(scrubbed, idMatch.index),
        rawCall: idMatch[0],
      });
    }
    idMatch = byIdRegex.exec(scrubbed);
  }

  const queryRegex =
    /\bdocument\.querySelector(?:All)?\s*\(\s*['"]#([A-Za-z_][A-Za-z0-9_:-]*)(?:[\s>,+~:[][^'"]*)?['"]\s*\)/g;
  let qMatch = queryRegex.exec(scrubbed);
  while (qMatch !== null) {
    if (qMatch[1]) {
      refs.push({
        id: qMatch[1],
        file: fileRelPath,
        line: lineOffset + lineAtIndex(scrubbed, qMatch.index),
        rawCall: qMatch[0],
      });
    }
    qMatch = queryRegex.exec(scrubbed);
  }

  return refs;
}

/**
 * Detects missing DOM IDs queried by JS compared against known HTML + dynamic JS IDs.
 */
export function findMissingDomIds(
  queries: readonly ReferencedDomSelector[],
  knownIds: ReadonlySet<string>,
): DomSyncIssue[] {
  const issues: DomSyncIssue[] = [];
  const seen = new Set<string>();

  for (const query of queries) {
    if (knownIds.has(query.id)) {
      continue;
    }
    const dedupKey = `${query.file}:${query.id}`;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    issues.push({
      category: 'dom_sync',
      file: query.file,
      line: query.line,
      message:
        `DOM selector "#${query.id}" (${query.rawCall}) does not exist in any HTML id="..." attribute ` +
        `or dynamic JS element creation.`,
      suggestion:
        `Add id="${query.id}" to the target HTML element or update ${query.file} line ${query.line} to match the actual HTML id.`,
    });
  }

  return issues;
}

/**
 * Detects unsafe direct DOM chains such as `document.getElementById(...).onsubmit =` or `.innerHTML =`
 * without null checking or optional chaining (`?.`).
 */
export function findUnguardedDomChains(
  jsSource: string,
  fileRelPath: string,
  lineOffset = 0,
): DomSyncIssue[] {
  const issues: DomSyncIssue[] = [];
  const scrubbed = stripJsCommentsPreservingLines(jsSource);
  const unsafeChainRegex =
    /\bdocument\.(?:getElementById|querySelector)\s*\(\s*(?:'[^']*'|"[^"]*"|`[^`]*`)\s*\)\s*\.(?:(?:onsubmit|onclick|onchange|oninput|innerHTML)\s*=|addEventListener\s*\()/g;

  let match = unsafeChainRegex.exec(scrubbed);
  while (match !== null) {
    const line = lineOffset + lineAtIndex(scrubbed, match.index);
    const snippet = match[0].replace(/\s+/g, ' ').trim();
    issues.push({
      category: 'dom_sync',
      file: fileRelPath,
      line,
      message: `Unsafe unguarded DOM chain "${snippet}" may throw TypeError (Cannot read/set properties of null).`,
      suggestion:
        'Store the element in a variable and guard with `if (el) { ... }` or use optional chaining (`?.`).',
    });
    match = unsafeChainRegex.exec(scrubbed);
  }

  // Variable-bound unguarded DOM calls within 4 lines:
  // `const btn = document.querySelector('#x');` followed immediately by `btn.addEventListener(...)` without null guard.
  const varBindRegex =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\.(?:getElementById|querySelector)\s*\(\s*(?:'[^']*'|"[^"]*"|`[^`]*`)\s*\)\s*;?/g;
  const seenVarLines = new Set<string>();
  const lines = scrubbed.split(/\r?\n/);

  let bindMatch = varBindRegex.exec(scrubbed);
  while (bindMatch !== null) {
    const varName = bindMatch[1];
    if (varName !== undefined) {
      const declLineIdx = lineAtIndex(scrubbed, bindMatch.index) - 1;
      const windowLines = lines.slice(declLineIdx + 1, declLineIdx + 5);
      const escapedVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const guardRegex = new RegExp(
        `\\bif\\s*\\([^)]*\\b${escapedVar}\\b|\\b${escapedVar}\\s*\\?\\.|\\b${escapedVar}\\s*(?:&&|\\|\\|)|!\\s*${escapedVar}\\b`,
      );
      const unsafeCallRegex = new RegExp(
        `\\b${escapedVar}\\.(?:addEventListener\\s*\\(|(?:onsubmit|onclick|onchange|oninput|innerHTML)\\s*=)`,
      );

      let guarded = false;
      for (let offset = 0; offset < windowLines.length; offset += 1) {
        const candidateLine = windowLines[offset] ?? '';
        if (guardRegex.test(candidateLine)) {
          guarded = true;
          break;
        }
        if (unsafeCallRegex.test(candidateLine)) {
          const absLine = lineOffset + declLineIdx + offset + 2;
          const dedupKey = `${fileRelPath}:${absLine}:${varName}`;
          if (!seenVarLines.has(dedupKey)) {
            seenVarLines.add(dedupKey);
            issues.push({
              category: 'dom_sync',
              file: fileRelPath,
              line: absLine,
              message: `Unguarded DOM access "${varName}.addEventListener/assignment" without null check after query.`,
              suggestion: `Wrap in \`if (${varName}) { ... }\` or use \`${varName}?.addEventListener(...)\`.`,
            });
          }
          break;
        }
      }
    }
    bindMatch = varBindRegex.exec(scrubbed);
  }

  return issues;
}

/**
 * Extracts static HTML `class="..."` / `class='...'` class tokens.
 */
export function extractHtmlClasses(htmlSource: string): Set<string> {
  const classes = new Set<string>();
  const cleanHtml = stripHtmlCommentsPreservingLines(htmlSource);
  const classAttrRegex = /(?:^|[\s<])class\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

  let match = classAttrRegex.exec(cleanHtml);
  while (match !== null) {
    const rawList = match[1] ?? match[2] ?? '';
    for (const token of rawList.split(/\s+/)) {
      const cleaned = token.trim();
      if (cleaned.length > 0) {
        classes.add(cleaned);
      }
    }
    match = classAttrRegex.exec(cleanHtml);
  }
  return classes;
}

/**
 * Extracts CSS classes created or toggled dynamically inside frontend JS.
 */
export function extractDynamicJsClasses(jsSource: string): Set<string> {
  const classes = new Set<string>();
  const scrubbed = stripJsCommentsPreservingLines(jsSource);

  const classListRegex = /\.classList\.(?:add|toggle|remove|replace|contains)\s*\(([^)]+)\)/g;
  let listMatch = classListRegex.exec(scrubbed);
  while (listMatch !== null) {
    const argsText = listMatch[1] ?? '';
    for (const strMatch of argsText.matchAll(/['"]([A-Za-z_][A-Za-z0-9_-]*)['"]/g)) {
      if (strMatch[1]) classes.add(strMatch[1]);
    }
    listMatch = classListRegex.exec(scrubbed);
  }

  const classNameAssignRegex = /\.className\s*=\s*['"]([^'"]+)['"]/g;
  let nameMatch = classNameAssignRegex.exec(scrubbed);
  while (nameMatch !== null) {
    for (const token of (nameMatch[1] ?? '').split(/\s+/)) {
      if (token.trim().length > 0) classes.add(token.trim());
    }
    nameMatch = classNameAssignRegex.exec(scrubbed);
  }

  const templateClassRegex = /(?:[\s<])class\s*=\s*(?:\\?["'])([^"'\\]+)(?:\\?["'])/gi;
  let tplMatch = templateClassRegex.exec(scrubbed);
  while (tplMatch !== null) {
    for (const token of (tplMatch[1] ?? '').split(/\s+/)) {
      const clean = token.replace(/\$\{[^}]+\}/g, '').trim();
      if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(clean)) {
        classes.add(clean);
      }
    }
    tplMatch = templateClassRegex.exec(scrubbed);
  }

  return classes;
}

/**
 * Extracts `document.querySelector('.className')` and `querySelectorAll('.className')` simple class queries.
 */
export function extractDomClassQueries(
  jsSource: string,
  fileRelPath: string,
  lineOffset = 0,
): ReferencedDomClassSelector[] {
  const refs: ReferencedDomClassSelector[] = [];
  const scrubbed = stripJsCommentsPreservingLines(jsSource);
  const classQueryRegex =
    /\bdocument\.querySelector(?:All)?\s*\(\s*['"]\.([A-Za-z_][A-Za-z0-9_-]*)['"]\s*\)/g;

  let match = classQueryRegex.exec(scrubbed);
  while (match !== null) {
    if (match[1]) {
      refs.push({
        className: match[1],
        file: fileRelPath,
        line: lineOffset + lineAtIndex(scrubbed, match.index),
        rawCall: match[0],
      });
    }
    match = classQueryRegex.exec(scrubbed);
  }

  return refs;
}

export function findMissingDomClasses(
  queries: readonly ReferencedDomClassSelector[],
  knownClasses: ReadonlySet<string>,
): DomSyncIssue[] {
  const issues: DomSyncIssue[] = [];
  const seen = new Set<string>();

  for (const query of queries) {
    if (knownClasses.has(query.className)) {
      continue;
    }
    const dedupKey = `${query.file}:${query.className}`;
    if (seen.has(dedupKey)) {
      continue;
    }
    seen.add(dedupKey);
    issues.push({
      category: 'dom_sync',
      file: query.file,
      line: query.line,
      message:
        `DOM selector ".${query.className}" (${query.rawCall}) does not exist in any HTML class="..." attribute or dynamic JS class definition.`,
      suggestion:
        `Add class="${query.className}" to HTML or update ${query.file} line ${query.line} to match an existing class.`,
    });
  }

  return issues;
}

/**
 * Detects local `<script src="...">` inside `<head>` missing `defer`, `async`, or `type="module"`,
 * which runs before body DOM elements exist and triggers null `addEventListener` crashes.
 */
export function findBlockingHeadScripts(
  htmlSource: string,
  fileRelPath: string,
): DomSyncIssue[] {
  const issues: DomSyncIssue[] = [];
  const cleanHtml = stripHtmlCommentsPreservingLines(htmlSource);
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(cleanHtml);
  if (headMatch === null || headMatch[1] === undefined) {
    return issues;
  }

  const headContent = headMatch[1];
  const headStartOffset = cleanHtml.indexOf(headContent, headMatch.index);
  const scriptRegex = /<script\b([^>]*)>/gi;
  let match = scriptRegex.exec(headContent);

  while (match !== null) {
    const attrs = match[1] ?? '';
    const srcAttr = extractAttr(attrs, 'src');
    if (srcAttr !== null && !isExternalOrIgnoredRef(srcAttr)) {
      const hasDefer = /\bdefer\b/i.test(attrs);
      const hasAsync = /\basync\b/i.test(attrs);
      const typeAttr = (extractAttr(attrs, 'type') ?? '').toLowerCase();
      const isModule = typeAttr === 'module';

      if (!hasDefer && !hasAsync && !isModule) {
        const line = lineAtIndex(cleanHtml, headStartOffset + match.index);
        issues.push({
          category: 'dom_sync',
          file: fileRelPath,
          line,
          message: `Render-blocking <script src="${srcAttr}"> in <head> lacks \`defer\` or \`type="module"\` (may run before DOM elements mount).`,
          suggestion: `Add \`defer\` to <script src="${srcAttr}" defer> or move the script tag before </body>.`,
        });
      }
    }
    match = scriptRegex.exec(headContent);
  }

  return issues;
}

/**
 * Verifies that `package.json` `scripts.build` is non-blocking and never boots a persistent server or watcher.
 */
export function checkBlockingBuildScript(packageJsonContent: string): DomSyncIssue[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJsonContent);
  } catch {
    return [];
  }

  if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
    return [];
  }

  const buildScript = parsed.scripts.build;
  if (typeof buildScript !== 'string' || buildScript.trim().length === 0) {
    return [];
  }

  const segments = buildScript
    .split(/&&|\|\||;/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  for (const segment of segments) {
    const isSyntaxOnlyCheck = /\s(?:-c|--check)\b/i.test(segment);
    const runsBlockingWatcher =
      /\b(?:nodemon|ts-node-dev)\b/i.test(segment) ||
      /\btsx\s+watch\b/i.test(segment) ||
      /\bnode\s+--watch\b/i.test(segment) ||
      /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:start|dev)\b/i.test(segment) ||
      /\b(?:next|vite|webpack-dev-server)\s+dev\b/i.test(segment) ||
      /\bvite\s+preview\b/i.test(segment);
    const runsServerDirectly =
      !isSyntaxOnlyCheck &&
      !/\s(?:-e|--eval|-p|--print)\b/i.test(segment) &&
      /\b(?:node|tsx)\s+(?:[^\s"']+\s+)*(?:[^\s"']*\/)?(?:server|dev-server)\.(?:m?js|cjs|ts|mts)\b/i.test(
        segment,
      );

    if (runsBlockingWatcher || runsServerDirectly) {
      return [
        {
          category: 'build_script',
          file: 'package.json',
          message:
            `Blocking "build" script detected ("${buildScript}"). ` +
            `"scripts.build" must exit cleanly instead of starting a persistent server or file watcher.`,
          suggestion:
            'Set "build" to a finite command (e.g. `node -e "process.exit(0)"`, `node build.mjs`, or `node --check server.mjs`), and put server execution in "start".',
        },
      ];
    }
  }

  return [];
}

/**
 * Checks linked `.css` files from HTML for suspicious truncation/overwrite (< 40 trimmed chars).
 */
export async function checkCssContentRegression(
  sandbox: FileSandboxTool,
  htmlFilesWithContent: ReadonlyMap<string, string>,
): Promise<DomSyncIssue[]> {
  const issues: DomSyncIssue[] = [];
  const checkedCssPaths = new Set<string>();

  for (const [htmlPath, htmlContent] of htmlFilesWithContent.entries()) {
    const cleanHtml = stripHtmlCommentsPreservingLines(htmlContent);
    const linkRegex = /<link\b([^>]*)>/gi;
    let match = linkRegex.exec(cleanHtml);

    while (match !== null) {
      const attrs = match[1] ?? '';
      const relAttr = (extractAttr(attrs, 'rel') ?? '').toLowerCase();
      const hrefAttr = extractAttr(attrs, 'href');
      if (hrefAttr === null || isExternalOrIgnoredRef(hrefAttr)) {
        match = linkRegex.exec(cleanHtml);
        continue;
      }

      const cleanHref = (hrefAttr.trim().split(/[?#]/)[0] ?? '').trim();
      const isStylesheet =
        relAttr.split(/\s+/).includes('stylesheet') || cleanHref.toLowerCase().endsWith('.css');

      if (!isStylesheet || cleanHref.length === 0) {
        match = linkRegex.exec(cleanHtml);
        continue;
      }

      const candidates = buildCssCandidatePaths(htmlPath, cleanHref);
      for (const candidate of candidates) {
        if (!(await sandbox.exists(candidate))) {
          continue;
        }
        if (checkedCssPaths.has(candidate)) {
          break;
        }
        checkedCssPaths.add(candidate);

        try {
          const cssContent = await sandbox.readFile(candidate);
          const trimmedLen = cssContent.trim().length;
          if (trimmedLen < MIN_CSS_CONTENT_CHARS) {
            issues.push({
              category: 'css',
              file: candidate,
              line: lineAtIndex(cleanHtml, match.index),
              message:
                `CSS Regression Guard: "${candidate}" linked by "${htmlPath}" is unexpectedly empty or truncated ` +
                `(${trimmedLen} chars < ${MIN_CSS_CONTENT_CHARS}).`,
              suggestion:
                `Restore full styling rules inside "${candidate}" instead of overwriting or clearing CSS.`,
            });
          }
        } catch {
          // Ignore transient read issues; existence check ran above.
        }
        break;
      }

      match = linkRegex.exec(cleanHtml);
    }
  }

  return issues;
}

export function isReactOrJsxWorkspace(
  allFiles: readonly string[],
  packageJsonContent: string | null,
  jsContents: readonly string[],
): boolean {
  if (allFiles.some((f) => JSX_EXTENSIONS.has(path.posix.extname(toPosix(f).toLowerCase())))) {
    return true;
  }

  if (packageJsonContent !== null) {
    try {
      const parsed = JSON.parse(packageJsonContent) as unknown;
      if (isRecord(parsed)) {
        const deps = isRecord(parsed.dependencies) ? parsed.dependencies : {};
        const devDeps = isRecord(parsed.devDependencies) ? parsed.devDependencies : {};
        const pkgNames = [...Object.keys(deps), ...Object.keys(devDeps)];
        if (pkgNames.some((name) => ['react', 'react-dom', 'next', 'preact'].includes(name))) {
          return true;
        }
      }
    } catch {
      // Malformed package.json is handled elsewhere.
    }
  }

  return jsContents.some((code) =>
    /(?:\bReactDOM\.|\bcreateRoot\s*\(|\bfrom\s+['"]react['"]|\bfrom\s+['"]react-dom)/i.test(code),
  );
}

/**
 * Runs deterministic DOM Selector Sync, Defensive JS Null-Chain, Non-Blocking Build Script,
 * and CSS Regression checks for generated projects.
 */
export async function runDomSyncAndBuildCheck(
  sandbox: FileSandboxTool,
  options: RunDomSyncCheckOptions = {},
): Promise<DomSyncIssue[]> {
  const issues: DomSyncIssue[] = [];
  const allFiles = (await sandbox.listFiles())
    .map(toPosix)
    .filter((f) => !isIgnoredWorkspacePath(f));

  const pkgContent = (await sandbox.exists('package.json'))
    ? await sandbox.readFile('package.json').catch(() => null)
    : null;

  if (pkgContent !== null) {
    issues.push(...checkBlockingBuildScript(pkgContent));
  }

  // Backend Dev only owns server/package.json; skip frontend HTML/CSS/DOM checks so backend cannot be blocked on frontend issues.
  if (options.roleKey === 'backend_dev') {
    return issues;
  }

  const htmlPaths = allFiles.filter((f) =>
    HTML_EXTENSIONS.has(path.posix.extname(f.toLowerCase())),
  );
  if (htmlPaths.length === 0) {
    return issues;
  }

  const htmlFilesWithContent = new Map<string, string>();
  const allHtmlIds = new Set<string>();
  const allHtmlClasses = new Set<string>();
  const inlineScriptBlocks: Array<{ readonly file: string; readonly code: string; readonly lineOffset: number }> = [];

  for (const htmlPath of htmlPaths) {
    let content = '';
    try {
      content = await sandbox.readFile(htmlPath);
    } catch {
      continue;
    }
    htmlFilesWithContent.set(htmlPath, content);
    for (const id of extractHtmlIds(content)) {
      allHtmlIds.add(id);
    }
    for (const cls of extractHtmlClasses(content)) {
      allHtmlClasses.add(cls);
    }
    issues.push(...findBlockingHeadScripts(content, htmlPath));

    const cleanHtml = stripHtmlCommentsPreservingLines(content);
    const inlineScriptRegex = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let sMatch = inlineScriptRegex.exec(cleanHtml);
    while (sMatch !== null) {
      const body = sMatch[1] ?? '';
      if (body.trim().length > 0) {
        const tagEndOffset = sMatch.index + sMatch[0].indexOf('>') + 1;
        inlineScriptBlocks.push({
          file: htmlPath,
          code: body,
          lineOffset: lineAtIndex(cleanHtml, tagEndOffset) - 1,
        });
      }
      sMatch = inlineScriptRegex.exec(cleanHtml);
    }
  }

  issues.push(...(await checkCssContentRegression(sandbox, htmlFilesWithContent)));

  const frontendJsPaths = allFiles.filter(isFrontendJsCandidate);
  const frontendJsSources: Array<{ readonly file: string; readonly code: string; readonly lineOffset: number }> = [
    ...inlineScriptBlocks,
  ];

  for (const jsPath of frontendJsPaths) {
    try {
      const code = await sandbox.readFile(jsPath);
      frontendJsSources.push({ file: jsPath, code, lineOffset: 0 });
    } catch {
      // Skip unreadable file.
    }
  }

  if (frontendJsSources.length === 0) {
    return issues;
  }

  if (
    isReactOrJsxWorkspace(
      allFiles,
      pkgContent,
      frontendJsSources.map((item) => item.code),
    )
  ) {
    return issues;
  }

  const knownIds = new Set<string>(allHtmlIds);
  const knownClasses = new Set<string>(allHtmlClasses);
  for (const src of frontendJsSources) {
    for (const dynId of extractDynamicJsIds(src.code)) {
      knownIds.add(dynId);
    }
    for (const dynCls of extractDynamicJsClasses(src.code)) {
      knownClasses.add(dynCls);
    }
  }

  const allQueries: ReferencedDomSelector[] = [];
  const allClassQueries: ReferencedDomClassSelector[] = [];
  for (const src of frontendJsSources) {
    allQueries.push(...extractDomIdQueries(src.code, src.file, src.lineOffset));
    allClassQueries.push(...extractDomClassQueries(src.code, src.file, src.lineOffset));
    issues.push(...findUnguardedDomChains(src.code, src.file, src.lineOffset));
  }

  issues.push(...findMissingDomIds(allQueries, knownIds));
  issues.push(...findMissingDomClasses(allClassQueries, knownClasses));
  return issues;
}
