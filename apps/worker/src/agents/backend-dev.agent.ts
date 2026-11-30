import { assembleBudgetedContext } from '../context/context-budget-guard.js';
import { buildRepoMap } from '../context/repo-map-builder.js';
import { buildCompactContractContext } from '../contracts/contract-loader.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import { runDevSelfCorrectionLoop } from '../orchestrator/dev-self-correction-loop.js';
import { patchFileInSandbox } from '../tools/patch-file-tool.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';
import { FileOwnershipError } from '../workspace/file-ownership-guard.js';
import {
  parsePrerequisiteBlockedStatus,
  resolveBlockedGateStepResult,
} from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  buildNativeStackCommands,
  loadWorkspaceStackProfile,
  probeAvailablePythonCommand,
} from '../verification/stack-adapter.js';
import {
  MAX_INTERNAL_SELF_HEAL_ATTEMPTS,
  buildTargetedDiagnosticHint,
  listWorkspaceTreeSummary,
  normalizeErrorFingerprint,
  summarizeCommandFailure,
} from './self-heal-helper.js';
import {
  SURGICAL_EDIT_PROMPT_GUIDANCE,
  assertAgentToolAllowed,
  assertDerivedToolAllowed,
  buildZeroWriteRecoveryPrompt,
  formatLatestOwnerRequestBlock,
  isRecord,
  parseStructuredCodePatch,
  parseStructuredLlmJson,
  sanitizeAgentTextAgainstChinese,
} from './tool-guard.js';

type ParsedCodePatch = NonNullable<ReturnType<typeof parseStructuredCodePatch>>;

const BACKEND_CONTEXT_MARKDOWN = [
  'BRIEF.md',
  'SPEC.md',
  'TASKS.md',
  'ARCHITECTURE.md',
  'FRONTEND_HANDOFF.md',
  'QA_REPORT.md',
] as const;

const MAX_EXISTING_FILES = 8;
const MAX_EXISTING_FILE_CHARS = 4_000;
const BACKEND_FILE_PATTERN = /\.(js|ts|mjs|cjs|json|sql)$/i;

async function readExistingBackendAndSqlFiles(
  context: AgentStepContext,
): Promise<{ readonly sqlFiles: Record<string, string>; readonly codeFiles: Record<string, string> }> {
  const allFiles = await context.sandbox.listFiles();
  const sqlFiles: Record<string, string> = {};
  const codeFiles: Record<string, string> = {};

  for (const filePath of allFiles) {
    if (filePath.toLowerCase().endsWith('.sql')) {
      const content = await context.sandbox.readFile(filePath);
      sqlFiles[filePath] = content.slice(0, MAX_EXISTING_FILE_CHARS);
    }
  }

  const codeCandidates = allFiles
    .filter(
      (filePath) =>
        !filePath.startsWith(`${AGENTS_ROOT_DIR}/`) &&
        BACKEND_FILE_PATTERN.test(filePath) &&
        !filePath.toLowerCase().endsWith('.sql') &&
        !filePath.toLowerCase().endsWith('lock.json'),
    )
    .slice(0, MAX_EXISTING_FILES);

  for (const filePath of codeCandidates) {
    const content = await context.sandbox.readFile(filePath);
    codeFiles[filePath] =
      content.length > MAX_EXISTING_FILE_CHARS
        ? `${content.slice(0, MAX_EXISTING_FILE_CHARS)}\n/* ...truncated */`
        : content;
  }

  return { sqlFiles, codeFiles };
}

async function hasRunnablePackageTestScript(context: AgentStepContext): Promise<boolean> {
  if (!(await context.sandbox.exists('package.json'))) {
    return false;
  }
  try {
    const raw = await context.sandbox.readFile('package.json');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
      return false;
    }
    const testScript = parsed.scripts.test;
    return (
      typeof testScript === 'string' &&
      testScript.trim().length > 0 &&
      !testScript.includes('no test specified')
    );
  } catch {
    return false;
  }
}

async function readFilesForRepairPrompt(
  context: AgentStepContext,
  candidatePaths: readonly string[],
): Promise<string> {
  const uniquePaths = Array.from(new Set(candidatePaths)).slice(0, MAX_EXISTING_FILES);
  const blocks: string[] = [];
  for (const filePath of uniquePaths) {
    if (await context.sandbox.exists(filePath)) {
      const content = await context.sandbox.readFile(filePath);
      const clipped =
        content.length > MAX_EXISTING_FILE_CHARS
          ? `${content.slice(0, MAX_EXISTING_FILE_CHARS)}\n/* ...truncated */`
          : content;
      blocks.push(`### CURRENT FILE: ${filePath}\n\`\`\`\n${clipped}\n\`\`\``);
    }
  }
  return blocks.join('\n\n');
}

async function runBackendTestSafely(
  context: AgentStepContext,
  patch: ParsedCodePatch | null,
  requestedStack?: string,
): Promise<{ readonly result: TerminalCommandResult | null; readonly errorMessage: string | null }> {
  const hasPkgTest = await hasRunnablePackageTestScript(context);
  const shouldRunTest = patch?.testCommand !== undefined || hasPkgTest;
  if (!shouldRunTest) {
    if (requestedStack === 'python') {
      const files = await context.sandbox.listFiles();
      const pythonCmd = await probeAvailablePythonCommand(context.terminalWhitelist);
      if (pythonCmd !== null) {
        const plan = buildNativeStackCommands({
          profile: {
            requestedStack: 'python',
            hasUi: true,
            detectionSource: 'prompt',
            evidence: 'Python backend check',
          },
          workspaceFiles: files,
          pythonCmd,
        });
        const firstTest = plan.testCommands[0];
        if (firstTest !== undefined) {
          assertAgentToolAllowed(context.agent, 'run_test', context.roleKey);
          try {
            const result = await context.terminalWhitelist.runCommand({
              command: firstTest.command,
              args: firstTest.args,
            });
            return { result, errorMessage: null };
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            return { result: null, errorMessage: message };
          }
        }
      }
    }
    return { result: null, errorMessage: null };
  }

  assertAgentToolAllowed(context.agent, 'run_test', context.roleKey);
  try {
    const result =
      patch?.testCommand !== undefined
        ? await context.terminalWhitelist.runCommand({
            command: patch.testCommand.command,
            args: patch.testCommand.args,
          })
        : await context.terminalWhitelist.runTest();
    return { result, errorMessage: null };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { result: null, errorMessage: message };
  }
}

async function ensureRunnableBackendPackageJson(
  context: AgentStepContext,
  writtenFilesSet: Set<string>,
  requestedStack?: string,
): Promise<void> {
  if (requestedStack === 'python' || requestedStack === 'go') {
    return;
  }
  const serverCandidates = ['server.mjs', 'src/server.mjs', 'server.js', 'index.mjs'];
  let detectedServer: string | null = null;
  for (const candidate of serverCandidates) {
    if (await context.sandbox.exists(candidate)) {
      detectedServer = candidate;
      break;
    }
  }

  const testCandidates = ['server.test.mjs', 'src/server.test.mjs', 'server.test.js'];
  let detectedTest: string | null = null;
  for (const candidate of testCandidates) {
    if (await context.sandbox.exists(candidate)) {
      detectedTest = candidate;
      break;
    }
  }

  if (detectedServer === null && detectedTest === null) {
    return;
  }

  let pkgRecord: Record<string, unknown> = {
    name: context.project.slug || 'app',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: {},
  };
  let originalRaw = '';

  if (await context.sandbox.exists('package.json')) {
    originalRaw = await context.sandbox.readFile('package.json');
    try {
      const parsed: unknown = JSON.parse(originalRaw);
      if (isRecord(parsed)) {
        pkgRecord = { ...parsed };
      }
    } catch {
      // Preserve clean base package.json if malformed JSON existed
    }
  }

  const scripts: Record<string, unknown> = isRecord(pkgRecord.scripts)
    ? { ...pkgRecord.scripts }
    : {};
  let changed = originalRaw.length === 0;

  if (
    typeof pkgRecord.type !== 'string' &&
    ((detectedServer !== null && detectedServer.endsWith('.mjs')) ||
      (detectedTest !== null && detectedTest.endsWith('.mjs')))
  ) {
    pkgRecord.type = 'module';
    changed = true;
  }

  const hasStartScript =
    (typeof scripts.start === 'string' && scripts.start.trim().length > 0) ||
    (typeof scripts.dev === 'string' && scripts.dev.trim().length > 0);
  if (!hasStartScript && detectedServer !== null) {
    scripts.start = `node ${detectedServer}`;
    changed = true;
  }

  const hasTestScript =
    typeof scripts.test === 'string' &&
    scripts.test.trim().length > 0 &&
    !scripts.test.includes('no test specified');
  if (!hasTestScript && detectedTest !== null) {
    scripts.test = `node --test ${detectedTest}`;
    changed = true;
  }

  if (!changed) {
    return;
  }

  pkgRecord.scripts = scripts;
  const formatted = `${JSON.stringify(pkgRecord, null, 2)}\n`;
  if (formatted !== originalRaw) {
    await context.sandbox.writeFile('package.json', formatted);
    writtenFilesSet.add('package.json');
  }
}

export class BackendDevAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    const agent = context.agent!;

    const retryDecision = context.retryDecision;
    const suppressGeneralSkills = retryDecision?.suppressGeneralSkills ?? false;
    const stackProfile = await loadWorkspaceStackProfile(context.sandbox, context.project.prompt);

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      BACKEND_CONTEXT_MARKDOWN,
    );
    const workspaceTree = await listWorkspaceTreeSummary(context.sandbox);
    const repoMapMarkdown = context.repoMap ?? (await buildRepoMap(context.sandbox)).markdown;
    const contractContext =
      context.contractContext ??
      (await buildCompactContractContext(context.sandbox, context.roleKey));
    const { sqlFiles, codeFiles } = await readExistingBackendAndSqlFiles(context);

    const isFixOrRevision =
      retryDecision !== undefined ||
      mdContext['QA_REPORT.md'] !== undefined ||
      (mdContext['BRIEF.md']?.includes('## Revision Request') ?? false);

    const mdBlock = Object.entries(mdContext)
      .map(([name, content]) => `### ${name}\n${content}`)
      .join('\n\n');

    const sqlBlock = Object.entries(sqlFiles)
      .map(([name, content]) => `### SQL SCHEMA: ${name}\n\`\`\`sql\n${content}\n\`\`\``)
      .join('\n\n');

    const existingBlock = Object.entries(codeFiles)
      .map(([name, content]) => `### EXISTING FILE: ${name}\n\`\`\`\n${content}\n\`\`\``)
      .join('\n\n');

    const htmlHintLine =
      workspaceTree.htmlFiles.length > 0
        ? `Detected HTML entry file(s) to serve at GET "/": ${workspaceTree.htmlFiles.join(', ')}`
        : 'Detected HTML entry file(s): none yet (serve public/index.html, dist/index.html, or index.html if present).';

    const targetProvider = context.modelRouter.resolveModelAlias(agent.primary_model);
    const budgetedContext = assembleBudgetedContext({
      taskAndErrors: [
        ...(retryDecision !== undefined ? [retryDecision.focusedRetryPrompt, ''] : []),
        formatLatestOwnerRequestBlock(
          context.project.prompt,
          retryDecision !== undefined
            ? 'Fix ONLY the blocking errors listed above while preserving this Latest Owner Request.'
            : isFixOrRevision
              ? 'Implement this exact Latest Owner Request completely in the backend. Treat older QA PASS reports as historical only.'
              : 'Implement this Latest Owner Request completely in the backend.',
        ),
        '',
        `Project: ${context.project.title}`,
        `Mode: ${
          retryDecision !== undefined
            ? `FOCUSED RETRY (Attempt ${retryDecision.sameErrorCount} — fix ONLY blocking errors)`
            : isFixOrRevision
              ? 'FIX / REVISION (patch existing backend files cleanly)'
              : 'INITIAL IMPLEMENTATION'
        }`,
        '',
        'Workspace File Tree:',
        workspaceTree.treeText,
        htmlHintLine,
        '',
        'Context Documents:',
        mdBlock || '(no markdown docs yet)',
        sqlBlock.length > 0 ? `\nSQL Migrations:\n${sqlBlock}` : '',
        existingBlock.length > 0 ? `\nExisting Workspace Files:\n${existingBlock}` : '',
      ].join('\n'),
      contracts:
        contractContext.length > 0
          ? `Machine-Readable Contracts (STRICT COMPLIANCE):\n${contractContext}`
          : '',
      repoMap: `Compact Repo Map (Files & Real Exports):\n${repoMapMarkdown}`,
      lessons: suppressGeneralSkills ? '' : (context.lessonsLearned ?? ''),
      skills: suppressGeneralSkills ? '' : (context.roleSkills ?? ''),
      goldenExample:
        retryDecision !== undefined || suppressGeneralSkills
          ? ''
          : (context.goldenExample ?? ''),
      ...(targetProvider.kind === 'llm' ? { targetProvider: targetProvider.provider } : {}),
    });
    if (budgetedContext.trimmedSections.length > 0) {
      console.info(
        `[context-guard] backend_dev trimmed [${budgetedContext.trimmedSections.join(', ')}] (${budgetedContext.estimatedTokens} estTokens)`,
      );
    }

    const isPythonTarget = stackProfile.requestedStack === 'python';
    const isGoTarget = stackProfile.requestedStack === 'go';

    const stackPromptContract = isPythonTarget
      ? [
          '{',
          '  "requiresBackend": true | false,',
          '  "summary": "<concise 1-2 sentence summary of Python backend/API changes>",',
          '  "patches": [{ "path": "server.py", "search": "<exact lines to replace>", "replace": "<updated lines>" }],',
          '  "files": [{ "path": "server.py", "content": "<full Python file contents>" }],',
          '  "testCommand": { "command": "python", "args": ["-m", "unittest", "test_server.py"] },',
          '  "startCommand": { "command": "python", "args": ["server.py"] },',
          '  "healthPath": "/api/health",',
          '  "notes": "<short API endpoints & Python run instructions for QA>"',
          '}',
          'Rules:',
          '1. MANDATORY PYTHON STACK LOCK: You MUST implement the backend in Python (`*.py`, e.g. `server.py` / `app.py` and `test_server.py`) using Python standard library (`http.server` / `ThreadingHTTPServer`, `sqlite3`, `json`, `urllib`, `unittest`) unless `requirements.txt` dependencies are installed. NEVER rewrite this into Node.js (`server.mjs`/`server.js`)!',
          '2. PORT & IMPORT SAFETY: Expose `create_app_server(port=0)` / `ThreadingHTTPServer`, read `int(os.environ.get("PORT", "4100"))` bound to `127.0.0.1`, and call `serve_forever()` ONLY under `if __name__ == "__main__":`.',
          '3. STATIC FRONTEND & HEALTH: Match every REST endpoint path, HTTP method, and JSON key defined in ARCHITECTURE.md. Serve static files from `public/` (fallback `dist/` or `.`) so `GET /` returns HTTP 200 `text/html; charset=utf-8` with proper MIME types + Path Traversal protection, and expose `GET /api/health` returning HTTP 200 JSON `{"ok": true}`.',
          '4. SELF-CONTAINED TESTS (`test_server.py`): Run with `unittest` on ephemeral port `0` (start server in a daemon thread, verify `/api/health`, `/`, CRUD endpoints + SQLite persistence, and `shutdown()` in `tearDown`/finally). NEVER hardcode port 4100 in tests.',
          '5. CROSS-PLATFORM COMPATIBILITY: Never execute OS-specific shell scripts.',
          '6. Do NOT overwrite frontend files (`public/**`, `*.html`, `*.css`).',
          `7. ${SURGICAL_EDIT_PROMPT_GUIDANCE}`,
        ]
      : isGoTarget
        ? [
            '{',
            '  "requiresBackend": true | false,',
            '  "summary": "<concise 1-2 sentence summary of Go backend/API changes>",',
            '  "patches": [{ "path": "main.go", "search": "<exact lines to replace>", "replace": "<updated lines>" }],',
            '  "files": [{ "path": "main.go", "content": "<full Go file contents>" }],',
            '  "testCommand": { "command": "go", "args": ["test", "./..."] },',
            '  "startCommand": { "command": "go", "args": ["run", "main.go"] },',
            '  "healthPath": "/api/health",',
            '  "notes": "<short API endpoints & Go run instructions for QA>"',
            '}',
            'Rules:',
            '1. MANDATORY GO STACK LOCK: Write backend strictly in Go (`go.mod`, `main.go`, `main_test.go`) using Go stdlib (`net/http`, `encoding/json`, `testing`). Never switch to Node.js.',
            '2. Read `PORT` env var bound to `127.0.0.1:PORT` (default `4100`), expose `GET /api/health` returning `{"ok": true}`, and serve static `public/` safely on `GET /`.',
            `3. ${SURGICAL_EDIT_PROMPT_GUIDANCE}`,
          ]
        : [
            '{',
            '  "requiresBackend": true | false,',
            '  "summary": "<concise 1-2 sentence summary of backend/API changes>",',
            '  "patches": [{ "path": "relative/existing.mjs", "search": "<exact lines to replace>", "replace": "<updated lines>" }],',
            '  "files": [{ "path": "relative/path.mjs", "content": "<full file contents>" }],',
            '  "testCommand": { "command": "node", "args": ["--test", "server.test.mjs"] },',
            '  "startCommand": { "command": "node", "args": ["server.mjs"] },',
            '  "healthPath": "/api/health",',
            '  "notes": "<short API endpoints & run instructions for QA>"',
            '}',
            'Rules:',
            '1. CRITICAL ZERO-DEPENDENCY RULE: Do NOT import uninstalled third-party npm packages (NEVER import express, cors, body-parser, sqlite3, jest, vitest, etc.) because node_modules is not installed in the sandbox. Use ONLY Node.js built-in modules (node:http, node:fs, node:path, node:url, node:test, node:assert/strict, and optional local SQLite or persistent JSON/in-memory store matching db/migrations/*.sql columns).',
            '2. PORT & IMPORT SAFETY: Export `createAppServer()` from `server.mjs`, read `Number(process.env.PORT) || 4100` bound to `127.0.0.1`, and ONLY call `server.listen(...)` when executed directly (`if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))`).',
            '3. STATIC FRONTEND & HEALTH: Match every REST endpoint path, HTTP method, and JSON key defined in ARCHITECTURE.md. Serve static frontend files from the ACTUAL HTML directory shown in Workspace File Tree (searching `public/`, `dist/`, and project root via `path.dirname(fileURLToPath(import.meta.url))`) so `GET /` ALWAYS returns HTTP 200 with `text/html` and `.css`/`.js` return proper MIME types, AND expose `GET /api/health` returning HTTP 200 JSON `{ "ok": true }`.',
            '4. SELF-CONTAINED TESTS: `node --test` runs with NO external server running. In `server.test.mjs`, import `createAppServer()`, start it on ephemeral port `0` (`await new Promise((r) => server.listen(0, "127.0.0.1", r))`), verify BOTH `GET /api/health` (HTTP 200) AND `GET /` (HTTP 200 HTML when HTML exists) plus CRUD routes against `http://127.0.0.1:${server.address().port}`, and ALWAYS close the server in `finally` / `after()`. NEVER hardcode port 4100 in tests.',
            '5. CROSS-PLATFORM SCRIPTS: Ensure `package.json` scripts ("start", "build", "test") are 100% Windows + Linux cross-platform (never use cp -r, mkdir -p, or rm -rf).',
            '6. If static-only landing page, set requiresBackend: false and files: [].',
            `7. ${SURGICAL_EDIT_PROMPT_GUIDANCE}`,
          ];

    const userPrompt = [
      budgetedContext.assembledContext,
      '',
      `TARGET BACKEND STACK: ${stackProfile.requestedStack.toUpperCase()} (${stackProfile.evidence})`,
      'Respond with ONLY a valid JSON object matching:',
      ...stackPromptContract,
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.backend_dev;
    const specialistSystemPrompt = composeSpecialistSystemPrompt(
      'backend_dev',
      agent.system_prompt,
    );
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      roleKey: context.roleKey,
      executionPurpose: retryDecision?.shouldEscalateModel ? 'escalate_retry' : 'coding',
      messages: [
        { role: 'system', content: specialistSystemPrompt },
        { role: 'user', content: userPrompt },
      ],
      jsonMode: true,
      temperature: mastery.temperature,
      maxTokens: mastery.maxTokens,
    });

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: 'backend_dev_generation',
      model: {
        provider: completion.provider,
        requestedModel: completion.requestedModel,
        actualModel: completion.actualModel,
        usedFallback: completion.usedFallback,
        ...(completion.fallbackReason !== undefined
          ? { fallbackReason: completion.fallbackReason }
          : {}),
        durationMs: completion.durationMs,
      },
      rawPrompt: userPrompt,
      rawOutput: completion.content,
    });

    const rawParsedJson = parseStructuredLlmJson(completion.content);
    const blockedStatus = parsePrerequisiteBlockedStatus(completion.content, rawParsedJson);
    if (blockedStatus !== null) {
      return resolveBlockedGateStepResult(context, blockedStatus);
    }

    let activePatch = parseStructuredCodePatch(completion.content);
    const requiresBackend = activePatch?.requiresBackend ?? true;

    if (
      !requiresBackend &&
      (activePatch === null ||
        (activePatch.files.length === 0 && (activePatch.patches?.length ?? 0) === 0))
    ) {
      const staticHandoff = [
        '# Backend Dev Handoff',
        '',
        `- Project: ${context.project.title}`,
        '- Backend Required: No (static/client-only project)',
        activePatch?.notes !== undefined ? `\n## Notes\n${activePatch.notes}\n` : '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'BACKEND_HANDOFF.md',
        staticHandoff,
      );

      return {
        decision: 'next',
        summary: sanitizeAgentTextAgainstChinese(
          activePatch?.summary,
          `Backend Dev confirmed "${context.project.title}" is static-only; skipped server creation.`,
          context.project.prompt,
        ),
        stepStatus: 'completed',
        touchedFiles: [],
      };
    }

    const writtenFilesSet = new Set<string>();
    const patchFailures: string[] = [];
    const applyPatchFiles = async (patchToApply: ParsedCodePatch | null): Promise<string[]> => {
      if (patchToApply === null) {
        return [];
      }
      const touchedThisPass: string[] = [];

      if (patchToApply.patches !== undefined && patchToApply.patches.length > 0) {
        assertDerivedToolAllowed(context.agent, 'patch_file', context.roleKey);
        for (const patchOp of patchToApply.patches) {
          const patchRes = await patchFileInSandbox(context.sandbox, {
            ...patchOp,
            roleKey: context.roleKey,
          });
          if (patchRes.ok) {
            writtenFilesSet.add(patchRes.path);
            touchedThisPass.push(patchRes.path);
          } else {
            patchFailures.push(`${patchOp.path}: ${patchRes.message}`);
            await context.hybridContext.writeRawLog(context.sandbox, {
              projectId: context.project.id,
              nodeId: context.node.id,
              roleKey: context.roleKey,
              event: 'backend_dev_patch_file_failed',
              note: patchRes.message,
            });
          }
        }
      }

      if (patchToApply.files.length > 0) {
        assertAgentToolAllowed(context.agent, 'write_file', context.roleKey);
        for (const file of patchToApply.files) {
          try {
            const result = await context.sandbox.writeFile(file.path, file.content, {
              roleKey: context.roleKey,
            });
            writtenFilesSet.add(result.path);
            touchedThisPass.push(result.path);
          } catch (writeErr: unknown) {
            if (writeErr instanceof FileOwnershipError) {
              patchFailures.push(`${file.path}: ${writeErr.message}`);
              await context.hybridContext.writeRawLog(context.sandbox, {
                projectId: context.project.id,
                nodeId: context.node.id,
                roleKey: context.roleKey,
                event: 'backend_dev_file_ownership_denied',
                note: writeErr.message,
              });
              continue;
            }
            throw writeErr;
          }
        }
      }

      return touchedThisPass;
    };

    await applyPatchFiles(activePatch);

    if (
      writtenFilesSet.size === 0 &&
      patchFailures.length > 0 &&
      !context.abortSignal.aborted
    ) {
      const recoveryPrompt = buildZeroWriteRecoveryPrompt({
        prompt: context.project.prompt,
        patchFailures,
        existingBlock,
      });
      const recoveryCompletion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        roleKey: context.roleKey,
        executionPurpose: 'coding',
        messages: [
          { role: 'system', content: specialistSystemPrompt },
          { role: 'user', content: recoveryPrompt },
        ],
        jsonMode: true,
        temperature: mastery.temperature,
        maxTokens: mastery.maxTokens,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'backend_dev_zero_write_recovery',
        rawPrompt: recoveryPrompt,
        rawOutput: recoveryCompletion.content,
      });

      const recoveryPatch = parseStructuredCodePatch(recoveryCompletion.content);
      if (recoveryPatch !== null) {
        activePatch = {
          ...recoveryPatch,
          buildCommand: recoveryPatch.buildCommand ?? activePatch?.buildCommand,
        };
        await applyPatchFiles(recoveryPatch);
      }
    }

    await ensureRunnableBackendPackageJson(context, writtenFilesSet, stackProfile.requestedStack);

    // Deterministic Self-Check & Bounded Inner Self-Correction Loop (syntax, JSON, imports/exports)
    let selfCheckAttempts = 0;
    let selfCheckPassed = true;
    let recordedLessonFingerprints: readonly string[] = [];
    let recordedDpoPairsCount = 0;
    if (writtenFilesSet.size > 0 && !context.abortSignal.aborted) {
      const selfCheckLoop = await runDevSelfCorrectionLoop({
        sandbox: context.sandbox,
        touchedFiles: Array.from(writtenFilesSet),
        roleKey: context.roleKey,
        projectPrompt: context.project.prompt,
        ...(context.memoryRootDir !== undefined
          ? {
              memory: {
                memoryRootDir: context.memoryRootDir,
                companySlug: context.company.slug,
                ...(context.detectedStacks !== undefined
                  ? { stackTags: context.detectedStacks }
                  : {}),
                ...(context.datasetCollectionEnabled !== undefined
                  ? { datasetCollectionEnabled: context.datasetCollectionEnabled }
                  : {}),
              },
            }
          : {}),
        isCancelledOrPaused: () => context.abortSignal.aborted,
        onStatusUpdate: async (statusMsg) => {
          await context.hybridContext.broadcastAgentEvent({
            company_id: context.company.id,
            project_id: context.project.id,
            agent_id: agent.id,
            event: 'agent:working',
            message: statusMsg,
            timestamp: new Date().toISOString(),
          });
        },
        onLog: async (event, detail) => {
          await context.hybridContext.writeRawLog(context.sandbox, {
            projectId: context.project.id,
            nodeId: context.node.id,
            roleKey: context.roleKey,
            event,
            note: detail,
          });
        },
        runFixTurn: async (fixCtx) => {
          const fixCompletion = await context.modelRouter.complete({
            primaryModel: agent.primary_model,
            fallbackModel: agent.fallback_model,
            roleKey: context.roleKey,
            executionPurpose: 'inner_fix',
            messages: [
              { role: 'system', content: specialistSystemPrompt },
              { role: 'user', content: fixCtx.focusedFixPrompt },
            ],
            jsonMode: true,
            temperature: 0.1,
            maxTokens: mastery.maxTokens,
          });

          await context.hybridContext.writeRawLog(context.sandbox, {
            projectId: context.project.id,
            nodeId: context.node.id,
            roleKey: context.roleKey,
            event: `backend_dev_self_check_fix_${fixCtx.attempt}`,
            rawPrompt: fixCtx.focusedFixPrompt,
            rawOutput: fixCompletion.content,
          });

          fixCtx.reportModelOutput?.(fixCompletion.content);
          const parsedFix = parseStructuredCodePatch(fixCompletion.content);
          return applyPatchFiles(parsedFix);
        },
      });
      selfCheckAttempts = selfCheckLoop.attempts;
      selfCheckPassed = selfCheckLoop.passed;
      if (selfCheckLoop.recordedLessonFingerprints !== undefined) {
        recordedLessonFingerprints = selfCheckLoop.recordedLessonFingerprints;
      }
      recordedDpoPairsCount = selfCheckLoop.recordedDpoPairsCount ?? 0;
    }

    let testRun = await runBackendTestSafely(context, activePatch, stackProfile.requestedStack);
    if (testRun.result !== null || testRun.errorMessage !== null) {
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'backend_dev_test_check',
        rawOutput:
          testRun.result !== null
            ? `exitCode=${String(testRun.result.exitCode)}\nSTDOUT:\n${testRun.result.stdout}\nSTDERR:\n${testRun.result.stderr}`
            : `ERROR:\n${testRun.errorMessage ?? 'unknown error'}`,
      });
    }

    // ------------------------------------------------------------------------
    // Internal Self-Healing Repair Loop (fixes test/syntax/import/404 bugs
    // inside this turn without burning Orchestrator QA retry budget!)
    // Includes a Repeat-Error Circuit Breaker so identical errors stop early.
    // ------------------------------------------------------------------------
    let selfHealAttempts = 0;
    let selfHealed = false;
    let lastErrorFingerprint: string | null = null;
    let stoppedByRepeatBreaker = false;

    const isTestFailing = (): boolean =>
      testRun.errorMessage !== null ||
      (testRun.result !== null && (testRun.result.exitCode !== 0 || testRun.result.timedOut));

    while (
      isTestFailing() &&
      selfHealAttempts < MAX_INTERNAL_SELF_HEAL_ATTEMPTS &&
      !context.abortSignal.aborted
    ) {
      const failureDetail =
        testRun.errorMessage !== null
          ? `Test runner error: ${testRun.errorMessage}`
          : summarizeCommandFailure(testRun.result!);

      const currentFingerprint = normalizeErrorFingerprint(failureDetail);
      if (lastErrorFingerprint !== null && currentFingerprint === lastErrorFingerprint) {
        stoppedByRepeatBreaker = true;
        await context.hybridContext.writeRawLog(context.sandbox, {
          projectId: context.project.id,
          nodeId: context.node.id,
          roleKey: context.roleKey,
          event: 'backend_dev_self_heal_stopped_repeat',
          note: `Identical test error repeated (${currentFingerprint.slice(0, 120)}); stopping internal repair loop.`,
        });
        break;
      }
      lastErrorFingerprint = currentFingerprint;
      selfHealAttempts += 1;

      const latestTree = await listWorkspaceTreeSummary(context.sandbox);
      const diagnosticHints = buildTargetedDiagnosticHint(failureDetail, latestTree.allFiles);
      const currentFilesBlock = await readFilesForRepairPrompt(context, [
        ...writtenFilesSet,
        'package.json',
        'server.mjs',
        'server.test.mjs',
      ]);

      const repairPrompt = [
        `Project: ${context.project.title}`,
        `SELF-HEALING REPAIR PASS (${selfHealAttempts}/${MAX_INTERNAL_SELF_HEAL_ATTEMPTS})`,
        'Your backend test verification FAILED. Fix the root cause cleanly right now so `node --test` passes with exit code 0.',
        '',
        '### Exact Failure Output',
        failureDetail,
        '',
        '### Targeted Root-Cause Diagnosis',
        diagnosticHints,
        '',
        '### Current Workspace File Tree',
        latestTree.treeText,
        latestTree.htmlFiles.length > 0
          ? `HTML entry file(s) to serve at GET "/": ${latestTree.htmlFiles.join(', ')}`
          : '',
        '',
        currentFilesBlock.length > 0 ? `### Current Files\n${currentFilesBlock}` : '',
        '',
        'Respond with ONLY a valid JSON object matching:',
        '{',
        '  "requiresBackend": true,',
        '  "summary": "<concise 1-2 sentence summary of what you fixed>",',
        '  "files": [{ "path": "relative/path.mjs", "content": "<full updated file contents>" }],',
        '  "testCommand": { "command": "node", "args": ["--test", "server.test.mjs"] },',
        '  "startCommand": { "command": "node", "args": ["server.mjs"] },',
        '  "healthPath": "/api/health",',
        '  "notes": "<short updated notes for QA>"',
        '}',
      ].join('\n');

      const repairCompletion = await context.modelRouter.complete({
        primaryModel: agent.primary_model,
        fallbackModel: agent.fallback_model,
        messages: [
          { role: 'system', content: specialistSystemPrompt },
          { role: 'user', content: repairPrompt },
        ],
        jsonMode: true,
        temperature: 0.12,
        maxTokens: mastery.maxTokens,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: `backend_dev_self_heal_attempt_${selfHealAttempts}`,
        model: {
          provider: repairCompletion.provider,
          requestedModel: repairCompletion.requestedModel,
          actualModel: repairCompletion.actualModel,
          usedFallback: repairCompletion.usedFallback,
          ...(repairCompletion.fallbackReason !== undefined
            ? { fallbackReason: repairCompletion.fallbackReason }
            : {}),
          durationMs: repairCompletion.durationMs,
        },
        rawPrompt: repairPrompt,
        rawOutput: repairCompletion.content,
      });

      const repairPatch = parseStructuredCodePatch(repairCompletion.content);
      if (
        repairPatch === null ||
        (repairPatch.files.length === 0 && (repairPatch.patches?.length ?? 0) === 0)
      ) {
        break;
      }

      activePatch = {
        ...activePatch,
        ...repairPatch,
        testCommand: repairPatch.testCommand ?? activePatch?.testCommand,
        startCommand: repairPatch.startCommand ?? activePatch?.startCommand,
        healthPath: repairPatch.healthPath ?? activePatch?.healthPath,
      };
      await applyPatchFiles(repairPatch);

      testRun = await runBackendTestSafely(context, activePatch, stackProfile.requestedStack);
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: `backend_dev_self_heal_verify_${selfHealAttempts}`,
        rawOutput:
          testRun.result !== null
            ? `exitCode=${String(testRun.result.exitCode)}\nSTDOUT:\n${testRun.result.stdout}\nSTDERR:\n${testRun.result.stderr}`
            : `ERROR:\n${testRun.errorMessage ?? 'unknown error'}`,
      });

      if (!isTestFailing()) {
        selfHealed = true;
      }
    }

    const writtenFiles = Array.from(writtenFilesSet);
    const testResult = testRun.result;
    const testFailedFinal = isTestFailing();

    const testStatusLine =
      testRun.errorMessage !== null
        ? `FAIL (${testRun.errorMessage.slice(0, 120)})`
        : testResult === null
          ? 'Not run (no test script detected)'
          : testResult.exitCode === 0 && !testResult.timedOut
            ? `PASS (exit 0 in ${testResult.durationMs}ms${selfHealed ? `, self-healed in ${selfHealAttempts} pass(es)` : ''})`
            : `FAIL (exit ${String(testResult.exitCode)})`;

    const startCommandLine =
      activePatch?.startCommand !== undefined
        ? `${activePatch.startCommand.command} ${activePatch.startCommand.args.join(' ')}`.trim()
        : 'auto-detect from package.json';

    const handoffMarkdown = [
      '# Backend Dev Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isFixOrRevision ? 'Fix / Revision' : 'Initial Build'}`,
      `- Test Verification: ${testStatusLine}`,
      ...(selfCheckAttempts > 0
        ? [
            `- Static Self-Check: ${selfCheckPassed ? `PASS after ${selfCheckAttempts} auto-fix(es)` : `Remaining issues after ${selfCheckAttempts} attempt(s)`}`,
          ]
        : []),
      ...(selfHealAttempts > 0
        ? [
            `- Internal Self-Heal Passes: ${selfHealAttempts} (${selfHealed ? 'Resolved' : stoppedByRepeatBreaker ? 'Stopped by Repeat-Error Breaker' : 'Still Failing'})`,
          ]
        : []),
      `- Start Command: \`${startCommandLine}\``,
      `- Health Path: \`${activePatch?.healthPath ?? '/'}\``,
      '',
      '## Files Written',
      writtenFiles.length > 0
        ? writtenFiles.map((file) => `- \`${file}\``).join('\n')
        : '- (no files changed)',
      activePatch?.notes !== undefined ? `\n## Notes\n${activePatch.notes}\n` : '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'BACKEND_HANDOFF.md',
      handoffMarkdown,
    );

    const defaultSummary =
      `Backend Dev updated ${writtenFiles.length} file(s); test: ${testStatusLine}.`;
    const baseSummary = sanitizeAgentTextAgainstChinese(
      activePatch?.summary,
      defaultSummary,
      context.project.prompt,
    );
    const selfCheckSuffix =
      selfCheckAttempts > 0 && selfCheckPassed
        ? ` Self-check passed after ${selfCheckAttempts} auto-fix.`
        : '';
    const summary = selfHealed
      ? `${baseSummary}${selfCheckSuffix} (Self-healed test failure in ${selfHealAttempts} internal pass(es)).`
      : `${baseSummary}${selfCheckSuffix}`;

    return {
      decision: 'next',
      summary,
      stepStatus: testFailedFinal ? 'warning' : 'completed',
      touchedFiles: writtenFiles,
      ...(recordedLessonFingerprints.length > 0 ? { recordedLessonFingerprints } : {}),
      ...(recordedDpoPairsCount > 0 ? { recordedDpoPairsCount } : {}),
    };
  }
}
