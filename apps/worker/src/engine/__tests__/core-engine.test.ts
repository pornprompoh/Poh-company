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
  type StateRequestPayload,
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
  upsertActiveOrderInBrief,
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
    assert.equal(hybridContext.getActiveSnapshot(company.id), null);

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
    // Snapshot MUST be cleared after loop-ceiling auto-pause so refreshed clients never see stale working/alert state
    assert.equal(hybridContext.getActiveSnapshot(company.id), null);
  });

  it('HybridContextService stores active visual snapshot, replies to state:request with 300ms throttle, and clears on done/idle/expiry', async () => {
    let fakeNow = 1_000_000;
    const broadcasts: Array<{ channel: string; payload: AgentRealtimeBroadcastPayload }> = [];
    const stateListeners = new Map<string, (req: StateRequestPayload) => void>();

    const store: HybridContextStore = {
      async insertProjectMessage(): Promise<void> {
        return;
      },
      async broadcastEvent(
        channelName: string,
        payload: AgentRealtimeBroadcastPayload,
      ): Promise<void> {
        broadcasts.push({ channel: channelName, payload });
      },
      async subscribeStateRequest(
        channelName: string,
        onRequest: (payload: StateRequestPayload) => void,
      ): Promise<void> {
        stateListeners.set(channelName, onRequest);
      },
    };

    const hybrid = new HybridContextService({
      store,
      stateReplyThrottleMs: 300,
      maxSnapshotAgeMs: 15 * 60 * 1_000,
      now: () => fakeNow,
    });

    // 1. Before any job starts, state:request produces NO broadcast
    const emptyReply = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-1',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(emptyReply, false);
    assert.equal(broadcasts.length, 0);

    // 2. Worker broadcasts agent:working -> snapshot stored and listener registered
    await hybrid.broadcastAgentEvent({
      company_id: 'comp-live',
      project_id: 'proj-live',
      agent_id: 'agent-fe',
      event: 'agent:working',
      message: 'Running frontend_dev',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(broadcasts.length, 1);
    assert.equal(hybrid.getActiveSnapshot('comp-live')?.payload.agent_id, 'agent-fe');
    assert.ok(stateListeners.has('company:comp-live'));

    // 3. Client enters/refreshes and sends state:request -> Worker replies immediately
    fakeNow += 100;
    const repliedFirst = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-owner',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(repliedFirst, true);
    assert.equal(broadcasts.length, 2);
    assert.equal(broadcasts[1]?.channel, 'company:comp-live');
    assert.equal(broadcasts[1]?.payload.event, 'agent:working');
    assert.equal(broadcasts[1]?.payload.agent_id, 'agent-fe');

    // 4. Second client requests within 300ms throttle window -> deduplicated (no extra broadcast)
    fakeNow += 150;
    const throttledReply = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-visitor',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(throttledReply, false);
    assert.equal(broadcasts.length, 2);

    // 5. After 300ms throttle passes -> reply succeeds again
    fakeNow += 200;
    const repliedAfterThrottle = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-visitor-2',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(repliedAfterThrottle, true);
    assert.equal(broadcasts.length, 3);
    assert.equal(broadcasts[2]?.payload.agent_id, 'agent-fe');

    // 6. Agent alert overwrites snapshot and replies with agent:alert
    fakeNow += 400;
    await hybrid.broadcastAgentEvent({
      company_id: 'comp-live',
      project_id: 'proj-live',
      agent_id: 'agent-qa',
      event: 'agent:alert',
      message: 'QA needs review',
      timestamp: new Date(fakeNow).toISOString(),
    });
    fakeNow += 350;
    const alertReply = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-owner-2',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(alertReply, true);
    assert.equal(broadcasts[broadcasts.length - 1]?.payload.event, 'agent:alert');
    assert.equal(broadcasts[broadcasts.length - 1]?.payload.agent_id, 'agent-qa');

    // 7. task:done clears snapshot -> subsequent state:request produces NO broadcast
    fakeNow += 400;
    await hybrid.broadcastAgentEvent({
      company_id: 'comp-live',
      project_id: 'proj-live',
      agent_id: 'worker-1',
      event: 'task:done',
      message: 'Done',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(hybrid.getActiveSnapshot('comp-live'), null);
    const afterDoneReply = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-after-done',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(afterDoneReply, false);

    // 8. Stale snapshot (> 15 min old) auto-expires and is never re-broadcast
    await hybrid.broadcastAgentEvent({
      company_id: 'comp-live',
      project_id: 'proj-stale-snap',
      agent_id: 'agent-be',
      event: 'agent:working',
      message: 'Running backend_dev',
      timestamp: new Date(fakeNow).toISOString(),
    });
    fakeNow += 16 * 60 * 1_000;
    const staleReply = await hybrid.handleStateRequest({
      company_id: 'comp-live',
      requester_id: 'tab-late',
      timestamp: new Date(fakeNow).toISOString(),
    });
    assert.equal(staleReply, false);
    assert.equal(hybrid.getActiveSnapshot('comp-live'), null);
  });

  it('Orchestrator clears active snapshot on user pause and project failure so state:request never returns stale working state', async () => {
    const company: Company = {
      id: 'comp-clear-snap',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'pm_ba', position: { x: 0, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
        ],
        edges: [],
      },
    };

    const projectState: Project = {
      id: 'proj-fail-snap',
      company_id: company.id,
      worker_id: null,
      slug: 'fail-snap-app',
      title: 'Fail Snap App',
      prompt: 'Throw error mid-step',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const broadcasts: AgentRealtimeBroadcastPayload[] = [];
    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage() {
          return;
        },
        async broadcastEvent(_ch, payload) {
          broadcasts.push(payload);
        },
      },
    });

    const processManager = createMockProcessManager([]);
    const pauseController = new PauseController({
      workerId: 'worker-test',
      processManager,
      store: {
        async markProjectPaused() {
          projectState.status = 'paused';
        },
        async subscribe() {
          return async () => undefined;
        },
      },
      onPauseRequested: (projectId) => {
        hybridContext.clearActiveSnapshotByProject(projectId);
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

    let snapshotSeenDuringStep: string | null = null;
    orchestrator.registerAgentHandler('pm_ba', {
      async execute() {
        snapshotSeenDuringStep = hybridContext.getActiveSnapshot(company.id)?.payload.agent_id ?? null;
        throw new Error('Simulated unhandled crash');
      },
    });

    await orchestrator.processNextQueuedProject();

    // Snapshot WAS active during step execution
    assert.equal(snapshotSeenDuringStep, 'pm_ba');
    // Snapshot MUST be cleared after failure, and agent:idle broadcast sent
    assert.equal(projectState.status, 'failed');
    assert.equal(hybridContext.getActiveSnapshot(company.id), null);
    assert.ok(broadcasts.some((evt) => evt.event === 'agent:idle' && evt.agent_id === 'pm_ba'));
  });

  it('Orchestrator aborts in-flight LLM call on Pause and immediately runs a newly submitted Revision without overwriting DB back to paused', async () => {
    const company: Company = {
      id: 'comp-pause-rev',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
          { id: 'pm_ba', position: { x: 100, y: 0 }, data: { role_key: 'pm_ba', label: 'PM' } },
        ],
        edges: [{ id: 'e1', source: 'ceo_manager', target: 'pm_ba' }],
      },
    };

    const projectState: Project = {
      id: 'proj-pause-rev',
      company_id: company.id,
      worker_id: null,
      slug: 'pause-rev-app',
      title: 'Pause Revision App',
      prompt: 'Old first prompt',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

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

    const processManager = createMockProcessManager([]);
    let orchestratorRef: Orchestrator | null = null;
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
      onResumeRequested: () => {
        orchestratorRef?.triggerPoll();
      },
    });

    // Mock fetch that hangs until signal aborts on first call (simulating slow LLM), then succeeds
    let fetchCallCount = 0;
    let firstCallStartedResolve: (() => void) | null = null;
    const firstCallStarted = new Promise<void>((resolve) => {
      firstCallStartedResolve = resolve;
    });

    const slowAbortableRouter = new ModelRouter({
      geminiApiKey: 'test-key',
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
      fetchFn: (async (_url, init) => {
        fetchCallCount += 1;
        if (fetchCallCount === 1) {
          firstCallStartedResolve?.();
          return new Promise<Response>((_resolve, reject) => {
            const sig = init?.signal;
            if (sig?.aborted) {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
              return;
            }
            sig?.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Revision completed cleanly.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: slowAbortableRouter,
      processManager,
      pollIntervalMs: 60_000,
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
    orchestratorRef = orchestrator;

    const promptsExecuted: Array<{ node: string; prompt: string }> = [];
    const trackingHandler: AgentStepHandler = {
      async execute(ctx) {
        promptsExecuted.push({ node: ctx.node.id, prompt: ctx.project.prompt });
        await ctx.modelRouter.complete({
          primaryModel: 'gemini-flash',
          messages: [{ role: 'user', content: ctx.project.prompt }],
        });
        return { decision: 'next', summary: `${ctx.node.id} done` };
      },
    };
    orchestrator.registerAgentHandler('ceo_manager', trackingHandler);
    orchestrator.registerAgentHandler('pm_ba', trackingHandler);

    await orchestrator.start();

    // Wait until Run #1 is mid-flight inside the hanging LLM fetch
    await firstCallStarted;

    // 1. User clicks Pause while Run #1 is mid-LLM-call
    await pauseController.requestPause(projectState.id, 'PAUSED_VIA_REALTIME_BROADCAST');

    // 2. User immediately submits a new Revision prompt (sets status='queued', current_node_id=null)
    projectState.prompt = 'Brand new revision prompt';
    projectState.status = 'queued';
    projectState.current_node_id = null;
    projectState.retry_count = 0;
    pauseController.handleResume(projectState.id);

    // 3. Wait up to 3s for Run #2 to auto-claim and complete the new revision without manual Resume!
    const getStatus = () => projectState.status;
    const deadline = Date.now() + 3_000;
    while (getStatus() !== 'done' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    await orchestrator.stop();

    assert.equal(getStatus(), 'done');
    assert.deepEqual(promptsExecuted, [
      { node: 'ceo_manager', prompt: 'Old first prompt' },
      { node: 'ceo_manager', prompt: 'Brand new revision prompt' },
      { node: 'pm_ba', prompt: 'Brand new revision prompt' },
    ]);
  });

  it('ignores delayed queued DB updates and resume broadcasts once the newly queued revision run has already claimed running', async () => {
    const company: Company = {
      id: 'comp-stale-resume',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
          { id: 'devops_release', position: { x: 100, y: 0 }, data: { role_key: 'devops_release', label: 'DevOps' } },
        ],
        edges: [{ id: 'e-1', source: 'ceo_manager', target: 'devops_release' }],
      },
    };

    const projectState: Project = {
      id: 'proj-stale-resume',
      company_id: company.id,
      worker_id: null,
      slug: 'love-mook',
      title: 'Love Mook',
      prompt: 'Follow-up revision after done',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
      github_repo_mode: null,
      github_target_repo: null,
    };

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
    const processManager = createMockProcessManager([]);
    let orchestratorRef: Orchestrator | null = null;

    const pauseController = new PauseController({
      workerId: 'worker-stale-test',
      processManager,
      onResumeRequested: () => {
        orchestratorRef?.triggerPoll();
      },
      store: {
        async markProjectPaused() {
          projectState.status = 'paused';
        },
        async isProjectQueued() {
          return projectState.status === 'queued';
        },
        async subscribe() {
          return async () => undefined;
        },
      },
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-stale-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createMockModelRouter(),
      processManager,
      pollIntervalMs: 60_000,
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
        async requeueIfStillRunningByWorker(projectId, workerId) {
          if (
            projectState.id === projectId &&
            projectState.status === 'running' &&
            projectState.worker_id === workerId
          ) {
            projectState.status = 'queued';
            return true;
          }
          return false;
        },
      },
    });
    orchestratorRef = orchestrator;

    let releaseFirstStep!: () => void;
    const firstStepEntered = new Promise<void>((resolve) => {
      const original = orchestrator.registerAgentHandler.bind(orchestrator);
      original('ceo_manager', {
        async execute(ctx) {
          resolve();
          await new Promise<void>((done) => {
            releaseFirstStep = done;
          });
          assert.equal(ctx.abortSignal.aborted, false);
          return { decision: 'next', summary: 'CEO routed' };
        },
      });
    });

    orchestrator.registerAgentHandler('devops_release', {
      async execute() {
        return { decision: 'done', projectStatusUpdate: 'done', summary: 'Released cleanly' };
      },
    });

    await orchestrator.start();
    await firstStepEntered;

    // Delayed queued DB update + delayed resume broadcast arrive AFTER Run #2 already claimed 'running'
    pauseController.handleProjectStatusChange(projectState.id, 'queued');
    pauseController.handleWorkerControlEvent({
      company_id: company.id,
      project_id: projectState.id,
      command: 'resume',
      timestamp: new Date().toISOString(),
    });

    await new Promise((r) => setTimeout(r, 40));
    releaseFirstStep();

    const deadline = Date.now() + 2_000;
    while (projectState.status !== 'done' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    await orchestrator.stop();
    assert.equal(projectState.status, 'done');
  });

  it('Orchestrator self-heals via requeueIfStillRunningByWorker if a claimed running run is ever aborted without a queued replacement', async () => {
    const company: Company = {
      id: 'comp-orphan-heal',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager', label: 'CEO' } },
        ],
        edges: [],
      },
    };

    const projectState: Project = {
      id: 'proj-orphan-heal',
      company_id: company.id,
      worker_id: null,
      slug: 'orphan-heal',
      title: 'Orphan Heal',
      prompt: 'Fix footer text',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
      github_repo_mode: null,
      github_target_repo: null,
    };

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
    const processManager = createMockProcessManager([]);
    let orchestratorRef: Orchestrator | null = null;

    // Store WITHOUT isProjectQueued forces legacy synchronous abort when handleResume fires,
    // verifying Orchestrator's requeueIfStillRunningByWorker prevents any permanent 'running' stall.
    const pauseController = new PauseController({
      workerId: 'worker-orphan-test',
      processManager,
      onResumeRequested: () => {
        orchestratorRef?.triggerPoll();
      },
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
      workerId: 'worker-orphan-test',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter: createMockModelRouter(),
      processManager,
      pollIntervalMs: 60_000,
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
        async requeueIfStillRunningByWorker(projectId, workerId) {
          if (
            projectState.id === projectId &&
            projectState.status === 'running' &&
            projectState.worker_id === workerId
          ) {
            projectState.status = 'queued';
            return true;
          }
          return false;
        },
      },
    });
    orchestratorRef = orchestrator;

    let attempts = 0;
    orchestrator.registerAgentHandler('ceo_manager', {
      async execute(ctx) {
        attempts += 1;
        if (attempts === 1) {
          // Simulate synchronous spurious supersede while DB row is still 'running'
          pauseController.handleResume(ctx.project.id);
        }
        return { decision: 'done', projectStatusUpdate: 'done', summary: 'Recovered and done' };
      },
    });

    await orchestrator.start();

    const deadline = Date.now() + 2_000;
    while (projectState.status !== 'done' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    await orchestrator.stop();
    assert.equal(attempts, 2);
    assert.equal(projectState.status, 'done');
  });

  it('upsertActiveOrderInBrief updates top banner across multiple revisions and preserves history even on substring repeats', () => {
    const rev1 = upsertActiveOrderInBrief(
      '# Love Mook\n\nInitial version prompt.\n',
      'Love Mook',
      'Add POH badge and footer note.',
      '2026-11-30T00:01:00.000Z',
    );
    assert.ok(rev1.includes('## Active Owner Order (Current Revision)\nAdd POH badge and footer note.'));
    assert.ok(rev1.includes('Initial version prompt.'));
    assert.ok(rev1.includes('## Revision Request (2026-11-30T00:01:00.000Z)'));

    // Second revision is a strict substring ("POH badge") of rev1; must STILL replace active banner and append rev2
    const rev2 = upsertActiveOrderInBrief(
      rev1,
      'Love Mook',
      'POH badge',
      '2026-11-30T00:02:00.000Z',
    );
    assert.ok(rev2.includes('## Active Owner Order (Current Revision)\nPOH badge\n\n---'));
    assert.ok(!rev2.includes('## Active Owner Order (Current Revision)\nAdd POH badge and footer note.'));
    assert.ok(rev2.includes('Initial version prompt.'));
    assert.ok(rev2.includes('## Revision Request (2026-11-30T00:01:00.000Z)'));
    assert.ok(rev2.includes('## Revision Request (2026-11-30T00:02:00.000Z)\n\nPOH badge'));

    // Re-submitting identical last revision does not duplicate the last ## Revision Request block
    const rev2Repeat = upsertActiveOrderInBrief(
      rev2,
      'Love Mook',
      'POH badge',
      '2026-11-30T00:03:00.000Z',
    );
    assert.ok(!rev2Repeat.includes('2026-11-30T00:03:00.000Z'));
  });

  it('HybridContextService.readRelevantMarkdown keeps head active order and tail newest revision under maxCharsPerFile truncation', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'brief-head-tail-test',
    });
    await sandbox.ensureProjectDir();

    const longMiddle = Array.from({ length: 40 }, (_, i) => `- Historical task line ${i + 1} `.repeat(3)).join('\n');
    const fullBrief = [
      '# Long Project',
      '',
      '## Active Owner Order (Current Revision)',
      'FINAL_LATEST_ORDER_TOKEN: Update hero CTA and add POH box.',
      '',
      '---',
      '',
      longMiddle,
      '',
      '## Revision Request (2026-11-30T00:10:00.000Z)',
      '',
      'TAIL_NEWEST_REVISION_TOKEN: Update hero CTA and add POH box.',
    ].join('\n');
    await sandbox.writeMarkdown('BRIEF.md', fullBrief);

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

    const docs = await hybridContext.readRelevantMarkdown(sandbox, ['BRIEF.md'], 650);
    const truncated = docs['BRIEF.md'] ?? '';
    assert.ok(truncated.length <= 650);
    assert.ok(truncated.includes('FINAL_LATEST_ORDER_TOKEN'));
    assert.ok(truncated.includes('TAIL_NEWEST_REVISION_TOKEN'));
    assert.ok(truncated.includes('...[older middle truncated]...'));
  });

  it('Step 6.14: Orchestrator enforces sandbox.forRole ownership, never skips backend_dev on initial build, and skips backend_dev -> qa_engineer on visual UI-only retry', async () => {
    const company: Company = {
      id: 'comp-routing-614',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev', label: 'FE' } },
          { id: 'backend_dev', position: { x: 100, y: 0 }, data: { role_key: 'backend_dev', label: 'BE' } },
          { id: 'qa_engineer', position: { x: 200, y: 0 }, data: { role_key: 'qa_engineer', label: 'QA' } },
          { id: 'visual_reviewer', position: { x: 300, y: 0 }, data: { role_key: 'visual_reviewer', label: 'Vis' } },
          { id: 'devops_release', position: { x: 400, y: 0 }, data: { role_key: 'devops_release', label: 'Ops' } },
        ],
        edges: [
          { id: 'e1', source: 'frontend_dev', target: 'backend_dev' },
          { id: 'e2', source: 'backend_dev', target: 'qa_engineer' },
          { id: 'e3', source: 'qa_engineer', target: 'visual_reviewer' },
          { id: 'e4', source: 'visual_reviewer', target: 'devops_release' },
          { id: 'e-vis-retry', source: 'visual_reviewer', target: 'frontend_dev', data: { kind: 'retry' } },
        ],
      },
    };

    const projectState: Project = {
      id: 'proj-routing-614',
      company_id: company.id,
      worker_id: null,
      slug: 'routing-614-app',
      title: 'Routing 614 App',
      prompt: 'Build pocket ledger app',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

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

    const processManager = createMockProcessManager([]);
    const pauseController = new PauseController({
      workerId: 'worker-test',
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

    const executedRoles: string[] = [];
    let backendOwnershipBlocked = false;
    let visualPassCount = 0;

    orchestrator.registerAgentHandler('frontend_dev', {
      async execute(ctx) {
        executedRoles.push(ctx.roleKey);
        await ctx.sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1 id="t">App</h1></body></html>');
        await ctx.sandbox.writeFile('public/styles.css', 'body { margin: 0; color: #f4f4f5; background: #09090b; padding: 16px; }\n');
        return {
          decision: 'next',
          summary: 'Updated UI layout CSS.',
          touchedFiles: ['public/index.html', 'public/styles.css'],
        };
      },
    });

    orchestrator.registerAgentHandler('backend_dev', {
      async execute(ctx) {
        executedRoles.push(ctx.roleKey);
        try {
          await ctx.sandbox.writeFile('public/styles.css', '/* should be denied */');
        } catch (err: unknown) {
          if (err instanceof Error && err.message.includes('FILE_OWNERSHIP_DENIED')) {
            backendOwnershipBlocked = true;
          }
        }
        await ctx.sandbox.writeFile('server.mjs', 'export function createAppServer() { return null; }\n');
        return {
          decision: 'next',
          summary: 'Created server.mjs',
          touchedFiles: ['server.mjs'],
        };
      },
    });

    orchestrator.registerAgentHandler('qa_engineer', {
      async execute(ctx) {
        executedRoles.push(ctx.roleKey);
        return { decision: 'next', summary: 'QA passed' };
      },
    });

    orchestrator.registerAgentHandler('visual_reviewer', {
      async execute(ctx) {
        executedRoles.push(ctx.roleKey);
        visualPassCount += 1;
        if (visualPassCount === 1) {
          return {
            decision: 'retry',
            retryTargetNodeId: 'frontend_dev',
            summary: 'Horizontal overflow on 390px',
          };
        }
        return { decision: 'next', summary: 'Visual check passed' };
      },
    });

    orchestrator.registerAgentHandler('devops_release', {
      async execute(ctx) {
        executedRoles.push(ctx.roleKey);
        return { decision: 'done', summary: 'Released cleanly', projectStatusUpdate: 'done' };
      },
    });

    await orchestrator.processNextQueuedProject();

    assert.equal(backendOwnershipBlocked, true);
    assert.deepEqual(executedRoles, [
      'frontend_dev',
      'backend_dev',
      'qa_engineer',
      'visual_reviewer',
      'frontend_dev',
      'qa_engineer',
      'visual_reviewer',
      'devops_release',
    ]);
    assert.equal(projectState.status, 'done');
  });

  it('Step 6.15: Orchestrator calls recordCleanProjectRun on clean completion to advance unhit cleanRunsSinceLastHit while preserving hit lessons', async () => {
    const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-clean-run-orch-'));
    try {
      const { loadCompanyLessons, recordLessons, resolveMemoryRootDir } = await import(
        '../../memory/memory-store.js'
      );
      const memoryRootDir = resolveMemoryRootDir(isolatedRoot);
      await recordLessons({
        memoryRootDir,
        companySlug: 'software-house',
        drafts: [
          {
            roleKey: 'frontend_dev',
            category: 'layout',
            rule: 'Prevent horizontal overflow across 390px cards cleanly.',
            fingerprint: 'layout:unhit-rule',
            stackTags: ['static-html'],
            keywords: ['overflow', '390px'],
          },
          {
            roleKey: 'backend_dev',
            category: 'export',
            rule: 'Always export createAppServer cleanly from server entry.',
            fingerprint: 'export:hit-in-run',
            stackTags: ['node-esm'],
            keywords: ['createappserver'],
          },
        ],
        nowIso: '2026-11-30T10:00:00.000Z',
      });

      const company: Company = {
        id: 'comp-clean-615',
        slug: 'software-house',
        name: 'Poh Software House',
        domain_type: 'software_house',
        workflow_graph: {
          nodes: [
            { id: 'backend_dev', position: { x: 0, y: 0 }, data: { role_key: 'backend_dev', label: 'BE' } },
            { id: 'devops_release', position: { x: 100, y: 0 }, data: { role_key: 'devops_release', label: 'Ops' } },
          ],
          edges: [{ id: 'e1', source: 'backend_dev', target: 'devops_release' }],
        },
      };

      const projectState: Project = {
        id: 'proj-clean-615',
        company_id: company.id,
        worker_id: null,
        slug: 'clean-615-app',
        title: 'Clean 615 App',
        prompt: 'Build clean app',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      };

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
      const processManager = createMockProcessManager([]);
      const pauseController = new PauseController({
        workerId: 'worker-test',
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
        workerId: 'worker-test',
        workspaceRoot: isolatedRoot,
        memoryRootDir,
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

      orchestrator.registerAgentHandler('backend_dev', {
        async execute() {
          return {
            decision: 'next',
            summary: 'Fixed export during self-check.',
            recordedLessonFingerprints: ['export:hit-in-run'],
          };
        },
      });
      orchestrator.registerAgentHandler('devops_release', {
        async execute() {
          return { decision: 'done', summary: 'Released cleanly', projectStatusUpdate: 'done' };
        },
      });

      await orchestrator.processNextQueuedProject();
      assert.equal(projectState.status, 'done');

      const afterStore = await loadCompanyLessons({ memoryRootDir, companySlug: 'software-house' });
      const feLesson = afterStore.lessons.find((l) => l.fingerprint === 'layout:unhit-rule');
      const beLesson = afterStore.lessons.find((l) => l.fingerprint === 'export:hit-in-run');
      assert.equal(feLesson?.cleanRunsSinceLastHit, 1);
      assert.equal(beLesson?.cleanRunsSinceLastHit, 0);
    } finally {
      await rm(isolatedRoot, { recursive: true, force: true });
    }
  });

  it('Step 6.16: Orchestrator injects Golden Example on normal step, suppresses on retry, records verified DPO on QA pass, and writes Golden+SFT on done without leaking secrets', async () => {
    const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-learning-data-orch-'));
    try {
      const { readFile } = await import('node:fs/promises');
      const { existsSync } = await import('node:fs');
      const { resolveMemoryRootDir } = await import('../../memory/memory-store.js');
      const { buildGoldenExampleDraft, loadCompanyGoldenExamples, recordGoldenExamples } =
        await import('../../memory/golden-examples.js');
      const { DPO_DATASET_FILENAME, SFT_DATASET_FILENAME, resolveDatasetFilePath } =
        await import('../../memory/dataset-collector.js');

      const memoryRootDir = resolveMemoryRootDir(isolatedRoot);

      // Seed one verified Golden Example so first frontend_dev run retrieves it
      const seededDraft = buildGoldenExampleDraft({
        roleKey: 'frontend_dev',
        projectTitle: 'Pocket Ledger',
        projectPrompt: 'Build responsive Ledger cards using dark theme tokens.',
        stepSummary: 'Rendered public/index.html cards with box-sizing border-box and clean flexbox.',
        stackTags: ['static-html'],
        filesTouched: ['public/index.html', 'public/styles.css'],
        firstPassWin: true,
      })!;
      await recordGoldenExamples({
        memoryRootDir,
        companySlug: 'software-house',
        drafts: [seededDraft],
      });

      const company: Company = {
        id: 'comp-learn-616',
        slug: 'software-house',
        name: 'Poh Software House',
        domain_type: 'software_house',
        workflow_graph: {
          nodes: [
            { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev', label: 'FE' } },
            { id: 'qa_engineer', position: { x: 100, y: 0 }, data: { role_key: 'qa_engineer', label: 'QA' } },
            { id: 'devops_release', position: { x: 200, y: 0 }, data: { role_key: 'devops_release', label: 'Ops' } },
          ],
          edges: [
            { id: 'e1', source: 'frontend_dev', target: 'qa_engineer' },
            { id: 'e2', source: 'qa_engineer', target: 'devops_release' },
            { id: 'e-qa-retry', source: 'qa_engineer', target: 'frontend_dev', data: { kind: 'retry' } },
          ],
        },
      };

      const projectState: Project = {
        id: 'proj-learn-616',
        company_id: company.id,
        worker_id: null,
        slug: 'ledger-ui',
        title: 'Ledger UI',
        prompt: 'Build dark responsive Ledger dashboard contacting http://127.0.0.1:4100/api/items',
        status: 'queued',
        current_node_id: null,
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      };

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
      const processManager = createMockProcessManager([]);
      const pauseController = new PauseController({
        workerId: 'worker-test',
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

      let llmCallCount = 0;
      const modelRouter = new ModelRouter({
        rateLimiter: new RateLimiter({
          providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
        }),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          listLocalModels: async () => [],
        }),
        geminiApiKey: 'AIzaSyFakeTestKey1234567890ABCDEFG',
        fetchFn: async () => {
          llmCallCount += 1;
          const payloadText =
            llmCallCount === 1
              ? '{"summary":"Broken attempt with unguarded DOM lookup causing TypeError on null.","files":[{"path":"public/app.js"}]}'
              : llmCallCount === 2
                ? '{"summary":"Fixed null guard if (el) on DOM lookup and synchronized index.html cleanly.","files":[{"path":"public/app.js"},{"path":"public/index.html"}]}'
                : '{"summary":"Released verified Ledger UI build cleanly after passing QA checks with full summary text."}';
          return new Response(
            JSON.stringify({
              choices: [{ index: 0, message: { role: 'assistant', content: payloadText } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        },
      });

      const orchestrator = new Orchestrator({
        workerId: 'worker-test',
        workspaceRoot: isolatedRoot,
        memoryRootDir,
        hybridContext,
        pauseController,
        modelRouter,
        processManager,
        datasetCollectionEnabled: true,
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

      const observedGoldenByFeStep: Array<string | undefined> = [];
      let qaAttempts = 0;

      orchestrator.registerAgentHandler('frontend_dev', {
        async execute(ctx) {
          observedGoldenByFeStep.push(ctx.goldenExample);
          await ctx.sandbox.writeFile(
            'public/index.html',
            '<!doctype html><html><body><h1 id="title">Ledger</h1></body></html>',
          );
          const completion = await ctx.modelRouter.complete({
            primaryModel: 'gemini-flash',
            messages: [
              { role: 'system', content: 'You are Frontend Dev responsible for clean responsive UI assets.' },
              {
                role: 'user',
                content: `Implement Ledger UI at D:\\poh-company\\ledger-ui using key AIzaSyFakeTestKey1234567890ABCDEFG. ${ctx.retryDecision?.focusedRetryPrompt ?? 'Initial pass.'}`,
              },
            ],
            jsonMode: true,
          });
          return {
            decision: 'next',
            summary: completion.content,
            touchedFiles: ['public/index.html', 'public/app.js'],
          };
        },
      });

      orchestrator.registerAgentHandler('qa_engineer', {
        async execute() {
          qaAttempts += 1;
          if (qaAttempts === 1) {
            return {
              decision: 'retry',
              retryTargetNodeId: 'frontend_dev',
              summary: 'Cannot set properties of null in public/app.js',
            };
          }
          return { decision: 'next', summary: 'QA passed all checks' };
        },
      });

      orchestrator.registerAgentHandler('devops_release', {
        async execute(ctx) {
          const completion = await ctx.modelRouter.complete({
            primaryModel: 'gemini-flash',
            messages: [
              { role: 'system', content: 'You are DevOps Release Engineer generating concise PR release notes.' },
              { role: 'user', content: 'Prepare release summary for Ledger UI verified cleanly by QA Engineer.' },
            ],
            jsonMode: true,
          });
          return {
            decision: 'done',
            summary: completion.content,
            projectStatusUpdate: 'done',
          };
        },
      });

      await orchestrator.processNextQueuedProject();
      assert.equal(projectState.status, 'done');

      // Normal first step MUST receive Golden Example; retry step MUST suppress it!
      assert.ok(observedGoldenByFeStep[0]?.includes('Golden Reference Example'));
      assert.equal(observedGoldenByFeStep[1], undefined);

      // Verified DPO pair recorded cleanly without leaking secret or path
      const dpoPath = resolveDatasetFilePath(memoryRootDir, 'software-house', DPO_DATASET_FILENAME);
      assert.equal(existsSync(dpoPath), true);
      const dpoRaw = await readFile(dpoPath, 'utf8');
      assert.equal(dpoRaw.includes('AIzaSy'), false);
      assert.equal(dpoRaw.includes('D:\\poh-company'), false);
      const dpoParsed = JSON.parse(dpoRaw.trim()) as {
        rejected: string;
        chosen: string;
        metadata: { resolvedBy: string };
      };
      assert.ok(dpoParsed.rejected.includes('Broken attempt'));
      assert.ok(dpoParsed.chosen.includes('Fixed null guard'));
      assert.equal(dpoParsed.metadata.resolvedBy, 'qa_engineer');

      // SFT Winning Runs recorded & sanitized
      const sftPath = resolveDatasetFilePath(memoryRootDir, 'software-house', SFT_DATASET_FILENAME);
      assert.equal(existsSync(sftPath), true);
      const sftRaw = await readFile(sftPath, 'utf8');
      assert.equal(sftRaw.includes('AIzaSy'), false);
      assert.equal(sftRaw.includes('D:\\poh-company'), false);
      const sftLines = sftRaw.trim().split('\n');
      assert.equal(sftLines.length, 2);

      // Golden Examples updated cleanly on project completion
      const goldenStore = await loadCompanyGoldenExamples({
        memoryRootDir,
        companySlug: 'software-house',
      });
      assert.ok(goldenStore.examples.some((g) => g.taskSummary.includes('Ledger UI')));
    } finally {
      await rm(isolatedRoot, { recursive: true, force: true });
    }
  });
});
