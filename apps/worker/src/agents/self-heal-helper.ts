import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';

export const MAX_INTERNAL_SELF_HEAL_ATTEMPTS = 2;

import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';

const IGNORED_TREE_PREFIXES = ['.git/', 'node_modules/', `${AGENTS_ROOT_DIR}/`] as const;
const IGNORED_TREE_FILES = new Set(['worker-run.log']);
const MAX_LISTED_FILES = 60;
const DEFAULT_MAX_FAILURE_CHARS = 1_400;

export interface WorkspaceTreeSummary {
  readonly allFiles: readonly string[];
  readonly htmlFiles: readonly string[];
  readonly treeText: string;
}

/**
 * Produces a concise, read-only inventory of workspace files so Dev and QA agents
 * never guess where `index.html`, static assets, or server files are located.
 */
export async function listWorkspaceTreeSummary(
  sandbox: FileSandboxTool,
): Promise<WorkspaceTreeSummary> {
  const rawFiles = await sandbox.listFiles();
  const allFiles = rawFiles.filter((filePath) => {
    const normalized = filePath.replace(/\\/g, '/');
    if (IGNORED_TREE_FILES.has(normalized)) {
      return false;
    }
    return !IGNORED_TREE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
  });

  const htmlFiles = allFiles.filter((filePath) => /\.html?$/i.test(filePath));
  const listed = allFiles.slice(0, MAX_LISTED_FILES);
  const overflowCount = allFiles.length - listed.length;

  const lines = listed.map((filePath) => `- ${filePath}`);
  if (overflowCount > 0) {
    lines.push(`- ... (${overflowCount} more file(s))`);
  }

  return {
    allFiles,
    htmlFiles,
    treeText: lines.length > 0 ? lines.join('\n') : '(workspace is empty)',
  };
}

/**
 * Extracts the most relevant failure excerpt from a command's stdout/stderr
 * so agents see actual stack traces and failing test assertions instead of only headers.
 */
export function summarizeCommandFailure(
  result: TerminalCommandResult,
  maxChars: number = DEFAULT_MAX_FAILURE_CHARS,
): string {
  const combinedParts: string[] = [];
  const stderrTrimmed = result.stderr.trim();
  const stdoutTrimmed = result.stdout.trim();

  if (stderrTrimmed.length > 0) {
    combinedParts.push(`STDERR:\n${stderrTrimmed}`);
  }
  if (stdoutTrimmed.length > 0) {
    combinedParts.push(`STDOUT:\n${stdoutTrimmed}`);
  }

  const combined =
    combinedParts.length > 0
      ? combinedParts.join('\n\n')
      : result.timedOut
        ? 'Command timed out before exiting.'
        : `Command exited with code ${String(result.exitCode)} and produced no output.`;

  if (combined.length <= maxChars) {
    return combined;
  }

  const headBudget = Math.floor(maxChars * 0.65);
  const tailBudget = maxChars - headBudget - 24;
  return `${combined.slice(0, headBudget)}\n... [truncated] ...\n${combined.slice(-tailBudget)}`;
}

/**
 * Produces a stable error signature for repeat-loop detection by stripping
 * ephemeral numbers (ms timings, ports 4100-4199, timestamps, PIDs).
 */
export function normalizeErrorFingerprint(rawError: string): string {
  return rawError
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z/g, '<ts>')
    .replace(/\b\d+(?:\.\d+)?\s*ms\b/g, '<ms>')
    .replace(/\bport\s+\d+\b/g, 'port <n>')
    .replace(/:\d{4,5}\b/g, ':<port>')
    .replace(/\bpid[=:\s]+\d+\b/g, 'pid=<n>')
    .replace(/\bduration_ms\s+\d+(?:\.\d+)?\b/g, 'duration_ms <ms>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/**
 * Generates targeted, actionable remediation hints for the most common Node.js
 * sandbox failures so Dev agents self-heal on the first repair pass instead of looping.
 */
export function buildTargetedDiagnosticHint(
  errorText: string,
  allFiles: readonly string[],
): string {
  const hints: string[] = [];
  const lower = errorText.toLowerCase();
  const htmlFiles = allFiles.filter((filePath) => /\.html?$/i.test(filePath));

  if (
    lower.includes('typeerror: fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('connect econnrefused')
  ) {
    hints.push(
      [
        '- **Self-Contained Test Server Required (`fetch failed` / `ECONNREFUSED`):**',
        '  `node --test` runs standalone with NO external dev server started beforehand.',
        '  Fix: Export `createAppServer()` from `server.mjs` and guard direct execution with:',
        '  `if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) { ... }`',
        '  Inside `server.test.mjs`, start `const server = createAppServer(); await new Promise((r) => server.listen(0, \'127.0.0.1\', r));`',
        '  read the ephemeral port via `server.address().port`, fetch `http://127.0.0.1:${port}/api/health` and `http://127.0.0.1:${port}/`,',
        '  and ALWAYS close the server in a `finally` / `after()` hook. NEVER hardcode port 4100 inside tests.',
      ].join('\n'),
    );
  }

  if (
    lower.includes('get / -> http 404') ||
    (lower.includes('http 404') && lower.includes('/api/health -> http 200'))
  ) {
    if (htmlFiles.length > 0) {
      hints.push(
        [
          `- **Root Static HTML 404 Detected (actual HTML files in workspace: ${htmlFiles.map((f) => `\`${f}\``).join(', ')}):**`,
          '  Your server responded 404 for `GET /`. Resolve static assets against the ACTUAL directory containing `index.html`',
          '  (check `public/`, `dist/`, and project root via `path.dirname(fileURLToPath(import.meta.url))`),',
          '  serve `index.html` with `Content-Type: text/html; charset=utf-8` on `GET /`, and serve `.css`/`.js`/`.json`/`.svg` with matching MIME types.',
        ].join('\n'),
      );
    } else {
      hints.push(
        [
          '- **Root Static HTML 404 Detected (NO `.html` files exist in workspace):**',
          '  Create `public/index.html` (or serve a valid HTML entry file at `GET /`) so `GET /` returns HTTP 200 HTML.',
        ].join('\n'),
      );
    }
  }

  if (
    lower.includes('err_module_not_found') ||
    lower.includes('cannot find package') ||
    lower.includes('cannot find module')
  ) {
    hints.push(
      [
        '- **Missing Module / Zero-Dependency Violation:**',
        '  `node_modules` is NOT installed in this sandbox. Remove third-party imports (express, cors, sqlite3, vitest, jest, etc.)',
        '  and use ONLY Node.js built-ins (`node:http`, `node:fs`, `node:path`, `node:url`, `node:test`, `node:assert/strict`).',
      ].join('\n'),
    );
  }

  if (lower.includes('eaddrinuse')) {
    hints.push(
      [
        '- **Port Already In Use (`EADDRINUSE`):**',
        '  Bind `const port = Number(process.env.PORT) || 4100` ONLY when `server.mjs` is executed directly (never at top-level import),',
        '  and use port `0` (`server.listen(0, \'127.0.0.1\')`) inside unit tests.',
      ].join('\n'),
    );
  }

  if (
    lower.includes('syntaxerror') ||
    lower.includes('cannot use import statement outside a module') ||
    lower.includes('require is not defined in es module scope')
  ) {
    hints.push(
      [
        '- **Module Format / Syntax Mismatch:**',
        '  Match ESM syntax (`import` / `export`) with `"type": "module"` in `package.json` and `.mjs` extensions consistently.',
      ].join('\n'),
    );
  }

  if (
    lower.includes('is not recognized as an internal or external command') ||
    lower.includes('command not found') ||
    lower.includes('not allowed by terminal whitelist')
  ) {
    hints.push(
      [
        '- **Cross-Platform Script Error:**',
        '  Never use Unix-only shell commands (`cp -r`, `mkdir -p`, `rm -rf`). Use pure Node.js scripts (`node scripts/build.mjs` or `node --test server.test.mjs`).',
      ].join('\n'),
    );
  }

  if (hints.length === 0) {
    hints.push(
      '- Inspect the exact failing stderr/stdout lines above, fix the root cause in the failing source or test file, and re-verify before handing off.',
    );
  }

  return hints.join('\n');
}
