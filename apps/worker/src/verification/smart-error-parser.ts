import path from 'node:path';
import type { ApiContract } from '../contracts/contract-schemas.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { readFileRangeInSandbox } from '../tools/read-file-range-tool.js';

export type ErrorCategory =
  | 'syntax'
  | 'missing_module'
  | 'missing_export'
  | 'missing_asset'
  | 'type_error'
  | 'test_assertion'
  | 'http_endpoint'
  | 'build_script'
  | 'css_or_dom'
  | 'runtime'
  | 'unknown';

export type FaultTargetRole = 'frontend_dev' | 'backend_dev' | 'architect';
export type FailedStage = 'build' | 'test' | 'dev_server' | 'contract_http' | 'visual';

export interface SmartErrorInput {
  readonly rawOutput: string;
  readonly workspaceDir: string;
  readonly sandbox?: FileSandboxTool;
  readonly apiContract?: ApiContract | null;
  readonly failedStage: FailedStage;
}

export interface ParsedDiagnostic {
  readonly category: ErrorCategory;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly symbol?: string;
  readonly assetPath?: string;
  readonly message: string;
  readonly excerpt?: string;
}

export interface SmartErrorReport {
  readonly failedStage: FailedStage;
  readonly primaryCategory: ErrorCategory;
  readonly targetRole: FaultTargetRole;
  readonly targetReason: string;
  readonly diagnostics: readonly ParsedDiagnostic[];
  readonly retryBrief: string;
}

export const MAX_SMART_DIAGNOSTICS = 6;
export const MAX_RETRY_BRIEF_CHARS = 1_500;
const EXCERPT_RADIUS_LINES = 4;

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;

export function stripAnsiCodes(raw: string): string {
  return raw.replace(ANSI_ESCAPE_PATTERN, '');
}

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function normalizeWorkspaceFile(rawPath: string | undefined, workspaceDir: string): string | undefined {
  if (rawPath === undefined) {
    return undefined;
  }
  let cleaned = rawPath
    .trim()
    .replace(/^file:\/\/\//i, '')
    .replace(/^file:\/\//i, '')
    .replace(/^['"`(]+|['"`),:;]+$/g, '');

  if (cleaned.length === 0) {
    return undefined;
  }

  // Convert Windows URI leading slash `/D:/...` -> `D:/...`
  if (/^\/[A-Za-z]:\//.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }

  const rawWorkspace = toPosix(workspaceDir).replace(/\/+$/, '');
  const normalizedWorkspace = toPosix(path.resolve(workspaceDir)).replace(/\/+$/, '');
  const normalizedCandidate = toPosix(cleaned);

  if (
    rawWorkspace.length > 0 &&
    normalizedCandidate.toLowerCase().startsWith(`${rawWorkspace.toLowerCase()}/`)
  ) {
    cleaned = normalizedCandidate.slice(rawWorkspace.length + 1);
  } else if (
    normalizedWorkspace.length > 0 &&
    normalizedCandidate.toLowerCase().startsWith(`${normalizedWorkspace.toLowerCase()}/`)
  ) {
    cleaned = normalizedCandidate.slice(normalizedWorkspace.length + 1);
  } else {
    cleaned = normalizedCandidate.replace(/^\.\//, '');
  }

  // Strip lingering absolute drive/root paths if outside workspace
  if (/^[A-Za-z]:\//.test(cleaned) || cleaned.startsWith('/')) {
    const parts = cleaned.split('/').filter((p) => p.length > 0);
    cleaned = parts.slice(-2).join('/');
  }

  if (
    cleaned.length === 0 ||
    cleaned.includes('node_modules/') ||
    cleaned.startsWith('node:internal') ||
    cleaned.startsWith('node:')
  ) {
    return undefined;
  }

  return cleaned;
}

export function cleanStackTraceNoise(raw: string, workspaceDir: string): string {
  const noAnsi = stripAnsiCodes(raw);
  const normalizedRoot = toPosix(path.resolve(workspaceDir)).replace(/\/+$/, '');
  const lines = noAnsi.split(/\r?\n/);
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (
      /^\s*at\s+.*(?:node:internal|node_modules|internal\/modules)/i.test(line) ||
      /^\s*Node\.js\s+v\d+/i.test(trimmed)
    ) {
      continue;
    }
    const sanitized = toPosix(line)
      .replace(new RegExp(normalizedRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '.')
      .replace(/[A-Za-z]:\/[^\s"'`():]+\//g, '');
    kept.push(sanitized);
  }

  return kept.join('\n');
}

function isServerLikePath(filePath: string, apiContract?: ApiContract | null): boolean {
  const lower = filePath.toLowerCase();
  if (apiContract?.serverEntry !== undefined && lower === apiContract.serverEntry.toLowerCase()) {
    return true;
  }
  if (lower.endsWith('.py') || lower.endsWith('.go')) {
    return true;
  }
  if (
    /(?:^|\/)(?:server|api|routes|route|backend|db|database|controller|middleware)(?:\/|\.)/i.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\.test\.(?:mjs|cjs|js|py)$/i.test(lower) && !lower.includes('public/') && !lower.includes('src/components/')) {
    return true;
  }
  return false;
}

function isFrontendLikePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (/\.(?:html|htm|css|scss|sass|tsx|jsx|vue|svelte)$/i.test(lower)) {
    return true;
  }
  if (/(?:^|\/)(?:public|frontend|client|components|pages|styles|ui)\//i.test(lower)) {
    return true;
  }
  return false;
}

function normalizeAssetPath(rawAsset: string): string {
  const withoutMarkdown = rawAsset.replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1');
  const withoutQueryHash = withoutMarkdown.split(/[?#]/)[0] ?? '';
  return withoutQueryHash.trim().replace(/^\/+/, '').replace(/^(?:\.\/)+/, '');
}

function extractMissingAssetDiagnostic(
  line: string,
  workspaceDir: string,
): ParsedDiagnostic | null {
  const brokenHtmlRefMatch =
    /Broken local asset reference ["']([^"']+)["'] in ([^:\s]+):(\d+)/i.exec(line);
  if (
    brokenHtmlRefMatch !== null &&
    brokenHtmlRefMatch[1] !== undefined &&
    brokenHtmlRefMatch[2] !== undefined
  ) {
    const assetPath = normalizeAssetPath(brokenHtmlRefMatch[1]);
    const file = normalizeWorkspaceFile(brokenHtmlRefMatch[2], workspaceDir);
    const lineNum = Number.parseInt(brokenHtmlRefMatch[3] ?? '', 10);
    if (assetPath.length > 0) {
      return {
        category: 'missing_asset',
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        symbol: assetPath,
        assetPath,
        message: line.replace(/^[-*]\s*/, '').slice(0, 220),
      };
    }
  }

  // Handle markdown-linked URLs cleanly before regex matching (e.g. [http://127.0.0.1:4100/index.js](...))
  const unwrappedLine = line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  const is404Signal =
    /(?:HTTP\s*404|status(?:\s+of)?\s+404|Failed to load resource.*404|\b404\b(?:\s*\(Not Found\))?)/i.test(
      unwrappedLine,
    );
  if (!is404Signal) {
    return null;
  }

  const localUrlMatch =
    /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?(\/[^\s"'`<>)\]]*)/i.exec(
      unwrappedLine,
    );
  let rawPathCandidate = localUrlMatch?.[1];
  if (rawPathCandidate === undefined) {
    const relPathMatch =
      /(?:404[^\n]*?\s)(\/[A-Za-z0-9._/@~-]+\.[A-Za-z0-9]{1,8}(?:\?[^\s"'`<>)\]]*)?)/i.exec(
        unwrappedLine,
      );
    rawPathCandidate = relPathMatch?.[1];
  }

  if (rawPathCandidate === undefined) {
    return null;
  }

  const assetPath = normalizeAssetPath(rawPathCandidate);
  if (assetPath.length === 0 || /^api(?:\/|$)/i.test(assetPath)) {
    return null;
  }

  return {
    category: 'missing_asset',
    symbol: assetPath,
    assetPath,
    message: unwrappedLine.replace(/^[-*]\s*/, '').slice(0, 220),
  };
}

function extractRawDiagnostics(
  cleanedText: string,
  workspaceDir: string,
  failedStage: FailedStage,
): ParsedDiagnostic[] {
  const lines = cleanedText.split(/\r?\n/);
  const diagnostics: ParsedDiagnostic[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? '';
    if (line.length === 0) {
      continue;
    }

    // 1. Node ESM Missing Export: SyntaxError: The requested module './server.mjs' does not provide an export named 'createAppServer'
    const esmExportMatch =
      /The requested module ['"]([^'"]+)['"] does not provide an export named ['"]([^'"]+)['"]/i.exec(
        line,
      );
    if (esmExportMatch !== null && esmExportMatch[1] !== undefined && esmExportMatch[2] !== undefined) {
      const file = normalizeWorkspaceFile(esmExportMatch[1], workspaceDir);
      diagnostics.push({
        category: 'missing_export',
        ...(file !== undefined ? { file } : {}),
        symbol: esmExportMatch[2],
        message: `Module "${esmExportMatch[1]}" does not export "${esmExportMatch[2]}".`,
      });
      continue;
    }

    // 2. Contract / static missing export phrasing
    const missingExportMatch =
      /Missing (?:required )?export ["']([^"']+)["'] in ["']([^"']+)["']/i.exec(line);
    if (
      missingExportMatch !== null &&
      missingExportMatch[1] !== undefined &&
      missingExportMatch[2] !== undefined
    ) {
      const file = normalizeWorkspaceFile(missingExportMatch[2], workspaceDir);
      diagnostics.push({
        category: 'missing_export',
        ...(file !== undefined ? { file } : {}),
        symbol: missingExportMatch[1],
        message: line.slice(0, 220),
      });
      continue;
    }

    // 3. TypeScript compiler errors: src/App.tsx(14,7): error TS2322: ... OR src/App.tsx:14:7 - error TS2322: ...
    const tsMatch =
      /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))(?:\s*-\s*|\s*:\s*)(error\s+TS\d+:\s*.+)$/i.exec(line);
    if (tsMatch !== null && tsMatch[1] !== undefined && tsMatch[6] !== undefined) {
      const file = normalizeWorkspaceFile(tsMatch[1], workspaceDir);
      const lineNum = Number.parseInt(tsMatch[2] ?? tsMatch[4] ?? '', 10);
      const colNum = Number.parseInt(tsMatch[3] ?? tsMatch[5] ?? '', 10);
      diagnostics.push({
        category: 'type_error',
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        ...(Number.isFinite(colNum) ? { column: colNum } : {}),
        message: tsMatch[6].trim().slice(0, 220),
      });
      continue;
    }

    // 4. Missing module / Cannot find package / ERR_MODULE_NOT_FOUND
    const missingModMatch =
      /(?:Cannot find (?:module|package)|Failed to resolve import)\s+['"]([^'"]+)['"](?:.*imported from\s+['"]?([^\s'"]+))?/i.exec(
        line,
      );
    if (missingModMatch !== null && missingModMatch[1] !== undefined) {
      const importedFrom = normalizeWorkspaceFile(missingModMatch[2], workspaceDir);
      const modTarget = missingModMatch[1];
      const fallbackFile =
        importedFrom ??
        (modTarget.startsWith('.') ? normalizeWorkspaceFile(modTarget, workspaceDir) : undefined);
      diagnostics.push({
        category: 'missing_module',
        ...(fallbackFile !== undefined ? { file: fallbackFile } : {}),
        symbol: modTarget,
        message: `Cannot resolve "${modTarget}"${importedFrom !== undefined ? ` (imported from ${importedFrom})` : ''}.`,
      });
      continue;
    }

    // 5. HTTP / API Contract endpoint failures & HTML-returned-instead-of-JSON API errors
    if (
      /Unexpected token\s*['"]?<['"].*(?:not valid JSON|JSON)|not valid JSON.*<!DOCTYPE/i.test(
        line,
      )
    ) {
      diagnostics.push({
        category: 'http_endpoint',
        symbol: '/api/*',
        message:
          'Frontend received HTML (<!DOCTYPE>) instead of JSON from /api/*: ensure package.json has "start": "node server.mjs" and server.mjs serves /api/* JSON routes before static HTML.',
      });
      continue;
    }

    const httpFailMatch =
      /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/\S*)\s+(?:returned\s+HTTP\s+(\d{3})|->\s+HTTP\s+([45]\d\d)|JSON response missing key|probe failed)/i.exec(
        line,
      );
    if (httpFailMatch !== null) {
      diagnostics.push({
        category: 'http_endpoint',
        symbol: `${httpFailMatch[1]} ${httpFailMatch[2]}`,
        message: line.replace(/^[-*]\s*/, '').slice(0, 220),
      });
      continue;
    }

    // 5b. HTTP 404 Local Static Asset / HTML broken asset reference
    const missingAssetDiag = extractMissingAssetDiagnostic(line, workspaceDir);
    if (missingAssetDiag !== null) {
      diagnostics.push(missingAssetDiag);
      continue;
    }

    // 5c. Multi-Stack Drift error
    if (/STACK_DRIFT:/i.test(line)) {
      diagnostics.push({
        category: 'build_script',
        message: line.replace(/^[-*]\s*/, '').slice(0, 220),
      });
      continue;
    }

    // 5d. Browser Uncaught pageerror with file:line stack location
    const pageErrLocMatch =
      /Uncaught pageerror(?:\s*\(\d+px\))?\s+at\s+(?:https?:\/\/[^/\s]+\/)?([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|tsx|jsx)):(\d+)(?::(\d+))?:\s*(.+)$/i.exec(
        line,
      );
    if (
      pageErrLocMatch !== null &&
      pageErrLocMatch[1] !== undefined &&
      pageErrLocMatch[2] !== undefined &&
      pageErrLocMatch[4] !== undefined
    ) {
      const file = normalizeWorkspaceFile(pageErrLocMatch[1], workspaceDir);
      const lineNum = Number.parseInt(pageErrLocMatch[2], 10);
      const colNum =
        pageErrLocMatch[3] !== undefined ? Number.parseInt(pageErrLocMatch[3], 10) : Number.NaN;
      const errMsg = pageErrLocMatch[4].trim();
      diagnostics.push({
        category: /TypeError|ReferenceError|Cannot read properties|is null/i.test(errMsg)
          ? 'type_error'
          : 'runtime',
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        ...(Number.isFinite(colNum) ? { column: colNum } : {}),
        message: `Uncaught pageerror: ${errMsg}`.slice(0, 220),
      });
      continue;
    }

    // 5e. Python Traceback frame: File "path/file.py", line 42, in func
    const pyTraceMatch =
      /File\s+["']([^"']+\.py)["']\s*,\s*line\s+(\d+)(?:,\s*in\s+([^\s]+))?/i.exec(line);
    if (pyTraceMatch !== null && pyTraceMatch[1] !== undefined && pyTraceMatch[2] !== undefined) {
      const file = normalizeWorkspaceFile(pyTraceMatch[1], workspaceDir);
      const lineNum = Number.parseInt(pyTraceMatch[2], 10);
      const lookahead = [lines[i + 1] ?? '', lines[i + 2] ?? '', lines[i + 3] ?? '']
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const pyErrorLine =
        lookahead.find((l) =>
          /^(?:SyntaxError|IndentationError|TabError|ImportError|ModuleNotFoundError|NameError|TypeError|ValueError|KeyError|AttributeError|AssertionError|RuntimeError|OSError):/i.test(
            l,
          ),
        ) ??
        lookahead[lookahead.length - 1] ??
        `Python runtime failure at line ${pyTraceMatch[2]}`;
      const category: ErrorCategory =
        /^(?:SyntaxError|IndentationError|TabError):/i.test(pyErrorLine)
          ? 'syntax'
          : /^(?:ImportError|ModuleNotFoundError):/i.test(pyErrorLine)
            ? 'missing_module'
            : /^AssertionError:/i.test(pyErrorLine)
              ? 'test_assertion'
              : /^TypeError:/i.test(pyErrorLine)
                ? 'type_error'
                : 'runtime';
      diagnostics.push({
        category,
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        ...(pyTraceMatch[3] !== undefined ? { symbol: pyTraceMatch[3] } : {}),
        message: pyErrorLine.slice(0, 220),
      });
      continue;
    }

    // 5f. Go compiler / runtime errors: ./main.go:14:5: undefined: foo
    const goErrMatch =
      /^\.?\/?([A-Za-z0-9_./-]+\.go):(\d+)(?::(\d+))?:\s*(.+)$/.exec(line);
    if (goErrMatch !== null && goErrMatch[1] !== undefined && goErrMatch[2] !== undefined && goErrMatch[4] !== undefined) {
      const file = normalizeWorkspaceFile(goErrMatch[1], workspaceDir);
      const lineNum = Number.parseInt(goErrMatch[2], 10);
      const colNum = goErrMatch[3] !== undefined ? Number.parseInt(goErrMatch[3], 10) : Number.NaN;
      diagnostics.push({
        category: /syntax error/i.test(goErrMatch[4]) ? 'syntax' : 'type_error',
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        ...(Number.isFinite(colNum) ? { column: colNum } : {}),
        message: goErrMatch[4].trim().slice(0, 220),
      });
      continue;
    }

    // 6. Visual / CSS / DOM layout violations
    if (
      failedStage === 'visual' ||
      /(?:horizontal overflow|font-size is \d|off-center|overlap by \d|clipped outside viewport)/i.test(
        line,
      )
    ) {
      if (/^[-*]?\s*\[\d+px\]|overflow|font-size|overlap|off-center|clipped/i.test(line)) {
        diagnostics.push({
          category: 'css_or_dom',
          message: line.replace(/^[-*]\s*/, '').slice(0, 220),
        });
        continue;
      }
    }

    // 7. Node / Browser SyntaxError / ReferenceError / TypeError + multi-frame stack trace lookahead
    const jsErrMatch =
      /^(?:Uncaught\s+)?(SyntaxError|TypeError|ReferenceError|RangeError|Error):\s*(.+)$/.exec(line);
    if (jsErrMatch !== null && jsErrMatch[1] !== undefined && jsErrMatch[2] !== undefined) {
      const errType = jsErrMatch[1];
      const lookWindow = [
        lines[i - 1]?.trim() ?? '',
        lines[i - 2]?.trim() ?? '',
        lines[i + 1]?.trim() ?? '',
        lines[i + 2]?.trim() ?? '',
        lines[i + 3]?.trim() ?? '',
        lines[i + 4]?.trim() ?? '',
      ].join('\n');
      const locMatch =
        /(?:https?:\/\/[^/\s]+\/)?([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|tsx|jsx)):(\d+)(?::(\d+))?/.exec(
          lookWindow,
        );
      const file = normalizeWorkspaceFile(locMatch?.[1], workspaceDir);
      const lineNum = locMatch?.[2] !== undefined ? Number.parseInt(locMatch[2], 10) : Number.NaN;
      const colNum = locMatch?.[3] !== undefined ? Number.parseInt(locMatch[3], 10) : Number.NaN;
      const category: ErrorCategory =
        errType === 'SyntaxError'
          ? 'syntax'
          : errType === 'TypeError'
            ? 'type_error'
            : /EADDRINUSE|ECONNREFUSED/i.test(jsErrMatch[2])
              ? 'http_endpoint'
              : 'runtime';

      diagnostics.push({
        category,
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        ...(Number.isFinite(colNum) ? { column: colNum } : {}),
        message: `${errType}: ${jsErrMatch[2]}`.slice(0, 220),
      });
      continue;
    }

    // 8. Test Assertion failures (node --test / Vitest)
    if (/(?:AssertionError|ERR_ASSERTION|not ok \d+|✖\s)/i.test(line)) {
      const nextContext = `${lines[i + 1] ?? ''} ${lines[i + 2] ?? ''}`;
      const locMatch = /([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|ts|tsx|jsx)):(\d+)/.exec(
        `${line} ${nextContext}`,
      );
      const file = normalizeWorkspaceFile(locMatch?.[1], workspaceDir);
      const lineNum = locMatch?.[2] !== undefined ? Number.parseInt(locMatch[2], 10) : Number.NaN;
      diagnostics.push({
        category: 'test_assertion',
        ...(file !== undefined ? { file } : {}),
        ...(Number.isFinite(lineNum) ? { line: lineNum } : {}),
        message: line.replace(/^✖\s*/, '').slice(0, 220),
      });
      continue;
    }

    // 9. Build script / package.json script failures
    if (/(?:Missing script|ERR_PNPM|ENOENT.*package\.json|Build Failure|exit code [1-9])/i.test(line)) {
      diagnostics.push({
        category: 'build_script',
        file: 'package.json',
        message: line.slice(0, 220),
      });
    }
  }

  // Deduplicate and cap at MAX_SMART_DIAGNOSTICS
  const seen = new Set<string>();
  const unique: ParsedDiagnostic[] = [];
  for (const diag of diagnostics) {
    const key = `${diag.category}|${diag.file ?? ''}|${diag.line ?? 0}|${diag.message.toLowerCase().slice(0, 80)}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(diag);
    if (unique.length >= MAX_SMART_DIAGNOSTICS) {
      break;
    }
  }

  if (unique.length === 0) {
    const fallbackLine =
      lines.find((l) => l.trim().length > 0 && !l.trim().startsWith('at '))?.trim() ??
      'Verification step failed with unspecified error.';
    const category: ErrorCategory =
      failedStage === 'visual'
        ? 'css_or_dom'
        : failedStage === 'contract_http'
          ? 'http_endpoint'
          : failedStage === 'build'
            ? 'build_script'
            : 'unknown';
    unique.push({
      category,
      message: fallbackLine.slice(0, 220),
    });
  }

  return unique;
}

export function determineTargetRole(params: {
  readonly failedStage: FailedStage;
  readonly diagnostics: readonly ParsedDiagnostic[];
  readonly apiContract?: ApiContract | null;
  readonly cleanedText: string;
}): { readonly targetRole: FaultTargetRole; readonly targetReason: string } {
  const { failedStage, diagnostics, apiContract, cleanedText } = params;
  const primaryCategory = diagnostics[0]?.category ?? 'unknown';

  // 0. Broken / 404 local static asset references default to frontend_dev first (RetryLoopGuard can re-route if served from wrong dir)
  if (primaryCategory === 'missing_asset') {
    const assetName = diagnostics[0]?.assetPath;
    return {
      targetRole: 'frontend_dev',
      targetReason:
        assetName !== undefined
          ? `Local static asset "${assetName}" returned 404 or is missing from workspace (missing_asset).`
          : 'Local static asset 404 or missing file reference detected (missing_asset).',
    };
  }

  if (/STACK_DRIFT:/i.test(cleanedText)) {
    return {
      targetRole: 'backend_dev',
      targetReason: 'Requested backend stack/language mismatch (STACK_DRIFT); routed to backend_dev.',
    };
  }

  // 1. Contract HTTP / API endpoint failures always belong to backend_dev (even if triggered in browser Visual audit)
  if (failedStage === 'contract_http' || primaryCategory === 'http_endpoint') {
    return {
      targetRole: 'backend_dev',
      targetReason: 'HTTP API endpoint, server startup, or JSON route failure detected.',
    };
  }

  // 2. Visual / CSS / DOM issues belong to frontend_dev
  if (failedStage === 'visual' || primaryCategory === 'css_or_dom') {
    return {
      targetRole: 'frontend_dev',
      targetReason: 'Visual/CSS/DOM layout issue detected.',
    };
  }

  // 3. File-based ownership attribution
  let serverScore = 0;
  let frontendScore = 0;
  let matchedServerFile: string | undefined;
  let matchedFrontendFile: string | undefined;

  for (const diag of diagnostics) {
    if (diag.file !== undefined) {
      if (isServerLikePath(diag.file, apiContract)) {
        serverScore += 3;
        matchedServerFile ??= diag.file;
      } else if (isFrontendLikePath(diag.file)) {
        frontendScore += 3;
        matchedFrontendFile ??= diag.file;
      }
    }
    if (
      diag.symbol !== undefined &&
      (apiContract?.requiredExports?.includes(diag.symbol) ||
        /createAppServer|startServer|createServer/i.test(diag.symbol))
    ) {
      serverScore += 3;
    }
  }

  if (/\b(?:EADDRINUSE|createAppServer|\/api\/|http\.createServer)\b/i.test(cleanedText)) {
    serverScore += 2;
  }

  if (serverScore > frontendScore) {
    return {
      targetRole: 'backend_dev',
      targetReason:
        matchedServerFile !== undefined
          ? `Server-side diagnostic in "${matchedServerFile}" (${primaryCategory}).`
          : `Backend server/API diagnostic (${primaryCategory}).`,
    };
  }

  if (frontendScore > serverScore) {
    return {
      targetRole: 'frontend_dev',
      targetReason:
        matchedFrontendFile !== undefined
          ? `Frontend file diagnostic in "${matchedFrontendFile}" (${primaryCategory}).`
          : `Frontend build/UI diagnostic (${primaryCategory}).`,
    };
  }

  // 4. Stage-based fallback
  if (failedStage === 'test' || failedStage === 'dev_server') {
    return {
      targetRole: 'backend_dev',
      targetReason: `Stage "${failedStage}" failed (${primaryCategory}); routed to backend_dev.`,
    };
  }

  return {
    targetRole: 'frontend_dev',
    targetReason: `Stage "${failedStage}" failed (${primaryCategory}); routed to frontend_dev.`,
  };
}

function formatRetryBrief(params: {
  readonly failedStage: FailedStage;
  readonly primaryCategory: ErrorCategory;
  readonly targetRole: FaultTargetRole;
  readonly targetReason: string;
  readonly diagnostics: readonly ParsedDiagnostic[];
}): string {
  const lines: string[] = [
    `## Smart Error Brief (${params.failedStage} -> ${params.targetRole})`,
    `- Category: \`${params.primaryCategory}\` | Routing: ${params.targetReason}`,
    '- Key Diagnostics:',
  ];

  for (const diag of params.diagnostics) {
    const loc =
      diag.file !== undefined
        ? diag.line !== undefined
          ? `${diag.file}:${diag.line}${diag.column !== undefined ? `:${diag.column}` : ''}`
          : diag.file
        : '(workspace)';
    const sym = diag.symbol !== undefined ? ` [${diag.symbol}]` : '';
    lines.push(`  - [${diag.category}] \`${loc}\`${sym}: ${diag.message}`);
    if (diag.excerpt !== undefined && diag.excerpt.length > 0) {
      lines.push(`    \`\`\`\n${diag.excerpt}\n    \`\`\``);
    }
  }

  const combined = lines.join('\n');
  if (combined.length <= MAX_RETRY_BRIEF_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_RETRY_BRIEF_CHARS - 3).trimEnd()}...`;
}

/**
 * Synchronous deterministic error parser (ideal for unit tests and fast non-I/O checks).
 */
export function parseSmartErrorsSync(input: SmartErrorInput): SmartErrorReport {
  const cleanedText = cleanStackTraceNoise(input.rawOutput, input.workspaceDir);
  const diagnostics = extractRawDiagnostics(cleanedText, input.workspaceDir, input.failedStage);
  const primaryCategory = diagnostics[0]?.category ?? 'unknown';
  const { targetRole, targetReason } = determineTargetRole({
    failedStage: input.failedStage,
    diagnostics,
    ...(input.apiContract !== undefined ? { apiContract: input.apiContract } : {}),
    cleanedText,
  });

  const retryBrief = formatRetryBrief({
    failedStage: input.failedStage,
    primaryCategory,
    targetRole,
    targetReason,
    diagnostics,
  });

  return {
    failedStage: input.failedStage,
    primaryCategory,
    targetRole,
    targetReason,
    diagnostics,
    retryBrief,
  };
}

/**
 * Full Smart Error Parser & Fault Router: strips ANSI/internal frames, extracts up to 6
 * deduplicated diagnostics, attaches ±4 line code excerpts from `FileSandboxTool` when available,
 * determines owning role (`backend_dev` / `frontend_dev`), and emits a compact `RetryBrief` (<= 1,500 chars).
 */
export async function parseSmartErrors(input: SmartErrorInput): Promise<SmartErrorReport> {
  const base = parseSmartErrorsSync(input);
  if (input.sandbox === undefined) {
    return base;
  }

  const enriched: ParsedDiagnostic[] = [];
  let excerptCount = 0;

  for (const diag of base.diagnostics) {
    if (excerptCount < 2 && diag.file !== undefined && diag.line !== undefined) {
      let resolvedFile: string | undefined;
      if (await input.sandbox.exists(diag.file)) {
        resolvedFile = diag.file;
      } else if (
        !diag.file.startsWith('public/') &&
        (await input.sandbox.exists(`public/${diag.file}`))
      ) {
        resolvedFile = `public/${diag.file}`;
      }
      if (resolvedFile !== undefined) {
        try {
          const range = await readFileRangeInSandbox(input.sandbox, {
            path: resolvedFile,
            startLine: Math.max(1, diag.line - EXCERPT_RADIUS_LINES),
            endLine: diag.line + EXCERPT_RADIUS_LINES,
          });
          enriched.push({
            ...diag,
            file: resolvedFile,
            excerpt: range.content.slice(0, 320),
          });
          excerptCount += 1;
          continue;
        } catch {
          // Ignore unreadable file excerpt
        }
      }
    }
    enriched.push(diag);
  }

  const retryBrief = formatRetryBrief({
    failedStage: base.failedStage,
    primaryCategory: base.primaryCategory,
    targetRole: base.targetRole,
    targetReason: base.targetReason,
    diagnostics: enriched,
  });

  return {
    ...base,
    diagnostics: enriched,
    retryBrief,
  };
}
