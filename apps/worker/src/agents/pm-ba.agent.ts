import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import {
  parsePrerequisiteBlockedStatus,
  resolveBlockedGateStepResult,
} from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  assertAgentToolAllowed,
  formatLatestOwnerRequestBlock,
  parseStructuredLlmJson,
  readNonEmptyString,
  sanitizeAgentTextAgainstChinese,
  stripThinkingTags,
} from './tool-guard.js';

export class PmBaAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    assertAgentToolAllowed(context.agent, 'write_md', context.roleKey);

    const agent = context.agent!;

    const briefContent = (await context.sandbox.exists('BRIEF.md'))
      ? await context.sandbox.readFile('BRIEF.md')
      : `# ${context.project.title}\n\n${context.project.prompt}`;

    const handoffContent = (await context.sandbox.exists('HANDOFF.md'))
      ? await context.sandbox.readFile('HANDOFF.md')
      : '';

    const userPrompt = [
      formatLatestOwnerRequestBlock(
        context.project.prompt,
        'Produce or update SPEC.md and TASKS.md specifically for this Latest Owner Request (treat older BRIEF.md revision history as context only).',
      ),
      '',
      `Project: ${context.project.title}`,
      '',
      '### BRIEF.md',
      briefContent,
      handoffContent.length > 0 ? `\n### HANDOFF.md\n${handoffContent}` : '',
      context.roleSkills !== undefined && context.roleSkills.length > 0
        ? `\n${context.roleSkills}`
        : '',
      context.lessonsLearned !== undefined && context.lessonsLearned.length > 0
        ? `\n${context.lessonsLearned}`
        : '',
      context.goldenExample !== undefined &&
      context.goldenExample.length > 0 &&
      context.retryDecision === undefined
        ? `\n${context.goldenExample}`
        : '',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "specMarkdown": "<full SPEC.md covering overview, goals, data entities, core CRUD user flows, acceptance criteria, and edge cases without scope creep>",',
      '  "tasksMarkdown": "<full TASKS.md with prioritized checklists grouped by Architect, UI/UX, Frontend, Backend, QA, Visual Reviewer, DevOps>",',
      '  "summary": "<concise 1-2 sentence handoff summary for System Architect>"',
      '}',
      'If required owner inputs/goals are missing, stop and output ONLY STATUS: BLOCKED with MISSING_PREREQUISITES, REQUIRED_UPSTREAM_ROLE, and REASON.',
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.pm_ba;
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        {
          role: 'system',
          content: composeSpecialistSystemPrompt('pm_ba', agent.system_prompt),
        },
        { role: 'user', content: userPrompt },
      ],
      jsonMode: true,
      temperature: mastery.temperature,
      maxTokens: mastery.maxTokens,
    });

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: 'pm_ba_spec_and_tasks',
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
    const blockedStatus = parsePrerequisiteBlockedStatus(completion.content, parsed);
    if (blockedStatus !== null) {
      return resolveBlockedGateStepResult(context, blockedStatus);
    }

    const specMarkdown =
      (parsed !== null ? readNonEmptyString(parsed, 'specMarkdown') : undefined) ??
      [
        `# Product Specification — ${context.project.title}`,
        '',
        '## Overview & Requirements',
        stripThinkingTags(completion.content) || context.project.prompt,
        '',
      ].join('\n');

    const tasksMarkdown =
      (parsed !== null ? readNonEmptyString(parsed, 'tasksMarkdown') : undefined) ??
      [
        `# Implementation Tasks — ${context.project.title}`,
        '',
        '## Architect',
        '- [ ] Define folder blueprint, API contracts, and data schema (`ARCHITECTURE.md` + `.sql`)',
        '',
        '## UI/UX Designer',
        '- [ ] Define Design Tokens and responsive rules for `1440px` and `390px` (`DESIGN.md`)',
        '',
        '## Frontend & Backend Dev',
        '- [ ] Implement application code per `SPEC.md`, `ARCHITECTURE.md`, and `DESIGN.md`',
        '',
        '## QA, Visual Reviewer & DevOps',
        '- [ ] Run build/tests, verify `1440px`/`390px` viewports, and open PR',
        '',
      ].join('\n');

    const defaultSummary = `PM / BA generated SPEC.md and TASKS.md for "${context.project.title}" and handed off to System Architect.`;
    const summary = sanitizeAgentTextAgainstChinese(
      parsed !== null ? readNonEmptyString(parsed, 'summary') : undefined,
      defaultSummary,
      context.project.prompt,
    );

    await context.sandbox.writeMarkdown('SPEC.md', specMarkdown);
    await context.sandbox.writeMarkdown('TASKS.md', tasksMarkdown);

    const hasArchitectNode = context.company.workflow_graph.nodes.some(
      (node) => node.id === 'architect',
    );

    return {
      decision: 'next',
      ...(hasArchitectNode ? { nextNodeId: 'architect' } : {}),
      summary,
      stepStatus: 'completed',
    };
  }
}
