import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LessonEntry, SkillPromotionResult } from './memory-types.js';
import {
  ARCHIVE_AFTER_CLEAN_RUNS,
  MAX_PROMOTED_RULES_PER_ROLE as GOVERNOR_MAX_PROMOTED_RULES_PER_ROLE,
  computeLessonUtilityScore,
} from './rule-governor.js';

export const PROMOTION_THRESHOLD = 3;
export const MAX_PROMOTED_RULES_PER_ROLE = GOVERNOR_MAX_PROMOTED_RULES_PER_ROLE;
export const PROMOTED_SKILLS_SUBDIR = 'promoted-skills';
const MAX_PROMOTED_TRIGGERS = 16;

const FINGERPRINT_COMMENT_REGEX = /<!--\s*fp:([^\s>]+)\s*-->/g;

export function sanitizePromotionSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Returns `<memoryRootDir>/promoted-skills/<sanitizedCompanySlug>`,
 * strictly outside project Git repositories and outside `apps/worker/skills/`.
 */
export function getPromotedSkillsDir(memoryRootDir: string, companySlug: string): string {
  const safeCompany = sanitizePromotionSegment(companySlug, 'default-company');
  const resolvedRoot = path.resolve(memoryRootDir, PROMOTED_SKILLS_SUBDIR);
  const candidate = path.resolve(resolvedRoot, safeCompany);
  const rel = path.relative(resolvedRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe promoted skills directory for company "${companySlug}".`);
  }
  return candidate;
}

export function getPromotedSkillFilePath(
  memoryRootDir: string,
  companySlug: string,
  roleKey: string,
): string {
  const dir = getPromotedSkillsDir(memoryRootDir, companySlug);
  const safeRole = sanitizePromotionSegment(roleKey, 'agent');
  const candidate = path.resolve(dir, `${safeRole}.md`);
  const rel = path.relative(dir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe promoted skill file path for role "${roleKey}".`);
  }
  return candidate;
}

export function extractFingerprintsFromPromotedMarkdown(markdown: string): string[] {
  const found = new Set<string>();
  for (const match of markdown.matchAll(FINGERPRINT_COMMENT_REGEX)) {
    const encoded = match[1]?.trim();
    if (encoded !== undefined && encoded.length > 0) {
      try {
        found.add(decodeURIComponent(encoded));
      } catch {
        found.add(encoded);
      }
    }
  }
  return Array.from(found);
}

export function stripFingerprintComments(markdown: string): string {
  return markdown.replace(/\s*<!--\s*fp:[^\s>]+\s*-->/g, '').trim();
}

export async function readPromotedFingerprints(
  memoryRootDir: string,
  companySlug: string,
  roleKey: string,
): Promise<Set<string>> {
  const filePath = getPromotedSkillFilePath(memoryRootDir, companySlug, roleKey);
  if (!existsSync(filePath)) {
    return new Set<string>();
  }
  try {
    const content = await readFile(filePath, 'utf8');
    return new Set<string>(extractFingerprintsFromPromotedMarkdown(content));
  } catch {
    return new Set<string>();
  }
}

function collectMergedTriggers(entries: readonly LessonEntry[]): string[] {
  const merged = new Set<string>();
  for (const entry of entries) {
    for (const kw of entry.keywords) {
      const clean = kw.trim().toLowerCase().replace(/,/g, '');
      if (clean.length >= 2) merged.add(clean);
      if (merged.size >= MAX_PROMOTED_TRIGGERS) return Array.from(merged);
    }
    for (const tag of entry.stackTags) {
      const clean = tag.trim().toLowerCase().replace(/,/g, '');
      if (clean.length >= 2) merged.add(clean);
      if (merged.size >= MAX_PROMOTED_TRIGGERS) return Array.from(merged);
    }
  }
  return Array.from(merged);
}

export function renderPromotedSkillMarkdown(
  roleKey: string,
  entries: readonly LessonEntry[],
): string {
  const safeRole = sanitizePromotionSegment(roleKey, 'agent');
  const triggers = collectMergedTriggers(entries);
  const lines: string[] = [
    '---',
    `id: promoted-${safeRole}`,
    `roles: ${safeRole}`,
    'stacks: any',
    `triggers: ${triggers.length > 0 ? triggers.join(', ') : safeRole}`,
    'priority: 15',
    'promoted: true',
    '---',
    `# Learned Permanent Rules (${safeRole})`,
  ];

  for (const entry of entries) {
    const encodedFp = encodeURIComponent(entry.fingerprint);
    lines.push(`- [seen ${entry.hitCount}x] ${entry.rule} <!-- fp:${encodedFp} -->`);
  }

  return `${lines.join('\n')}\n`;
}

async function writeTextAtomically(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Deterministic 0-LLM Auto-Skill Promoter:
 * - Selects lessons for `roleKey` with `hitCount >= PROMOTION_THRESHOLD` (3) excluding decayed/superseded rules
 * - Ranks by utility score desc then `lastSeenAt` desc, capping at `MAX_PROMOTED_RULES_PER_ROLE` (6)
 * - Writes `<memoryRootDir>/promoted-skills/<companySlug>/<roleKey>.md` atomically & idempotently
 * - Sets `promotedAt` on promoted entries and clears `promotedAt` on any entry demoted out of Top 6
 */
export async function syncPromotedSkillsForRole(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly lessons: readonly LessonEntry[];
  readonly nowIso?: string;
  readonly nowMs?: number;
  readonly threshold?: number;
  readonly maxRules?: number;
}): Promise<{
  readonly updatedLessons: readonly LessonEntry[];
  readonly result: SkillPromotionResult;
}> {
  const threshold = options.threshold ?? PROMOTION_THRESHOLD;
  const maxRules = options.maxRules ?? MAX_PROMOTED_RULES_PER_ROLE;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = options.nowMs ?? (Date.parse(nowIso) || Date.now());
  const roleLower = options.roleKey.trim().toLowerCase();

  const eligible = options.lessons
    .filter(
      (entry) =>
        entry.roleKey.trim().toLowerCase() === roleLower &&
        entry.hitCount >= threshold &&
        entry.supersededByGuardrail !== true &&
        (entry.cleanRunsSinceLastHit ?? 0) < ARCHIVE_AFTER_CLEAN_RUNS,
    )
    .sort((a, b) => {
      const scoreDiff =
        computeLessonUtilityScore(b, nowMs) - computeLessonUtilityScore(a, nowMs);
      if (Math.abs(scoreDiff) > 1e-6) {
        return scoreDiff;
      }
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });

  const topEntries = eligible.slice(0, maxRules);
  const filePath = getPromotedSkillFilePath(
    options.memoryRootDir,
    options.companySlug,
    options.roleKey,
  );

  if (topEntries.length === 0) {
    // Clean up stale promoted file if all lessons dropped below threshold
    if (existsSync(filePath)) {
      try {
        await unlink(filePath);
      } catch {
        // Ignore cleanup failure
      }
    }

    const clearedLessons = options.lessons.map((entry) => {
      if (entry.roleKey.trim().toLowerCase() === roleLower && entry.promotedAt !== undefined) {
        const { promotedAt: _removed, ...rest } = entry;
        return rest;
      }
      return entry;
    });

    return {
      updatedLessons: clearedLessons,
      result: {
        roleKey: options.roleKey,
        promotedCount: 0,
        newlyPromotedCount: 0,
        totalRulesInFile: 0,
        filePath: null,
        promotedFingerprints: [],
      },
    };
  }

  const topIds = new Set(topEntries.map((e) => e.id));
  let newlyPromotedCount = 0;

  const updatedLessons = options.lessons.map((entry) => {
    if (entry.roleKey.trim().toLowerCase() !== roleLower) {
      return entry;
    }
    if (topIds.has(entry.id)) {
      if (entry.promotedAt === undefined) {
        newlyPromotedCount += 1;
        return { ...entry, promotedAt: nowIso };
      }
      return entry;
    }
    if (entry.promotedAt !== undefined) {
      // Demoted out of Top 8 -> clear promotedAt so memory-retriever can surface it again
      const { promotedAt: _removed, ...rest } = entry;
      return rest;
    }
    return entry;
  });

  const markdown = renderPromotedSkillMarkdown(options.roleKey, topEntries);

  // Idempotent atomic write: only touch disk if file doesn't exist or content changed
  let needsWrite = true;
  if (existsSync(filePath)) {
    try {
      const existing = await readFile(filePath, 'utf8');
      if (existing === markdown) {
        needsWrite = false;
      }
    } catch {
      needsWrite = true;
    }
  }

  if (needsWrite) {
    await writeTextAtomically(filePath, markdown);
  }

  return {
    updatedLessons,
    result: {
      roleKey: options.roleKey,
      promotedCount: topEntries.length,
      newlyPromotedCount,
      totalRulesInFile: topEntries.length,
      filePath,
      promotedFingerprints: topEntries.map((e) => e.fingerprint),
    },
  };
}
