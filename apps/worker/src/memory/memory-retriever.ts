import { extractTriggerKeywords } from '../skills/stack-detector.js';
import { loadCompanyLessons } from './memory-store.js';
import type { LessonEntry, RetrievedLesson } from './memory-types.js';

export const DEFAULT_MAX_RETRIEVED_LESSONS = 5;
export const DEFAULT_MEMORY_MAX_CHARS = 1_200;

export interface RetrieveLessonsOptions {
  readonly memoryRootDir: string;
  readonly companySlug: string;
  readonly roleKey: string;
  readonly stackTags?: readonly string[];
  readonly promptText?: string;
  readonly retryFeedback?: string;
  readonly excludeFingerprints?: ReadonlySet<string>;
  readonly excludePromoted?: boolean;
  readonly maxLessons?: number;
  readonly maxChars?: number;
  readonly nowMs?: number;
}

export interface RetrievedLessonsResult {
  readonly lessons: readonly RetrievedLesson[];
  readonly markdown: string;
}

function scoreLesson(
  entry: LessonEntry,
  stackSet: ReadonlySet<string>,
  queryKeywords: ReadonlySet<string>,
  nowMs: number,
): number {
  let stackOverlap = 0;
  for (const tag of entry.stackTags) {
    if (stackSet.has(tag.toLowerCase())) {
      stackOverlap += 1;
    }
  }

  let keywordOverlap = 0;
  for (const kw of entry.keywords) {
    if (queryKeywords.has(kw.toLowerCase())) {
      keywordOverlap += 1;
    }
  }

  const lastSeenMs = Date.parse(entry.lastSeenAt);
  const ageDays = Number.isFinite(lastSeenMs)
    ? Math.max(0, (nowMs - lastSeenMs) / (1000 * 60 * 60 * 24))
    : 30;
  const recencyBonus = Math.max(0, 4 - ageDays / 7.5);
  const hitBonus = Math.min(entry.hitCount, 10) * 2;

  return stackOverlap * 5 + keywordOverlap * 4 + hitBonus + recencyBonus;
}

/**
 * Ranks and retrieves the Top-K (default 5) most relevant episodic lessons for `roleKey`
 * formatted as a compact `## Lessons Learned` block strictly <= `maxChars` (1,200).
 */
export async function retrieveLessonsForRole(
  options: RetrieveLessonsOptions,
): Promise<RetrievedLessonsResult> {
  const store = await loadCompanyLessons({
    memoryRootDir: options.memoryRootDir,
    companySlug: options.companySlug,
  });

  const roleLower = options.roleKey.trim().toLowerCase();
  const roleLessons = store.lessons.filter((entry) => {
    if (entry.roleKey.trim().toLowerCase() !== roleLower) {
      return false;
    }
    if (options.excludeFingerprints?.has(entry.fingerprint) === true) {
      return false;
    }
    if (options.excludePromoted === true && entry.promotedAt !== undefined) {
      return false;
    }
    return true;
  });
  if (roleLessons.length === 0) {
    return { lessons: [], markdown: '' };
  }

  const maxLessons = Math.max(1, Math.min(10, options.maxLessons ?? DEFAULT_MAX_RETRIEVED_LESSONS));
  const maxChars = Math.max(160, options.maxChars ?? DEFAULT_MEMORY_MAX_CHARS);
  const nowMs = options.nowMs ?? Date.now();

  const stackSet = new Set<string>((options.stackTags ?? []).map((s) => s.toLowerCase()));
  const queryKeywords = new Set<string>(
    extractTriggerKeywords([options.promptText, options.retryFeedback], 50),
  );

  const ranked: RetrievedLesson[] = roleLessons
    .map((entry) => ({
      entry,
      score: scoreLesson(entry, stackSet, queryKeywords, nowMs),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return Date.parse(b.entry.lastSeenAt) - Date.parse(a.entry.lastSeenAt);
    });

  const header = '## Lessons Learned';
  const lines: string[] = [header];
  const selected: RetrievedLesson[] = [];
  let usedChars = header.length;

  for (const item of ranked.slice(0, maxLessons)) {
    const freqBadge = item.entry.hitCount > 1 ? ` (seen ${item.entry.hitCount}x)` : '';
    const line = `- [${item.entry.category}] ${item.entry.rule}${freqBadge}`;
    if (usedChars + 1 + line.length > maxChars) {
      break;
    }
    lines.push(line);
    usedChars += 1 + line.length;
    selected.push(item);
  }

  if (selected.length === 0) {
    return { lessons: [], markdown: '' };
  }

  return {
    lessons: selected,
    markdown: lines.join('\n'),
  };
}
