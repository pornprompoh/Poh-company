import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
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
import { DiscordWebhookNotifier } from '../../extensions/discord-webhook.notifier.js';
import {
  NoopPreviewTunnelProvider,
  type PreviewTunnelProvider,
} from '../../extensions/preview-tunnel.interface.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { GitManagerTool } from '../../tools/git-manager.tool.js';
import { GithubPrTool, type OctokitPullsClientLike } from '../../tools/github-pr.tool.js';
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
import {
  TerminalSecurityError,
  sanitizeChildEnv,
} from '../../tools/terminal-whitelist.tool.js';
import { ArchitectAgent } from '../architect.agent.js';
import { BackendDevAgent } from '../backend-dev.agent.js';
import { CeoManagerAgent } from '../ceo-manager.agent.js';
import { DevOpsReleaseAgent } from '../devops-release.agent.js';
import { FrontendDevAgent } from '../frontend-dev.agent.js';
import { PmBaAgent } from '../pm-ba.agent.js';
import { QaEngineerAgent } from '../qa-engineer.agent.js';
import { UiDesignerAgent } from '../ui-designer.agent.js';
import { VisualReviewerAgent } from '../visual-reviewer.agent.js';

const FULLSTACK_9_AGENTS: readonly Agent[] = [
  {
    id: 'fs-ceo',
    role_key: 'ceo_manager',
    name: 'CEO / Manager',
    system_prompt: 'Route Full-Stack tasks and supervise retry ceiling.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/qwen',
    allowed_tools: ['route_next', 'update_status'],
    sprite_config: {},
  },
  {
    id: 'fs-pm',
    role_key: 'pm_ba',
    name: 'PM / BA',
    system_prompt: 'Write SPEC.md and TASKS.md with Data Entities and CRUD flows.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
  {
    id: 'fs-arch',
    role_key: 'architect',
    name: 'System Architect',
    system_prompt: 'Define Single Source of Truth API Contract and SQL migration.',
    primary_model: 'gemini-pro-free',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_md', 'write_sql'],
    sprite_config: {},
  },
  {
    id: 'fs-ui',
    role_key: 'ui_designer',
    name: 'UI/UX Designer',
    system_prompt: 'Write DESIGN.md with 1440px and 390px responsive rules.',
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: ['read_file', 'write_md'],
    sprite_config: {},
  },
  {
    id: 'fs-fe',
    role_key: 'frontend_dev',
    name: 'Frontend Dev',
    system_prompt: 'Implement responsive UI matching ARCHITECTURE.md API contract.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_file', 'run_build'],
    sprite_config: {},
  },
  {
    id: 'fs-be',
    role_key: 'backend_dev',
    name: 'Backend Dev',
    system_prompt: 'Implement Node.js built-in REST API server, /api/health, and API tests.',
    primary_model: 'gemini-flash',
    fallback_model: 'ollama/coder',
    allowed_tools: ['read_file', 'write_file', 'run_test'],
    sprite_config: {},
  },
  {
    id: 'fs-qa',
    role_key: 'qa_engineer',
    name: 'QA / Test Engineer',
    system_prompt: 'Verify build, API tests, and dev server health with auto-kill.',
    primary_model: 'groq',
    fallback_model: 'ollama/coder',
    allowed_tools: ['process_manager', 'terminal_whitelist'],
    sprite_config: {},
  },
  {
    id: 'fs-vis',
    role_key: 'visual_reviewer',
    name: 'Visual Reviewer',
    system_prompt: 'Verify 1440px and 390px UI screenshots.',
    primary_model: 'gemini-vision',
    fallback_model: 'dom_check_queue',
    allowed_tools: ['playwright_qa', 'upload_webp'],
    sprite_config: {},
  },
  {
    id: 'fs-devops',
    role_key: 'devops_release',
    name: 'DevOps / Release',
    system_prompt: 'Commit changes and open Pull Request.',
    primary_model: 'groq',
    fallback_model: 'ollama/lightweight',
    allowed_tools: ['git_manager', 'github_pr'],
    sprite_config: {},
  },
];

const FULLSTACK_COMPANY: Company = {
  id: 'comp-fs',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: FULLSTACK_9_AGENTS.map((agent, idx) => ({
      id: agent.role_key,
      position: { x: idx * 120, y: 0 },
      data: { role_key: agent.role_key, label: agent.name },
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
  readonly openPrs: Array<{ number: number; title: string; body: string; html_url: string }>;
} {
  const openPrs: Array<{ number: number; title: string; body: string; html_url: string }> = [];
  const octokit: OctokitPullsClientLike = {
    pulls: {
      async list() {
        return { data: [] };
      },
      async create({ owner, repo, title, body }) {
        const number = openPrs.length + 1;
        const html_url = `https://github.com/${owner}/${repo}/pull/${number}`;
        openPrs.push({ number, title, body, html_url });
        return { data: { number, html_url } };
      },
      async update({ owner, repo, pull_number, title, body }) {
        const html_url = `https://github.com/${owner}/${repo}/pull/${pull_number}`;
        openPrs.push({ number: pull_number, title, body, html_url });
        return { data: { number: pull_number, html_url } };
      },
    },
    issues: {
      async createComment() {
        return { data: { id: 1 } };
      },
    },
  };
  return { octokit, openPrs };
}

async function createMockPlaywrightTool(): Promise<PlaywrightQaTool> {
  const pngBuffer = await sharp({
    create: {
      width: 120,
      height: 80,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const browser: PlaywrightBrowserLike = {
    async newContext({ viewport }) {
      return {
        async newPage() {
          return {
            on() {
              // No runtime errors in healthy mock capture
            },
            async goto() {
              return null;
            },
            async screenshot() {
              return pngBuffer;
            },
            async evaluate<T>(): Promise<T> {
              const snapshot: DomHealthSnapshot = {
                title: 'Expense Tracker',
                hasVisibleContent: true,
                hasHorizontalOverflow: false,
                brokenImagesCount: 0,
                interactiveElementsCount: 4,
                renderedHeight: viewport.height,
              };
              return snapshot as unknown as T;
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
  };

  return new PlaywrightQaTool({
    browserLauncher: async () => browser,
  });
}

function createInMemoryScreenshotStore(): {
  readonly store: StorageCleanerStore;
  readonly records: ProjectScreenshot[];
} {
  const records: ProjectScreenshot[] = [];
  let seq = 0;
  const store: StorageCleanerStore = {
    async uploadWebp() {
      return;
    },
    async removeStorageFiles() {
      return;
    },
    async insertScreenshotRecord(input: InsertScreenshotRecordInput): Promise<ProjectScreenshot> {
      seq += 1;
      const rec: ProjectScreenshot = {
        id: `shot-${seq}`,
        project_id: input.project_id,
        viewport: input.viewport,
        storage_path: input.storage_path,
        created_at: new Date().toISOString(),
        expires_at: input.expires_at,
      };
      records.push(rec);
      return rec;
    },
    async listProjectScreenshotsDesc(projectId: string): Promise<readonly ProjectScreenshot[]> {
      return records.filter((r) => r.project_id === projectId);
    },
    async listExpiredScreenshots(): Promise<readonly ProjectScreenshot[]> {
      return [];
    },
    async listAllScreenshots(): Promise<readonly ProjectScreenshot[]> {
      return records;
    },
    async deleteScreenshotRecords(ids: readonly string[]): Promise<void> {
      const idSet = new Set(ids);
      for (let i = records.length - 1; i >= 0; i -= 1) {
        const item = records[i];
        if (item !== undefined && idSet.has(item.id)) {
          records.splice(i, 1);
        }
      }
    },
  };
  return { store, records };
}

function buildExpenseTrackerServerSource(): string {
  return `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const STORE_PATH = path.join(__dirname, 'data-expenses.json');

function loadExpenses() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      return JSON.parse(raw);
    }
  } catch {
    // Fallback to initial seed
  }
  return [{ id: 1, title: 'Coffee', amount: 4.5, category: 'Food', created_at: '2026-11-28T00:00:00Z' }];
}

function saveExpenses(items) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(items, null, 2), 'utf8');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.length > 0 ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function createAppServer() {
  let expenses = loadExpenses();
  let nextId = expenses.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'expense-tracker' }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/expenses') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ items: expenses }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/expenses') {
      try {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const amount = Number(body.amount);
        const category = String(body.category || 'General').trim();
        if (!title || !Number.isFinite(amount) || amount <= 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid title or amount' }));
          return;
        }
        const created = {
          id: nextId++,
          title,
          amount,
          category,
          created_at: new Date().toISOString(),
        };
        expenses = [created, ...expenses];
        saveExpenses(expenses);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(created));
        return;
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON body' }));
        return;
      }
    }

    const deleteMatch = /^\\/api\\/expenses\\/(\\d+)$/.exec(url.pathname);
    if (req.method === 'DELETE' && deleteMatch !== null) {
      const targetId = Number(deleteMatch[1]);
      const beforeLen = expenses.length;
      expenses = expenses.filter((item) => item.id !== targetId);
      if (expenses.length === beforeLen) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }
      saveExpenses(expenses);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ deleted: true, id: targetId }));
      return;
    }

    const staticRel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\\/+/, '');
    const filePath = path.join(PUBLIC_DIR, staticRel);
    if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      const mime = ext === '.css' ? 'text/css' : ext === '.js' ? 'application/javascript' : 'text/html';
      res.writeHead(200, { 'Content-Type': mime });
      res.end(fs.readFileSync(filePath));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4100;
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log('Expense Tracker listening on http://127.0.0.1:' + port);
  });
}
`;
}

function buildExpenseTrackerTestSource(): string {
  return `import assert from 'node:assert/strict';
import test from 'node:test';
import { createAppServer } from './server.mjs';

test('Expense Tracker REST API health and CRUD lifecycle', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = 'http://127.0.0.1:' + address.port;

  try {
    const healthRes = await fetch(baseUrl + '/api/health');
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const createRes = await fetch(baseUrl + '/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Lunch', amount: 12.5, category: 'Food' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.title, 'Lunch');

    const listRes = await fetch(baseUrl + '/api/expenses');
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(listJson.items.some((item) => item.id === created.id));

    const delRes = await fetch(baseUrl + '/api/expenses/' + created.id, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
`;
}

describe('Phase 5 Step 5.2 — Full-Stack 9-Agent Benchmark & Future-Proofing Extensions', () => {
  let tempWorkspaceRoot: string;

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-fullstack-bench-'));
  });

  after(async () => {
    await rm(tempWorkspaceRoot, { recursive: true, force: true });
  });

  it('runs Expense Tracker Full-Stack Benchmark across all 9 agents + SQL + QA Auto-Kill + Visual + PR + Discord Notifier', async () => {
    const webhookRequests: Array<{ url: string; body: string }> = [];
    const mockWebhookFetch: typeof fetch = async (input, init) => {
      webhookRequests.push({
        url: String(input),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return new Response(null, { status: 204 });
    };

    const discordNotifier = new DiscordWebhookNotifier({
      webhookUrl: 'https://discord.com/api/webhooks/123456/mock-token',
      fetchFn: mockWebhookFetch,
    });
    assert.equal(discordNotifier.isEnabled(), true);

    const mockLlmFetch: typeof fetch = async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };

      const rawText =
        payload.messages?.map((m) => m.content).join('\n') ??
        payload.contents?.flatMap((c) => c.parts?.map((p) => p.text ?? '') ?? []).join('\n') ??
        '';

      let jsonText = '{}';
      if (rawText.includes('"action": "route_next"')) {
        jsonText = JSON.stringify({
          action: 'route_next',
          nextNodeId: 'pm_ba',
          summary: 'CEO scoped Expense Tracker as Full-Stack and routed to PM/BA.',
          handoffNotes: 'Define Expense entity CRUD and acceptance criteria.',
        });
      } else if (rawText.includes('"specMarkdown"')) {
        jsonText = JSON.stringify({
          specMarkdown:
            '# Expense Tracker Spec\n\n## Data Entities\n- Expense(id, title, amount, category, created_at)\n\n## Core CRUD\n- List, Create, Delete expenses\n',
          tasksMarkdown:
            '# Tasks\n- [ ] Architect API + SQL migration\n- [ ] UI Designer 1440px/390px\n- [ ] Frontend & Backend CRUD\n',
          summary: 'PM/BA defined Expense Tracker CRUD spec and tasks.',
        });
      } else if (rawText.includes('"architectureMarkdown"')) {
        jsonText = JSON.stringify({
          architectureMarkdown:
            '# Architecture\n\n## API Contract\n- GET /api/health -> 200 { ok: true }\n- GET /api/expenses -> 200 { items }\n- POST /api/expenses -> 201 Expense\n- DELETE /api/expenses/:id -> 200 { deleted: true }\n',
          requiresDatabase: true,
          sqlFilePath: 'db/migrations/001_init.sql',
          sqlContent:
            'CREATE TABLE IF NOT EXISTS expenses (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  title TEXT NOT NULL,\n  amount REAL NOT NULL,\n  category TEXT NOT NULL DEFAULT \'General\',\n  created_at TEXT NOT NULL\n);',
          summary: 'Architect created ARCHITECTURE.md API contract and db/migrations/001_init.sql.',
        });
      } else if (rawText.includes('"designMarkdown"')) {
        jsonText = JSON.stringify({
          designMarkdown:
            '# Design Spec\n\n## Responsive\n- Desktop 1440px: 2-column summary + table\n- Mobile 390px: stacked cards, zero horizontal overflow\n',
          summary: 'UI/UX Designer wrote dark mode tokens and 1440px/390px layout rules.',
        });
      } else if (rawText.includes('"buildCommand"')) {
        jsonText = JSON.stringify({
          summary: 'Frontend Dev built Expense Tracker UI consuming /api/expenses.',
          files: [
            {
              path: 'public/index.html',
              content:
                '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Expense Tracker</title><link rel="stylesheet" href="/styles.css"></head><body><main><h1>Expense Tracker</h1><div id="list"></div></main><script src="/app.js"></script></body></html>',
            },
            {
              path: 'public/styles.css',
              content: 'body{margin:0;background:#09090b;color:#f4f4f5;font-family:sans-serif}main{max-width:960px;margin:0 auto;padding:16px}',
            },
            {
              path: 'public/app.js',
              content:
                'fetch("/api/expenses").then(r=>r.json()).then(d=>{document.getElementById("list").textContent=String(d.items.length);});',
            },
            {
              path: 'package.json',
              content: JSON.stringify(
                {
                  name: 'expense-tracker',
                  type: 'module',
                  scripts: {
                    build: 'node -e "process.exit(0)"',
                    test: 'node --test server.test.mjs',
                    start: 'node server.mjs',
                  },
                },
                null,
                2,
              ),
            },
          ],
          notes: 'Relative /api/expenses integration complete.',
        });
      } else if (rawText.includes('"requiresBackend"')) {
        jsonText = JSON.stringify({
          requiresBackend: true,
          summary: 'Backend Dev built Node.js HTTP REST API + local store + API tests.',
          files: [
            { path: 'server.mjs', content: buildExpenseTrackerServerSource() },
            { path: 'server.test.mjs', content: buildExpenseTrackerTestSource() },
          ],
          testCommand: { command: 'node', args: ['--test', 'server.test.mjs'] },
          startCommand: { command: 'node', args: ['server.mjs'] },
          healthPath: '/api/health',
          notes: 'Endpoints: GET /api/health, GET/POST /api/expenses, DELETE /api/expenses/:id',
        });
      } else if (rawText.includes('"passed": true | false')) {
        jsonText = JSON.stringify({
          passed: true,
          score: 96,
          issues: [],
          summary: 'Visual Reviewer verified 1440px and 390px viewports with zero overflow.',
        });
      } else if (rawText.includes('"prTitle"')) {
        jsonText = JSON.stringify({
          prTitle: 'feat(expense-tracker): full-stack expense tracker with REST API and SQL migration',
          prBody:
            '## Features\n- Frontend UI + REST API (`/api/expenses`, `/api/health`)\n- SQL Migration: `db/migrations/001_init.sql`\n- QA & Visual 1440px/390px: PASS',
          summary: 'DevOps finalized branch and opened Full-Stack PR.',
        });
      }

      if (payload.contents !== undefined) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: jsonText }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: jsonText } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const rateLimiter = new RateLimiter({
      providers: {
        gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
        ollama: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 },
      },
    });
    const ollamaClient = new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      listLocalModels: async () => [],
      fetchFn: mockLlmFetch,
    });
    const modelRouter = new ModelRouter({
      rateLimiter,
      ollamaClient,
      geminiApiKey: 'mock-gemini-key',
      groqApiKey: 'mock-groq-key',
      fetchFn: mockLlmFetch,
    });

    const postedMessages: PostSummaryMessageInput[] = [];
    const broadcasts: AgentRealtimeBroadcastPayload[] = [];
    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage(input) {
          postedMessages.push(input);
        },
        async broadcastEvent(_channel, payload) {
          broadcasts.push(payload);
        },
      },
    });

    const processManager = new ProcessManagerTool();
    const pauseController = new PauseController({
      workerId: 'worker-fs-bench',
      processManager,
      store: {
        async markProjectPaused() {
          projectState = { ...projectState, status: 'paused' };
        },
        async subscribe() {
          return async () => {};
        },
      },
    });
    const playwrightQaTool = await createMockPlaywrightTool();
    const { store: screenshotStore, records: uploadedShots } = createInMemoryScreenshotStore();
    const storageCleanerTool = new StorageCleanerTool({ store: screenshotStore });
    const gitManagerTool = new GitManagerTool();
    const { octokit, openPrs } = createMockOctokit();
    const githubPrTool = new GithubPrTool({ octokit });

    let projectState: Project = {
      id: 'proj-expense-fs',
      company_id: FULLSTACK_COMPANY.id,
      worker_id: null,
      slug: 'expense-tracker',
      title: 'Expense Tracker Full-Stack',
      prompt: 'Build a Full-Stack Expense Tracker with CRUD API, SQL migration, and responsive dark UI.',
      status: 'queued',
      current_node_id: null,
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
      github_repo_mode: 'single_repo',
      github_target_repo: 'pornprompoh/poh-sandbox',
    };

    let claimed = false;
    const orchestrator = new Orchestrator({
      workerId: 'worker-fs-bench',
      workspaceRoot: tempWorkspaceRoot,
      workspaceLayout: 'nested',
      hybridContext,
      pauseController,
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool,
      gitManagerTool,
      githubPrTool,
      notifier: discordNotifier,
      previewTunnel: new NoopPreviewTunnelProvider(),
      store: {
        async claimNextQueuedProject(workerId: string): Promise<Project | null> {
          if (claimed) return null;
          claimed = true;
          projectState = { ...projectState, status: 'running', worker_id: workerId };
          return { ...projectState };
        },
        async loadCompany(): Promise<Company> {
          return FULLSTACK_COMPANY;
        },
        async loadCompanyAgents(): Promise<readonly Agent[]> {
          return FULLSTACK_9_AGENTS;
        },
        async updateProject(_projectId: string, patch: ProjectStatusPatch): Promise<void> {
          projectState = { ...projectState, ...patch };
        },
        async subscribeQueuedProjects(): Promise<() => Promise<void>> {
          return async () => {};
        },
      },
    });

    assert.equal(orchestrator.getMaxConcurrency(), 1);

    orchestrator.registerAgentHandler('ceo_manager', new CeoManagerAgent());
    orchestrator.registerAgentHandler('pm_ba', new PmBaAgent());
    orchestrator.registerAgentHandler('architect', new ArchitectAgent());
    orchestrator.registerAgentHandler('ui_designer', new UiDesignerAgent());
    orchestrator.registerAgentHandler('frontend_dev', new FrontendDevAgent());
    orchestrator.registerAgentHandler('backend_dev', new BackendDevAgent());
    orchestrator.registerAgentHandler('qa_engineer', new QaEngineerAgent());
    orchestrator.registerAgentHandler('visual_reviewer', new VisualReviewerAgent());
    orchestrator.registerAgentHandler(
      'devops_release',
      new DevOpsReleaseAgent({
        githubConfig: {
          repoMode: 'single_repo',
          repoPrefix: 'poh-ai-',
          newRepoPrivate: true,
          targetOwner: 'pornprompoh',
          targetRepo: 'poh-sandbox',
          baseBranch: 'main',
          authorName: 'Poh-company AI',
          authorEmail: 'ai-worker@poh-company.local',
        },
      }),
    );

    const processed = await orchestrator.processNextQueuedProject();
    assert.equal(processed, true);
    assert.equal(projectState.status, 'done');
    assert.equal(projectState.local_port, null);
    assert.equal(processManager.listActiveProcesses().length, 0);
    assert.equal(orchestrator.getActiveProjectCount(), 0);
    assert.ok(projectState.pr_url?.includes('github.com/pornprompoh/poh-sandbox/pull/1'));

    const projectDir = path.join(tempWorkspaceRoot, 'software-house', 'expense-tracker');
    const expectedFiles = [
      '.poh-agents/02-pm-ba/SPEC.md',
      '.poh-agents/02-pm-ba/TASKS.md',
      '.poh-agents/03-system-architect/ARCHITECTURE.md',
      'db/migrations/001_init.sql',
      '.poh-agents/04-ui-ux-designer/DESIGN.md',
      'public/index.html',
      'server.mjs',
      'server.test.mjs',
      '.poh-agents/07-qa-engineer/QA_REPORT.md',
      '.poh-agents/08-visual-reviewer/VISUAL_REPORT.md',
      '.poh-agents/09-devops-release/RELEASE_REPORT.md',
    ];
    for (const rel of expectedFiles) {
      await access(path.join(projectDir, rel));
    }

    const qaReport = await readFile(
      path.join(projectDir, '.poh-agents/07-qa-engineer/QA_REPORT.md'),
      'utf8',
    );
    assert.match(qaReport, /Overall Status: \*\*PASS\*\*/);
    assert.match(qaReport, /GET \/api\/health -> HTTP 200/);

    assert.equal(uploadedShots.length, 2);
    assert.ok(uploadedShots.length <= SCREENSHOT_POLICY.maxCapPerProject);

    const commits = await gitManagerTool.getCommitLog(projectDir, 20);
    assert.ok(commits.length >= 4, `Expected >= 4 auto-commits, got ${commits.length}`);
    assert.equal(openPrs.length, 1);

    // Wait one microtask tick for non-blocking notifier delivery
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(webhookRequests.length, 1);
    assert.ok(webhookRequests[0]?.body.includes('Expense Tracker Full-Stack'));
    assert.ok(webhookRequests[0]?.body.includes('https://github.com/pornprompoh/poh-sandbox/pull/1'));
    assert.ok(postedMessages.length >= 9);
    assert.ok(broadcasts.some((b) => b.event === 'task:done'));
  });

  it('DiscordWebhookNotifier is no-op without URL, non-fatal on errors, and DISCORD_WEBHOOK_URL is stripped from child env', async () => {
    let fetchCalled = false;
    const noopDiscord = new DiscordWebhookNotifier({
      fetchFn: async () => {
        fetchCalled = true;
        return new Response(null, { status: 204 });
      },
    });
    assert.equal(noopDiscord.isEnabled(), false);

    await noopDiscord.notify({
      type: 'task:done',
      companyName: 'Poh Software House',
      companySlug: 'software-house',
      projectId: 'p1',
      projectTitle: 'Noop Test',
      projectSlug: 'noop-test',
      status: 'done',
      summary: 'Completed',
      timestamp: new Date().toISOString(),
    });
    assert.equal(fetchCalled, false);

    // Non-fatal on network failure
    const failingDiscord = new DiscordWebhookNotifier({
      webhookUrl: 'https://discord.com/api/webhooks/000/secret-token',
      fetchFn: async () => {
        throw new Error('simulated network outage');
      },
    });
    await assert.doesNotReject(async () => {
      await failingDiscord.notify({
        type: 'project:failed',
        companyName: 'Poh Software House',
        companySlug: 'software-house',
        projectId: 'p2',
        projectTitle: 'Fail Safe',
        projectSlug: 'fail-safe',
        status: 'failed',
        summary: 'Failure test',
        timestamp: new Date().toISOString(),
      });
    });

    // Secret env filter blocks DISCORD_WEBHOOK_URL from leaking into child processes
    const originalWebhookEnv = process.env.DISCORD_WEBHOOK_URL;
    process.env.DISCORD_WEBHOOK_URL = 'https://discord.com/api/webhooks/secret/do-not-leak';
    try {
      const sanitized = sanitizeChildEnv();
      assert.equal(sanitized.DISCORD_WEBHOOK_URL, undefined);
      assert.throws(
        () => sanitizeChildEnv({ DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/x/y' }),
        TerminalSecurityError,
      );
    } finally {
      if (originalWebhookEnv === undefined) {
        delete process.env.DISCORD_WEBHOOK_URL;
      } else {
        process.env.DISCORD_WEBHOOK_URL = originalWebhookEnv;
      }
    }
  });

  it('supports configurable maxConcurrency (clamped 1..3) and cleans up PreviewTunnelProvider on stop()', async () => {
    let closeAllCalls = 0;
    const mockTunnel: PreviewTunnelProvider = {
      name: 'mock-tunnel',
      async openTunnel() {
        return null;
      },
      async closeTunnel() {
        return;
      },
      async closeAll() {
        closeAllCalls += 1;
      },
    };

    const rateLimiter = new RateLimiter();
    const ollamaClient = new OllamaClient({
      baseUrl: 'http://127.0.0.1:11434',
      listLocalModels: async () => [],
    });
    const modelRouter = new ModelRouter({ rateLimiter, ollamaClient });
    const processManager = new ProcessManagerTool();
    const pauseController = new PauseController({
      workerId: 'worker-conc',
      processManager,
      store: {
        async markProjectPaused() {},
        async subscribe() {
          return async () => {};
        },
      },
    });
    const hybridContext = new HybridContextService({
      store: {
        async insertProjectMessage() {},
        async broadcastEvent() {},
      },
    });

    const orchestrator = new Orchestrator({
      workerId: 'worker-conc',
      workspaceRoot: tempWorkspaceRoot,
      hybridContext,
      pauseController,
      modelRouter,
      processManager,
      previewTunnel: mockTunnel,
      maxConcurrency: 99, // clamped to safe ceiling 3
      store: {
        async claimNextQueuedProject() {
          return null;
        },
        async loadCompany() {
          return null;
        },
        async loadCompanyAgents() {
          return [];
        },
        async updateProject() {},
        async subscribeQueuedProjects() {
          return async () => {};
        },
      },
    });

    assert.equal(orchestrator.getMaxConcurrency(), 3);
    await orchestrator.start();
    await orchestrator.stop();
    assert.equal(closeAllCalls, 1);
  });
});
