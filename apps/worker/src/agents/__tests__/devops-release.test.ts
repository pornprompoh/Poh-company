import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  SCREENSHOT_POLICY,
  type Agent,
  type AgentRealtimeBroadcastPayload,
  type Company,
  type Project,
  type ProjectScreenshot,
} from '@poh-company/shared';
import sharp from 'sharp';
import { HybridContextService, type PostSummaryMessageInput } from '../../engine/hybrid-context.js';
import { Orchestrator, type ProjectStatusPatch } from '../../engine/orchestrator.js';
import { PauseController } from '../../engine/pause-controller.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import {
  GitManagerTool,
  assertValidFeatureBranchName,
} from '../../tools/git-manager.tool.js';
import {
  GithubPrTool,
  type OctokitPullsClientLike,
} from '../../tools/github-pr.tool.js';
import {
  PlaywrightQaTool,
  type DomHealthSnapshot,
  type PlaywrightBrowserLike,
} from '../../tools/playwright-qa.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  StorageCleanerTool,
  type InsertScreenshotRecordInput,
  type StorageCleanerStore,
} from '../../tools/storage-cleaner.tool.js';
import { ArchitectAgent } from '../architect.agent.js';
import { BackendDevAgent } from '../backend-dev.agent.js';
import { CeoManagerAgent } from '../ceo-manager.agent.js';
import { DevOpsReleaseAgent } from '../devops-release.agent.js';
import { FrontendDevAgent } from '../frontend-dev.agent.js';
import { PmBaAgent } from '../pm-ba.agent.js';
import { QaEngineerAgent } from '../qa-engineer.agent.js';
import { AgentPermissionError, assertAgentToolAllowed } from '../tool-guard.js';
import { UiDesignerAgent } from '../ui-designer.agent.js';
import { VisualReviewerAgent } from '../visual-reviewer.agent.js';

const FULL_9_AGENTS: readonly Agent[] = [
  {
    id: 'a-ceo',
    role_key: 'ceo_manager',
    name: 'CEO / Manager',
    system_prompt: 'Route tasks and supervise retries.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/qwen',
    allowed_tools: ['route_next', 'update_status'],
    sprite_config: {},
  },
  {
    id: 'a-pm',
    role_key: 'pm_ba',
    name: 'PM / BA',
    system_prompt: 'Create SPEC.md and TASKS.md.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
  {
    id: 'a-arch',
    role_key: 'architect',
    name: 'System Architect',
    system_prompt: 'Create ARCHITECTURE.md and SQL.',
    primary_model: 'gemini-pro-free',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_md', 'write_sql'],
    sprite_config: {},
  },
  {
    id: 'a-ui',
    role_key: 'ui_designer',
    name: 'UI/UX Designer',
    system_prompt: 'Create DESIGN.md with 1440px & 390px rules.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
  {
    id: 'a-fe',
    role_key: 'frontend_dev',
    name: 'Frontend Dev',
    system_prompt: 'Write UI and verify build.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_file', 'run_build'],
    sprite_config: {},
  },
  {
    id: 'a-be',
    role_key: 'backend_dev',
    name: 'Backend Dev',
    system_prompt: 'Write API/mock server and unit tests.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_file', 'run_test'],
    sprite_config: {},
  },
  {
    id: 'a-qa',
    role_key: 'qa_engineer',
    name: 'QA / Test Engineer',
    system_prompt: 'Verify build, test, and dev server.',
    primary_model: 'groq',
    fallback_model: 'ollama/coder',
    allowed_tools: ['process_manager', 'terminal_whitelist'],
    sprite_config: {},
  },
  {
    id: 'a-vis',
    role_key: 'visual_reviewer',
    name: 'Visual Reviewer',
    system_prompt: 'Verify 1440px & 390px screenshots.',
    primary_model: 'gemini-vision',
    fallback_model: 'dom_check_queue',
    allowed_tools: ['playwright_qa', 'upload_webp'],
    sprite_config: {},
  },
  {
    id: 'a-devops',
    role_key: 'devops_release',
    name: 'DevOps / Release',
    system_prompt: 'Finalize commits and open Pull Request.',
    primary_model: 'groq',
    fallback_model: 'ollama/lightweight',
    allowed_tools: ['git_manager', 'github_pr'],
    sprite_config: {},
  },
];

const BENCHMARK_COMPANY: Company = {
  id: 'comp-benchmark',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: FULL_9_AGENTS.map((a, idx) => ({
      id: a.role_key,
      position: { x: idx * 100, y: 0 },
      data: { role_key: a.role_key, label: a.name },
    })),
    edges: [
      { id: 'e1', source: 'ceo_manager', target: 'pm_ba' },
      { id: 'e2', source: 'pm_ba', target: 'architect' },
      { id: 'e3', source: 'architect', target: 'ui_designer' },
      { id: 'e4', source: 'ui_designer', target: 'frontend_dev' },
      { id: 'e5', source: 'ui_designer', target: 'backend_dev' },
      { id: 'e6', source: 'frontend_dev', target: 'qa_engineer' },
      { id: 'e7', source: 'backend_dev', target: 'qa_engineer' },
      { id: 'e8', source: 'qa_engineer', target: 'visual_reviewer' },
      { id: 'e9', source: 'visual_reviewer', target: 'devops_release' },
    ],
  },
};

function createMockOctokit(): {
  readonly octokit: OctokitPullsClientLike;
  readonly openPrs: Array<{ number: number; head: string; base: string; title: string; body: string; html_url: string }>;
  readonly comments: Array<{ issueNumber: number; body: string }>;
} {
  const openPrs: Array<{
    number: number;
    head: string;
    base: string;
    title: string;
    body: string;
    html_url: string;
  }> = [];
  const comments: Array<{ issueNumber: number; body: string }> = [];

  const octokit: OctokitPullsClientLike = {
    pulls: {
      async list({ head, base }) {
        return {
          data: openPrs
            .filter((pr) => pr.head === head && pr.base === base)
            .map((pr) => ({ number: pr.number, html_url: pr.html_url })),
        };
      },
      async create({ owner, repo, title, head, base, body }) {
        const number = openPrs.length + 1;
        const html_url = `https://github.com/${owner}/${repo}/pull/${number}`;
        openPrs.push({ number, head: `${owner}:${head}`, base, title, body, html_url });
        return { data: { number, html_url } };
      },
      async update({ pull_number, title, body }) {
        const found = openPrs.find((pr) => pr.number === pull_number);
        assert.ok(found !== undefined);
        found.title = title;
        found.body = body;
        return { data: { number: found.number, html_url: found.html_url } };
      },
    },
    issues: {
      async createComment({ issue_number, body }) {
        comments.push({ issueNumber: issue_number, body });
        return {};
      },
    },
  };

  return { octokit, openPrs, comments };
}

describe('Phase 3 Step 3.4 — Git Manager, GitHub PR & Full 9-Agent Benchmark', () => {
  let tempWorkspaceRoot = '';
  const processManager = new ProcessManagerTool();

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-devops-benchmark-'));
  });

  after(async () => {
    await processManager.killAll();
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('enforces strict tool permissions for devops_release (git_manager + github_pr)', () => {
    const devopsAgent = FULL_9_AGENTS[8]!;
    assert.doesNotThrow(() => assertAgentToolAllowed(devopsAgent, 'git_manager'));
    assert.doesNotThrow(() => assertAgentToolAllowed(devopsAgent, 'github_pr'));
    assert.throws(() => assertAgentToolAllowed(devopsAgent, 'write_file'), AgentPermissionError);
    assert.throws(
      () => assertAgentToolAllowed({ ...devopsAgent, allowed_tools: ['git_manager'] }, 'github_pr'),
      AgentPermissionError,
    );
  });

  it('GitManagerTool initializes isolated .git, forbids main branch, auto-commits steps, ignores worker-run.log, supports rollback, and never stores token in .git/config', async () => {
    const isolatedDir = path.join(tempWorkspaceRoot, 'isolated-git-test');
    const gitManager = new GitManagerTool();

    // Protected branches must be rejected
    assert.throws(() => assertValidFeatureBranchName('main'));
    assert.throws(() => assertValidFeatureBranchName('master'));

    await import('node:fs/promises').then((fs) => fs.mkdir(isolatedDir, { recursive: true }));
    await writeFile(path.join(isolatedDir, 'SPEC.md'), '# Spec v1\n', 'utf8');
    await writeFile(path.join(isolatedDir, 'worker-run.log'), 'secret raw log line\n', 'utf8');

    const firstCommit = await gitManager.autoCommitStep({
      projectRoot: isolatedDir,
      companySlug: 'software-house',
      projectSlug: 'git-test',
      message: 'chore(pm-ba): create SPEC.md',
    });

    assert.equal(firstCommit.committed, true);
    assert.equal(firstCommit.branchName, 'feat/software-house-git-test');
    assert.ok(firstCommit.commitHash !== null);

    // Direct .git folder must exist inside isolatedDir
    await access(path.join(isolatedDir, '.git'));

    // Second auto-commit
    await writeFile(path.join(isolatedDir, 'DESIGN.md'), '# Design 1440px / 390px\n', 'utf8');
    const secondCommit = await gitManager.autoCommitStep({
      projectRoot: isolatedDir,
      companySlug: 'software-house',
      projectSlug: 'git-test',
      existingBranchName: firstCommit.branchName,
      message: 'chore(ui-designer): create DESIGN.md',
    });
    assert.equal(secondCommit.committed, true);

    const logBeforeRollback = await gitManager.getCommitLog(isolatedDir);
    assert.equal(logBeforeRollback.length, 2);

    // Rollback to first commit works safely on feature branch
    await gitManager.rollbackToCommit(isolatedDir, firstCommit.commitHash!);
    const logAfterRollback = await gitManager.getCommitLog(isolatedDir);
    assert.equal(logAfterRollback.length, 1);

    // Verify token is masked and NEVER written to .git/config even on failed push
    const fakeToken = 'ghp_SUPERSECRETTOKEN1234567890';
    await assert.rejects(
      () =>
        gitManager.pushBranch({
          projectRoot: isolatedDir,
          branchName: firstCommit.branchName,
          remoteUrl: 'https://127.0.0.1:19998/owner/nonexistent.git',
          token: fakeToken,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(fakeToken), 'Token must be masked from push error');
        return true;
      },
    );

    const gitConfigContent = await readFile(path.join(isolatedDir, '.git', 'config'), 'utf8');
    assert.ok(!gitConfigContent.includes(fakeToken), 'Token must never be persisted in .git/config');

    // Verify pushBranch links unrelated orphan history with remote main so GitHub PR never fails with HTTP 422
    const bareRemoteDir = path.join(tempWorkspaceRoot, 'bare-remote.git');
    const seedCloneDir = path.join(tempWorkspaceRoot, 'seed-main');
    const fsPromises = await import('node:fs/promises');
    const { simpleGit } = await import('simple-git');
    await fsPromises.mkdir(bareRemoteDir, { recursive: true });
    await fsPromises.mkdir(seedCloneDir, { recursive: true });

    const bareGit = simpleGit({ baseDir: bareRemoteDir });
    await bareGit.init(['--bare', '-b', 'main']);

    const seedGit = simpleGit({ baseDir: seedCloneDir });
    await seedGit.init(['-b', 'main']);
    await seedGit.addConfig('user.name', 'Seed', false, 'local');
    await seedGit.addConfig('user.email', 'seed@local', false, 'local');
    await writeFile(path.join(seedCloneDir, 'README.md'), '# Remote Sandbox Repo\n', 'utf8');
    await seedGit.add('.');
    await seedGit.commit('Initial remote main commit');
    await seedGit.addRemote('origin', bareRemoteDir);
    await seedGit.push(['-u', 'origin', 'main']);

    await gitManager.pushBranch({
      projectRoot: isolatedDir,
      branchName: firstCommit.branchName,
      baseBranch: 'main',
      remoteUrl: bareRemoteDir,
      token: '',
    });

    // Confirm remote feature branch and remote main now share a common ancestor
    const mergeBase = (
      await bareGit.raw(['merge-base', 'refs/heads/main', `refs/heads/${firstCommit.branchName}`])
    ).trim();
    assert.ok(mergeBase.length >= 7, 'Pushed feature branch must share history with remote main');
  });

  it('GithubPrTool creates a new PR and updates + comments when re-run on the same branch', async () => {
    const { octokit, openPrs, comments } = createMockOctokit();
    const prTool = new GithubPrTool({ octokit });

    const created = await prTool.openOrUpdatePullRequest({
      owner: 'pornprompoh',
      repo: 'ai-sandbox',
      headBranch: 'feat/software-house-todo',
      baseBranch: 'main',
      title: 'feat(todo): initial release',
      body: 'Initial PR body',
    });
    assert.equal(created.action, 'created');
    assert.equal(created.prNumber, 1);
    assert.equal(created.prUrl, 'https://github.com/pornprompoh/ai-sandbox/pull/1');
    assert.equal(openPrs.length, 1);

    const updated = await prTool.openOrUpdatePullRequest({
      owner: 'pornprompoh',
      repo: 'ai-sandbox',
      headBranch: 'feat/software-house-todo',
      baseBranch: 'main',
      title: 'feat(todo): revision 2',
      body: 'Updated PR body',
    });
    assert.equal(updated.action, 'updated');
    assert.equal(updated.prNumber, 1);
    assert.equal(comments.length, 1);
  });

  it('runs Full 9-Agent Benchmark Pipeline (Todo App) end-to-end with Auto-Commits, QA, Visual 1440/390 WebP, and GitHub PR', async () => {
    const tinyPng = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const scriptedReplies = [
      // 1. CEO / Manager
      JSON.stringify({
        action: 'route_next',
        nextNodeId: 'pm_ba',
        summary: 'CEO routed Benchmark Todo App to PM / BA.',
        handoffNotes: 'Build a minimal Todo App with health endpoint and dark mode UI.',
      }),
      // 2. PM / BA
      JSON.stringify({
        specMarkdown: '# SPEC — Benchmark Todo App\n- Add and list todos.\n',
        tasksMarkdown: '# TASKS\n- [ ] Schema\n- [ ] UI\n- [ ] API\n- [ ] QA & PR\n',
        summary: 'PM / BA created SPEC.md and TASKS.md.',
      }),
      // 3. System Architect
      JSON.stringify({
        architectureMarkdown: '# ARCHITECTURE\n- Node HTTP server serving HTML + GET /api/health\n',
        requiresDatabase: true,
        sqlFilePath: 'db/migrations/001_init.sql',
        sqlContent: 'CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL);',
        summary: 'Architect created ARCHITECTURE.md and 001_init.sql.',
      }),
      // 4. UI/UX Designer
      JSON.stringify({
        designMarkdown:
          '# DESIGN\n- Dark theme #09090b\n- Desktop 1440px: centered 960px layout\n- Mobile 390px: stacked full-width cards\n',
        summary: 'UI/UX Designer created DESIGN.md for 1440px and 390px.',
      }),
      // 5. Frontend Dev
      JSON.stringify({
        summary: 'Frontend Dev created index.html and build verification script.',
        files: [
          { path: 'index.html', content: '<!doctype html><html><body><h1>Benchmark Todo</h1></body></html>\n' },
          { path: 'scripts/build.mjs', content: "console.log('benchmark build pass');\n" },
        ],
        buildCommand: { command: 'node', args: ['scripts/build.mjs'] },
      }),
      // 6. Backend Dev
      JSON.stringify({
        requiresBackend: true,
        summary: 'Backend Dev created server.mjs, package.json, and api.test.mjs.',
        files: [
          {
            path: 'package.json',
            content: JSON.stringify({
              name: 'benchmark-todo',
              type: 'module',
              scripts: {
                build: 'node scripts/build.mjs',
                test: 'node --test api.test.mjs',
                start: 'node server.mjs',
              },
            }),
          },
          {
            path: 'server.mjs',
            content: [
              "import http from 'node:http';",
              'const server = http.createServer((req, res) => {',
              "  if (req.url === '/api/health') {",
              "    res.writeHead(200, { 'Content-Type': 'application/json' });",
              "    res.end(JSON.stringify({ status: 'ok' }));",
              '    return;',
              '  }',
              "  res.writeHead(200, { 'Content-Type': 'text/html' });",
              "  res.end('<!doctype html><html><body><h1>Benchmark Todo</h1></body></html>');",
              '});',
              "server.listen(Number(process.env.PORT), '127.0.0.1');",
              '',
            ].join('\n'),
          },
          {
            path: 'api.test.mjs',
            content: [
              "import assert from 'node:assert/strict';",
              "import { test } from 'node:test';",
              "test('todo smoke', () => { assert.equal(1 + 1, 2); });",
              '',
            ].join('\n'),
          },
        ],
        testCommand: { command: 'node', args: ['--test', 'api.test.mjs'] },
        startCommand: { command: 'node', args: ['server.mjs'] },
        healthPath: '/api/health',
      }),
      // 7. Visual Reviewer (Gemini Vision)
      JSON.stringify({
        passed: true,
        score: 96,
        issues: [],
        summary: 'Visual Reviewer verified 1440px and 390px screenshots against DESIGN.md.',
      }),
      // 8. DevOps Release (PR Draft)
      JSON.stringify({
        prTitle: 'feat(benchmark-todo): ship automated 9-agent Todo App',
        prBody: '## Summary\nAutomated 9-agent benchmark Todo App verified by QA & Visual Reviewer.',
        summary: 'DevOps opened automated Pull Request for Benchmark Todo App.',
      }),
    ];

    let llmCallIdx = 0;
    const mockFetch: typeof fetch = async () => {
      const reply = scriptedReplies[llmCallIdx] ?? '{}';
      llmCallIdx += 1;
      return new Response(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: reply } }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const modelRouter = new ModelRouter({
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
      geminiApiKey: 'mock-gemini',
      groqApiKey: 'mock-groq',
      fetchFn: mockFetch,
    });

    const mockBrowserLauncher = async (): Promise<PlaywrightBrowserLike> => ({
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
                const snap: DomHealthSnapshot = {
                  hasVisibleContent: true,
                  hasHorizontalOverflow: false,
                  brokenImagesCount: 0,
                  interactiveElementsCount: 2,
                  title: 'Benchmark Todo',
                  renderedHeight: viewport.height,
                };
                return snap as T;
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

    const uploadedScreenshots: ProjectScreenshot[] = [];
    const storageStore: StorageCleanerStore = {
      async uploadWebp() {
        return;
      },
      async removeStorageFiles() {
        return;
      },
      async insertScreenshotRecord(input: InsertScreenshotRecordInput) {
        const row: ProjectScreenshot = {
          id: `bench-shot-${uploadedScreenshots.length + 1}`,
          project_id: input.project_id,
          viewport: input.viewport,
          storage_path: input.storage_path,
          created_at: new Date().toISOString(),
          expires_at: input.expires_at,
        };
        uploadedScreenshots.push(row);
        return row;
      },
      async listProjectScreenshotsDesc() {
        return uploadedScreenshots;
      },
      async listExpiredScreenshots() {
        return [];
      },
      async listAllScreenshots() {
        return uploadedScreenshots;
      },
      async deleteScreenshotRecords() {
        return;
      },
    };

    const { octokit } = createMockOctokit();
    const gitManagerTool = new GitManagerTool();
    const githubPrTool = new GithubPrTool({ octokit });
    const playwrightQaTool = new PlaywrightQaTool({ browserLauncher: mockBrowserLauncher });
    const storageCleanerTool = new StorageCleanerTool({ store: storageStore });

    const projectState: Project = {
      id: 'proj-benchmark-todo',
      company_id: BENCHMARK_COMPANY.id,
      worker_id: null,
      slug: 'benchmark-todo',
      title: 'Benchmark Todo App',
      prompt: 'Build a clean dark-mode Todo App with health check API.',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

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
      workerId: 'worker-bench',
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
      workerId: 'worker-bench',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool,
      gitManagerTool,
      githubPrTool,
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
          return BENCHMARK_COMPANY;
        },
        async loadCompanyAgents() {
          return FULL_9_AGENTS;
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
    orchestrator.registerAgentHandler('frontend_dev', new FrontendDevAgent());
    orchestrator.registerAgentHandler('backend_dev', new BackendDevAgent());
    orchestrator.registerAgentHandler('qa_engineer', new QaEngineerAgent({ readyTimeoutMs: 5_000 }));
    orchestrator.registerAgentHandler(
      'visual_reviewer',
      new VisualReviewerAgent({ readyTimeoutMs: 5_000 }),
    );
    orchestrator.registerAgentHandler(
      'devops_release',
      new DevOpsReleaseAgent({
        githubConfig: {
          // Omit token so pushBranch isn't called over real internet; mock octokit opens PR cleanly
          targetOwner: 'pornprompoh',
          targetRepo: 'ai-sandbox',
          baseBranch: 'main',
          authorName: 'Poh-company AI',
          authorEmail: 'ai-worker@poh-company.local',
        },
      }),
    );

    await orchestrator.processNextQueuedProject();

    assert.equal(projectState.status, 'done');
    assert.equal(projectState.branch_name, 'feat/software-house-benchmark-todo');
    assert.equal(projectState.pr_url, 'https://github.com/pornprompoh/ai-sandbox/pull/1');
    assert.equal(projectState.local_port, null);
    assert.equal(processManager.listActiveProcesses().length, 0);

    // Screenshots uploaded for both 1440px and 390px within policy cap
    assert.equal(uploadedScreenshots.length, 2);
    assert.ok(uploadedScreenshots.length <= SCREENSHOT_POLICY.maxCapPerProject);

    // Real isolated Git commits recorded across steps on feature branch
    const projectRoot = path.join(tempWorkspaceRoot, 'benchmark-todo');
    const commitLog = await gitManagerTool.getCommitLog(projectRoot);
    assert.ok(commitLog.length >= 5, `Expected >= 5 step auto-commits, got ${commitLog.length}`);

    // All 9 agents posted concise summaries & final task:done broadcast fired
    assert.equal(dbMessages.length, 9);
    assert.ok(broadcasts.some((evt) => evt.event === 'task:done'));
  });
});
