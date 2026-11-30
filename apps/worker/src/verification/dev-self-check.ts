import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  extractFileExports,
  shouldIgnoreRepoMapPath,
  stripJsComments,
  type ExtractedExportInfo,
} from '../context/repo-map-builder.js';
import { loadApiContract } from '../contracts/contract-loader.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { verifyApiContractStatic } from './contract-verifier.js';
import { runDomSyncAndBuildCheck } from './dom-sync-check.js';
import { runHtmlAssetCheck } from './html-asset-check.js';
import {
  loadWorkspaceStackProfile,
  validateStackCompliance,
  type StackProfile,
} from './stack-adapter.js';

const execFileAsync = promisify(execFile);

const NODE_SYNTAX_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const IMPORT_SCAN_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);
const NODE_CHECK_TIMEOUT_MS = 5_000;
const PYTHON_CHECK_TIMEOUT_MS = 8_000;
const TSC_CHECK_TIMEOUT_MS = 25_000;
const MAX_TSC_ERRORS = 10;
const MAX_FEEDBACK_CHARS = 2_200;

export type SelfCheckCategory =
  | 'json'
  | 'syntax'
  | 'import'
  | 'export'
  | 'typecheck'
  | 'missing_asset'
  | 'dom_sync'
  | 'build_script'
  | 'css'
  | 'stack_drift';

export interface SelfCheckIssue {
  readonly category: SelfCheckCategory;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly suggestion?: string;
}

export interface SelfCheckResult {
  readonly passed: boolean;
  readonly checkedFiles: readonly string[];
  readonly issues: readonly SelfCheckIssue[];
  readonly signature: string;
  readonly formattedFeedback: string;
}

export interface RunDevSelfCheckOptions {
  readonly touchedFiles?: readonly string[];
  readonly roleKey?: string;
  readonly projectPrompt?: string;
  readonly stackProfile?: StackProfile;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function extractNodeScriptTargetFiles(scriptBody: string): string[] {
  const trimmed = scriptBody.trim();
  const match = /^node\s+(.+)$/i.exec(trimmed);
  if (match === null || match[1] === undefined) {
    return [];
  }
  const tokens = match[1].trim().split(/\s+/);
  const targets: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (token.length === 0) {
      continue;
    }
    if (token === '-e' || token === '--eval' || token === '-p' || token === '--print') {
      return [];
    }
    if (token.startsWith('-')) {
      continue;
    }
    if (/^[a-zA-Z0-9._/@\\-]+\.(?:mjs|cjs|js)$/i.test(token)) {
      targets.push(toPosix(token.replace(/^\.\//, '')));
    }
  }
  return targets;
}

async function checkJsonFiles(
  sandbox: FileSandboxTool,
  touchedFiles: readonly string[],
  issues: SelfCheckIssue[],
): Promise<void> {
  const jsonTargets = new Set<string>();
  if (await sandbox.exists('package.json')) {
    jsonTargets.add('package.json');
  }
  if (await sandbox.exists('tsconfig.json')) {
    jsonTargets.add('tsconfig.json');
  }
  for (const rel of touchedFiles) {
    if (rel.toLowerCase().endsWith('.json') && (await sandbox.exists(rel))) {
      jsonTargets.add(rel);
    }
  }

  for (const jsonPath of jsonTargets) {
    let raw = '';
    try {
      raw = await sandbox.readFile(jsonPath);
    } catch {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push({
        category: 'json',
        file: jsonPath,
        message: `Invalid JSON: ${reason}`,
        suggestion: `Fix JSON syntax in "${jsonPath}" (check trailing commas, quotes, or brackets).`,
      });
      continue;
    }

    if (jsonPath === 'package.json' && isRecord(parsed) && isRecord(parsed.scripts)) {
      for (const [scriptName, scriptVal] of Object.entries(parsed.scripts)) {
        if (typeof scriptVal !== 'string') {
          continue;
        }
        const referencedFiles = extractNodeScriptTargetFiles(scriptVal);
        for (const refFile of referencedFiles) {
          let exists = false;
          try {
            exists = await sandbox.exists(refFile);
          } catch {
            exists = false;
          }
          if (!exists) {
            issues.push({
              category: 'json',
              file: 'package.json',
              message: `Script "${scriptName}" references missing file "${refFile}".`,
              suggestion: `Create "${refFile}" or update scripts.${scriptName} in package.json to point to an existing file.`,
            });
          }
        }
      }
    }
  }
}

function parseNodeCheckError(
  stderr: string,
  relPath: string,
): { readonly line?: number; readonly message: string } {
  const cleaned = stderr.trim();
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const firstLine = lines[0] ?? '';
  const lineMatch = /:(\d+)(?::\d+)?$/.exec(firstLine);
  const lineNum = lineMatch?.[1] !== undefined ? Number.parseInt(lineMatch[1], 10) : undefined;
  const errorLine =
    lines.find((l) => /SyntaxError|ReferenceError|Error:/i.test(l)) ??
    lines[lines.length - 1] ??
    `Syntax check failed for "${relPath}".`;

  return {
    ...(lineNum !== undefined && Number.isFinite(lineNum) ? { line: lineNum } : {}),
    message: errorLine.trim().slice(0, 240),
  };
}

function parsePythonCompileError(
  stderr: string,
  relPath: string,
): { readonly line?: number; readonly message: string } {
  const cleaned = stderr.trim();
  const lineMatch = /,\s*line\s+(\d+)/i.exec(cleaned) ?? /:(\d+):/.exec(cleaned);
  const lineNum = lineMatch?.[1] !== undefined ? Number.parseInt(lineMatch[1], 10) : undefined;
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const errorLine =
    lines.find((l) => /(?:SyntaxError|IndentationError|TabError):/i.test(l)) ??
    lines[lines.length - 1] ??
    `Python syntax error in "${relPath}".`;

  return {
    ...(lineNum !== undefined && Number.isFinite(lineNum) ? { line: lineNum } : {}),
    message: errorLine.trim().slice(0, 240),
  };
}

async function runPythonSyntaxCheck(
  sandbox: FileSandboxTool,
  pyFiles: readonly string[],
  issues: SelfCheckIssue[],
): Promise<void> {
  const candidates: ReadonlyArray<{ readonly cmd: string; readonly prefix: readonly string[] }> =
    process.platform === 'win32'
      ? [
          { cmd: 'python', prefix: [] },
          { cmd: 'py', prefix: ['-3'] },
          { cmd: 'python3', prefix: [] },
        ]
      : [
          { cmd: 'python3', prefix: [] },
          { cmd: 'python', prefix: [] },
        ];

  let activeRunner: { readonly cmd: string; readonly prefix: readonly string[] } | null = null;
  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate.cmd, [...candidate.prefix, '--version'], {
        cwd: sandbox.projectRoot,
        timeout: 4_000,
        windowsHide: true,
      });
      activeRunner = candidate;
      break;
    } catch {
      // Try next Python executable candidate
    }
  }

  if (activeRunner === null) {
    return;
  }

  for (const relPath of pyFiles) {
    let absPath: string;
    try {
      if (!(await sandbox.exists(relPath))) {
        continue;
      }
      absPath = await sandbox.resolveSafePath(relPath);
    } catch {
      continue;
    }

    try {
      await execFileAsync(
        activeRunner.cmd,
        [...activeRunner.prefix, '-m', 'py_compile', absPath],
        {
          cwd: sandbox.projectRoot,
          timeout: PYTHON_CHECK_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 512 * 1024,
        },
      );
    } catch (error: unknown) {
      const stderr =
        typeof error === 'object' &&
        error !== null &&
        'stderr' in error &&
        typeof error.stderr === 'string'
          ? error.stderr
          : error instanceof Error
            ? error.message
            : String(error);

      const parsed = parsePythonCompileError(stderr, relPath);
      issues.push({
        category: 'syntax',
        file: relPath,
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        message: parsed.message,
        suggestion: `Fix Python syntax in "${relPath}"${parsed.line !== undefined ? ` around line ${parsed.line}` : ''}.`,
      });
    }
  }
}

async function runNodeSyntaxCheck(
  sandbox: FileSandboxTool,
  targetFiles: readonly string[],
  issues: SelfCheckIssue[],
): Promise<void> {
  for (const relPath of targetFiles) {
    const ext = path.extname(relPath).toLowerCase();
    if (!NODE_SYNTAX_EXTENSIONS.has(ext)) {
      continue;
    }

    let absPath: string;
    try {
      if (!(await sandbox.exists(relPath))) {
        continue;
      }
      absPath = await sandbox.resolveSafePath(relPath);
    } catch {
      continue;
    }

    try {
      await execFileAsync(process.execPath, ['--check', absPath], {
        cwd: sandbox.projectRoot,
        timeout: NODE_CHECK_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 512 * 1024,
      });
    } catch (error: unknown) {
      const stderr =
        typeof error === 'object' &&
        error !== null &&
        'stderr' in error &&
        typeof error.stderr === 'string'
          ? error.stderr
          : error instanceof Error
            ? error.message
            : String(error);

      const parsed = parseNodeCheckError(stderr, relPath);
      issues.push({
        category: 'syntax',
        file: relPath,
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        message: parsed.message,
        suggestion: `Fix the syntax error in "${relPath}"${parsed.line !== undefined ? ` around line ${parsed.line}` : ''}.`,
      });
    }
  }
}

interface ParsedRelativeImport {
  readonly specifier: string;
  readonly line: number;
  readonly namedImports: readonly string[];
}

function parseNamedSpecifiers(clause: string): string[] {
  const names: string[] = [];
  for (const rawPart of clause.split(',')) {
    const cleaned = rawPart.replace(/^\s*type\s+/, '').trim();
    if (cleaned.length === 0) {
      continue;
    }
    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+[A-Za-z_$][\w$]*$/.exec(cleaned);
    if (asMatch !== null && asMatch[1] !== undefined) {
      names.push(asMatch[1]);
    } else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) {
      names.push(cleaned);
    }
  }
  return names;
}

function scanRelativeImports(source: string): ParsedRelativeImport[] {
  const cleaned = stripJsComments(source);
  const results: ParsedRelativeImport[] = [];

  // ESM import ... from './...' or export { ... } from './...'
  const esmRegex =
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g;
  for (const match of cleaned.matchAll(esmRegex)) {
    const fullMatch = match[0] ?? '';
    const specifier = match[1];
    if (specifier === undefined || match.index === undefined) {
      continue;
    }

    const line = lineAtIndex(cleaned, match.index);
    const namedImports: string[] = [];

    // Extract named import list only for `import ... { a, b } from '...'`
    if (fullMatch.startsWith('import')) {
      const braceMatch = /\{([^}]+)\}/.exec(fullMatch);
      if (braceMatch?.[1] !== undefined) {
        namedImports.push(...parseNamedSpecifiers(braceMatch[1]));
      }
    }

    results.push({ specifier, line, namedImports });
  }

  // CommonJS require('./...')
  const requireRegex = /\brequire\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g;
  for (const match of cleaned.matchAll(requireRegex)) {
    const specifier = match[1];
    if (specifier === undefined || match.index === undefined) {
      continue;
    }
    results.push({
      specifier,
      line: lineAtIndex(cleaned, match.index),
      namedImports: [],
    });
  }

  return results;
}

async function resolveRelativeImportPath(
  sandbox: FileSandboxTool,
  importerRelPath: string,
  specifier: string,
): Promise<string | null> {
  const importerDir = path.posix.dirname(toPosix(importerRelPath));
  const rawJoined = path.posix.normalize(path.posix.join(importerDir, specifier));
  const candidates: string[] = [rawJoined];

  const ext = path.posix.extname(rawJoined).toLowerCase();
  if (ext.length === 0) {
    for (const tryExt of ['.ts', '.tsx', '.mjs', '.js', '.cjs', '.jsx']) {
      candidates.push(`${rawJoined}${tryExt}`);
    }
    for (const tryIdx of [
      '/index.ts',
      '/index.tsx',
      '/index.mjs',
      '/index.js',
      '/index.cjs',
      '/index.jsx',
    ]) {
      candidates.push(`${rawJoined}${tryIdx}`);
    }
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    // Support TypeScript NodeNext style `import './foo.js'` resolving to `foo.ts` / `foo.tsx`
    const stem = rawJoined.slice(0, -ext.length);
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`);
  }

  for (const candidate of candidates) {
    try {
      if (await sandbox.exists(candidate)) {
        return candidate;
      }
    } catch {
      // Escapes sandbox or invalid path -> reject as unresolved
    }
  }

  return null;
}

async function checkRelativeImportsAndExports(
  sandbox: FileSandboxTool,
  targetFiles: readonly string[],
  issues: SelfCheckIssue[],
): Promise<void> {
  const exportCache = new Map<string, ExtractedExportInfo>();

  const loadExportsForFile = async (relPath: string): Promise<ExtractedExportInfo> => {
    const cached = exportCache.get(relPath);
    if (cached !== undefined) {
      return cached;
    }
    const content = await sandbox.readFile(relPath);
    const info = extractFileExports(content, relPath);
    exportCache.set(relPath, info);
    return info;
  };

  for (const relPath of targetFiles) {
    const ext = path.extname(relPath).toLowerCase();
    if (!IMPORT_SCAN_EXTENSIONS.has(ext)) {
      continue;
    }

    let source: string;
    try {
      if (!(await sandbox.exists(relPath))) {
        continue;
      }
      source = await sandbox.readFile(relPath);
    } catch {
      continue;
    }

    const imports = scanRelativeImports(source);
    for (const imp of imports) {
      const resolvedTarget = await resolveRelativeImportPath(sandbox, relPath, imp.specifier);
      if (resolvedTarget === null) {
        issues.push({
          category: 'import',
          file: relPath,
          line: imp.line,
          message: `Cannot resolve relative import "${imp.specifier}".`,
          suggestion: `Verify the target file exists inside the workspace or fix the relative path in "${relPath}".`,
        });
        continue;
      }

      const targetExt = path.extname(resolvedTarget).toLowerCase();
      if (imp.namedImports.length === 0 || !IMPORT_SCAN_EXTENSIONS.has(targetExt)) {
        continue;
      }

      const targetExports = await loadExportsForFile(resolvedTarget);
      if (targetExports.hasStarReExport) {
        continue;
      }

      const exportSet = new Set<string>(targetExports.exports);
      for (const symbol of imp.namedImports) {
        if (!exportSet.has(symbol)) {
          const available =
            targetExports.exports.length > 0 ? targetExports.exports.join(', ') : '(none)';
          issues.push({
            category: 'export',
            file: relPath,
            line: imp.line,
            message: `Named import "${symbol}" is not exported by "${resolvedTarget}".`,
            suggestion: `Available exports in "${resolvedTarget}": ${available}.`,
          });
        }
      }
    }
  }
}

async function runConditionalTscCheck(
  sandbox: FileSandboxTool,
  issues: SelfCheckIssue[],
): Promise<void> {
  if (!(await sandbox.exists('tsconfig.json'))) {
    return;
  }

  const tscBinRel =
    process.platform === 'win32' ? 'node_modules/.bin/tsc.cmd' : 'node_modules/.bin/tsc';
  let tscAbsPath: string;
  try {
    if (!(await sandbox.exists(tscBinRel))) {
      return;
    }
    tscAbsPath = await sandbox.resolveSafePath(tscBinRel);
  } catch {
    return;
  }

  try {
    await execFileAsync(tscAbsPath, ['--noEmit', '--pretty', 'false'], {
      cwd: sandbox.projectRoot,
      timeout: TSC_CHECK_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
  } catch (error: unknown) {
    const stdout =
      typeof error === 'object' &&
      error !== null &&
      'stdout' in error &&
      typeof error.stdout === 'string'
        ? error.stdout
        : '';
    const stderr =
      typeof error === 'object' &&
      error !== null &&
      'stderr' in error &&
      typeof error.stderr === 'string'
        ? error.stderr
        : '';
    const combined = `${stdout}\n${stderr}`.trim();
    const errorLines = combined
      .split(/\r?\n/)
      .filter((line) => /\berror\s+TS\d+:/i.test(line))
      .slice(0, MAX_TSC_ERRORS);

    if (errorLines.length === 0) {
      issues.push({
        category: 'typecheck',
        file: 'tsconfig.json',
        message: (combined || 'TypeScript typecheck failed.').slice(0, 240),
      });
      return;
    }

    for (const errLine of errorLines) {
      const parsed = /^(.+?)\((\d+),\d+\):\s*(error\s+TS\d+:\s*.+)$/i.exec(errLine.trim());
      if (parsed !== null && parsed[1] !== undefined && parsed[2] !== undefined && parsed[3] !== undefined) {
        const lineNum = Number.parseInt(parsed[2], 10);
        issues.push({
          category: 'typecheck',
          file: toPosix(parsed[1]),
          ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
          message: parsed[3].trim().slice(0, 240),
        });
      } else {
        issues.push({
          category: 'typecheck',
          file: 'tsconfig.json',
          message: errLine.trim().slice(0, 240),
        });
      }
    }
  }
}

function buildIssueSignature(issues: readonly SelfCheckIssue[]): string {
  if (issues.length === 0) {
    return 'ok';
  }
  const tokens = issues.map((issue) => {
    const normalizedMsg = issue.message
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/\d+/g, '#')
      .trim()
      .slice(0, 100);
    return `${issue.category}|${issue.file}|${issue.line ?? 0}|${normalizedMsg}`;
  });
  return Array.from(new Set(tokens)).sort().join(';;');
}

function formatSelfCheckFeedback(issues: readonly SelfCheckIssue[]): string {
  if (issues.length === 0) {
    return 'All self-checks passed.';
  }

  const lines: string[] = [`Found ${issues.length} blocking issue(s) during deterministic self-check:`];
  for (const issue of issues) {
    const loc = issue.line !== undefined ? `${issue.file}:${issue.line}` : issue.file;
    const hint = issue.suggestion !== undefined ? ` (${issue.suggestion})` : '';
    lines.push(`- [${issue.category.toUpperCase()}] ${loc}: ${issue.message}${hint}`);
  }

  const joined = lines.join('\n');
  if (joined.length <= MAX_FEEDBACK_CHARS) {
    return joined;
  }
  return `${joined.slice(0, MAX_FEEDBACK_CHARS - 3).trimEnd()}...`;
}

/**
 * Runs fast, deterministic static & syntax verification inside `FileSandboxTool` without
 * executing user code or starting long-running servers:
 * 1. JSON parse & package.json script file existence check
 * 2. `node --check` syntax validation for `.js`/`.mjs`/`.cjs`
 * 3. Static relative import existence & named export cross-check
 * 4. Conditional local `tsc --noEmit` when `tsconfig.json` + local `tsc` exist
 */
export async function runDevSelfCheck(
  sandbox: FileSandboxTool,
  options: RunDevSelfCheckOptions = {},
): Promise<SelfCheckResult> {
  const requested = (options.touchedFiles ?? [])
    .map((file) => toPosix(file).trim())
    .filter((file) => file.length > 0 && !shouldIgnoreRepoMapPath(file));

  let targetFiles: string[];
  if (requested.length > 0) {
    targetFiles = Array.from(new Set(requested)).sort();
  } else {
    const allFiles = await sandbox.listFiles();
    targetFiles = allFiles.filter((file) => !shouldIgnoreRepoMapPath(file)).sort();
  }

  const issues: SelfCheckIssue[] = [];

  await checkJsonFiles(sandbox, targetFiles, issues);
  await runNodeSyntaxCheck(sandbox, targetFiles, issues);
  await checkRelativeImportsAndExports(sandbox, targetFiles, issues);

  const htmlAssetIssues = await runHtmlAssetCheck(sandbox, {
    touchedFiles: requested,
  });
  issues.push(...htmlAssetIssues);

  const domSyncIssues = await runDomSyncAndBuildCheck(sandbox, {
    touchedFiles: requested,
    ...(options.roleKey !== undefined ? { roleKey: options.roleKey } : {}),
  });
  for (const domIssue of domSyncIssues) {
    issues.push({
      category: domIssue.category,
      file: domIssue.file,
      ...(domIssue.line !== undefined ? { line: domIssue.line } : {}),
      message: domIssue.message,
      ...(domIssue.suggestion !== undefined ? { suggestion: domIssue.suggestion } : {}),
    });
  }

  const apiContract = await loadApiContract(sandbox);
  if (apiContract !== null) {
    const isFrontendRole = options.roleKey === 'frontend_dev';
    const isBackendRole = options.roleKey === 'backend_dev';
    const serverEntryExists =
      apiContract.serverEntry !== undefined ? await sandbox.exists(apiContract.serverEntry) : false;

    const contractCheck = await verifyApiContractStatic(sandbox, {
      contract: apiContract,
      // Frontend runs before Backend in pipeline: only validate serverEntry if it already exists
      checkServerEntry: !isFrontendRole || serverEntryExists,
      checkStaticFiles: !isBackendRole,
    });
    for (const contractIssue of contractCheck.issues) {
      issues.push({
        category: contractIssue.category,
        file: contractIssue.file,
        message: contractIssue.message,
        ...(contractIssue.suggestion !== undefined
          ? { suggestion: contractIssue.suggestion }
          : {}),
      });
    }
  }

  await runConditionalTscCheck(sandbox, issues);

  // Python py_compile syntax verification (with Windows `py -3` fallback)
  const pyFiles = targetFiles.filter((file) => file.toLowerCase().endsWith('.py'));
  if (pyFiles.length > 0) {
    await runPythonSyntaxCheck(sandbox, pyFiles, issues);
  }

  // Stack Drift Guard when backend_dev or full workspace verification runs
  const checkStackDrift =
    options.roleKey === undefined ||
    options.roleKey === 'backend_dev' ||
    options.roleKey === 'qa_engineer';
  if (checkStackDrift && (options.stackProfile !== undefined || options.projectPrompt !== undefined)) {
    const profile =
      options.stackProfile ??
      (await loadWorkspaceStackProfile(sandbox, options.projectPrompt ?? ''));
    if (profile.requestedStack === 'python' || profile.requestedStack === 'go') {
      const allWorkspaceFiles = await sandbox.listFiles();
      const drift = validateStackCompliance(profile, allWorkspaceFiles);
      if (!drift.ok && drift.message !== undefined) {
        issues.push({
          category: 'stack_drift',
          file: profile.requestedStack === 'python' ? 'server.py' : 'main.go',
          message: drift.message,
          suggestion:
            profile.requestedStack === 'python'
              ? 'Write backend logic in Python (*.py such as app.py/server.py and test_*.py) instead of Node.js.'
              : 'Write backend logic in Go (*.go / go.mod).',
        });
      }
    }
  }

  const passed = issues.length === 0;
  return {
    passed,
    checkedFiles: targetFiles,
    issues,
    signature: buildIssueSignature(issues),
    formattedFeedback: formatSelfCheckFeedback(issues),
  };
}
