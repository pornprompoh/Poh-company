import type { Agent, AgentToolKey } from '@poh-company/shared';

export class AgentPermissionError extends Error {
  public readonly roleKey: string;
  public readonly requestedTool: AgentToolKey;

  public constructor(roleKey: string, requestedTool: AgentToolKey, reason?: string) {
    super(
      reason ??
        `Permission denied: agent "${roleKey}" is not allowed to use tool "${requestedTool}".`,
    );
    this.name = 'AgentPermissionError';
    this.roleKey = roleKey;
    this.requestedTool = requestedTool;
  }
}

export function assertAgentToolAllowed(
  agent: Agent | null,
  tool: AgentToolKey,
  fallbackRoleKey = 'unknown',
): void {
  if (agent === null) {
    throw new AgentPermissionError(
      fallbackRoleKey,
      tool,
      `Permission denied: agent definition for "${fallbackRoleKey}" is missing; cannot authorize tool "${tool}".`,
    );
  }

  if (!agent.allowed_tools.includes(tool)) {
    throw new AgentPermissionError(agent.role_key, tool);
  }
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

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(candidate);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseStructuredLlmJson(rawContent: string): Record<string, unknown> | null {
  const trimmed = rawContent.trim();
  if (trimmed.length === 0) {
    return null;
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

  // 3. First balanced outer JSON object inside surrounding prose
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const slice = trimmed.slice(firstBrace, lastBrace + 1);
    const parsed = tryParseJsonObject(slice);
    if (parsed !== null) {
      return parsed;
    }
  }

  return null;
}

export interface GeneratedFilePatch {
  readonly path: string;
  readonly content: string;
}

export interface StructuredCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
}

export interface StructuredCodePatchOutput {
  readonly summary?: string;
  readonly files: readonly GeneratedFilePatch[];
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
    ...(summary !== undefined ? { summary } : {}),
    ...(buildCommand !== undefined ? { buildCommand } : {}),
    ...(testCommand !== undefined ? { testCommand } : {}),
    ...(startCommand !== undefined ? { startCommand } : {}),
    ...(requiresBackend !== undefined ? { requiresBackend } : {}),
    ...(healthPath !== undefined ? { healthPath } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

