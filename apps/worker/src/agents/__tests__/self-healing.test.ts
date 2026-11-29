import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Agent, Company, Project } from '@poh-company/shared';
import { HybridContextService } from '../../engine/hybrid-context.js';
import {
  Orchestrator,
  type AgentStepContext,
  type ProjectStatusPatch,
} from '../../engine/orchestrator.js';
import { PauseController } from '../../engine/pause-controller.js';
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
  buildTargetedDiagnosticHint,
  normalizeErrorFingerprint,
} from '../self-heal-helper.js';

function createOpenAiResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-self-heal-test',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 30, completion_tokens: 50, total_tokens: 80 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function createSequenceRouter(
  replies: readonly string[],
  capturedPrompts: string[],
): ModelRouter {
  let callIndex = 0;
  const mockFetch: typeof fetch = async (_input, init) => {
    if (typeof init?.body === 'string') {
      capturedPrompts.push(init.body);
    }
    const reply = replies[Math.min(callIndex, replies.length - 1)] ?? '{}';
    callIndex += 1;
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

const TEST_COMPANY: Company = {
  id: 'comp-self-heal',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev' } },
      { id: 'backend_dev', position: { x: 100, y: 0 }, data: { role_key: 'backend_dev' } },
      { id: 'qa_engineer', position: { x: 200, y: 0 }, data: { role_key: 'qa_engineer' } },
      { id: 'visual_reviewer', position: { x: 300, y: 0 }, data: { role_key: 'visual_reviewer' } },
    ],
    edges: [
      { id: 'e-fe-be', source: 'frontend_dev', target: 'backend_dev' },
      { id: 'e-be-qa', source: 'backend_dev', target: 'qa_engineer' },
      { id: 'e-qa-vis', source: 'qa_engineer', target: 'visual_reviewer' },
      { id: 'e-qa-retry-be', source: 'qa_engineer', target: 'backend_dev', data: { kind: 'retry' } },
      { id: 'e-qa-retry-fe', source: 'qa_engineer', target: 'frontend_dev', data: { kind: 'retry' } },
    ],
  },
};

const FRONTEND_AGENT: Agent = {
  id: 'agent-fe-heal',
  role_key: 'frontend_dev',
  name: 'Frontend Dev',
  system_prompt: 'Build frontend cleanly.',
  primary_model: 'gemini-flash',
  fallback_model: 'ollama/coder',
  allowed_tools: ['read_file', 'write_file', 'run_build'],
  sprite_config: {},
};

const BACKEND_AGENT: Agent = {
  id: 'agent-be-heal',
  role_key: 'backend_dev',
  name: 'Backend Dev',
  system_prompt: 'Build backend API and self-contained tests.',
  primary_model: 'gemini-flash',
  fallback_model: 'ollama/coder',
  allowed_tools: ['read_file', 'write_file', 'run_test'],
  sprite_config: {},
};

const QA_AGENT: Agent = {
  id: 'agent-qa-heal',
  role_key: 'qa_engineer',
  name: 'QA / Test Engineer',
  system_prompt: 'Verify gates.',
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

describe('Self-Healing Dev/QA Execution & Progress-Aware Loop Protection', () => {
  let tempWorkspaceRoot = '';
  const processManager = new ProcessManagerTool();

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-self-heal-'));
  });

  after(async () => {
    await processManager.killAll();
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('normalizes volatile timings/ports and builds targeted diagnostic hints for fetch failed + 404', () => {
    const fp1 = normalizeErrorFingerprint(
      'API Health Check (23.6837ms) TypeError: fetch failed on port 4100 duration_ms 103.9187',
    );
    const fp2 = normalizeErrorFingerprint(
      'API Health Check (22.9657ms) TypeError: fetch failed on port 4105 duration_ms 93.984',
    );
    assert.equal(fp1, fp2);

    const hint = buildTargetedDiagnosticHint(
      'TypeError: fetch failed; GET / -> HTTP 404 on port 4100; GET /api/health -> HTTP 200',
      ['public/index.html', 'server.mjs', 'server.test.mjs'],
    );
    assert.ok(hint.includes('Self-Contained Test Server Required'));
    assert.ok(hint.includes('public/index.html'));
  });

  it('BackendDevAgent self-heals a broken fetch-failed test internally before handing off to QA', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'be-self-heal',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('public/index.html', '<!doctype html><h1>Expense Tracker</h1>\n');

    const brokenAttempt = JSON.stringify({
      requiresBackend: true,
      summary: 'Initial backend implementation.',
      files: [
        {
          path: 'server.test.mjs',
          content: [
            "import test from 'node:test';",
            "test('API Health Check', async () => {",
            "  await fetch('http://127.0.0.1:49999/api/health');",
            '});',
            '',
          ].join('\n'),
        },
      ],
      testCommand: { command: 'node', args: ['--test', 'server.test.mjs'] },
      startCommand: { command: 'node', args: ['server.mjs'] },
      healthPath: '/api/health',
    });

    const fixedAttempt = JSON.stringify({
      requiresBackend: true,
      summary: 'Fixed test to start an ephemeral in-process HTTP server.',
      files: [
        {
          path: 'server.mjs',
          content: [
            "import http from 'node:http';",
            'export function createAppServer() {',
            '  return http.createServer((req, res) => {',
            "    if (req.url === '/api/health') {",
            "      res.writeHead(200, { 'Content-Type': 'application/json' });",
            "      res.end(JSON.stringify({ ok: true }));",
            '      return;',
            '    }',
            "    res.writeHead(200, { 'Content-Type': 'text/html' });",
            "    res.end('<h1>Expense Tracker</h1>');",
            '  });',
            '}',
            '',
          ].join('\n'),
        },
        {
          path: 'server.test.mjs',
          content: [
            "import assert from 'node:assert/strict';",
            "import test from 'node:test';",
            "import { createAppServer } from './server.mjs';",
            "test('API Health Check & Root', async () => {",
            '  const server = createAppServer();',
            "  await new Promise((r) => server.listen(0, '127.0.0.1', r));",
            '  try {',
            "    const port = server.address().port;",
            "    const h = await fetch('http://127.0.0.1:' + port + '/api/health');",
            '    assert.equal(h.status, 200);',
            "    const root = await fetch('http://127.0.0.1:' + port + '/');",
            '    assert.equal(root.status, 200);',
            '  } finally {',
            '    await new Promise((r) => server.close(r));',
            '  }',
            '});',
            '',
          ].join('\n'),
        },
      ],
      testCommand: { command: 'node', args: ['--test', 'server.test.mjs'] },
      startCommand: { command: 'node', args: ['server.mjs'] },
      healthPath: '/api/health',
    });

    const capturedPrompts: string[] = [];
    const ctx: AgentStepContext = {
      project: {
        id: 'proj-be-heal',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'be-self-heal',
        title: 'Expense Tracker Self-Heal',
        prompt: 'Build backend',
        status: 'running',
        current_node_id: 'backend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[1]!,
      agent: BACKEND_AGENT,
      roleKey: 'backend_dev',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter([brokenAttempt, fixedAttempt], capturedPrompts),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new BackendDevAgent().execute(ctx);

    assert.equal(result.decision, 'next');
    assert.equal(result.stepStatus, 'completed');
    assert.equal(capturedPrompts.length, 2);
    assert.ok(capturedPrompts[0]?.includes('public/index.html'));
    assert.ok(capturedPrompts[1]?.includes('SELF-HEALING REPAIR PASS'));
    assert.ok(capturedPrompts[1]?.includes('Self-Contained Test Server Required'));
    assert.ok(result.summary.includes('Self-healed'));

    const handoff = await sandbox.readFile('BACKEND_HANDOFF.md');
    assert.ok(handoff.includes('self-healed in 1 pass(es)'));
  });

  it('BackendDevAgent repeat-error breaker stops early when identical error repeats without progress', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'be-repeat-break',
    });
    await sandbox.ensureProjectDir();

    const alwaysBroken = JSON.stringify({
      requiresBackend: true,
      summary: 'Still broken test.',
      files: [
        {
          path: 'broken.test.mjs',
          content: "console.error('PERMANENT_UNFIXABLE_BOOM'); process.exit(1);\n",
        },
      ],
      testCommand: { command: 'node', args: ['broken.test.mjs'] },
    });

    const capturedPrompts: string[] = [];
    const ctx: AgentStepContext = {
      project: {
        id: 'proj-be-repeat',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'be-repeat-break',
        title: 'Repeat Breaker Test',
        prompt: 'Trigger identical failure',
        status: 'running',
        current_node_id: 'backend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[1]!,
      agent: BACKEND_AGENT,
      roleKey: 'backend_dev',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter([alwaysBroken, alwaysBroken, alwaysBroken], capturedPrompts),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new BackendDevAgent().execute(ctx);

    // 1 initial call + 1 repair call; 2nd repair is skipped because the exact same error repeated
    assert.equal(capturedPrompts.length, 2);
    assert.equal(result.stepStatus, 'warning');
    const handoff = await sandbox.readFile('BACKEND_HANDOFF.md');
    assert.ok(handoff.includes('Stopped by Repeat-Error Breaker'));
  });

  it('FrontendDevAgent self-heals a failing build script internally before handing off', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'fe-self-heal',
    });
    await sandbox.ensureProjectDir();

    const brokenBuild = JSON.stringify({
      summary: 'Initial UI.',
      files: [
        { path: 'public/index.html', content: '<h1>App</h1>\n' },
        { path: 'scripts/build.mjs', content: "console.error('Broken build step'); process.exit(1);\n" },
      ],
      buildCommand: { command: 'node', args: ['scripts/build.mjs'] },
    });

    const fixedBuild = JSON.stringify({
      summary: 'Fixed build script.',
      files: [{ path: 'scripts/build.mjs', content: "console.log('Build ok');\n" }],
      buildCommand: { command: 'node', args: ['scripts/build.mjs'] },
    });

    const capturedPrompts: string[] = [];
    const ctx: AgentStepContext = {
      project: {
        id: 'proj-fe-heal',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'fe-self-heal',
        title: 'FE Self-Heal',
        prompt: 'Build UI',
        status: 'running',
        current_node_id: 'frontend_dev',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[0]!,
      agent: FRONTEND_AGENT,
      roleKey: 'frontend_dev',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter([brokenBuild, fixedBuild], capturedPrompts),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new FrontendDevAgent().execute(ctx);
    assert.equal(result.decision, 'next');
    assert.equal(result.stepStatus, 'completed');
    assert.equal(capturedPrompts.length, 2);
    assert.ok(result.summary.includes('Self-healed'));
  });

  it('QaEngineerAgent writes HTML paths & fix hints on GET / 404 and routes missing-HTML-only to frontend_dev', async () => {
    // Case A: public/index.html exists, server returns 404 on / -> route to backend_dev with exact HTML path
    const sandboxWithHtml = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-404-with-html',
    });
    await sandboxWithHtml.ensureProjectDir();
    await sandboxWithHtml.writeMarkdown('BACKEND_HANDOFF.md', '- Health Path: `/api/health`\n');
    await sandboxWithHtml.writeFile('public/index.html', '<h1>Hi</h1>\n');
    await sandboxWithHtml.writeFile(
      'package.json',
      JSON.stringify({ name: 'qa-404-a', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandboxWithHtml.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200); res.end('ok'); return; }",
        "  res.writeHead(404); res.end('Not Found');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const resWithHtml = await new QaEngineerAgent({ readyTimeoutMs: 1_500 }).execute({
      project: {
        id: 'proj-qa-404-a',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'qa-404-with-html',
        title: 'QA 404 With HTML',
        prompt: 'Check 404 routing',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 3,
      sandbox: sandboxWithHtml,
      terminalWhitelist: new TerminalWhitelistTool(sandboxWithHtml),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter(['{}'], []),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(resWithHtml.decision, 'retry');
    assert.equal(resWithHtml.retryTargetNodeId, 'backend_dev');
    assert.ok(typeof resWithHtml.errorFingerprint === 'string' && resWithHtml.errorFingerprint.length > 0);
    const reportA = await sandboxWithHtml.readFile('QA_REPORT.md');
    assert.ok(reportA.includes('public/index.html'));
    assert.ok(reportA.includes('Root Static HTML 404 Detected'));

    // Case B: NO HTML files exist at all -> route to frontend_dev
    const sandboxNoHtml = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-404-no-html',
    });
    await sandboxNoHtml.ensureProjectDir();
    await sandboxNoHtml.writeMarkdown('BACKEND_HANDOFF.md', '- Health Path: `/api/health`\n');
    await sandboxNoHtml.writeFile(
      'package.json',
      JSON.stringify({ name: 'qa-404-b', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandboxNoHtml.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200); res.end('ok'); return; }",
        "  res.writeHead(404); res.end('Not Found');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const resNoHtml = await new QaEngineerAgent({ readyTimeoutMs: 1_500 }).execute({
      project: {
        id: 'proj-qa-404-b',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'qa-404-no-html',
        title: 'QA 404 No HTML',
        prompt: 'Check missing HTML routing',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 3,
      sandbox: sandboxNoHtml,
      terminalWhitelist: new TerminalWhitelistTool(sandboxNoHtml),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter(['{}'], []),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(resNoHtml.decision, 'retry');
    assert.equal(resNoHtml.retryTargetNodeId, 'frontend_dev');
  });

  it('Orchestrator allows progressive non-repeating fixes up to ceiling and resets retry_count when QA passes', async () => {
    const projectState: Project = {
      id: 'proj-progressive',
      company_id: TEST_COMPANY.id,
      worker_id: null,
      slug: 'progressive-fix-app',
      title: 'Progressive Fix App',
      prompt: 'Fix distinct errors progressively',
      status: 'queued',
      current_node_id: 'backend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const hybridContext = createHybridContext();
    const pauseController = new PauseController({
      workerId: 'worker-prog',
      processManager,
      store: {
        async markProjectPaused() {
          projectState.status = 'paused';
        },
        async subscribe() {
          return async () => undefined;
        },
      },
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-prog',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createSequenceRouter(['{}'], []),
      processManager,
      store: {
        async claimNextQueuedProject(workerId: string) {
          if (projectState.status !== 'queued') {
            return null;
          }
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return TEST_COMPANY;
        },
        async loadCompanyAgents() {
          return [FRONTEND_AGENT, BACKEND_AGENT, QA_AGENT];
        },
        async updateProject(_projectId: string, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    let qaRuns = 0;
    const distinctErrors = [
      'QA failed: Test failed (missing health endpoint)',
      'QA failed: Dev Server failed (GET / -> HTTP 404)',
      'QA failed: Test failed (POST /api/expenses returned 500)',
    ];

    orchestrator.registerAgentHandler('backend_dev', {
      async execute() {
        return { decision: 'next', summary: 'Backend patched latest issue' };
      },
    });

    orchestrator.registerAgentHandler('qa_engineer', {
      async execute() {
        const err = distinctErrors[qaRuns];
        qaRuns += 1;
        if (err !== undefined) {
          return {
            decision: 'retry',
            retryTargetNodeId: 'backend_dev',
            errorFingerprint: normalizeErrorFingerprint(err),
            summary: err,
          };
        }
        return {
          decision: 'next',
          nextNodeId: 'visual_reviewer',
          summary: 'QA passed all gates',
        };
      },
    });

    orchestrator.registerAgentHandler('visual_reviewer', {
      async execute() {
        return { decision: 'done', summary: 'Visual review passed' };
      },
    });

    await orchestrator.processNextQueuedProject();

    assert.equal(qaRuns, 4);
    assert.equal(projectState.status, 'done');
    assert.equal(projectState.retry_count, 0);
  });

  it('QaEngineerAgent refuses to pass an empty workspace where all 3 gates are skipped and no code exists', async () => {
    const emptySandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-empty-workspace',
    });
    await emptySandbox.ensureProjectDir();
    await emptySandbox.writeMarkdown('BRIEF.md', '# Empty Ghost Folder\n');

    const res = await new QaEngineerAgent({ readyTimeoutMs: 1_500 }).execute({
      project: {
        id: 'proj-qa-empty',
        company_id: TEST_COMPANY.id,
        worker_id: 'worker-1',
        slug: 'qa-empty-workspace',
        title: 'Empty Ghost Workspace',
        prompt: 'Verify empty workspace protection',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: QA_AGENT,
      roleKey: 'qa_engineer',
      stepIndex: 3,
      sandbox: emptySandbox,
      terminalWhitelist: new TerminalWhitelistTool(emptySandbox),
      hybridContext: createHybridContext(),
      modelRouter: createSequenceRouter(['{}'], []),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(res.decision, 'retry');
    assert.equal(res.retryTargetNodeId, 'frontend_dev');
    const report = await emptySandbox.readFile('QA_REPORT.md');
    assert.ok(report.includes('**FAIL**'));
    assert.ok(report.includes('Workspace Integrity'));
  });

  it('Orchestrator does NOT let upstream QA pass wipe out Visual Reviewer retry count (prevents infinite 10+ round loops)', async () => {
    const projectState: Project = {
      id: 'proj-visual-loop-cap',
      company_id: TEST_COMPANY.id,
      worker_id: null,
      slug: 'visual-loop-cap-app',
      title: 'Visual Loop Cap App',
      prompt: 'Verify Visual Reviewer stops at 3 retries even when QA passes every round',
      status: 'queued',
      current_node_id: 'frontend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const pauseController = new PauseController({
      workerId: 'worker-test',
      processManager,
      store: {
        async markProjectPaused() {
          projectState.status = 'paused';
          projectState.local_port = null;
        },
        async subscribe() {
          return async () => undefined;
        },
      },
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: createHybridContext(),
      pauseController,
      modelRouter: createSequenceRouter([], []),
      processManager,
      store: {
        async claimNextQueuedProject(workerId: string) {
          if (projectState.status !== 'queued') {
            return null;
          }
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return TEST_COMPANY;
        },
        async loadCompanyAgents() {
          return [FRONTEND_AGENT, BACKEND_AGENT, QA_AGENT];
        },
        async updateProject(_projectId, patch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    let visualRuns = 0;
    const rewordedVisualComplaints = [
      'Typography fails to meet required design token sizes.',
      'Typography fails to meet font-size specifications for desktop and mobile.',
      'Heading size appears smaller than specified typography scale.',
      'Should never reach 4th retry!',
    ];

    orchestrator.registerAgentHandler('frontend_dev', {
      async execute() {
        return { decision: 'next', summary: 'Updated CSS typography' };
      },
    });
    orchestrator.registerAgentHandler('backend_dev', {
      async execute() {
        return { decision: 'next', summary: 'No backend changes needed' };
      },
    });
    orchestrator.registerAgentHandler('qa_engineer', {
      async execute() {
        return { decision: 'next', nextNodeId: 'visual_reviewer', summary: 'QA passed all gates' };
      },
    });
    orchestrator.registerAgentHandler('visual_reviewer', {
      async execute() {
        const msg = rewordedVisualComplaints[visualRuns] ?? 'Visual issue';
        visualRuns += 1;
        return {
          decision: 'retry',
          retryTargetNodeId: 'frontend_dev',
          summary: msg,
        };
      },
    });

    await orchestrator.processNextQueuedProject();

    assert.equal(visualRuns, 3);
    assert.equal(projectState.status, 'paused');
    assert.equal(projectState.retry_count, 3);
  });
});
