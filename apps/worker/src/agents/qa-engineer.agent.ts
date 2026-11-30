import { loadApiContract } from '../contracts/contract-loader.js';
import type { ApiContract } from '../contracts/contract-schemas.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';
import { verifyContractEndpoints } from '../verification/contract-verifier.js';
import {
  parseSmartErrors,
  type FailedStage,
  type SmartErrorReport,
} from '../verification/smart-error-parser.js';
import { parsePrerequisiteBlockedStatus } from './blocked-gate.js';
import {
  buildTargetedDiagnosticHint,
  listWorkspaceTreeSummary,
  normalizeErrorFingerprint,
  summarizeCommandFailure,
} from './self-heal-helper.js';
import { runDevSelfCheck } from '../verification/dev-self-check.js';
import {
  buildNativeStackCommands,
  filterWorkspaceCodeFiles,
  loadWorkspaceStackProfile,
  probeAvailablePythonCommand,
  validateStackCompliance,
} from '../verification/stack-adapter.js';
import {
  assertAgentToolAllowed,
  isRecord,
  parseStructuredLlmJson,
  readNonEmptyString,
} from './tool-guard.js';

export type QaVerdictStatus = 'PASS' | 'FAIL' | 'BLOCKED';
export type QaGateStatus = 'PASS' | 'FAIL' | 'SKIPPED';

export interface QaForensicVerdict {
  readonly verdict: QaVerdictStatus;
  readonly missing_prerequisites: readonly string[];
  readonly gates: {
    readonly build: { readonly status: QaGateStatus; readonly evidence: string };
    readonly unit_api_tests: { readonly status: QaGateStatus; readonly evidence: string };
    readonly live_server_probe: {
      readonly status: QaGateStatus;
      readonly port: number | null;
      readonly get_root_status: number | null;
      readonly get_health_status: number | null;
      readonly auto_killed: boolean;
      readonly evidence: string;
    };
  };
  readonly workspace_html_paths: readonly string[];
  readonly failed_gate: 'build' | 'unit_api_tests' | 'live_server_probe' | null;
  readonly target_role: 'frontend_dev' | 'backend_dev' | 'ceo_manager' | null;
  readonly root_cause: string | null;
  readonly fix_instructions: readonly string[];
}

interface ParsedPackageScripts {
  readonly build?: string;
  readonly test?: string;
  readonly start?: string;
  readonly dev?: string;
  readonly preview?: string;
}

interface GateOutcome {
  readonly name: string;
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly detail: string;
}

interface ParsedCommand {
  readonly command: string;
  readonly args: readonly string[];
}

const UNSAFE_DIRECT_NODE_PATTERN = /["'`;|&<>(){}$*?]/;
const INLINE_NODE_FLAGS = new Set(['-e', '--eval', '-p', '--print']);

function parseSimpleNodeScript(scriptBody: string): ParsedCommand | null {
  const trimmed = scriptBody.trim();
  if (UNSAFE_DIRECT_NODE_PATTERN.test(trimmed)) {
    return null;
  }
  const match = /^node\s+(.+)$/i.exec(trimmed);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const tokens = match[1].trim().split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens.some((token) => INLINE_NODE_FLAGS.has(token.toLowerCase()))) {
    return null;
  }
  return { command: 'node', args: tokens };
}

function clampQaEvidence(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return trimmed.length <= 300 ? trimmed : `${trimmed.slice(0, 297)}...`;
}

function mapGateStatus(status: 'pass' | 'fail' | 'skipped'): QaGateStatus {
  if (status === 'pass') {
    return 'PASS';
  }
  if (status === 'fail') {
    return 'FAIL';
  }
  return 'SKIPPED';
}

function normalizeQaTargetRole(
  raw: string | undefined,
): 'frontend_dev' | 'backend_dev' | 'ceo_manager' | null {
  if (raw === 'frontend_dev' || raw === 'backend_dev' || raw === 'ceo_manager') {
    return raw;
  }
  return null;
}

export function buildQaForensicVerdict(input: {
  readonly overallPassed: boolean;
  readonly workspaceIntegrityFailed: boolean;
  readonly gates: readonly GateOutcome[];
  readonly probePort: number | null;
  readonly getRootStatus: number | null;
  readonly getHealthStatus: number | null;
  readonly autoKilled: boolean;
  readonly workspaceHtmlPaths: readonly string[];
  readonly buildFailed: boolean;
  readonly testFailed: boolean;
  readonly devServerFailed: boolean;
  readonly retryTargetNodeId: string | undefined;
  readonly rootCause: string | null;
  readonly fixInstructions: readonly string[];
}): QaForensicVerdict {
  const buildGate = input.gates.find((g) => g.name === 'Build');
  const testGate = input.gates.find((g) => g.name === 'Test');
  const serverGate = input.gates.find((g) => g.name === 'Dev Server');

  const verdict: QaVerdictStatus = input.workspaceIntegrityFailed
    ? 'BLOCKED'
    : input.overallPassed
      ? 'PASS'
      : 'FAIL';

  const failedGate: QaForensicVerdict['failed_gate'] = input.overallPassed
    ? null
    : input.workspaceIntegrityFailed
      ? null
      : input.buildFailed
        ? 'build'
        : input.testFailed
          ? 'unit_api_tests'
          : input.devServerFailed
            ? 'live_server_probe'
            : null;

  return {
    verdict,
    missing_prerequisites: input.workspaceIntegrityFailed
      ? ['package.json or runnable HTML/server artifact']
      : [],
    gates: {
      build: {
        status: buildGate !== undefined ? mapGateStatus(buildGate.status) : 'SKIPPED',
        evidence: clampQaEvidence(buildGate?.detail ?? 'No scripts.build in package.json'),
      },
      unit_api_tests: {
        status: testGate !== undefined ? mapGateStatus(testGate.status) : 'SKIPPED',
        evidence: clampQaEvidence(testGate?.detail ?? 'No scripts.test in package.json'),
      },
      live_server_probe: {
        status: serverGate !== undefined ? mapGateStatus(serverGate.status) : 'SKIPPED',
        port: input.probePort,
        get_root_status: input.getRootStatus,
        get_health_status: input.getHealthStatus,
        auto_killed: input.autoKilled,
        evidence: clampQaEvidence(serverGate?.detail ?? 'No start/dev/preview script in package.json'),
      },
    },
    workspace_html_paths: [...input.workspaceHtmlPaths],
    failed_gate: failedGate,
    target_role:
      verdict === 'PASS' ? null : normalizeQaTargetRole(input.retryTargetNodeId),
    root_cause: verdict === 'PASS' ? null : input.rootCause,
    fix_instructions: verdict === 'PASS' ? [] : [...input.fixInstructions],
  };
}

/**
 * Parses a strict QA Forensic JSON verdict (Prompt #7 schema) with safe fallback
 * when an external model/report output deviates from strict JSON.
 */
export function parseQaForensicVerdict(rawContent: string): QaForensicVerdict {
  const parsed = parseStructuredLlmJson(rawContent);
  if (parsed === null || !isRecord(parsed)) {
    const blocked = parsePrerequisiteBlockedStatus(rawContent, null);
    if (blocked !== null) {
      return {
        verdict: 'BLOCKED',
        missing_prerequisites: blocked.missingPrerequisites,
        gates: {
          build: { status: 'SKIPPED', evidence: 'Skipped (BLOCKED prerequisite gate).' },
          unit_api_tests: { status: 'SKIPPED', evidence: 'Skipped (BLOCKED prerequisite gate).' },
          live_server_probe: {
            status: 'SKIPPED',
            port: null,
            get_root_status: null,
            get_health_status: null,
            auto_killed: true,
            evidence: clampQaEvidence(blocked.reason),
          },
        },
        workspace_html_paths: [],
        failed_gate: null,
        target_role: normalizeQaTargetRole(blocked.requiredUpstreamRole) ?? 'ceo_manager',
        root_cause: blocked.reason,
        fix_instructions: [],
      };
    }
    return {
      verdict: 'FAIL',
      missing_prerequisites: [],
      gates: {
        build: { status: 'SKIPPED', evidence: 'Malformed QA output JSON.' },
        unit_api_tests: { status: 'SKIPPED', evidence: 'Malformed QA output JSON.' },
        live_server_probe: {
          status: 'SKIPPED',
          port: null,
          get_root_status: null,
          get_health_status: null,
          auto_killed: true,
          evidence: 'Malformed QA output JSON; fallback triggered.',
        },
      },
      workspace_html_paths: [],
      failed_gate: null,
      target_role: 'ceo_manager',
      root_cause: 'QA response was not valid strict JSON.',
      fix_instructions: ['Re-run empirical 3-gate QA verification.'],
    };
  }

  const rawVerdict = readNonEmptyString(parsed, 'verdict')?.toUpperCase();
  const verdict: QaVerdictStatus =
    rawVerdict === 'PASS' || rawVerdict === 'FAIL' || rawVerdict === 'BLOCKED'
      ? rawVerdict
      : 'FAIL';

  const gatesObj = isRecord(parsed.gates) ? parsed.gates : {};
  const readGate = (key: string): { status: QaGateStatus; evidence: string } => {
    const item = isRecord(gatesObj[key]) ? gatesObj[key] : {};
    const st = readNonEmptyString(item, 'status')?.toUpperCase();
    return {
      status: st === 'PASS' || st === 'FAIL' || st === 'SKIPPED' ? st : 'SKIPPED',
      evidence: clampQaEvidence(readNonEmptyString(item, 'evidence') ?? 'No evidence reported.'),
    };
  };

  const probeObj = isRecord(gatesObj.live_server_probe) ? gatesObj.live_server_probe : {};
  const probeBase = readGate('live_server_probe');
  const failedGateRaw = readNonEmptyString(parsed, 'failed_gate');
  const failedGate: QaForensicVerdict['failed_gate'] =
    failedGateRaw === 'build' ||
    failedGateRaw === 'unit_api_tests' ||
    failedGateRaw === 'live_server_probe'
      ? failedGateRaw
      : null;

  return {
    verdict,
    missing_prerequisites: Array.isArray(parsed.missing_prerequisites)
      ? parsed.missing_prerequisites.filter((x): x is string => typeof x === 'string')
      : [],
    gates: {
      build: readGate('build'),
      unit_api_tests: readGate('unit_api_tests'),
      live_server_probe: {
        status: probeBase.status,
        port: typeof probeObj.port === 'number' ? probeObj.port : null,
        get_root_status:
          typeof probeObj.get_root_status === 'number' ? probeObj.get_root_status : null,
        get_health_status:
          typeof probeObj.get_health_status === 'number' ? probeObj.get_health_status : null,
        auto_killed: typeof probeObj.auto_killed === 'boolean' ? probeObj.auto_killed : true,
        evidence: probeBase.evidence,
      },
    },
    workspace_html_paths: Array.isArray(parsed.workspace_html_paths)
      ? parsed.workspace_html_paths.filter((x): x is string => typeof x === 'string')
      : [],
    failed_gate: failedGate,
    target_role: normalizeQaTargetRole(readNonEmptyString(parsed, 'target_role')),
    root_cause:
      parsed.root_cause === null ? null : (readNonEmptyString(parsed, 'root_cause') ?? null),
    fix_instructions: Array.isArray(parsed.fix_instructions)
      ? parsed.fix_instructions.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

async function readPackageScripts(context: AgentStepContext): Promise<ParsedPackageScripts> {
  if (!(await context.sandbox.exists('package.json'))) {
    return {};
  }
  try {
    const raw = await context.sandbox.readFile('package.json');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
      return {};
    }
    const scriptsRecord = parsed.scripts;
    const readScript = (key: string): string | undefined => {
      const value = scriptsRecord[key];
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
    };
    const build = readScript('build');
    const test = readScript('test');
    const start = readScript('start');
    const dev = readScript('dev');
    const preview = readScript('preview');

    return {
      ...(build !== undefined ? { build } : {}),
      ...(test !== undefined && !test.includes('no test specified') ? { test } : {}),
      ...(start !== undefined ? { start } : {}),
      ...(dev !== undefined ? { dev } : {}),
      ...(preview !== undefined ? { preview } : {}),
    };
  } catch {
    return {};
  }
}

function extractHealthPath(backendHandoff: string | undefined): string {
  if (backendHandoff === undefined) {
    return '/';
  }
  const match = /Health Path:\s*`([^`]+)`/i.exec(backendHandoff);
  if (match !== null && match[1] !== undefined && match[1].startsWith('/')) {
    return match[1];
  }
  return '/';
}

function resolveStartCommand(scripts: ParsedPackageScripts): ParsedCommand | null {
  const preferredScript = scripts.start ?? scripts.dev ?? scripts.preview;
  if (preferredScript === undefined) {
    return null;
  }

  const directNode = parseSimpleNodeScript(preferredScript);
  if (directNode !== null) {
    return directNode;
  }

  const scriptName =
    scripts.start !== undefined ? 'start' : scripts.dev !== undefined ? 'dev' : 'preview';
  return { command: 'pnpm', args: ['run', scriptName] };
}

async function runScriptViaWhitelist(
  context: AgentStepContext,
  scriptName: 'build' | 'test',
  scriptBody: string,
): Promise<TerminalCommandResult> {
  const directNode = parseSimpleNodeScript(scriptBody);
  if (directNode !== null) {
    return context.terminalWhitelist.runCommand({
      command: directNode.command,
      args: directNode.args,
    });
  }
  return scriptName === 'build'
    ? context.terminalWhitelist.runBuild()
    : context.terminalWhitelist.runTest();
}

export interface QaEngineerAgentOptions {
  readonly readyTimeoutMs?: number;
}

export class QaEngineerAgent implements AgentStepHandler {
  private readonly readyTimeoutMs: number;

  public constructor(options: QaEngineerAgentOptions = {}) {
    this.readyTimeoutMs = options.readyTimeoutMs ?? 12_000;
  }

  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    // Strict least privilege: QA only holds terminal_whitelist and process_manager (NEVER write_file)
    assertAgentToolAllowed(context.agent, 'terminal_whitelist', context.roleKey);
    assertAgentToolAllowed(context.agent, 'process_manager', context.roleKey);

    const mdContext = await context.hybridContext.readRelevantMarkdown(context.sandbox, [
      'FRONTEND_HANDOFF.md',
      'BACKEND_HANDOFF.md',
    ]);
    const scripts = await readPackageScripts(context);
    const healthPath = extractHealthPath(mdContext['BACKEND_HANDOFF.md']);
    const stackProfile = await loadWorkspaceStackProfile(context.sandbox, context.project.prompt);
    const cleanWorkspaceFiles = filterWorkspaceCodeFiles(await context.sandbox.listFiles());
    const driftResult = validateStackCompliance(stackProfile, cleanWorkspaceFiles);

    const gates: GateOutcome[] = [];
    const rawLogs: string[] = [];
    const failureExcerpts: string[] = [];
    let buildFailed = false;
    let stackDriftFailed = false;
    let testFailed = false;
    let devServerFailed = false;
    let contractHttpFailed = false;
    let rootReturned404 = false;
    let loadedApiContract: ApiContract | null = null;
    let probePort: number | null = null;
    let getRootStatus: number | null = null;
    let getHealthStatus: number | null = null;

    if (!driftResult.ok && driftResult.message !== undefined) {
      stackDriftFailed = true;
      buildFailed = true;
      rawLogs.push(`[GATE 0: STACK COMPLIANCE] FAIL — ${driftResult.message}`);
      failureExcerpts.push(`### Stack Compliance Failure\n${driftResult.message}`);
      gates.push({
        name: 'Build',
        status: 'fail',
        detail: driftResult.message,
      });
    }

    const pythonCmd =
      stackProfile.requestedStack === 'python'
        ? await probeAvailablePythonCommand(context.terminalWhitelist)
        : null;
    const requirementsText = (await context.sandbox.exists('requirements.txt'))
      ? await context.sandbox.readFile('requirements.txt').catch(() => undefined)
      : undefined;
    const nativeCommands = buildNativeStackCommands({
      profile: stackProfile,
      workspaceFiles: cleanWorkspaceFiles,
      ...(pythonCmd !== null ? { pythonCmd } : {}),
      ...(requirementsText !== undefined ? { requirementsText } : {}),
    });

    // ------------------------------------------------------------------------
    // Gate 1: Build Verification (terminal_whitelist)
    // ------------------------------------------------------------------------
    if (stackDriftFailed) {
      // Build gate already failed with STACK_DRIFT above; do not mask with Node fallback.
    } else if (scripts.build !== undefined) {
      try {
        const res = await runScriptViaWhitelist(context, 'build', scripts.build);
        rawLogs.push(
          `[GATE 1: BUILD] exit=${String(res.exitCode)} duration=${res.durationMs}ms\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
        if (res.exitCode === 0 && !res.timedOut) {
          gates.push({ name: 'Build', status: 'pass', detail: `exit 0 (${res.durationMs}ms)` });
        } else {
          buildFailed = true;
          const fullExcerpt = summarizeCommandFailure(res, 1_200);
          failureExcerpts.push(`### Build Failure (exit ${String(res.exitCode)})\n\`\`\`\n${fullExcerpt}\n\`\`\``);
          const snippet = (res.stderr || res.stdout || 'Build failed').trim().slice(0, 300);
          gates.push({
            name: 'Build',
            status: 'fail',
            detail: `exit ${String(res.exitCode)}: ${snippet}`,
          });
        }
      } catch (error: unknown) {
        buildFailed = true;
        const reason = error instanceof Error ? error.message : String(error);
        rawLogs.push(`[GATE 1: BUILD ERROR] ${reason}`);
        failureExcerpts.push(`### Build Error\n\`\`\`\n${reason}\n\`\`\``);
        gates.push({ name: 'Build', status: 'fail', detail: reason.slice(0, 300) });
      }
    } else if (
      stackProfile.requestedStack === 'python' &&
      nativeCommands.pythonSyntaxFiles.length > 0 &&
      pythonCmd !== null
    ) {
      try {
        const res = await context.terminalWhitelist.runCommand({
          command: pythonCmd.command,
          args: [
            ...pythonCmd.prefixArgs,
            '-m',
            'py_compile',
            ...nativeCommands.pythonSyntaxFiles.slice(0, 20),
          ],
        });
        rawLogs.push(
          `[GATE 1: PYTHON PY_COMPILE] exit=${String(res.exitCode)} duration=${res.durationMs}ms\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
        if (res.exitCode === 0 && !res.timedOut) {
          gates.push({
            name: 'Build',
            status: 'pass',
            detail: `py_compile passed (${nativeCommands.pythonSyntaxFiles.length} file(s), ${res.durationMs}ms)`,
          });
        } else {
          buildFailed = true;
          const fullExcerpt = summarizeCommandFailure(res, 1_200);
          failureExcerpts.push(`### Python Syntax Failure\n\`\`\`\n${fullExcerpt}\n\`\`\``);
          gates.push({
            name: 'Build',
            status: 'fail',
            detail: `py_compile exit ${String(res.exitCode)}: ${(res.stderr || res.stdout).trim().slice(0, 280)}`,
          });
        }
      } catch (error: unknown) {
        buildFailed = true;
        const reason = error instanceof Error ? error.message : String(error);
        gates.push({ name: 'Build', status: 'fail', detail: reason.slice(0, 300) });
      }
    } else if (
      cleanWorkspaceFiles.some((f) => /\.(?:mjs|cjs|js|ts|tsx|jsx|html|htm|py|go)$/i.test(f))
    ) {
      // Fallback syntax/static build verification when package.json lacks scripts.build
      const fallbackCheck = await runDevSelfCheck(context.sandbox, {
        roleKey: 'qa_engineer',
        projectPrompt: context.project.prompt,
        stackProfile,
      });
      if (fallbackCheck.passed) {
        gates.push({
          name: 'Build',
          status: 'pass',
          detail: `Static syntax/build check passed (${fallbackCheck.checkedFiles.length} file(s); no scripts.build)`,
        });
      } else {
        buildFailed = true;
        failureExcerpts.push(`### Fallback Syntax/Build Failure\n${fallbackCheck.formattedFeedback}`);
        gates.push({
          name: 'Build',
          status: 'fail',
          detail: fallbackCheck.formattedFeedback.slice(0, 300),
        });
      }
    } else {
      gates.push({ name: 'Build', status: 'skipped', detail: 'No scripts.build in package.json' });
    }

    // ------------------------------------------------------------------------
    // Gate 2: Unit / API Test Verification (terminal_whitelist)
    // ------------------------------------------------------------------------
    let effectiveTestScript = scripts.test;
    if (effectiveTestScript === undefined && stackProfile.requestedStack !== 'python') {
      for (const fallbackTestFile of ['server.test.mjs', 'src/server.test.mjs', 'server.test.js']) {
        if (await context.sandbox.exists(fallbackTestFile)) {
          effectiveTestScript = `node --test ${fallbackTestFile}`;
          break;
        }
      }
    }

    if (effectiveTestScript !== undefined) {
      try {
        const res = await runScriptViaWhitelist(context, 'test', effectiveTestScript);
        rawLogs.push(
          `[GATE 2: TEST] exit=${String(res.exitCode)} duration=${res.durationMs}ms\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
        if (res.exitCode === 0 && !res.timedOut) {
          gates.push({ name: 'Test', status: 'pass', detail: `exit 0 (${res.durationMs}ms)` });
        } else {
          testFailed = true;
          const fullExcerpt = summarizeCommandFailure(res, 1_200);
          failureExcerpts.push(`### Test Failure (exit ${String(res.exitCode)})\n\`\`\`\n${fullExcerpt}\n\`\`\``);
          const snippet = (res.stderr || res.stdout || 'Tests failed').trim().slice(0, 300);
          gates.push({
            name: 'Test',
            status: 'fail',
            detail: `exit ${String(res.exitCode)}: ${snippet}`,
          });
        }
      } catch (error: unknown) {
        testFailed = true;
        const reason = error instanceof Error ? error.message : String(error);
        rawLogs.push(`[GATE 2: TEST ERROR] ${reason}`);
        failureExcerpts.push(`### Test Error\n\`\`\`\n${reason}\n\`\`\``);
        gates.push({ name: 'Test', status: 'fail', detail: reason.slice(0, 300) });
      }
    } else if (nativeCommands.testCommands.length > 0 && !stackDriftFailed) {
      const nativeTest = nativeCommands.testCommands[0]!;
      try {
        const res = await context.terminalWhitelist.runCommand({
          command: nativeTest.command,
          args: nativeTest.args,
        });
        rawLogs.push(
          `[GATE 2: ${nativeTest.label.toUpperCase()}] exit=${String(res.exitCode)} duration=${res.durationMs}ms\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
        if (res.exitCode === 0 && !res.timedOut) {
          gates.push({
            name: 'Test',
            status: 'pass',
            detail: `${nativeTest.label} passed (${res.durationMs}ms)`,
          });
        } else {
          testFailed = true;
          const fullExcerpt = summarizeCommandFailure(res, 1_200);
          failureExcerpts.push(`### ${nativeTest.label} Failure\n\`\`\`\n${fullExcerpt}\n\`\`\``);
          gates.push({
            name: 'Test',
            status: 'fail',
            detail: `${nativeTest.label} exit ${String(res.exitCode)}: ${(res.stderr || res.stdout).trim().slice(0, 280)}`,
          });
        }
      } catch (error: unknown) {
        testFailed = true;
        const reason = error instanceof Error ? error.message : String(error);
        gates.push({ name: 'Test', status: 'fail', detail: reason.slice(0, 300) });
      }
    } else {
      gates.push({
        name: 'Test',
        status: 'skipped',
        detail:
          stackProfile.requestedStack === 'static-web'
            ? 'Static web frontend (no backend tests)'
            : 'No scripts.test in package.json',
      });
    }

    // ------------------------------------------------------------------------
    // Gate 3: Managed Dev Server & HTTP Probe (process_manager + Auto-Kill)
    // ------------------------------------------------------------------------
    let startCommand = resolveStartCommand(scripts);
    if (startCommand === null && stackProfile.requestedStack !== 'python') {
      for (const fallbackServerFile of ['server.mjs', 'src/server.mjs', 'server.js']) {
        if (await context.sandbox.exists(fallbackServerFile)) {
          startCommand = { command: 'node', args: [fallbackServerFile] };
          break;
        }
      }
    }
    if (startCommand === null && nativeCommands.serverStartCommand !== null) {
      startCommand = {
        command: nativeCommands.serverStartCommand.command,
        args: nativeCommands.serverStartCommand.args,
      };
    }
    if (startCommand !== null) {
      try {
        const proc = await context.processManager.start({
          projectId: context.project.id,
          sandbox: context.sandbox,
          command: startCommand.command,
          args: startCommand.args,
          readyCheckPath: healthPath,
          readyTimeoutMs: this.readyTimeoutMs,
          maxLifetimeMs: 60_000,
        });

        await context.updateProjectPort(proc.port);
        probePort = proc.port;

        const rootRes = await fetch(`${proc.url}/`, {
          method: 'GET',
          signal: AbortSignal.timeout(3_000),
        });
        getRootStatus = rootRes.status;
        let probeDetail = `GET / -> HTTP ${rootRes.status} on port ${proc.port}`;
        let probeOk = rootRes.status < 400;
        if (rootRes.status === 404) {
          rootReturned404 = true;
        }

        if (healthPath !== '/') {
          const healthRes = await fetch(`${proc.url}${healthPath}`, {
            method: 'GET',
            signal: AbortSignal.timeout(3_000),
          });
          getHealthStatus = healthRes.status;
          probeDetail += `; GET ${healthPath} -> HTTP ${healthRes.status}`;
          probeOk = probeOk && healthRes.status < 400;
        } else {
          getHealthStatus = rootRes.status;
        }

        rawLogs.push(`[GATE 3: DEV SERVER] url=${proc.url} pid=${proc.pid} ${probeDetail}`);

        if (probeOk) {
          gates.push({ name: 'Dev Server', status: 'pass', detail: probeDetail });
        } else {
          devServerFailed = true;
          failureExcerpts.push(`### Dev Server Probe Failure\n${probeDetail}`);
          gates.push({ name: 'Dev Server', status: 'fail', detail: probeDetail });
        }

        // Gate 4: Live API_CONTRACT.json Endpoint Probes (while Dev Server is running)
        const apiContract = await loadApiContract(context.sandbox);
        loadedApiContract = apiContract;
        if (apiContract !== null) {
          const contractProbe = await verifyContractEndpoints(proc.url, apiContract);
          if (contractProbe.checkedCount > 0) {
            rawLogs.push(
              `[GATE 4: API CONTRACT] ${contractProbe.summary}\n${contractProbe.results.map((r) => `- ${r.detail}`).join('\n')}`,
            );
            if (contractProbe.passed) {
              gates.push({
                name: 'API Contract',
                status: 'pass',
                detail: contractProbe.summary,
              });
            } else {
              devServerFailed = true;
              contractHttpFailed = true;
              failureExcerpts.push(
                `### API Contract Endpoint Failures\n${contractProbe.failures.map((f) => `- ${f.detail}`).join('\n')}`,
              );
              gates.push({
                name: 'API Contract',
                status: 'fail',
                detail: contractProbe.summary,
              });
            }
          }
        }
      } catch (error: unknown) {
        devServerFailed = true;
        const reason = error instanceof Error ? error.message : String(error);
        rawLogs.push(`[GATE 3: DEV SERVER ERROR] ${reason}`);
        failureExcerpts.push(`### Dev Server Startup Error\n\`\`\`\n${reason}\n\`\`\``);
        gates.push({ name: 'Dev Server', status: 'fail', detail: reason });
      } finally {
        // Guaranteed Auto-Kill and port cleanup regardless of pass/fail/error/pause
        await context.processManager.stop(context.project.id);
        await context.updateProjectPort(null);
      }
    } else {
      const apiContract = await loadApiContract(context.sandbox);
      loadedApiContract = apiContract;
      const requiresBackendServer = (apiContract?.endpoints.length ?? 0) > 0;
      if (requiresBackendServer) {
        devServerFailed = true;
        contractHttpFailed = true;
        const missingStartMsg =
          'API_CONTRACT.json defines backend endpoints, but package.json has no start/dev script and no server.mjs entry was found.';
        failureExcerpts.push(`### Missing Backend Server Entry\n${missingStartMsg}`);
        rawLogs.push(`[GATE 3: DEV SERVER] FAIL — ${missingStartMsg}`);
        gates.push({
          name: 'Dev Server',
          status: 'fail',
          detail: missingStartMsg,
        });
      } else {
        gates.push({
          name: 'Dev Server',
          status: 'skipped',
          detail: 'No start/dev/preview script in package.json',
        });
      }
    }

    const testOrServerFailed = testFailed || devServerFailed;
    const allGatesSkipped = gates.every((gate) => gate.status === 'skipped');
    let workspaceIntegrityFailed = false;
    let workspaceTree =
      buildFailed || testOrServerFailed || allGatesSkipped
        ? await listWorkspaceTreeSummary(context.sandbox)
        : null;

    if (allGatesSkipped && workspaceTree !== null) {
      const hasPackageJson = workspaceTree.allFiles.some(
        (filePath) => filePath.toLowerCase() === 'package.json',
      );
      const hasHtmlEntry = workspaceTree.htmlFiles.length > 0;
      const hasNativeSource = workspaceTree.allFiles.some((filePath) =>
        /\.(?:py|go|mjs|cjs|js|ts|tsx|jsx)$/i.test(filePath),
      );
      if (!hasPackageJson && !hasHtmlEntry && !hasNativeSource) {
        workspaceIntegrityFailed = true;
        const emptyDetail =
          'All QA gates were skipped and no package.json, source code, or HTML entry file exists in workspace (refusing to pass an empty/unbuilt project).';
        gates.push({
          name: 'Workspace Integrity',
          status: 'fail',
          detail: emptyDetail,
        });
        failureExcerpts.push(`### Workspace Integrity Failure\n${emptyDetail}`);
        rawLogs.push(`[GATE 0: WORKSPACE INTEGRITY] FAIL — ${emptyDetail}`);
      }
    }

    const overallPassed = !buildFailed && !testOrServerFailed && !workspaceIntegrityFailed;
    if (!overallPassed && workspaceTree === null) {
      workspaceTree = await listWorkspaceTreeSummary(context.sandbox);
    }
    const combinedFailureText = failureExcerpts.join('\n\n');
    const diagnosticHints =
      !overallPassed && workspaceTree !== null
        ? buildTargetedDiagnosticHint(combinedFailureText, workspaceTree.allFiles)
        : '';

    let smartErrorReport: SmartErrorReport | null = null;
    if (!overallPassed) {
      const apiContractForRouting = loadedApiContract ?? (await loadApiContract(context.sandbox));
      const failedStage: FailedStage = stackDriftFailed
        ? 'build'
        : contractHttpFailed
          ? 'contract_http'
          : devServerFailed
            ? 'dev_server'
            : testFailed
              ? 'test'
              : 'build';
      smartErrorReport = await parseSmartErrors({
        rawOutput: combinedFailureText.length > 0 ? combinedFailureText : rawLogs.join('\n\n'),
        workspaceDir: context.sandbox.projectRoot,
        sandbox: context.sandbox,
        apiContract: apiContractForRouting,
        failedStage,
      });
    }

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: overallPassed ? 'qa_verification_pass' : 'qa_verification_fail',
      rawOutput: rawLogs.join('\n\n'),
    });

    const availableNodeIds = new Set(context.company.workflow_graph.nodes.map((node) => node.id));
    const resolvedWorkspaceTree = workspaceTree ?? (await listWorkspaceTreeSummary(context.sandbox));
    const missingFrontendHtmlOnly =
      !overallPassed &&
      rootReturned404 &&
      !testFailed &&
      !buildFailed &&
      resolvedWorkspaceTree.htmlFiles.length === 0;
    const missingSpec = !overallPassed && !(await context.sandbox.exists('SPEC.md'));

    const smartTargetNodeId =
      smartErrorReport !== null && availableNodeIds.has(smartErrorReport.targetRole)
        ? smartErrorReport.targetRole
        : undefined;

    const retryTargetNodeId = overallPassed
      ? undefined
      : stackDriftFailed && availableNodeIds.has('backend_dev')
        ? 'backend_dev'
        : workspaceIntegrityFailed
        ? missingSpec && availableNodeIds.has('ceo_manager')
          ? 'ceo_manager'
          : availableNodeIds.has('frontend_dev')
            ? 'frontend_dev'
            : availableNodeIds.has('ceo_manager')
              ? 'ceo_manager'
              : undefined
        : missingFrontendHtmlOnly && availableNodeIds.has('frontend_dev')
          ? 'frontend_dev'
          : smartTargetNodeId !== undefined
            ? smartTargetNodeId
            : testOrServerFailed && availableNodeIds.has('backend_dev')
              ? 'backend_dev'
              : buildFailed && availableNodeIds.has('frontend_dev')
                ? 'frontend_dev'
                : availableNodeIds.has('ceo_manager')
                  ? 'ceo_manager'
                  : undefined;

    const failedSummary = gates
      .filter((g) => g.status === 'fail')
      .map((g) => `${g.name} failed (${g.detail})`)
      .join('; ');

    const fixInstructions: string[] = [];
    if (smartErrorReport !== null && smartErrorReport.diagnostics.length > 0) {
      for (const diag of smartErrorReport.diagnostics.slice(0, 4)) {
        fixInstructions.push(diag.message);
      }
    } else if (!overallPassed && failedSummary.length > 0) {
      fixInstructions.push(failedSummary);
    }

    const forensicVerdict = buildQaForensicVerdict({
      overallPassed,
      workspaceIntegrityFailed,
      gates,
      probePort,
      getRootStatus,
      getHealthStatus,
      autoKilled: context.processManager.listActiveProcesses().length === 0,
      workspaceHtmlPaths: resolvedWorkspaceTree.htmlFiles,
      buildFailed,
      testFailed,
      devServerFailed,
      retryTargetNodeId,
      rootCause: overallPassed
        ? null
        : (smartErrorReport?.diagnostics[0]?.message ?? (failedSummary || 'QA gate check failed.')),
      fixInstructions,
    });

    const qaReportMarkdown = [
      '# QA Verification Report',
      '',
      `- Project: ${context.project.title}`,
      `- Overall Status: **${overallPassed ? 'PASS' : 'FAIL'}**`,
      `- Verdict: \`${forensicVerdict.verdict}\``,
      `- Timestamp: ${new Date().toISOString()}`,
      '',
      '## Verification Gates',
      ...gates.map((gate) => `- **${gate.name}** [${gate.status.toUpperCase()}]: ${gate.detail}`),
      ...(!overallPassed && smartErrorReport !== null ? ['', smartErrorReport.retryBrief] : []),
      ...(!overallPassed && diagnosticHints.length > 0
        ? ['', '## Root-Cause Diagnosis & Fix Hints', diagnosticHints]
        : []),
      ...(!overallPassed
        ? [
            '',
            '## Workspace Files Found',
            resolvedWorkspaceTree.htmlFiles.length > 0
              ? `- HTML Entry Files: ${resolvedWorkspaceTree.htmlFiles.map((f) => `\`${f}\``).join(', ')}`
              : '- HTML Entry Files: *(none found in workspace)*',
            resolvedWorkspaceTree.treeText,
          ]
        : []),
      ...(!overallPassed && context.repoMap !== undefined && context.repoMap.trim().length > 0
        ? ['', '## Compact Repo Map', context.repoMap]
        : []),
      ...(!overallPassed &&
      context.contractContext !== undefined &&
      context.contractContext.trim().length > 0
        ? ['', '## Machine-Readable Contracts', context.contractContext]
        : []),
      ...(!overallPassed && failureExcerpts.length > 0
        ? ['', '## Detailed Failure Output', combinedFailureText]
        : []),
      '',
      '## QA Forensic Verdict (JSON)',
      '```json',
      JSON.stringify(forensicVerdict, null, 2),
      '```',
      '',
      '*(Full stdout/stderr logs are stored locally in `worker-run.log`)*',
      '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'QA_REPORT.md',
      qaReportMarkdown,
    );

    if (overallPassed) {
      if (!stackProfile.hasUi) {
        const hasDevOps = availableNodeIds.has('devops_release');
        return {
          decision: 'next',
          ...(hasDevOps ? { nextNodeId: 'devops_release' } : {}),
          summary: `QA passed all gates (${gates.map((g) => `${g.name}:${g.status}`).join(', ')}); skipped Visual Reviewer (non-UI / CLI / API-only stack).`,
          stepStatus: 'completed',
        };
      }
      const hasVisualReviewer = context.company.workflow_graph.nodes.some(
        (node) => node.id === 'visual_reviewer',
      );
      return {
        decision: 'next',
        ...(hasVisualReviewer ? { nextNodeId: 'visual_reviewer' } : {}),
        summary: `QA passed all gates (${gates.map((g) => `${g.name}:${g.status}`).join(', ')}); dev server auto-killed.`,
        stepStatus: 'completed',
      };
    }

    const smartDiagHeadline =
      smartErrorReport !== null && smartErrorReport.diagnostics[0] !== undefined
        ? ` [${smartErrorReport.primaryCategory}${
            smartErrorReport.diagnostics[0].file !== undefined
              ? ` @ ${smartErrorReport.diagnostics[0].file}${
                  smartErrorReport.diagnostics[0].line !== undefined
                    ? `:${smartErrorReport.diagnostics[0].line}`
                    : ''
                }`
              : ''
          }]`
        : '';

    return {
      decision: 'retry',
      ...(retryTargetNodeId !== undefined ? { retryTargetNodeId } : {}),
      ...(smartErrorReport !== null ? { smartDiagnostics: smartErrorReport.diagnostics } : {}),
      errorFingerprint: normalizeErrorFingerprint(failedSummary),
      summary: `QA ${forensicVerdict.verdict === 'BLOCKED' ? 'BLOCKED' : 'failed'}${smartDiagHeadline}: ${failedSummary}. Routed to ${retryTargetNodeId ?? 'retry target'} (see QA_REPORT.md).`,
      stepStatus: 'retry',
    };
  }
}
