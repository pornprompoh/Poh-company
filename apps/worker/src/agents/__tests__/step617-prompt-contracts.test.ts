import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  Agent,
  AgentToolKey,
  Company,
  Project,
  ProjectScreenshot,
} from '@poh-company/shared';
import sharp from 'sharp';
import { HybridContextService } from '../../engine/hybrid-context.js';
import type { AgentStepContext } from '../../engine/orchestrator.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import type { GitCommitLogEntry, GitManagerTool } from '../../tools/git-manager.tool.js';
import type { GithubPrTool } from '../../tools/github-pr.tool.js';
import {
  PlaywrightQaTool as PlaywrightQaToolImpl,
  type DomHealthSnapshot,
  type PlaywrightBrowserLike,
  type PlaywrightQaTool,
} from '../../tools/playwright-qa.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  StorageCleanerTool,
  type InsertScreenshotRecordInput,
  type StorageCleanerStore,
} from '../../tools/storage-cleaner.tool.js';
import { TerminalWhitelistTool } from '../../tools/terminal-whitelist.tool.js';
import { ArchitectAgent } from '../architect.agent.js';
import { BackendDevAgent } from '../backend-dev.agent.js';
import { parsePrerequisiteBlockedStatus } from '../blocked-gate.js';
import { CeoManagerAgent, parseCeoManagerDecision } from '../ceo-manager.agent.js';
import { DevOpsReleaseAgent } from '../devops-release.agent.js';
import { FrontendDevAgent } from '../frontend-dev.agent.js';
import { PmBaAgent } from '../pm-ba.agent.js';
import {
  QaEngineerAgent,
  parseQaForensicVerdict,
} from '../qa-engineer.agent.js';
import { composeSpecialistSystemPrompt } from '../role-mastery.js';
import { UiDesignerAgent } from '../ui-designer.agent.js';
import {
  VisualReviewerAgent,
  parseVisualReviewerLlmVerdict,
} from '../visual-reviewer.agent.js';

function createOpenAiReply(content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-step617',
      choices: [{ index: 0, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function createScriptedRouter(reply: string): ModelRouter {
  return new ModelRouter({
    rateLimiter: new RateLimiter({
      providers: {
        gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
      },
    }),
    ollamaClient: new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      listLocalModels: async () => [],
    }),
    geminiApiKey: 'mock-gemini-key',
    groqApiKey: 'mock-groq-key',
    fetchFn: async () => createOpenAiReply(reply),
  });
}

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

const TEST_COMPANY: Company = {
  id: 'comp-617',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'ceo_manager', position: { x: 0, y: 0 }, data: { role_key: 'ceo_manager' } },
      { id: 'pm_ba', position: { x: 100, y: 0 }, data: { role_key: 'pm_ba' } },
      { id: 'architect', position: { x: 200, y: 0 }, data: { role_key: 'architect' } },
      { id: 'ui_designer', position: { x: 300, y: 0 }, data: { role_key: 'ui_designer' } },
      { id: 'frontend_dev', position: { x: 400, y: 0 }, data: { role_key: 'frontend_dev' } },
      { id: 'backend_dev', position: { x: 500, y: 0 }, data: { role_key: 'backend_dev' } },
      { id: 'qa_engineer', position: { x: 600, y: 0 }, data: { role_key: 'qa_engineer' } },
      { id: 'visual_reviewer', position: { x: 700, y: 0 }, data: { role_key: 'visual_reviewer' } },
      { id: 'devops_release', position: { x: 800, y: 0 }, data: { role_key: 'devops_release' } },
    ],
    edges: [
      { id: 'e-1', source: 'ceo_manager', target: 'pm_ba' },
      { id: 'e-2', source: 'pm_ba', target: 'architect' },
      { id: 'e-3', source: 'architect', target: 'ui_designer' },
      { id: 'e-4', source: 'ui_designer', target: 'frontend_dev' },
      { id: 'e-5', source: 'frontend_dev', target: 'backend_dev' },
      { id: 'e-6', source: 'backend_dev', target: 'qa_engineer' },
      { id: 'e-7', source: 'qa_engineer', target: 'visual_reviewer' },
      { id: 'e-8', source: 'visual_reviewer', target: 'devops_release' },
      { id: 'e-9', source: 'visual_reviewer', target: 'frontend_dev', data: { kind: 'retry' } },
    ],
  },
};

function makeAgent(roleKey: string, allowedTools: AgentToolKey[]): Agent {
  return {
    id: `agent-${roleKey}`,
    role_key: roleKey,
    name: roleKey,
    system_prompt: `# Role\nSingle duty: ${roleKey}.`,
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: allowedTools,
    sprite_config: {},
  };
}

function makeProject(slug: string, roleKey: string, retryCount = 0): Project {
  return {
    id: `proj-${slug}`,
    company_id: TEST_COMPANY.id,
    worker_id: 'worker-1',
    slug,
    title: `Project ${slug}`,
    prompt: 'Build Pocket Notes app',
    status: 'running',
    current_node_id: roleKey,
    retry_count: retryCount,
    branch_name: null,
    pr_url: null,
    local_port: null,
  };
}

describe('Phase 6 Step 6.17 — System Prompt Schemas, BLOCKED Gates & Safe Fallbacks', () => {
  let tempWorkspaceRoot: string;

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-step617-'));
  });

  after(async () => {
    await rm(tempWorkspaceRoot, { recursive: true, force: true });
  });

  it('parseCeoManagerDecision supports PROCEED, REROUTE, ESCALATE, COMPLETE, BLOCKED, legacy JSON, and malformed fallback', () => {
    const nodeIds = TEST_COMPANY.workflow_graph.nodes.map((n) => n.id);

    const proceed = parseCeoManagerDecision(
      JSON.stringify({
        decision: 'PROCEED',
        project_type: 'static_web',
        loop_round: 1,
        max_loops: 5,
        target_role: 'pm_ba',
        missing_prerequisites: [],
        evidence: 'Owner request verified cleanly.',
        root_cause: null,
        handoff_directive: 'Create SPEC.md and TASKS.md for Pocket Notes.',
        definition_of_done: ['SPEC.md exists', 'TASKS.md lists all 9 roles'],
      }),
      nodeIds,
    );
    assert.equal(proceed.schemaDecision, 'PROCEED');
    assert.equal(proceed.action, 'route_next');
    assert.equal(proceed.targetRole, 'pm_ba');
    assert.equal(proceed.projectType, 'static_web');
    assert.equal(proceed.definitionOfDone.length, 2);

    const reroute = parseCeoManagerDecision(
      JSON.stringify({
        decision: 'REROUTE',
        project_type: 'fullstack_sql',
        loop_round: 2,
        max_loops: 5,
        target_role: 'backend_dev',
        missing_prerequisites: [],
        evidence: 'GET / returned 404 while GET /api/health returned 200.',
        root_cause: 'Static handler points to wrong folder.',
        handoff_directive: 'Serve public/index.html on GET / and keep node --test passing.',
        definition_of_done: ['GET / returns HTTP 200'],
      }),
      nodeIds,
    );
    assert.equal(reroute.schemaDecision, 'REROUTE');
    assert.equal(reroute.action, 'retry');
    assert.equal(reroute.targetRole, 'backend_dev');

    const escalate = parseCeoManagerDecision(
      JSON.stringify({
        decision: 'ESCALATE',
        project_type: 'fullstack_sql',
        loop_round: 5,
        max_loops: 5,
        target_role: 'owner',
        missing_prerequisites: [],
        evidence: '5 retry rounds failed on database connection.',
        root_cause: 'Missing runtime configuration.',
        handoff_directive: 'Confirm database configuration with Owner.',
        definition_of_done: [],
      }),
      nodeIds,
    );
    assert.equal(escalate.schemaDecision, 'ESCALATE');
    assert.equal(escalate.action, 'pause');

    const blockedInternal = parseCeoManagerDecision(
      JSON.stringify({
        decision: 'BLOCKED',
        project_type: 'fullstack_sql',
        loop_round: 1,
        max_loops: 5,
        target_role: 'qa_engineer',
        missing_prerequisites: ['QA_REPORT.md'],
        evidence: 'Missing QA_REPORT.md before triage.',
        root_cause: null,
        handoff_directive: 'Run QA 3 gates first.',
        definition_of_done: ['QA_REPORT.md generated'],
      }),
      nodeIds,
    );
    assert.equal(blockedInternal.schemaDecision, 'BLOCKED');
    assert.equal(blockedInternal.action, 'route_next');
    assert.equal(blockedInternal.targetRole, 'qa_engineer');

    const blockedOwner = parseCeoManagerDecision(
      JSON.stringify({
        decision: 'BLOCKED',
        target_role: 'owner',
        missing_prerequisites: ['Product goal'],
        evidence: 'Prompt empty.',
      }),
      nodeIds,
    );
    assert.equal(blockedOwner.action, 'pause');

    const complete = parseCeoManagerDecision(
      JSON.stringify({ decision: 'COMPLETE', target_role: 'devops_release' }),
      nodeIds,
    );
    assert.equal(complete.schemaDecision, 'COMPLETE');
    assert.equal(complete.action, 'complete');

    const legacy = parseCeoManagerDecision(
      JSON.stringify({ action: 'route_next', nextNodeId: 'frontend_dev', summary: 'Legacy path' }),
      nodeIds,
    );
    assert.equal(legacy.action, 'route_next');
    assert.equal(legacy.targetRole, 'frontend_dev');

    const fallback = parseCeoManagerDecision('not valid json at all', nodeIds);
    assert.equal(fallback.action, 'route_next');
    assert.equal(fallback.targetRole, undefined);
  });

  it('CeoManagerAgent executes PROCEED, ESCALATE, COMPLETE, and internal BLOCKED triage cleanly', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'ceo-617-exec',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('SPEC.md', '# Spec\nExisting spec.\n');

    const node = TEST_COMPANY.workflow_graph.nodes[0]!;
    const agent = makeAgent('ceo_manager', ['route_next', 'update_status']);
    const ceo = new CeoManagerAgent();

    // 1. Internal BLOCKED -> qa_engineer (allowed because SPEC.md exists and missing_prerequisites is populated)
    const blockedTriageResult = await ceo.execute({
      project: makeProject('ceo-617-exec', 'ceo_manager', 0),
      company: TEST_COMPANY,
      node,
      agent,
      roleKey: 'ceo_manager',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          decision: 'BLOCKED',
          project_type: 'fullstack_sql',
          loop_round: 1,
          max_loops: 5,
          target_role: 'qa_engineer',
          missing_prerequisites: ['QA_REPORT.md'],
          evidence: 'Missing QA_REPORT.md in workspace.',
          root_cause: null,
          handoff_directive: 'Run 3-gate QA verification and produce QA_REPORT.md.',
          definition_of_done: ['QA_REPORT.md has all 3 gate statuses'],
        }),
      ),
      processManager: new ProcessManagerTool(),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(blockedTriageResult.decision, 'next');
    assert.equal(blockedTriageResult.nextNodeId, 'qa_engineer');
    assert.ok(blockedTriageResult.markdownOutputs?.['HANDOFF.md']?.includes('QA_REPORT.md'));

    // 2. ESCALATE -> paused
    const escalateResult = await ceo.execute({
      project: makeProject('ceo-617-exec', 'ceo_manager', 1),
      company: TEST_COMPANY,
      node,
      agent,
      roleKey: 'ceo_manager',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          decision: 'ESCALATE',
          project_type: 'fullstack_sql',
          loop_round: 3,
          max_loops: 5,
          target_role: 'owner',
          missing_prerequisites: [],
          evidence: 'Loop guardrail exhausted on recurring error.',
          root_cause: 'Unresolved external requirement.',
          handoff_directive: 'Escalate to Owner.',
          definition_of_done: [],
        }),
      ),
      processManager: new ProcessManagerTool(),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(escalateResult.decision, 'pause');
    assert.equal(escalateResult.projectStatusUpdate, 'paused');
  });

  it('parsePrerequisiteBlockedStatus handles Markdown & JSON BLOCKED payloads without false-positives on normal docs', () => {
    const mdBlocked = parsePrerequisiteBlockedStatus(
      [
        '- `STATUS: BLOCKED`',
        '- `MISSING_PREREQUISITES:` [`SPEC.md`, `DESIGN.md`]',
        '- `REQUIRED_UPSTREAM_ROLE:` `pm_ba`',
        '- `REASON:` SPEC.md is missing from workspace.',
      ].join('\n'),
      null,
    );
    assert.ok(mdBlocked !== null);
    assert.deepEqual(mdBlocked.missingPrerequisites, ['SPEC.md', 'DESIGN.md']);
    assert.equal(mdBlocked.requiredUpstreamRole, 'pm_ba');
    assert.ok(mdBlocked.reason.includes('SPEC.md is missing'));

    const validSpecWithProseMention = {
      specMarkdown: '# State Machine\n- STATUS: BLOCKED can occur on invalid auth.',
      tasksMarkdown: '# Tasks',
      summary: 'Done',
    };
    const notBlocked = parsePrerequisiteBlockedStatus(
      JSON.stringify(validSpecWithProseMention),
      validSpecWithProseMention,
    );
    assert.equal(notBlocked, null);
  });

  it('PM/BA, Architect, UI Designer, Dev agents, and DevOps honour STATUS: BLOCKED prerequisite gates safely', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'blocked-gates-check',
    });
    await sandbox.ensureProjectDir();

    const hybridContext = createHybridContext();
    const terminalWhitelist = new TerminalWhitelistTool(sandbox);
    const processManager = new ProcessManagerTool();

    const pmPause = await new PmBaAgent().execute({
      project: makeProject('blocked-gates-check', 'pm_ba'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[1]!,
      agent: makeAgent('pm_ba', ['read_file', 'write_md']),
      roleKey: 'pm_ba',
      stepIndex: 1,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [Product goal]\n- `REQUIRED_UPSTREAM_ROLE:` `owner`\n- `REASON:` Owner product goal is empty.',
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(pmPause.decision, 'pause');
    assert.equal(pmPause.projectStatusUpdate, 'paused');
    assert.equal(await sandbox.exists('SPEC.md'), false);

    const archRetry = await new ArchitectAgent().execute({
      project: makeProject('blocked-gates-check', 'architect'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: makeAgent('architect', ['read_file', 'write_md', 'write_sql']),
      roleKey: 'architect',
      stepIndex: 2,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [`SPEC.md`]\n- `REQUIRED_UPSTREAM_ROLE:` `pm_ba`\n- `REASON:` SPEC.md is missing.',
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(archRetry.decision, 'retry');
    assert.equal(archRetry.retryTargetNodeId, 'pm_ba');
    assert.equal(await sandbox.exists('ARCHITECTURE.md'), false);

    const uiRetry = await new UiDesignerAgent().execute({
      project: makeProject('blocked-gates-check', 'ui_designer'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[3]!,
      agent: makeAgent('ui_designer', ['read_file', 'write_md']),
      roleKey: 'ui_designer',
      stepIndex: 3,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [`SPEC.md`]\n- `REQUIRED_UPSTREAM_ROLE:` `pm_ba`\n- `REASON:` Missing screen list in SPEC.md.',
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(uiRetry.decision, 'retry');
    assert.equal(uiRetry.retryTargetNodeId, 'pm_ba');
    assert.equal(await sandbox.exists('DESIGN.md'), false);

    const feRetry = await new FrontendDevAgent().execute({
      project: makeProject('blocked-gates-check', 'frontend_dev'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[4]!,
      agent: makeAgent('frontend_dev', ['read_file', 'write_file', 'run_build']),
      roleKey: 'frontend_dev',
      stepIndex: 4,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [`DESIGN.md`]\n- `REQUIRED_UPSTREAM_ROLE:` `ui_designer`\n- `REASON:` DESIGN.md missing.',
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(feRetry.decision, 'retry');
    assert.equal(feRetry.retryTargetNodeId, 'ui_designer');

    const beRetry = await new BackendDevAgent().execute({
      project: makeProject('blocked-gates-check', 'backend_dev'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[5]!,
      agent: makeAgent('backend_dev', ['read_file', 'write_file', 'run_test']),
      roleKey: 'backend_dev',
      stepIndex: 5,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [`ARCHITECTURE.md`]\n- `REQUIRED_UPSTREAM_ROLE:` `architect`\n- `REASON:` ARCHITECTURE.md missing.',
      ),
      processManager,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(beRetry.decision, 'retry');
    assert.equal(beRetry.retryTargetNodeId, 'architect');

    // DevOps BLOCKED must return retry BEFORE calling GitHub push / PR API
    let githubPushOrPrCalled = 0;
    const mockGitManager = {
      async autoCommitStep() {
        return {
          branchName: 'feat/software-house-blocked-gates-check',
          committed: false,
          filesChanged: 0,
        };
      },
      async getCommitLog(): Promise<GitCommitLogEntry[]> {
        return [];
      },
    } as unknown as GitManagerTool;

    const mockGithubPr = {
      isConfigured: () => true,
      resolveOwner: async () => 'mock-owner',
      ensureRepositoryExists: async () => {
        githubPushOrPrCalled += 1;
        return {
          owner: 'mock-owner',
          repo: 'mock-repo',
          htmlUrl: '',
          cloneUrl: '',
          created: false,
          isPrivate: true,
        };
      },
      openOrUpdatePullRequest: async () => {
        githubPushOrPrCalled += 1;
        return { prNumber: 1, prUrl: '', branchName: 'feat/x', action: 'created' };
      },
    } as unknown as GithubPrTool;

    const devopsBlocked = await new DevOpsReleaseAgent().execute({
      project: makeProject('blocked-gates-check', 'devops_release'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[8]!,
      agent: makeAgent('devops_release', ['git_manager', 'github_pr']),
      roleKey: 'devops_release',
      stepIndex: 8,
      sandbox,
      terminalWhitelist,
      hybridContext,
      modelRouter: createScriptedRouter(
        '- `STATUS: BLOCKED`\n- `MISSING_PREREQUISITES:` [Visual Review PASS]\n- `REQUIRED_UPSTREAM_ROLE:` `visual_reviewer`\n- `REASON:` Visual Review did not PASS yet.',
      ),
      processManager,
      gitManagerTool: mockGitManager,
      githubPrTool: mockGithubPr,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(devopsBlocked.decision, 'retry');
    assert.equal(devopsBlocked.retryTargetNodeId, 'visual_reviewer');
    assert.equal(githubPushOrPrCalled, 0);
  });

  it('parseQaForensicVerdict & QaEngineerAgent handle PASS, FAIL, empty workspace BLOCKED, and malformed fallback', async () => {
    const passVerdict = parseQaForensicVerdict(
      JSON.stringify({
        verdict: 'PASS',
        missing_prerequisites: [],
        gates: {
          build: { status: 'PASS', evidence: 'Exit 0' },
          unit_api_tests: { status: 'PASS', evidence: '8/8 passed' },
          live_server_probe: {
            status: 'PASS',
            port: 4101,
            get_root_status: 200,
            get_health_status: 200,
            auto_killed: true,
            evidence: 'GET / = 200',
          },
        },
        workspace_html_paths: ['public/index.html'],
        failed_gate: null,
        target_role: null,
        root_cause: null,
        fix_instructions: [],
      }),
    );
    assert.equal(passVerdict.verdict, 'PASS');
    assert.equal(passVerdict.gates.live_server_probe.get_root_status, 200);

    const malformedQa = parseQaForensicVerdict('non json output');
    assert.equal(malformedQa.verdict, 'FAIL');
    assert.equal(malformedQa.target_role, 'ceo_manager');

    const emptySandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-empty-blocked',
    });
    await emptySandbox.ensureProjectDir();

    const emptyQaResult = await new QaEngineerAgent({ readyTimeoutMs: 500 }).execute({
      project: makeProject('qa-empty-blocked', 'qa_engineer'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[6]!,
      agent: makeAgent('qa_engineer', ['terminal_whitelist', 'process_manager']),
      roleKey: 'qa_engineer',
      stepIndex: 6,
      sandbox: emptySandbox,
      terminalWhitelist: new TerminalWhitelistTool(emptySandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager: new ProcessManagerTool(),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(emptyQaResult.decision, 'retry');
    const qaReport = await emptySandbox.readFile('QA_REPORT.md');
    assert.ok(qaReport.includes('"verdict": "BLOCKED"'));
  });

  it('parseVisualReviewerLlmVerdict & VisualReviewerAgent support Step 6.17 PASS/FAIL/BLOCKED and malformed fallback', async () => {
    const failParsed = parseVisualReviewerLlmVerdict(
      JSON.stringify({
        verdict: 'FAIL',
        audit_mode: 'vision_webp',
        missing_prerequisites: [],
        evidence: '390px horizontal overflow caused by .task-toolbar',
        viewports: {
          desktop_1440: { status: 'PASS', horizontal_overflow: false },
          mobile_390: { status: 'FAIL', horizontal_overflow: true },
        },
        console_errors: [],
        target_role: 'frontend_dev',
        blocking_issues: [
          {
            viewport: '390px',
            element: '.task-toolbar',
            symptom: 'Filter bar overflows 438px > 390px',
            exact_css_fix: 'flex-wrap: wrap; min-width: 0;',
          },
        ],
        non_blocking_notes: ['Add 4px spacing below subtitle'],
      }),
    );
    assert.equal(failParsed.schemaFormat, 'step617');
    assert.equal(failParsed.verdict, 'FAIL');
    assert.equal(failParsed.passed, false);
    assert.equal(failParsed.issues.length, 2);
    assert.equal(failParsed.issues[0]?.severity, 'high');
    assert.ok(failParsed.issues[0]?.suggestedFix.includes('flex-wrap: wrap'));
    assert.equal(failParsed.issues[1]?.severity, 'low');

    const malformed = parseVisualReviewerLlmVerdict('not json response');
    assert.equal(malformed.schemaFormat, 'fallback');
    assert.equal(malformed.passed, true);

    // End-to-end BLOCKED routing in VisualReviewerAgent -> qa_engineer
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'vis-blocked-test',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'public/index.html',
      '<!doctype html><html><body style="background:#0f172a;color:#f8fafc"><h1>App</h1></body></html>',
    );
    await sandbox.writeMarkdown('DESIGN.md', '# Design\n- Desktop: 1440px\n- Mobile: 390px\n');

    const tinyPng = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 15, g: 23, b: 42, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const browserLauncher = async (): Promise<PlaywrightBrowserLike> => ({
      async newContext({ viewport }) {
        return {
          async newPage() {
            return {
              on() {
                return;
              },
              async goto() {
                return null;
              },
              async evaluate<T>() {
                const snapshot: DomHealthSnapshot = {
                  hasVisibleContent: true,
                  hasHorizontalOverflow: false,
                  brokenImagesCount: 0,
                  interactiveElementsCount: 4,
                  title: 'App',
                  renderedHeight: viewport.height,
                };
                return snapshot as T;
              },
              async screenshot() {
                return tinyPng;
              },
            };
          },
          async close() {
            return;
          },
        };
      },
      async close() {
        return;
      },
    });
    const playwrightTool: PlaywrightQaTool = new PlaywrightQaToolImpl({ browserLauncher });
    const dbRows: ProjectScreenshot[] = [];
    let shotSeq = 0;
    const store: StorageCleanerStore = {
      async uploadWebp() {
        return;
      },
      async removeStorageFiles() {
        return;
      },
      async insertScreenshotRecord(input: InsertScreenshotRecordInput) {
        shotSeq += 1;
        const row: ProjectScreenshot = {
          id: `shot-${shotSeq}`,
          project_id: input.project_id,
          viewport: input.viewport,
          storage_path: input.storage_path,
          created_at: new Date().toISOString(),
          expires_at: input.expires_at,
        };
        dbRows.push(row);
        return row;
      },
      async listProjectScreenshotsDesc(projectId) {
        return dbRows.filter((r) => r.project_id === projectId);
      },
      async listExpiredScreenshots() {
        return [];
      },
      async listAllScreenshots() {
        return [...dbRows];
      },
      async deleteScreenshotRecords() {
        return;
      },
    };

    const blockedVisualRes = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project: makeProject('vis-blocked-test', 'visual_reviewer'),
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[7]!,
      agent: makeAgent('visual_reviewer', ['playwright_qa', 'upload_webp']),
      roleKey: 'visual_reviewer',
      stepIndex: 7,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(
        JSON.stringify({
          verdict: 'BLOCKED',
          audit_mode: 'vision_webp',
          missing_prerequisites: ['QA_REPORT.md runtime check'],
          evidence: 'Cannot validate interactive API rendering without QA check.',
          target_role: 'qa_engineer',
          blocking_issues: [],
          non_blocking_notes: [],
        }),
      ),
      processManager: new ProcessManagerTool(),
      playwrightQaTool: playwrightTool,
      storageCleanerTool: new StorageCleanerTool({ store }),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(blockedVisualRes.decision, 'retry');
    assert.equal(blockedVisualRes.retryTargetNodeId, 'qa_engineer');
    const visReport = await sandbox.readFile('VISUAL_REPORT.md');
    assert.ok(visReport.includes('**BLOCKED**'));
  });

  it('composeSpecialistSystemPrompt skips duplicating legacy mastery blocks for Step 6.17 verbatim prompts', () => {
    const composed = composeSpecialistSystemPrompt(
      'backend_dev',
      '# Role\nStaff Backend & API Systems Engineer. Single duty: backend only.\n# Prerequisite Gate (BLOCKED)',
    );
    assert.equal(composed.includes('GRANDMASTER ROLE DOCTRINE:'), false);
    assert.ok(composed.includes('Output Language Rule:'));
  });
});
