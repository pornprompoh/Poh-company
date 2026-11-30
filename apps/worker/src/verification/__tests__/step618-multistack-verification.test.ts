import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Agent, Company, Project, ProjectScreenshot } from '@poh-company/shared';
import sharp from 'sharp';
import { QaEngineerAgent } from '../../agents/qa-engineer.agent.js';
import { VisualReviewerAgent } from '../../agents/visual-reviewer.agent.js';
import { HybridContextService } from '../../engine/hybrid-context.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import {
  PlaywrightQaTool,
  formatBrowserPageErrorWithStack,
  type PlaywrightBrowserLike,
} from '../../tools/playwright-qa.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  StorageCleanerTool,
  type InsertScreenshotRecordInput,
  type StorageCleanerStore,
} from '../../tools/storage-cleaner.tool.js';
import { TerminalWhitelistTool } from '../../tools/terminal-whitelist.tool.js';
import { runDevSelfCheck } from '../dev-self-check.js';
import { runDomSyncAndBuildCheck } from '../dom-sync-check.js';
import { evaluateFeatureCompleteness } from '../feature-completeness-check.js';
import type { ViewportDomSnapshot } from '../layout-audit-evaluator.js';
import { parseSmartErrorsSync } from '../smart-error-parser.js';
import {
  buildNativeStackCommands,
  detectRequestedStack,
  probeAvailablePythonCommand,
  validateStackCompliance,
} from '../stack-adapter.js';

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
    geminiApiKey: 'mock-key',
    groqApiKey: 'mock-groq-key',
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          id: 'cmpl-step618',
          choices: [{ index: 0, message: { role: 'assistant', content: reply } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  });
}

const TEST_COMPANY: Company = {
  id: 'comp-618-verif',
  slug: 'software-house',
  name: 'Poh Software House',
  domain_type: 'software_house',
  workflow_graph: {
    nodes: [
      { id: 'backend_dev', position: { x: 0, y: 0 }, data: { role_key: 'backend_dev' } },
      { id: 'frontend_dev', position: { x: 100, y: 0 }, data: { role_key: 'frontend_dev' } },
      { id: 'qa_engineer', position: { x: 200, y: 0 }, data: { role_key: 'qa_engineer' } },
      { id: 'visual_reviewer', position: { x: 300, y: 0 }, data: { role_key: 'visual_reviewer' } },
      { id: 'devops_release', position: { x: 400, y: 0 }, data: { role_key: 'devops_release' } },
    ],
    edges: [
      { id: 'e1', source: 'backend_dev', target: 'qa_engineer' },
      { id: 'e2', source: 'qa_engineer', target: 'visual_reviewer' },
      { id: 'e3', source: 'visual_reviewer', target: 'devops_release' },
    ],
  },
};

function makeSnapshot(overrides: Partial<ViewportDomSnapshot> = {}): ViewportDomSnapshot {
  return {
    viewport: 1440,
    width: 1440,
    height: 900,
    scrollWidth: 1440,
    scrollHeight: 900,
    visibleTextLength: 260,
    visibleTextSample: 'Flashcard Studio Create New Card Study Mode Quiz Mode Decks',
    hasVisibleGraphic: false,
    brokenImagesCount: 0,
    pageErrors: [],
    consoleErrors: [],
    failedLocalRequests: [],
    bodyFontSizePx: 16,
    bodyColor: 'rgb(248, 250, 252)',
    bodyBackgroundColor: 'rgb(15, 23, 42)',
    primaryHeading: {
      selector: 'h1',
      tag: 'h1',
      text: 'Flashcards',
      rect: { left: 24, top: 24, right: 324, bottom: 72, width: 300, height: 48 },
      fontSizePx: 48,
      color: 'rgb(248, 250, 252)',
      backgroundColor: 'rgba(0, 0, 0, 0)',
      visible: true,
    },
    primaryContainer: null,
    overflowingElements: [],
    interactiveElements: [],
    ...overrides,
  };
}

describe('Phase 6 Step 6.18 — Stack Adapter, Completeness Gate, Universal Stack Trace & DOM Sync', () => {
  let tempRoot: string;

  before(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-step618-verif-'));
  });

  after(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('stack-adapter detects Python stack drift when Node server.mjs exists instead of .py, selects Python commands, and marks CLI-only as hasUi=false', async () => {
    const profilePy = detectRequestedStack({
      prompt: 'สร้างเว็บ Flashcard ด้วย Python backend + SQLite',
      workspaceFiles: ['server.mjs', 'package.json', 'public/index.html'],
    });
    assert.equal(profilePy.requestedStack, 'python');
    assert.equal(profilePy.hasUi, true);

    const driftFail = validateStackCompliance(profilePy, [
      'server.mjs',
      'package.json',
      'public/index.html',
    ]);
    assert.equal(driftFail.ok, false);
    assert.ok(driftFail.message?.includes('STACK_DRIFT'));
    assert.ok(driftFail.message?.includes('server.mjs'));

    const nativePlan = buildNativeStackCommands({
      profile: profilePy,
      workspaceFiles: ['server.py', 'test_server.py', 'public/index.html'],
      pythonCmd: { command: 'python', prefixArgs: [] },
    });
    assert.equal(nativePlan.stack, 'python');
    assert.deepEqual(nativePlan.pythonSyntaxFiles, ['server.py', 'test_server.py']);
    assert.equal(nativePlan.testCommands[0]?.command, 'python');
    assert.ok(nativePlan.testCommands[0]?.args.includes('unittest'));
    assert.equal(nativePlan.serverStartCommand?.entryFile, 'server.py');

    const cliProfile = detectRequestedStack({
      prompt: 'Build a Python CLI tool for batch CSV parsing (no UI)',
      workspaceFiles: ['cli.py', 'test_cli.py'],
    });
    assert.equal(cliProfile.requestedStack, 'python');
    assert.equal(cliProfile.hasUi, false);

    // QaEngineerAgent catches STACK_DRIFT on Python prompt with server.mjs -> routes to backend_dev
    const driftSandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-stack-drift',
    });
    await driftSandbox.ensureProjectDir();
    await driftSandbox.writeFile('server.mjs', 'console.log("wrong stack");\n');
    await driftSandbox.writeFile('package.json', JSON.stringify({ name: 'drift', scripts: { build: 'node -e "process.exit(0)"' } }));

    const qaDrift = await new QaEngineerAgent({ readyTimeoutMs: 500 }).execute({
      project: {
        id: 'proj-qa-drift',
        company_id: TEST_COMPANY.id,
        worker_id: 'w1',
        slug: 'qa-stack-drift',
        title: 'Python Flashcard',
        prompt: 'Build Flashcard web app using Python backend',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: {
        id: 'a-qa',
        role_key: 'qa_engineer',
        name: 'QA',
        system_prompt: '',
        primary_model: 'groq',
        fallback_model: 'ollama/coder',
        allowed_tools: ['terminal_whitelist', 'process_manager'],
        sprite_config: {},
      },
      roleKey: 'qa_engineer',
      stepIndex: 3,
      sandbox: driftSandbox,
      terminalWhitelist: new TerminalWhitelistTool(driftSandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager: new ProcessManagerTool(),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(qaDrift.decision, 'retry');
    assert.equal(qaDrift.retryTargetNodeId, 'backend_dev');
    assert.ok(qaDrift.summary.includes('STACK_DRIFT'));
  });

  it('QaEngineerAgent falls back to static syntax build check instead of Build:skipped when scripts.build is omitted', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-missing-build-script',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile(
      'package.json',
      JSON.stringify({ name: 'no-build-script', type: 'module', scripts: {} }),
    );
    await sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1>Ok</h1></body></html>\n');
    await sandbox.writeFile('public/app.js', 'const ok = 1;\nconsole.log(ok);\n');

    const res = await new QaEngineerAgent({ readyTimeoutMs: 500 }).execute({
      project: {
        id: 'proj-qa-nobuild',
        company_id: TEST_COMPANY.id,
        worker_id: 'w1',
        slug: 'qa-missing-build-script',
        title: 'Static Web',
        prompt: 'Simple static greeting web page',
        status: 'running',
        current_node_id: 'qa_engineer',
        retry_count: 0,
        branch_name: null,
        pr_url: null,
        local_port: null,
      },
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[2]!,
      agent: {
        id: 'a-qa',
        role_key: 'qa_engineer',
        name: 'QA',
        system_prompt: '',
        primary_model: 'groq',
        fallback_model: 'ollama/coder',
        allowed_tools: ['terminal_whitelist', 'process_manager'],
        sprite_config: {},
      },
      roleKey: 'qa_engineer',
      stepIndex: 3,
      sandbox,
      terminalWhitelist: new TerminalWhitelistTool(sandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter('{}'),
      processManager: new ProcessManagerTool(),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(res.decision, 'next');
    assert.ok(res.summary.includes('Build:pass'));
  });

  it('feature-completeness-check catches stub UIs vs SPEC.md and avoids false positives on simple pages', () => {
    const stubResult = evaluateFeatureCompleteness({
      specMd:
        '# Flashcard Studio\n- Form to create/add new flashcards (front & back)\n- Interactive Quiz mode & card flip toggle\n- Decks & Cards list',
      snapshots: [
        makeSnapshot({
          visibleTextLength: 24,
          visibleTextSample: 'Decks Refresh Decks',
          interactiveElements: [
            {
              selector: 'button.refresh',
              tag: 'button',
              text: 'Refresh Decks',
              rect: { left: 10, top: 60, right: 130, bottom: 104, width: 120, height: 44 },
              fontSizePx: 14,
              color: null,
              backgroundColor: null,
              visible: true,
            },
          ],
        }),
      ],
      htmlContents: ['<h1>Decks</h1><button>Refresh Decks</button>'],
    });
    assert.equal(stubResult.passed, false);
    assert.equal(stubResult.issues.length, 3);
    assert.ok(stubResult.issues.every((i) => i.category === 'incomplete_stub'));

    const completeResult = evaluateFeatureCompleteness({
      specMd:
        '# Flashcard Studio\n- Form to create new flashcards\n- Quiz mode switch\n- Deck cards list',
      snapshots: [
        makeSnapshot({
          visibleTextLength: 320,
          interactiveElements: [
            {
              selector: 'input#front',
              tag: 'input',
              text: '',
              rect: { left: 10, top: 80, right: 200, bottom: 124, width: 190, height: 44 },
              fontSizePx: 16,
              color: null,
              backgroundColor: null,
              visible: true,
            },
            {
              selector: 'button.study',
              tag: 'button',
              text: 'Study',
              rect: { left: 10, top: 140, right: 110, bottom: 184, width: 100, height: 44 },
              fontSizePx: 14,
              color: null,
              backgroundColor: null,
              visible: true,
            },
            {
              selector: 'button.quiz',
              tag: 'button',
              text: 'Quiz',
              rect: { left: 120, top: 140, right: 220, bottom: 184, width: 100, height: 44 },
              fontSizePx: 14,
              color: null,
              backgroundColor: null,
              visible: true,
            },
          ],
        }),
      ],
      htmlContents: [
        '<main><h1>Flashcards</h1><form><input id="front"><button type="submit">Add</button></form><button>Quiz Mode</button><p>Spanish Basics Deck - 12 cards ready for review today.</p></main>',
      ],
    });
    assert.equal(completeResult.passed, true);
    assert.equal(completeResult.issues.length, 0);

    // Simple personal greeting / landing page with no form/quiz/table requested -> 0 false positives
    const simpleLandingResult = evaluateFeatureCompleteness({
      prompt: 'สร้างเว็บแนะนำตัวสั้นๆ สีเข้มมินิมอล',
      snapshots: [makeSnapshot({ visibleTextLength: 45, interactiveElements: [] })],
      htmlContents: ['<main><h1>Hello World</h1><p>Minimal Dark Profile</p></main>'],
    });
    assert.equal(simpleLandingResult.passed, true);
  });

  it('VisualReviewerAgent enforces incomplete_stub as a Blocking Gate and formats pageerror err.stack file:line', async () => {
    const stubSandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'visual-stub-block',
    });
    await stubSandbox.ensureProjectDir();
    await stubSandbox.writeMarkdown(
      'SPEC.md',
      '# Flashcards\n- Form to add new cards\n- Quiz mode switcher\n- Flashcard deck list',
    );
    await stubSandbox.writeMarkdown(
      'DESIGN.md',
      '# Design\n- Desktop 1440px (h1 32px, body 16px)\n- Mobile 390px (h1 32px, body 16px)',
    );
    await stubSandbox.writeFile(
      'public/index.html',
      '<!doctype html><html><body style="background:#0f172a;color:#f8fafc"><h1>Decks</h1><button>Refresh</button></body></html>',
    );

    const png = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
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
              async screenshot() {
                return png;
              },
              async evaluate<T>() {
                return {
                  scrollWidth: viewport.width,
                  scrollHeight: viewport.height,
                  visibleTextLength: 14,
                  visibleTextSample: 'Decks Refresh',
                  hasVisibleGraphic: false,
                  brokenImagesCount: 0,
                  bodyFontSizePx: 16,
                  bodyColor: 'rgb(248, 250, 252)',
                  bodyBackgroundColor: 'rgb(15, 23, 42)',
                  primaryHeading: {
                    selector: 'h1',
                    tag: 'h1',
                    text: 'Decks',
                    rect: { left: 16, top: 16, right: 120, bottom: 56, width: 104, height: 40 },
                    fontSizePx: 32,
                    color: 'rgb(248, 250, 252)',
                    backgroundColor: 'rgba(0, 0, 0, 0)',
                    visible: true,
                  },
                  primaryContainer: null,
                  overflowingElements: [],
                  interactiveElements: [
                    {
                      selector: 'button',
                      tag: 'button',
                      text: 'Refresh',
                      rect: { left: 16, top: 70, right: 116, bottom: 114, width: 100, height: 44 },
                      fontSizePx: 14,
                      color: 'rgb(248, 250, 252)',
                      backgroundColor: 'rgb(30, 41, 59)',
                      visible: true,
                    },
                  ],
                } as unknown as T;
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

    const store: StorageCleanerStore = {
      async uploadWebp() {
        return;
      },
      async removeStorageFiles() {
        return;
      },
      async insertScreenshotRecord(input: InsertScreenshotRecordInput) {
        return {
          id: `s-${input.viewport}`,
          project_id: input.project_id,
          viewport: input.viewport,
          storage_path: input.storage_path,
          created_at: new Date().toISOString(),
          expires_at: input.expires_at,
        } satisfies ProjectScreenshot;
      },
      async listProjectScreenshotsDesc() {
        return [];
      },
      async listExpiredScreenshots() {
        return [];
      },
      async listAllScreenshots() {
        return [];
      },
      async deleteScreenshotRecords() {
        return;
      },
    };

    const project: Project = {
      id: 'proj-vis-stub',
      company_id: TEST_COMPANY.id,
      worker_id: 'w1',
      slug: 'visual-stub-block',
      title: 'Flashcards',
      prompt: 'Build flashcard web app with card creation form and quiz mode',
      status: 'running',
      current_node_id: 'visual_reviewer',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const visRes = await new VisualReviewerAgent({ readyTimeoutMs: 5_000 }).execute({
      project,
      company: TEST_COMPANY,
      node: TEST_COMPANY.workflow_graph.nodes[3]!,
      agent: {
        id: 'a-vis',
        role_key: 'visual_reviewer',
        name: 'Visual Reviewer',
        system_prompt: '',
        primary_model: 'gemini-vision',
        fallback_model: 'dom_check_queue',
        allowed_tools: ['playwright_qa', 'upload_webp'],
        sprite_config: {},
      },
      roleKey: 'visual_reviewer',
      stepIndex: 4,
      sandbox: stubSandbox,
      terminalWhitelist: new TerminalWhitelistTool(stubSandbox),
      hybridContext: createHybridContext(),
      modelRouter: createScriptedRouter(JSON.stringify({ verdict: 'PASS' })),
      processManager: new ProcessManagerTool(),
      playwrightQaTool: new PlaywrightQaTool({ browserLauncher }),
      storageCleanerTool: new StorageCleanerTool({ store }),
      updateProjectPort: async () => undefined,
      abortSignal: new AbortController().signal,
    });
    assert.equal(visRes.decision, 'retry');
    assert.equal(visRes.retryTargetNodeId, 'frontend_dev');
    // incomplete_stub must allow editing HTML/JS (NOT locked to css_only!)
    assert.equal(visRes.retryScopeHint, 'all');
    const visReport = await stubSandbox.readFile('VISUAL_REPORT.md');
    assert.ok(visReport.includes('incomplete_stub'));

    // Also test err.stack extractor
    const fakeErr = new Error("Cannot read properties of null (reading 'addEventListener')");
    fakeErr.stack =
      "TypeError: Cannot read properties of null (reading 'addEventListener')\n    at http://127.0.0.1:4102/public/app.js:24:17";
    const formattedErr = formatBrowserPageErrorWithStack(fakeErr);
    assert.equal(
      formattedErr,
      "Uncaught pageerror at public/app.js:24: Cannot read properties of null (reading 'addEventListener')",
    );
  });

  it('smart-error-parser extracts Python Tracebacks and Browser pageerror file:line cleanly', () => {
    const pyReport = parseSmartErrorsSync({
      rawOutput: [
        'Traceback (most recent call last):',
        '  File "/tmp/proj/server.py", line 42, in do_POST',
        '    cursor.execute(sql)',
        'KeyError: "deck_id"',
      ].join('\n'),
      workspaceDir: '/tmp/proj',
      failedStage: 'test',
    });
    assert.equal(pyReport.targetRole, 'backend_dev');
    assert.equal(pyReport.diagnostics[0]?.file, 'server.py');
    assert.equal(pyReport.diagnostics[0]?.line, 42);

    const browserReport = parseSmartErrorsSync({
      rawOutput:
        "- [1440px][ERROR] runtime: Uncaught pageerror at public/app.js:24: Cannot read properties of null (reading 'addEventListener')",
      workspaceDir: '/tmp/proj',
      failedStage: 'visual',
    });
    assert.equal(browserReport.targetRole, 'frontend_dev');
    assert.equal(browserReport.diagnostics[0]?.file, 'public/app.js');
    assert.equal(browserReport.diagnostics[0]?.line, 24);
  });

  it('dom-sync-check catches .class selectors, unguarded variable addEventListener, blocking head scripts, and auto-skips Python CLI projects', async () => {
    const htmlSandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'dom-sync-618',
    });
    await htmlSandbox.ensureProjectDir();
    await htmlSandbox.writeFile(
      'public/index.html',
      [
        '<!doctype html>',
        '<html>',
        '<head><script src="/app.js"></script></head>',
        '<body><button id="saveBtn" class="btn-primary">Save</button></body>',
        '</html>',
      ].join('\n'),
    );
    await htmlSandbox.writeFile('public/styles.css', 'body { background: #111; color: #fff; font-size: 16px; }\n');
    await htmlSandbox.writeFile(
      'public/app.js',
      [
        "const saveBtn = document.querySelector('#saveBtn');",
        "saveBtn.addEventListener('click', () => {});",
        "const card = document.querySelector('.ghost-card');",
        'if (card) { card.textContent = "ok"; }',
      ].join('\n'),
    );

    const domIssues = await runDomSyncAndBuildCheck(htmlSandbox, { roleKey: 'frontend_dev' });
    assert.ok(domIssues.some((i) => i.message.includes('lacks `defer`')));
    assert.ok(domIssues.some((i) => i.message.includes('saveBtn.addEventListener')));
    assert.ok(domIssues.some((i) => i.message.includes('.ghost-card')));

    // Python CLI workspace without HTML files must skip DOM checks cleanly (0 issues)
    const cliSandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'cli-no-html-618',
    });
    await cliSandbox.ensureProjectDir();
    await cliSandbox.writeFile('cli.py', 'def main():\n    print("hello")\n');

    const cliIssues = await runDomSyncAndBuildCheck(cliSandbox, { roleKey: 'backend_dev' });
    assert.equal(cliIssues.length, 0);

    const selfCheckCli = await runDevSelfCheck(cliSandbox, {
      projectPrompt: 'Python CLI app (no UI)',
      roleKey: 'backend_dev',
    });
    assert.equal(selfCheckCli.passed, true);
  });

  it('QaEngineerAgent executes Python py_compile, unittest, and Python HTTP server probe when Python is installed', async (t) => {
    const pySandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'qa-real-python',
    });
    await pySandbox.ensureProjectDir();
    const terminal = new TerminalWhitelistTool(pySandbox);
    const pyCmd = await probeAvailablePythonCommand(terminal);
    if (pyCmd === null) {
      t.skip('Python runtime not installed on host');
      return;
    }

    await pySandbox.writeFile(
      'public/index.html',
      '<!doctype html><html><body><h1>Python App</h1></body></html>\n',
    );
    await pySandbox.writeFile(
      'server.py',
      [
        'import json, os',
        'from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer',
        'class Handler(BaseHTTPRequestHandler):',
        '    def log_message(self, fmt, *args): pass',
        '    def do_GET(self):',
        '        if self.path == "/api/health":',
        '            body = json.dumps({"ok": True}).encode("utf-8")',
        '            self.send_response(200)',
        '            self.send_header("Content-Type", "application/json")',
        '            self.send_header("Content-Length", str(len(body)))',
        '            self.end_headers()',
        '            self.wfile.write(body)',
        '            return',
        '        body = b"<!doctype html><html><body><h1>Python App</h1></body></html>"',
        '        self.send_response(200)',
        '        self.send_header("Content-Type", "text/html; charset=utf-8")',
        '        self.send_header("Content-Length", str(len(body)))',
        '        self.end_headers()',
        '        self.wfile.write(body)',
        'if __name__ == "__main__":',
        '    port = int(os.environ.get("PORT", "4100"))',
        '    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()',
        '',
      ].join('\n'),
    );
    await pySandbox.writeFile(
      'test_server.py',
      [
        'import unittest',
        'class TestBasic(unittest.TestCase):',
        '    def test_truth(self): self.assertEqual(1 + 1, 2)',
        '',
      ].join('\n'),
    );

    const processManager = new ProcessManagerTool();
    try {
      const qaRes = await new QaEngineerAgent({ readyTimeoutMs: 5_000 }).execute({
        project: {
          id: 'proj-qa-real-py',
          company_id: TEST_COMPANY.id,
          worker_id: 'w1',
          slug: 'qa-real-python',
          title: 'Python Web App',
          prompt: 'Build web app with Python backend',
          status: 'running',
          current_node_id: 'qa_engineer',
          retry_count: 0,
          branch_name: null,
          pr_url: null,
          local_port: null,
        },
        company: TEST_COMPANY,
        node: TEST_COMPANY.workflow_graph.nodes[2]!,
        agent: {
          id: 'a-qa',
          role_key: 'qa_engineer',
          name: 'QA',
          system_prompt: '',
          primary_model: 'groq',
          fallback_model: 'ollama/coder',
          allowed_tools: ['terminal_whitelist', 'process_manager'],
          sprite_config: {},
        },
        roleKey: 'qa_engineer',
        stepIndex: 3,
        sandbox: pySandbox,
        terminalWhitelist: terminal,
        hybridContext: createHybridContext(),
        modelRouter: createScriptedRouter('{}'),
        processManager,
        updateProjectPort: async () => undefined,
        abortSignal: new AbortController().signal,
      });

      assert.equal(qaRes.decision, 'next');
      assert.equal(qaRes.nextNodeId, 'visual_reviewer');
      assert.ok(qaRes.summary.includes('Build:pass'));
      assert.ok(qaRes.summary.includes('Test:pass'));
      assert.ok(qaRes.summary.includes('Dev Server:pass'));
      assert.equal(processManager.listActiveProcesses().length, 0);
    } finally {
      await processManager.killAll();
    }
  });
});
