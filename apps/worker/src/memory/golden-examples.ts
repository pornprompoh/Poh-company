import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractTriggerKeywords } from '../skills/stack-detector.js';
import {
  sanitizeForDataset,
  sanitizeStringArrayForDataset,
  scrubSecretsAndPii,
} from './dataset-sanitizer.js';

export const GOLDEN_EXAMPLES_SUBDIR = 'golden-examples';
export const MAX_GOLDEN_EXAMPLES_PER_ROLE = 12;
export const GOLDEN_RETRIEVE_MAX_CHARS = 900;
export const GOLDEN_DEDUPE_JACCARD_THRESHOLD = 0.65;

const MAX_TASK_SUMMARY_CHARS = 140;
const MAX_WINNING_APPROACH_CHARS = 700;
const MAX_FILES_TOUCHED = 8;

export interface GoldenExampleEntry {
  readonly id: string;
  readonly roleKey: string;
  readonly stackTags: readonly string[];
  readonly keywords: readonly string[];
  readonly taskSummary: string;
  readonly winningApproach: string;
  readonly filesTouched: readonly string[];
  readonly firstPassWin: boolean;
  readonly fingerprint: string;
  readonly qualityScore: number;
  readonly createdAt: string;
  readonly lastUsedAt: string;
}

export interface GoldenExampleDraft {
  readonly roleKey: string;
  readonly stackTags: readonly string[];
  readonly keywords: readonly string[];
  readonly taskSummary: string;
  readonly winningApproach: string;
  readonly filesTouched: readonly string[];
  readonly firstPassWin: boolean;
  readonly fingerprint: string;
  readonly qualityScore: number;
}

export interface GoldenExampleStoreFile {
  readonly version: 1;
  readonly companySlug: string;
  readonly updatedAt: string;
  readonly examples: readonly GoldenExampleEntry[];
}

export interface RecordGoldenExamplesResult {
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly totalExamples: number;
  readonly filePath: string;
}

export interface RetrieveGoldenExampleResult {
  readonly entry: GoldenExampleEntry | null;
  readonly markdown: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeCompanySlugSegment(rawSlug: string): string {
  const cleaned = rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'default-company';
}

/**
 * Resolves `<memoryRootDir>/golden-examples/<companySlug>-golden.json` safely outside project Git repos.
 */
export function resolveCompanyGoldenFilePath(
  memoryRootDir: string,
  companySlug: string,
): string {
  const safeSlug = sanitizeCompanySlugSegment(companySlug);
  const goldenRoot = path.resolve(memoryRootDir, GOLDEN_EXAMPLES_SUBDIR);
  const candidate = path.resolve(goldenRoot, `${safeSlug}-golden.json`);
  const rel = path.relative(goldenRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe golden-examples path resolved for company "${companySlug}".`);
  }
  return candidate;
}

function tokenizeText(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 2);
  return new Set(tokens);
}

function computeTokenJaccard(a: string, b: string): number {
  const setA = tokenizeText(a);
  const setB = tokenizeText(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const token of setA) {
    if (setB.has(token)) shared += 1;
  }
  const union = setA.size + setB.size - shared;
  return union === 0 ? 0 : shared / union;
}

function normalizeRelativeFiles(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const file of files) {
    const posix = scrubSecretsAndPii(file).replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (
      posix.length > 0 &&
      !posix.includes('<WORKSPACE>') &&
      !posix.startsWith('/') &&
      !posix.toLowerCase().startsWith('.poh-agents/')
    ) {
      out.add(posix.slice(0, 120));
    }
    if (out.size >= MAX_FILES_TOUCHED) {
      break;
    }
  }
  return Array.from(out);
}

function computeGoldenRetentionRank(entry: GoldenExampleEntry, nowMs: number): number {
  const parsedLastUsed = Date.parse(entry.lastUsedAt || entry.createdAt);
  const ageDays = Number.isFinite(parsedLastUsed)
    ? Math.max(0, (nowMs - parsedLastUsed) / 86_400_000)
    : 30;
  const recencyBonus = Math.max(0, 4 - ageDays * 0.15);
  return entry.qualityScore + (entry.firstPassWin ? 6 : 0) + recencyBonus;
}

/**
 * Deterministic 0-LLM Golden Blueprint Builder: creates a compact sanitized summary (<= 900 chars formatted)
 * from a verified completed step.
 */
export function buildGoldenExampleDraft(input: {
  readonly roleKey: string;
  readonly projectTitle: string;
  readonly projectPrompt: string;
  readonly stepSummary: string;
  readonly stackTags?: readonly string[];
  readonly filesTouched?: readonly string[];
  readonly firstPassWin: boolean;
  readonly handoffNotes?: string;
}): GoldenExampleDraft | null {
  const roleKey = input.roleKey.trim().toLowerCase();
  if (roleKey.length === 0) {
    return null;
  }

  const cleanedTitle = scrubSecretsAndPii(input.projectTitle).replace(/\s+/g, ' ').trim();
  const cleanedPrompt = scrubSecretsAndPii(
    input.projectPrompt
      .replace(/##\s*Revision Request\s*\([^)]+\)/gi, ' ')
      .replace(/\s+/g, ' '),
  ).trim();
  const rawTask = cleanedTitle.length >= 6 ? `${cleanedTitle}: ${cleanedPrompt}` : cleanedPrompt;
  const taskSummary = sanitizeForDataset(rawTask, { maxChars: MAX_TASK_SUMMARY_CHARS }).replace(
    /\n\.\.\. \[truncated\]$/,
    '...',
  );

  const filesTouched = normalizeRelativeFiles(input.filesTouched ?? []);
  const stackTags = sanitizeStringArrayForDataset(input.stackTags ?? [], 8, 40).map((s) =>
    s.toLowerCase(),
  );

  const approachParts = [
    scrubSecretsAndPii(input.stepSummary).replace(/\s+/g, ' ').trim(),
    ...(input.handoffNotes !== undefined && input.handoffNotes.trim().length > 0
      ? [scrubSecretsAndPii(input.handoffNotes).replace(/\s+/g, ' ').trim()]
      : []),
    ...(filesTouched.length > 0 ? [`Key files: ${filesTouched.join(', ')}`] : []),
  ].filter((p) => p.length > 0);

  const winningApproach = sanitizeForDataset(approachParts.join(' | '), {
    maxChars: MAX_WINNING_APPROACH_CHARS,
  }).replace(/\n\.\.\. \[truncated\]$/, '...');

  if (taskSummary.length < 8 || winningApproach.length < 16) {
    return null;
  }

  const keywords = extractTriggerKeywords(
    [taskSummary, winningApproach, ...filesTouched],
    16,
  );
  const stackPart = stackTags.slice(0, 3).sort().join('+') || 'generic';
  const topTokens = Array.from(tokenizeText(`${taskSummary} ${winningApproach}`))
    .filter((t) => t.length >= 3)
    .slice(0, 5)
    .join('_');
  const fingerprint = `${roleKey}:${stackPart}:${topTokens || 'win'}`;
  const qualityScore = Number(
    ((input.firstPassWin ? 10 : 4) + Math.min(filesTouched.length, 5) * 0.5).toFixed(2),
  );

  return {
    roleKey,
    stackTags,
    keywords,
    taskSummary,
    winningApproach,
    filesTouched,
    firstPassWin: input.firstPassWin,
    fingerprint,
    qualityScore,
  };
}

function normalizeStoredGoldenEntry(raw: unknown): GoldenExampleEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : null;
  const roleKey =
    typeof raw.roleKey === 'string' && raw.roleKey.trim().length > 0
      ? raw.roleKey.trim().toLowerCase()
      : null;
  const taskSummary =
    typeof raw.taskSummary === 'string' && raw.taskSummary.trim().length > 0
      ? sanitizeForDataset(raw.taskSummary, { maxChars: MAX_TASK_SUMMARY_CHARS })
      : null;
  const winningApproach =
    typeof raw.winningApproach === 'string' && raw.winningApproach.trim().length > 0
      ? sanitizeForDataset(raw.winningApproach, { maxChars: MAX_WINNING_APPROACH_CHARS })
      : null;
  const fingerprint =
    typeof raw.fingerprint === 'string' && raw.fingerprint.trim().length > 0
      ? raw.fingerprint.trim()
      : null;

  if (
    id === null ||
    roleKey === null ||
    taskSummary === null ||
    winningApproach === null ||
    fingerprint === null
  ) {
    return null;
  }

  const nowIso = new Date().toISOString();
  const firstPassWin = raw.firstPassWin === true;
  const qualityScore =
    typeof raw.qualityScore === 'number' && Number.isFinite(raw.qualityScore)
      ? raw.qualityScore
      : firstPassWin
        ? 10
        : 4;

  return {
    id,
    roleKey,
    stackTags: sanitizeStringArrayForDataset(
      Array.isArray(raw.stackTags) ? (raw.stackTags.filter((x): x is string => typeof x === 'string')) : [],
      8,
      40,
    ).map((s) => s.toLowerCase()),
    keywords: sanitizeStringArrayForDataset(
      Array.isArray(raw.keywords) ? (raw.keywords.filter((x): x is string => typeof x === 'string')) : [],
      16,
      40,
    ).map((k) => k.toLowerCase()),
    taskSummary,
    winningApproach,
    filesTouched: normalizeRelativeFiles(
      Array.isArray(raw.filesTouched)
        ? raw.filesTouched.filter((x): x is string => typeof x === 'string')
        : [],
    ),
    firstPassWin,
    fingerprint,
    qualityScore,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
    lastUsedAt: typeof raw.lastUsedAt === 'string' ? raw.lastUsedAt : nowIso,
  };
}

function createEmptyGoldenStore(companySlug: string): GoldenExampleStoreFile {
  return {
    version: 1,
    companySlug: sanitizeCompanySlugSegment(companySlug),
    updatedAt: new Date().toISOString(),
    examples: [],
  };
}

async function writeGoldenStoreAtomically(
  filePath: string,
  store: GoldenExampleStoreFile,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Loads golden examples cleanly, backing up corrupt JSON best-effort instead of crashing.
 */
export async function loadCompanyGoldenExamples(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
}): Promise<GoldenExampleStoreFile> {
  const filePath = resolveCompanyGoldenFilePath(options.memoryRootDir, options.companySlug);
  if (!existsSync(filePath)) {
    return createEmptyGoldenStore(options.companySlug);
  }

  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.examples)) {
      throw new Error('Invalid golden examples store schema');
    }

    const examples: GoldenExampleEntry[] = [];
    for (const item of parsed.examples) {
      const normalized = normalizeStoredGoldenEntry(item);
      if (normalized !== null) {
        examples.push(normalized);
      }
    }

    return {
      version: 1,
      companySlug: sanitizeCompanySlugSegment(options.companySlug),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      examples,
    };
  } catch {
    try {
      await rename(filePath, `${filePath}.corrupt.${Date.now()}`);
    } catch {
      // Ignore corrupt backup failure
    }
    return createEmptyGoldenStore(options.companySlug);
  }
}

/**
 * Saves verified Golden Blueprints atomically, deduplicates via fingerprint / Jaccard >= 0.65,
 * and caps each role at `MAX_GOLDEN_EXAMPLES_PER_ROLE` (12) prioritizing `firstPassWin`.
 */
export async function recordGoldenExamples(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly drafts: readonly GoldenExampleDraft[];
  readonly nowIso?: string;
  readonly maxPerRole?: number;
}): Promise<RecordGoldenExamplesResult> {
  const filePath = resolveCompanyGoldenFilePath(options.memoryRootDir, options.companySlug);
  const store = await loadCompanyGoldenExamples({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });

  if (options.drafts.length === 0) {
    return {
      addedCount: 0,
      updatedCount: 0,
      totalExamples: store.examples.length,
      filePath,
    };
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const maxPerRole = Math.max(1, options.maxPerRole ?? MAX_GOLDEN_EXAMPLES_PER_ROLE);
  const entries: GoldenExampleEntry[] = [...store.examples];
  let addedCount = 0;
  let updatedCount = 0;

  for (const draft of options.drafts) {
    const cleanTask = sanitizeForDataset(draft.taskSummary, { maxChars: MAX_TASK_SUMMARY_CHARS });
    const cleanApproach = sanitizeForDataset(draft.winningApproach, {
      maxChars: MAX_WINNING_APPROACH_CHARS,
    });
    if (cleanTask.length === 0 || cleanApproach.length === 0) {
      continue;
    }

    const combinedIncoming = `${cleanTask} ${cleanApproach}`;
    const matchIdx = entries.findIndex(
      (existing) =>
        existing.roleKey === draft.roleKey &&
        (existing.fingerprint === draft.fingerprint ||
          computeTokenJaccard(`${existing.taskSummary} ${existing.winningApproach}`, combinedIncoming) >=
            GOLDEN_DEDUPE_JACCARD_THRESHOLD),
    );

    if (matchIdx >= 0) {
      const current = entries[matchIdx]!;
      const upgradeApproach = draft.firstPassWin || !current.firstPassWin;
      entries[matchIdx] = {
        ...current,
        stackTags: sanitizeStringArrayForDataset(
          [...current.stackTags, ...draft.stackTags],
          8,
          40,
        ).map((s) => s.toLowerCase()),
        keywords: sanitizeStringArrayForDataset(
          [...current.keywords, ...draft.keywords],
          16,
          40,
        ).map((k) => k.toLowerCase()),
        taskSummary: upgradeApproach ? cleanTask : current.taskSummary,
        winningApproach: upgradeApproach ? cleanApproach : current.winningApproach,
        filesTouched:
          draft.filesTouched.length > 0
            ? normalizeRelativeFiles(draft.filesTouched)
            : current.filesTouched,
        firstPassWin: current.firstPassWin || draft.firstPassWin,
        qualityScore: Math.max(current.qualityScore, draft.qualityScore) + 0.5,
        lastUsedAt: nowIso,
      };
      updatedCount += 1;
    } else {
      entries.push({
        id: `gld_${crypto.createHash('sha1').update(`${draft.roleKey}:${draft.fingerprint}:${nowIso}`).digest('hex').slice(0, 12)}`,
        roleKey: draft.roleKey.trim().toLowerCase(),
        stackTags: sanitizeStringArrayForDataset(draft.stackTags, 8, 40).map((s) => s.toLowerCase()),
        keywords: sanitizeStringArrayForDataset(draft.keywords, 16, 40).map((k) => k.toLowerCase()),
        taskSummary: cleanTask,
        winningApproach: cleanApproach,
        filesTouched: normalizeRelativeFiles(draft.filesTouched),
        firstPassWin: draft.firstPassWin,
        fingerprint: draft.fingerprint,
        qualityScore: draft.qualityScore,
        createdAt: nowIso,
        lastUsedAt: nowIso,
      });
      addedCount += 1;
    }
  }

  // Enforce MAX_GOLDEN_EXAMPLES_PER_ROLE (12) per role cleanly
  const byRole = new Map<string, GoldenExampleEntry[]>();
  for (const entry of entries) {
    const list = byRole.get(entry.roleKey) ?? [];
    list.push(entry);
    byRole.set(entry.roleKey, list);
  }

  const kept: GoldenExampleEntry[] = [];
  for (const list of byRole.values()) {
    if (list.length <= maxPerRole) {
      kept.push(...list);
      continue;
    }
    const sorted = [...list].sort(
      (a, b) => computeGoldenRetentionRank(b, nowMs) - computeGoldenRetentionRank(a, nowMs),
    );
    kept.push(...sorted.slice(0, maxPerRole));
  }

  await writeGoldenStoreAtomically(filePath, {
    version: 1,
    companySlug: store.companySlug,
    updatedAt: nowIso,
    examples: kept,
  });

  return {
    addedCount,
    updatedCount,
    totalExamples: kept.length,
    filePath,
  };
}

export function formatGoldenExampleMarkdown(
  entry: GoldenExampleEntry,
  maxChars: number = GOLDEN_RETRIEVE_MAX_CHARS,
): string {
  const stackLine = entry.stackTags.join(', ') || 'general';
  const filesLine = entry.filesTouched.join(', ') || '(see workspace)';
  const prefix = [
    '## Golden Reference Example (Verified Past Win)',
    `- Task: ${entry.taskSummary}`,
    `- Stack: ${stackLine} | Files: ${filesLine}`,
    '- Winning Approach: ',
  ].join('\n');

  const remaining = Math.max(40, maxChars - prefix.length);
  const clippedApproach =
    entry.winningApproach.length <= remaining
      ? entry.winningApproach
      : `${entry.winningApproach.slice(0, Math.max(20, remaining - 3)).trimEnd()}...`;

  return `${prefix}${clippedApproach}`;
}

/**
 * Retrieves at most 1 highest-relevance Golden Reference Example (<= 900 chars) matching stack & task keywords.
 */
export async function retrieveBestGoldenExample(options: {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags?: readonly string[];
  readonly promptText?: string;
  readonly maxChars?: number;
  readonly nowMs?: number;
}): Promise<RetrieveGoldenExampleResult> {
  const store = await loadCompanyGoldenExamples({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });

  const roleLower = options.roleKey.trim().toLowerCase();
  const candidates = store.examples.filter((entry) => entry.roleKey === roleLower);
  if (candidates.length === 0) {
    return { entry: null, markdown: '' };
  }

  const stackSet = new Set((options.stackTags ?? []).map((s) => s.trim().toLowerCase()));
  const promptKeywords = new Set(
    extractTriggerKeywords([options.promptText ?? ''], 40),
  );
  const nowMs = options.nowMs ?? Date.now();

  const ranked = candidates
    .map((entry) => {
      let stackOverlap = 0;
      for (const tag of entry.stackTags) {
        if (stackSet.has(tag.toLowerCase())) {
          stackOverlap += 1;
        }
      }
      let keywordOverlap = 0;
      for (const kw of entry.keywords) {
        if (promptKeywords.has(kw.toLowerCase())) {
          keywordOverlap += 1;
        }
      }
      const relevanceScore = stackOverlap * 8 + keywordOverlap * 5;
      const totalScore =
        relevanceScore * 10 + computeGoldenRetentionRank(entry, nowMs);
      return { entry, totalScore };
    })
    .sort((a, b) => b.totalScore - a.totalScore);

  const best = ranked[0]?.entry ?? null;
  if (best === null) {
    return { entry: null, markdown: '' };
  }

  const maxChars = Math.max(200, Math.min(GOLDEN_RETRIEVE_MAX_CHARS, options.maxChars ?? GOLDEN_RETRIEVE_MAX_CHARS));
  const markdown = formatGoldenExampleMarkdown(best, maxChars);

  return {
    entry: best,
    markdown,
  };
}
