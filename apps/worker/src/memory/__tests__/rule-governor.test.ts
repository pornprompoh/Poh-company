import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_ARCHIVED_ENTRIES_PER_COMPANY,
  archiveCompanyLessons,
  findArchivedByFingerprint,
  loadCompanyArchivedLessons,
  resolveCompanyArchiveFilePath,
} from '../memory-archive.js';
import {
  loadCompanyLessons,
  recordCleanProjectRun,
  recordLessons,
  resolveCompanyLessonsFilePath,
  resolveMemoryRootDir,
} from '../memory-store.js';
import type { LessonCategory, LessonEntry, LessonStoreFile } from '../memory-types.js';
import {
  ARCHIVE_AFTER_CLEAN_RUNS,
  MAX_ACTIVE_LESSONS_PER_ROLE,
  MAX_LESSONS_PER_CATEGORY_PER_ROLE,
  MAX_PROMOTED_RULES_PER_ROLE,
  applyCleanProjectRunDecay,
  computeLessonUtilityScore,
  consolidateRoleLessons,
  formatRuleGovernorSummaryLog,
  governCompanyLessons,
  isSupersededByCodeGuardrail,
} from '../rule-governor.js';
import { getPromotedSkillFilePath } from '../skill-promoter.js';

function makeEntry(overrides: Partial<LessonEntry> & { readonly id: string; readonly fingerprint: string }): LessonEntry {
  return {
    roleKey: 'frontend_dev',
    category: 'layout',
    rule: `Prevent issue ${overrides.id}`,
    stackTags: ['static-html'],
    keywords: ['layout'],
    hitCount: 1,
    createdAt: '2026-11-29T08:00:00.000Z',
    lastSeenAt: '2026-11-30T10:00:00.000Z',
    cleanRunsSinceLastHit: 0,
    ...overrides,
  };
}

test('consolidateRoleLessons merges semantically similar rules, sums hitCount, resets cleanRuns, and caps each category at 4', () => {
  const nowIso = '2026-11-30T12:00:00.000Z';
  const nowMs = Date.parse(nowIso);

  // 3 semantically similar rules in same (roleKey, category) -> should merge into 1 summing hits (2 + 3 + 1 = 6)
  const similarRules: LessonEntry[] = [
    makeEntry({
      id: 'sim_1',
      category: 'layout',
      rule: 'Prevent horizontal overflow on 390px mobile screens using box-sizing border-box and max-width 100%',
      fingerprint: 'layout:overflow-v1',
      hitCount: 2,
      stackTags: ['static-html'],
      keywords: ['overflow', '390px'],
      lastSeenAt: '2026-11-28T10:00:00.000Z',
      cleanRunsSinceLastHit: 5,
    }),
    makeEntry({
      id: 'sim_2',
      category: 'layout',
      rule: 'Prevent horizontal overflow on 390px mobile viewports using box-sizing border-box and max-width 100%',
      fingerprint: 'layout:overflow-v2',
      hitCount: 3,
      stackTags: ['css'],
      keywords: ['mobile', 'border-box'],
      lastSeenAt: '2026-11-30T11:00:00.000Z',
      cleanRunsSinceLastHit: 2,
    }),
    makeEntry({
      id: 'sim_3',
      category: 'layout',
      rule: 'Prevent horizontal overflow across 390px mobile screens using box-sizing border-box and max-width 100%',
      fingerprint: 'layout:overflow-v3',
      hitCount: 1,
      stackTags: ['node-esm'],
      keywords: ['responsive'],
      lastSeenAt: '2026-11-29T09:00:00.000Z',
      cleanRunsSinceLastHit: 4,
    }),
  ];

  const consolidatedSimilar = consolidateRoleLessons(similarRules, { nowMs });
  assert.equal(consolidatedSimilar.consolidatedCount, 2);
  assert.equal(consolidatedSimilar.lessons.length, 1);
  assert.equal(consolidatedSimilar.lessons[0]?.hitCount, 6);
  assert.equal(consolidatedSimilar.lessons[0]?.lastSeenAt, '2026-11-30T11:00:00.000Z');
  assert.equal(consolidatedSimilar.lessons[0]?.cleanRunsSinceLastHit, 0);
  assert.ok(consolidatedSimilar.lessons[0]?.stackTags.includes('static-html'));
  assert.ok(consolidatedSimilar.lessons[0]?.stackTags.includes('css'));
  assert.ok(consolidatedSimilar.lessons[0]?.stackTags.includes('node-esm'));

  // 6 distinct rules in one (roleKey, category) -> capped at MAX_LESSONS_PER_CATEGORY_PER_ROLE (4)
  const distinctSix: LessonEntry[] = [
    makeEntry({
      id: 'cat_1',
      category: 'api',
      rule: 'Always expose GET /api/health returning HTTP 200 status JSON payload.',
      fingerprint: 'api:health',
      hitCount: 5,
    }),
    makeEntry({
      id: 'cat_2',
      category: 'api',
      rule: 'Handle POST JSON body parsing safely with Content-Type validation and 400 fallback.',
      fingerprint: 'api:body-parse',
      hitCount: 4,
    }),
    makeEntry({
      id: 'cat_3',
      category: 'api',
      rule: 'Return 404 JSON error rather than serving index HTML on unknown REST routes.',
      fingerprint: 'api:404-json',
      hitCount: 3,
    }),
    makeEntry({
      id: 'cat_4',
      category: 'api',
      rule: 'Validate DELETE /:id parameter parsing before updating local persistence store.',
      fingerprint: 'api:delete-param',
      hitCount: 2,
    }),
    makeEntry({
      id: 'cat_5',
      category: 'api',
      rule: 'Include CORS headers cleanly when browser client queries local HTTP endpoint.',
      fingerprint: 'api:cors-headers',
      hitCount: 1,
    }),
    makeEntry({
      id: 'cat_6',
      category: 'api',
      rule: 'Serialize dates uniformly using ISO-8601 strings inside database responses.',
      fingerprint: 'api:iso-dates',
      hitCount: 1,
    }),
  ];

  const cappedCategory = consolidateRoleLessons(distinctSix, { nowMs });
  assert.equal(cappedCategory.lessons.length, MAX_LESSONS_PER_CATEGORY_PER_ROLE);
  assert.equal(cappedCategory.consolidatedCount, 2);
  // Overflow hitCounts (1 + 1) folded into top representative (5 + 2 = 7)
  const topApi = cappedCategory.lessons.find((l) => l.id === 'cat_1');
  assert.equal(topApi?.hitCount, 7);
});

test('governCompanyLessons enforces 25/role cap, 12-clean-run decay, and guardrail supersede detection', () => {
  const nowIso = '2026-11-30T12:00:00.000Z';
  const nowMs = Date.parse(nowIso);
  const categories: readonly LessonCategory[] = [
    'syntax', 'export', 'import', 'missing_asset', 'dom_sync',
    'runtime', 'typography', 'layout', 'api', 'qa', 'build', 'general',
  ];

  // 32 distinct lessons across 12 categories (<= 4 per category) -> 25 kept, 7 evicted by utility
  const thirtyTwoLessons: LessonEntry[] = Array.from({ length: 32 }, (_, idx) => {
    const category = categories[idx % categories.length]!;
    return makeEntry({
      id: `cap_${idx}`,
      category,
      rule: `Enforce topic${idx} widget${idx} metric${idx} clause${idx} selector${idx} policy${idx}.`,
      fingerprint: `${category}:distinct-${idx}`,
      keywords: [`topic${idx}`, `widget${idx}`],
      hitCount: 1 + (idx % 6),
      lastSeenAt: '2026-11-30T11:00:00.000Z',
    });
  });

  const capResult = governCompanyLessons(
    {
      version: 1,
      companySlug: 'software-house',
      updatedAt: nowIso,
      lessons: thirtyTwoLessons,
    },
    { nowIso, nowMs },
  );

  assert.equal(capResult.activeLessons.length, MAX_ACTIVE_LESSONS_PER_ROLE);
  assert.equal(capResult.toArchive.length, 7);
  assert.equal(capResult.stats.capacityEvictedCount, 7);
  assert.ok(capResult.toArchive.every((item) => item.archiveReason === 'capacity_eviction'));

  const minActiveScore = Math.min(
    ...capResult.activeLessons.map((l) => computeLessonUtilityScore(l, nowMs)),
  );
  const maxEvictedScore = Math.max(
    ...capResult.toArchive.map((l) => computeLessonUtilityScore(l, nowMs)),
  );
  assert.ok(minActiveScore >= maxEvictedScore);

  // Guardrail supersede check
  const supersededBackendCss = makeEntry({
    id: 'sup_1',
    roleKey: 'backend_dev',
    category: 'layout',
    rule: 'Do not overwrite public/styles.css or HTML files during backend API fixes.',
    fingerprint: 'layout:backend-no-css',
    hitCount: 4,
  });
  const validBackend404 = makeEntry({
    id: 'keep_1',
    roleKey: 'backend_dev',
    category: 'missing_asset',
    rule: 'Ensure static file routes in the server serve all referenced local assets without returning HTTP 404.',
    fingerprint: 'missing_asset:backend-serve-404',
    hitCount: 4,
  });
  assert.equal(isSupersededByCodeGuardrail(supersededBackendCss), true);
  assert.equal(isSupersededByCodeGuardrail(validBackend404), false);

  // Clean-run decay simulation: hit on run 8 resets to 0; unhit hits 12 and archives cleanly
  let rollingStore: LessonStoreFile = {
    version: 1,
    companySlug: 'software-house',
    updatedAt: nowIso,
    lessons: [
      makeEntry({
        id: 'decay_stale',
        rule: 'Legacy CSS check stale rule.',
        fingerprint: 'layout:stale-rule',
        cleanRunsSinceLastHit: 0,
      }),
      makeEntry({
        id: 'decay_rehit',
        rule: 'Recurring active check rule.',
        fingerprint: 'layout:active-rehit',
        cleanRunsSinceLastHit: 0,
      }),
      supersededBackendCss,
    ],
  };

  for (let run = 1; run <= ARCHIVE_AFTER_CLEAN_RUNS; run += 1) {
    const hitMap = new Map<string, ReadonlySet<string>>();
    if (run === 8) {
      hitMap.set('frontend_dev', new Set(['layout:active-rehit']));
    }
    rollingStore = applyCleanProjectRunDecay(rollingStore, hitMap, { nowIso });
  }

  const governedAfter12 = governCompanyLessons(rollingStore, { nowIso, nowMs });
  assert.equal(governedAfter12.stats.supersededCount, 1);
  assert.equal(governedAfter12.stats.decayedCount, 1);
  assert.equal(governedAfter12.activeLessons.length, 1);
  assert.equal(governedAfter12.activeLessons[0]?.id, 'decay_rehit');
  assert.equal(governedAfter12.activeLessons[0]?.cleanRunsSinceLastHit, 4);
  assert.ok(
    governedAfter12.toArchive.some(
      (a) => a.id === 'decay_stale' && a.archiveReason === 'clean_run_decay',
    ),
  );
  assert.ok(
    governedAfter12.toArchive.some(
      (a) => a.id === 'sup_1' && a.archiveReason === 'superseded_by_guardrail',
    ),
  );
});

test('End-to-End lifecycle: promote at 6-cap, archive after 12 clean runs (deleting stale .md), auto-revive on recurrence, and backward-compatible JSON', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-rule-governor-e2e-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  try {
    // 1. Legacy JSON without cleanRunsSinceLastHit must load & work backward-compatibly
    const lessonsFilePath = resolveCompanyLessonsFilePath(memoryRootDir, 'acme');
    const legacyDraft = {
      roleKey: 'frontend_dev',
      category: 'typography' as const,
      rule: 'Keep explicit 72px desktop and 48px mobile typography scale aligned with DESIGN_TOKENS.json.',
      fingerprint: 'typography:legacy-h1',
      stackTags: ['static-html'],
      keywords: ['typography', 'h1'],
    };

    // Hit 3 times -> promoted!
    for (let i = 0; i < 3; i += 1) {
      await recordLessons({
        memoryRootDir,
        companySlug: 'acme',
        drafts: [legacyDraft],
        nowIso: `2026-11-30T10:0${i}:00.000Z`,
      });
    }

    const promotedPath = getPromotedSkillFilePath(memoryRootDir, 'acme', 'frontend_dev');
    assert.equal(existsSync(promotedPath), true);
    assert.equal(MAX_PROMOTED_RULES_PER_ROLE, 6);

    // Strip cleanRunsSinceLastHit from JSON manually to prove old-format backward compatibility
    const currentRaw = JSON.parse(await (await import('node:fs/promises')).readFile(lessonsFilePath, 'utf8')) as {
      version: 1;
      companySlug: string;
      updatedAt: string;
      lessons: Array<Record<string, unknown>>;
    };
    for (const item of currentRaw.lessons) {
      delete item.cleanRunsSinceLastHit;
    }
    await writeFile(lessonsFilePath, JSON.stringify(currentRaw, null, 2), 'utf8');

    // 2. Run 12 clean completed projects -> promoted rule decays, moves to archive/, and deletes empty promoted .md
    for (let run = 1; run <= ARCHIVE_AFTER_CLEAN_RUNS; run += 1) {
      await recordCleanProjectRun('acme', new Map(), memoryRootDir, {
        nowIso: `2026-11-30T11:${String(run).padStart(2, '0')}:00.000Z`,
      });
    }

    const activeAfterDecay = await loadCompanyLessons({ memoryRootDir, companySlug: 'acme' });
    assert.equal(activeAfterDecay.lessons.length, 0);
    assert.equal(existsSync(promotedPath), false, 'Stale promoted skill file must be deleted when 0 rules remain');

    const archiveFilePath = resolveCompanyArchiveFilePath(memoryRootDir, 'acme');
    assert.equal(existsSync(archiveFilePath), true);
    const archivedMatch = await findArchivedByFingerprint({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      fingerprint: legacyDraft.fingerprint,
    });
    assert.ok(archivedMatch !== null);
    assert.equal(archivedMatch.archiveReason, 'clean_run_decay');
    assert.equal(archivedMatch.hitCount, 3);

    // 3. Error recurs in future project -> Auto-Revives back into active store with hitCount=4 and cleanRunsSinceLastHit=0
    const reviveRes = await recordLessons({
      memoryRootDir,
      companySlug: 'acme',
      drafts: [legacyDraft],
      nowIso: '2026-11-30T12:00:00.000Z',
    });
    assert.equal(reviveRes.governance?.revivedCount, 1);

    const activeAfterRevive = await loadCompanyLessons({ memoryRootDir, companySlug: 'acme' });
    assert.equal(activeAfterRevive.lessons.length, 1);
    assert.equal(activeAfterRevive.lessons[0]?.hitCount, 4);
    assert.equal(activeAfterRevive.lessons[0]?.cleanRunsSinceLastHit, 0);
    assert.equal(existsSync(promotedPath), true, 'Revived high-hit rule restores promoted skill');

    const archivedAfterRevive = await findArchivedByFingerprint({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      fingerprint: legacyDraft.fingerprint,
    });
    assert.equal(archivedAfterRevive, null);

    // 4. Archive cap (200 entries max per company) & summary log helper
    const overflowArchived = Array.from({ length: 215 }, (_, idx) => ({
      ...makeEntry({
        id: `arch_${idx}`,
        fingerprint: `general:arch-${idx}`,
        rule: `Archived rule #${idx}`,
      }),
      archivedAt: `2026-11-30T09:${String(idx % 60).padStart(2, '0')}:00.000Z`,
      archiveReason: 'clean_run_decay' as const,
    }));
    const archiveFile = await archiveCompanyLessons({
      memoryRootDir,
      companySlug: 'cap-test',
      entries: overflowArchived,
    });
    assert.equal(archiveFile.archivedLessons.length, MAX_ARCHIVED_ENTRIES_PER_COMPANY);
    const loadedArchive = await loadCompanyArchivedLessons({
      memoryRootDir,
      companySlug: 'cap-test',
    });
    assert.equal(loadedArchive.archivedLessons.length, MAX_ARCHIVED_ENTRIES_PER_COMPANY);

    const logLine = formatRuleGovernorSummaryLog('software-house', {
      consolidatedCount: 1,
      archivedCount: 2,
      activeCount: 14,
      promotedCount: 4,
      supersededCount: 1,
      decayedCount: 1,
      capacityEvictedCount: 0,
      revivedCount: 0,
    });
    assert.ok(logLine.startsWith('[rule-governor] software-house:'));
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});
