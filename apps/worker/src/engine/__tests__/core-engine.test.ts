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
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import type { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  CrashRecoveryService,
  type CrashRecoveryStore,
  type StaleRunningProject,
} from '../crash-recovery.js';
import {
  DEFAULT_RAW_LOG_FILE,
  HybridContextService,
  MAX_SUMMARY_CHARS,
  type HybridContextStore,
  type PostSummaryMessageInput,
} from '../hybrid-context.js';
import {
  Orchestrator,
  type AgentStepHandler,
  type OrchestratorStore,
  type ProjectStatusPatch,
} from '../orchestrator.js';
import { PauseController, type PauseControllerStore } from '../pause-controller.js';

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

function createMockModelRouter(): ModelRouter {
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
      listLocalModels: async () => [],
    }),
  });
}

describe('Phase 2 Step 2.3 — Core Engine & Guardrails', () => {
  let tempWorkspaceRoot = '';

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-core-engine-'));
  });

  after(async () => {
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('CrashRecoveryService pauses only stale running projects of this worker and logs recovery message', async () => {
    interface StoredProject extends Project {
      worker_id: string | null;
    }

    const projects: StoredProject[] = [
      {
        id: 'proj-stale-mine',
        company_id: 'comp-1',
        worker_id: 'worker-a',
        slug: 'stale-app',
        title: 'Stale App',
        prompt: 'Build app',
        status: 'running',
        current_node_id: 'frontend_dev',
        retry_count: 1,
        branch_name: null,
        pr_url: null,
        local_port: 4102,
      },
      {
        id: 'proj-other-worker',
        company_id: 'comp-1',
        worker_id: 'worker-b',
        slug: 'other-app',
        title: 'Other Worker App',
        prompt: 'Build other',
        status: 'running',
        current_node_id: 'pm_ba',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: 4105,
      },
    ];

    const recoveryMessages: Array<{ projectId: string; summaryText: string }> = [];

    const store: CrashRecoveryStore = {
      async findStaleRunningProjects(workerId: string): Promise<readonly StaleRunningProject[]> {
        return projects
          .filter((p) => p.worker_id === workerId && p.status === 'running')
          .map((p) => ({
            id: p.id,
            slug: p.slug,
            title: p.title,
            current_node_id: p.current_node_id,
          }));
      },
      async markProjectPausedAfterCrash(projectId: string): Promise<void> {
        const target = projects.find((p) => p.id === projectId);
        if (target !== undefined) {
          target.status = 'paused';
          target.local_port = null;
        }
      },
      async insertCrashRecoveryMessage(projectId: string, summaryText: string): Promise<void> {
        recoveryMessages.push({ projectId, summaryText });
      },
    };

    const service = new CrashRecoveryService({ workerId: 'worker-a', store });
    const result = await service.recoverStaleRunningProjects();

    assert.deepEqual(result.recoveredProjectIds, ['proj-stale-mine']);
    assert.equal(result.recoveredCount, 1);

    // Worker A's stale project is paused and local_port cleared
    assert.equal(projects[0]?.status, 'paused');
    assert.equal(projects[0]?.local_port, null);
    assert.equal(recoveryMessages.length, 1);
    assert.equal(recoveryMessages[0]?.projectId, 'proj-stale-mine');

    // Worker B's running project is untouched
    assert.equal(projects[1]?.status, 'running');
    assert.equal(projects[1]?.local_port, 4105);
  });

  it('HybridContextService stores markdown + verbose raw logs locally and posts only concise summaries + broadcast', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'hybrid-ctx-demo',
    });
    await sandbox.ensureProjectDir();

    const dbMessages: PostSummaryMessageInput[] = [];
    const broadcasts: Array<{ channel: string; payload: AgentRealtimeBroadcastPayload }> = [];

    const store: HybridContextStore = {
      async insertProjectMessage(input: PostSummaryMessageInput): Promise<void> {
        dbMessages.push(input);
      },
      async broadcastEvent(channelName: string, payload: AgentRealtimeBroadcastPayload): Promise<void> {
        broadcasts.push({ channel: channelName, payload });
      },
    };

    const hybrid = new HybridContextService({ store });

    await hybrid.writeContextMarkdown(sandbox, 'SPEC.md', '# Spec\nUse clean architecture.');
    const readBack = await hybrid.readRelevantMarkdown(sandbox, ['SPEC.md', 'MISSING.md']);
    assert.equal(readBack['SPEC.md'], '# Spec\nUse clean architecture.');
    assert.equal(readBack['MISSING.md'], undefined);

    const verboseRawOutput = `RAW_LOG_PAYLOAD_${'X'.repeat(1_500)}`;
    await hybrid.writeRawLog(sandbox, {
      projectId: 'proj-ctx',
      nodeId: 'pm_ba',
      roleKey: 'pm_ba',
      event: 'step_log',
      rawOutput: verboseRawOutput,
    });

    const rawLogFileContent = await sandbox.readFile(DEFAULT_RAW_LOG_FILE);
    assert.ok(rawLogFileContent.includes('RAW_LOG_PAYLOAD_'));

    const overlyLongSummary = `Summary intro \`\`\`ts\nconst hugeCode = true;\n\`\`\` ${'detail '.repeat(200)}`;
    const postedSummary = await hybrid.postSummaryMessage({
      projectId: 'proj-ctx',
      senderAgentId: 'agent-pm',
      receiverAgentId: 'agent-arch',
      summaryText: overlyLongSummary,
      stepStatus: 'completed',
    });

    assert.equal(dbMessages.length, 1);
    assert.ok(postedSummary.length <= MAX_SUMMARY_CHARS);
    assert.ok(!postedSummary.includes('const hugeCode = true;'));
    assert.ok(!postedSummary.includes('RAW_LOG_PAYLOAD_'));

    await hybrid.broadcastAgentEvent({
      company_id: 'comp-1',
      project_id: 'proj-ctx',
      agent_id: 'agent-pm',
      target_agent_id: 'agent-arch',
      event: 'agent:handoff',
      timestamp: new Date().toISOString(),
    });

    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0]?.channel, 'company:comp-1');
    assert.equal(broadcasts[0]?.payload.event, 'agent:handoff');
  });

  it('Orchestrator pauses mid-workflow (auto-killing dev server), keeps current_node_id, and resumes to done', async () => {
    const company: Company = {
      id: 'comp-pause',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
          { id: 'pm_ba', position: { x: 100, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
          { id: 'architect', position: { x: 200, y: 0 }, data: { role_key: 'architect', label: 'Architect' } },
        ],
        edges: [
          { id: 'e1', source: 'ceo_manager', target: 'pm_ba' },
          { id: 'e2', source: 'pm_ba', target: 'architect' },
        ],
      },
    };

    const agents: Agent[] = [
      {
        id: 'a-ceo',
        role_key: 'ceo_manager',
        name: 'CEO',
        system_prompt: 'Route tasks',
        primary_model: 'gemini-flash',
        fallback_model: 'ollama/qwen',
        allowed_tools: ['route_next', 'update_status'],
        sprite_config: {},
      },
      {
        id: 'a-pm',
        role_key: 'pm_ba',
        name: 'PM',
        system_prompt: 'Write PRD',
        primary_model: 'gemini-flash',
        fallback_model: 'groq',
        allowed_tools: ['read_file', 'write_md'],
        sprite_config: {},
      },
      {
        id: 'a-arch',
        role_key: 'architect',
        name: 'Architect',
        system_prompt: 'Design system',
        primary_model: 'gemini-pro-free',
        fallback_model: 'ollama/coder',
        allowed_tools: ['read_file', 'write_md', 'write_sql'],
        sprite_config: {},
      },
    ];

    const projectState: Project = {
      id: 'proj-pause-resume',
      company_id: company.id,
      worker_id: null,
      slug: 'pause-resume-app',
      title: 'Pause Resume App',
      prompt: 'Test pause and resume',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: 4110,
    };

    const stoppedProcesses: string[] = [];
    const processManager = createMockProcessManager(stoppedProcesses);
    const messages: PostSummaryMessageInput[] = [];
    const broadcasts: AgentRealtimeBroadcastPayload[] = [];
    const executedNodes: string[] = [];

    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage(input) {
          messages.push(input);
        },
        async broadcastEvent(_channel, payload) {
          broadcasts.push(payload);
        },
      },
    });

    const pauseStore: PauseControllerStore = {
      async markProjectPaused(projectId: string) {
        if (projectState.id === projectId) {
          projectState.status = 'paused';
          projectState.local_port = null;
        }
      },
      async subscribe() {
        return async () => undefined;
      },
    };

    const pauseController = new PauseController({
      workerId: 'worker-test',
      processManager,
      store: pauseStore,
    });

    const orchestratorStore: OrchestratorStore = {
      async claimNextQueuedProject(workerId: string): Promise<Project | null> {
        if (projectState.status !== 'queued') {
          return null;
        }
        projectState.status = 'running';
        projectState.worker_id = workerId;
        return { ...projectState };
      },
      async loadCompany() {
        return company;
      },
      async loadCompanyAgents() {
        return agents;
      },
      async updateProject(_projectId: string, patch: ProjectStatusPatch) {
        Object.assign(projectState, patch);
      },
      async subscribeQueuedProjects() {
        return async () => undefined;
      },
    };

    const orchestrator = new Orchestrator({
      workerId: 'worker-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createMockModelRouter(),
      processManager,
      store: orchestratorStore,
    });

    const stepHandler: AgentStepHandler = {
      async execute(ctx) {
        executedNodes.push(ctx.node.id);
        // Simulate user pressing Pause during pm_ba step before architect runs
        if (ctx.node.id === 'pm_ba' && executedNodes.filter((n) => n === 'pm_ba').length === 1) {
          await pauseController.requestPause(ctx.project.id, 'PAUSED_BY_USER');
        }
        return {
          decision: 'next',
          summary: `${ctx.roleKey} executed`,
        };
      },
    };

    orchestrator.registerAgentHandler('ceo_manager', stepHandler);
    orchestrator.registerAgentHandler('pm_ba', stepHandler);
    orchestrator.registerAgentHandler('architect', stepHandler);

    // Run 1: executes ceo_manager -> pm_ba (user pauses during pm_ba) -> stops before architect
    await orchestrator.processNextQueuedProject();
    assert.deepEqual(executedNodes, ['ceo_manager', 'pm_ba']);
    assert.equal(projectState.status, 'paused');
    assert.equal(projectState.current_node_id, 'pm_ba');
    assert.equal(projectState.local_port, null);
    assert.ok(stoppedProcesses.includes('proj-pause-resume'));

    // Simulate user clicking Resume -> status returns to 'queued', pause flag cleared
    pauseController.handleResume('proj-pause-resume');
    projectState.status = 'queued';

    // Run 2: resumes directly from pm_ba -> architect -> done (never re-runs ceo_manager!)
    await orchestrator.processNextQueuedProject();
    assert.deepEqual(executedNodes, ['ceo_manager', 'pm_ba', 'pm_ba', 'architect']);
    assert.equal(projectState.status, 'done');
    assert.ok(broadcasts.some((evt) => evt.event === 'task:done'));
    assert.ok(messages.length >= 3);
  });

  it('Orchestrator enforces LOOP_GUARDRAILS ceiling, auto-pauses project, and broadcasts agent:alert', async () => {
    const company: Company = {
      id: 'comp-loop',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev', label: 'FE' } },
          { id: 'qa_engineer', position: { x: 100, y: 0 }, data: { role_key: 'qa_engineer', label: 'QA' } },
        ],
        edges: [
          { id: 'e-fe-qa', source: 'frontend_dev', target: 'qa_engineer' },
          {
            id: 'e-qa-retry-fe',
            source: 'qa_engineer',
            target: 'frontend_dev',
            data: { kind: 'retry', max_retries: 3 },
          },
        ],
      },
    };

    const projectState: Project = {
      id: 'proj-loop-guard',
      company_id: company.id,
      worker_id: null,
      slug: 'loop-guard-app',
      title: 'Loop Guard App',
      prompt: 'Trigger retry loop',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: 4120,
    };

    const stoppedProcesses: string[] = [];
    const processManager = createMockProcessManager(stoppedProcesses);
    const messages: PostSummaryMessageInput[] = [];
    const broadcasts: AgentRealtimeBroadcastPayload[] = [];

    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage(input) {
          messages.push(input);
        },
        async broadcastEvent(_channel, payload) {
          broadcasts.push(payload);
        },
      },
    });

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
      hybridContext,
      pauseController,
      modelRouter: createMockModelRouter(),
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
          return company;
        },
        async loadCompanyAgents() {
          return [];
        },
        async updateProject(_projectId, patch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    orchestrator.registerAgentHandler('frontend_dev', {
      async execute() {
        return { decision: 'next', summary: 'FE attempted fix' };
      },
    });

    orchestrator.registerAgentHandler('qa_engineer', {
      async execute() {
        return { decision: 'retry', summary: 'QA still failing on build check' };
      },
    });

    await orchestrator.processNextQueuedProject();

    assert.equal(projectState.retry_count, LOOP_GUARDRAILS.defaultMaxRetries);
    assert.equal(projectState.status, 'paused');
    assert.equal(projectState.local_port, null);
    assert.ok(stoppedProcesses.includes('proj-loop-guard'));
    assert.ok(broadcasts.some((evt) => evt.event === 'agent:alert'));
    assert.ok(messages.some((m) => m.stepStatus === 'paused' && m.summaryText.includes('Loop ceiling')));
  });
});
