import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_SKILLS_MAX_CHARS,
  parseSkillMarkdown,
  selectSkillsForRole,
} from '../../skills/skill-loader.js';
import { retrieveLessonsForRole } from '../memory-retriever.js';
import {
  loadCompanyLessons,
  recordLessons,
  resolveMemoryRootDir,
} from '../memory-store.js';
import type { LessonEntry } from '../memory-types.js';
import {
  MAX_PROMOTED_RULES_PER_ROLE,
  getPromotedSkillFilePath,
  getPromotedSkillsDir,
  readPromotedFingerprints,
  syncPromotedSkillsForRole,
} from '../skill-promoter.js';

test('skill-promoter does not create file when hitCount < 3, promotes on >= 3, caps at Top 8, and is idempotent', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-promoter-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  try {
    // 1. hitCount < 3 -> no file created
    const belowThreshold: LessonEntry[] = [
      {
        id: 'les_1',
        roleKey: 'frontend_dev',
        category: 'typography',
        rule: 'Enforce 48px mobile h1 font-size at 390px.',
        fingerprint: 'typography:mobile-h1-48',
        stackTags: ['static-html'],
        keywords: ['390px', 'font'],
        hitCount: 2,
        createdAt: '2026-11-29T10:00:00.000Z',
        lastSeenAt: '2026-11-29T10:05:00.000Z',
      },
    ];

    const noPromo = await syncPromotedSkillsForRole({
      memoryRootDir,
      companySlug: 'software-house',
      roleKey: 'frontend_dev',
      lessons: belowThreshold,
    });
    assert.equal(noPromo.result.totalRulesInFile, 0);
    assert.equal(noPromo.result.filePath, null);
    assert.equal(
      existsSync(getPromotedSkillFilePath(memoryRootDir, 'software-house', 'frontend_dev')),
      false,
    );

    // 2. 10 lessons all >= 3 hits -> caps strictly at Top 8 ranked by hitCount desc then lastSeenAt desc
    const tenHotLessons: LessonEntry[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `les_hot_${idx}`,
      roleKey: 'frontend_dev',
      category: 'layout',
      rule: `Permanent layout rule #${idx} for distinct area_${idx}.`,
      fingerprint: `layout:hot-${idx}`,
      stackTags: ['static-html'],
      keywords: [`kw${idx}`],
      hitCount: 3 + (idx % 5), // highest hits: idx 4 & 9 (7x), 3 & 8 (6x), 2 & 7 (5x), 1 & 6 (4x); lowest: 0 & 5 (3x)
      createdAt: '2026-11-29T09:00:00.000Z',
      lastSeenAt: `2026-11-29T10:${String(10 + idx).padStart(2, '0')}:00.000Z`,
      // Pre-mark idx 0 as promoted to verify demotion clears promotedAt cleanly
      ...(idx === 0 ? { promotedAt: '2026-11-29T09:30:00.000Z' } : {}),
    }));

    const synced = await syncPromotedSkillsForRole({
      memoryRootDir,
      companySlug: 'software-house',
      roleKey: 'frontend_dev',
      lessons: tenHotLessons,
      nowIso: '2026-11-29T12:00:00.000Z',
    });

    assert.equal(synced.result.totalRulesInFile, MAX_PROMOTED_RULES_PER_ROLE);
    assert.ok(synced.result.filePath !== null && existsSync(synced.result.filePath));
    // Lowest-ranked idx 0 (hitCount 3) must be demoted and have promotedAt cleared
    const demotedEntry = synced.updatedLessons.find((e) => e.id === 'les_hot_0');
    assert.equal(demotedEntry?.promotedAt, undefined);
    // Top-ranked idx 9 (hitCount 7, latest timestamp) must be promoted
    const topEntry = synced.updatedLessons.find((e) => e.id === 'les_hot_9');
    assert.equal(topEntry?.promotedAt, '2026-11-29T12:00:00.000Z');

    // Frontmatter parses cleanly in skill-loader
    const fileContent = await readFile(synced.result.filePath, 'utf8');
    const parsedSkill = parseSkillMarkdown(fileContent, synced.result.filePath);
    assert.ok(parsedSkill !== null);
    assert.equal(parsedSkill.promoted, true);
    assert.equal(parsedSkill.priority, 15);
    assert.equal(parsedSkill.promotedFingerprints.length, MAX_PROMOTED_RULES_PER_ROLE);
    // Internal <!-- fp:... --> comment MUST be stripped from LLM-facing body
    assert.ok(!parsedSkill.body.includes('<!-- fp:'));

    // 3. Idempotent re-run produces identical file content and 0 newly promoted rules
    const rerun = await syncPromotedSkillsForRole({
      memoryRootDir,
      companySlug: 'software-house',
      roleKey: 'frontend_dev',
      lessons: synced.updatedLessons,
      nowIso: '2026-11-29T12:05:00.000Z',
    });
    assert.equal(rerun.result.newlyPromotedCount, 0);
    assert.equal(await readFile(synced.result.filePath, 'utf8'), fileContent);

    const fps = await readPromotedFingerprints(memoryRootDir, 'software-house', 'frontend_dev');
    assert.equal(fps.size, MAX_PROMOTED_RULES_PER_ROLE);
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});

test('End-to-End 3-hit auto-promotion creates promoted skill, loads dual-source skills <= 2,400 chars, and deduplicates memory-retriever', async () => {
  const tempWorkspace = await mkdtemp(path.join(os.tmpdir(), 'poh-e2e-promo-test-'));
  const memoryRootDir = resolveMemoryRootDir(tempWorkspace);

  try {
    const repeatedDraft = {
      roleKey: 'frontend_dev',
      category: 'typography' as const,
      rule: 'Enforce explicit 72px desktop and 48px mobile @media heading font-size matching DESIGN_TOKENS.json.',
      fingerprint: 'typography:enforce desktop mobile heading media',
      stackTags: ['static-html'],
      keywords: ['390px', 'font', 'typography', 'media'],
    };

    const oneOffDraft = {
      roleKey: 'frontend_dev',
      category: 'layout' as const,
      rule: 'Keep footer navigation links aligned neatly on narrow viewports.',
      fingerprint: 'layout:footer-nav-align',
      stackTags: ['static-html'],
      keywords: ['footer', 'navigation'],
    };

    // Hit 1 & 2 -> not promoted yet
    await recordLessons({
      memoryRootDir,
      companySlug: 'acme',
      drafts: [repeatedDraft, oneOffDraft],
      nowIso: '2026-11-29T10:00:00.000Z',
    });
    await recordLessons({
      memoryRootDir,
      companySlug: 'acme',
      drafts: [repeatedDraft],
      nowIso: '2026-11-29T10:10:00.000Z',
    });
    const promotedFile = getPromotedSkillFilePath(memoryRootDir, 'acme', 'frontend_dev');
    assert.equal(existsSync(promotedFile), false);

    // Hit 3 -> auto-promoted immediately!
    const thirdRecord = await recordLessons({
      memoryRootDir,
      companySlug: 'acme',
      drafts: [repeatedDraft],
      nowIso: '2026-11-29T10:20:00.000Z',
    });
    assert.equal(existsSync(promotedFile), true);
    assert.equal(thirdRecord.promotions?.length, 1);
    assert.equal(thirdRecord.promotions?.[0]?.newlyPromotedCount, 1);

    // Verify promotedAt persisted inside <company>-lessons.json
    const store = await loadCompanyLessons({ memoryRootDir, companySlug: 'acme' });
    const promotedEntry = store.lessons.find((l) => l.fingerprint === repeatedDraft.fingerprint);
    assert.equal(promotedEntry?.hitCount, 3);
    assert.equal(promotedEntry?.promotedAt, '2026-11-29T10:20:00.000Z');

    // Dual-source skill-loader loads BOTH Promoted Skill AND Built-in Skill <= 2,400 chars
    const promotedDir = getPromotedSkillsDir(memoryRootDir, 'acme');
    const skillRes = await selectSkillsForRole({
      roleKey: 'frontend_dev',
      detectedStacks: ['static-html'],
      triggerKeywords: ['390px', 'font', 'responsive'],
      extraSkillDirs: [promotedDir],
    });
    assert.ok(skillRes.markdown.length <= DEFAULT_SKILLS_MAX_CHARS);
    assert.ok(skillRes.selected.some((s) => s.promoted === true && s.id === 'promoted-frontend_dev'));
    assert.ok(skillRes.selected.some((s) => s.promoted === false && s.id === 'frontend-responsive-layout'));
    assert.ok(skillRes.markdown.includes('72px desktop and 48px mobile'));
    assert.ok(!skillRes.markdown.includes('<!-- fp:'));
    assert.ok(skillRes.loadedPromotedFingerprints.includes(repeatedDraft.fingerprint));

    // Zero-Duplication Token Guard: memory-retriever skips promoted rule & keeps non-promoted rule
    const lessonsRes = await retrieveLessonsForRole({
      memoryRootDir,
      companySlug: 'acme',
      roleKey: 'frontend_dev',
      stackTags: ['static-html'],
      promptText: 'responsive mobile 390px typography footer navigation',
      excludeFingerprints: new Set(skillRes.loadedPromotedFingerprints),
      excludePromoted: true,
    });
    assert.equal(lessonsRes.lessons.length, 1);
    assert.equal(lessonsRes.lessons[0]?.entry.fingerprint, oneOffDraft.fingerprint);
    assert.ok(!lessonsRes.markdown.includes('72px desktop and 48px mobile'));
    assert.ok(lessonsRes.markdown.includes('footer navigation links'));
  } finally {
    await rm(tempWorkspace, { recursive: true, force: true });
  }
});
