import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  LessonCategory,
  LessonDraft,
  LessonEntry,
  LessonStoreFile,
  RecordLessonsResult,
  SkillPromotionResult,
} from './memory-types.js';
import {
  MAX_PROMOTED_RULES_PER_ROLE,
  PROMOTION_THRESHOLD,
  syncPromotedSkillsForRole,
} from './skill-promoter.js';

export const MEMORY_FOLDER_NAME = '.poh-memory';
export const MAX_LESSONS_PER_ROLE = 30;
export const DEDUPE_JACCARD_THRESHOLD = 0.72;
const MAX_RULE_CHARS = 180;

const VALID_CATEGORIES = new Set<LessonCategory>([
  'syntax',
  'export',
  'import',
  'missing_asset',
  'typography',
  'layout',
  'api',
  'qa',
  'build',
  'general',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolves the memory store root OUTSIDE individual project Git repositories
 * (`<WORKSPACE_ROOT>/.poh-memory/`) so memory files can never leak into PR commits.
 */
export function resolveMemoryRootDir(workspaceRoot: string): string {
  return path.resolve(workspaceRoot, MEMORY_FOLDER_NAME);
}

export function sanitizeCompanySlugForMemory(rawSlug: string): string {
  const cleaned = rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'default-company';
}

export function resolveCompanyLessonsFilePath(
  memoryRootDir: string,
  companySlug: string,
): string {
  const safeSlug = sanitizeCompanySlugForMemory(companySlug);
  const resolvedRoot = path.resolve(memoryRootDir);
  const candidate = path.resolve(resolvedRoot, `${safeSlug}-lessons.json`);
  const rel = path.relative(resolvedRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe memory path resolved for company "${companySlug}".`);
  }
  return candidate;
}

function tokenizeRule(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  return new Set(tokens);
}

/**
 * Computes token-level Jaccard similarity in `[0, 1]` for deterministic deduplication.
 */
export function computeTokenJaccardSimilarity(a: string, b: string): number {
  const setA = tokenizeRule(a);
  const setB = tokenizeRule(b);
  if (setA.size === 0 && setB.size === 0) {
    return 1;
  }
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeStringArray(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const cleaned = item.trim().toLowerCase();
      if (cleaned.length > 0) {
        out.add(cleaned);
      }
      if (out.size >= maxItems) {
        break;
      }
    }
  }
  return Array.from(out);
}

function normalizeStoredEntry(raw: unknown): LessonEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : null;
  const roleKey =
    typeof raw.roleKey === 'string' && raw.roleKey.trim().length > 0 ? raw.roleKey.trim() : null;
  const rule =
    typeof raw.rule === 'string' && raw.rule.trim().length > 0
      ? raw.rule.trim().slice(0, MAX_RULE_CHARS)
      : null;
  const fingerprint =
    typeof raw.fingerprint === 'string' && raw.fingerprint.trim().length > 0
      ? raw.fingerprint.trim()
      : null;
  const rawCategory =
    typeof raw.category === 'string' && VALID_CATEGORIES.has(raw.category as LessonCategory)
      ? (raw.category as LessonCategory)
      : 'general';

  if (id === null || roleKey === null || rule === null || fingerprint === null) {
    return null;
  }

  const hitCount =
    typeof raw.hitCount === 'number' && Number.isFinite(raw.hitCount) && raw.hitCount >= 1
      ? Math.floor(raw.hitCount)
      : 1;
  const nowIso = new Date().toISOString();
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : nowIso;
  const lastSeenAt = typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : createdAt;
  const promotedAt =
    typeof raw.promotedAt === 'string' && raw.promotedAt.trim().length > 0
      ? raw.promotedAt.trim()
      : undefined;

  return {
    id,
    roleKey,
    category: rawCategory,
    rule,
    fingerprint,
    stackTags: normalizeStringArray(raw.stackTags, 12),
    keywords: normalizeStringArray(raw.keywords, 20),
    hitCount,
    createdAt,
    lastSeenAt,
    ...(promotedAt !== undefined ? { promotedAt } : {}),
  };
}

function createEmptyStore(companySlug: string): LessonStoreFile {
  return {
    version: 1,
    companySlug: sanitizeCompanySlugForMemory(companySlug),
    updatedAt: new Date().toISOString(),
    lessons: [],
  };
}

/**
 * Loads the company's episodic lessons safely. If the file does not exist or contains
 * corrupted JSON, recovers gracefully with an empty store (backing up corrupt JSON best-effort).
 */
export async function loadCompanyLessons(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
}): Promise<LessonStoreFile> {
  const filePath = resolveCompanyLessonsFilePath(options.memoryRootDir, options.companySlug);
  if (!existsSync(filePath)) {
    return createEmptyStore(options.companySlug);
  }

  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.lessons)) {
      throw new Error('Invalid lesson store schema');
    }

    const lessons: LessonEntry[] = [];
    for (const item of parsed.lessons) {
      const normalized = normalizeStoredEntry(item);
      if (normalized !== null) {
        lessons.push(normalized);
      }
    }

    return {
      version: 1,
      companySlug: sanitizeCompanySlugForMemory(options.companySlug),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      lessons,
    };
  } catch {
    // Preserve corrupted file best-effort and fall back to a clean empty store without crashing
    try {
      const backupPath = `${filePath}.corrupt.${Date.now()}`;
      await rename(filePath, backupPath);
    } catch {
      // Ignore backup error
    }
    return createEmptyStore(options.companySlug);
  }
}

function computeRetentionScore(entry: LessonEntry, nowMs: number): number {
  const lastSeenMs = Date.parse(entry.lastSeenAt);
  const ageDays = Number.isFinite(lastSeenMs)
    ? Math.max(0, (nowMs - lastSeenMs) / (1000 * 60 * 60 * 24))
    : 30;
  const recencyWeight = Math.max(0, 5 - ageDays / 7);
  return entry.hitCount * 3 + recencyWeight;
}

function evictExcessLessonsPerRole(
  entries: readonly LessonEntry[],
  nowMs: number,
  maxPerRole: number = MAX_LESSONS_PER_ROLE,
): LessonEntry[] {
  const byRole = new Map<string, LessonEntry[]>();
  for (const entry of entries) {
    const list = byRole.get(entry.roleKey) ?? [];
    list.push(entry);
    byRole.set(entry.roleKey, list);
  }

  const kept: LessonEntry[] = [];
  for (const list of byRole.values()) {
    if (list.length <= maxPerRole) {
      kept.push(...list);
      continue;
    }
    const sorted = [...list].sort(
      (a, b) => computeRetentionScore(b, nowMs) - computeRetentionScore(a, nowMs),
    );
    kept.push(...sorted.slice(0, maxPerRole));
  }

  return kept;
}

async function writeStoreAtomically(filePath: string, store: LessonStoreFile): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

function mergeUniqueStrings(
  existing: readonly string[],
  incoming: readonly string[],
  maxItems: number,
): string[] {
  const merged = new Set<string>();
  for (const item of existing) {
    const clean = item.trim().toLowerCase();
    if (clean.length > 0) merged.add(clean);
  }
  for (const item of incoming) {
    const clean = item.trim().toLowerCase();
    if (clean.length > 0) merged.add(clean);
    if (merged.size >= maxItems) break;
  }
  return Array.from(merged).slice(0, maxItems);
}

/**
 * Records new lesson drafts into `<memoryRootDir>/<companySlug>-lessons.json` with:
 * - Deterministic deduplication (exact fingerprint OR Jaccard similarity >= 0.72)
 * - `hitCount` increment & `lastSeenAt` update on duplicate hit
 * - Per-role retention cap (`MAX_LESSONS_PER_ROLE = 30`)
 * - Atomic `.tmp` -> `rename` persistence
 */
export async function recordLessons(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly drafts: readonly LessonDraft[];
  readonly nowIso?: string;
  readonly maxPerRole?: number;
}): Promise<RecordLessonsResult> {
  const filePath = resolveCompanyLessonsFilePath(options.memoryRootDir, options.companySlug);
  const store = await loadCompanyLessons({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });

  if (options.drafts.length === 0) {
    return {
      addedCount: 0,
      updatedCount: 0,
      totalLessons: store.lessons.length,
      filePath,
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const entries: LessonEntry[] = [...store.lessons];
  let addedCount = 0;
  let updatedCount = 0;

  for (const draft of options.drafts) {
    const cleanRule = draft.rule.trim().slice(0, MAX_RULE_CHARS);
    if (cleanRule.length === 0) {
      continue;
    }

    const matchIdx = entries.findIndex(
      (existing) =>
        existing.roleKey === draft.roleKey &&
        (existing.fingerprint === draft.fingerprint ||
          computeTokenJaccardSimilarity(existing.rule, cleanRule) >= DEDUPE_JACCARD_THRESHOLD),
    );

    if (matchIdx >= 0) {
      const current = entries[matchIdx]!;
      entries[matchIdx] = {
        ...current,
        hitCount: current.hitCount + 1,
        lastSeenAt: nowIso,
        stackTags: mergeUniqueStrings(current.stackTags, draft.stackTags, 12),
        keywords: mergeUniqueStrings(current.keywords, draft.keywords, 20),
      };
      updatedCount += 1;
    } else {
      entries.push({
        id: `les_${crypto.createHash('sha1').update(`${draft.roleKey}:${draft.fingerprint}:${nowIso}`).digest('hex').slice(0, 12)}`,
        roleKey: draft.roleKey,
        category: draft.category,
        rule: cleanRule,
        fingerprint: draft.fingerprint,
        stackTags: mergeUniqueStrings([], draft.stackTags, 12),
        keywords: mergeUniqueStrings([], draft.keywords, 20),
        hitCount: 1,
        createdAt: nowIso,
        lastSeenAt: nowIso,
      });
      addedCount += 1;
    }
  }

  let boundedLessons: readonly LessonEntry[] = evictExcessLessonsPerRole(
    entries,
    nowMs,
    options.maxPerRole ?? MAX_LESSONS_PER_ROLE,
  );

  // Automatic 0-LLM Skill Promotion for any touched role with lessons reaching hitCount >= 3
  const touchedRoles = new Set<string>(options.drafts.map((d) => d.roleKey));
  const promotions: SkillPromotionResult[] = [];

  for (const roleKey of touchedRoles) {
    const hasPromotionCandidate = boundedLessons.some(
      (entry) =>
        entry.roleKey === roleKey &&
        (entry.hitCount >= PROMOTION_THRESHOLD || entry.promotedAt !== undefined),
    );
    if (!hasPromotionCandidate) {
      continue;
    }

    try {
      const synced = await syncPromotedSkillsForRole({
        memoryRootDir: options.memoryRootDir,
        companySlug: store.companySlug,
        roleKey,
        lessons: boundedLessons,
        nowIso,
      });
      boundedLessons = synced.updatedLessons;
      if (synced.result.totalRulesInFile > 0) {
        promotions.push(synced.result);
        if (synced.result.newlyPromotedCount > 0) {
          console.info(
            `[skill-promoter] promoted ${synced.result.newlyPromotedCount} rule(s) for ${roleKey} (total: ${synced.result.totalRulesInFile}/${MAX_PROMOTED_RULES_PER_ROLE})`,
          );
        }
      }
    } catch (promoErr: unknown) {
      const reason = promoErr instanceof Error ? promoErr.message : String(promoErr);
      console.warn(`[skill-promoter] Non-fatal promotion warning for ${roleKey}: ${reason}`);
    }
  }

  const nextStore: LessonStoreFile = {
    version: 1,
    companySlug: store.companySlug,
    updatedAt: nowIso,
    lessons: boundedLessons,
  };

  await writeStoreAtomically(filePath, nextStore);

  return {
    addedCount,
    updatedCount,
    totalLessons: boundedLessons.length,
    filePath,
    ...(promotions.length > 0 ? { promotions } : {}),
  };
}
