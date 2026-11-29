import { LOOP_GUARDRAILS } from '@poh-company/shared';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  assertAgentToolAllowed,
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

function parseCeoAction(raw: string | undefined): CeoAction {
  if (raw === 'route_next' || raw === 'retry' || raw === 'pause' || raw === 'complete') {
    return raw;
  }
  return 'route_next';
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
      '  "action": "route_next" | "retry" | "pause" | "complete",',
      '  "nextNodeId": "<node id from Allowed nextNodeId targets>",',
      '  "summary": "<concise 1-2 sentence English or Thai delegation summary (NEVER Chinese) — state what team will do next; NEVER claim code was already edited>",',
      '  "handoffNotes": "<concise English or Thai markdown directives (NEVER Chinese) referencing the EXACT Latest Owner Request>"',
      '}',
      `Rules: Never exceed ${this.maxRetries} retries (return "pause" if stuck). Do not write application code. NEVER claim edits are completed unless engineers ran after this request. NEVER route directly to qa_engineer/visual_reviewer/devops_release on a code/UI revision unless explicitly told to skip dev.`,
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

    const parsed = parseStructuredLlmJson(completion.content);
    const rawAction = parsed !== null ? readNonEmptyString(parsed, 'action') : undefined;
    let action = parseCeoAction(rawAction);

    const requestedNextNode = parsed !== null ? readNonEmptyString(parsed, 'nextNodeId') : undefined;
    let validNextNodeId =
      requestedNextNode !== undefined &&
      requestedNextNode !== context.node.id &&
      availableNodeIds.includes(requestedNextNode)
        ? requestedNextNode
        : defaultNextNode;

    // Hard Anti-Skip Guard:
    // On a fresh run or Revision Request (retry_count=0) that isn't explicitly verify-only,
    // NEVER allow CEO / Manager to bypass implementation engineers directly to QA / Visual / DevOps.
    let overrodePrematureRoute = false;
    if (
      validNextNodeId !== undefined &&
      VERIFICATION_OR_RELEASE_NODES.has(validNextNodeId) &&
      context.project.retry_count === 0 &&
      !explicitCheckOnly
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

    const defaultRoutingSummary = `Routing "${context.project.prompt.trim().slice(0, 100)}" to ${validNextNodeId ?? 'next step'} for implementation.`;
    const rawSummary = parsed !== null ? readNonEmptyString(parsed, 'summary') : undefined;
    const summary = overrodePrematureRoute
      ? defaultRoutingSummary
      : sanitizeAgentTextAgainstChinese(
          rawSummary,
          defaultRoutingSummary,
          context.project.prompt,
        );

    const defaultHandoffNotes = `Mode: ${isRevisionMode ? 'Revision' : 'New Project'}\nTarget: ${validNextNodeId ?? 'next'}\nDirectives: ${summary}`;
    const handoffNotes = sanitizeAgentTextAgainstChinese(
      parsed !== null ? readNonEmptyString(parsed, 'handoffNotes') : undefined,
      defaultHandoffNotes,
      context.project.prompt,
    );

    // Secondary loop ceiling safeguard if LLM asks to retry at the limit
    if (action === 'retry' && context.project.retry_count + 1 >= this.maxRetries) {
      action = 'pause';
    }

    const handoffMarkdown = [
      '# CEO / Manager Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isRevisionMode ? 'Revision / Feedback Loop' : 'New Project'}`,
      `- Action: \`${action}\``,
      `- Next Node: \`${validNextNodeId ?? 'none'}\``,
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
