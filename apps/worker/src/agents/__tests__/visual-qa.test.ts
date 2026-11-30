import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  SCREENSHOT_POLICY,
  type Agent,
  type Company,
  type Project,
  type ProjectScreenshot,
} from '@poh-company/shared';
import sharp from 'sharp';
import { HybridContextService } from '../../engine/hybrid-context.js';
import type { AgentStepContext } from '../../engine/orchestrator.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  PlaywrightQaTool,
  encodePngToWebp,
  evaluateDomFallback,
  type DomHealthSnapshot,
  type PlaywrightBrowserLike,
  type ViewportCaptureResult,
} from '../../tools/playwright-qa.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  StorageCleanerTool,
  type InsertScreenshotRecordInput,
  type StorageCleanerStore,
} from '../../tools/storage-cleaner.tool.js';
import { TerminalWhitelistTool } from '../../tools/terminal-whitelist.tool.js';
import { AgentPermissionError, assertAgentToolAllowed } from '../tool-guard.js';
import {
  VisualReviewerAgent,
  classifyVisualReviewDecision,
  startEphemeralStaticServer,
} from '../visual-reviewer.agent.js';

const VISUAL_COMPANY: Company = {
  id: 'comp-visual',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev' } },
      { id: 'visual_reviewer', position: { x: 100, y: 0 }, data: { role_key: 'visual_reviewer' } },
      { id: 'devops_release', position: { x: 200, y: 0 }, data: { role_key: 'devops_release' } },
    ],
    edges: [
      { id: 'e-vis-dev', source: 'visual_reviewer', target: 'devops_release' },
      { id: 'e-vis-retry-fe', source: 'visual_reviewer', target: 'frontend_dev', data: { kind: 'retry' } },
    ],
  },
};

const VISUAL_AGENT: Agent = {
  id: 'agent-visual',
  role_key: 'visual_reviewer',
  name: 'Visual Reviewer',
  system_prompt: 'Inspect 1440px and 390px screenshots against DESIGN.md.',
  primary_model: 'gemini-vision',
  fallback_model: 'dom_check_queue',
  allowed_tools: ['playwright_qa', 'upload_webp'],
  sprite_config: {},
};

async function createTinyPngBuffer(): Promise<Buffer> {
  return sharp({
    create: {
      width: 16,
      height: 16,
      channels: 4,
      background: { r: 24, g: 24, b: 27, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function createMockStorageCleaner(): {
  readonly cleaner: StorageCleanerTool;
  readonly storageFiles: Map<string, Buffer>;
  readonly dbRows: ProjectScreenshot[];
} {
  const storageFiles = new Map<string, Buffer>();
  const dbRows: ProjectScreenshot[] = [];
  let seq = 0;

  const store: StorageCleanerStore = {
    async uploadWebp(storagePath, buffer) {
      storageFiles.set(storagePath, buffer);
    },
    async removeStorageFiles(paths) {
      for (const p of paths) {
        storageFiles.delete(p);
      }
    },
    async insertScreenshotRecord(input: InsertScreenshotRecordInput) {
      seq += 1;
      const row: ProjectScreenshot = {
        id: `shot-${seq}`,
        project_id: input.project_id,
        viewport: input.viewport,
        storage_path: input.storage_path,
        created_at: new Date(Date.now() + seq * 1_000).toISOString(),
        expires_at: input.expires_at,
      };
      dbRows.push(row);
      return row;
    },
    async listProjectScreenshotsDesc(projectId) {
      return dbRows
        .filter((r) => r.project_id === projectId)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    },
    async listExpiredScreenshots(beforeIso) {
      const cutoff = Date.parse(beforeIso);
      return dbRows.filter((r) => Date.parse(r.expires_at) < cutoff);
    },
    async listAllScreenshots() {
      return [...dbRows];
    },
    async deleteScreenshotRecords(ids) {
      const idSet = new Set(ids);
      for (let i = dbRows.length - 1; i >= 0; i -= 1) {
        if (idSet.has(dbRows[i]!.id)) {
          dbRows.splice(i, 1);
        }
      }
    },
  };

  return {
    cleaner: new StorageCleanerTool({ store }),
    storageFiles,
    dbRows,
  };
}

function createMockPlaywrightQaTool(options: {
  readonly pngBuffer: Buffer;
  readonly mobileOverflow?: boolean;
  readonly consoleErrors?: readonly string[];
  readonly onBrowserClosed?: () => void;
}): PlaywrightQaTool {
  const browserLauncher = async (): Promise<PlaywrightBrowserLike> => ({
    async newContext({ viewport }) {
      return {
        async newPage() {
          const consoleListeners: Array<(msg: { type(): string; text(): string }) => void> = [];
          return {
            on(event, listener) {
              if (event === 'console') {
                consoleListeners.push(listener as (msg: { type(): string; text(): string }) => void);
              }
            },
            async goto() {
              for (const errText of options.consoleErrors ?? []) {
                for (const fn of consoleListeners) {
                  fn({ type: () => 'error', text: () => errText });
                }
              }
              return null;
            },
            async evaluate<T>() {
              const snapshot: DomHealthSnapshot = {
                hasVisibleContent: true,
                hasHorizontalOverflow:
                  viewport.width === 390 && (options.mobileOverflow ?? false),
                brokenImagesCount: 0,
                interactiveElementsCount: 4,
                title: 'Mock Page',
                renderedHeight: viewport.height,
              };
              return snapshot as T;
            },
            async screenshot() {
              return options.pngBuffer;
            },
          };
        },
        async close() {
          return;
        },
      };
    },
    async close() {
      options.onBrowserClosed?.();
    },
  });

  return new PlaywrightQaTool({ browserLauncher });
}

describe('Phase 3 Step 3.3 — Visual QA, WebP Storage Cleaner & Visual Reviewer', () => {
  let tempWorkspaceRoot = '';
  const processManager = new ProcessManagerTool();

  before(async () => {
    tempWorkspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-visual-qa-'));
  });

  after(async () => {
    await processManager.killAll();
    if (tempWorkspaceRoot.length > 0) {
      await rm(tempWorkspaceRoot, { recursive: true, force: true });
    }
  });

  it('enforces strict tool permissions for visual_reviewer (playwright_qa + upload_webp only)', () => {
    assert.doesNotThrow(() => assertAgentToolAllowed(VISUAL_AGENT, 'playwright_qa'));
    assert.doesNotThrow(() => assertAgentToolAllowed(VISUAL_AGENT, 'upload_webp'));
    assert.throws(() => assertAgentToolAllowed(VISUAL_AGENT, 'write_file'), AgentPermissionError);
    assert.throws(
      () => assertAgentToolAllowed({ ...VISUAL_AGENT, allowed_tools: ['playwright_qa'] }, 'upload_webp'),
      AgentPermissionError,
    );
  });

  it('compresses PNG to WebP with sharp (RIFF....WEBP < 2MB) and evaluates DOM fallback accurately', async () => {
    const pngBuffer = await createTinyPngBuffer();
    const webpBuffer = await encodePngToWebp(pngBuffer);

    assert.equal(webpBuffer.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(webpBuffer.subarray(8, 12).toString('ascii'), 'WEBP');
    assert.ok(webpBuffer.byteLength > 0 && webpBuffer.byteLength < 2_097_152);

    const healthyCaptures: ViewportCaptureResult[] = [
      {
        viewport: 1440,
        width: 1440,
        height: 900,
        webpBuffer,
        bytes: webpBuffer.byteLength,
        consoleErrors: [],
        consoleWarnings: [],
        pageErrors: [],
        failedRequests: [],
        domHealth: {
          hasVisibleContent: true,
          hasHorizontalOverflow: false,
          brokenImagesCount: 0,
          interactiveElementsCount: 5,
          title: 'Healthy',
          renderedHeight: 900,
        },
      },
      {
        viewport: 390,
        width: 390,
        height: 844,
        webpBuffer,
        bytes: webpBuffer.byteLength,
        consoleErrors: [],
        consoleWarnings: [],
        pageErrors: [],
        failedRequests: [],
        domHealth: {
          hasVisibleContent: true,
          hasHorizontalOverflow: false,
          brokenImagesCount: 0,
          interactiveElementsCount: 5,
          title: 'Healthy',
          renderedHeight: 844,
        },
      },
    ];

    assert.equal(evaluateDomFallback(healthyCaptures).passed, true);

    const brokenMobileCaptures: ViewportCaptureResult[] = [
      healthyCaptures[0]!,
      {
        ...healthyCaptures[1]!,
        consoleErrors: ['TypeError: Cannot read property of undefined'],
        domHealth: { ...healthyCaptures[1]!.domHealth, hasHorizontalOverflow: true },
      },
    ];

    const brokenEval = evaluateDomFallback(brokenMobileCaptures);
    assert.equal(brokenEval.passed, false);
    assert.equal(brokenEval.issues.length, 2);
  });

  it('StorageCleanerTool rotates cap (<= 6), purges >7-day expired rows, and supports clearProjectCache()', async () => {
    const webpBuffer = await encodePngToWebp(await createTinyPngBuffer());
    const { cleaner, storageFiles, dbRows } = createMockStorageCleaner();

    // Upload 8 screenshots for same project -> cap (6) must rotate out the 2 oldest
    for (let i = 0; i < 8; i += 1) {
      await cleaner.uploadAndRotate({
        projectId: 'proj-cap',
        companySlug: 'software-house',
        projectSlug: 'cap-app',
        viewport: i % 2 === 0 ? 1440 : 390,
        webpBuffer,
      });
    }

    assert.equal(dbRows.length, SCREENSHOT_POLICY.maxCapPerProject);
    assert.equal(storageFiles.size, SCREENSHOT_POLICY.maxCapPerProject);

    // Inject an expired row (> 7 days old) and verify purgeExpiredScreenshots removes only expired rows
    const pastIso = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString();
    storageFiles.set('software-house/old/1440px-expired.webp', webpBuffer);
    dbRows.push({
      id: 'shot-expired',
      project_id: 'proj-old',
      viewport: 1440,
      storage_path: 'software-house/old/1440px-expired.webp',
      created_at: pastIso,
      expires_at: pastIso,
    });

    const purged = await cleaner.purgeExpiredScreenshots(new Date());
    assert.equal(purged.deletedCount, 1);
    assert.deepEqual(purged.deletedPaths, ['software-house/old/1440px-expired.webp']);
    assert.equal(storageFiles.has('software-house/old/1440px-expired.webp'), false);

    // Manual cache clear for proj-cap deletes all remaining 6 rows + storage objects
    const cleared = await cleaner.clearProjectCache('proj-cap');
    assert.equal(cleared.deletedCount, 6);
    assert.equal(dbRows.length, 0);
    assert.equal(storageFiles.size, 0);
  });

  it('VisualReviewerAgent passes via Gemini Vision, uploads 1440 & 390 WebP, auto-kills server, and routes to devops_release', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-pass-app',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeMarkdown('DESIGN.md', '# Design\n1440px desktop, 390px mobile.');
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'visual-pass', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandbox.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((_req, res) => {',
        "  res.writeHead(200, { 'Content-Type': 'text/html' });",
        "  res.end('<h1>Visual OK</h1>');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const pngBuffer = await createTinyPngBuffer();
    let browserClosed = false;
    const playwrightQaTool = createMockPlaywrightQaTool({
      pngBuffer,
      onBrowserClosed: () => {
        browserClosed = true;
      },
    });
    const { cleaner, dbRows } = createMockStorageCleaner();

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  passed: true,
                  score: 95,
                  issues: [],
                  summary: 'Both 1440px and 390px match DESIGN.md cleanly.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetch,
    });

    const project: Project = {
      id: 'proj-vis-pass',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-pass-app',
      title: 'Visual Pass App',
      prompt: 'Check visual quality',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute(ctx);

    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'devops_release');
    assert.equal(browserClosed, true);
    assert.equal(processManager.listActiveProcesses().length, 0);
    assert.equal(dbRows.length, 2);
    assert.deepEqual(
      dbRows.map((r) => r.viewport),
      [1440, 390],
    );

    const report = await sandbox.readFile('VISUAL_REPORT.md');
    assert.ok(report.includes('**PASS**'));
    assert.ok(report.includes('Gemini Vision'));
  });

  it('VisualReviewerAgent falls back to dom_check_queue on Vision 429, retries on mobile overflow, and auto-kills server', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-fallback-app',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'visual-fb', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandbox.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((_req, res) => {',
        "  res.writeHead(200, { 'Content-Type': 'text/html' });",
        "  res.end('<h1>Overflow Page</h1>');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const pngBuffer = await createTinyPngBuffer();
    const playwrightQaTool = createMockPlaywrightQaTool({
      pngBuffer,
      mobileOverflow: true,
    });
    const { cleaner } = createMockStorageCleaner();

    // Force Gemini Vision HTTP 429 -> ModelRouter switches to mode: 'dom_check_queue'
    const mockFetch429: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED' } }), { status: 429 });

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 60_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetch429,
    });

    const project: Project = {
      id: 'proj-vis-fb',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-fallback-app',
      title: 'Visual Fallback App',
      prompt: 'Check fallback',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const ctx: AgentStepContext = {
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 2,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute(ctx);

    assert.equal(result.decision, 'retry');
    assert.equal(result.retryTargetNodeId, 'frontend_dev');
    assert.equal(processManager.listActiveProcesses().length, 0);

    const report = await sandbox.readFile('VISUAL_REPORT.md');
    assert.ok(report.includes('dom_check_queue'));
    assert.ok(report.includes('**FAIL**'));
    assert.ok(report.includes('Horizontal overflow'));
  });

  it('VisualReviewerAgent auto-passes with advisory notes when DOM/runtime are clean and Vision only reports medium/low nitpicks', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-nitpick-app',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'visual-nitpick', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandbox.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((_req, res) => {',
        "  res.writeHead(200, { 'Content-Type': 'text/html' });",
        "  res.end('<h1>Hi</h1>');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const pngBuffer = await createTinyPngBuffer();
    const playwrightQaTool = createMockPlaywrightQaTool({ pngBuffer });
    const { cleaner } = createMockStorageCleaner();

    const mockFetchNitpick: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  passed: false,
                  score: 86,
                  issues: [
                    {
                      viewport: 'both',
                      severity: 'medium',
                      description: 'Heading font size looks slightly smaller than 72px token.',
                      suggestedFix: 'Verify heading font size token.',
                    },
                  ],
                  summary: 'Layout is centered cleanly, minor typography size nitpick.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetchNitpick,
    });

    const project: Project = {
      id: 'proj-vis-nitpick',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-nitpick-app',
      title: 'Visual Nitpick App',
      prompt: 'Render Hi cleanly',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'devops_release');
    assert.ok(result.summary.includes('advisory notes'));
  });

  it('Step 6.2: VisualReviewerAgent fails fast on deterministic DESIGN_TOKENS font-size violation without calling Gemini Vision', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-det-fail',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'DESIGN_TOKENS.json',
      JSON.stringify({
        version: 1,
        typography: { headingDesktopPx: 72, headingMobilePx: 48, bodyPx: 16 },
        layout: { centered: true, allowHorizontalOverflow: false },
      }),
    );
    await sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1>Hi</h1></body></html>');

    const pngBuffer = await createTinyPngBuffer();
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
                // Return rich audit metrics where 390px h1 is 72px instead of expected 48px!
                const headingWidth = 140;
                const left = (viewport.width - headingWidth) / 2;
                return {
                  hasVisibleContent: true,
                  hasHorizontalOverflow: false,
                  brokenImagesCount: 0,
                  interactiveElementsCount: 1,
                  title: 'Det Fail',
                  renderedHeight: viewport.height,
                  scrollWidth: viewport.width,
                  scrollHeight: viewport.height,
                  visibleTextLength: 2,
                  visibleTextSample: 'Hi',
                  hasVisibleGraphic: false,
                  bodyFontSizePx: 16,
                  bodyColor: 'rgb(255, 255, 255)',
                  bodyBackgroundColor: 'rgb(9, 9, 11)',
                  primaryHeading: {
                    selector: 'h1',
                    tag: 'h1',
                    text: 'Hi',
                    rect: { left, top: 100, right: left + headingWidth, bottom: 172, width: headingWidth, height: 72 },
                    fontSizePx: 72,
                    color: 'rgb(255, 255, 255)',
                    backgroundColor: 'rgba(0, 0, 0, 0)',
                    textAlign: 'center',
                    visible: true,
                    domPath: '0/0/0',
                  },
                  primaryContainer: null,
                  overflowingElements: [],
                  interactiveElements: [],
                } as T;
              },
              async screenshot() {
                return pngBuffer;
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

    let visionFetchCalls = 0;
    const mockFetchSpy: typeof fetch = async () => {
      visionFetchCalls += 1;
      return new Response('{}', { status: 200 });
    };

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetchSpy,
    });

    const { cleaner } = createMockStorageCleaner();
    const project: Project = {
      id: 'proj-det-fail',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-det-fail',
      title: 'Deterministic Fail App',
      prompt: 'Render centered Hi',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool: new PlaywrightQaTool({ browserLauncher }),
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(result.decision, 'retry');
    assert.equal(result.retryTargetNodeId, 'frontend_dev');
    assert.equal(visionFetchCalls, 0); // Gemini Vision quota completely spared!
    const report = await sandbox.readFile('VISUAL_REPORT.md');
    assert.ok(report.includes('actual=72px'));
    assert.ok(report.includes('expected=48px'));
  });

  it('Step 6.2: VisualReviewerAgent passes with full deterministic metrics when layout passes and Gemini Vision is on 429 cooldown', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-det-pass-cooldown',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'DESIGN_TOKENS.json',
      JSON.stringify({
        version: 1,
        typography: { headingDesktopPx: 72, headingMobilePx: 48, bodyPx: 16 },
        layout: { centered: true, allowHorizontalOverflow: false },
      }),
    );
    await sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1>Hi</h1></body></html>');

    const pngBuffer = await createTinyPngBuffer();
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
                const px = viewport.width === 390 ? 48 : 72;
                const headingWidth = 140;
                const left = (viewport.width - headingWidth) / 2;
                return {
                  hasVisibleContent: true,
                  hasHorizontalOverflow: false,
                  brokenImagesCount: 0,
                  interactiveElementsCount: 1,
                  title: 'Det Pass',
                  renderedHeight: viewport.height,
                  scrollWidth: viewport.width,
                  scrollHeight: viewport.height,
                  visibleTextLength: 2,
                  visibleTextSample: 'Hi',
                  hasVisibleGraphic: false,
                  bodyFontSizePx: 16,
                  bodyColor: 'rgb(255, 255, 255)',
                  bodyBackgroundColor: 'rgb(9, 9, 11)',
                  primaryHeading: {
                    selector: 'h1',
                    tag: 'h1',
                    text: 'Hi',
                    rect: { left, top: 100, right: left + headingWidth, bottom: 100 + px, width: headingWidth, height: px },
                    fontSizePx: px,
                    color: 'rgb(255, 255, 255)',
                    backgroundColor: 'rgba(0, 0, 0, 0)',
                    textAlign: 'center',
                    visible: true,
                    domPath: '0/0/0',
                  },
                  primaryContainer: null,
                  overflowingElements: [],
                  interactiveElements: [],
                } as T;
              },
              async screenshot() {
                return pngBuffer;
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

    const mockFetch429: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED' } }), { status: 429 });

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 60_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetch429,
    });

    const { cleaner } = createMockStorageCleaner();
    const project: Project = {
      id: 'proj-det-pass',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-det-pass-cooldown',
      title: 'Deterministic Pass Cooldown App',
      prompt: 'Render centered Hi',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool: new PlaywrightQaTool({ browserLauncher }),
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'devops_release');
    assert.ok(result.summary.includes('1440px'));
    assert.ok(result.summary.includes('390px'));
    assert.ok(result.summary.includes('h1=72px'));
    assert.ok(result.summary.includes('h1=48px'));
    const report = await sandbox.readFile('VISUAL_REPORT.md');
    assert.ok(report.includes('**PASS**'));
  });

  it('startEphemeralStaticServer returns JSON 404 on /api/* and 404 on missing assets instead of serving index.html (<!DOCTYPE)', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-static-404-safety',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('public/index.html', '<!DOCTYPE html><html><body><h1>Hi</h1></body></html>\n');

    const staticServer = await startEphemeralStaticServer(sandbox.projectRoot, 'public/index.html');
    try {
      const rootRes = await fetch(`${staticServer.url}/`);
      assert.equal(rootRes.status, 200);
      assert.ok((await rootRes.text()).includes('<h1>Hi</h1>'));

      const apiRes = await fetch(`${staticServer.url}/api/notes`);
      assert.equal(apiRes.status, 404);
      const apiJson = (await apiRes.json()) as { error?: string };
      assert.ok(typeof apiJson.error === 'string' && apiJson.error.includes('/api/notes'));

      const missingAssetRes = await fetch(`${staticServer.url}/styles.css`);
      assert.equal(missingAssetRes.status, 404);
    } finally {
      await staticServer.close();
    }
  });

  it('classifyVisualReviewDecision downgrades aesthetic-only high severity nitpicks to completed advisory notes when deterministic audit passes', () => {
    const cosmeticHigh = classifyVisualReviewDecision(true, {
      passed: false,
      issues: [
        {
          viewport: 'both',
          severity: 'high',
          description: 'Card padding and vertical spacing aesthetics could be improved for minor visual polish.',
          suggestedFix: 'Adjust subtle card margin spacing.',
        },
      ],
      summary: 'No horizontal overflow and no errors; subtle spacing polish suggested.',
    });
    assert.equal(cosmeticHigh.decision, 'completed');
    assert.equal(cosmeticHigh.downgradedAdvisory, true);
    assert.equal(cosmeticHigh.blockingReasons.length, 0);
    assert.equal(cosmeticHigh.advisoryNotes.length, 1);

    const realBlocking = classifyVisualReviewDecision(true, {
      passed: false,
      issues: [
        {
          viewport: '390',
          severity: 'high',
          description: 'Action buttons are overlapping card text with horizontal overflow on mobile.',
          suggestedFix: 'Wrap flex row and add gap.',
        },
      ],
      summary: 'Overlapping buttons and horizontal overflow.',
    });
    assert.equal(realBlocking.decision, 'retry');
    assert.equal(realBlocking.blockingReasons.length, 1);
  });

  it('VisualReviewerAgent forces completed with advisory notes when Deterministic Audit passes and Vision flags severity=high cosmetic padding/spacing', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempWorkspaceRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-high-advisory-pass',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'visual-high-advisory', type: 'module', scripts: { start: 'node server.mjs' } }),
    );
    await sandbox.writeFile(
      'server.mjs',
      [
        "import http from 'node:http';",
        'const server = http.createServer((_req, res) => {',
        "  res.writeHead(200, { 'Content-Type': 'text/html' });",
        "  res.end('<h1>Hi</h1>');",
        '});',
        "server.listen(Number(process.env.PORT), '127.0.0.1');",
        '',
      ].join('\n'),
    );

    const pngBuffer = await createTinyPngBuffer();
    const playwrightQaTool = createMockPlaywrightQaTool({ pngBuffer });
    const { cleaner } = createMockStorageCleaner();

    const mockFetchHighCosmetic: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  passed: false,
                  score: 82,
                  issues: [
                    {
                      viewport: 'both',
                      severity: 'high',
                      description: 'Subtle padding and margin spacing polish could be improved.',
                      suggestedFix: 'Refine card aesthetic spacing slightly.',
                    },
                  ],
                  summary: 'No errors or overflow detected; minor aesthetic spacing polish only.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-gemini-key',
      fetchFn: mockFetchHighCosmetic,
    });

    const project: Project = {
      id: 'proj-vis-high-advisory',
      company_id: VISUAL_COMPANY.id,
      worker_id: 'worker-1',
      slug: 'visual-high-advisory-pass',
      title: 'Visual High Advisory Pass',
      prompt: 'Render Hi cleanly',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const result = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project,
      company: VISUAL_COMPANY,
      node: VISUAL_COMPANY.workflow_graph.nodes[1]!,
      agent: VISUAL_AGENT,
      roleKey: 'visual_reviewer',
      stepIndex: 1,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: new HybridContextService({
        store: {
          async insertProjectMessage() {
            return;
          },
          async broadcastEvent() {
            return;
          },
        },
      }),
      modelRouter,
      processManager,
      playwrightQaTool,
      storageCleanerTool: cleaner,
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });

    assert.equal(result.decision, 'next');
    assert.equal(result.nextNodeId, 'devops_release');
    assert.ok(result.summary.includes('advisory notes'));
  });
});
