import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StackTag } from './stack-detector.js';

export const DEFAULT_SKILLS_MAX_CHARS = 2_200;
export const DEFAULT_MAX_SKILLS = 2;

export interface ParsedSkillDocument {
  readonly id: string;
  readonly roles: readonly string[];
  readonly stacks: readonly string[];
  readonly triggers: readonly string[];
  readonly priority: number;
  readonly body: string;
  readonly filePath: string;
}

export interface SelectSkillsOptions {
  readonly roleKey: string;
  readonly detectedStacks: readonly StackTag[];
  readonly triggerKeywords?: readonly string[];
  readonly skillsDir?: string;
  readonly maxSkills?: number;
  readonly maxChars?: number;
}

export interface SelectedSkillSummary {
  readonly id: string;
  readonly score: number;
  readonly filePath: string;
}

export interface SelectedSkillsResult {
  readonly selected: readonly SelectedSkillSummary[];
  readonly markdown: string;
  readonly totalAvailable: number;
}

/**
 * Resolves `apps/worker/skills/` reliably across dev (`tsx src/...`), compiled build (`node dist/...`),
 * and unit test (`tsx --test`) execution modes.
 */
export function resolveDefaultSkillsDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateFromModule = path.resolve(moduleDir, '../../skills');
  if (existsSync(candidateFromModule)) {
    return candidateFromModule;
  }
  const candidateFromCwd = path.resolve(process.cwd(), 'skills');
  if (existsSync(candidateFromCwd)) {
    return candidateFromCwd;
  }
  return candidateFromModule;
}

function splitCsvField(raw: string): string[] {
  return raw
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((part) => part.replace(/^['"]|['"]$/g, '').trim().toLowerCase())
    .filter((part) => part.length > 0);
}

/**
 * Zero-dependency YAML-subset frontmatter parser for `apps/worker/skills/*.md`.
 */
export function parseSkillMarkdown(
  rawContent: string,
  filePath: string,
): ParsedSkillDocument | null {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized.trimStart());
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }

  const frontmatterText = match[1];
  const body = match[2].trim();
  if (body.length === 0) {
    return null;
  }

  const fields = new Map<string, string>();
  for (const line of frontmatterText.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (key.length > 0 && value.length > 0) {
      fields.set(key, value);
    }
  }

  const id = (fields.get('id') ?? path.basename(filePath, '.md')).trim();
  const roles = splitCsvField(fields.get('roles') ?? '');
  const stacks = splitCsvField(fields.get('stacks') ?? 'any');
  const triggers = splitCsvField(fields.get('triggers') ?? '');
  const rawPriority = Number.parseInt(fields.get('priority') ?? '5', 10);
  const priority = Number.isFinite(rawPriority) ? Math.max(1, Math.min(20, rawPriority)) : 5;

  if (id.length === 0 || roles.length === 0) {
    return null;
  }

  return {
    id,
    roles,
    stacks: stacks.length > 0 ? stacks : ['any'],
    triggers,
    priority,
    body,
    filePath,
  };
}

async function collectMarkdownFilesRecursive(dirPath: string): Promise<string[]> {
  if (!existsSync(dirPath)) {
    return [];
  }
  const entries = await readdir(dirPath, { withFileTypes: true });
  const results: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectMarkdownFilesRecursive(fullPath);
      results.push(...nested);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      results.push(fullPath);
    }
  }

  return results.sort();
}

/**
 * Dynamically scans `apps/worker/skills/**\/*.md` (Zero-Code Extensibility).
 */
export async function loadAllSkills(
  skillsDir: string = resolveDefaultSkillsDir(),
): Promise<readonly ParsedSkillDocument[]> {
  const filePaths = await collectMarkdownFilesRecursive(skillsDir);
  const parsed: ParsedSkillDocument[] = [];

  for (const filePath of filePaths) {
    try {
      const content = await readFile(filePath, 'utf8');
      const doc = parseSkillMarkdown(content, filePath);
      if (doc !== null) {
        parsed.push(doc);
      }
    } catch {
      // Skip unreadable skill file safely
    }
  }

  return parsed;
}

/**
 * Selects up to `maxSkills` (default 2) highest-scoring skills matching `roleKey`, workspace `stacks`,
 * and `triggerKeywords`, formatted as a compact `## Role Skills` block strictly <= `maxChars` (2,200).
 */
export async function selectSkillsForRole(
  options: SelectSkillsOptions,
): Promise<SelectedSkillsResult> {
  const allSkills = await loadAllSkills(options.skillsDir);
  const roleLower = options.roleKey.trim().toLowerCase();
  const maxSkills = Math.max(1, Math.min(5, options.maxSkills ?? DEFAULT_MAX_SKILLS));
  const maxChars = Math.max(200, options.maxChars ?? DEFAULT_SKILLS_MAX_CHARS);

  const detectedStackSet = new Set<string>(options.detectedStacks.map((s) => s.toLowerCase()));
  const keywordSet = new Set<string>(
    (options.triggerKeywords ?? []).map((kw) => kw.toLowerCase()),
  );

  const scored: Array<{ readonly doc: ParsedSkillDocument; readonly score: number }> = [];

  for (const doc of allSkills) {
    // 1. Role filter
    if (!doc.roles.includes('any') && !doc.roles.includes(roleLower)) {
      continue;
    }

    // 2. Stack gate: non-'any' skills require at least 1 matching detected stack
    const isAnyStack = doc.stacks.includes('any');
    let matchedStacksCount = 0;
    if (!isAnyStack) {
      for (const requiredStack of doc.stacks) {
        if (detectedStackSet.has(requiredStack)) {
          matchedStacksCount += 1;
        }
      }
      if (matchedStacksCount === 0) {
        continue;
      }
    }

    // 3. Trigger overlap scoring
    let matchedTriggersCount = 0;
    for (const trigger of doc.triggers) {
      if (keywordSet.has(trigger)) {
        matchedTriggersCount += 1;
      }
    }

    const score = doc.priority * 2 + matchedStacksCount * 6 + matchedTriggersCount * 4;
    scored.push({ doc, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.doc.id.localeCompare(b.doc.id);
  });

  const chosen = scored.slice(0, maxSkills);
  if (chosen.length === 0) {
    return {
      selected: [],
      markdown: '',
      totalAvailable: allSkills.length,
    };
  }

  const header = '## Role Skills';
  const sections: string[] = [header];
  const selectedSummaries: SelectedSkillSummary[] = [];
  let usedChars = header.length;

  for (const item of chosen) {
    const block = `\n\n${item.doc.body}`;
    if (usedChars + block.length <= maxChars) {
      sections.push(block);
      usedChars += block.length;
      selectedSummaries.push({
        id: item.doc.id,
        score: item.score,
        filePath: item.doc.filePath,
      });
    } else if (selectedSummaries.length === 0) {
      // Ensure at least top-1 skill fits inside the budget cleanly
      const available = Math.max(0, maxChars - usedChars - 5);
      sections.push(`\n\n${item.doc.body.slice(0, available).trimEnd()}...`);
      selectedSummaries.push({
        id: item.doc.id,
        score: item.score,
        filePath: item.doc.filePath,
      });
      break;
    }
  }

  const markdown = sections.join('').slice(0, maxChars);

  return {
    selected: selectedSummaries,
    markdown,
    totalAvailable: allSkills.length,
  };
}
