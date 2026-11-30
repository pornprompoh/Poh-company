import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Company, Project } from '@poh-company/shared';
import { HybridContextService } from '../../engine/hybrid-context.js';
import { Orchestrator } from '../../engine/orchestrator.js';
import { PauseController } from '../../engine/pause-controller.js';
import { ModelRouter } from '../../llm/model-router.js';
import { OllamaClient } from '../../llm/ollama-client.js';
import { RateLimiter } from '../../llm/rate-limiter.js';
import { ProcessManagerTool } from '../../tools/process-manager.tool.js';
import {
  extractGenericUnknownErrorLesson,
  extractLessonsDeterministically,
  sanitizeLessonRule,
} from '../lesson-extractor.js';
import {
  DEFAULT_MEMORY_MAX_CHARS,
  retrieveLessonsForRole,
} from '../memory-retriever.js';
import {
  MAX_LESSONS_PER_ROLE,
  computeTokenJaccardSimilarity,
  loadCompanyLessons,
  recordLessons,
  resolveCompanyLessonsFilePath,
  resolveMemoryRootDir,
} from '../memory-store.js';
import { getPromotedSkillFilePath } from '../skill-promoter.js';

test('memory-store persists atomically outside project repo, deduplicates via fingerprint/Jaccard, enforces 30/role cap, and recovers from corrupt JSON', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-memory-store-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  try {
    assert.ok(memoryRootDir.endsWith('.poh-memory'));

    // 1. Record initial lesson
    const first = await recordLessons({
      memoryRootDir,
      companySlug: 'software-house',
      drafts: [
        {
          roleKey: 'backend_dev',
          category: 'export',
          rule: "Always export 'createAppServer' from 'server.mjs' to satisfy API_CONTRACT.json.",
          fingerprint: 'export:always export createappserver from server mjs',
          stackTags: ['node-esm'],
          keywords: ['createappserver', 'export', 'server'],
        },
      ],
      nowIso: '2026-11-29T10:00:00.000Z',
    });
    assert.equal(first.addedCount, 1);
    assert.equal(first.updatedCount, 0);

    // 2. Duplicate via high Jaccard similarity (different fingerprint) -> increments hitCount instead of duplicating
    assert.ok(
      computeTokenJaccardSimilarity(
        "Always export 'createAppServer' from 'server.mjs' to satisfy API_CONTRACT.json.",
        "Always export 'createAppServer' from 'server.mjs' to satisfy API_CONTRACT.json contract.",
      ) >= 0.72,
    );
    const second = await recordLessons({
      memoryRootDir,
      companySlug: 'software-house',
      drafts: [
        {
          roleKey: 'backend_dev',
          category: 'export',
          rule: "Always export 'createAppServer' from 'server.mjs' to satisfy API_CONTRACT.json contract.",
          fingerprint: 'export:different-fp',
          stackTags: ['node-test'],
          keywords: ['contract'],
        },
      ],
      nowIso: '2026-11-29T11:00:00.000Z',
    });
    assert.equal(second.addedCount, 0);
    assert.equal(second.updatedCount, 1);
    assert.equal(second.totalLessons, 1);

    const loaded = await loadCompanyLessons({ memoryRootDir, companySlug: 'software-house' });
    assert.equal(loaded.lessons[0]?.hitCount, 2);
    assert.ok(loaded.lessons[0]?.stackTags.includes('node-esm'));
    assert.ok(loaded.lessons[0]?.stackTags.includes('node-test'));

    // 3. Enforce per-role cap of 25 active lessons (spread across multiple categories so 4/category cap allows 25+ before role eviction)
    const domains = [
      'navbar', 'footer', 'sidebar', 'modal', 'tooltip', 'carousel', 'accordion',
      'dropdown', 'pagination', 'breadcrumb', 'calendar', 'datepicker', 'slider',
      'switch', 'checkbox', 'radio', 'textarea', 'combobox', 'popover', 'drawer',
      'toast', 'banner', 'badge', 'avatar', 'skeleton', 'spinner', 'stepper',
      'timeline', 'treeview', 'datagrid', 'sparkline', 'heatmap', 'kanban', 'gantt', 'ribbon',
    ];
    const spreadCategories = [
      'syntax', 'export', 'import', 'missing_asset', 'dom_sync',
      'runtime', 'typography', 'layout', 'api', 'qa', 'build', 'general',
    ] as const;
    const manyDrafts = domains.map((domain, idx) => ({
      roleKey: 'frontend_dev',
      category: spreadCategories[idx % spreadCategories.length]!,
      rule: `Stabilize ${domain} spacing${idx} height${idx} alignment${idx} padding${idx} border${idx}.`,
      fingerprint: `${spreadCategories[idx % spreadCategories.length]!}:unique-${domain}-${idx}`,
      stackTags: ['static-html'],
      keywords: [domain],
    }));
    await recordLessons({
      memoryRootDir,
      companySlug: 'software-house',
      drafts: manyDrafts,
      nowIso: '2026-11-29T12:00:00.000Z',
    });
    const afterCap = await loadCompanyLessons({ memoryRootDir, companySlug: 'software-house' });
    const feCount = afterCap.lessons.filter((l) => l.roleKey === 'frontend_dev').length;
    assert.equal(feCount, MAX_LESSONS_PER_ROLE);

    // 4. Corrupt JSON recovery (must not throw)
    const filePath = resolveCompanyLessonsFilePath(memoryRootDir, 'software-house');
    await writeFile(filePath, '{ broken json !!!', 'utf8');
    const recovered = await loadCompanyLessons({ memoryRootDir, companySlug: 'software-house' });
    assert.equal(recovered.lessons.length, 0);
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});

test('lesson-extractor converts Self-Check issues, Visual violations, and QA feedback deterministically without leaking local paths', () => {
  const sanitized = sanitizeLessonRule(
    'Failed at D:\\Project\\Poh-company\\secret\\server.mjs and /Users/alice/app.js with   extra   spaces',
  );
  assert.ok(!sanitized.includes('D:\\Project'));
  assert.ok(!sanitized.includes('/Users/alice'));
  assert.ok(sanitized.length <= 180);

  const selfCheckDrafts = extractLessonsDeterministically({
    roleKey: 'backend_dev',
    stackTags: ['node-esm'],
    selfCheckIssues: [
      {
        category: 'export',
        file: 'server.mjs',
        message: 'Missing required export "createAppServer" in "server.mjs" per API_CONTRACT.json.',
      },
      {
        category: 'syntax',
        file: 'src/routes.mjs',
        message: 'Unexpected token',
      },
    ],
  });
  assert.equal(selfCheckDrafts.length, 2);
  assert.equal(selfCheckDrafts[0]?.category, 'export');
  assert.ok(selfCheckDrafts[0]?.rule.includes('createAppServer'));
  assert.ok(selfCheckDrafts[0]!.rule.length <= 180);

  const visualDrafts = extractLessonsDeterministically({
    roleKey: 'frontend_dev',
    stackTags: ['static-html'],
    retrySourceRole: 'visual_reviewer',
    retryFeedback:
      'Visual Reviewer Deterministic Audit failed: [390px] typography (h1): actual 72px, expected 48px; Horizontal overflow detected.',
  });
  assert.ok(visualDrafts.some((d) => d.category === 'typography'));
  assert.ok(visualDrafts.some((d) => d.category === 'layout'));
});

test('memory-retriever ranks by stack, keyword overlap, hitCount, and recency within 1,200-char cap', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-memory-retrieve-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  try {
    await recordLessons({
      memoryRootDir,
      companySlug: 'acme',
      drafts: [
        {
          roleKey: 'frontend_dev',
          category: 'typography',
          rule: 'Enforce 72px desktop and 48px mobile h1 font-size via @media matching DESIGN_TOKENS.json.',
          fingerprint: 'typography:h1-media',
          stackTags: ['static-html'],
          keywords: ['typography', 'font', '390px', 'mobile', 'media'],
        },
        {
          roleKey: 'frontend_dev',
          category: 'build',
          rule: 'Check Vite config base path before running production build.',
          fingerprint: 'build:vite-base',
          stackTags: ['react', 'vite'],
          keywords: ['vite', 'build'],
        },
        {
          roleKey: 'backend_dev',
          category: 'export',
          rule: 'Always export createAppServer from server.mjs.',
          fingerprint: 'export:createappserver',
          stackTags: ['node-esm'],
          keywords: ['createappserver'],
        },
      ],
      nowIso: '2026-11-29T12:00:00.000Z',
    });

    const retrieved = await retrieveLessonsForRole({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      promptText: 'Build a responsive mobile 390px landing page with exact typography font',
      nowMs: Date.parse('2026-11-29T12:30:00.000Z'),
    });

    assert.equal(retrieved.lessons.length, 2);
    // Typography rule matching static-html + keywords MUST rank #1 ahead of Vite rule
    assert.equal(retrieved.lessons[0]?.entry.category, 'typography');
    assert.ok(retrieved.markdown.startsWith('## Lessons Learned'));
    assert.ok(retrieved.markdown.length <= DEFAULT_MEMORY_MAX_CHARS);
    // Never leaks backend_dev lessons into frontend_dev
    assert.ok(!retrieved.markdown.includes('createAppServer'));

    // Enforce tight custom maxChars budget
    const tightlyCapped = await retrieveLessonsForRole({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      maxChars: 170,
    });
    assert.ok(tightlyCapped.markdown.length <= 170);
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});

test('lesson-extractor detects missing_asset patterns cleanly without leaking localhost/ports and deduplicates HTML + 404 lessons', () => {
  const visual404Drafts = extractLessonsDeterministically({
    roleKey: 'frontend_dev',
    stackTags: ['static-html'],
    retrySourceRole: 'visual_reviewer',
    retryFeedback:
      'Visual Reviewer Deterministic Audit failed (1 blocking error(s)): Local asset/API request failed with HTTP 404: [http://127.0.0.1:4100/index.js](http://127.0.0.1:4100/index.js)',
    source: 'loop_ceiling_pause',
  });

  assert.equal(visual404Drafts.length, 1);
  assert.equal(visual404Drafts[0]?.category, 'missing_asset');
  assert.ok(visual404Drafts[0]!.rule.length <= 180);
  assert.equal(visual404Drafts[0]?.rule.includes('127.0.0.1'), false);
  assert.equal(visual404Drafts[0]?.rule.includes('4100'), false);

  const htmlCheckDrafts = extractLessonsDeterministically({
    roleKey: 'frontend_dev',
    stackTags: ['static-html'],
    selfCheckIssues: [
      {
        category: 'missing_asset',
        file: 'index.html',
        line: 12,
        message: 'Broken local asset reference "index.js" in index.html:12. File does not exist in workspace.',
      },
    ],
  });

  assert.equal(htmlCheckDrafts.length, 1);
  assert.equal(htmlCheckDrafts[0]?.category, 'missing_asset');
  assert.equal(htmlCheckDrafts[0]?.fingerprint, visual404Drafts[0]?.fingerprint);

  const backend404Drafts = extractLessonsDeterministically({
    roleKey: 'backend_dev',
    stackTags: ['node-esm'],
    retrySourceRole: 'visual_reviewer',
    retryFeedback: 'Failed to load resource: the server responded with a status of 404 http://localhost:4102/app.js',
    source: 'loop_ceiling_pause',
  });
  assert.equal(backend404Drafts.length, 1);
  assert.equal(backend404Drafts[0]?.category, 'missing_asset');
  assert.ok(backend404Drafts[0]!.rule.includes('static file routes'));
});

test('Orchestrator records preventive missing_asset lesson on loop_ceiling_pause and promotes after 3 occurrences', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-loop-memory-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  const company: Company = {
    id: 'comp-loop-mem',
    slug: 'love-mook-co',
    name: 'Love Mook Co',
    domain_type: 'software_house',
    workflow_graph: {
      nodes: [
        { id: 'frontend_dev', position: { x: 0, y: 0 }, data: { role_key: 'frontend_dev', label: 'FE' } },
        { id: 'visual_reviewer', position: { x: 100, y: 0 }, data: { role_key: 'visual_reviewer', label: 'Visual' } },
      ],
      edges: [
        { id: 'e-fe-vis', source: 'frontend_dev', target: 'visual_reviewer' },
        {
          id: 'e-vis-retry-fe',
          source: 'visual_reviewer',
          target: 'frontend_dev',
          data: { kind: 'retry', max_retries: 3 },
        },
      ],
    },
  };

  try {
    for (let runNum = 1; runNum <= 3; runNum += 1) {
      const projectState: Project = {
        id: `proj-loop-${runNum}`,
        company_id: company.id,
        worker_id: null,
        slug: `love-mook-${runNum}`,
        title: `Love Mook ${runNum}`,
        prompt: 'Build Love Mook card page',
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
      const processManager = new ProcessManagerTool();
      const pauseController = new PauseController({
        workerId: 'worker-mem-test',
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
        workerId: 'worker-mem-test',
        workspaceRoot: tempWorkspace,
        memoryRootDir,
        hybridContext,
        pauseController,
        modelRouter: new ModelRouter({
          rateLimiter: new RateLimiter(),
          ollamaClient: new OllamaClient({ baseUrl: 'http://127.0.0.1:11434' }),
        }),
        processManager,
        maxRetries: 3,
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
        async execute(ctx) {
          await ctx.sandbox.writeFile(
            'index.html',
            '<!doctype html><html><body><h1>Love Mook</h1><script src="index.js"></script></body></html>\n',
          );
          return { decision: 'next', summary: 'Updated card typography only.' };
        },
      });

      orchestrator.registerAgentHandler('visual_reviewer', {
        async execute() {
          return {
            decision: 'retry',
            retryTargetNodeId: 'frontend_dev',
            summary:
              'Visual Reviewer Deterministic Audit failed: Local asset/API request failed with HTTP 404: [http://127.0.0.1:4100/index.js](http://127.0.0.1:4100/index.js)',
          };
        },
      });

      await orchestrator.processNextQueuedProject();
      assert.equal(projectState.status, 'paused');
    }

    const stored = await loadCompanyLessons({ memoryRootDir, companySlug: company.slug });
    assert.equal(stored.lessons.length, 1);
    assert.equal(stored.lessons[0]?.roleKey, 'frontend_dev');
    assert.equal(stored.lessons[0]?.category, 'missing_asset');
    assert.equal(stored.lessons[0]?.hitCount, 3);
    assert.equal(stored.lessons[0]?.rule.includes('127.0.0.1'), false);

    // Hit count = 3 must trigger Auto-Skill Promotion automatically!
    const promotedSkillPath = getPromotedSkillFilePath(
      memoryRootDir,
      company.slug,
      'frontend_dev',
    );
    await access(promotedSkillPath);
    const promotedMd = await readFile(promotedSkillPath, 'utf8');
    assert.ok(promotedMd.includes('HTTP 404'));
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});

test('Generic Unknown-Error Fallback Extractor generalizes unseen errors cleanly without leaking local paths/ports and generates stable cross-project fingerprints', () => {
  const stackA = extractGenericUnknownErrorLesson({
    roleKey: 'backend_dev',
    rawErrorText:
      'RangeError: Maximum call stack size exceeded at D:\\poh-company\\software-house\\app\\src\\calc.js:44',
    stackTags: ['node-esm'],
    retrySourceRole: 'qa_engineer',
  });
  const stackB = extractGenericUnknownErrorLesson({
    roleKey: 'backend_dev',
    rawErrorText:
      'RangeError: Maximum call stack size exceeded at /Users/dev/other-project/utils/tree.js:128:12',
    stackTags: ['node-esm'],
  });

  assert.ok(stackA !== null);
  assert.ok(stackB !== null);
  assert.equal(stackA.category, 'runtime');
  assert.ok(stackA.rule.length <= 180);
  assert.equal(stackA.rule.includes('D:\\'), false);
  assert.equal(stackB.rule.includes('/Users/'), false);
  assert.equal(stackA.fingerprint, stackB.fingerprint);
  assert.ok(stackA.fingerprint.startsWith('generic:rangeerror:'));

  const corsA = extractLessonsDeterministically({
    roleKey: 'frontend_dev',
    retrySourceRole: 'visual_reviewer',
    retryFeedback:
      'CORS policy blocked request from [http://127.0.0.1:4100](http://127.0.0.1:4100)',
  });
  const corsB = extractLessonsDeterministically({
    roleKey: 'frontend_dev',
    retrySourceRole: 'visual_reviewer',
    retryFeedback: 'CORS policy blocked request from http://localhost:5173/dashboard',
  });

  assert.equal(corsA.length, 1);
  assert.equal(corsB.length, 1);
  assert.ok(corsA[0]!.rule.length <= 180);
  assert.equal(corsA[0]!.rule.includes('127.0.0.1'), false);
  assert.equal(corsA[0]!.rule.includes('4100'), false);
  assert.equal(corsA[0]!.fingerprint, corsB[0]!.fingerprint);
  assert.ok(corsA[0]!.fingerprint.startsWith('generic:cors:'));
});
