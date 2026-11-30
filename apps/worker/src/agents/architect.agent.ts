import {
  ensureApiContractFromArchitecture,
  saveApiContract,
} from '../contracts/contract-loader.js';
import { validateAndNormalizeApiContract } from '../contracts/contract-schemas.js';
import { detectRequestedStack } from '../verification/stack-adapter.js';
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

const DEFAULT_SQL_FILE_PATH = 'db/migrations/001_init.sql';

function normalizeSqlTargetPath(rawPath: string | undefined): string {
  if (rawPath === undefined) {
    return DEFAULT_SQL_FILE_PATH;
  }
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (cleaned.length === 0 || cleaned.includes('..')) {
    return DEFAULT_SQL_FILE_PATH;
  }
  return cleaned.toLowerCase().endsWith('.sql') ? cleaned : `${cleaned}.sql`;
}

export class ArchitectAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    assertAgentToolAllowed(context.agent, 'write_md', context.roleKey);
    assertAgentToolAllowed(context.agent, 'write_sql', context.roleKey);

    const agent = context.agent!;

    const briefContent = (await context.sandbox.exists('BRIEF.md'))
      ? await context.sandbox.readFile('BRIEF.md')
      : `# ${context.project.title}\n\n${context.project.prompt}`;
    const specContent = (await context.sandbox.exists('SPEC.md'))
      ? await context.sandbox.readFile('SPEC.md')
      : '';
    const tasksContent = (await context.sandbox.exists('TASKS.md'))
      ? await context.sandbox.readFile('TASKS.md')
      : '';

    const repoMapSection =
      context.repoMap !== undefined &&
      context.repoMap.trim().length > 0 &&
      !context.repoMap.includes('(empty workspace)')
        ? `\n### Compact Repo Map (Existing Workspace)\n${context.repoMap}`
        : '';

    const stackProfile = detectRequestedStack({
      prompt: context.project.prompt,
      briefMd: briefContent,
      specMd: specContent,
    });
    const isPythonArch = stackProfile.requestedStack === 'python';
    const isGoArch = stackProfile.requestedStack === 'go';

    const userPrompt = [
      formatLatestOwnerRequestBlock(
        context.project.prompt,
        'Design or update ARCHITECTURE.md, SQL migrations, and API contracts specifically for this Latest Owner Request.',
      ),
      '',
      `Project: ${context.project.title}`,
      `Target Runtime Stack: ${stackProfile.requestedStack.toUpperCase()} (${stackProfile.evidence})`,
      '',
      '### BRIEF.md',
      briefContent,
      specContent.length > 0 ? `\n### SPEC.md\n${specContent}` : '',
      tasksContent.length > 0 ? `\n### TASKS.md\n${tasksContent}` : '',
      repoMapSection,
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
      isPythonArch
        ? '  "architectureMarkdown": "<full ARCHITECTURE.md covering 1-file-1-responsibility Python structure (server.py/app.py, test_server.py, public/), REST API Contract, single-port Python http.server + SQLite reading os.environ.get(\\"PORT\\"), and database strategy>",'
        : isGoArch
          ? '  "architectureMarkdown": "<full ARCHITECTURE.md covering 1-file-1-responsibility Go structure (main.go, main_test.go, go.mod, public/), REST API Contract, single-port Go net/http reading PORT env var, and database strategy>",'
          : '  "architectureMarkdown": "<full ARCHITECTURE.md covering 1-file-1-responsibility directory structure, Single Source of Truth REST API Contract (exact path, HTTP method GET/POST/PATCH/DELETE, request/response JSON shapes, status codes, GET /api/health), single-port Node.js built-in static + API serving reading process.env.PORT, and database strategy>",',
      '  "requiresDatabase": true | false,',
      '  "sqlFilePath": "db/migrations/001_init.sql",',
      '  "sqlContent": "<valid SQLite/PostgreSQL CREATE TABLE migration when requiresDatabase is true, otherwise empty string>",',
      isPythonArch
        ? '  "apiContract": { "version": 1, "appType": "fullstack" | "static" | "api", "serverEntry": "server.py", "requiredExports": [], "staticFiles": ["public/index.html"], "endpoints": [{ "method": "GET", "path": "/api/health", "expectedStatus": 200, "responseKeys": ["ok"] }] },'
        : isGoArch
          ? '  "apiContract": { "version": 1, "appType": "fullstack" | "static" | "api", "serverEntry": "main.go", "requiredExports": [], "staticFiles": ["public/index.html"], "endpoints": [{ "method": "GET", "path": "/api/health", "expectedStatus": 200, "responseKeys": ["ok"] }] },'
          : '  "apiContract": { "version": 1, "appType": "fullstack" | "static" | "api", "serverEntry": "server.mjs", "requiredExports": ["createAppServer"], "staticFiles": ["public/index.html"], "endpoints": [{ "method": "GET", "path": "/api/health", "expectedStatus": 200, "responseKeys": ["ok"] }] },',
      '  "summary": "<concise 1-2 sentence handoff summary for UI/UX Designer>"',
      '}',
      'Do not write application source code files. If SPEC.md is missing/empty, output ONLY STATUS: BLOCKED with MISSING_PREREQUISITES, REQUIRED_UPSTREAM_ROLE, and REASON.',
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.architect;
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        {
          role: 'system',
          content: composeSpecialistSystemPrompt('architect', agent.system_prompt),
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
      event: 'architect_design_and_sql',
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

    const requiresDatabase =
      parsed !== null && typeof parsed.requiresDatabase === 'boolean'
        ? parsed.requiresDatabase
        : true;

    const rawSqlContent = parsed !== null ? readNonEmptyString(parsed, 'sqlContent') : undefined;
    const sqlFilePath = normalizeSqlTargetPath(
      parsed !== null ? readNonEmptyString(parsed, 'sqlFilePath') : undefined,
    );

    let writtenSqlPath: string | null = null;
    if (requiresDatabase && rawSqlContent !== undefined) {
      const sqlResult = await context.sandbox.writeSql(sqlFilePath, `${rawSqlContent}\n`);
      writtenSqlPath = sqlResult.path;
    }

    let architectureMarkdown =
      (parsed !== null ? readNonEmptyString(parsed, 'architectureMarkdown') : undefined) ??
      [
        `# System Architecture — ${context.project.title}`,
        '',
        '## Architecture Overview',
        stripThinkingTags(completion.content) || 'Modular single-responsibility architecture.',
        '',
      ].join('\n');

    if (!requiresDatabase && !architectureMarkdown.toLowerCase().includes('database')) {
      architectureMarkdown = `${architectureMarkdown}\n\n## Database\nStatic/client-only scope: no SQL database migration required.\n`;
    }

    await context.sandbox.writeMarkdown('ARCHITECTURE.md', architectureMarkdown);

    const parsedContract =
      parsed !== null && 'apiContract' in parsed
        ? validateAndNormalizeApiContract(parsed.apiContract)
        : null;
    if (parsedContract !== null) {
      await saveApiContract(context.sandbox, parsedContract);
    } else {
      await ensureApiContractFromArchitecture(context.sandbox, architectureMarkdown);
    }

    const defaultSummary =
      writtenSqlPath !== null
        ? `System Architect created ARCHITECTURE.md and ${writtenSqlPath} and handed off to UI/UX Designer.`
        : `System Architect created ARCHITECTURE.md (no DB migration required) and handed off to UI/UX Designer.`;

    const summary = sanitizeAgentTextAgainstChinese(
      parsed !== null ? readNonEmptyString(parsed, 'summary') : undefined,
      defaultSummary,
      context.project.prompt,
    );

    const hasUiDesignerNode = context.company.workflow_graph.nodes.some(
      (node) => node.id === 'ui_designer',
    );

    return {
      decision: 'next',
      ...(hasUiDesignerNode ? { nextNodeId: 'ui_designer' } : {}),
      summary,
      stepStatus: 'completed',
    };
  }
}
