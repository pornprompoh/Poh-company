import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractLessonsDeterministically, sanitizeLessonRule } from '../lesson-extractor.js';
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

    // 3. Enforce per-role cap of 30 lessons (genuinely distinct rules so Jaccard stays low)
    const domains = [
      'navbar', 'footer', 'sidebar', 'modal', 'tooltip', 'carousel', 'accordion',
      'dropdown', 'pagination', 'breadcrumb', 'calendar', 'datepicker', 'slider',
      'switch', 'checkbox', 'radio', 'textarea', 'combobox', 'popover', 'drawer',
      'toast', 'banner', 'badge', 'avatar', 'skeleton', 'spinner', 'stepper',
      'timeline', 'treeview', 'datagrid', 'sparkline', 'heatmap', 'kanban', 'gantt', 'ribbon',
    ];
    const manyDrafts = domains.map((domain, idx) => ({
      roleKey: 'frontend_dev',
      category: 'layout' as const,
      rule: `Stabilize ${domain} spacing_${idx} height_${idx} alignment_${idx} padding_${idx} border_${idx}.`,
      fingerprint: `layout:unique-${domain}-${idx}`,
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
