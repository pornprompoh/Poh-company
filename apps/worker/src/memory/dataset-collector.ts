import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  sanitizeForDataset,
  sanitizeStringArrayForDataset,
  scrubSecretsAndPii,
} from './dataset-sanitizer.js';

export const DATASETS_SUBDIR = 'datasets';
export const SFT_DATASET_FILENAME = 'sft-winning-runs.jsonl';
export const DPO_DATASET_FILENAME = 'dpo-preference-pairs.jsonl';
export const DEFAULT_MAX_DATASET_FILE_BYTES = 25 * 1024 * 1024;
export const MIN_DATASET_CONTENT_CHARS = 40;
export const MAX_DATASET_FIELD_CHARS = 8_000;

const MAX_IN_MEMORY_DEDUPE_HASHES = 5_000;
const recentRecordHashes = new Set<string>();

export interface SftMessageItem {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface SftWinningRunRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags: readonly string[];
  readonly model: string;
  readonly messages: readonly SftMessageItem[];
  readonly metadata: {
    readonly firstPass: boolean;
    readonly verifiedBy: string;
  };
}

export interface DpoPreferencePairRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags: readonly string[];
  readonly failureCategory: string;
  readonly prompt: string;
  readonly rejected: string;
  readonly chosen: string;
  readonly metadata: {
    readonly attempts: number;
    readonly resolvedBy: string;
  };
}

export interface AppendSftWinningRunInput {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags?: readonly string[];
  readonly model: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly assistantOutput: string;
  readonly firstPass: boolean;
  readonly verifiedBy: string;
  readonly timestampIso?: string;
  readonly enabled?: boolean;
  readonly maxFileBytes?: number;
  readonly dedupeSet?: Set<string>;
}

export interface AppendDpoPreferencePairInput {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags?: readonly string[];
  readonly failureCategory: string;
  readonly prompt: string;
  readonly rejected: string;
  readonly chosen: string;
  readonly attempts: number;
  readonly resolvedBy: string;
  readonly timestampIso?: string;
  readonly enabled?: boolean;
  readonly maxFileBytes?: number;
  readonly dedupeSet?: Set<string>;
}

export interface DatasetAppendResult {
  readonly written: boolean;
  readonly filePath: string | null;
  readonly rotatedToPath?: string;
  readonly skippedReason?: 'disabled' | 'too_short' | 'duplicate' | 'identical_pair';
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
 * Checks whether silent JSONL dataset collection is active (`DATASET_COLLECTION_ENABLED !== 'false'`).
 */
export function isDatasetCollectionEnabled(explicitEnabled?: boolean): boolean {
  if (explicitEnabled !== undefined) {
    return explicitEnabled;
  }
  const envVal = process.env.DATASET_COLLECTION_ENABLED?.trim().toLowerCase();
  return envVal !== 'false';
}

export function resolveCompanyDatasetDir(memoryRootDir: string, companySlug: string): string {
  const safeSlug = sanitizeCompanySlugSegment(companySlug);
  const root = path.resolve(memoryRootDir, DATASETS_SUBDIR);
  const candidate = path.resolve(root, safeSlug);
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe dataset directory resolved for company "${companySlug}".`);
  }
  return candidate;
}

export function resolveDatasetFilePath(
  memoryRootDir: string,
  companySlug: string,
  filename: string,
): string {
  const dir = resolveCompanyDatasetDir(memoryRootDir, companySlug);
  const candidate = path.resolve(dir, filename);
  const rel = path.relative(dir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Unsafe dataset filename "${filename}".`);
  }
  return candidate;
}

function computeRecordHash(payload: string): string {
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

function trackHash(hash: string, targetSet: Set<string>): boolean {
  if (targetSet.has(hash)) {
    return false;
  }
  if (targetSet === recentRecordHashes && targetSet.size >= MAX_IN_MEMORY_DEDUPE_HASHES) {
    targetSet.clear();
  }
  targetSet.add(hash);
  return true;
}

async function rotateJsonlFileIfNeeded(
  activeFilePath: string,
  nextLineBytes: number,
  maxFileBytes: number,
): Promise<string | undefined> {
  if (!existsSync(activeFilePath)) {
    return undefined;
  }
  const fileStats = await stat(activeFilePath);
  if (fileStats.size === 0 || fileStats.size + nextLineBytes <= maxFileBytes) {
    return undefined;
  }

  const parsed = path.parse(activeFilePath);
  for (let idx = 1; idx <= 9999; idx += 1) {
    const suffix = String(idx).padStart(3, '0');
    const rotatedPath = path.join(parsed.dir, `${parsed.name}.${suffix}${parsed.ext}`);
    if (!existsSync(rotatedPath)) {
      await rename(activeFilePath, rotatedPath);
      return rotatedPath;
    }
  }
  const fallbackPath = path.join(parsed.dir, `${parsed.name}.${Date.now()}${parsed.ext}`);
  await rename(activeFilePath, fallbackPath);
  return fallbackPath;
}

async function appendJsonlLineSafe(
  targetFilePath: string,
  recordJsonLine: string,
  maxFileBytes: number,
): Promise<{ readonly rotatedToPath?: string }> {
  await mkdir(path.dirname(targetFilePath), { recursive: true });
  const payload = `${recordJsonLine}\n`;
  const nextLineBytes = Buffer.byteLength(payload, 'utf8');
  const rotatedToPath = await rotateJsonlFileIfNeeded(
    targetFilePath,
    nextLineBytes,
    Math.max(128, maxFileBytes),
  );
  await appendFile(targetFilePath, payload, 'utf8');
  return rotatedToPath !== undefined ? { rotatedToPath } : {};
}

/**
 * Appends a verified winning LLM conversation turn in clean ChatML JSONL format (`sft-winning-runs.jsonl`)
 * after scrubbing secrets/PII/paths/ports and checking minimum quality & size limits.
 */
export async function appendSftWinningRun(
  input: AppendSftWinningRunInput,
): Promise<DatasetAppendResult> {
  if (!isDatasetCollectionEnabled(input.enabled)) {
    return { written: false, filePath: null, skippedReason: 'disabled' };
  }

  const systemContent = sanitizeForDataset(input.systemPrompt, {
    maxChars: MAX_DATASET_FIELD_CHARS,
  });
  const userContent = sanitizeForDataset(input.userPrompt, {
    maxChars: MAX_DATASET_FIELD_CHARS,
  });
  const assistantContent = sanitizeForDataset(input.assistantOutput, {
    maxChars: MAX_DATASET_FIELD_CHARS,
  });

  if (
    userContent.trim().length < MIN_DATASET_CONTENT_CHARS ||
    assistantContent.trim().length < MIN_DATASET_CONTENT_CHARS
  ) {
    return { written: false, filePath: null, skippedReason: 'too_short' };
  }

  const companySlug = sanitizeCompanySlugSegment(input.companySlug);
  const roleKey = scrubSecretsAndPii(input.roleKey).trim().toLowerCase() || 'agent';
  const model = scrubSecretsAndPii(input.model).trim() || 'unknown';
  const stackTags = sanitizeStringArrayForDataset(input.stackTags ?? [], 8, 40).map((s) =>
    s.toLowerCase(),
  );

  const hash = computeRecordHash(`sft:${companySlug}:${roleKey}:${userContent}:${assistantContent}`);
  const dedupeSet = input.dedupeSet ?? recentRecordHashes;
  if (!trackHash(hash, dedupeSet)) {
    return { written: false, filePath: null, skippedReason: 'duplicate' };
  }

  const messages: SftMessageItem[] = [
    ...(systemContent.length > 0 ? [{ role: 'system' as const, content: systemContent }] : []),
    { role: 'user' as const, content: userContent },
    { role: 'assistant' as const, content: assistantContent },
  ];

  const record: SftWinningRunRecord = {
    id: `sft-${hash.slice(0, 12)}`,
    timestamp: input.timestampIso ?? new Date().toISOString(),
    companySlug,
    roleKey,
    stackTags,
    model,
    messages,
    metadata: {
      firstPass: input.firstPass,
      verifiedBy: scrubSecretsAndPii(input.verifiedBy).trim() || 'orchestrator',
    },
  };

  const targetFilePath = resolveDatasetFilePath(
    input.memoryRootDir,
    companySlug,
    SFT_DATASET_FILENAME,
  );
  const appendOutcome = await appendJsonlLineSafe(
    targetFilePath,
    JSON.stringify(record),
    input.maxFileBytes ?? DEFAULT_MAX_DATASET_FILE_BYTES,
  );

  return {
    written: true,
    filePath: targetFilePath,
    ...(appendOutcome.rotatedToPath !== undefined
      ? { rotatedToPath: appendOutcome.rotatedToPath }
      : {}),
  };
}

/**
 * Appends a verified preference pair (`rejected` failed check vs `chosen` verified fix) into `dpo-preference-pairs.jsonl`
 * with strict secret scrubbing, identical-pair rejection, deduplication, and 25 MB rotation.
 */
export async function appendDpoPreferencePair(
  input: AppendDpoPreferencePairInput,
): Promise<DatasetAppendResult> {
  if (!isDatasetCollectionEnabled(input.enabled)) {
    return { written: false, filePath: null, skippedReason: 'disabled' };
  }

  const prompt = sanitizeForDataset(input.prompt, { maxChars: MAX_DATASET_FIELD_CHARS });
  const rejected = sanitizeForDataset(input.rejected, { maxChars: MAX_DATASET_FIELD_CHARS });
  const chosen = sanitizeForDataset(input.chosen, { maxChars: MAX_DATASET_FIELD_CHARS });

  if (
    prompt.trim().length < MIN_DATASET_CONTENT_CHARS ||
    rejected.trim().length < MIN_DATASET_CONTENT_CHARS ||
    chosen.trim().length < MIN_DATASET_CONTENT_CHARS
  ) {
    return { written: false, filePath: null, skippedReason: 'too_short' };
  }

  if (rejected.trim() === chosen.trim()) {
    return { written: false, filePath: null, skippedReason: 'identical_pair' };
  }

  const companySlug = sanitizeCompanySlugSegment(input.companySlug);
  const roleKey = scrubSecretsAndPii(input.roleKey).trim().toLowerCase() || 'agent';
  const stackTags = sanitizeStringArrayForDataset(input.stackTags ?? [], 8, 40).map((s) =>
    s.toLowerCase(),
  );
  const failureCategory = scrubSecretsAndPii(input.failureCategory).trim() || 'unknown';

  const hash = computeRecordHash(`dpo:${companySlug}:${roleKey}:${prompt}:${rejected}:${chosen}`);
  const dedupeSet = input.dedupeSet ?? recentRecordHashes;
  if (!trackHash(hash, dedupeSet)) {
    return { written: false, filePath: null, skippedReason: 'duplicate' };
  }

  const record: DpoPreferencePairRecord = {
    id: `dpo-${hash.slice(0, 12)}`,
    timestamp: input.timestampIso ?? new Date().toISOString(),
    companySlug,
    roleKey,
    stackTags,
    failureCategory,
    prompt,
    rejected,
    chosen,
    metadata: {
      attempts: Math.max(2, Math.floor(input.attempts)),
      resolvedBy: scrubSecretsAndPii(input.resolvedBy).trim() || 'verification',
    },
  };

  const targetFilePath = resolveDatasetFilePath(
    input.memoryRootDir,
    companySlug,
    DPO_DATASET_FILENAME,
  );
  const appendOutcome = await appendJsonlLineSafe(
    targetFilePath,
    JSON.stringify(record),
    input.maxFileBytes ?? DEFAULT_MAX_DATASET_FILE_BYTES,
  );

  return {
    written: true,
    filePath: targetFilePath,
    ...(appendOutcome.rotatedToPath !== undefined
      ? { rotatedToPath: appendOutcome.rotatedToPath }
      : {}),
  };
}
