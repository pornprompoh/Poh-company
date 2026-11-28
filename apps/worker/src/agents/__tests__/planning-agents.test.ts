import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  LOOP_GUARDRAILS,
  type Agent,
  type AgentRealtimeBroadcastPayload,
  type Company,
  type Project,
} from '@poh-company/shared';
import {
  DEFAULT_RAW_LOG_FILE,
  HybridContextService,
  MAX_SUMMARY_CHARS,
  type PostSummaryMessageInput,
} from '../../engine/hybrid-context.js';
import {
  Orchestrator,
  type ProjectStatusPatch,
} from '../../engine/orchestrator.js';
import { PauseController } from '../../engine/pause-controller.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import type { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import { ArchitectAgent } from '../architect.agent.js';
import { CeoManagerAgent } from '../ceo-manager.agent.js';
import { PmBaAgent } from '../pm-ba.agent.js';
import { AgentPermissionError, assertAgentToolAllowed } from '../tool-guard.js';
import { UiDesignerAgent } from '../ui-designer.agent.js';

function createOpenAiResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-planning-test',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 15, completion_tokens: 35, total_tokens: 50 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function createMockProcessManager(stoppedIds: string[]): ProcessManagerTool {
  return {
    async stop(projectId: string): Promise<boolean> {
      stoppedIds.push(projectId);
      return true;
    },
    async killAll(): Promise<void> {
      return;
    },
    getActiveProcess: () => undefined,
    listActiveProcesses: () => [],
  } as unknown as ProcessManagerTool;
}

const SEEDED_PLANNING_AGENTS: readonly Agent[] = [
  {
    id: 'agent-ceo',
    role_key: 'ceo_manager',
    name: 'CEO / Manager',
    system_prompt: 'Route tasks and enforce retry limits.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/qwen',
    allowed_tools: ['route_next', 'update_status'],
    sprite_config: {},
  },
  {
    id: 'agent-pm',
    role_key: 'pm_ba',
    name: 'PM / BA',
    system_prompt: 'Write SPEC.md and TASKS.md.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
  {
    id: 'agent-arch',
    role_key: 'architect',
    name: 'System Architect',
    system_prompt: 'Write ARCHITECTURE.md and SQL migrations.',
    primary_model: 'gemini-pro-free',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_md', 'write_sql'],
    sprite_config: {},
  },
  {
    id: 'agent-ui',
    role_key: 'ui_designer',
    name: 'UI/UX Designer',
    system_prompt: 'Write DESIGN.md with 1440px and 390px rules.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
];

const PLANNING_COMPANY: Company = {
  id: 'comp-planning',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
      { id: 'pm_ba', position: { x: 100, y: 0 }, data: { role_key: 'pm_ba', label: 'PM / BA' } },
      { id: 'architect', position: { x: 200, y: 0 }, data: { role_key: 'architect', label: 'Architect' } },
      { id: 'ui_designer', position: { x: 300, y: 0 }, data: { role_key: 'ui_designer', label: 'UI/UX' } },
    ],
    edges: [
      { id: 'e1', source: 'ceo_manager', target: 'pm_ba' },
      { id: 'e2', source: 'pm_ba', target: 'architect' },
      { id: 'e3', source: 'architect', target: 'ui_designer' },
    ],
  },
};

function createRouterWithScriptedReplies(replies: readonly string[]): ModelRouter {
  let callIndex = 0;
  const mockFetch: typeof fetch = async () => {
    const reply = replies[callIndex] ?? replies[replies.length - 1] ?? '{}';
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
      listLocalModels: async () => ['qwen2.5:7b'],
    }),
    geminiApiKey: 'mock-gemini-key',
    groqApiKey: 'mock-groq-key',
    fetchFn: mockFetch,
  });
}

describe('Phase 3 Step 3.1 — Planning & Design Agents', () => {
  let tempWorkspaceRoot = '';

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-planning-agents-'));
  });

  after(async () => {
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('tool-guard rejects unauthorized tool usage fail-closed', () => {
    const pmAgent = SEEDED_PLANNING_AGENTS[1]!;
    assert.doesNotThrow(() => assertAgentToolAllowed(pmAgent, 'read_file'));
    assert.doesNotThrow(() => assertAgentToolAllowed(pmAgent, 'write_md'));

    assert.throws(
      () => assertAgentToolAllowed(pmAgent, 'write_sql'),
      AgentPermissionError,
    );
    assert.throws(
      () => assertAgentToolAllowed(pmAgent, 'terminal_whitelist'),
      AgentPermissionError,
    );
    assert.throws(
      () => assertAgentToolAllowed(null, 'read_file', 'pm_ba'),
      AgentPermissionError,
    );
  });

  it('runs ceo_manager -> pm_ba -> architect -> ui_designer and creates SPEC.md, TASKS.md, ARCHITECTURE.md, .sql, DESIGN.md (1440px & 390px) + worker-run.log', async () => {
    const scriptedReplies = [
      // 1. CEO / Manager
      JSON.stringify({
        action: 'route_next',
        nextNodeId: 'pm_ba',
        summary: 'CEO routed Todo Full-Stack App to PM / BA.',
        handoffNotes: 'Define clear MVP requirements and acceptance criteria.',
      }),
      // 2. PM / BA
      JSON.stringify({
        specMarkdown: '# SPEC\n\n## User Stories\n- Create and complete todos.\n',
        tasksMarkdown: '# TASKS\n\n- [ ] Architect schema\n- [ ] UI tokens\n',
        summary: 'PM / BA wrote SPEC.md and TASKS.md and handed off to Architect.',
      }),
      // 3. System Architect
      JSON.stringify({
        architectureMarkdown: '# ARCHITECTURE\n\n## API\n- GET /api/todos\n- POST /api/todos\n',
        requiresDatabase: true,
        sqlFilePath: 'db/migrations/001_init.sql',
        sqlContent: 'CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, done BOOLEAN DEFAULT FALSE);',
        summary: 'Architect created ARCHITECTURE.md and db/migrations/001_init.sql.',
      }),
      // 4. UI/UX Designer
      JSON.stringify({
        designMarkdown:
          '# DESIGN\n\n## Tokens\n- Background: #09090b\n\n## Responsive\n- Desktop 1440px: 2-column grid\n- Mobile 390px: single column stack\n',
        summary: 'UI/UX Designer wrote DESIGN.md with tokens and 1440px/390px rules.',
      }),
    ];

    const projectState: Project = {
      id: 'proj-plan-1',
      company_id: PLANNING_COMPANY.id,
      worker_id: null,
      slug: 'todo-fullstack',
      title: 'Todo Full-Stack App',
      prompt: 'Build a dark-mode todo app with SQLite persistence.',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const dbMessages: PostSummaryMessageInput[] = [];
    const broadcasts: AgentRealtimeBroadcastPayload[] = [];
    const stoppedProcesses: string[] = [];
    const processManager = createMockProcessManager(stoppedProcesses);

    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage(input) {
          dbMessages.push(input);
        },
        async broadcastEvent(_channel, payload) {
          broadcasts.push(payload);
        },
      },
    });

    const pauseController = new PauseController({
      workerId: 'worker-plan',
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
      workerId: 'worker-plan',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createRouterWithScriptedReplies(scriptedReplies),
      processManager,
      store: {
        async claimNextQueuedProject(workerId) {
          if (projectState.status !== 'queued') {
            return null;
          }
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return PLANNING_COMPANY;
        },
        async loadCompanyAgents() {
          return SEEDED_PLANNING_AGENTS;
        },
        async updateProject(_id, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    orchestrator.registerAgentHandler('ceo_manager', new CeoManagerAgent());
    orchestrator.registerAgentHandler('pm_ba', new PmBaAgent());
    orchestrator.registerAgentHandler('architect', new ArchitectAgent());
    orchestrator.registerAgentHandler('ui_designer', new UiDesignerAgent());

    await orchestrator.processNextQueuedProject();

    assert.equal(projectState.status, 'done');

    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: PLANNING_COMPANY.slug,
      projectSlug: projectState.slug,
    });

    assert.equal(await sandbox.exists('BRIEF.md'), true);
    assert.equal(await sandbox.exists('HANDOFF.md'), true);
    assert.equal(await sandbox.exists('SPEC.md'), true);
    assert.equal(await sandbox.exists('TASKS.md'), true);
    assert.equal(await sandbox.exists('ARCHITECTURE.md'), true);
    assert.equal(await sandbox.exists('db/migrations/001_init.sql'), true);
    assert.equal(await sandbox.exists('DESIGN.md'), true);
    assert.equal(await sandbox.exists(DEFAULT_RAW_LOG_FILE), true);

    const designContent = await sandbox.readFile('DESIGN.md');
    assert.match(designContent, /1440px/i);
    assert.match(designContent, /390px/i);

    const sqlContent = await sandbox.readFile('db/migrations/001_init.sql');
    assert.ok(sqlContent.includes('CREATE TABLE todos'));

    // Raw log stored locally, while Supabase project_messages only receives concise summaries
    const rawLog = await sandbox.readFile(DEFAULT_RAW_LOG_FILE);
    assert.ok(rawLog.includes('ceo_manager_decision'));
    assert.ok(rawLog.includes('pm_ba_spec_and_tasks'));
    assert.ok(rawLog.includes('architect_design_and_sql'));
    assert.ok(rawLog.includes('ui_designer_spec'));

    assert.equal(dbMessages.length, 4);
    for (const msg of dbMessages) {
      assert.ok(msg.summaryText.length <= MAX_SUMMARY_CHARS);
    }
    assert.ok(broadcasts.some((evt) => evt.event === 'task:done'));
  });

  it('ceo-manager enforces LOOP_GUARDRAILS ceiling and forces paused status + agent:alert', async () => {
    const projectState: Project = {
      id: 'proj-ceo-loop',
      company_id: PLANNING_COMPANY.id,
      worker_id: null,
      slug: 'ceo-loop-ceiling',
      title: 'CEO Loop Ceiling App',
      prompt: 'Fix recurring QA error',
      status: 'queued',
      current_node_id: 'ceo_manager',
      retry_count: LOOP_GUARDRAILS.defaultMaxRetries,
      branch_name: null,
      pr_url: null,
      local_port: 4109,
    };

    const stoppedProcesses: string[] = [];
    const processManager = createMockProcessManager(stoppedProcesses);
    const dbMessages: PostSummaryMessageInput[] = [];
    const broadcasts: AgentRealtimeBroadcastPayload[] = [];

    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage(input) {
          dbMessages.push(input);
        },
        async broadcastEvent(_channel, payload) {
          broadcasts.push(payload);
        },
      },
    });

    const pauseController = new PauseController({
      workerId: 'worker-plan',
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
      workerId: 'worker-plan',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createRouterWithScriptedReplies([]),
      processManager,
      store: {
        async claimNextQueuedProject(workerId) {
          if (projectState.status !== 'queued') {
            return null;
          }
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return PLANNING_COMPANY;
        },
        async loadCompanyAgents() {
          return SEEDED_PLANNING_AGENTS;
        },
        async updateProject(_id, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    orchestrator.registerAgentHandler('ceo_manager', new CeoManagerAgent());

    await orchestrator.processNextQueuedProject();

    assert.equal(projectState.status, 'paused');
    assert.equal(projectState.local_port, null);
    assert.ok(stoppedProcesses.includes('proj-ceo-loop'));
    assert.ok(broadcasts.some((evt) => evt.event === 'agent:alert'));
    assert.ok(dbMessages.some((m) => m.stepStatus === 'paused' && m.summaryText.includes('retry ceiling')));
  });

  it('supports revision prompts on existing workspace without deleting prior files', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: PLANNING_COMPANY.slug,
      projectSlug: 'revision-app',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('BRIEF.md', '# Revision App\n\nInitial version prompt.\n');
    await sandbox.writeMarkdown('EXISTING_NOTES.md', '# Keep Me\nMust survive revisions.\n');

    const projectState: Project = {
      id: 'proj-rev-1',
      company_id: PLANNING_COMPANY.id,
      worker_id: null,
      slug: 'revision-app',
      title: 'Revision App',
      prompt: 'Add dark mode toggle and mobile bottom bar.',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const processManager = createMockProcessManager([]);
    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage() {
          return;
        },
        async broadcastEvent() {
          return;
        },
      },
    });
    const pauseController = new PauseController({
      workerId: 'worker-plan',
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
      workerId: 'worker-plan',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createRouterWithScriptedReplies([
        JSON.stringify({
          action: 'complete',
          summary: 'CEO acknowledged revision request and completed check.',
          handoffNotes: 'Revision applied cleanly.',
        }),
      ]),
      processManager,
      store: {
        async claimNextQueuedProject(workerId) {
          if (projectState.status !== 'queued') {
            return null;
          }
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return PLANNING_COMPANY;
        },
        async loadCompanyAgents() {
          return SEEDED_PLANNING_AGENTS;
        },
        async updateProject(_id, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    orchestrator.registerAgentHandler('ceo_manager', new CeoManagerAgent());

    await orchestrator.processNextQueuedProject();

    assert.equal(projectState.status, 'done');
    assert.equal(await sandbox.exists('EXISTING_NOTES.md'), true);
    assert.equal(
      await sandbox.readFile('EXISTING_NOTES.md'),
      '# Keep Me\nMust survive revisions.\n',
    );

    const briefContent = await sandbox.readFile('BRIEF.md');
    assert.ok(briefContent.includes('Initial version prompt.'));
    assert.ok(briefContent.includes('## Revision Request'));
    assert.ok(briefContent.includes('Add dark mode toggle and mobile bottom bar.'));
  });
});
