import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ArchiveReason,
  ArchivedLessonEntry,
  LessonArchiveFile,
  LessonCategory,
} from './memory-types.js';

export const ARCHIVE_SUBDIR = 'archive';
export const MAX_ARCHIVED_ENTRIES_PER_COMPANY = 200;
const MAX_RULE_CHARS = 180;

const VALID_ARCHIVE_CATEGORIES = new Set<LessonCategory>([
  'syntax',
  'export',
  'import',
  'missing_asset',
  'dom_sync',
  'runtime',
  'typography',
  'layout',
  'api',
  'qa',
  'build',
  'general',
]);

const VALID_ARCHIVE_REASONS = new Set<ArchiveReason>([
  'clean_run_decay',
  'capacity_eviction',
  'superseded_by_guardrail',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeCompanySegment(rawSlug: string): string {
  const cleaned = rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'default-company';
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

/**
 * Resolves `<memoryRootDir>/archive/<companySlug>-archived-lessons.json` safely outside project Git repos.
 */
export function resolveCompanyArchiveFilePath(
  memoryRootDir: string,
  companySlug: string,
): string {
  const safeSlug = sanitizeCompanySegment(companySlug);
  const archiveRoot = path.resolve(memoryRootDir, ARCHIVE_SUBDIR);
  const candidate = path.resolve(archiveRoot, `${safeSlug}-archived-lessons.json`);
  const rel = path.relative(archiveRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe archive path resolved for company "${companySlug}".`);
  }
  return candidate;
}

function normalizeArchivedEntry(raw: unknown): ArchivedLessonEntry | null {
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

  if (id === null || roleKey === null || rule === null || fingerprint === null) {
    return null;
  }

  const category: LessonCategory =
    typeof raw.category === 'string' && VALID_ARCHIVE_CATEGORIES.has(raw.category as LessonCategory)
      ? (raw.category as LessonCategory)
      : 'general';
  const archiveReason: ArchiveReason =
    typeof raw.archiveReason === 'string' &&
    VALID_ARCHIVE_REASONS.has(raw.archiveReason as ArchiveReason)
      ? (raw.archiveReason as ArchiveReason)
      : 'clean_run_decay';

  const nowIso = new Date().toISOString();
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : nowIso;
  const lastSeenAt = typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : createdAt;
  const archivedAt = typeof raw.archivedAt === 'string' ? raw.archivedAt : nowIso;
  const hitCount =
    typeof raw.hitCount === 'number' && Number.isFinite(raw.hitCount) && raw.hitCount >= 1
      ? Math.floor(raw.hitCount)
      : 1;
  const cleanRunsSinceLastHit =
    typeof raw.cleanRunsSinceLastHit === 'number' &&
    Number.isFinite(raw.cleanRunsSinceLastHit) &&
    raw.cleanRunsSinceLastHit >= 0
      ? Math.floor(raw.cleanRunsSinceLastHit)
      : 0;

  return {
    id,
    roleKey,
    category,
    rule,
    fingerprint,
    stackTags: normalizeStringArray(raw.stackTags, 12),
    keywords: normalizeStringArray(raw.keywords, 20),
    hitCount,
    createdAt,
    lastSeenAt,
    cleanRunsSinceLastHit,
    ...(raw.supersededByGuardrail === true ? { supersededByGuardrail: true } : {}),
    archivedAt,
    archiveReason,
  };
}

function createEmptyArchiveFile(companySlug: string): LessonArchiveFile {
  return {
    version: 1,
    companySlug: sanitizeCompanySegment(companySlug),
    updatedAt: new Date().toISOString(),
    archivedLessons: [],
  };
}

async function writeArchiveAtomically(filePath: string, file: LessonArchiveFile): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Loads archived episodic lessons for a company; recovers safely with an empty archive on corrupt JSON.
 */
export async function loadCompanyArchivedLessons(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
}): Promise<LessonArchiveFile> {
  const filePath = resolveCompanyArchiveFilePath(options.memoryRootDir, options.companySlug);
  if (!existsSync(filePath)) {
    return createEmptyArchiveFile(options.companySlug);
  }

  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.archivedLessons)) {
      throw new Error('Invalid archive file schema');
    }

    const archivedLessons: ArchivedLessonEntry[] = [];
    for (const item of parsed.archivedLessons) {
      const normalized = normalizeArchivedEntry(item);
      if (normalized !== null) {
        archivedLessons.push(normalized);
      }
    }

    return {
      version: 1,
      companySlug: sanitizeCompanySegment(options.companySlug),
      updatedAt:
        typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      archivedLessons,
    };
  } catch {
    try {
      await rename(filePath, `${filePath}.corrupt.${Date.now()}`);
    } catch {
      // Ignore corrupt backup error
    }
    return createEmptyArchiveFile(options.companySlug);
  }
}

/**
 * Appends archived lessons atomically, deduplicates by `(roleKey, fingerprint)`, and caps total size
 * at `MAX_ARCHIVED_ENTRIES_PER_COMPANY` (200) to prevent unbounded disk bloat.
 */
export async function archiveCompanyLessons(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly entries: readonly ArchivedLessonEntry[];
  readonly nowIso?: string;
  readonly maxEntries?: number;
}): Promise<LessonArchiveFile> {
  const filePath = resolveCompanyArchiveFilePath(options.memoryRootDir, options.companySlug);
  const existing = await loadCompanyArchivedLessons({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });

  if (options.entries.length === 0) {
    return existing;
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_ARCHIVED_ENTRIES_PER_COMPANY);
  const byKey = new Map<string, ArchivedLessonEntry>();

  for (const entry of existing.archivedLessons) {
    const key = `${entry.roleKey.trim().toLowerCase()}::${entry.fingerprint}`;
    byKey.set(key, entry);
  }

  for (const incoming of options.entries) {
    const key = `${incoming.roleKey.trim().toLowerCase()}::${incoming.fingerprint}`;
    const prev = byKey.get(key);
    if (prev !== undefined) {
      byKey.set(key, {
        ...incoming,
        hitCount: Math.max(prev.hitCount, incoming.hitCount),
        createdAt: prev.createdAt.localeCompare(incoming.createdAt) <= 0 ? prev.createdAt : incoming.createdAt,
        archivedAt: incoming.archivedAt || nowIso,
      });
    } else {
      byKey.set(key, {
        ...incoming,
        archivedAt: incoming.archivedAt || nowIso,
      });
    }
  }

  const sorted = Array.from(byKey.values()).sort((a, b) => {
    const timeCmp = b.archivedAt.localeCompare(a.archivedAt);
    if (timeCmp !== 0) {
      return timeCmp;
    }
    return b.hitCount - a.hitCount;
  });

  const capped = sorted.slice(0, maxEntries);
  const nextFile: LessonArchiveFile = {
    version: 1,
    companySlug: sanitizeCompanySegment(options.companySlug),
    updatedAt: nowIso,
    archivedLessons: capped,
  };

  await writeArchiveAtomically(filePath, nextFile);
  return nextFile;
}

/**
 * Pure/Async lookup for an archived lesson by exact `(roleKey, fingerprint)` for auto-revival.
 */
export async function findArchivedByFingerprint(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly fingerprint: string;
}): Promise<ArchivedLessonEntry | null> {
  const store = await loadCompanyArchivedLessons({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });
  const roleLower = options.roleKey.trim().toLowerCase();
  return (
    store.archivedLessons.find(
      (entry) =>
        entry.roleKey.trim().toLowerCase() === roleLower &&
        entry.fingerprint === options.fingerprint,
    ) ?? null
  );
}

/**
 * Removes matching archived lessons from the archive file atomically when revived back to active memory.
 */
export async function removeArchivedByFingerprints(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly keys: ReadonlyArray<{ readonly roleKey: string; readonly fingerprint: string }>;
  readonly nowIso?: string;
}): Promise<number> {
  if (options.keys.length === 0) {
    return 0;
  }
  const filePath = resolveCompanyArchiveFilePath(options.memoryRootDir, options.companySlug);
  if (!existsSync(filePath)) {
    return 0;
  }

  const store = await loadCompanyArchivedLessons({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });
  const keySet = new Set(
    options.keys.map((k) => `${k.roleKey.trim().toLowerCase()}::${k.fingerprint}`),
  );
  const remaining = store.archivedLessons.filter(
    (entry) => !keySet.has(`${entry.roleKey.trim().toLowerCase()}::${entry.fingerprint}`),
  );

  const removedCount = store.archivedLessons.length - remaining.length;
  if (removedCount === 0) {
    return 0;
  }

  await writeArchiveAtomically(filePath, {
    version: 1,
    companySlug: store.companySlug,
    updatedAt: options.nowIso ?? new Date().toISOString(),
    archivedLessons: remaining,
  });

  return removedCount;
}
