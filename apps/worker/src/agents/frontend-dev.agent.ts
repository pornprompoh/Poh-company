import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import type { TerminalCommandResult } from '../tools/terminal-whitelist.tool.js';
import {
  assertAgentToolAllowed,
  isRecord,
  parseStructuredCodePatch,
} from './tool-guard.js';

const FRONTEND_CONTEXT_MARKDOWN = [
  'BRIEF.md',
  'SPEC.md',
  'TASKS.md',
  'ARCHITECTURE.md',
  'DESIGN.md',
  'BACKEND_HANDOFF.md',
  'QA_REPORT.md',
  'VISUAL_REPORT.md',
] as const;

const MAX_EXISTING_FILES = 8;
const MAX_EXISTING_FILE_CHARS = 4_000;
const FRONTEND_FILE_PATTERN = /\.(html|css|scss|js|jsx|ts|tsx|json|mjs|cjs|vue|svelte)$/i;

async function readExistingFrontendFiles(
  context: AgentStepContext,
): Promise<Record<string, string>> {
  const allFiles = await context.sandbox.listFiles();
  const candidates = allFiles
    .filter(
      (filePath) =>
        FRONTEND_FILE_PATTERN.test(filePath) &&
        !filePath.toLowerCase().endsWith('lock.json') &&
        !filePath.toLowerCase().startsWith('server/') &&
        !filePath.toLowerCase().startsWith('backend/'),
    )
    .slice(0, MAX_EXISTING_FILES);

  const snapshot: Record<string, string> = {};
  for (const filePath of candidates) {
    const content = await context.sandbox.readFile(filePath);
    snapshot[filePath] =
      content.length > MAX_EXISTING_FILE_CHARS
        ? `${content.slice(0, MAX_EXISTING_FILE_CHARS)}\n/* ...truncated */`
        : content;
  }
  return snapshot;
}

async function hasPackageBuildScript(context: AgentStepContext): Promise<boolean> {
  if (!(await context.sandbox.exists('package.json'))) {
    return false;
  }
  try {
    const raw = await context.sandbox.readFile('package.json');
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.scripts)) {
      return false;
    }
    return typeof parsed.scripts.build === 'string' && parsed.scripts.build.trim().length > 0;
  } catch {
    return false;
  }
}

export class FrontendDevAgent implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'read_file', context.roleKey);
    const agent = context.agent!;

    const mdContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      FRONTEND_CONTEXT_MARKDOWN,
    );
    const existingFiles = await readExistingFrontendFiles(context);

    const isFixOrRevision =
      mdContext['QA_REPORT.md'] !== undefined ||
      mdContext['VISUAL_REPORT.md'] !== undefined ||
      (mdContext['BRIEF.md']?.includes('## Revision Request') ?? false);

    const mdBlock = Object.entries(mdContext)
      .map(([name, content]) => `### ${name}\n${content}`)
      .join('\n\n');

    const existingBlock = Object.entries(existingFiles)
      .map(([name, content]) => `### EXISTING FILE: ${name}\n\`\`\`\n${content}\n\`\`\``)
      .join('\n\n');

    const userPrompt = [
      `Project: ${context.project.title}`,
      `Mode: ${isFixOrRevision ? 'FIX / REVISION (patch existing files cleanly)' : 'INITIAL IMPLEMENTATION'}`,
      '',
      'Context Documents:',
      mdBlock || '(no markdown docs yet)',
      existingBlock.length > 0 ? `\nExisting Workspace Files:\n${existingBlock}` : '',
      '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "summary": "<concise 1-2 sentence summary of UI changes>",',
      '  "files": [{ "path": "relative/path.tsx", "content": "<full file contents>" }],',
      '  "buildCommand": { "command": "pnpm", "args": ["run", "build"] },',
      '  "notes": "<short implementation notes for QA>"',
      '}',
      'Rules:',
      '1. Follow DESIGN.md tokens and responsive rules for BOTH 1440px and 390px (zero horizontal overflow on 390px, include loading/empty/error states). Keep 1 file = 1 responsibility. No any.',
      '2. STRICT API CONTRACT RULE: Match the exact Route Path, HTTP Method, and JSON field names specified in ARCHITECTURE.md and BACKEND_HANDOFF.md. Always call relative API URLs ("/api/...") when served from the same server.',
      '3. ZERO-DEPENDENCY RULE: Do NOT require uninstalled npm packages, bundlers, or fragile external CDNs. Prefer clean semantic HTML/CSS/vanilla JS in public/ and cross-platform Node.js scripts in package.json (never use Unix-only cp -r, mkdir -p, or rm -rf).',
    ].join('\n');

    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        { role: 'system', content: agent.system_prompt },
        { role: 'user', content: userPrompt },
      ],
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 3_500,
    });

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event: 'frontend_dev_generation',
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

    const patch = parseStructuredCodePatch(completion.content);
    const writtenFiles: string[] = [];

    if (patch !== null && patch.files.length > 0) {
      assertAgentToolAllowed(context.agent, 'write_file', context.roleKey);
      for (const file of patch.files) {
        const result = await context.sandbox.writeFile(file.path, file.content);
        writtenFiles.push(result.path);
      }
    }

    let buildResult: TerminalCommandResult | null = null;
    const shouldRunBuild =
      patch?.buildCommand !== undefined || (await hasPackageBuildScript(context));

    if (shouldRunBuild) {
      assertAgentToolAllowed(context.agent, 'run_build', context.roleKey);
      buildResult =
        patch?.buildCommand !== undefined
          ? await context.terminalWhitelist.runCommand({
              command: patch.buildCommand.command,
              args: patch.buildCommand.args,
            })
          : await context.terminalWhitelist.runBuild();

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'frontend_dev_build_check',
        rawOutput: `exitCode=${String(buildResult.exitCode)}\nSTDOUT:\n${buildResult.stdout}\nSTDERR:\n${buildResult.stderr}`,
      });
    }

    const buildStatusLine =
      buildResult === null
        ? 'Not run (no build script detected)'
        : buildResult.exitCode === 0
          ? `PASS (exit 0 in ${buildResult.durationMs}ms)`
          : `FAIL (exit ${String(buildResult.exitCode)})`;

    const handoffMarkdown = [
      '# Frontend Dev Handoff',
      '',
      `- Project: ${context.project.title}`,
      `- Mode: ${isFixOrRevision ? 'Fix / Revision' : 'Initial Build'}`,
      `- Build Verification: ${buildStatusLine}`,
      '',
      '## Files Written',
      writtenFiles.length > 0
        ? writtenFiles.map((file) => `- \`${file}\``).join('\n')
        : '- (no files changed)',
      patch?.notes !== undefined ? `\n## Notes\n${patch.notes}\n` : '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'FRONTEND_HANDOFF.md',
      handoffMarkdown,
    );

    const defaultSummary =
      `Frontend Dev updated ${writtenFiles.length} file(s); build: ${buildStatusLine}.`;
    const summary = patch?.summary ?? defaultSummary;

    return {
      decision: 'next',
      summary,
      stepStatus: buildResult !== null && buildResult.exitCode !== 0 ? 'warning' : 'completed',
    };
  }
}
