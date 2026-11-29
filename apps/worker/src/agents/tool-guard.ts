import type { Agent, AgentToolKey } from '@poh-company/shared';

export type DerivedWorkspaceToolKey =
  | AgentToolKey
  | 'search_code'
  | 'read_file_range'
  | 'patch_file';

export const SURGICAL_EDIT_PROMPT_GUIDANCE =
  'Surgical Edit Rule: Prefer "patches" (patch_file search-and-replace with 2-3 surrounding lines) when modifying existing files; use "files" (write_file) only when creating new files or rewriting small configs.';

const UNEXPECTED_CJK_PATTERN = /[\u4e00-\u9fff\u3400-\u4dbf]/;

/**
 * Detects unexpected Chinese (CJK Ideograph) characters in agent output when the Owner's prompt
 * did not request or use Chinese — preventing local Qwen models from replying in Chinese.
 */
export function containsUnexpectedCjk(text: string, ownerPrompt: string): boolean {
  if (UNEXPECTED_CJK_PATTERN.test(ownerPrompt)) {
    return false;
  }
  return UNEXPECTED_CJK_PATTERN.test(text);
}

/**
 * Replaces empty or unexpected Chinese LLM summary/handoff text with a deterministic English/Thai fallback.
 */
export function sanitizeAgentTextAgainstChinese(
  rawText: string | undefined,
  fallbackText: string,
  ownerPrompt: string,
): string {
  if (rawText === undefined || rawText.trim().length === 0) {
    return fallbackText;
  }
  return containsUnexpectedCjk(rawText, ownerPrompt) ? fallbackText : rawText;
}

/**
 * Builds a deterministic follow-up prompt when patch-based edits fail to match or produce 0 file writes,
 * forcing the model to emit complete updated file contents in `"files"`.
 */
export function buildZeroWriteRecoveryPrompt(options: {
  readonly prompt: string;
  readonly patchFailures: readonly string[];
  readonly existingBlock: string;
}): string {
  const reasonBlock =
    options.patchFailures.length > 0
      ? `Previous Patch Failures:\n${options.patchFailures.map((m) => `- ${m}`).join('\n')}`
      : 'Reason: Your previous response modified ZERO files for a required code revision.';

  return [
    formatLatestOwnerRequestBlock(
      options.prompt,
      'Your previous response wrote ZERO files. Rewrite COMPLETE updated files directly in "files" (leave "patches": [] empty).',
    ),
    '',
    reasonBlock,
    '',
    options.existingBlock.length > 0 ? `Existing Workspace Files:\n${options.existingBlock}` : '',
    '',
    'Respond with ONLY a valid JSON object matching:',
    '{',
    '  "summary": "<concise 1-2 sentence English or Thai summary (NEVER Chinese)>",',
    '  "patches": [],',
    '  "files": [{ "path": "relative/path", "content": "<COMPLETE valid file contents>" }],',
    '  "notes": "<short notes>"',
    '}',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

/**
 * Formats the authoritative current Owner prompt block placed at the very top of agent prompts
 * so older `BRIEF.md` revision entries or stale QA reports never override the newest command.
 */
export function formatLatestOwnerRequestBlock(prompt: string, directive?: string): string {
  const trimmed = prompt.trim();
  const lines = [
    '=== LATEST OWNER REQUEST (HIGHEST PRIORITY — SUPERSEDES OLDER REVISIONS) ===',
    trimmed.length > 0 ? trimmed : '(empty prompt)',
  ];
  if (directive !== undefined && directive.trim().length > 0) {
    lines.push(`Directive: ${directive.trim()}`);
  }
  lines.push('===========================================================================');
  return lines.join('\n');
}

export class AgentPermissionError extends Error {
  public readonly roleKey: string;
  public readonly requestedTool: DerivedWorkspaceToolKey;

  public constructor(roleKey: string, requestedTool: DerivedWorkspaceToolKey, reason?: string) {
    super(
      reason ??
        `Permission denied: agent "${roleKey}" is not allowed to use tool "${requestedTool}".`,
    );
    this.name = 'AgentPermissionError';
    this.roleKey = roleKey;
    this.requestedTool = requestedTool;
  }
}

/**
 * Resolves effective workspace tools with backward-compatible permission inheritance:
 * - `read_file` automatically grants `search_code` and `read_file_range`
 * - `write_file` automatically grants `patch_file`
 */
export function resolveEffectiveAgentTools(
  agent: Agent | null,
): ReadonlySet<DerivedWorkspaceToolKey> {
  const effective = new Set<DerivedWorkspaceToolKey>();
  if (agent === null) {
    return effective;
  }

  for (const tool of agent.allowed_tools) {
    effective.add(tool);
  }

  if (effective.has('read_file')) {
    effective.add('search_code');
    effective.add('read_file_range');
  }

  if (effective.has('write_file')) {
    effective.add('patch_file');
  }

  return effective;
}

export function assertDerivedToolAllowed(
  agent: Agent | null,
  tool: DerivedWorkspaceToolKey,
  fallbackRoleKey = 'unknown',
): void {
  if (agent === null) {
    throw new AgentPermissionError(
      fallbackRoleKey,
      tool,
      `Permission denied: agent definition for "${fallbackRoleKey}" is missing; cannot authorize tool "${tool}".`,
    );
  }

  const effectiveTools = resolveEffectiveAgentTools(agent);
  if (!effectiveTools.has(tool)) {
    throw new AgentPermissionError(agent.role_key, tool);
  }
}

export function assertAgentToolAllowed(
  agent: Agent | null,
  tool: AgentToolKey,
  fallbackRoleKey = 'unknown',
): void {
  assertDerivedToolAllowed(agent, tool, fallbackRoleKey);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readNonEmptyString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function stripThinkingTags(rawContent: string): string {
  return rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractBalancedJsonObject(text: string): Record<string, unknown> | null {
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{') {
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let end = start; end < text.length; end += 1) {
      const ch = text[end];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const parsed = tryParseJsonObject(text.slice(start, end + 1));
          if (parsed !== null) {
            return parsed;
          }
          break;
        }
      }
    }
  }
  return null;
}

export function parseStructuredLlmJson(rawContent: string): Record<string, unknown> | null {
  const withoutThink = stripThinkingTags(rawContent);
  const candidates = withoutThink === rawContent.trim() ? [withoutThink] : [withoutThink, rawContent.trim()];

  for (const trimmed of candidates) {
    if (trimmed.length === 0) {
      continue;
    }

    // 1. Direct JSON object
    const direct = tryParseJsonObject(trimmed);
    if (direct !== null) {
      return direct;
    }

    // 2. Markdown fenced JSON block (```json ... ``` or ``` ... ```)
    const fenceRegex = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
    for (const match of trimmed.matchAll(fenceRegex)) {
      const inner = match[1]?.trim();
      if (inner !== undefined && inner.length > 0) {
        const parsed = tryParseJsonObject(inner);
        if (parsed !== null) {
          return parsed;
        }
      }
    }

    // 3. Balanced outer JSON object inside surrounding prose
    const balanced = extractBalancedJsonObject(trimmed);
    if (balanced !== null) {
      return balanced;
    }
  }

  return null;
}

export interface GeneratedFilePatch {
  readonly path: string;
  readonly content: string;
}

export interface SurgicalPatchOperation {
  readonly path: string;
  readonly search: string;
  readonly replace: string;
}

export interface StructuredCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

export interface StructuredCodePatchOutput {
  readonly summary?: string;
  readonly files: readonly GeneratedFilePatch[];
  readonly patches?: readonly SurgicalPatchOperation[];
  readonly buildCommand?: StructuredCommandSpec;
  readonly testCommand?: StructuredCommandSpec;
  readonly startCommand?: StructuredCommandSpec;
  readonly requiresBackend?: boolean;
  readonly healthPath?: string;
  readonly notes?: string;
}

const FORBIDDEN_TOP_SEGMENTS = new Set(['.git', 'node_modules']);
const FORBIDDEN_ENV_SEGMENT_PATTERN = /^\.env(?:\.(?!example$).+)?$/i;

export function assertSafeGeneratedFilePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (
    normalized.length === 0 ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new Error(`Unsafe generated file path "${rawPath}": must be a relative path inside project.`);
  }

  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0) {
    throw new Error(`Unsafe generated file path "${rawPath}": empty relative path.`);
  }

  for (const segment of segments) {
    if (segment === '..') {
      throw new Error(`Unsafe generated file path "${rawPath}": path traversal is forbidden.`);
    }
    if (FORBIDDEN_TOP_SEGMENTS.has(segment.toLowerCase())) {
      throw new Error(`Unsafe generated file path "${rawPath}": writing into "${segment}" is forbidden.`);
    }
    if (FORBIDDEN_ENV_SEGMENT_PATTERN.test(segment)) {
      throw new Error(`Unsafe generated file path "${rawPath}": writing secret env file "${segment}" is forbidden.`);
    }
  }

  return segments.join('/');
}

function parseCommandSpec(value: unknown): StructuredCommandSpec | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const command = readNonEmptyString(value, 'command');
  if (command === undefined) {
    return undefined;
  }
  const args: string[] = [];
  if (Array.isArray(value.args)) {
    for (const item of value.args) {
      if (typeof item === 'string') {
        args.push(item);
      }
    }
  }
  return { command, args };
}

export function parseStructuredCodePatch(rawContent: string): StructuredCodePatchOutput | null {
  const parsed = parseStructuredLlmJson(rawContent);
  if (parsed === null) {
    return null;
  }

  const files: GeneratedFilePatch[] = [];
  if (Array.isArray(parsed.files)) {
    for (const item of parsed.files) {
      if (!isRecord(item)) {
        continue;
      }
      const rawFilePath = readNonEmptyString(item, 'path');
      const content = typeof item.content === 'string' ? item.content : undefined;
      if (rawFilePath === undefined || content === undefined) {
        continue;
      }
      const safePath = assertSafeGeneratedFilePath(rawFilePath);
      files.push({ path: safePath, content });
    }
  }

  const patches: SurgicalPatchOperation[] = [];
  if (Array.isArray(parsed.patches)) {
    for (const item of parsed.patches) {
      if (!isRecord(item)) {
        continue;
      }
      const rawPatchPath = readNonEmptyString(item, 'path');
      const search = typeof item.search === 'string' ? item.search : undefined;
      const replace = typeof item.replace === 'string' ? item.replace : undefined;
      if (
        rawPatchPath === undefined ||
        search === undefined ||
        search.length === 0 ||
        replace === undefined
      ) {
        continue;
      }
      const safePath = assertSafeGeneratedFilePath(rawPatchPath);
      patches.push({ path: safePath, search, replace });
    }
  }

  const summary = readNonEmptyString(parsed, 'summary');
  const buildCommand = parseCommandSpec(parsed.buildCommand);
  const testCommand = parseCommandSpec(parsed.testCommand);
  const startCommand = parseCommandSpec(parsed.startCommand);
  const requiresBackend =
    typeof parsed.requiresBackend === 'boolean' ? parsed.requiresBackend : undefined;
  const healthPath = readNonEmptyString(parsed, 'healthPath');
  const notes = readNonEmptyString(parsed, 'notes');

  return {
    files,
    ...(patches.length > 0 ? { patches } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(buildCommand !== undefined ? { buildCommand } : {}),
    ...(testCommand !== undefined ? { testCommand } : {}),
    ...(startCommand !== undefined ? { startCommand } : {}),
    ...(requiresBackend !== undefined ? { requiresBackend } : {}),
    ...(healthPath !== undefined ? { healthPath } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

