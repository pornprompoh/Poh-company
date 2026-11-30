import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WORKER_PORT_RANGE, type Agent, type Company, type Project } from '@poh-company/shared';
import { DEFAULT_RAW_LOG_FILE, HybridContextService } from '../../engine/hybrid-context.js';
import type { AgentStepContext } from '../../engine/orchestrator.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import { TerminalWhitelistTool } from '../../tools/terminal-whitelist.tool.js';
import { BackendDevAgent } from '../backend-dev.agent.js';
import { FrontendDevAgent } from '../frontend-dev.agent.js';
import { QaEngineerAgent } from '../qa-engineer.agent.js';
import {
  AgentPermissionError,
  assertAgentToolAllowed,
  assertSafeGeneratedFilePath,
} from '../tool-guard.js';

function createOpenAiResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-dev-qa-test',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function createScriptedRouter(reply: string, onPrompt?: (body: string) => void): ModelRouter {
  const mockFetch: typeof fetch = async (_input, init) => {
    if (onPrompt !== undefined && typeof init?.body === 'string') {
      onPrompt(init.body);
    }
    return createOpenAiResponse(reply);
  };

  return new ModelRouter({
    rateLimiter: new RateLimiter({
      providers: {
        gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        ollama: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
      },
    }),
    ollamaClient: new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      fetchFn: mockFetch,
      listLocalModels: async () => ['qwen2.5-coder:7b'],
    }),
    geminiApiKey: 'mock-gemini',
    groqApiKey: 'mock-groq',
    fetchFn: mockFetch,
  });
}

const DEV_QA_COMPANY: Company = {
  id: 'comp-dev-qa',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager' } },
      { id: 'frontend_dev', position: { x: 100, y: 0 }, data: { role_key: 'frontend_dev' } },
      { id: 'backend_dev', position: { x: 100, y: 100 }, data: { role_key: 'backend_dev' } },
      { id: 'qa_engineer', position: { x: 200, y: 50 }, data: { role_key: 'qa_engineer' } },
      { id: 'visual_reviewer', position: { x: 300, y: 50 }, data: { role_key: 'visual_reviewer' } },
    ],
    edges: [
      { id: 'e-fe-qa', source: 'frontend_dev', target: 'qa_engineer' },
      { id: 'e-be-qa', source: 'backend_dev', target: 'qa_engineer' },
      { id: 'e-qa-vis', source: 'qa_engineer', target: 'visual_reviewer' },
      { id: 'e-qa-retry-fe', source: 'qa_engineer', target: 'frontend_dev', data: { kind: 'retry' } },
      { id: 'e-qa-retry-be', source: 'qa_engineer', target: 'backend_dev', data: { kind: 'retry' } },
    ],
  },
};

const FRONTEND_AGENT: Agent = {
  id: 'agent-fe',
  role_key: 'frontend_dev',
  name: 'Frontend Dev',
  system_prompt: 'Build UI and run build check.',
  primary_model: 'gemini-flash',
  fallback_model: 'ollama/coder',
  allowed_tools: ['read_file', 'write_file', 'run_build'],
  sprite_config: {},
};

const BACKEND_AGENT: Agent = {
  id: 'agent-be',
  role_key: 'backend_dev',
  name: 'Backend Dev',
  system_prompt: 'Build API and run unit tests.',
  primary_model: 'gemini-flash',
  fallback_model: 'ollama/coder',
  allowed_tools: ['read_file', 'write_file', 'run_test'],
  sprite_config: {},
};

const QA_AGENT: Agent = {
  id: 'agent-qa',
  role_key: 'qa_engineer',
  name: 'QA / Test Engineer',
  system_prompt: 'Verify build, test, and dev server.',
  primary_model: 'groq',
  fallback_model: 'ollama/coder',
  allowed_tools: ['process_manager', 'terminal_whitelist'],
  sprite_config: {},
};

function createHybridContext(): HybridContextService {
  return new HybridContextService({
    store: {
      async insertProjectMessage() {
        return;
      },
      async broadcastEvent() {
        return;
      },
    },
  });
}

describe('Phase 3 Step 3.2 — Dev & QA Agents', () => {
  let tempWorkspaceRoot = '';
  const processManager = new ProcessManagerTool();

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-dev-qa-agents-'));
  });

  after(async () => {
    await processManager.killAll();
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('enforces strict tool permissions and rejects dangerous generated file paths', () => {
    assert.throws(() => assertAgentToolAllowed(FRONTEND_AGENT, 'run_test'), AgentPermissionError);
    assert.throws(
      () => assertAgentToolAllowed(FRONTEND_AGENT, 'process_manager'),
      AgentPermissionError,
    );
    assert.throws(() => assertAgentToolAllowed(BACKEND_AGENT, 'run_build'), AgentPermissionError);
    assert.throws(() => assertAgentToolAllowed(QA_AGENT, 'write_file'), AgentPermissionError);

    assert.throws(() => assertSafeGeneratedFilePath('.git/config'));
    assert.throws(() => assertSafeGeneratedFilePath('node_modules/pkg/index.js'));
    assert.throws(() => assertSafeGeneratedFilePath('.env'));
    assert.throws(() => assertSafeGeneratedFilePath('.env.local'));
    assert.equal(assertSafeGeneratedFilePath('src/App.tsx'), 'src/App.tsx');
    assert.equal(assertSafeGeneratedFilePath('.env.example'), '.env.example');
  });

  it('FrontendDevAgent writes UI files, runs build via whitelist, and creates FRONTEND_HANDOFF.md', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'fe-demo',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('SPEC.md', '# Spec\nBuild dark landing page.');
    await sandbox.writeMarkdown('DESIGN.md', '# Design\nDesktop 1440px and Mobile 390px.');

    const llmReply = JSON.stringify({
      summary: 'Created index.html and verified build script.',
      files: [
        { path: 'index.html', content: '<!doctype html><html><body><h1>Demo</h1></body></html>\n' },
        { path: 'scripts/build.mjs', content: "console.log('frontend build ok');\n" },
      ],
      buildCommand: { command: 'node', args: ['scripts/build.mjs'] },
      notes: 'Dark mode landing page ready for QA.',
    });

    const project: Project = {
      id: 'proj-fe',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'fe-demo',
      title: 'Frontend Demo',
      prompt: 'Build landing page',
      status: 'running',
      current_node_id: 'frontend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[1]!,
      agent: FRONTEND_AGENT,
      roleKey: 'frontend_dev',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(llmReply),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const agent = new FrontendDevAgent();
    const result = await agent.execute(ctx);

    assert.equal(result.decision, 'next');
    assert.equal(result.stepStatus, 'completed');
    assert.equal(await sandbox.exists('index.html'), true);
    assert.equal(await sandbox.exists('FRONTEND_HANDOFF.md'), true);

    const handoff = await sandbox.readFile('FRONTEND_HANDOFF.md');
    assert.ok(handoff.includes('PASS'));
    assert.ok(handoff.includes('index.html'));
  });

  it('BackendDevAgent writes mock API + test, runs test via whitelist, and creates BACKEND_HANDOFF.md', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'be-demo',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('ARCHITECTURE.md', '# Arch\nExpose GET /api/health.');
    await sandbox.writeSql('db/migrations/001_init.sql', 'CREATE TABLE items (id TEXT PRIMARY KEY);');

    const llmReply = JSON.stringify({
      requiresBackend: true,
      summary: 'Implemented mock API server and unit tests.',
      files: [
        {
          path: 'api.test.mjs',
          content: [
            "import assert from 'node:assert/strict';",
            "import { test } from 'node:test';",
            "test('health payload', () => { assert.equal(200, 200); });",
            '',
          ].join('\n'),
        },
      ],
      testCommand: { command: 'node', args: ['--test', 'api.test.mjs'] },
      startCommand: { command: 'node', args: ['server.mjs'] },
      healthPath: '/api/health',
      notes: 'GET /api/health returns 200 JSON.',
    });

    const project: Project = {
      id: 'proj-be',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'be-demo',
      title: 'Backend Demo',
      prompt: 'Build mock API',
      status: 'running',
      current_node_id: 'backend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[2]!,
      agent: BACKEND_AGENT,
      roleKey: 'backend_dev',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(llmReply),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const agent = new BackendDevAgent();
    const result = await agent.execute(ctx);

    assert.equal(result.decision, 'next');
    assert.equal(result.stepStatus, 'completed');
    assert.equal(await sandbox.exists('api.test.mjs'), true);
    assert.equal(await sandbox.exists('BACKEND_HANDOFF.md'), true);

    const handoff = await sandbox.readFile('BACKEND_HANDOFF.md');
    assert.ok(handoff.includes('PASS'));
    assert.ok(handoff.includes('/api/health'));
  });

  it('FrontendDevAgent reads existing workspace files + QA_REPORT.md + Revision Request to patch files', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'fe-revision',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown(
      'BRIEF.md',
      '# Demo\n\nInitial brief.\n\n## Revision Request (2026-11-28)\n\nChange title to V2.\n',
    );
    await sandbox.writeMarkdown('QA_REPORT.md', '# QA Report\n- Status: FAIL on title text.\n');
    await sandbox.writeFile('index.html', '<h1>V1</h1>\n');

    let capturedPromptPayload = '';
    const llmReply = JSON.stringify({
      summary: 'Patched index.html to V2 per Revision Request and QA_REPORT.md.',
      files: [{ path: 'index.html', content: '<h1>V2</h1>\n' }],
    });

    const project: Project = {
      id: 'proj-fe-rev',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'fe-revision',
      title: 'Frontend Revision',
      prompt: 'Change title to V2.',
      status: 'running',
      current_node_id: 'frontend_dev',
      retry_count: 1,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[1]!,
      agent: FRONTEND_AGENT,
      roleKey: 'frontend_dev',
      stepIndex: 3,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(llmReply, (body) => {
        capturedPromptPayload = body;
      }),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    await new FrontendDevAgent().execute(ctx);

    assert.ok(capturedPromptPayload.includes('EXISTING FILE: index.html'));
    assert.ok(capturedPromptPayload.includes('<h1>V1</h1>'));
    assert.ok(capturedPromptPayload.includes('QA_REPORT.md'));
    assert.ok(capturedPromptPayload.includes('Revision Request'));
    assert.equal(await sandbox.readFile('index.html'), '<h1>V2</h1>\n');
  });

  it('QaEngineerAgent passes Build + Test + Dev Server (4100-4199) and auto-kills server after probe', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-pass-demo',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('BACKEND_HANDOFF.md', '- Health Path: `/api/health`\n');
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'qa-pass-demo',
        type: 'module',
        scripts: {
          build: 'node build.mjs',
          test: 'node test.mjs',
          start: 'node server.mjs',
        },
      }),
    );
    await sandbox.writeFile('build.mjs', "console.log('build ok');\n");
    await sandbox.writeFile('test.mjs', "console.log('test ok');\n");
    await sandbox.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const port = Number(process.env.PORT);',
        'const server = http.createServer((req, res) => {',
        "  if (req.url === '/api/health') {",
        "    res.writeHead(200, { 'Content-Type': 'application/json' });",
        "    res.end(JSON.stringify({ ok: true }));",
        '    return;',
        '  }',
        "  res.writeHead(200, { 'Content-Type': 'text/html' });",
        "  res.end('<h1>OK</h1>');",
        '});',
        "server.listen(port, '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const observedPorts: Array<number | null> = [];
    const project: Project = {
      id: 'proj-qa-pass',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'qa-pass-demo',
      title: 'QA Pass Demo',
      prompt: 'Verify all gates',
      status: 'running',
      current_node_id: 'qa_engineer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[3]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 4,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager,
      updateProjectPort: async (port) => {
        observedPorts.push(port);
      },
      abortSignal: new AbortController().signal,
    };

    const result = await new QaEngineerAgent({ readyTimeoutMs: 1_500 }).execute(ctx);

    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'visual_reviewer');
    assert.equal(processManager.listActiveProcesses().length, 0);

    // Port was assigned within 4100-4199 during probe and cleared to null in finally
    assert.equal(observedPorts.length, 2);
    assert.ok(
      observedPorts[0] !== null &&
        observedPorts[0] !== undefined &&
        observedPorts[0] >= WORKER_PORT_RANGE.min &&
        observedPorts[0] <= WORKER_PORT_RANGE.max,
    );
    assert.equal(observedPorts[1], null);

    const qaReport = await sandbox.readFile('QA_REPORT.md');
    assert.ok(qaReport.includes('**PASS**'));
    assert.ok(qaReport.includes('Dev Server'));
  });

  it('QaEngineerAgent returns retry, writes QA_REPORT.md + worker-run.log, and auto-kills server on HTTP 500 failure', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-fail-demo',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'qa-fail-demo',
        type: 'module',
        scripts: {
          build: 'node build.mjs',
          test: 'node test-fail.mjs',
          start: 'node server-500.mjs',
        },
      }),
    );
    await sandbox.writeFile('build.mjs', "console.log('build ok');\n");
    await sandbox.writeFile('test-fail.mjs', "console.error('Assertion failed'); process.exit(1);\n");
    await sandbox.writeFile(
      'server-500.mjs',
      [
        "import http from 'node:http';",
        'const port = Number(process.env.PORT);',
        'const server = http.createServer((_req, res) => {',
        "  res.writeHead(500, { 'Content-Type': 'text/plain' });",
        "  res.end('Internal crash');",
        '});',
        "server.listen(port, '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const observedPorts: Array<number | null> = [];
    const project: Project = {
      id: 'proj-qa-fail',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'qa-fail-demo',
      title: 'QA Fail Demo',
      prompt: 'Trigger QA fail',
      status: 'running',
      current_node_id: 'qa_engineer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[3]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 5,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager,
      updateProjectPort: async (port) => {
        observedPorts.push(port);
      },
      abortSignal: new AbortController().signal,
    };

    const result = await new QaEngineerAgent({ readyTimeoutMs: 1_500 }).execute(ctx);

    assert.equal(result.decision, 'retry');
    assert.equal(result.retryTargetNodeId, 'backend_dev');
    assert.equal(processManager.listActiveProcesses().length, 0);
    assert.equal(observedPorts[observedPorts.length - 1], null);

    const qaReport = await sandbox.readFile('QA_REPORT.md');
    assert.ok(qaReport.includes('**FAIL**'));
    assert.ok(qaReport.includes('Test'));

    const rawLog = await sandbox.readFile(DEFAULT_RAW_LOG_FILE);
    assert.ok(rawLog.includes('qa_verification_fail'));
    assert.ok(rawLog.includes('Assertion failed'));
  });

  it('QaEngineerAgent delegates inline "node -e" scripts safely via pnpm instead of splitting semicolons', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-inline-node-script',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({
        name: 'qa-inline-node-script',
        scripts: {
          build: 'node -e "const fs = require(\'node:fs\'); fs.mkdirSync(\'dist\', { recursive: true });"',
        },
      }),
    );

    const project: Project = {
      id: 'proj-qa-inline',
      company_id: DEV_QA_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'qa-inline-node-script',
      title: 'QA Inline Script',
      prompt: 'Run inline node build script safely',
      status: 'running',
      current_node_id: 'qa_engineer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[3]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 5,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new QaEngineerAgent().execute(ctx);
    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'visual_reviewer');
  });

  it('FrontendDevAgent and BackendDevAgent inject LATEST OWNER REQUEST at highest priority above older BRIEF.md revisions', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'dev-latest-order-priority',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown(
      'BRIEF.md',
      [
        '# Demo App',
        '',
        '## Active Owner Order (Current Revision)',
        'ACTIVE_ORDER_XYZ: Add POH footer badge.',
        '',
        '---',
        '',
        'Initial brief.',
        '',
        '## Revision Request (2026-11-28T00:00:00Z)',
        '',
        'HISTORICAL_OLD_ORDER_ABC: Change background to purple.',
      ].join('\n'),
    );
    await sandbox.writeFile('index.html', '<h1>Hi</h1>\n');

    let feCaptured = '';
    await new FrontendDevAgent().execute({
      project: {
        id: 'proj-fe-priority',
        company_id: DEV_QA_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'dev-latest-order-priority',
        title: 'Demo App',
        prompt: 'ACTIVE_ORDER_XYZ: Add POH footer badge.',
        status: 'running',
        current_node_id: 'frontend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[1]!,
      agent: FRONTEND_AGENT,
      roleKey: 'frontend_dev',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          summary: 'Added POH footer badge.',
          files: [{ path: 'index.html', content: '<h1>Hi</h1><footer>POH</footer>\n' }],
        }),
        (body) => {
          feCaptured = body;
        },
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    const feOrderIdx = feCaptured.indexOf('LATEST OWNER REQUEST');
    const feOldRevIdx = feCaptured.indexOf('HISTORICAL_OLD_ORDER_ABC');
    assert.ok(feOrderIdx >= 0);
    assert.ok(feOldRevIdx > feOrderIdx);
    assert.ok(feCaptured.includes('ACTIVE_ORDER_XYZ: Add POH footer badge.'));

    let beCaptured = '';
    await new BackendDevAgent().execute({
      project: {
        id: 'proj-be-priority',
        company_id: DEV_QA_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'dev-latest-order-priority',
        title: 'Demo App',
        prompt: 'ACTIVE_BACKEND_ORDER_XYZ: Expose /api/poh endpoint.',
        status: 'running',
        current_node_id: 'backend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[2]!,
      agent: BACKEND_AGENT,
      roleKey: 'backend_dev',
      stepIndex: 3,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          summary: 'Added /api/poh endpoint.',
          files: [],
          requiresBackend: false,
        }),
        (body) => {
          beCaptured = body;
        },
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    const beOrderIdx = beCaptured.indexOf('LATEST OWNER REQUEST');
    const beOldRevIdx = beCaptured.indexOf('HISTORICAL_OLD_ORDER_ABC');
    assert.ok(beOrderIdx >= 0);
    assert.ok(beOldRevIdx > beOrderIdx);
    assert.ok(beCaptured.includes('ACTIVE_BACKEND_ORDER_XYZ: Expose /api/poh endpoint.'));
  });

  it('FrontendDevAgent triggers zero-write patch recovery retry, hides stale QA/Visual PASS & layout-skill noise on fresh redesigns, and strips Chinese summary', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'fe-patch-recovery-redesign',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('index.html', '<h1>Welcome to Love-Mook</h1>\n');
    await sandbox.writeFile('style.css', 'body {\n  margin: 0;\n}\nh1 {\n  font-size: 32px;\n}\n');
    await sandbox.writeMarkdown('QA_REPORT.md', '# QA Report\n- STALE_QA_PASS_OLD_RUN\n');
    await sandbox.writeMarkdown('VISUAL_REPORT.md', '# Visual Report\n- STALE_VISUAL_PASS_OLD_RUN\n');

    const capturedBodies: string[] = [];
    const scriptedReplies = [
      // Pass 1: broken single-line patch fails to match multi-line style.css + Chinese summary
      JSON.stringify({
        summary: '已完成样式更新',
        patches: [
          {
            path: 'style.css',
            search: 'h1 { font-size: 32px; }',
            replace: 'h1 { font-size: 28px; }',
          },
        ],
        files: [],
      }),
      // Pass 2 (auto zero-write recovery): returns complete files cleanly
      JSON.stringify({
        summary: 'Redesigned index.html and style.css with pastel pink Love-Mook card.',
        patches: [],
        files: [
          { path: 'index.html', content: '<main class="card"><h1>รักมุกนะจุ๊บๆ</h1></main>\n' },
          { path: 'style.css', content: 'body { background: #fff0f6; }\n' },
        ],
      }),
    ];

    let callIdx = 0;
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBodies.push(typeof init?.body === 'string' ? init.body : '');
      const reply = scriptedReplies[callIdx] ?? scriptedReplies[scriptedReplies.length - 1]!;
      callIdx += 1;
      return createOpenAiResponse(reply);
    };

    const recoveryRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: {
          gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
          groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
          ollama: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        fetchFn: mockFetch,
        listLocalModels: async () => ['qwen2.5-coder:7b'],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetch,
    });

    const result = await new FrontendDevAgent().execute({
      project: {
        id: 'proj-fe-recovery',
        company_id: DEV_QA_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'fe-patch-recovery-redesign',
        title: 'Love Mook',
        prompt: 'ออกแบบหน้าเว็บใหม่ ให้เป็นโทนสีชมพูพาสเทลน่ารักๆ พร้อมเขียนคำว่า รักมุกนะจุ๊บๆ',
        status: 'running',
        current_node_id: 'frontend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[1]!,
      agent: FRONTEND_AGENT,
      roleKey: 'frontend_dev',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: recoveryRouter,
      processManager,
      roleSkills: '# Layout\nSTALE_LAYOUT_SKILL_NOISE',
      lessonsLearned: '## Lessons\nSTALE_LAYOUT_LESSON_NOISE',
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(callIdx, 2);
    assert.ok(capturedBodies[0]!.includes('Full-File Revision Rule:'));
    assert.ok(!capturedBodies[0]!.includes('STALE_QA_PASS_OLD_RUN'));
    assert.ok(!capturedBodies[0]!.includes('STALE_VISUAL_PASS_OLD_RUN'));
    assert.ok(!capturedBodies[0]!.includes('STALE_LAYOUT_SKILL_NOISE'));
    assert.ok(capturedBodies[1]!.includes('Previous Patch Failures:'));

    assert.ok((await sandbox.readFile('index.html')).includes('รักมุกนะจุ๊บๆ'));
    assert.ok((await sandbox.readFile('style.css')).includes('#fff0f6'));
    assert.equal(/[\u4e00-\u9fff]/.test(result.summary), false);
    assert.ok(result.summary.includes('Love-Mook'));
  });

  it('BackendDevAgent ensures package.json start/test/type scripts and QaEngineerAgent never silently skips fullstack server/test gates', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'fullstack-scripts-guard',
    });
    await sandbox.ensureProjectDir();
    // Simulate FrontendDev having written package.json with only "build"
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'fullstack-scripts-guard', scripts: { build: 'node -e "process.exit(0)"' } }, null, 2),
    );
    await sandbox.writeFile('public/index.html', '<h1>Notes</h1>\n');

    await new BackendDevAgent().execute({
      project: {
        id: 'proj-be-scripts',
        company_id: DEV_QA_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'fullstack-scripts-guard',
        title: 'Fullstack Scripts Guard',
        prompt: 'Build REST API server and tests',
        status: 'running',
        current_node_id: 'backend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[2]!,
      agent: BACKEND_AGENT,
      roleKey: 'backend_dev',
      stepIndex: 3,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          summary: 'Created server.mjs and server.test.mjs.',
          requiresBackend: true,
          healthPath: '/api/health',
          files: [
            {
              path: 'server.mjs',
              content: [
                "import http from 'node:http';",
                "import path from 'node:path';",
                "import { fileURLToPath } from 'node:url';",
                'export function createAppServer() {',
                '  return http.createServer((req, res) => {',
                "    if (req.url === '/api/health') { res.writeHead(200, {'Content-Type':'application/json'}); return res.end('{\"ok\":true}'); }",
                "    res.writeHead(200, {'Content-Type':'text/html'}); res.end('<h1>Notes</h1>');",
                '  });',
                '}',
                "if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {",
                "  createAppServer().listen(Number(process.env.PORT) || 4100, '127.0.0.1');",
                '}',
              ].join('\n'),
            },
            {
              path: 'server.test.mjs',
              content: [
                "import assert from 'node:assert/strict';",
                "import { test } from 'node:test';",
                "import { createAppServer } from './server.mjs';",
                "test('health ok', async () => {",
                '  const srv = createAppServer();',
                "  await new Promise((r) => srv.listen(0, '127.0.0.1', r));",
                '  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/health`);',
                '  assert.equal(res.status, 200);',
                '  srv.close();',
                '});',
              ].join('\n'),
            },
          ],
        }),
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    const pkgParsed = JSON.parse(await sandbox.readFile('package.json')) as {
      type?: string;
      scripts?: Record<string, string>;
    };
    assert.equal(pkgParsed.type, 'module');
    assert.equal(pkgParsed.scripts?.start, 'node server.mjs');
    assert.equal(pkgParsed.scripts?.test, 'node --test server.test.mjs');
    assert.equal(pkgParsed.scripts?.build, 'node -e "process.exit(0)"');

    // Now strip start & test from package.json and verify QaEngineerAgent still runs fallback test & server.mjs!
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'fullstack-scripts-guard', type: 'module', scripts: { build: 'node -e "process.exit(0)"' } }),
    );
    const qaFallbackPass = await new QaEngineerAgent({ readyTimeoutMs: 5_000 }).execute({
      project: {
        id: 'proj-qa-fallback',
        company_id: DEV_QA_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'fullstack-scripts-guard',
        title: 'Fullstack Scripts Guard',
        prompt: 'Verify fallback QA',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: DEV_QA_COMPANY,
      node: DEV_QA_COMPANY.workflow_graph.nodes[3]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 4,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(qaFallbackPass.decision, 'next');
    assert.ok(qaFallbackPass.summary.includes('Test:pass'));
    assert.ok(qaFallbackPass.summary.includes('Dev Server:pass'));
  });
});
