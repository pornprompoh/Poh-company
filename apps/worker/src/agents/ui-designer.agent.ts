import {
  ensureDesignTokensFromDesignMd,
  saveDesignTokens,
} from '../contracts/contract-loader.js';
import { validateAndNormalizeDesignTokens } from '../contracts/contract-schemas.js';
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

function ensureResponsiveViewportSpecs(markdown: string): string {
  const hasDesktop = /1440\s*px/i.test(markdown);
  const hasMobile = /390\s*px/i.test(markdown);

  if (hasDesktop && hasMobile) {
    return markdown;
  }

  const additions: string[] = ['', '## Responsive Viewport Rules (Required)'];
  if (!hasDesktop) {
    additions.push(
      '- **Desktop (`1440px`):** Multi-column layout with balanced max-width container, visible navigation header, and structured grid spacing.',
    );
  }
  if (!hasMobile) {
    additions.push(
      '- **Mobile (`390px`):** Single-column stacked layout, touch-friendly controls (>= 44px hit targets), zero horizontal overflow.',
    );
  }

  return `${markdown.trimEnd()}\n${additions.join('\n')}\n`;
}

export class UiDesignerAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    assertAgentToolAllowed(context.agent, 'write_md', context.roleKey);

    const agent = context.agent!;

    const briefContent = (await context.sandbox.exists('BRIEF.md'))
      ? await context.sandbox.readFile('BRIEF.md')
      : `# ${context.project.title}\n\n${context.project.prompt}`;
    const specContent = (await context.sandbox.exists('SPEC.md'))
      ? await context.sandbox.readFile('SPEC.md')
      : '';
    const archContent = (await context.sandbox.exists('ARCHITECTURE.md'))
      ? await context.sandbox.readFile('ARCHITECTURE.md')
      : '';

    const userPrompt = [
      formatLatestOwnerRequestBlock(
        context.project.prompt,
        'Design or update DESIGN.md and DESIGN_TOKENS.json specifically to fulfill this Latest Owner Request.',
      ),
      '',
      `Project: ${context.project.title}`,
      '',
      '### BRIEF.md',
      briefContent,
      specContent.length > 0 ? `\n### SPEC.md\n${specContent}` : '',
      archContent.length > 0 ? `\n### ARCHITECTURE.md\n${archContent}` : '',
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
      '  "designMarkdown": "<full DESIGN.md including Design Tokens (colors, typography, spacing, radius, shadows), Component & Layout Spec (navigation, empty/loading/error states, interactions), and explicit Responsive Rules for BOTH Desktop 1440px and Mobile 390px>",',
      '  "designTokens": { "version": 1, "theme": { "background": "#0f172a", "surface": "#1e293b", "textPrimary": "#f8fafc", "accent": "#38bdf8" }, "typography": { "headingDesktopPx": 48, "headingMobilePx": 32, "bodyPx": 16, "fontFamily": "Inter, sans-serif" }, "layout": { "centered": false, "maxWidthPx": 1200, "allowHorizontalOverflow": false } },',
      '  "summary": "<concise 1-2 sentence handoff summary for Frontend and Backend Dev>"',
      '}',
      'If SPEC.md or screen requirements are missing, output ONLY STATUS: BLOCKED with MISSING_PREREQUISITES, REQUIRED_UPSTREAM_ROLE, and REASON.',
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.ui_designer;
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        {
          role: 'system',
          content: composeSpecialistSystemPrompt('ui_designer', agent.system_prompt),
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
      event: 'ui_designer_spec',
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
    const rawDesignMarkdown =
      (parsed !== null ? readNonEmptyString(parsed, 'designMarkdown') : undefined) ??
      [
        `# UI/UX Design Specification — ${context.project.title}`,
        '',
        stripThinkingTags(completion.content) || 'Minimalist dark mode design tokens and layout specification.',
      ].join('\n');

    const designMarkdown = ensureResponsiveViewportSpecs(rawDesignMarkdown);

    await context.sandbox.writeMarkdown('DESIGN.md', designMarkdown);

    const parsedTokens =
      parsed !== null && 'designTokens' in parsed
        ? validateAndNormalizeDesignTokens(parsed.designTokens)
        : null;
    if (parsedTokens !== null) {
      await saveDesignTokens(context.sandbox, parsedTokens);
    } else {
      await ensureDesignTokensFromDesignMd(context.sandbox, designMarkdown);
    }

    const defaultSummary = `UI/UX Designer generated DESIGN.md with tokens and 1440px/390px responsive rules for "${context.project.title}".`;
    const summary = sanitizeAgentTextAgainstChinese(
      parsed !== null ? readNonEmptyString(parsed, 'summary') : undefined,
      defaultSummary,
      context.project.prompt,
    );

    return {
      decision: 'next',
      summary,
      stepStatus: 'completed',
    };
  }
}
