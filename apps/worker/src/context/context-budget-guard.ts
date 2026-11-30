import {
  PROVIDER_SAFE_INPUT_CHARS,
  estimateTokenCount,
} from '../llm/provider-health.js';
import type { LlmProvider } from '../llm/rate-limiter.js';

export type ContextBudgetSectionKey =
  | 'task_and_errors'
  | 'contracts'
  | 'repo_map'
  | 'lessons'
  | 'skills'
  | 'golden_example';

export interface ContextBudgetInput {
  readonly taskAndErrors: string;
  readonly contracts?: string;
  readonly repoMap?: string;
  readonly lessons?: string;
  readonly skills?: string;
  readonly goldenExample?: string;
  readonly targetProvider?: LlmProvider;
  readonly maxTotalChars?: number;
}

export interface ContextBudgetResult {
  readonly assembledContext: string;
  readonly totalChars: number;
  readonly estimatedTokens: number;
  readonly trimmedSections: readonly ContextBudgetSectionKey[];
}

const TRIM_ORDER_LOWEST_FIRST: readonly Exclude<ContextBudgetSectionKey, 'task_and_errors'>[] = [
  'golden_example',
  'skills',
  'lessons',
  'repo_map',
  'contracts',
];

const MIN_KEEP_PARTIAL_CHARS = 180;

/**
 * Cleanly truncates Markdown text while closing any unclosed triple-backtick code fence
 * so downstream LLMs never receive broken Markdown blocks.
 */
function safeTruncateMarkdown(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const suffix = '\n... (trimmed to fit token budget)';
  const sliceLen = Math.max(0, maxChars - suffix.length - 8);
  let clipped = text.slice(0, sliceLen).trimEnd();

  const fenceCount = (clipped.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    clipped = `${clipped}\n\`\`\``;
  }
  return `${clipped}${suffix}`;
}

function joinActiveSections(sections: Record<ContextBudgetSectionKey, string>): string {
  const orderedKeys: readonly ContextBudgetSectionKey[] = [
    'task_and_errors',
    'contracts',
    'repo_map',
    'lessons',
    'skills',
    'golden_example',
  ];
  const parts: string[] = [];
  for (const key of orderedKeys) {
    const val = sections[key].trim();
    if (val.length > 0) {
      parts.push(val);
    }
  }
  return parts.join('\n\n');
}

/**
 * Pure 6-Level Priority Context Budget Guard:
 * Trims lower-priority context blocks first (`golden_example` -> `skills` -> `lessons` -> `repo_map` -> `contracts`)
 * to stay strictly under `maxTotalChars` (defaulting to the target provider's safe input budget),
 * and NEVER drops `task_and_errors`.
 */
export function assembleBudgetedContext(input: ContextBudgetInput): ContextBudgetResult {
  const provider = input.targetProvider ?? 'groq';
  const maxTotalChars = Math.max(
    400,
    input.maxTotalChars ?? PROVIDER_SAFE_INPUT_CHARS[provider],
  );

  const sections: Record<ContextBudgetSectionKey, string> = {
    task_and_errors: input.taskAndErrors.trim(),
    contracts: (input.contracts ?? '').trim(),
    repo_map: (input.repoMap ?? '').trim(),
    lessons: (input.lessons ?? '').trim(),
    skills: (input.skills ?? '').trim(),
    golden_example: (input.goldenExample ?? '').trim(),
  };

  const trimmedSet = new Set<ContextBudgetSectionKey>();

  let assembled = joinActiveSections(sections);
  if (assembled.length > maxTotalChars) {
    for (const key of TRIM_ORDER_LOWEST_FIRST) {
      if (assembled.length <= maxTotalChars) {
        break;
      }
      const currentSection = sections[key];
      if (currentSection.length === 0) {
        continue;
      }

      const overflow = assembled.length - maxTotalChars;
      const targetLen = currentSection.length - overflow;

      if (targetLen < MIN_KEEP_PARTIAL_CHARS) {
        sections[key] = '';
      } else {
        sections[key] = safeTruncateMarkdown(currentSection, targetLen);
      }
      trimmedSet.add(key);
      assembled = joinActiveSections(sections);
    }
  }

  // Last resort: if `task_and_errors` ALONE still exceeds maxTotalChars, truncate its tail cleanly (never drop!)
  if (assembled.length > maxTotalChars) {
    sections.task_and_errors = safeTruncateMarkdown(sections.task_and_errors, maxTotalChars);
    trimmedSet.add('task_and_errors');
    assembled = joinActiveSections(sections);
  }

  return {
    assembledContext: assembled,
    totalChars: assembled.length,
    estimatedTokens: estimateTokenCount(assembled),
    trimmedSections: Array.from(trimmedSet),
  };
}
