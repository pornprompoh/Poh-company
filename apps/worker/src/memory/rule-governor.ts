import { checkFileWriteOwnership } from '../workspace/file-ownership-guard.js';
import { MAX_ARCHIVED_ENTRIES_PER_COMPANY } from './memory-archive.js';
import type {
  ArchivedLessonEntry,
  LessonEntry,
  LessonStoreFile,
  RuleGovernanceStats,
} from './memory-types.js';

export const MAX_ACTIVE_LESSONS_PER_ROLE = 25;
export const MAX_PROMOTED_RULES_PER_ROLE = 6;
export const MAX_LESSONS_PER_CATEGORY_PER_ROLE = 4;
export const CONSOLIDATION_JACCARD_THRESHOLD = 0.58;
export const ARCHIVE_AFTER_CLEAN_RUNS = 12;
export { MAX_ARCHIVED_ENTRIES_PER_COMPANY };

const BACKEND_PROHIBITED_UI_REGEX =
  /\b(?:do\s+not|don't|never|avoid|cannot|prohibit(?:ed)?)\b[^.]{0,100}\b(?:modify|edit|write|overwrite|touch|create|alter|change)\b[^.]{0,120}\b(?:public\/|client\/|frontend\/|src\/components\/|src\/styles\/|styles\.css|index\.html|\.css\b|\.html\b|\.svg\b)/i;
const BACKEND_UI_ASSET_PROTECT_REGEX =
  /\b(?:never|do\s+not|avoid|overwrite)\b[^.]{0,80}\b(?:public\/[a-z0-9._-]+\.(?:css|html|js)|styles\.css)\b/i;
const BACKEND_STATIC_SERVING_REGEX = /\b(?:http\s*404|serve\s+all\s+referenced|static\s+file\s+routes)\b/i;

const FRONTEND_PROHIBITED_BACKEND_REGEX =
  /\b(?:do\s+not|don't|never|avoid|cannot|prohibit(?:ed)?)\b[^.]{0,100}\b(?:modify|edit|write|overwrite|touch|create|alter|change)\b[^.]{0,120}\b(?:server\.(?:mjs|js|ts|cjs)|src\/server|backend\/|routes\/|api\/|server\.test)/i;

const FILE_CANDIDATE_REGEX =
  /\b((?:public|client|frontend|backend|routes|api|src\/(?:server|components|styles))\/[a-z0-9._/-]+|server(?:\.test)?\.(?:mjs|cjs|js|ts)|[a-z0-9_-]+\.(?:css|html|svg))\b/gi;

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
  return new Set(tokens);
}

function computeTokenJaccard(a: string, b: string): number {
  const setA = tokenizeForSimilarity(a);
  const setB = tokenizeForSimilarity(b);
  if (setA.size === 0 && setB.size === 0) {
    return 1;
  }
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      shared += 1;
    }
  }
  const union = setA.size + setB.size - shared;
  return union === 0 ? 0 : shared / union;
}

function countSharedKeywords(a: readonly string[], b: readonly string[]): {
  readonly shared: number;
  readonly minSize: number;
} {
  const setA = new Set(a.map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2));
  const setB = new Set(b.map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 2));
  if (setA.size === 0 || setB.size === 0) {
    return { shared: 0, minSize: 0 };
  }
  let shared = 0;
  for (const kw of setA) {
    if (setB.has(kw)) {
      shared += 1;
    }
  }
  return { shared, minSize: Math.min(setA.size, setB.size) };
}

function mergeUniqueStrings(
  first: readonly string[],
  second: readonly string[],
  maxItems: number,
): string[] {
  const merged = new Set<string>();
  for (const item of first) {
    const clean = item.trim().toLowerCase();
    if (clean.length > 0) merged.add(clean);
    if (merged.size >= maxItems) return Array.from(merged);
  }
  for (const item of second) {
    const clean = item.trim().toLowerCase();
    if (clean.length > 0) merged.add(clean);
    if (merged.size >= maxItems) return Array.from(merged);
  }
  return Array.from(merged);
}

function pickEarliestIso(a: string, b: string): string {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (!Number.isFinite(msA)) return b;
  if (!Number.isFinite(msB)) return a;
  return msA <= msB ? a : b;
}

function pickLatestIso(a: string, b: string): string {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (!Number.isFinite(msA)) return b;
  if (!Number.isFinite(msB)) return a;
  return msA >= msB ? a : b;
}

function mergeTwoLessons(representative: LessonEntry, absorbed: LessonEntry): LessonEntry {
  const promotedAt =
    representative.promotedAt ?? absorbed.promotedAt;
  return {
    ...representative,
    hitCount: representative.hitCount + absorbed.hitCount,
    createdAt: pickEarliestIso(representative.createdAt, absorbed.createdAt),
    lastSeenAt: pickLatestIso(representative.lastSeenAt, absorbed.lastSeenAt),
    stackTags: mergeUniqueStrings(representative.stackTags, absorbed.stackTags, 12),
    keywords: mergeUniqueStrings(representative.keywords, absorbed.keywords, 20),
    cleanRunsSinceLastHit: 0,
    ...(promotedAt !== undefined ? { promotedAt } : {}),
  };
}

/**
 * Pure utility score combining hit frequency, recency, and clean-run decay penalty.
 */
export function computeLessonUtilityScore(
  entry: LessonEntry,
  nowMs: number = Date.now(),
): number {
  const parsedLastSeen = Date.parse(entry.lastSeenAt || entry.createdAt);
  const ageDays = Number.isFinite(parsedLastSeen)
    ? Math.max(0, (nowMs - parsedLastSeen) / 86_400_000)
    : 30;
  const recencyBonus = Math.max(0, 6 - ageDays * 0.2);
  const cleanRunsPenalty = (entry.cleanRunsSinceLastHit ?? 0) * 0.85;
  return entry.hitCount * 4 + recencyBonus - cleanRunsPenalty;
}

/**
 * Detects old role-isolation lessons already enforced 100% deterministically by `file-ownership-guard.ts`
 * so promoted skill slots are not wasted repeating hardcoded code locks.
 */
export function isSupersededByCodeGuardrail(entry: LessonEntry): boolean {
  if (entry.supersededByGuardrail === true) {
    return true;
  }

  const roleLower = entry.roleKey.trim().toLowerCase();
  const ruleText = entry.rule.trim();

  if (roleLower === 'backend_dev') {
    if (BACKEND_STATIC_SERVING_REGEX.test(ruleText)) {
      return false;
    }
    if (
      BACKEND_PROHIBITED_UI_REGEX.test(ruleText) ||
      BACKEND_UI_ASSET_PROTECT_REGEX.test(ruleText)
    ) {
      const candidates = Array.from(ruleText.matchAll(FILE_CANDIDATE_REGEX)).map((m) => m[1] ?? '');
      if (candidates.length === 0) {
        return true;
      }
      if (candidates.some((cand) => !checkFileWriteOwnership('backend_dev', cand).allowed)) {
        return true;
      }
    }
  }

  if (roleLower === 'frontend_dev') {
    if (FRONTEND_PROHIBITED_BACKEND_REGEX.test(ruleText)) {
      const candidates = Array.from(ruleText.matchAll(FILE_CANDIDATE_REGEX)).map((m) => m[1] ?? '');
      if (candidates.length === 0) {
        return true;
      }
      if (candidates.some((cand) => !checkFileWriteOwnership('frontend_dev', cand).allowed)) {
        return true;
      }
    }
  }

  return false;
}

function shouldConsolidatePair(rep: LessonEntry, candidate: LessonEntry, jaccardThreshold: number): boolean {
  if (rep.fingerprint === candidate.fingerprint) {
    return true;
  }
  if (computeTokenJaccard(rep.rule, candidate.rule) >= jaccardThreshold) {
    return true;
  }
  const kwOverlap = countSharedKeywords(rep.keywords, candidate.keywords);
  return kwOverlap.shared >= 4 && kwOverlap.minSize > 0 && kwOverlap.shared / kwOverlap.minSize >= 0.8;
}

/**
 * Consolidates similar rules within the same `(roleKey, category)` bucket and caps each category at
 * `MAX_LESSONS_PER_CATEGORY_PER_ROLE` (4) by folding excess rules into the highest-utility representative.
 */
export function consolidateRoleLessons(
  entries: readonly LessonEntry[],
  options: {
    readonly nowMs?: number;
    readonly jaccardThreshold?: number;
    readonly maxPerCategory?: number;
  } = {},
): {
  readonly lessons: readonly LessonEntry[];
  readonly consolidatedCount: number;
} {
  const nowMs = options.nowMs ?? Date.now();
  const jaccardThreshold = options.jaccardThreshold ?? CONSOLIDATION_JACCARD_THRESHOLD;
  const maxPerCategory = Math.max(1, options.maxPerCategory ?? MAX_LESSONS_PER_CATEGORY_PER_ROLE);

  const byRoleAndCategory = new Map<string, LessonEntry[]>();
  for (const entry of entries) {
    const key = `${entry.roleKey.trim().toLowerCase()}::${entry.category}`;
    const bucket = byRoleAndCategory.get(key) ?? [];
    bucket.push(entry);
    byRoleAndCategory.set(key, bucket);
  }

  const consolidatedAll: LessonEntry[] = [];
  let consolidatedCount = 0;

  for (const bucket of byRoleAndCategory.values()) {
    const sorted = [...bucket].sort((a, b) => {
      const scoreDiff =
        computeLessonUtilityScore(b, nowMs) - computeLessonUtilityScore(a, nowMs);
      if (Math.abs(scoreDiff) > 1e-6) {
        return scoreDiff;
      }
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });

    const reps: LessonEntry[] = [];
    for (const candidate of sorted) {
      const matchIdx = reps.findIndex((rep) =>
        shouldConsolidatePair(rep, candidate, jaccardThreshold),
      );
      if (matchIdx >= 0) {
        reps[matchIdx] = mergeTwoLessons(reps[matchIdx]!, candidate);
        consolidatedCount += 1;
      } else {
        reps.push(candidate);
      }
    }

    if (reps.length > maxPerCategory) {
      reps.sort(
        (a, b) => computeLessonUtilityScore(b, nowMs) - computeLessonUtilityScore(a, nowMs),
      );
      const kept = reps.slice(0, maxPerCategory);
      const overflow = reps.slice(maxPerCategory);
      let topRep = kept[0]!;
      for (const extra of overflow) {
        topRep = mergeTwoLessons(topRep, extra);
        consolidatedCount += 1;
      }
      kept[0] = topRep;
      consolidatedAll.push(...kept);
    } else {
      consolidatedAll.push(...reps);
    }
  }

  return {
    lessons: consolidatedAll,
    consolidatedCount,
  };
}

export interface GovernLessonsOptions {
  readonly nowIso?: string;
  readonly nowMs?: number;
  readonly maxActivePerRole?: number;
  readonly maxPerCategory?: number;
  readonly archiveAfterCleanRuns?: number;
  readonly jaccardThreshold?: number;
}

export interface GovernLessonsResult {
  readonly activeLessons: readonly LessonEntry[];
  readonly toArchive: readonly ArchivedLessonEntry[];
  readonly stats: Omit<RuleGovernanceStats, 'promotedCount' | 'revivedCount'>;
}

/**
 * Pure anti-bloat rule governance pipeline:
 * 1. Archive rules superseded by deterministic Step 6.14 code guardrails
 * 2. Archive rules that reached `ARCHIVE_AFTER_CLEAN_RUNS` (12) without recurrence
 * 3. Consolidate similar / overflowing rules per `(roleKey, category)` (cap 4/category)
 * 4. Enforce hard `MAX_ACTIVE_LESSONS_PER_ROLE` (25/role) via utility ranking, archiving evicted items
 */
export function governCompanyLessons(
  storeFile: LessonStoreFile,
  options: GovernLessonsOptions = {},
): GovernLessonsResult {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = options.nowMs ?? (Date.parse(nowIso) || Date.now());
  const maxActivePerRole = Math.max(1, options.maxActivePerRole ?? MAX_ACTIVE_LESSONS_PER_ROLE);
  const archiveAfterCleanRuns = Math.max(
    1,
    options.archiveAfterCleanRuns ?? ARCHIVE_AFTER_CLEAN_RUNS,
  );

  const toArchive: ArchivedLessonEntry[] = [];
  const candidates: LessonEntry[] = [];
  let supersededCount = 0;
  let decayedCount = 0;

  for (const entry of storeFile.lessons) {
    if (isSupersededByCodeGuardrail(entry)) {
      toArchive.push({
        ...entry,
        supersededByGuardrail: true,
        archivedAt: nowIso,
        archiveReason: 'superseded_by_guardrail',
      });
      supersededCount += 1;
      continue;
    }

    if ((entry.cleanRunsSinceLastHit ?? 0) >= archiveAfterCleanRuns) {
      toArchive.push({
        ...entry,
        archivedAt: nowIso,
        archiveReason: 'clean_run_decay',
      });
      decayedCount += 1;
      continue;
    }

    candidates.push(entry);
  }

  const consolidated = consolidateRoleLessons(candidates, {
    nowMs,
    ...(options.jaccardThreshold !== undefined
      ? { jaccardThreshold: options.jaccardThreshold }
      : {}),
    ...(options.maxPerCategory !== undefined
      ? { maxPerCategory: options.maxPerCategory }
      : {}),
  });

  const byRole = new Map<string, LessonEntry[]>();
  for (const entry of consolidated.lessons) {
    const roleLower = entry.roleKey.trim().toLowerCase();
    const list = byRole.get(roleLower) ?? [];
    list.push(entry);
    byRole.set(roleLower, list);
  }

  const activeLessons: LessonEntry[] = [];
  let capacityEvictedCount = 0;

  for (const roleEntries of byRole.values()) {
    const sorted = [...roleEntries].sort((a, b) => {
      const scoreDiff =
        computeLessonUtilityScore(b, nowMs) - computeLessonUtilityScore(a, nowMs);
      if (Math.abs(scoreDiff) > 1e-6) {
        return scoreDiff;
      }
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });

    activeLessons.push(...sorted.slice(0, maxActivePerRole));
    for (const evicted of sorted.slice(maxActivePerRole)) {
      toArchive.push({
        ...evicted,
        archivedAt: nowIso,
        archiveReason: 'capacity_eviction',
      });
      capacityEvictedCount += 1;
    }
  }

  return {
    activeLessons,
    toArchive,
    stats: {
      consolidatedCount: consolidated.consolidatedCount,
      archivedCount: toArchive.length,
      activeCount: activeLessons.length,
      supersededCount,
      decayedCount,
      capacityEvictedCount,
    },
  };
}

/**
 * Increments `cleanRunsSinceLastHit` for active lessons whose fingerprints were NOT hit in a completed run,
 * while resetting hit lessons to `cleanRunsSinceLastHit = 0`.
 */
export function applyCleanProjectRunDecay(
  storeFile: LessonStoreFile,
  hitFingerprintsByRole: ReadonlyMap<string, ReadonlySet<string>>,
  options: { readonly nowIso?: string } = {},
): LessonStoreFile {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const normalizedHitMap = new Map<string, ReadonlySet<string>>();
  for (const [role, fps] of hitFingerprintsByRole.entries()) {
    normalizedHitMap.set(role.trim().toLowerCase(), fps);
  }

  const nextLessons: LessonEntry[] = storeFile.lessons.map((entry) => {
    const hitSet = normalizedHitMap.get(entry.roleKey.trim().toLowerCase());
    if (hitSet?.has(entry.fingerprint) === true) {
      return {
        ...entry,
        cleanRunsSinceLastHit: 0,
      };
    }
    return {
      ...entry,
      cleanRunsSinceLastHit: (entry.cleanRunsSinceLastHit ?? 0) + 1,
    };
  });

  return {
    ...storeFile,
    updatedAt: nowIso,
    lessons: nextLessons,
  };
}

export function formatRuleGovernorSummaryLog(
  companySlug: string,
  stats: RuleGovernanceStats,
): string {
  return (
    `[rule-governor] ${companySlug}: ` +
    `consolidated=${stats.consolidatedCount}, archived=${stats.archivedCount}, ` +
    `active=${stats.activeCount}, promoted=${stats.promotedCount}` +
    (stats.revivedCount > 0 ? `, revived=${stats.revivedCount}` : '')
  );
}
