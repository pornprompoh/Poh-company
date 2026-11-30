import type { AgentStepContext, AgentStepResult } from '../engine/orchestrator.js';
import {
  isRecord,
  readNonEmptyString,
  sanitizeAgentTextAgainstChinese,
  stripThinkingTags,
} from './tool-guard.js';

export interface ParsedBlockedGateResult {
  readonly blocked: true;
  readonly missingPrerequisites: readonly string[];
  readonly requiredUpstreamRole: string | undefined;
  readonly reason: string;
}

const KNOWN_ROLE_KEYS = new Set<string>([
  'owner',
  'ceo_manager',
  'pm_ba',
  'architect',
  'ui_designer',
  'backend_dev',
  'frontend_dev',
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
]);

const NORMAL_JSON_PAYLOAD_KEYS: readonly string[] = [
  'specMarkdown',
  'tasksMarkdown',
  'architectureMarkdown',
  'designMarkdown',
  'files',
  'patches',
  'prTitle',
  'prBody',
];

function stripMarkdownWrapper(raw: string): string {
  const withoutThinking = stripThinkingTags(raw).trim();
  const fenced = /^```(?:markdown|md|text|yaml)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(
    withoutThinking,
  );
  return fenced?.[1]?.trim() ?? withoutThinking;
}

function readStringArrayField(
  record: Record<string, unknown>,
  keys: readonly string[],
): string[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().replace(/^`+|`+$/g, ''))
        .filter((item) => item.length > 0 && item !== '...' && item.toLowerCase() !== 'none');
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      return parsePrerequisiteListText(value);
    }
  }
  return [];
}

function parsePrerequisiteListText(rawValue: string): string[] {
  const unwrapped = rawValue.trim().replace(/^\[/, '').replace(/\]$/, '');
  return unwrapped
    .split(/[,;\n]/)
    .map((item) => item.trim().replace(/^[`"']+|[`"']+$/g, '').trim())
    .filter(
      (item) =>
        item.length > 0 &&
        item !== '...' &&
        item.toLowerCase() !== 'none' &&
        !item.startsWith('เช่น '),
    );
}

function normalizeUpstreamRoleToken(rawRole: string | undefined): string | undefined {
  if (rawRole === undefined) {
    return undefined;
  }
  const cleaned = rawRole
    .replace(/`/g, ' ')
    .replace(/["']/g, ' ')
    .trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  // Handle single role or first valid role token from union descriptions like "ceo_manager | owner"
  const tokens = cleaned
    .split(/[\s,|/]+|หรือ/i)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  for (const token of tokens) {
    if (KNOWN_ROLE_KEYS.has(token)) {
      return token;
    }
  }
  const firstCandidate = tokens.find((token) => /^[a-z0-9_-]+$/.test(token));
  return firstCandidate;
}

function readFirstNonEmptyFromRecord(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const val = readNonEmptyString(record, key);
    if (val !== undefined) {
      return val;
    }
  }
  return undefined;
}

function hasAnyNormalPayloadKey(record: Record<string, unknown>): boolean {
  return NORMAL_JSON_PAYLOAD_KEYS.some((key) => {
    const val = record[key];
    if (typeof val === 'string') {
      return val.trim().length > 0;
    }
    if (Array.isArray(val)) {
      return val.length > 0;
    }
    return false;
  });
}

/**
 * Parses prerequisite BLOCKED gate outputs in both strict JSON and Markdown formats:
 * - JSON: `{ "status" | "verdict" | "decision": "BLOCKED", "missing_prerequisites": [...], "required_upstream_role" | "target_role": "...", "reason" | "evidence": "..." }`
 * - Markdown: `STATUS: BLOCKED`, `MISSING_PREREQUISITES: [...]`, `REQUIRED_UPSTREAM_ROLE: ...`, `REASON: ...`
 */
export function parsePrerequisiteBlockedStatus(
  rawContent: string,
  parsedJson?: Record<string, unknown> | null,
): ParsedBlockedGateResult | null {
  if (parsedJson !== undefined && parsedJson !== null && isRecord(parsedJson)) {
    const rawStatus = readFirstNonEmptyFromRecord(parsedJson, [
      'status',
      'verdict',
      'decision',
    ]);
    if (rawStatus !== undefined && rawStatus.trim().toUpperCase() === 'BLOCKED') {
      const missingPrerequisites = readStringArrayField(parsedJson, [
        'missing_prerequisites',
        'missingPrerequisites',
      ]);
      const rawRole = readFirstNonEmptyFromRecord(parsedJson, [
        'required_upstream_role',
        'requiredUpstreamRole',
        'target_role',
        'targetRole',
      ]);
      const requiredUpstreamRole = normalizeUpstreamRoleToken(rawRole);
      const reason =
        readFirstNonEmptyFromRecord(parsedJson, ['reason', 'evidence', 'summary']) ??
        (missingPrerequisites.length > 0
          ? `Missing prerequisite artifact(s): ${missingPrerequisites.join(', ')}.`
          : 'Blocked due to missing prerequisite artifact(s).');

      return {
        blocked: true,
        missingPrerequisites,
        requiredUpstreamRole,
        reason,
      };
    }

    if (hasAnyNormalPayloadKey(parsedJson)) {
      return null;
    }
  }

  const normalizedText = stripMarkdownWrapper(rawContent);
  if (normalizedText.length === 0) {
    return null;
  }

  const statusLineMatch = /(?:^|\n)\s*(?:[-*]\s*)?`?STATUS:\s*`?BLOCKED`?\b/im.exec(
    normalizedText,
  );
  if (statusLineMatch === null) {
    return null;
  }

  const missingMatch = /(?:^|\n)\s*(?:[-*]\s*)?`?MISSING_PREREQUISITES:`?\s*(.+)/im.exec(
    normalizedText,
  );
  const roleMatch = /(?:^|\n)\s*(?:[-*]\s*)?`?REQUIRED_UPSTREAM_ROLE:`?\s*(.+)/im.exec(
    normalizedText,
  );
  const reasonMatch = /(?:^|\n)\s*(?:[-*]\s*)?`?REASON:`?\s*(.+)/im.exec(
    normalizedText,
  );

  const missingPrerequisites =
    missingMatch?.[1] !== undefined ? parsePrerequisiteListText(missingMatch[1]) : [];
  const requiredUpstreamRole = normalizeUpstreamRoleToken(roleMatch?.[1]);
  const extractedReason = reasonMatch?.[1]?.trim().replace(/^`+|`+$/g, '').trim();
  const reason =
    extractedReason !== undefined && extractedReason.length > 0
      ? extractedReason
      : missingPrerequisites.length > 0
        ? `Missing prerequisite(s): ${missingPrerequisites.join(', ')}.`
        : 'Blocked: required prerequisite input is missing.';

  return {
    blocked: true,
    missingPrerequisites,
    requiredUpstreamRole,
    reason,
  };
}

/**
 * Resolves a parsed prerequisite BLOCKED result into either an upstream retry transition
 * (when a valid non-self upstream node exists in the workflow graph) or a fail-safe pause
 * (when escalating to `owner` or no valid internal upstream node is present).
 */
export async function resolveBlockedGateStepResult(
  context: AgentStepContext,
  blocked: ParsedBlockedGateResult,
): Promise<AgentStepResult> {
  const missingListText =
    blocked.missingPrerequisites.length > 0
      ? blocked.missingPrerequisites.join(', ')
      : 'unspecified prerequisites';
  const upstreamLabel = blocked.requiredUpstreamRole ?? 'owner';

  await context.hybridContext.writeRawLog(context.sandbox, {
    projectId: context.project.id,
    nodeId: context.node.id,
    roleKey: context.roleKey,
    event: `${context.roleKey}_blocked_prerequisite`,
    note: `BLOCKED waiting on ${upstreamLabel}; missing=[${missingListText}]; reason=${blocked.reason}`,
  });

  const matchingUpstreamNode =
    blocked.requiredUpstreamRole !== undefined && blocked.requiredUpstreamRole !== 'owner'
      ? context.company.workflow_graph.nodes.find(
          (node) =>
            node.id !== context.node.id &&
            (node.id === blocked.requiredUpstreamRole ||
              node.data.role_key === blocked.requiredUpstreamRole),
        )
      : undefined;

  if (matchingUpstreamNode !== undefined) {
    const defaultRetrySummary =
      `${context.roleKey} BLOCKED (${missingListText}): ${blocked.reason} ` +
      `-> routing back to ${matchingUpstreamNode.id}.`;
    const summary = sanitizeAgentTextAgainstChinese(
      defaultRetrySummary,
      defaultRetrySummary,
      context.project.prompt,
    );
    return {
      decision: 'retry',
      retryIncrement: 1,
      retryTargetNodeId: matchingUpstreamNode.id,
      stepStatus: 'retry',
      summary,
    };
  }

  const defaultPauseSummary =
    `${context.roleKey} BLOCKED (${missingListText}): ${blocked.reason} ` +
    `(requires ${upstreamLabel} input).`;
  const summary = sanitizeAgentTextAgainstChinese(
    defaultPauseSummary,
    defaultPauseSummary,
    context.project.prompt,
  );
  return {
    decision: 'pause',
    projectStatusUpdate: 'paused',
    stepStatus: 'paused',
    summary,
  };
}
