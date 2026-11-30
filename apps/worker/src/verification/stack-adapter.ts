import path from 'node:path';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import type { TerminalWhitelistTool } from '../tools/terminal-whitelist.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';

export type RequestedStack =
  | 'python'
  | 'node'
  | 'typescript'
  | 'static-web'
  | 'go'
  | 'generic';

export interface StackProfile {
  readonly requestedStack: RequestedStack;
  readonly hasUi: boolean;
  readonly detectionSource: 'prompt' | 'architecture' | 'brief' | 'workspace';
  readonly evidence: string;
}

export interface StackDriftCheckResult {
  readonly ok: boolean;
  readonly requestedStack: RequestedStack;
  readonly message?: string;
  readonly expectedExtensions: readonly string[];
  readonly foundFiles: readonly string[];
}

export interface ResolvedPythonCommand {
  readonly command: 'python' | 'python3' | 'py';
  readonly prefixArgs: readonly string[];
}

export interface StackCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly label: string;
}

export interface NativeStackCommands {
  readonly stack: RequestedStack;
  readonly pythonSyntaxFiles: readonly string[];
  readonly testCommands: readonly StackCommandSpec[];
  readonly serverStartCommand: (StackCommandSpec & { readonly entryFile: string }) | null;
}

export interface DetectRequestedStackInput {
  readonly prompt?: string;
  readonly briefMd?: string;
  readonly architectureMd?: string;
  readonly specMd?: string;
  readonly workspaceFiles?: readonly string[];
}

const IGNORED_STACK_DIRS = new Set([
  'node_modules',
  '.git',
  AGENTS_ROOT_DIR.toLowerCase(),
  '__pycache__',
  '.pytest_cache',
  'venv',
  '.venv',
]);

const PYTHON_EXPLICIT_PATTERN =
  /\b(?:python|python3|fastapi|flask|django|uvicorn|pytest|py_compile|requirements\.txt|pyproject\.toml|http\.server)\b|(?:^|\s)[\w./-]+\.py\b/i;

const GO_EXPLICIT_PATTERN =
  /\b(?:golang|go\s+mod|go\.mod|go\s+run|go\s+test|gin-gonic|gofiber)\b|(?:^|\s)[\w./-]+\.go\b/i;

const TYPESCRIPT_EXPLICIT_PATTERN =
  /\b(?:typescript|tsconfig\.json)\b|(?:^|\s)[\w./-]+\.tsx?\b/i;

const NODE_EXPLICIT_PATTERN =
  /\b(?:node\.js|nodejs|express|fastify|koa|server\.mjs|server\.js|node\s+--test)\b/i;

const BACKEND_NEED_PATTERN =
  /\b(?:backend|rest\s+api|api\s+server|sqlite|postgres(?:ql)?|database|sql\s+migration)\b/i;

const NO_UI_PATTERN =
  /\b(?:cli\b|command[- ]?line|terminal\s+tool|console\s+app|script[- ]only|library[- ]only|sdk[- ]only|api[- ]only|headless\s+api|no\s+ui|without\s+ui)\b|ไม่มีหน้าเว็บ|ไม่มี\s*ui|บรรทัดคำสั่ง/i;

const UI_SIGNAL_PATTERN =
  /\b(?:html|css|web\s*app|website|landing\s+page|frontend|ui\/ux|ui\b|dashboard|form|button|modal|responsive|1440px|390px|browser|flashcard|cards?)\b|หน้าเว็บ|เว็บ|ปุ่ม|ฟอร์ม|การ์ด|แดชบอร์ด|มือถือ/i;

const PYTHON_SERVER_ENTRY_CANDIDATES: readonly string[] = [
  'app.py',
  'main.py',
  'server.py',
  'run.py',
  'src/app.py',
  'src/main.py',
  'src/server.py',
];

const GO_SERVER_ENTRY_CANDIDATES: readonly string[] = [
  'main.go',
  'server.go',
  'cmd/server/main.go',
];

function normalizePosix(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function filterWorkspaceCodeFiles(files: readonly string[]): string[] {
  return files
    .map(normalizePosix)
    .filter((rel) => {
      if (rel.length === 0) {
        return false;
      }
      const segments = rel.toLowerCase().split('/');
      return !segments.some((seg) => IGNORED_STACK_DIRS.has(seg));
    });
}

function extractActiveOrderText(briefMd: string | undefined): string {
  if (briefMd === undefined || briefMd.trim().length === 0) {
    return '';
  }
  const activeMarker = '## Active Owner Order (Current Revision)';
  const idx = briefMd.indexOf(activeMarker);
  if (idx !== -1) {
    return briefMd.slice(idx);
  }
  return briefMd;
}

function classifyExplicitStack(text: string): RequestedStack | null {
  if (text.trim().length === 0) {
    return null;
  }
  if (PYTHON_EXPLICIT_PATTERN.test(text)) {
    return 'python';
  }
  if (GO_EXPLICIT_PATTERN.test(text)) {
    return 'go';
  }
  if (NODE_EXPLICIT_PATTERN.test(text)) {
    return 'node';
  }
  if (TYPESCRIPT_EXPLICIT_PATTERN.test(text)) {
    return 'typescript';
  }
  return null;
}

function inferHasUi(input: {
  readonly prompt: string;
  readonly briefText: string;
  readonly architectureMd: string;
  readonly specMd: string;
  readonly cleanFiles: readonly string[];
}): boolean {
  const hasHtmlInWorkspace = input.cleanFiles.some((f) => {
    const lower = f.toLowerCase();
    return lower.endsWith('.html') || lower.endsWith('.htm');
  });
  if (hasHtmlInWorkspace) {
    return true;
  }

  const combinedIntent = [input.prompt, input.briefText, input.specMd, input.architectureMd]
    .filter((s) => s.trim().length > 0)
    .join('\n');

  const explicitNoUi = NO_UI_PATTERN.test(input.prompt) || NO_UI_PATTERN.test(input.briefText);
  const hasUiMention = UI_SIGNAL_PATTERN.test(combinedIntent);

  if (explicitNoUi && !hasUiMention) {
    return false;
  }
  if (explicitNoUi && /\b(?:no\s+ui|without\s+ui|cli\b|api[- ]only)\b|ไม่มีหน้าเว็บ|ไม่มี\s*ui/i.test(input.prompt)) {
    return false;
  }

  if (hasUiMention) {
    return true;
  }

  // Only treat as non-UI automatically when explicit CLI/API-only intent was given,
  // or when pure Python/Go backend files exist with zero HTML and zero web/UI keywords.
  if (explicitNoUi) {
    return false;
  }
  if (
    input.cleanFiles.some((f) => /\.(?:py|go)$/i.test(f)) &&
    !hasHtmlInWorkspace &&
    BACKEND_NEED_PATTERN.test(combinedIntent)
  ) {
    return false;
  }

  return true;
}

/**
 * Determines the project's canonical target language/stack and UI presence cleanly from
 * User Prompt -> ARCHITECTURE.md -> BRIEF.md -> Workspace files without letting drifted
 * generated files overwrite an explicit prompt stack requirement.
 */
export function detectRequestedStack(input: DetectRequestedStackInput): StackProfile {
  const prompt = input.prompt ?? '';
  const briefText = extractActiveOrderText(input.briefMd);
  const architectureMd = input.architectureMd ?? '';
  const specMd = input.specMd ?? '';
  const cleanFiles = filterWorkspaceCodeFiles(input.workspaceFiles ?? []);

  const hasUi = inferHasUi({
    prompt,
    briefText,
    architectureMd,
    specMd,
    cleanFiles,
  });

  const fromPrompt = classifyExplicitStack(prompt);
  if (fromPrompt !== null) {
    return {
      requestedStack: fromPrompt,
      hasUi,
      detectionSource: 'prompt',
      evidence: `Matched explicit stack "${fromPrompt}" in user prompt.`,
    };
  }

  const fromArch = classifyExplicitStack(architectureMd);
  if (fromArch !== null) {
    return {
      requestedStack: fromArch,
      hasUi,
      detectionSource: 'architecture',
      evidence: `Matched stack "${fromArch}" in ARCHITECTURE.md.`,
    };
  }

  const fromBrief = classifyExplicitStack(briefText);
  if (fromBrief !== null) {
    return {
      requestedStack: fromBrief,
      hasUi,
      detectionSource: 'brief',
      evidence: `Matched stack "${fromBrief}" in BRIEF.md.`,
    };
  }

  // Check workspace files cleanly
  const hasPy = cleanFiles.some((f) => f.toLowerCase().endsWith('.py'));
  const hasGo = cleanFiles.some((f) => f.toLowerCase().endsWith('.go') || f.toLowerCase() === 'go.mod');
  const hasTs = cleanFiles.some((f) => /\.(?:ts|tsx)$/i.test(f) || f.toLowerCase() === 'tsconfig.json');
  const hasHtml = cleanFiles.some((f) => /\.(?:html|htm)$/i.test(f));
  const hasServerJs = cleanFiles.some((f) => /^(?:src\/)?server\.(?:mjs|cjs|js)$/i.test(f));
  const hasPkg = cleanFiles.some((f) => f.toLowerCase() === 'package.json');

  if (hasPy) {
    return {
      requestedStack: 'python',
      hasUi,
      detectionSource: 'workspace',
      evidence: 'Detected .py files in workspace.',
    };
  }
  if (hasGo) {
    return {
      requestedStack: 'go',
      hasUi,
      detectionSource: 'workspace',
      evidence: 'Detected .go / go.mod files in workspace.',
    };
  }
  if (hasTs) {
    return {
      requestedStack: 'typescript',
      hasUi,
      detectionSource: 'workspace',
      evidence: 'Detected TypeScript files in workspace.',
    };
  }
  if (hasServerJs || (hasPkg && BACKEND_NEED_PATTERN.test(`${prompt}\n${architectureMd}`))) {
    return {
      requestedStack: 'node',
      hasUi,
      detectionSource: 'workspace',
      evidence: 'Detected Node.js server/package artifacts in workspace.',
    };
  }
  if (hasHtml && !BACKEND_NEED_PATTERN.test(`${prompt}\n${architectureMd}`)) {
    return {
      requestedStack: 'static-web',
      hasUi: true,
      detectionSource: 'workspace',
      evidence: 'Detected static HTML/CSS/JS frontend with no backend server.',
    };
  }
  if (BACKEND_NEED_PATTERN.test(`${prompt}\n${architectureMd}`)) {
    return {
      requestedStack: 'node',
      hasUi,
      detectionSource: 'prompt',
      evidence: 'Prompt/architecture specifies backend/API without non-Node stack.',
    };
  }
  if (hasUi) {
    return {
      requestedStack: 'static-web',
      hasUi: true,
      detectionSource: 'prompt',
      evidence: 'UI/web request without backend language requirement.',
    };
  }

  return {
    requestedStack: 'generic',
    hasUi,
    detectionSource: 'workspace',
    evidence: 'No strict stack marker detected.',
  };
}

/**
 * Validates that backend/source files actually match `profile.requestedStack`
 * so agents cannot silently substitute Node.js when the Owner requested Python or Go.
 */
export function validateStackCompliance(
  profile: StackProfile,
  workspaceFiles: readonly string[],
): StackDriftCheckResult {
  const cleanFiles = filterWorkspaceCodeFiles(workspaceFiles);

  if (profile.requestedStack === 'python') {
    const pyFiles = cleanFiles.filter((f) => f.toLowerCase().endsWith('.py'));
    if (pyFiles.length === 0) {
      const nodeBackendFiles = cleanFiles.filter((f) =>
        /^(?:src\/)?(?:server|app|index)\.(?:mjs|cjs|js|ts)$/i.test(f),
      );
      return {
        ok: false,
        requestedStack: 'python',
        expectedExtensions: ['.py'],
        foundFiles: cleanFiles,
        message:
          `STACK_DRIFT: Project requested Python, but no .py backend files were found in workspace` +
          `${nodeBackendFiles.length > 0 ? ` (found Node.js file(s) instead: ${nodeBackendFiles.join(', ')})` : ''}. ` +
          `Implement the backend strictly in Python (*.py).`,
      };
    }
    return {
      ok: true,
      requestedStack: 'python',
      expectedExtensions: ['.py'],
      foundFiles: pyFiles,
    };
  }

  if (profile.requestedStack === 'go') {
    const goFiles = cleanFiles.filter((f) => f.toLowerCase().endsWith('.go'));
    if (goFiles.length === 0) {
      return {
        ok: false,
        requestedStack: 'go',
        expectedExtensions: ['.go'],
        foundFiles: cleanFiles,
        message:
          'STACK_DRIFT: Project requested Go, but no .go source files were found in workspace.',
      };
    }
    return {
      ok: true,
      requestedStack: 'go',
      expectedExtensions: ['.go'],
      foundFiles: goFiles,
    };
  }

  if (profile.requestedStack === 'typescript') {
    const tsFiles = cleanFiles.filter(
      (f) => /\.(?:ts|tsx)$/i.test(f) || f.toLowerCase() === 'tsconfig.json',
    );
    if (cleanFiles.length > 0 && tsFiles.length === 0) {
      return {
        ok: false,
        requestedStack: 'typescript',
        expectedExtensions: ['.ts', '.tsx'],
        foundFiles: cleanFiles,
        message:
          'STACK_DRIFT: Project requested TypeScript, but no .ts/.tsx/tsconfig.json files were found in workspace.',
      };
    }
  }

  return {
    ok: true,
    requestedStack: profile.requestedStack,
    expectedExtensions: [],
    foundFiles: cleanFiles,
  };
}

/**
 * Resolves native syntax, test, and server startup commands for Python, Go, Node/TS, or Static Web.
 */
export function buildNativeStackCommands(options: {
  readonly profile: StackProfile;
  readonly workspaceFiles: readonly string[];
  readonly pythonCmd?: ResolvedPythonCommand;
  readonly requirementsText?: string;
  readonly prefersPytest?: boolean;
}): NativeStackCommands {
  const cleanFiles = filterWorkspaceCodeFiles(options.workspaceFiles);
  const pythonCmd: ResolvedPythonCommand = options.pythonCmd ?? {
    command: 'python',
    prefixArgs: [],
  };

  if (options.profile.requestedStack === 'python') {
    const pyFiles = cleanFiles
      .filter((f) => f.toLowerCase().endsWith('.py'))
      .sort();
    const testFiles = pyFiles.filter((f) => {
      const base = path.posix.basename(f).toLowerCase();
      return base.startsWith('test_') || base.endsWith('_test.py') || f.toLowerCase().startsWith('tests/');
    });

    const testCommands: StackCommandSpec[] = [];
    const reqText = (options.requirementsText ?? '').toLowerCase();
    const pytestHint = Boolean(options.prefersPytest) || reqText.includes('pytest');

    if (testFiles.length > 0 || pyFiles.length > 0) {
      const pytestSpec: StackCommandSpec = {
        command: pythonCmd.command,
        args: [...pythonCmd.prefixArgs, '-m', 'pytest', '-q'],
        label: 'pytest',
      };
      const unittestSpec: StackCommandSpec =
        testFiles.length > 0
          ? {
              command: pythonCmd.command,
              args: [...pythonCmd.prefixArgs, '-m', 'unittest', ...testFiles],
              label: 'python unittest',
            }
          : {
              command: pythonCmd.command,
              args: [...pythonCmd.prefixArgs, '-m', 'unittest', 'discover', '-s', '.', '-p', '*test*.py'],
              label: 'python unittest discover',
            };

      if (pytestHint) {
        testCommands.push(pytestSpec, unittestSpec);
      } else {
        testCommands.push(unittestSpec, pytestSpec);
      }
    }

    const entryFile = PYTHON_SERVER_ENTRY_CANDIDATES.find((candidate) =>
      cleanFiles.includes(candidate),
    );

    return {
      stack: 'python',
      pythonSyntaxFiles: pyFiles,
      testCommands,
      serverStartCommand:
        options.profile.hasUi && entryFile !== undefined
          ? {
              command: pythonCmd.command,
              args: [...pythonCmd.prefixArgs, entryFile],
              entryFile,
              label: `python ${entryFile}`,
            }
          : entryFile !== undefined
            ? {
                command: pythonCmd.command,
                args: [...pythonCmd.prefixArgs, entryFile],
                entryFile,
                label: `python ${entryFile}`,
              }
            : null,
    };
  }

  if (options.profile.requestedStack === 'go') {
    const hasGoMod = cleanFiles.includes('go.mod');
    const goTests = cleanFiles.some((f) => f.toLowerCase().endsWith('_test.go'));
    const entryFile = GO_SERVER_ENTRY_CANDIDATES.find((c) => cleanFiles.includes(c));
    return {
      stack: 'go',
      pythonSyntaxFiles: [],
      testCommands:
        hasGoMod && goTests
          ? [{ command: 'go', args: ['test', './...'], label: 'go test' }]
          : [],
      serverStartCommand:
        entryFile !== undefined
          ? {
              command: 'go',
              args: ['run', entryFile],
              entryFile,
              label: `go run ${entryFile}`,
            }
          : null,
    };
  }

  return {
    stack: options.profile.requestedStack,
    pythonSyntaxFiles: [],
    testCommands: [],
    serverStartCommand: null,
  };
}

/**
 * Probes an available Python runtime inside TerminalWhitelistTool (`python`, Windows `py -3`, or `python3`).
 */
export async function probeAvailablePythonCommand(
  terminal: TerminalWhitelistTool,
): Promise<ResolvedPythonCommand | null> {
  const candidates: readonly ResolvedPythonCommand[] =
    process.platform === 'win32'
      ? [
          { command: 'python', prefixArgs: [] },
          { command: 'py', prefixArgs: ['-3'] },
          { command: 'python3', prefixArgs: [] },
        ]
      : [
          { command: 'python3', prefixArgs: [] },
          { command: 'python', prefixArgs: [] },
        ];

  for (const candidate of candidates) {
    try {
      const res = await terminal.runCommand({
        command: candidate.command,
        args: [...candidate.prefixArgs, '--version'],
        timeoutMs: 5_000,
      });
      if (res.exitCode === 0) {
        return candidate;
      }
    } catch {
      // Try next Python launcher candidate
    }
  }

  return null;
}

/**
 * Convenience loader reading project context docs + sandbox file list to compute StackProfile.
 */
export async function loadWorkspaceStackProfile(
  sandbox: FileSandboxTool,
  projectPrompt: string,
): Promise<StackProfile> {
  const readOptional = async (rel: string): Promise<string | undefined> => {
    try {
      if (await sandbox.exists(rel)) {
        return await sandbox.readFile(rel);
      }
    } catch {
      // Ignore transient read issues
    }
    return undefined;
  };

  const [briefMd, architectureMd, specMd, files] = await Promise.all([
    readOptional('BRIEF.md'),
    readOptional('ARCHITECTURE.md'),
    readOptional('SPEC.md'),
    sandbox.listFiles(),
  ]);

  return detectRequestedStack({
    prompt: projectPrompt,
    ...(briefMd !== undefined ? { briefMd } : {}),
    ...(architectureMd !== undefined ? { architectureMd } : {}),
    ...(specMd !== undefined ? { specMd } : {}),
    workspaceFiles: files,
  });
}
