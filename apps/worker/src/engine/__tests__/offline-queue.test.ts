import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  Agent,
  AgentRealtimeBroadcastPayload,
  Company,
  Project,
  WorkflowGraph,
} from '@poh-company/shared';
import {
  ModelRouter,
  type LlmCompletionRequest,
  type LlmCompletionResult,
} from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import type { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  HybridContextService,
  type PostSummaryMessageInput,
} from '../hybrid-context.js';
import {
  Orchestrator,
  type AgentStepHandler,
  type OrchestratorStore,
  type ProjectStatusPatch,
} from '../orchestrator.js';
import { PauseController } from '../pause-controller.js';

interface QueuedProjectRow extends Project {
  readonly created_at_ms: number;
}

interface RecordedLlmCall {
  readonly primaryModel: string;
  readonly fallbackModel: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
}

function createMockProcessManager(): ProcessManagerTool {
  return {
    async stop(): Promise<boolean> {
      return true;
    },
    async killAll(): Promise<void> {
      return;
    },
    getActiveProcess: () => undefined,
    listActiveProcesses: () => [],
  } as unknown as ProcessManagerTool;
}

function createRecordingModelRouter(recordedCalls: RecordedLlmCall[]): ModelRouter {
  const router = new ModelRouter({
    rateLimiter: new RateLimiter({
      providers: {
        gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        ollama: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
      },
    }),
    ollamaClient: new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      listLocalModels: async () => [],
    }),
  });

  router.complete = async (request: LlmCompletionRequest): Promise<LlmCompletionResult> => {
    const systemMsg = request.messages.find((m) => m.role === 'system')?.content;
    const userMsg = request.messages.find((m) => m.role === 'user')?.content;
    recordedCalls.push({
      primaryModel: request.primaryModel,
      fallbackModel: request.fallbackModel ?? '',
      systemPrompt: typeof systemMsg === 'string' ? systemMsg : '',
      userPrompt: typeof userMsg === 'string' ? userMsg : '',
    });

    return {
      mode: 'llm',
      content: `Completed step with model ${request.primaryModel}.`,
      provider: 'gemini',
      requestedModel: request.primaryModel,
      actualModel: request.primaryModel,
      usedFallback: false,
      durationMs: 5,
    };
  };

  return router;
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 15,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

function createInMemorySupabaseWorld(initialGraph: WorkflowGraph, initialAgents: Agent[]) {
  const company: Company = {
    id: 'comp-offline-1',
    slug: 'software-house',
    name: 'Poh Software House',
    domain_type: 'software_house',
    workflow_graph: initialGraph,
  };

  let agents: Agent[] = [...initialAgents];
  const projects: QueuedProjectRow[] = [];
  const messages: PostSummaryMessageInput[] = [];
  const broadcasts: AgentRealtimeBroadcastPayload[] = [];

  const store: OrchestratorStore = {
    async claimNextQueuedProject(workerId: string): Promise<Project | null> {
      const next = [...projects]
        .filter((p) => p.status === 'queued' && (p.worker_id === null || p.worker_id === workerId))
        .sort((a, b) => a.created_at_ms - b.created_at_ms)[0];

      if (next === undefined) {
        return null;
      }

      next.status = 'running';
      next.worker_id = workerId;
      return { ...next };
    },

    async loadCompany(companyId: string): Promise<Company | null> {
      if (companyId !== company.id) {
        return null;
      }
      return {
        ...company,
        workflow_graph: {
          nodes: company.workflow_graph.nodes.map((node) => ({
            ...node,
            position: { ...node.position },
            data: { ...node.data },
          })),
          edges: company.workflow_graph.edges.map((edge) => ({ ...edge })),
        },
      };
    },

    async loadCompanyAgents(): Promise<readonly Agent[]> {
      return agents.map((agent) => ({
        ...agent,
        allowed_tools: [...agent.allowed_tools],
        sprite_config: { ...agent.sprite_config },
      }));
    },

    async updateProject(projectId: string, patch: ProjectStatusPatch): Promise<void> {
      const target = projects.find((p) => p.id === projectId);
      if (target !== undefined) {
        Object.assign(target, patch);
      }
    },

    async subscribeQueuedProjects(): Promise<() => Promise<void>> {
      return async () => undefined;
    },
  };

  const hybridContext = new HybridContextService({
    store: {
      async insertProjectMessage(input) {
        messages.push(input);
      },
      async broadcastEvent(_channelName, payload) {
        broadcasts.push(payload);
      },
    },
  });

  const processManager = createMockProcessManager();
  const pauseController = new PauseController({
    workerId: 'worker-offline-test',
    processManager,
    store: {
      async markProjectPaused(projectId: string) {
        const target = projects.find((p) => p.id === projectId);
        if (target !== undefined) {
          target.status = 'paused';
          target.local_port = null;
        }
      },
      async subscribe() {
        return async () => undefined;
      },
    },
  });

  return {
    company,
    getAgents: () => agents,
    setAgents: (next: Agent[]) => {
      agents = [...next];
    },
    setWorkflowGraph: (next: WorkflowGraph) => {
      company.workflow_graph = next;
    },
    projects,
    messages,
    broadcasts,
    store,
    hybridContext,
    processManager,
    pauseController,
  };
}

function makeBaseAgents(): Agent[] {
  return [
    {
      id: 'agent-ceo',
      role_key: 'ceo_manager',
      name: 'CEO / Manager',
      system_prompt: 'Initial CEO prompt',
      primary_model: 'gemini-flash',
      fallback_model: 'ollama/qwen',
      allowed_tools: ['route_next', 'update_status'],
      sprite_config: { color: '#F59E0B' },
    },
    {
      id: 'agent-pm',
      role_key: 'pm_ba',
      name: 'PM / BA',
      system_prompt: 'Initial PM prompt',
      primary_model: 'gemini-flash',
      fallback_model: 'groq',
      allowed_tools: ['read_file', 'write_md'],
      sprite_config: { color: '#38BDF8' },
    },
    {
      id: 'agent-arch',
      role_key: 'architect',
      name: 'System Architect',
      system_prompt: 'Initial Architect prompt',
      primary_model: 'gemini-pro-free',
      fallback_model: 'ollama/coder',
      allowed_tools: ['read_file', 'write_md', 'write_sql'],
      sprite_config: { color: '#818CF8' },
    },
  ];
}

describe('Phase 4 Step 4.5 — Full Offline Edit & FIFO Queue Execution', () => {
  let tempWorkspaceRoot = '';

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-offline-queue-'));
  });

  after(async () => {
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('Case 1: Offline Edit -> Startup Immediate Drain executes updated graph, fresh prompt, and emits broadcasts', async () => {
    const initialGraph: WorkflowGraph = {
      nodes: [
        { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
        { id: 'pm_ba', position: { x: 200, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
        { id: 'architect', position: { x: 400, y: 0 }, data: { role_key: 'architect', label: 'Architect' } },
      ],
      edges: [
        { id: 'e1', source: 'ceo_manager', target: 'pm_ba', animated: true },
        { id: 'e2', source: 'pm_ba', target: 'architect', animated: true },
      ],
    };

    const world = createInMemorySupabaseWorld(initialGraph, makeBaseAgents());
    const llmCalls: RecordedLlmCall[] = [];

    // While Worker is OFFLINE:
    // 1) Prune architect node so graph is now ceo_manager -> pm_ba
    world.setWorkflowGraph({
      nodes: [
        { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
        { id: 'pm_ba', position: { x: 200, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
      ],
      edges: [{ id: 'e1', source: 'ceo_manager', target: 'pm_ba', animated: true }],
    });

    // 2) Update pm_ba system_prompt in Agent Pool
    world.setAgents(
      world.getAgents().map((agent) =>
        agent.role_key === 'pm_ba'
          ? { ...agent, system_prompt: 'OFFLINE_UPDATED_PM_PROMPT_V2' }
          : agent,
      ),
    );

    // 3) Queue a new project from Web UI while Worker is offline
    world.projects.push({
      id: 'proj-offline-1',
      company_id: world.company.id,
      worker_id: null,
      slug: 'offline-edit-app',
      title: 'Offline Edit App',
      prompt: 'Build offline queued app',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
      created_at_ms: 1_000,
    });

    const executedNodes: string[] = [];
    const seenPmPrompts: string[] = [];

    const orchestrator = new Orchestrator({
      workerId: 'worker-offline-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: world.hybridContext,
      pauseController: world.pauseController,
      modelRouter: createRecordingModelRouter(llmCalls),
      processManager: world.processManager,
      store: world.store,
      pollIntervalMs: 60_000, // Large interval proves startup drains immediately!
    });

    const trackingHandler: AgentStepHandler = {
      async execute(ctx) {
        executedNodes.push(ctx.node.id);
        if (ctx.roleKey === 'pm_ba' && ctx.agent !== null) {
          seenPmPrompts.push(ctx.agent.system_prompt);
        }
        return { decision: 'next', summary: `${ctx.roleKey} done` };
      },
    };
    orchestrator.registerAgentHandler('ceo_manager', trackingHandler);
    orchestrator.registerAgentHandler('pm_ba', trackingHandler);
    orchestrator.registerAgentHandler('architect', trackingHandler);

    await orchestrator.start();
    try {
      await waitForCondition(() => world.projects[0]?.status === 'done');
    } finally {
      await orchestrator.stop();
    }

    assert.deepEqual(executedNodes, ['ceo_manager', 'pm_ba']);
    assert.deepEqual(seenPmPrompts, ['OFFLINE_UPDATED_PM_PROMPT_V2']);
    assert.ok(world.broadcasts.some((evt) => evt.event === 'agent:working'));
    assert.ok(world.broadcasts.some((evt) => evt.event === 'agent:handoff'));
    assert.ok(world.broadcasts.some((evt) => evt.event === 'task:done'));
  });

  it('Case 2: Multi-Project Offline FIFO Queue runs sequentially (Concurrency = 1) without extra Realtime events', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
      ],
      edges: [],
    };

    const world = createInMemorySupabaseWorld(graph, makeBaseAgents());
    const llmCalls: RecordedLlmCall[] = [];

    // Push P2 first into array with LATER created_at_ms to prove FIFO sorting by created_at ASC
    world.projects.push(
      {
        id: 'proj-fifo-2',
        company_id: world.company.id,
        worker_id: null,
        slug: 'fifo-second',
        title: 'FIFO Second',
        prompt: 'Second project',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 2_000,
      },
      {
        id: 'proj-fifo-1',
        company_id: world.company.id,
        worker_id: null,
        slug: 'fifo-first',
        title: 'FIFO First',
        prompt: 'First project',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 1_000,
      },
    );

    const timeline: string[] = [];
    let activeConcurrency = 0;
    let peakConcurrency = 0;

    const orchestrator = new Orchestrator({
      workerId: 'worker-offline-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: world.hybridContext,
      pauseController: world.pauseController,
      modelRouter: createRecordingModelRouter(llmCalls),
      processManager: world.processManager,
      store: world.store,
      pollIntervalMs: 60_000,
    });

    orchestrator.registerAgentHandler('ceo_manager', {
      async execute(ctx) {
        activeConcurrency += 1;
        peakConcurrency = Math.max(peakConcurrency, activeConcurrency);
        timeline.push(`${ctx.project.id}:start`);
        await new Promise((resolve) => setTimeout(resolve, 30));
        timeline.push(`${ctx.project.id}:end`);
        activeConcurrency -= 1;
        return { decision: 'done', summary: `Finished ${ctx.project.title}` };
      },
    });

    await orchestrator.start();
    try {
      await waitForCondition(
        () =>
          world.projects.find((p) => p.id === 'proj-fifo-1')?.status === 'done' &&
          world.projects.find((p) => p.id === 'proj-fifo-2')?.status === 'done',
      );
    } finally {
      await orchestrator.stop();
    }

    assert.equal(peakConcurrency, 1);
    assert.deepEqual(timeline, [
      'proj-fifo-1:start',
      'proj-fifo-1:end',
      'proj-fifo-2:start',
      'proj-fifo-2:end',
    ]);
  });

  it('Case 3: Skips paused projects on startup and claims only queued projects', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
      ],
      edges: [],
    };

    const world = createInMemorySupabaseWorld(graph, makeBaseAgents());
    const llmCalls: RecordedLlmCall[] = [];

    world.projects.push(
      {
        id: 'proj-paused',
        company_id: world.company.id,
        worker_id: null,
        slug: 'paused-app',
        title: 'Paused App',
        prompt: 'Should stay paused',
        status: 'paused',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 1_000,
      },
      {
        id: 'proj-queued',
        company_id: world.company.id,
        worker_id: null,
        slug: 'queued-app',
        title: 'Queued App',
        prompt: 'Should run',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 2_000,
      },
    );

    const ranProjectIds: string[] = [];

    const orchestrator = new Orchestrator({
      workerId: 'worker-offline-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: world.hybridContext,
      pauseController: world.pauseController,
      modelRouter: createRecordingModelRouter(llmCalls),
      processManager: world.processManager,
      store: world.store,
      pollIntervalMs: 60_000,
    });

    orchestrator.registerAgentHandler('ceo_manager', {
      async execute(ctx) {
        ranProjectIds.push(ctx.project.id);
        return { decision: 'done', summary: 'Completed queued project' };
      },
    });

    await orchestrator.start();
    try {
      await waitForCondition(() => world.projects.find((p) => p.id === 'proj-queued')?.status === 'done');
    } finally {
      await orchestrator.stop();
    }

    assert.deepEqual(ranProjectIds, ['proj-queued']);
    assert.equal(world.projects.find((p) => p.id === 'proj-paused')?.status, 'paused');
    assert.equal(world.projects.find((p) => p.id === 'proj-queued')?.status, 'done');
  });

  it('Case 4: Reloads fresh workflow_graph and agent config between consecutive queued projects', async () => {
    const graphV1: WorkflowGraph = {
      nodes: [
        { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
      ],
      edges: [],
    };

    const world = createInMemorySupabaseWorld(graphV1, makeBaseAgents());
    const llmCalls: RecordedLlmCall[] = [];

    world.projects.push(
      {
        id: 'proj-cfg-1',
        company_id: world.company.id,
        worker_id: null,
        slug: 'cfg-first',
        title: 'Config First',
        prompt: 'Run with v1',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 1_000,
      },
      {
        id: 'proj-cfg-2',
        company_id: world.company.id,
        worker_id: null,
        slug: 'cfg-second',
        title: 'Config Second',
        prompt: 'Run with v2',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
        created_at_ms: 2_000,
      },
    );

    const perProjectTrace: Record<string, string[]> = {
      'proj-cfg-1': [],
      'proj-cfg-2': [],
    };

    const orchestrator = new Orchestrator({
      workerId: 'worker-offline-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: world.hybridContext,
      pauseController: world.pauseController,
      modelRouter: createRecordingModelRouter(llmCalls),
      processManager: world.processManager,
      store: world.store,
      pollIntervalMs: 60_000,
    });

    const stepHandler: AgentStepHandler = {
      async execute(ctx) {
        perProjectTrace[ctx.project.id]?.push(
          `${ctx.roleKey}:${ctx.agent?.system_prompt ?? 'none'}:${ctx.agent?.primary_model ?? 'none'}`,
        );

        // Mutate company workflow_graph and agents mid-flight while P1 is running
        if (ctx.project.id === 'proj-cfg-1' && ctx.roleKey === 'ceo_manager') {
          world.setWorkflowGraph({
            nodes: [
              { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
              { id: 'pm_ba', position: { x: 200, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
            ],
            edges: [{ id: 'e1', source: 'ceo_manager', target: 'pm_ba', animated: true }],
          });
          world.setAgents(
            world.getAgents().map((agent) =>
              agent.role_key === 'pm_ba'
                ? { ...agent, system_prompt: 'FRESH_PROMPT_FOR_P2', primary_model: 'groq' }
                : agent,
            ),
          );
        }

        return { decision: 'next', summary: `${ctx.roleKey} finished` };
      },
    };

    orchestrator.registerAgentHandler('ceo_manager', stepHandler);
    orchestrator.registerAgentHandler('pm_ba', stepHandler);

    await orchestrator.start();
    try {
      await waitForCondition(
        () =>
          world.projects.find((p) => p.id === 'proj-cfg-1')?.status === 'done' &&
          world.projects.find((p) => p.id === 'proj-cfg-2')?.status === 'done',
      );
    } finally {
      await orchestrator.stop();
    }

    assert.deepEqual(perProjectTrace['proj-cfg-1'], [
      'ceo_manager:Initial CEO prompt:gemini-flash',
    ]);
    assert.deepEqual(perProjectTrace['proj-cfg-2'], [
      'ceo_manager:Initial CEO prompt:gemini-flash',
      'pm_ba:FRESH_PROMPT_FOR_P2:groq',
    ]);
  });

  it('Case 5: Executes custom agent added from Agent Pool offline safely via generic prompt handler', async () => {
    const customAgent: Agent = {
      id: 'agent-sec-auditor',
      role_key: 'security_auditor',
      name: 'Security Auditor',
      system_prompt: 'Audit OWASP top 10 issues concisely.',
      primary_model: 'gemini-flash',
      fallback_model: 'ollama/qwen',
      allowed_tools: ['read_file', 'write_md'],
      sprite_config: { color: '#EF4444', variant: 'specialist' },
    };

    const graphWithCustomAgent: WorkflowGraph = {
      nodes: [
        {
          id: 'ceo_manager',
          type: 'agentNode',
          position: { x: 0, y: 0 },
          data: { role_key: 'ceo_manager', agent_id: 'agent-ceo', label: 'CEO / Manager' },
        },
        {
          id: 'security_auditor',
          type: 'agentNode',
          position: { x: 260, y: 0 },
          data: {
            role_key: 'security_auditor',
            agent_id: customAgent.id,
            label: customAgent.name,
          },
        },
      ],
      edges: [
        {
          id: 'e-ceo-sec',
          source: 'ceo_manager',
          target: 'security_auditor',
          animated: true,
        },
      ],
    };

    const world = createInMemorySupabaseWorld(graphWithCustomAgent, [
      ...makeBaseAgents(),
      customAgent,
    ]);
    const llmCalls: RecordedLlmCall[] = [];

    world.projects.push({
      id: 'proj-custom-agent',
      company_id: world.company.id,
      worker_id: null,
      slug: 'custom-agent-app',
      title: 'Custom Agent App',
      prompt: 'Verify custom security auditor node runs cleanly',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
      created_at_ms: 1_000,
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-offline-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext: world.hybridContext,
      pauseController: world.pauseController,
      modelRouter: createRecordingModelRouter(llmCalls),
      processManager: world.processManager,
      store: world.store,
      pollIntervalMs: 60_000,
    });

    // Only register ceo_manager; security_auditor has NO dedicated handler and must run via generic default handler
    orchestrator.registerAgentHandler('ceo_manager', {
      async execute() {
        return { decision: 'next', summary: 'CEO routed to Security Auditor' };
      },
    });

    await orchestrator.start();
    try {
      await waitForCondition(() => world.projects[0]?.status === 'done');
    } finally {
      await orchestrator.stop();
    }

    assert.equal(world.projects[0]?.status, 'done');
    assert.equal(llmCalls.length, 1);
    assert.equal(llmCalls[0]?.systemPrompt, 'Audit OWASP top 10 issues concisely.');
    assert.equal(llmCalls[0]?.primaryModel, 'gemini-flash');
    assert.equal(llmCalls[0]?.fallbackModel, 'ollama/qwen');

    // Verify custom agent wrote <role_key>-handoff.md in sandbox
    const handoffFilePath = path.join(
      tempWorkspaceRoot,
      'software-house',
      'custom-agent-app',
      'security_auditor-handoff.md',
    );
    const handoffMarkdown = await readFile(handoffFilePath, 'utf8');
    assert.ok(handoffMarkdown.includes('# Security Auditor'));

    // Verify project_messages & Realtime Broadcast recorded the custom agent
    assert.ok(world.messages.some((m) => m.senderAgentId === 'agent-sec-auditor'));
    assert.ok(
      world.broadcasts.some(
        (evt) => evt.event === 'agent:handoff' && evt.target_agent_id === 'agent-sec-auditor',
      ),
    );
    assert.ok(world.broadcasts.some((evt) => evt.event === 'task:done'));
  });
});
