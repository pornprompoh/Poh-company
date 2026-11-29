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
} from './tool-guard.js';

const CEO_CONTEXT_FILES = [
  'BRIEF.md',
  'HANDOFF.md',
  'QA_REPORT.md',
  'VISUAL_REPORT.md',
] as const;

type CeoAction = 'route_next' | 'retry' | 'pause' | 'complete';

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
    const isFastTrackSimple =
      !hasSpecOrPackage &&
      !context.project.prompt.includes('## Revision Request') &&
      context.project.retry_count === 0 &&
      context.project.prompt.trim().length < 400;

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      isFastTrackSimple ? ['BRIEF.md', 'HANDOFF.md'] : CEO_CONTEXT_FILES,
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

    const contextSummaryBlock = Object.entries(mdContext)
      .map(([fileName, content]) => `### ${fileName}\n${content}`)
      .join('\n\n');

    const userPrompt = [
      `Project: ${context.project.title} (slug: ${context.project.slug})`,
      `Mode: ${
        isRevisionMode
          ? 'REVISION / FEEDBACK LOOP'
          : isFastTrackSimple
            ? 'NEW PROJECT (FAST-TRACK BRIEF — concise deliverables, zero code)'
            : 'NEW PROJECT'
      }`,
      `Status: ${context.project.status} | Retry Count: ${context.project.retry_count}/${this.maxRetries}`,
      `Available workflow nodes: ${availableNodeIds.join(', ')}`,
      '',
      'Current Markdown Context:',
      contextSummaryBlock || '(no markdown files yet)',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "action": "route_next" | "retry" | "pause" | "complete",',
      '  "nextNodeId": "<node id from available workflow nodes>",',
      '  "summary": "<concise 1-2 sentence Thai/English summary for project_messages>",',
      '  "handoffNotes": "<concise markdown handoff directives for the next agent>"',
      '}',
      `Rules: Never exceed ${this.maxRetries} retries (return "pause" if stuck). Do not write application code.`,
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.ceo_manager;
    const effectiveMaxTokens = isFastTrackSimple ? Math.min(mastery.maxTokens, 900) : mastery.maxTokens;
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
    const validNextNodeId =
      requestedNextNode !== undefined &&
      requestedNextNode !== context.node.id &&
      availableNodeIds.includes(requestedNextNode)
        ? requestedNextNode
        : defaultNextNode;

    const summary =
      (parsed !== null ? readNonEmptyString(parsed, 'summary') : undefined) ??
      `CEO / Manager routed "${context.project.title}" (${isRevisionMode ? 'revision' : 'new'}) to ${validNextNodeId ?? 'next step'}.`;

    const handoffNotes =
      (parsed !== null ? readNonEmptyString(parsed, 'handoffNotes') : undefined) ??
      `Mode: ${isRevisionMode ? 'Revision' : 'New Project'}\nTarget: ${validNextNodeId ?? 'next'}\nDirectives: ${summary}`;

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
