import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';
import {
  assertAgentToolAllowed,
  isRecord,
  parseStructuredCodePatch,
} from './tool-guard.js';

const BACKEND_CONTEXT_MARKDOWN = [
  'BRIEF.md',
  'SPEC.md',
  'TASKS.md',
  'ARCHITECTURE.md',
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

export class BackendDevAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    const agent = context.agent!;

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      BACKEND_CONTEXT_MARKDOWN,
    );
    const { sqlFiles, codeFiles } = await readExistingBackendAndSqlFiles(context);

    const isFixOrRevision =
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

    const userPrompt = [
      `Project: ${context.project.title}`,
      `Mode: ${isFixOrRevision ? 'FIX / REVISION (patch existing backend files cleanly)' : 'INITIAL IMPLEMENTATION'}`,
      '',
      'Context Documents:',
      mdBlock || '(no markdown docs yet)',
      sqlBlock.length > 0 ? `\nSQL Migrations:\n${sqlBlock}` : '',
      existingBlock.length > 0 ? `\nExisting Workspace Files:\n${existingBlock}` : '',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "requiresBackend": true | false,',
      '  "summary": "<concise 1-2 sentence summary of backend/API changes>",',
      '  "files": [{ "path": "relative/path.mjs", "content": "<full file contents>" }],',
      '  "testCommand": { "command": "node", "args": ["--test", "server.test.mjs"] },',
      '  "startCommand": { "command": "node", "args": ["server.mjs"] },',
      '  "healthPath": "/api/health",',
      '  "notes": "<short API endpoints & run instructions for QA>"',
      '}',
      'Rules:',
      '1. CRITICAL ZERO-DEPENDENCY RULE: Do NOT import uninstalled third-party npm packages (NEVER import express, cors, body-parser, sqlite3, jest, vitest, etc.) because node_modules is not installed in the sandbox. Use ONLY Node.js built-in modules (node:http, node:fs, node:path, node:url, node:test, node:assert/strict, and optional local SQLite or persistent JSON/in-memory store matching db/migrations/*.sql columns).',
      '2. Read Number(process.env.PORT) || 4100 and bind to 127.0.0.1 so QA ProcessManagerTool can inject ports 4100-4199.',
      '3. Match every REST endpoint path, HTTP method, and JSON key defined in ARCHITECTURE.md, serve static frontend files (index.html, .css, .js from public/, dist/, or project root) at "/" with HTTP 200 and proper Content-Type headers, and expose GET /api/health returning HTTP 200 JSON { "ok": true }.',
      '4. Ensure package.json scripts ("start", "build", "test") are 100% Windows + Linux cross-platform (never use cp -r, mkdir -p, or rm -rf), and include passing API tests via node --test.',
      '5. If static-only landing page, set requiresBackend: false and files: [].',
    ].join('\n');

    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        { role: 'system', content: agent.system_prompt },
        { role: 'user', content: userPrompt },
      ],
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 3_500,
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

    const patch = parseStructuredCodePatch(completion.content);
    const requiresBackend = patch?.requiresBackend ?? true;

    if (!requiresBackend && (patch === null || patch.files.length === 0)) {
      const staticHandoff = [
        '# Backend Dev Handoff',
        '',
        `- Project: ${context.project.title}`,
        '- Backend Required: No (static/client-only project)',
        patch?.notes !== undefined ? `\n## Notes\n${patch.notes}\n` : '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'BACKEND_HANDOFF.md',
        staticHandoff,
      );

      return {
        decision: 'next',
        summary:
          patch?.summary ??
          `Backend Dev confirmed "${context.project.title}" is static-only; skipped server creation.`,
        stepStatus: 'completed',
      };
    }

    const writtenFiles: string[] = [];
    if (patch !== null && patch.files.length > 0) {
      assertAgentToolAllowed(context.agent, 'write_file', context.roleKey);
      for (const file of patch.files) {
        const result = await context.sandbox.writeFile(file.path, file.content);
        writtenFiles.push(result.path);
      }
    }

    let testResult: TerminalCommandResult | null = null;
    const shouldRunTest =
      patch?.testCommand !== undefined || (await hasRunnablePackageTestScript(context));

    if (shouldRunTest) {
      assertAgentToolAllowed(context.agent, 'run_test', context.roleKey);
      testResult =
        patch?.testCommand !== undefined
          ? await context.terminalWhitelist.runCommand({
              command: patch.testCommand.command,
              args: patch.testCommand.args,
            })
          : await context.terminalWhitelist.runTest();

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'backend_dev_test_check',
        rawOutput: `exitCode=${String(testResult.exitCode)}\nSTDOUT:\n${testResult.stdout}\nSTDERR:\n${testResult.stderr}`,
      });
    }

    const testStatusLine =
      testResult === null
        ? 'Not run (no test script detected)'
        : testResult.exitCode === 0
          ? `PASS (exit 0 in ${testResult.durationMs}ms)`
          : `FAIL (exit ${String(testResult.exitCode)})`;

    const startCommandLine =
      patch?.startCommand !== undefined
        ? `${patch.startCommand.command} ${patch.startCommand.args.join(' ')}`.trim()
        : 'auto-detect from package.json';

    const handoffMarkdown = [
      '# Backend Dev Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isFixOrRevision ? 'Fix / Revision' : 'Initial Build'}`,
      `- Test Verification: ${testStatusLine}`,
      `- Start Command: \`${startCommandLine}\``,
      `- Health Path: \`${patch?.healthPath ?? '/'}\``,
      '',
      '## Files Written',
      writtenFiles.length > 0
        ? writtenFiles.map((file) => `- \`${file}\``).join('\n')
        : '- (no files changed)',
      patch?.notes !== undefined ? `\n## Notes\n${patch.notes}\n` : '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'BACKEND_HANDOFF.md',
      handoffMarkdown,
    );

    const defaultSummary =
      `Backend Dev updated ${writtenFiles.length} file(s); test: ${testStatusLine}.`;
    const summary = patch?.summary ?? defaultSummary;

    return {
      decision: 'next',
      summary,
      stepStatus: testResult !== null && testResult.exitCode !== 0 ? 'warning' : 'completed',
    };
  }
}
