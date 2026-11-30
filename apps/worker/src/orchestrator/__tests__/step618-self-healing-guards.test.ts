import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Agent, Company, Project, ProjectScreenshot } from '@poh-company/shared';
import sharp from 'sharp';
import { BackendDevAgent } from '../../agents/backend-dev.agent.js';
import { FrontendDevAgent } from '../../agents/frontend-dev.agent.js';
import { QaEngineerAgent } from '../../agents/qa-engineer.agent.js';
import { HybridContextService } from '../../engine/hybrid-context.js';
import { Orchestrator, type AgentStepHandler, type ProjectStatusPatch } from '../../engine/orchestrator.js';
import { PauseController } from '../../engine/pause-controller.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { FileSandboxTool } from '../../tools/file-sandbox.tool.js';
import { PlaywrightQaTool, type PlaywrightBrowserLike } from '../../tools/playwright-qa.tool.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  StorageCleanerTool,
  type InsertScreenshotRecordInput,
  type StorageCleanerStore,
} from '../../tools/storage-cleaner.tool.js';
import { checkFileWriteOwnership } from '../../workspace/file-ownership-guard.js';
import {
  assessSevereVisualOrRuntimeRegression,
  captureWorkspaceSnapshotInRam,
  rollbackBadChangesFromSnapshot,
} from '../regression-rollback.js';

function makeAgent(roleKey: string, allowedTools: Agent['allowed_tools']): Agent {
  return {
    id: `agent-${roleKey}`,
    role_key: roleKey,
    name: roleKey,
    system_prompt: `# Role\n${roleKey}`,
    primary_model: 'gemini-flash',
    fallback_model: 'groq',
    allowed_tools: allowedTools,
    sprite_config: {},
  };
}

describe('Phase 6 Step 6.18 — Scoped Retry Lock, DevOps Ownership Lock, Rollback & Non-UI Skip', () => {
  let tempRoot: string;
  const processManager = new ProcessManagerTool();

  before(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'poh-step618-guards-'));
  });

  after(async () => {
    await processManager.killAll();
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('file-ownership-guard enforces DevOps delivery allowlist and retryScope css_only lock', () => {
    // DevOps cannot modify app code
    assert.equal(checkFileWriteOwnership('devops_release', 'public/app.js').allowed, false);
    assert.equal(checkFileWriteOwnership('devops_release', 'server.py').allowed, false);
    assert.equal(checkFileWriteOwnership('devops_release', 'public/index.html').allowed, false);
    assert.equal(checkFileWriteOwnership('devops_release', 'package.json').allowed, false);

    // DevOps CAN write delivery & config docs + .poh-agents/**
    assert.equal(checkFileWriteOwnership('devops_release', 'README.md').allowed, true);
    assert.equal(checkFileWriteOwnership('devops_release', '.gitignore').allowed, true);
    assert.equal(checkFileWriteOwnership('devops_release', 'Dockerfile').allowed, true);
    assert.equal(checkFileWriteOwnership('devops_release', '.env.example').allowed, true);
    assert.equal(
      checkFileWriteOwnership('devops_release', '.poh-agents/RELEASE_REPORT.md').allowed,
      true,
    );

    // frontend_dev under retryScope='css_only' can ONLY touch *.css/*.scss and .poh-agents/**
    assert.equal(
      checkFileWriteOwnership('frontend_dev', 'public/index.html', { retryScope: 'css_only' })
        .allowed,
      false,
    );
    assert.equal(
      checkFileWriteOwnership('frontend_dev', 'public/app.js', { retryScope: 'css_only' }).allowed,
      false,
    );
    assert.equal(
      checkFileWriteOwnership('frontend_dev', 'public/styles.css', { retryScope: 'css_only' })
        .allowed,
      true,
    );
    assert.equal(
      checkFileWriteOwnership('frontend_dev', '.poh-agents/FRONTEND_HANDOFF.md', {
        retryScope: 'css_only',
      }).allowed,
      true,
    );
  });

  it('regression-rollback captures RAM snapshot (ignoring .git/.poh-agents) and rolls back broken HTML/JS while keeping valid CSS', async () => {
    const sandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: 'software-house',
      projectSlug: 'rollback-unit',
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('public/index.html', '<h1>Title</h1><button id="btn">Go</button>\n');
    await sandbox.writeFile('public/app.js', 'const btn = document.getElementById("btn"); if (btn) {}\n');
    await sandbox.writeFile('public/styles.css', 'h1 { font-size: 32px; color: #fff; }\n');
    await sandbox.writeMarkdown('QA_REPORT.md', '# Old QA\n');

    const snapshot = await captureWorkspaceSnapshotInRam(sandbox);
    assert.equal(snapshot.has('public/index.html'), true);
    assert.equal(snapshot.has('.poh-agents/QA_REPORT.md'), false);

    // Simulate a destructive edit that breaks HTML/JS + tweaks CSS font-size
    await sandbox.writeFile('public/index.html', '<h1>Broken</h1>\n');
    await sandbox.writeFile('public/app.js', 'document.getElementById("btn").addEventListener("click", () => {});\n');
    await sandbox.writeFile('public/styles.css', 'h1 { font-size: 48px; color: #fff; }\n');

    const regression = assessSevereVisualOrRuntimeRegression(
      {
        pageErrorCount: 0,
        consoleErrorCount: 0,
        hasBlankPage: false,
        hasPrimaryHeading: true,
        hasSyntaxError: false,
      },
      {
        pageErrorCount: 1,
        consoleErrorCount: 0,
        hasBlankPage: false,
        hasPrimaryHeading: true,
        hasSyntaxError: false,
      },
    );
    assert.equal(regression.detected, true);
    assert.deepEqual(regression.triggers, ['new_pageerror']);

    const rollback = await rollbackBadChangesFromSnapshot({
      sandbox,
      snapshot,
      preserveExtensions: ['.css', '.scss'],
      reason: regression.reason,
    });
    assert.equal(rollback.rolledBack, true);
    assert.ok(rollback.restoredFiles.includes('public/index.html'));
    assert.ok(rollback.restoredFiles.includes('public/app.js'));
    assert.ok(rollback.preservedFiles.includes('public/styles.css'));

    assert.equal(
      await sandbox.readFile('public/index.html'),
      '<h1>Title</h1><button id="btn">Go</button>\n',
    );
    assert.equal(
      await sandbox.readFile('public/styles.css'),
      'h1 { font-size: 48px; color: #fff; }\n',
    );
    assert.equal(await sandbox.readFile('QA_REPORT.md'), '# Old QA\n');
  });

  it('Orchestrator skips visual_reviewer automatically when hasUi=false (CLI-only Python project)', async () => {
    const company: Company = {
      id: 'comp-cli',
      slug: 'software-house',
      name: 'Poh Software House',
      domain_type: 'software_house',
      workflow_graph: {
        nodes: [
          { id: 'backend_dev', position: { x: 0, y: 0 }, data: { role_key: 'backend_dev' } },
          { id: 'qa_engineer', position: { x: 100, y: 0 }, data: { role_key: 'qa_engineer' } },
          { id: 'visual_reviewer', position: { x: 200, y: 0 }, data: { role_key: 'visual_reviewer' } },
          { id: 'devops_release', position: { x: 300, y: 0 }, data: { role_key: 'devops_release' } },
        ],
        edges: [
          { id: 'e1', source: 'backend_dev', target: 'qa_engineer' },
          { id: 'e2', source: 'qa_engineer', target: 'visual_reviewer' },
          { id: 'e3', source: 'visual_reviewer', target: 'devops_release' },
        ],
      },
    };

    const projectState: Project = {
      id: 'proj-cli-skip-vis',
      company_id: company.id,
      worker_id: null,
      slug: 'cli-skip-vis',
      title: 'CSV Parser CLI',
      prompt: 'Build a Python CLI tool to parse CSV into JSON (no UI)',
      status: 'queued',
      current_node_id: 'backend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const agents = [
      makeAgent('backend_dev', ['read_file', 'write_file', 'run_test']),
      makeAgent('qa_engineer', ['terminal_whitelist', 'process_manager']),
      makeAgent('visual_reviewer', ['playwright_qa', 'upload_webp']),
      makeAgent('devops_release', ['git_manager', 'github_pr']),
    ];

    const visitedRoles: string[] = [];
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
      workerId: 'w-cli',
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
    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-key',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            id: 'cmpl-be-cli',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    requiresBackend: true,
                    summary: 'Created Python CLI parser.',
                    files: [
                      {
                        path: 'cli.py',
                        content: 'import sys, json\ndef parse(): return json.dumps({"ok": True})\n',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const orchestrator = new Orchestrator({
      workerId: 'w-cli',
      workspaceRoot: tempRoot,
      hybridContext,
      pauseController,
      modelRouter,
      processManager,
      store: {
        async claimNextQueuedProject(workerId) {
          if (projectState.status !== 'queued') return null;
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
        async updateProject(_id, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    orchestrator.registerAgentHandler('backend_dev', new BackendDevAgent());
    orchestrator.registerAgentHandler('qa_engineer', {
      async execute() {
        visitedRoles.push('qa_engineer');
        return {
          decision: 'next',
          nextNodeId: 'visual_reviewer',
          summary: 'QA passed Python CLI.',
        };
      },
    });
    orchestrator.registerAgentHandler('visual_reviewer', {
      async execute() {
        visitedRoles.push('visual_reviewer');
        return { decision: 'next', summary: 'Should not execute' };
      },
    });
    orchestrator.registerAgentHandler('devops_release', {
      async execute() {
        visitedRoles.push('devops_release');
        return { decision: 'done', projectStatusUpdate: 'done', summary: 'CLI released.' };
      },
    });

    await orchestrator.processNextQueuedProject();
    assert.equal(projectState.status, 'done');
    assert.equal(visitedRoles.includes('visual_reviewer'), false);
    assert.deepEqual(visitedRoles, ['qa_engineer', 'devops_release']);
  });

  it('Orchestrator locks css_only retryScope and auto-rolls back broken HTML if severe new_pageerror regression appears', async () => {
    const company: Company = {
      id: 'comp-rollback-e2e',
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
          { id: 'e1', source: 'frontend_dev', target: 'visual_reviewer' },
          { id: 'e2', source: 'visual_reviewer', target: 'devops_release' },
          { id: 'e3', source: 'visual_reviewer', target: 'frontend_dev', data: { kind: 'retry' } },
        ],
      },
    };

    const projectState: Project = {
      id: 'proj-rb-e2e',
      company_id: company.id,
      worker_id: null,
      slug: 'rollback-e2e',
      title: 'Dark Showcase',
      prompt: 'Simple dark UI page',
      status: 'queued',
      current_node_id: 'frontend_dev',
      retry_count: 0,
      branch_name: null,
      pr_url: null,
      local_port: null,
    };

    const sandbox = new FileSandboxTool({
      workspaceRoot: tempRoot,
      companySlug: company.slug,
      projectSlug: projectState.slug,
    });
    await sandbox.ensureProjectDir();
    await sandbox.writeFile('public/index.html', '<!doctype html><html><body><h1>Good</h1></body></html>\n');
    await sandbox.writeFile('public/styles.css', 'h1 { font-size: 32px; color: #fff; }\n');

    const observedScopes: Array<string | undefined> = [];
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
      workerId: 'w-rb',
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

    const modelRouter = new ModelRouter({
      rateLimiter: new RateLimiter({
        providers: { gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 1_000 } },
      }),
      ollamaClient: new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        listLocalModels: async () => [],
      }),
      geminiApiKey: 'mock-key',
      fetchFn: async () => new Response('{}', { status: 200 }),
    });

    const orchestrator = new Orchestrator({
      workerId: 'w-rb',
      workspaceRoot: tempRoot,
      hybridContext,
      pauseController,
      modelRouter,
      processManager,
      store: {
        async claimNextQueuedProject(workerId) {
          if (projectState.status !== 'queued') return null;
          projectState.status = 'running';
          projectState.worker_id = workerId;
          return { ...projectState };
        },
        async loadCompany() {
          return company;
        },
        async loadCompanyAgents() {
          return [
            makeAgent('frontend_dev', ['read_file', 'write_file', 'run_build']),
            makeAgent('visual_reviewer', ['playwright_qa', 'upload_webp']),
            makeAgent('devops_release', ['git_manager', 'github_pr']),
          ];
        },
        async updateProject(_id, patch: ProjectStatusPatch) {
          Object.assign(projectState, patch);
        },
        async subscribeQueuedProjects() {
          return async () => undefined;
        },
      },
    });

    let feTurn = 0;
    const frontendStubHandler: AgentStepHandler = {
      async execute(ctx) {
        feTurn += 1;
        observedScopes.push(ctx.sandbox.retryScope);
        if (feTurn === 1) {
          return { decision: 'next', summary: 'Initial UI ok.' };
        }
        if (feTurn === 2) {
          // On retry triggered only for typography, sandbox enforces css_only!
          await assert.rejects(
            () => ctx.sandbox.writeFile('public/index.html', '<h1>Corrupt</h1>'),
            /FILE_OWNERSHIP_DENIED/,
          );
          await ctx.sandbox.writeFile('public/styles.css', 'h1 { font-size: 48px; color: #fff; }\n');
          // Simulate external corruption that triggers new_pageerror so we also verify auto-rollback
          await sandbox.writeFile('public/index.html', '<h1>Broken By External Bug</h1>\n');
          return { decision: 'next', summary: 'Updated CSS' };
        }
        // feTurn === 3 arrives right after auto-rollback already restored public/index.html!
        return { decision: 'next', summary: 'Verified rolled-back UI' };
      },
    };

    let visTurn = 0;
    const png = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer();
    void png;
    void FrontendDevAgent;
    void PlaywrightQaTool;
    void StorageCleanerTool;
    void ((): StorageCleanerStore | undefined => undefined);
    void ((): PlaywrightBrowserLike | undefined => undefined);
    void ((): InsertScreenshotRecordInput | undefined => undefined);

    orchestrator.registerAgentHandler('frontend_dev', frontendStubHandler);
    orchestrator.registerAgentHandler('visual_reviewer', {
      async execute() {
        visTurn += 1;
        if (visTurn === 1) {
          return {
            decision: 'retry',
            retryTargetNodeId: 'frontend_dev',
            retryScopeHint: 'css_only',
            runtimeHealth: {
              pageErrorCount: 0,
              consoleErrorCount: 0,
              hasBlankPage: false,
              hasPrimaryHeading: true,
              hasSyntaxError: false,
            },
            summary: 'Typography h1 is 32px, expected 48px.',
          };
        }
        if (visTurn === 2) {
          return {
            decision: 'retry',
            retryTargetNodeId: 'frontend_dev',
            runtimeHealth: {
              pageErrorCount: 1,
              consoleErrorCount: 0,
              hasBlankPage: false,
              hasPrimaryHeading: true,
              hasSyntaxError: false,
            },
            summary: 'Uncaught pageerror appeared after edit.',
          };
        }
        return { decision: 'next', nextNodeId: 'devops_release', summary: 'Clean pass.' };
      },
    });
    orchestrator.registerAgentHandler('devops_release', {
      async execute() {
        return { decision: 'done', projectStatusUpdate: 'done', summary: 'Done.' };
      },
    });

    await orchestrator.processNextQueuedProject();
    assert.equal(projectState.status, 'done');
    assert.equal(observedScopes[0], undefined);
    assert.equal(observedScopes[1], 'css_only');
    // public/index.html was automatically rolled back while public/styles.css kept h1 48px!
    assert.equal(
      await sandbox.readFile('public/index.html'),
      '<!doctype html><html><body><h1>Good</h1></body></html>\n',
    );
    assert.equal(
      await sandbox.readFile('public/styles.css'),
      'h1 { font-size: 48px; color: #fff; }\n',
    );
  });
});
