import { LOOP_GUARDRAILS } from '@poh-company/shared';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import { parsePrerequisiteBlockedStatus } from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  assertAgentToolAllowed,
  isRecord,
  parseStructuredLlmJson,
  readNonEmptyString,
  sanitizeAgentTextAgainstChinese,
} from './tool-guard.js';

const CEO_CONTEXT_FILES = [
  'BRIEF.md',
  'HANDOFF.md',
  'QA_REPORT.md',
  'VISUAL_REPORT.md',
] as const;

type CeoAction = 'route_next' | 'retry' | 'pause' | 'complete';

const VERIFICATION_OR_RELEASE_NODES = new Set([
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
]);

const EXPLICIT_CHECK_ONLY_PROMPT_PATTERN =
  /(?:ไม่ต้องแก้โค้ด|ข้ามไปที่\s*node\s*(?:qa_engineer|visual_reviewer|devops_release)|skip\s+(?:dev|frontend|backend|coding)|แค่ตรวจ(?:สอบ)?|verify\s+only|audit\s+only|check\s+only)/i;

const BACKEND_PLANNING_HINT_PATTERN =
  /(?:\bapi\b|\/api\/|endpoint|database|\bsql\b|migration|backend|server\.mjs|sqlite|postgresql)/i;

export interface CeoManagerAgentOptions {
  readonly maxRetries?: number;
}

function clampMaxRetries(requested?: number): number {
  const value = requested ?? LOOP_GUARDRAILS.defaultMaxRetries;
  if (value < LOOP_GUARDRAILS.minRetries) {
    return LOOP_GUARDRAILS.minRetries;
  }
  if (value > LOOP_GUARDRAILS.maxRetriesCeiling) {
    return LOOP_GUARDRAILS.maxRetriesCeiling;
  }
  return value;
}

export type CeoSchemaDecision = 'PROCEED' | 'REROUTE' | 'ESCALATE' | 'COMPLETE' | 'BLOCKED';

export interface ParsedCeoManagerDecision {
  readonly schemaDecision?: CeoSchemaDecision;
  readonly action: CeoAction;
  readonly targetRole: string | undefined;
  readonly projectType: 'static_web' | 'fullstack_sql' | null;
  readonly loopRound?: number;
  readonly maxLoops?: number;
  readonly missingPrerequisites: readonly string[];
  readonly evidence?: string;
  readonly rootCause?: string | null;
  readonly handoffDirective?: string;
  readonly definitionOfDone: readonly string[];
  readonly legacySummary?: string;
  readonly legacyHandoffNotes?: string;
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseCeoAction(raw: string | undefined): CeoAction {
  if (raw === 'route_next' || raw === 'retry' || raw === 'pause' || raw === 'complete') {
    return raw;
  }
  return 'route_next';
}

/**
 * Parses CEO / Manager JSON outputs for both Step 6.17 strict schema
 * (`decision`, `target_role`, `project_type`, `missing_prerequisites`, `handoff_directive`)
 * and legacy `{ action, nextNodeId, summary, handoffNotes }`, with safe fallback.
 */
export function parseCeoManagerDecision(
  rawContent: string,
  availableNodeIds?: readonly string[],
): ParsedCeoManagerDecision {
  const parsed = parseStructuredLlmJson(rawContent);
  if (parsed === null || !isRecord(parsed)) {
    const blocked = parsePrerequisiteBlockedStatus(rawContent, null);
    if (blocked !== null) {
      const canRouteInternal =
        blocked.requiredUpstreamRole !== undefined &&
        blocked.requiredUpstreamRole !== 'owner' &&
        (availableNodeIds === undefined ||
          availableNodeIds.includes(blocked.requiredUpstreamRole));
      return {
        schemaDecision: 'BLOCKED',
        action: canRouteInternal ? 'route_next' : 'pause',
        targetRole: blocked.requiredUpstreamRole,
        projectType: null,
        missingPrerequisites: blocked.missingPrerequisites,
        evidence: blocked.reason,
        rootCause: null,
        handoffDirective: blocked.reason,
        definitionOfDone: [],
      };
    }
    return {
      action: 'route_next',
      targetRole: undefined,
      projectType: null,
      missingPrerequisites: [],
      definitionOfDone: [],
    };
  }

  const rawDecision = readNonEmptyString(parsed, 'decision')?.toUpperCase();
  const rawAction = readNonEmptyString(parsed, 'action')?.toLowerCase();
  const targetRole =
    readNonEmptyString(parsed, 'target_role') ?? readNonEmptyString(parsed, 'nextNodeId');
  const rawProjectType = readNonEmptyString(parsed, 'project_type');
  const projectType: 'static_web' | 'fullstack_sql' | null =
    rawProjectType === 'static_web' || rawProjectType === 'fullstack_sql' ? rawProjectType : null;
  const loopRound =
    typeof parsed.loop_round === 'number' && Number.isFinite(parsed.loop_round)
      ? parsed.loop_round
      : undefined;
  const maxLoops =
    typeof parsed.max_loops === 'number' && Number.isFinite(parsed.max_loops)
      ? parsed.max_loops
      : undefined;
  const missingPrerequisites = readStringList(parsed.missing_prerequisites);
  const definitionOfDone = readStringList(parsed.definition_of_done);
  const evidence = readNonEmptyString(parsed, 'evidence');
  const rootCause =
    parsed.root_cause === null ? null : readNonEmptyString(parsed, 'root_cause');
  const handoffDirective = readNonEmptyString(parsed, 'handoff_directive');
  const legacySummary = readNonEmptyString(parsed, 'summary');
  const legacyHandoffNotes = readNonEmptyString(parsed, 'handoffNotes');

  let schemaDecision: CeoSchemaDecision | undefined;
  let action: CeoAction;
  const normalizedTargetLower = targetRole?.toLowerCase();
  const isInternalTarget =
    targetRole !== undefined &&
    normalizedTargetLower !== 'owner' &&
    (availableNodeIds === undefined || availableNodeIds.includes(targetRole));

  if (rawDecision === 'PROCEED') {
    schemaDecision = 'PROCEED';
    action = normalizedTargetLower === 'owner' ? 'pause' : 'route_next';
  } else if (rawDecision === 'REROUTE') {
    schemaDecision = 'REROUTE';
    action = normalizedTargetLower === 'owner' ? 'pause' : 'retry';
  } else if (rawDecision === 'ESCALATE') {
    schemaDecision = 'ESCALATE';
    action = 'pause';
  } else if (rawDecision === 'COMPLETE') {
    schemaDecision = 'COMPLETE';
    action = 'complete';
  } else if (rawDecision === 'BLOCKED') {
    schemaDecision = 'BLOCKED';
    action = isInternalTarget ? 'route_next' : 'pause';
  } else {
    action = parseCeoAction(rawAction);
  }

  return {
    ...(schemaDecision !== undefined ? { schemaDecision } : {}),
    action,
    targetRole,
    projectType,
    ...(loopRound !== undefined ? { loopRound } : {}),
    ...(maxLoops !== undefined ? { maxLoops } : {}),
    missingPrerequisites,
    ...(evidence !== undefined ? { evidence } : {}),
    ...(rootCause !== undefined ? { rootCause } : {}),
    ...(handoffDirective !== undefined ? { handoffDirective } : {}),
    definitionOfDone,
    ...(legacySummary !== undefined ? { legacySummary } : {}),
    ...(legacyHandoffNotes !== undefined ? { legacyHandoffNotes } : {}),
  };
}

export class CeoManagerAgent implements AgentStepHandler {
  private readonly maxRetries: number;

  public constructor(options: CeoManagerAgentOptions = {}) {
    this.maxRetries = clampMaxRetries(options.maxRetries);
  }

  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'route_next', context.roleKey);
    assertAgentToolAllowed(context.agent, 'update_status', context.roleKey);

    const agent = context.agent!;

    // Fail-safe loop ceiling enforcement BEFORE invoking LLM
    if (context.project.retry_count >= this.maxRetries) {
      const pauseSummary =
        `CEO / Manager paused "${context.project.title}": retry ceiling ` +
        `(${context.project.retry_count}/${this.maxRetries}) reached. Owner review required.`;

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'ceo_loop_ceiling_pause',
        note: pauseSummary,
      });

      return {
        decision: 'pause',
        projectStatusUpdate: 'paused',
        summary: pauseSummary,
        stepStatus: 'paused',
      };
    }

    const hasSpecOrPackage =
      (await context.sandbox.exists('SPEC.md')) || (await context.sandbox.exists('package.json'));
    const explicitCheckOnly = EXPLICIT_CHECK_ONLY_PROMPT_PATTERN.test(context.project.prompt);
    const isFreshOwnerEntry = context.stepIndex === 1 && context.project.retry_count === 0;
    const isFastTrackSimple =
      !hasSpecOrPackage &&
      !context.project.prompt.includes('## Revision Request') &&
      context.project.retry_count === 0 &&
      context.project.prompt.trim().length < 400;

    // CRITICAL: On a fresh run/revision starting at CEO (retry_count=0, stepIndex=1),
    // never load stale QA_REPORT.md / VISUAL_REPORT.md from a previous run unless the Owner explicitly requested check-only.
    const ceoContextFilesToRead =
      isFastTrackSimple || (isFreshOwnerEntry && !explicitCheckOnly)
        ? (['BRIEF.md', 'HANDOFF.md'] as const)
        : CEO_CONTEXT_FILES;

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      ceoContextFilesToRead,
    );

    const isRevisionMode =
      hasSpecOrPackage ||
      (mdContext['BRIEF.md']?.includes('## Revision Request') ?? false) ||
      mdContext['QA_REPORT.md'] !== undefined ||
      mdContext['VISUAL_REPORT.md'] !== undefined ||
      context.project.retry_count > 0;

    const availableNodeIds = context.company.workflow_graph.nodes.map((node) => node.id);
    const defaultNextNode = availableNodeIds.includes('pm_ba')
      ? 'pm_ba'
      : availableNodeIds.find((id) => id !== context.node.id);
    const planningAndDevNodes = availableNodeIds.filter(
      (id) => id !== context.node.id && (explicitCheckOnly || !VERIFICATION_OR_RELEASE_NODES.has(id)),
    );

    const contextSummaryBlock = Object.entries(mdContext)
      .map(([fileName, content]) => `### ${fileName}\n${content}`)
      .join('\n\n');

    const userPrompt = [
      '=== LATEST OWNER REQUEST (HIGHEST PRIORITY — ROUTE TO FULFILL THIS EXACT ORDER) ===',
      context.project.prompt.trim(),
      '==================================================================================',
      '',
      `Project: ${context.project.title} (slug: ${context.project.slug})`,
      `Mode: ${
        isRevisionMode
          ? 'REVISION / FEEDBACK LOOP'
          : isFastTrackSimple
            ? 'NEW PROJECT (FAST-TRACK BRIEF — concise deliverables, zero code)'
            : 'NEW PROJECT'
      }`,
      `Status: ${context.project.status} | Retry Count: ${context.project.retry_count}/${this.maxRetries}`,
      `Allowed nextNodeId targets: ${planningAndDevNodes.join(', ') || availableNodeIds.join(', ')}`,
      '',
      'Current Markdown Context:',
      contextSummaryBlock || '(no markdown files yet)',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "decision": "PROCEED | REROUTE | ESCALATE | COMPLETE | BLOCKED",',
      '  "project_type": "static_web | fullstack_sql | null",',
      '  "loop_round": 1,',
      `  "max_loops": ${this.maxRetries},`,
      '  "target_role": "<node id from Allowed nextNodeId targets, or owner on ESCALATE/BLOCKED>",',
      '  "missing_prerequisites": ["<missing artifact or empty []>"],',
      '  "evidence": "<max 300 chars concise factual evidence, metrics, or status summary>",',
      '  "root_cause": "<concise single sentence root cause or null>",',
      '  "handoff_directive": "<max 200 chars action-verb directive referencing the EXACT Latest Owner Request (NEVER Chinese)>",',
      '  "definition_of_done": ["<measurable pass criterion>"]',
      '}',
      `Rules: Never exceed ${this.maxRetries} retries (return "ESCALATE" to "owner" if stuck). Return "BLOCKED" if required input/QA_REPORT is missing. Do not write application code. NEVER claim edits are completed unless engineers ran after this request. NEVER route directly to qa_engineer/visual_reviewer/devops_release on a code/UI revision unless explicitly told to skip dev.`,
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.ceo_manager;
    const effectiveMaxTokens = isFastTrackSimple ? Math.min(mastery.maxTokens, 1_600) : mastery.maxTokens;
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      roleKey: context.roleKey,
      executionPurpose: 'planning',
      messages: [
        {
          role: 'system',
          content: composeSpecialistSystemPrompt('ceo_manager', agent.system_prompt),
        },
        { role: 'user', content: userPrompt },
      ],
      jsonMode: true,
      temperature: mastery.temperature,
      maxTokens: effectiveMaxTokens,
    });

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: 'ceo_manager_decision',
      model: {
        provider: completion.provider,
        requestedModel: completion.requestedModel,
        actualModel: completion.actualModel,
        usedFallback: completion.usedFallback,
        ...(completion.fallbackReason !== undefined
          ? { fallbackReason: completion.fallbackReason }
          : {}),
        durationMs: completion.durationMs,
      },
      rawPrompt: userPrompt,
      rawOutput: completion.content,
    });

    const parsedDecision = parseCeoManagerDecision(completion.content, availableNodeIds);
    let action = parsedDecision.action;

    const requestedNextNode = parsedDecision.targetRole;
    let validNextNodeId =
      requestedNextNode !== undefined &&
      requestedNextNode !== context.node.id &&
      availableNodeIds.includes(requestedNextNode)
        ? requestedNextNode
        : defaultNextNode;

    // Hard Anti-Skip Guard:
    // On a fresh run or Revision Request (retry_count=0) that isn't explicitly verify-only,
    // NEVER allow CEO / Manager to bypass implementation engineers directly to QA / Visual / DevOps
    // unless explicitly reporting BLOCKED on missing QA/Visual report with existing workspace specs.
    const isValidBlockedVerificationTriage =
      parsedDecision.schemaDecision === 'BLOCKED' &&
      parsedDecision.missingPrerequisites.length > 0 &&
      hasSpecOrPackage &&
      !context.project.prompt.includes('## Revision Request');
    let overrodePrematureRoute = false;
    if (
      action !== 'pause' &&
      validNextNodeId !== undefined &&
      VERIFICATION_OR_RELEASE_NODES.has(validNextNodeId) &&
      context.project.retry_count === 0 &&
      !explicitCheckOnly &&
      !isValidBlockedVerificationTriage
    ) {
      const wantsBackendPlanning = BACKEND_PLANNING_HINT_PATTERN.test(context.project.prompt);
      const safeEngineeringTarget =
        hasSpecOrPackage && !wantsBackendPlanning && availableNodeIds.includes('frontend_dev')
          ? 'frontend_dev'
          : (defaultNextNode ??
            (availableNodeIds.includes('frontend_dev') ? 'frontend_dev' : validNextNodeId));
      if (safeEngineeringTarget !== validNextNodeId) {
        console.warn(
          `[ceo-manager] Overrode premature route "${validNextNodeId}" -> "${safeEngineeringTarget}" so engineers implement "${context.project.prompt.slice(0, 60)}".`,
        );
        validNextNodeId = safeEngineeringTarget;
        overrodePrematureRoute = true;
      }
    }

    const defaultRoutingSummary =
      action === 'pause'
        ? `Paused workflow (${parsedDecision.schemaDecision ?? action}): ${parsedDecision.evidence ?? parsedDecision.rootCause ?? 'requires owner review'}.`
        : `Routing "${context.project.prompt.trim().slice(0, 100)}" to ${validNextNodeId ?? 'next step'} for implementation.`;
    const rawSummary =
      parsedDecision.handoffDirective ??
      parsedDecision.legacySummary ??
      parsedDecision.evidence;
    const summary = overrodePrematureRoute
      ? defaultRoutingSummary
      : sanitizeAgentTextAgainstChinese(
          rawSummary,
          defaultRoutingSummary,
          context.project.prompt,
        );

    const structuredNotesParts: string[] = [];
    if (parsedDecision.projectType !== null) {
      structuredNotesParts.push(`- Project Type: \`${parsedDecision.projectType}\``);
    }
    if (parsedDecision.missingPrerequisites.length > 0) {
      structuredNotesParts.push(
        `- Missing Prerequisites: ${parsedDecision.missingPrerequisites.join(', ')}`,
      );
    }
    if (parsedDecision.evidence !== undefined) {
      structuredNotesParts.push(`- Evidence: ${parsedDecision.evidence}`);
    }
    if (parsedDecision.rootCause !== undefined && parsedDecision.rootCause !== null) {
      structuredNotesParts.push(`- Root Cause: ${parsedDecision.rootCause}`);
    }
    if (parsedDecision.handoffDirective !== undefined) {
      structuredNotesParts.push(`- Directive: ${parsedDecision.handoffDirective}`);
    }
    if (parsedDecision.definitionOfDone.length > 0) {
      structuredNotesParts.push(
        '- Definition of Done:',
        ...parsedDecision.definitionOfDone.map((item) => `  - ${item}`),
      );
    }

    const defaultHandoffNotes =
      structuredNotesParts.length > 0
        ? structuredNotesParts.join('\n')
        : `Mode: ${isRevisionMode ? 'Revision' : 'New Project'}\nTarget: ${validNextNodeId ?? 'next'}\nDirectives: ${summary}`;
    const handoffNotes = sanitizeAgentTextAgainstChinese(
      parsedDecision.legacyHandoffNotes,
      defaultHandoffNotes,
      context.project.prompt,
    );

    // Secondary loop ceiling safeguard if LLM asks to retry at the limit
    if (
      action === 'retry' &&
      (context.project.retry_count + 1 >= this.maxRetries ||
        (parsedDecision.loopRound !== undefined &&
          parsedDecision.loopRound >=
            (parsedDecision.maxLoops !== undefined
              ? Math.max(this.maxRetries, parsedDecision.maxLoops)
              : this.maxRetries) &&
          parsedDecision.loopRound >= LOOP_GUARDRAILS.maxRetriesCeiling))
    ) {
      action = 'pause';
    }

    const handoffMarkdown = [
      '# CEO / Manager Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isRevisionMode ? 'Revision / Feedback Loop' : 'New Project'}`,
      `- Action: \`${parsedDecision.schemaDecision ?? action}\``,
      `- Next Node: \`${action === 'pause' ? (requestedNextNode ?? 'owner') : (validNextNodeId ?? 'none')}\``,
      `- Retries: ${context.project.retry_count}/${this.maxRetries}`,
      '',
      '## Directives',
      handoffNotes,
      '',
    ].join('\n');

    if (action === 'pause') {
      return {
        decision: 'pause',
        projectStatusUpdate: 'paused',
        summary,
        stepStatus: 'paused',
        markdownOutputs: { 'HANDOFF.md': handoffMarkdown },
      };
    }

    if (action === 'complete') {
      return {
        decision: 'done',
        projectStatusUpdate: 'done',
        summary,
        stepStatus: 'completed',
        markdownOutputs: { 'HANDOFF.md': handoffMarkdown },
      };
    }

    if (action === 'retry') {
      return {
        decision: 'retry',
        retryIncrement: 1,
        ...(validNextNodeId !== undefined ? { retryTargetNodeId: validNextNodeId } : {}),
        summary,
        stepStatus: 'retry',
        markdownOutputs: { 'HANDOFF.md': handoffMarkdown },
      };
    }

    return {
      decision: 'next',
      ...(validNextNodeId !== undefined ? { nextNodeId: validNextNodeId } : {}),
      summary,
      stepStatus: 'completed',
      markdownOutputs: { 'HANDOFF.md': handoffMarkdown },
    };
  }
}
