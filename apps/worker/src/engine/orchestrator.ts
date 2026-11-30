import {
  LOOP_GUARDRAILS,
  type Agent,
  type Company,
  type Project,
  type ProjectStatus,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@poh-company/shared';
import { normalizeErrorFingerprint } from '../agents/self-heal-helper.js';
import { buildRepoMap } from '../context/repo-map-builder.js';
import { buildCompactContractContext } from '../contracts/contract-loader.js';
import {
  appendDpoPreferencePair,
  appendSftWinningRun,
  isDatasetCollectionEnabled,
} from '../memory/dataset-collector.js';
import {
  type GoldenExampleDraft,
  buildGoldenExampleDraft,
  recordGoldenExamples,
  retrieveBestGoldenExample,
} from '../memory/golden-examples.js';
import { extractLessonsDeterministically } from '../memory/lesson-extractor.js';
import { retrieveLessonsForRole } from '../memory/memory-retriever.js';
import {
  recordCleanProjectRun,
  recordLessons,
  resolveMemoryRootDir,
} from '../memory/memory-store.js';
import { getPromotedSkillsDir } from '../memory/skill-promoter.js';
import { selectSkillsForRole } from '../skills/skill-loader.js';
import {
  detectWorkspaceStack,
  extractTriggerKeywords,
  type StackTag,
} from '../skills/stack-detector.js';
import type { ParsedDiagnostic } from '../verification/smart-error-parser.js';
import { loadWorkspaceStackProfile } from '../verification/stack-adapter.js';
import type { RetryScope } from '../workspace/file-ownership-guard.js';
import {
  assessSevereVisualOrRuntimeRegression,
  captureWorkspaceSnapshotInRam,
  rollbackBadChangesFromSnapshot,
  type StepRuntimeHealthSnapshot,
  type WorkspaceSnapshotMap,
} from '../orchestrator/regression-rollback.js';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';
import {
  DEFAULT_WORKSPACE_LAYOUT,
  type WorkspaceLayout,
} from '../config/workspace-path.js';
import {
  NoopNotificationProvider,
  type NotificationProvider,
  type WorkerNotificationEvent,
} from '../extensions/notifier.interface.js';
import {
  NoopPreviewTunnelProvider,
  type PreviewTunnelProvider,
} from '../extensions/preview-tunnel.interface.js';
import type { LlmCompletionRequest, ModelRouter } from '../llm/model-router.js';
import { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import type { GitManagerTool } from '../tools/git-manager.tool.js';
import type { GithubPrTool } from '../tools/github-pr.tool.js';
import type { PlaywrightQaTool } from '../tools/playwright-qa.tool.js';
import type { ProcessManagerTool } from '../tools/process-manager.tool.js';
import type { StorageCleanerTool } from '../tools/storage-cleaner.tool.js';
import { TerminalWhitelistTool } from '../tools/terminal-whitelist.tool.js';
import type { HybridContextService } from './hybrid-context.js';
import type { PauseController } from './pause-controller.js';
import {
  RetryLoopGuard,
  shouldSkipBackendAfterFrontend,
  type RetryLoopDecision,
} from '../orchestrator/retry-loop-guard.js';

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const CORE_CONTEXT_MARKDOWN_FILES = [
  'BRIEF.md',
  'SPEC.md',
  'TASKS.md',
  'ARCHITECTURE.md',
  'DESIGN.md',
  'HANDOFF.md',
] as const;

const AUTO_COMMIT_ROLES = new Set<string>([
  'pm_ba',
  'architect',
  'ui_designer',
  'frontend_dev',
  'backend_dev',
]);

const REPO_MAP_ROLES = new Set<string>([
  'architect',
  'frontend_dev',
  'backend_dev',
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
]);

const CONTRACT_CONTEXT_ROLES = new Set<string>([
  'frontend_dev',
  'backend_dev',
  'qa_engineer',
  'visual_reviewer',
]);

function buildStepCommitMessage(roleKey: string, summary: string): string {
  const scope = roleKey.replace(/_/g, '-');
  const prefix = roleKey === 'frontend_dev' || roleKey === 'backend_dev' ? 'feat' : 'chore';
  const cleanSummary = summary.replace(/\s+/g, ' ').trim().slice(0, 72) || 'complete step';
  return `${prefix}(${scope}): ${cleanSummary}`;
}

const ACTIVE_ORDER_SECTION_REGEX =
  /\n*## Active Owner Order \(Current Revision\)\r?\n[\s\S]*?(?:\r?\n---(?=\r?\n|$)|(?=\r?\n## |\r?\n# |$))/i;

function extractLastRevisionBody(briefMarkdown: string): string | null {
  const matches = Array.from(
    briefMarkdown.matchAll(/## Revision Request \([^)]+\)\r?\n+([\s\S]*?)(?=\r?\n## Revision Request \([^)]+\)|$)/gi),
  );
  const last = matches[matches.length - 1];
  return last?.[1]?.trim() ?? null;
}

/**
 * Updates `BRIEF.md` on a new Revision so:
 * 1. `## Active Owner Order (Current Revision)` always sits cleanly at the top under `# Title`,
 * 2. Chronological `## Revision Request (...)` history is preserved at the bottom, and
 * 3. Re-submitting text that happened to be a substring of an older revision still updates cleanly.
 */
export function upsertActiveOrderInBrief(
  existingBrief: string,
  projectTitle: string,
  rawPrompt: string,
  timestampIso = new Date().toISOString(),
): string {
  const trimmedPrompt = rawPrompt.trim();
  if (trimmedPrompt.length === 0) {
    return existingBrief;
  }

  const normalized = existingBrief.trimEnd();
  const activeHeader = `## Active Owner Order (Current Revision)\n${trimmedPrompt}\n\n---`;

  // Strip any previous Active Owner Order banner before rewriting it at the top
  const withoutOldBanner = normalized.replace(ACTIVE_ORDER_SECTION_REGEX, '');
  const lines = withoutOldBanner.split(/\r?\n/);
  const hasH1 = lines[0]?.trimStart().startsWith('# ') ?? false;
  const remainderAfterH1 = lines.slice(1).join('\n').replace(/^\r?\n+/, '');
  const withTopBanner = hasH1
    ? `${lines[0]}\n\n${activeHeader}${remainderAfterH1.length > 0 ? `\n\n${remainderAfterH1}` : ''}`
    : `# ${projectTitle}\n\n${activeHeader}${withoutOldBanner.length > 0 ? `\n\n${withoutOldBanner}` : ''}`;

  const lastRev = extractLastRevisionBody(withoutOldBanner);
  if (lastRev === trimmedPrompt) {
    return `${withTopBanner.trimEnd()}\n`;
  }

  return `${withTopBanner.trimEnd()}\n\n## Revision Request (${timestampIso})\n\n${trimmedPrompt}\n`;
}

interface LlmTurnSnapshot {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly assistantOutput: string;
  readonly model: string;
  readonly executionPurpose?: string;
}

function extractTextFromLlmMessageContent(
  content: LlmCompletionRequest['messages'][number]['content'],
): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter((text) => text.length > 0)
    .join('\n');
}

function createAbortScopedModelRouter(
  modelRouter: ModelRouter,
  abortSignal: AbortSignal,
  roleKey: string,
  escalateRetry = false,
  onTurnComplete?: (turn: LlmTurnSnapshot) => void,
): ModelRouter {
  return new Proxy(modelRouter, {
    get(target, prop, receiver) {
      if (prop === 'complete') {
        return async (request: LlmCompletionRequest) => {
          const result = await target.complete({
            ...request,
            roleKey: request.roleKey ?? roleKey,
            ...(escalateRetry && request.executionPurpose !== 'vision'
              ? { executionPurpose: 'escalate_retry' as const }
              : {}),
            abortSignal: request.abortSignal ?? abortSignal,
          });
          if (onTurnComplete !== undefined) {
            const systemPrompt = request.messages
              .filter((m) => m.role === 'system')
              .map((m) => extractTextFromLlmMessageContent(m.content))
              .join('\n\n');
            const userPrompt = request.messages
              .filter((m) => m.role === 'user')
              .map((m) => extractTextFromLlmMessageContent(m.content))
              .join('\n\n');
            onTurnComplete({
              systemPrompt,
              userPrompt,
              assistantOutput: result.content,
              model: `${result.provider}/${result.actualModel}`,
              ...(request.executionPurpose !== undefined
                ? { executionPurpose: request.executionPurpose }
                : {}),
            });
          }
          return result;
        };
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export type StepOutcomeDecision = 'next' | 'retry' | 'done' | 'pause';

export interface AgentStepContext {
  readonly project: Project;
  readonly company: Company;
  readonly node: WorkflowNode;
  readonly agent: Agent | null;
  readonly roleKey: string;
  readonly stepIndex: number;
  readonly sandbox: FileSandboxTool;
  readonly repoMap?: string;
  readonly contractContext?: string;
  readonly roleSkills?: string;
  readonly lessonsLearned?: string;
  readonly goldenExample?: string;
  readonly datasetCollectionEnabled?: boolean;
  readonly retryDecision?: RetryLoopDecision;
  readonly detectedStacks?: readonly StackTag[];
  readonly memoryRootDir?: string;
  readonly terminalWhitelist: TerminalWhitelistTool;
  readonly hybridContext: HybridContextService;
  readonly modelRouter: ModelRouter;
  readonly processManager: ProcessManagerTool;
  readonly playwrightQaTool?: PlaywrightQaTool;
  readonly storageCleanerTool?: StorageCleanerTool;
  readonly gitManagerTool?: GitManagerTool;
  readonly githubPrTool?: GithubPrTool;
  readonly previewTunnel?: PreviewTunnelProvider;
  readonly updateProjectPort: (port: number | null) => Promise<void>;
  readonly updateProjectRelease?: (patch: {
    readonly branchName?: string;
    readonly prUrl?: string;
  }) => Promise<void>;
  readonly abortSignal: AbortSignal;
}

export interface AgentStepResult {
  readonly decision: StepOutcomeDecision;
  readonly summary: string;
  readonly nextNodeId?: string;
  readonly retryTargetNodeId?: string;
  readonly retryIncrement?: number;
  readonly errorFingerprint?: string;
  readonly smartDiagnostics?: readonly ParsedDiagnostic[];
  readonly runtimeHealth?: StepRuntimeHealthSnapshot;
  readonly retryScopeHint?: RetryScope;
  readonly projectStatusUpdate?: ProjectStatus;
  readonly stepStatus?: string;
  readonly touchedFiles?: readonly string[];
  readonly recordedLessonFingerprints?: readonly string[];
  readonly recordedDpoPairsCount?: number;
  readonly markdownOutputs?: Readonly<Record<string, string>>;
}

export interface AgentStepHandler {
  execute(context: AgentStepContext): Promise<AgentStepResult>;
}

export interface ProjectStatusPatch {
  readonly status?: ProjectStatus;
  readonly worker_id?: string | null;
  readonly current_node_id?: string | null;
  readonly retry_count?: number;
  readonly branch_name?: string | null;
  readonly pr_url?: string | null;
  readonly local_port?: number | null;
}

export interface OrchestratorStore {
  claimNextQueuedProject(workerId: string): Promise<Project | null>;
  loadCompany(companyId: string): Promise<Company | null>;
  loadCompanyAgents(companyId: string): Promise<readonly Agent[]>;
  updateProject(projectId: string, patch: ProjectStatusPatch): Promise<void>;
  subscribeQueuedProjects(onQueued: () => void): Promise<() => Promise<void>>;
  requeueIfStillRunningByWorker?(projectId: string, workerId: string): Promise<boolean>;
}

export interface OrchestratorOptions {
  readonly workerId: string;
  readonly workspaceRoot: string;
  readonly workspaceLayout?: WorkspaceLayout;
  readonly memoryRootDir?: string;
  readonly skillsDir?: string;
  readonly datasetCollectionEnabled?: boolean;
  readonly hybridContext: HybridContextService;
  readonly pauseController: PauseController;
  readonly modelRouter: ModelRouter;
  readonly processManager: ProcessManagerTool;
  readonly playwrightQaTool?: PlaywrightQaTool;
  readonly storageCleanerTool?: StorageCleanerTool;
  readonly gitManagerTool?: GitManagerTool;
  readonly githubPrTool?: GithubPrTool;
  readonly notifier?: NotificationProvider;
  readonly previewTunnel?: PreviewTunnelProvider;
  readonly maxConcurrency?: number;
  readonly supabase?: SupabaseAdminClient;
  readonly store?: OrchestratorStore;
  readonly pollIntervalMs?: number;
  readonly maxRetries?: number;
  readonly defaultStepHandler?: AgentStepHandler;
}

const DEFAULT_MAX_CONCURRENCY = 1;
const MIN_MAX_CONCURRENCY = 1;
const MAX_MAX_CONCURRENCY = 3;

function clampMaxConcurrency(requested?: number): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return DEFAULT_MAX_CONCURRENCY;
  }
  const rounded = Math.floor(requested);
  return Math.max(MIN_MAX_CONCURRENCY, Math.min(MAX_MAX_CONCURRENCY, rounded));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function clampLoopRetries(requested?: number): number {
  const value = requested ?? LOOP_GUARDRAILS.defaultMaxRetries;
  if (value < LOOP_GUARDRAILS.minRetries) {
    return LOOP_GUARDRAILS.minRetries;
  }
  if (value > LOOP_GUARDRAILS.maxRetriesCeiling) {
    return LOOP_GUARDRAILS.maxRetriesCeiling;
  }
  return value;
}

function isRetryEdge(edge: WorkflowEdge): boolean {
  return isRecord(edge.data) && edge.data.kind === 'retry';
}

function buildTopologicalOrder(graph: WorkflowGraph): WorkflowNode[] {
  const nodeMap = new Map<string, WorkflowNode>();
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }

  for (const edge of graph.edges) {
    if (isRetryEdge(edge)) {
      continue;
    }
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      continue;
    }
    adjacency.get(edge.source)?.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const node of graph.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const ordered: WorkflowNode[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (currentId === undefined || visited.has(currentId)) {
      continue;
    }
    visited.add(currentId);
    const node = nodeMap.get(currentId);
    if (node !== undefined) {
      ordered.push(node);
    }

    for (const neighbor of adjacency.get(currentId) ?? []) {
      const nextDegree = (inDegree.get(neighbor) ?? 1) - 1;
      inDegree.set(neighbor, nextDegree);
      if (nextDegree <= 0 && !visited.has(neighbor)) {
        queue.push(neighbor);
      }
    }
  }

  for (const node of graph.nodes) {
    if (!visited.has(node.id)) {
      ordered.push(node);
    }
  }

  return ordered;
}

export function resolveEntryNode(graph: WorkflowGraph): WorkflowNode | null {
  if (graph.nodes.length === 0) {
    return null;
  }

  const ceoNode = graph.nodes.find(
    (node) => node.id === 'ceo_manager' || node.data.role_key === 'ceo_manager',
  );
  if (ceoNode !== undefined) {
    return ceoNode;
  }

  const ordered = buildTopologicalOrder(graph);
  return ordered[0] ?? graph.nodes[0] ?? null;
}

export function routeNextNode(
  graph: WorkflowGraph,
  currentNodeId: string,
  options: {
    readonly decision?: StepOutcomeDecision;
    readonly explicitNextNodeId?: string;
    readonly retryTargetNodeId?: string;
  } = {},
): WorkflowNode | null {
  const decision = options.decision ?? 'next';
  if (decision === 'done' || decision === 'pause') {
    return null;
  }

  const nodeMap = new Map<string, WorkflowNode>(graph.nodes.map((node) => [node.id, node]));

  if (decision === 'retry') {
    if (options.retryTargetNodeId !== undefined) {
      const explicitTarget = nodeMap.get(options.retryTargetNodeId);
      if (explicitTarget !== undefined) {
        return explicitTarget;
      }
    }

    const retryEdge = graph.edges.find(
      (edge) => edge.source === currentNodeId && isRetryEdge(edge),
    );
    if (retryEdge !== undefined) {
      return nodeMap.get(retryEdge.target) ?? null;
    }
    return nodeMap.get(currentNodeId) ?? null;
  }

  if (options.explicitNextNodeId !== undefined) {
    const explicitNext = nodeMap.get(options.explicitNextNodeId);
    if (explicitNext !== undefined) {
      return explicitNext;
    }
  }

  const ordered = buildTopologicalOrder(graph);
  const currentIdx = ordered.findIndex((node) => node.id === currentNodeId);
  if (currentIdx === -1) {
    return null;
  }

  return ordered[currentIdx + 1] ?? null;
}

export class DefaultSkeletonStepHandler implements AgentStepHandler {
  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    const existingContext = await context.hybridContext.readRelevantMarkdown(
      context.sandbox,
      CORE_CONTEXT_MARKDOWN_FILES,
    );

    const roleName = context.agent?.name ?? context.node.data.label ?? context.roleKey;
    const primaryModel = context.agent?.primary_model ?? 'ollama/qwen';
    const fallbackModel = context.agent?.fallback_model ?? 'ollama/qwen';

    const contextPreview = Object.entries(existingContext)
      .map(([name, body]) => `## ${name}\n${body}`)
      .join('\n\n');

    const userPrompt =
      `Project: ${context.project.title}\n` +
      `Role: ${roleName} (${context.roleKey})\n` +
      `Task Prompt: ${context.project.prompt}\n\n` +
      `Existing Context:\n${contextPreview || '(none)'}\n\n` +
      `Produce a concise markdown progress note for this step.`;

    let markdownBody = '';
    let summary = '';

    try {
      const completion = await context.modelRouter.complete({
        primaryModel,
        fallbackModel,
        messages: [
          {
            role: 'system',
            content:
              context.agent?.system_prompt ??
              `You are ${roleName}. Produce concise markdown output for your single responsibility.`,
          },
          { role: 'user', content: userPrompt },
        ],
        maxTokens: 512,
        temperature: 0.2,
      });

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'skeleton_step_llm_complete',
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

      if (completion.mode === 'dom_check_queue') {
        markdownBody =
          `# ${roleName} (DOM Check Queue Fallback)\n\n` +
          `Vision quota unavailable (${completion.fallbackReason ?? 'rate limited'}). ` +
          `Queued for DOM/Console check in Phase 3.\n`;
        summary = `${roleName}: Vision quota unavailable; switched to dom_check_queue fallback.`;
      } else {
        markdownBody = `# ${roleName}\n\n${completion.content.trim()}\n`;
        summary = `${roleName} completed step using ${completion.actualModel}${
          completion.usedFallback ? ' (fallback)' : ''
        }.`;
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'skeleton_step_offline_fallback',
        rawPrompt: userPrompt,
        note: `LLM unavailable in Phase 2 skeleton mode (${reason}). Generated deterministic placeholder note.`,
      });

      markdownBody =
        `# ${roleName} (Skeleton Step)\n\n` +
        `- Project: ${context.project.title}\n` +
        `- Node: \`${context.node.id}\`\n` +
        `- Note: Offline skeleton execution (no Cloud API key or local Ollama model active).\n`;
      summary = `${roleName} completed skeleton step (offline placeholder; details logged in worker-run.log).`;
    }

    const safeRoleKey =
      context.roleKey.replace(/[^a-z0-9_-]/gi, '_').toLowerCase() || 'custom_agent';
    const stepFile = `steps/${String(context.stepIndex).padStart(2, '0')}-${safeRoleKey}.md`;
    const roleHandoffFile = `${safeRoleKey}-handoff.md`;
    await context.hybridContext.writeContextMarkdown(context.sandbox, stepFile, markdownBody);
    await context.hybridContext.writeContextMarkdown(context.sandbox, roleHandoffFile, markdownBody);
    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'HANDOFF.md',
      `# Latest Handoff\n\n- From: ${roleName} (\`${context.roleKey}\`)\n- Output: \`${roleHandoffFile}\`\n- Summary: ${summary}\n`,
    );

    return {
      decision: 'next',
      summary,
      stepStatus: 'completed',
    };
  }
}

function parseProjectRow(row: unknown): Project | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    id,
    company_id,
    worker_id,
    slug,
    title,
    prompt,
    status,
    current_node_id,
    retry_count,
    branch_name,
    pr_url,
    local_port,
    github_repo_mode,
    github_target_repo,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof company_id !== 'string' ||
    typeof slug !== 'string' ||
    typeof title !== 'string' ||
    typeof prompt !== 'string' ||
    typeof status !== 'string'
  ) {
    return null;
  }

  const parsedRepoMode =
    github_repo_mode === 'auto_create' || github_repo_mode === 'single_repo'
      ? github_repo_mode
      : null;

  return {
    id,
    company_id,
    worker_id: typeof worker_id === 'string' ? worker_id : null,
    slug,
    title,
    prompt,
    status: status as ProjectStatus,
    current_node_id: typeof current_node_id === 'string' ? current_node_id : null,
    retry_count: typeof retry_count === 'number' ? retry_count : 0,
    branch_name: typeof branch_name === 'string' ? branch_name : null,
    pr_url: typeof pr_url === 'string' ? pr_url : null,
    local_port: typeof local_port === 'number' ? local_port : null,
    github_repo_mode: parsedRepoMode,
    github_target_repo:
      typeof github_target_repo === 'string' && github_target_repo.trim().length > 0
        ? github_target_repo.trim()
        : null,
  };
}

function parseCompanyRow(row: unknown): Company | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, slug, name, domain_type, workflow_graph } = row;
  if (
    typeof id !== 'string' ||
    typeof slug !== 'string' ||
    typeof name !== 'string' ||
    typeof domain_type !== 'string' ||
    !isRecord(workflow_graph) ||
    !Array.isArray(workflow_graph.nodes) ||
    !Array.isArray(workflow_graph.edges)
  ) {
    return null;
  }

  return {
    id,
    slug,
    name,
    domain_type,
    workflow_graph: workflow_graph as unknown as WorkflowGraph,
  };
}

function parseAgentRow(row: unknown): Agent | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    id,
    role_key,
    name,
    system_prompt,
    primary_model,
    fallback_model,
    allowed_tools,
    sprite_config,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof role_key !== 'string' ||
    typeof name !== 'string' ||
    typeof system_prompt !== 'string' ||
    typeof primary_model !== 'string' ||
    typeof fallback_model !== 'string'
  ) {
    return null;
  }

  return {
    id,
    role_key,
    name,
    system_prompt,
    primary_model,
    fallback_model,
    allowed_tools: Array.isArray(allowed_tools) ? (allowed_tools as Agent['allowed_tools']) : [],
    sprite_config: isRecord(sprite_config) ? (sprite_config as Agent['sprite_config']) : {},
  };
}

export function createSupabaseOrchestratorStore(supabase: SupabaseAdminClient): OrchestratorStore {
  return {
    async claimNextQueuedProject(workerId: string): Promise<Project | null> {
      const { data: candidates, error: selectError } = await supabase
        .from('projects')
        .select(
          'id, company_id, worker_id, slug, title, prompt, status, current_node_id, retry_count, branch_name, pr_url, local_port, github_repo_mode, github_target_repo',
        )
        .eq('status', 'queued')
        .or(`worker_id.is.null,worker_id.eq.${workerId}`)
        .order('created_at', { ascending: true })
        .limit(1);

      if (selectError) {
        throw new Error(`Failed to query queued projects: ${selectError.message}`);
      }

      const candidate = parseProjectRow(candidates?.[0]);
      if (candidate === null) {
        return null;
      }

      const { data: claimedRows, error: claimError } = await supabase
        .from('projects')
        .update({
          status: 'running',
          worker_id: workerId,
        })
        .eq('id', candidate.id)
        .eq('status', 'queued')
        .select(
          'id, company_id, worker_id, slug, title, prompt, status, current_node_id, retry_count, branch_name, pr_url, local_port, github_repo_mode, github_target_repo',
        );

      if (claimError) {
        throw new Error(`Failed to claim project "${candidate.id}": ${claimError.message}`);
      }

      return parseProjectRow(claimedRows?.[0]);
    },

    async loadCompany(companyId: string): Promise<Company | null> {
      const { data, error } = await supabase
        .from('companies')
        .select('id, slug, name, domain_type, workflow_graph')
        .eq('id', companyId)
        .maybeSingle();

      if (error) {
        throw new Error(`Failed to load company "${companyId}": ${error.message}`);
      }

      return parseCompanyRow(data);
    },

    async loadCompanyAgents(companyId: string): Promise<readonly Agent[]> {
      const { data: bindings, error: bindError } = await supabase
        .from('company_agents')
        .select('agent_id')
        .eq('company_id', companyId);

      if (bindError) {
        throw new Error(`Failed to load company_agents for "${companyId}": ${bindError.message}`);
      }

      const agentIds = (bindings ?? [])
        .map((row: unknown) => (isRecord(row) && typeof row.agent_id === 'string' ? row.agent_id : null))
        .filter((id): id is string => id !== null);

      if (agentIds.length === 0) {
        return [];
      }

      const { data: agents, error: agentError } = await supabase
        .from('agents')
        .select(
          'id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config',
        )
        .in('id', agentIds);

      if (agentError) {
        throw new Error(`Failed to load agents for "${companyId}": ${agentError.message}`);
      }

      return (agents ?? [])
        .map((row: unknown) => parseAgentRow(row))
        .filter((agent): agent is Agent => agent !== null);
    },

    async updateProject(projectId: string, patch: ProjectStatusPatch): Promise<void> {
      let query = supabase.from('projects').update(patch).eq('id', projectId);
      // Never let a finishing run overwrite a newly queued Revision back to 'done'.
      if (patch.status === 'done') {
        query = query.eq('status', 'running');
      }
      const { error } = await query;
      if (error) {
        throw new Error(`Failed to update project "${projectId}": ${error.message}`);
      }
    },

    async requeueIfStillRunningByWorker(projectId: string, workerId: string): Promise<boolean> {
      const { data, error } = await supabase
        .from('projects')
        .update({ status: 'queued', local_port: null })
        .eq('id', projectId)
        .eq('status', 'running')
        .eq('worker_id', workerId)
        .select('id');

      if (error) {
        console.warn(
          `[orchestrator] Failed to check/requeue orphaned running project "${projectId}": ${error.message}`,
        );
        return false;
      }

      return Array.isArray(data) && data.length > 0;
    },

    async subscribeQueuedProjects(onQueued: () => void): Promise<() => Promise<void>> {
      const channel = supabase
        .channel('worker-projects-queue')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'projects' },
          (payload) => {
            if (isRecord(payload.new) && payload.new.status === 'queued') {
              onQueued();
            }
          },
        )
        .subscribe();

      return async () => {
        await supabase.removeChannel(channel);
      };
    },
  };
}

export class Orchestrator {
  private readonly workerId: string;
  private readonly workspaceRoot: string;
  private readonly workspaceLayout: WorkspaceLayout;
  private readonly hybridContext: HybridContextService;
  private readonly pauseController: PauseController;
  private readonly modelRouter: ModelRouter;
  private readonly processManager: ProcessManagerTool;
  private readonly playwrightQaTool?: PlaywrightQaTool;
  private readonly storageCleanerTool?: StorageCleanerTool;
  private readonly gitManagerTool?: GitManagerTool;
  private readonly githubPrTool?: GithubPrTool;
  private readonly notifier: NotificationProvider;
  private readonly previewTunnel: PreviewTunnelProvider;
  private readonly maxConcurrency: number;
  private readonly store: OrchestratorStore;
  private readonly pollIntervalMs: number;
  private readonly maxRetries: number;
  private readonly defaultStepHandler: AgentStepHandler;
  private readonly memoryRootDir: string;
  private readonly skillsDir?: string;
  private readonly datasetCollectionEnabled: boolean;
  private readonly agentHandlers = new Map<string, AgentStepHandler>();

  private isStarted = false;
  private isStopping = false;
  private isClaiming = false;
  private pendingPollRequested = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeFn: (() => Promise<void>) | null = null;
  private readonly activeProjectIds = new Set<string>();
  private readonly activeRunPromises = new Set<Promise<void>>();

  public constructor(options: OrchestratorOptions) {
    this.workerId = options.workerId;
    this.workspaceRoot = options.workspaceRoot;
    this.workspaceLayout = options.workspaceLayout ?? DEFAULT_WORKSPACE_LAYOUT;
    this.hybridContext = options.hybridContext;
    this.pauseController = options.pauseController;
    this.modelRouter = options.modelRouter;
    this.processManager = options.processManager;
    this.playwrightQaTool = options.playwrightQaTool;
    this.storageCleanerTool = options.storageCleanerTool;
    this.gitManagerTool = options.gitManagerTool;
    this.githubPrTool = options.githubPrTool;
    this.notifier = options.notifier ?? new NoopNotificationProvider();
    this.previewTunnel = options.previewTunnel ?? new NoopPreviewTunnelProvider();
    this.maxConcurrency = clampMaxConcurrency(options.maxConcurrency);
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxRetries = clampLoopRetries(options.maxRetries);
    this.defaultStepHandler = options.defaultStepHandler ?? new DefaultSkeletonStepHandler();
    this.memoryRootDir = options.memoryRootDir ?? resolveMemoryRootDir(options.workspaceRoot);
    this.skillsDir = options.skillsDir;
    this.datasetCollectionEnabled = isDatasetCollectionEnabled(options.datasetCollectionEnabled);

    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabaseOrchestratorStore(options.supabase);
    } else {
      throw new Error('Orchestrator requires either "store" or "supabase".');
    }
  }

  public registerAgentHandler(roleKey: string, handler: AgentStepHandler): void {
    this.agentHandlers.set(roleKey, handler);
  }

  public routeNext(
    graph: WorkflowGraph,
    currentNodeId: string,
    options?: {
      readonly decision?: StepOutcomeDecision;
      readonly explicitNextNodeId?: string;
      readonly retryTargetNodeId?: string;
    },
  ): WorkflowNode | null {
    return routeNextNode(graph, currentNodeId, options);
  }

  public async updateProjectStatus(projectId: string, patch: ProjectStatusPatch): Promise<void> {
    await this.store.updateProject(projectId, patch);
  }

  public async start(): Promise<void> {
    if (this.isStarted) {
      return;
    }

    this.isStarted = true;
    this.isStopping = false;

    this.unsubscribeFn = await this.store.subscribeQueuedProjects(() => {
      this.triggerPoll();
    });

    this.pollTimer = setInterval(() => {
      this.triggerPoll();
    }, this.pollIntervalMs);
    this.pollTimer.unref();

    this.triggerPoll();
  }

  public getMaxConcurrency(): number {
    return this.maxConcurrency;
  }

  public getActiveProjectCount(): number {
    return this.activeProjectIds.size;
  }

  public async stop(): Promise<void> {
    if (!this.isStarted) {
      return;
    }

    this.isStopping = true;
    this.isStarted = false;

    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.unsubscribeFn !== null) {
      const unsub = this.unsubscribeFn;
      this.unsubscribeFn = null;
      await unsub();
    }

    const activeIds = Array.from(this.activeProjectIds);
    await Promise.allSettled(
      activeIds.map((projectId) =>
        this.pauseController.requestPause(projectId, 'WORKER_SHUTTING_DOWN'),
      ),
    );

    if (this.activeRunPromises.size > 0) {
      await Promise.allSettled(Array.from(this.activeRunPromises));
    }

    await this.previewTunnel.closeAll();
  }

  public triggerPoll(): void {
    if (this.isStopping) {
      return;
    }

    if (
      this.isClaiming ||
      this.activeProjectIds.size >= this.maxConcurrency ||
      this.activeRunPromises.size >= this.maxConcurrency
    ) {
      this.pendingPollRequested = true;
      return;
    }

    this.pendingPollRequested = false;
    let processedAny = false;
    const runPromise = this.processNextQueuedProject()
      .then((processed) => {
        processedAny = processed;
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`[orchestrator] Queue cycle error: ${reason}`);
      })
      .finally(() => {
        this.activeRunPromises.delete(runPromise);
        const shouldRepoll = processedAny || this.pendingPollRequested;
        this.pendingPollRequested = false;
        if (shouldRepoll && this.isStarted && !this.isStopping) {
          this.triggerPoll();
        }
      });

    this.activeRunPromises.add(runPromise);
  }

  public async processNextQueuedProject(): Promise<boolean> {
    if (this.isStopping || this.isClaiming || this.activeProjectIds.size >= this.maxConcurrency) {
      return false;
    }

    this.isClaiming = true;
    let project: Project | null = null;
    try {
      project = await this.store.claimNextQueuedProject(this.workerId);
      if (project === null) {
        return false;
      }
      this.activeProjectIds.add(project.id);
    } finally {
      this.isClaiming = false;
    }

    // If multi-project concurrency (> 1) is enabled, opportunistically fill remaining slots.
    if (
      this.isStarted &&
      !this.isStopping &&
      this.activeProjectIds.size < this.maxConcurrency
    ) {
      this.triggerPoll();
    }

    const abortSignal = this.pauseController.registerActiveProject(project.id);

    try {
      await this.executeProjectWorkflow(project, abortSignal);
      return true;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`[orchestrator] Project "${project.slug}" failed: ${reason}`);

      const failedSnapshot = this.hybridContext.getActiveSnapshot(project.company_id);
      const failedAgentId =
        failedSnapshot?.payload.project_id === project.id
          ? failedSnapshot.payload.agent_id
          : undefined;
      this.hybridContext.clearActiveSnapshot(project.company_id, project.id);
      if (failedAgentId !== undefined) {
        try {
          await this.hybridContext.broadcastAgentEvent({
            company_id: project.company_id,
            project_id: project.id,
            agent_id: failedAgentId,
            event: 'agent:idle',
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Best-effort visual reset on failure
        }
      }

      await this.processManager.stop(project.id);
      await this.updateProjectStatus(project.id, {
        status: 'failed',
        local_port: null,
      });
      await this.hybridContext.postSummaryMessage({
        projectId: project.id,
        senderAgentId: null,
        receiverAgentId: null,
        summaryText: `Project failed: ${reason}`,
        stepStatus: 'failed',
      });
      this.emitNotificationNonBlocking({
        type: 'project:failed',
        companyName: project.company_id,
        companySlug: project.company_id,
        projectId: project.id,
        projectTitle: project.title,
        projectSlug: project.slug,
        status: 'failed',
        summary: `Project failed: ${reason}`,
        branchName: project.branch_name,
        prUrl: project.pr_url,
        timestamp: new Date().toISOString(),
      });
      return true;
    } finally {
      this.hybridContext.clearActiveSnapshot(project.company_id, project.id);
      this.pauseController.unregisterActiveProject(project.id);
      this.activeProjectIds.delete(project.id);
    }
  }

  private emitNotificationNonBlocking(event: WorkerNotificationEvent): void {
    void this.notifier.notify(event).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[orchestrator] Non-fatal notifier warning (${this.notifier.name}): ${reason}`);
    });
  }

  private async executeProjectWorkflow(
    initialProject: Project,
    abortSignal: AbortSignal,
  ): Promise<void> {
    const company = await this.store.loadCompany(initialProject.company_id);
    if (company === null) {
      throw new Error(`Company "${initialProject.company_id}" not found.`);
    }

    const agents = await this.store.loadCompanyAgents(company.id);
    const agentByRole = new Map<string, Agent>(agents.map((agent) => [agent.role_key, agent]));
    const agentById = new Map<string, Agent>(agents.map((agent) => [agent.id, agent]));

    let effectiveLayout: WorkspaceLayout = this.workspaceLayout;
    const primarySandbox = new FileSandboxTool({
      workspaceRoot: this.workspaceRoot,
      companySlug: company.slug,
      projectSlug: initialProject.slug,
      layout: this.workspaceLayout,
    });
    const primaryHasProjectArtifacts =
      (await primarySandbox.exists('package.json')) || (await primarySandbox.exists('SPEC.md'));

    if (!primaryHasProjectArtifacts) {
      const alternateLayout: WorkspaceLayout =
        this.workspaceLayout === 'nested' ? 'flat' : 'nested';
      const alternateSandbox = new FileSandboxTool({
        workspaceRoot: this.workspaceRoot,
        companySlug: company.slug,
        projectSlug: initialProject.slug,
        layout: alternateLayout,
      });
      const alternateHasProjectArtifacts =
        (await alternateSandbox.exists('package.json')) ||
        (await alternateSandbox.exists('SPEC.md'));
      if (alternateHasProjectArtifacts) {
        effectiveLayout = alternateLayout;
        console.info(
          `[orchestrator] Reusing existing "${initialProject.slug}" workspace in "${alternateLayout}" layout (${alternateSandbox.projectRoot}) to avoid split-brain resume.`,
        );
      }
    }

    const sandbox =
      effectiveLayout === this.workspaceLayout
        ? primarySandbox
        : new FileSandboxTool({
            workspaceRoot: this.workspaceRoot,
            companySlug: company.slug,
            projectSlug: initialProject.slug,
            layout: effectiveLayout,
          });
    await sandbox.ensureProjectDir();
    const terminalWhitelist = new TerminalWhitelistTool(sandbox);

    if (!(await sandbox.exists('BRIEF.md'))) {
      await this.hybridContext.writeContextMarkdown(
        sandbox,
        'BRIEF.md',
        `# ${initialProject.title}\n\n${initialProject.prompt}\n`,
      );
    } else {
      const existingBrief = await sandbox.readFile('BRIEF.md');
      const trimmedPrompt = initialProject.prompt.trim();
      if (trimmedPrompt.length > 0) {
        const updatedBrief = upsertActiveOrderInBrief(
          existingBrief,
          initialProject.title,
          trimmedPrompt,
        );
        if (updatedBrief !== existingBrief) {
          await this.hybridContext.writeContextMarkdown(sandbox, 'BRIEF.md', updatedBrief);
        }
      }
    }

    let project: Project = { ...initialProject };
    let currentNode: WorkflowNode | null =
      project.current_node_id !== null
        ? company.workflow_graph.nodes.find((n) => n.id === project.current_node_id) ??
          resolveEntryNode(company.workflow_graph)
        : resolveEntryNode(company.workflow_graph);

    if (currentNode === null) {
      throw new Error(`Company "${company.slug}" workflow_graph has no nodes.`);
    }

    let stepIndex = 1;
    const maxStepsGuard = Math.max(
      company.workflow_graph.nodes.length * (LOOP_GUARDRAILS.maxRetriesCeiling + 2),
      24,
    );
    const retryGateNodeIds = new Set(
      company.workflow_graph.edges
        .filter((edge) => isRetryEdge(edge))
        .map((edge) => edge.source),
    );
    const retryCountByGateNode = new Map<string, number>();
    const lastRetrySignatureByGateNode = new Map<string, string>();
    const consecutiveSameErrorByGateNode = new Map<string, number>();
    const retryLoopGuard = new RetryLoopGuard();
    const availableNodeIds = company.workflow_graph.nodes.map((node) => node.id);
    const pendingRetryDecisionByRole = new Map<string, RetryLoopDecision>();
    const pendingRetryScopeByRole = new Map<string, RetryScope>();
    let lastMeasuredBaselineHealth: StepRuntimeHealthSnapshot | null = null;
    let pendingRetryRollbackContext: {
      readonly targetRole: string;
      readonly snapshot: WorkspaceSnapshotMap;
      readonly baselineHealth: StepRuntimeHealthSnapshot;
      readonly retryScope: RetryScope;
    } | null = null;
    const pendingRetryFeedbackByRole = new Map<
      string,
      {
        readonly sourceRole: string;
        readonly feedback: string;
        readonly stackTags: readonly StackTag[];
        readonly smartDiagnostics?: readonly ParsedDiagnostic[];
      }
    >();
    let activeRetryOwnerNodeId: string | null = null;
    let totalRetriesInRun = 0;
    const hitLessonFingerprintsByRole = new Map<string, Set<string>>();
    const trackHitLessonFingerprints = (targetRole: string, fps: readonly string[]): void => {
      if (fps.length === 0) {
        return;
      }
      const key = targetRole.trim().toLowerCase();
      const bucket = hitLessonFingerprintsByRole.get(key) ?? new Set<string>();
      for (const fp of fps) {
        bucket.add(fp);
      }
      hitLessonFingerprintsByRole.set(key, bucket);
    };
    const pendingTurnSnapshotsByRole = new Map<
      string,
      LlmTurnSnapshot & {
        readonly filesTouched: readonly string[];
        readonly stepSummary: string;
        readonly firstPass: boolean;
      }
    >();
    const failedAttemptsByRole = new Map<
      string,
      {
        readonly systemPrompt: string;
        readonly userPrompt: string;
        readonly rejectedOutput: string;
        readonly failureCategory: string;
      }
    >();
    let savedDpoCount = 0;

    while (currentNode !== null && stepIndex <= maxStepsGuard) {
      if (this.pauseController.isPaused(project.id) || abortSignal.aborted || this.isStopping) {
        await this.handlePausedExit(project, currentNode.id);
        return;
      }

      if (project.current_node_id !== currentNode.id) {
        project = { ...project, current_node_id: currentNode.id };
        await this.updateProjectStatus(project.id, { current_node_id: currentNode.id });
      }

      const roleKey =
        typeof currentNode.data.role_key === 'string' && currentNode.data.role_key.length > 0
          ? currentNode.data.role_key
          : currentNode.id;

      const agent =
        (typeof currentNode.data.agent_id === 'string'
          ? agentById.get(currentNode.data.agent_id)
          : undefined) ??
        agentByRole.get(roleKey) ??
        null;

      const agentIdForBroadcast = agent?.id ?? roleKey;

      await this.hybridContext.broadcastAgentEvent({
        company_id: company.id,
        project_id: project.id,
        agent_id: agentIdForBroadcast,
        event: 'agent:working',
        message: `Running ${roleKey}`,
        timestamp: new Date().toISOString(),
      });

      const activeRetryDecision = pendingRetryDecisionByRole.get(roleKey);
      if (activeRetryDecision !== undefined) {
        pendingRetryDecisionByRole.delete(roleKey);
      }

      const handler = this.agentHandlers.get(roleKey) ?? this.defaultStepHandler;
      let stepTurnsCount = 0;
      let latestTurnInStep: LlmTurnSnapshot | null = null;
      const scopedModelRouter = createAbortScopedModelRouter(
        this.modelRouter,
        abortSignal,
        roleKey,
        activeRetryDecision?.shouldEscalateModel === true,
        (turn) => {
          if (turn.executionPurpose === 'vision') {
            return;
          }
          stepTurnsCount += 1;
          latestTurnInStep = turn;
        },
      );
      const repoMapMarkdown = REPO_MAP_ROLES.has(roleKey)
        ? (await buildRepoMap(sandbox)).markdown
        : undefined;
      const contractContext = CONTRACT_CONTEXT_ROLES.has(roleKey)
        ? await buildCompactContractContext(sandbox, roleKey)
        : undefined;

      const isFastTrackSimpleCeo =
        roleKey === 'ceo_manager' &&
        !(await sandbox.exists('SPEC.md')) &&
        !(await sandbox.exists('package.json')) &&
        !project.prompt.includes('## Revision Request') &&
        project.prompt.trim().length < 400;

      const suppressRetryGeneralSkills = activeRetryDecision?.suppressGeneralSkills === true;
      const stackDetection = isFastTrackSimpleCeo
        ? { stacks: [] as StackTag[], hasPackageJson: false }
        : await detectWorkspaceStack(sandbox);
      const pendingRetryForRole = pendingRetryFeedbackByRole.get(roleKey);
      const triggerKeywords = extractTriggerKeywords([
        project.title,
        project.prompt,
        pendingRetryForRole?.feedback,
      ]);
      const promotedSkillsDir = getPromotedSkillsDir(this.memoryRootDir, company.slug);
      const skillSelection =
        isFastTrackSimpleCeo || suppressRetryGeneralSkills
          ? { selected: [], markdown: '', loadedPromotedFingerprints: [] }
          : await selectSkillsForRole({
              roleKey,
              detectedStacks: stackDetection.stacks,
              triggerKeywords,
              ...(this.skillsDir !== undefined ? { skillsDir: this.skillsDir } : {}),
              extraSkillDirs: [promotedSkillsDir],
            });
      if (suppressRetryGeneralSkills) {
        console.info(
          `[retry-guard] Suppressed general role skills & lessons for "${roleKey}" (category=${activeRetryDecision.errorCategory}, sameErrorCount=${activeRetryDecision.sameErrorCount}).`,
        );
      } else if (skillSelection.selected.length > 0) {
        console.info(
          `[skills] ${roleKey} loaded [${skillSelection.selected.map((s) => s.id).join(', ')}] (stacks: ${stackDetection.stacks.join(', ') || 'none'})`,
        );
      }

      let lessonsLearnedMarkdown = '';
      if (!isFastTrackSimpleCeo && !suppressRetryGeneralSkills) {
        try {
          const excludeFingerprints = new Set<string>(skillSelection.loadedPromotedFingerprints);
          const retrieved = await retrieveLessonsForRole({
            memoryRootDir: this.memoryRootDir,
            companySlug: company.slug,
            roleKey,
            stackTags: stackDetection.stacks,
            promptText: project.prompt,
            ...(pendingRetryForRole !== undefined
              ? { retryFeedback: pendingRetryForRole.feedback }
              : {}),
            ...(excludeFingerprints.size > 0
              ? { excludeFingerprints, excludePromoted: true }
              : {}),
          });
          lessonsLearnedMarkdown = retrieved.markdown;
        } catch (memoryErr: unknown) {
          const reason = memoryErr instanceof Error ? memoryErr.message : String(memoryErr);
          console.warn(`[memory] Non-fatal lesson retrieval warning: ${reason}`);
        }
      }

      const isRetryStep = activeRetryDecision !== undefined;
      let goldenExampleMarkdown = '';
      if (!isFastTrackSimpleCeo && !isRetryStep) {
        try {
          const retrievedGolden = await retrieveBestGoldenExample({
            memoryRootDir: this.memoryRootDir,
            companySlug: company.slug,
            roleKey,
            stackTags: stackDetection.stacks,
            promptText: project.prompt,
          });
          goldenExampleMarkdown = retrievedGolden.markdown;
        } catch (goldenErr: unknown) {
          const reason = goldenErr instanceof Error ? goldenErr.message : String(goldenErr);
          console.warn(`[golden-examples] Non-fatal retrieval warning: ${reason}`);
        }
      }

      const activeRetryScope = pendingRetryScopeByRole.get(roleKey);
      if (activeRetryScope !== undefined) {
        pendingRetryScopeByRole.delete(roleKey);
      }
      const stepSandbox = sandbox.forRole(
        roleKey,
        activeRetryScope !== undefined ? { retryScope: activeRetryScope } : undefined,
      );
      if (
        activeRetryDecision !== undefined &&
        (roleKey === 'frontend_dev' || roleKey === 'backend_dev')
      ) {
        await retryLoopGuard.captureBaselineBeforeRetry(sandbox);
        const ramSnapshot = await captureWorkspaceSnapshotInRam(sandbox);
        if (lastMeasuredBaselineHealth !== null) {
          pendingRetryRollbackContext = {
            targetRole: roleKey,
            snapshot: ramSnapshot,
            baselineHealth: lastMeasuredBaselineHealth,
            retryScope: activeRetryScope ?? 'all',
          };
        }
      }

      let outcome: AgentStepResult;
      try {
        outcome = await handler.execute({
          project,
          company,
          node: currentNode,
          agent,
          roleKey,
          stepIndex,
          sandbox: stepSandbox,
          ...(repoMapMarkdown !== undefined ? { repoMap: repoMapMarkdown } : {}),
          ...(contractContext !== undefined && contractContext.length > 0
            ? { contractContext }
            : {}),
          ...(skillSelection.markdown.length > 0 ? { roleSkills: skillSelection.markdown } : {}),
          ...(lessonsLearnedMarkdown.length > 0 ? { lessonsLearned: lessonsLearnedMarkdown } : {}),
          ...(goldenExampleMarkdown.length > 0 ? { goldenExample: goldenExampleMarkdown } : {}),
          datasetCollectionEnabled: this.datasetCollectionEnabled,
          ...(activeRetryDecision !== undefined ? { retryDecision: activeRetryDecision } : {}),
          detectedStacks: stackDetection.stacks,
          memoryRootDir: this.memoryRootDir,
          terminalWhitelist,
          hybridContext: this.hybridContext,
          modelRouter: scopedModelRouter,
          processManager: this.processManager,
          ...(this.playwrightQaTool !== undefined ? { playwrightQaTool: this.playwrightQaTool } : {}),
          ...(this.storageCleanerTool !== undefined
            ? { storageCleanerTool: this.storageCleanerTool }
            : {}),
          ...(this.gitManagerTool !== undefined ? { gitManagerTool: this.gitManagerTool } : {}),
          ...(this.githubPrTool !== undefined ? { githubPrTool: this.githubPrTool } : {}),
          previewTunnel: this.previewTunnel,
          updateProjectPort: async (port: number | null) => {
            project = { ...project, local_port: port };
            await this.updateProjectStatus(project.id, { local_port: port });
          },
          updateProjectRelease: async (patch) => {
            const nextPatch: ProjectStatusPatch = {
              ...(patch.branchName !== undefined ? { branch_name: patch.branchName } : {}),
              ...(patch.prUrl !== undefined ? { pr_url: patch.prUrl } : {}),
            };
            project = {
              ...project,
              ...(patch.branchName !== undefined ? { branch_name: patch.branchName } : {}),
              ...(patch.prUrl !== undefined ? { pr_url: patch.prUrl } : {}),
            };
            await this.updateProjectStatus(project.id, nextPatch);
          },
          abortSignal,
        });
      } catch (stepError: unknown) {
        if (this.pauseController.isPaused(project.id) || abortSignal.aborted || this.isStopping) {
          await this.handlePausedExit(project, currentNode.id);
          return;
        }
        throw stepError;
      }

      if (outcome.recordedLessonFingerprints !== undefined) {
        trackHitLessonFingerprints(roleKey, outcome.recordedLessonFingerprints);
      }
      if (outcome.recordedDpoPairsCount !== undefined && outcome.recordedDpoPairsCount > 0) {
        savedDpoCount += outcome.recordedDpoPairsCount;
      }
      const capturedTurn = latestTurnInStep as LlmTurnSnapshot | null;
      if (capturedTurn !== null) {
        pendingTurnSnapshotsByRole.set(roleKey, {
          ...capturedTurn,
          filesTouched: outcome.touchedFiles ?? [],
          stepSummary: outcome.summary,
          firstPass: !isRetryStep && !failedAttemptsByRole.has(roleKey) && stepTurnsCount <= 1,
        });
      }

      const observedRuntimeHealth = outcome.runtimeHealth;
      if (observedRuntimeHealth !== undefined) {
        if (pendingRetryRollbackContext !== null) {
          const assessment = assessSevereVisualOrRuntimeRegression(
            pendingRetryRollbackContext.baselineHealth,
            observedRuntimeHealth,
          );
          if (assessment.detected) {
            const preserveExtensions =
              pendingRetryRollbackContext.targetRole === 'frontend_dev' &&
              !assessment.triggers.includes('new_syntax_error')
                ? ['.css', '.scss']
                : [];
            const rollbackResult = await rollbackBadChangesFromSnapshot({
              sandbox,
              snapshot: pendingRetryRollbackContext.snapshot,
              preserveExtensions,
              reason: assessment.reason,
            });
            if (rollbackResult.rolledBack) {
              console.warn(`[regression-rollback] ${rollbackResult.diffSummary}`);
              await this.hybridContext.writeRawLog(sandbox, {
                projectId: project.id,
                nodeId: currentNode.id,
                roleKey,
                event: 'regression_auto_rollback',
                note: rollbackResult.diffSummary,
              });
              outcome = {
                ...outcome,
                summary: `${outcome.summary} [Auto-Rollback restored ${rollbackResult.restoredFiles.length} file(s)]`,
              };
            }
          }
          pendingRetryRollbackContext = null;
        }
        lastMeasuredBaselineHealth = observedRuntimeHealth;
      }

      if (outcome.markdownOutputs !== undefined) {
        for (const [fileName, content] of Object.entries(outcome.markdownOutputs)) {
          await this.hybridContext.writeContextMarkdown(sandbox, fileName, content);
        }
      }

      // Local Auto-Commit after file-producing roles so every step is safely rollbackable
      if (this.gitManagerTool !== undefined && AUTO_COMMIT_ROLES.has(roleKey)) {
        const commitRes = await this.gitManagerTool.autoCommitStep({
          projectRoot: sandbox.projectRoot,
          companySlug: company.slug,
          projectSlug: project.slug,
          existingBranchName: project.branch_name,
          message: buildStepCommitMessage(roleKey, outcome.summary),
        });

        if (project.branch_name !== commitRes.branchName) {
          project = { ...project, branch_name: commitRes.branchName };
          await this.updateProjectStatus(project.id, { branch_name: commitRes.branchName });
        }

        if (commitRes.committed) {
          await this.hybridContext.writeRawLog(sandbox, {
            projectId: project.id,
            nodeId: currentNode.id,
            roleKey,
            event: 'local_auto_commit',
            note: `branch=${commitRes.branchName} commit=${commitRes.commitHash ?? 'none'} files=${commitRes.filesChanged}`,
          });
        }
      }

      if (this.pauseController.isPaused(project.id) || abortSignal.aborted || this.isStopping) {
        await this.handlePausedExit(project, currentNode.id);
        return;
      }

      if (outcome.decision === 'pause' || outcome.projectStatusUpdate === 'paused') {
        await this.hybridContext.postSummaryMessage({
          projectId: project.id,
          senderAgentId: agent?.id ?? null,
          receiverAgentId: null,
          summaryText: outcome.summary,
          stepStatus: outcome.stepStatus ?? 'paused',
        });
        await this.pauseController.requestPause(project.id, 'PAUSED_BY_AGENT');
        await this.hybridContext.broadcastAgentEvent({
          company_id: company.id,
          project_id: project.id,
          agent_id: agentIdForBroadcast,
          event: 'agent:alert',
          message: outcome.summary,
          timestamp: new Date().toISOString(),
        });
        this.hybridContext.clearActiveSnapshot(company.id, project.id);
        this.emitNotificationNonBlocking({
          type: 'agent:alert',
          companyName: company.name,
          companySlug: company.slug,
          projectId: project.id,
          projectTitle: project.title,
          projectSlug: project.slug,
          status: 'paused',
          summary: outcome.summary,
          branchName: project.branch_name,
          prUrl: project.pr_url,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (outcome.decision === 'done' || outcome.projectStatusUpdate === 'done') {
        await this.hybridContext.postSummaryMessage({
          projectId: project.id,
          senderAgentId: agent?.id ?? null,
          receiverAgentId: null,
          summaryText: outcome.summary,
          stepStatus: outcome.stepStatus ?? 'completed',
        });
        this.hybridContext.clearActiveSnapshot(company.id, project.id);
        await this.hybridContext.broadcastAgentEvent({
          company_id: company.id,
          project_id: project.id,
          agent_id: agentIdForBroadcast,
          event: 'agent:idle',
          timestamp: new Date().toISOString(),
        });
        break;
      }

      if (outcome.decision === 'next' && retryGateNodeIds.has(currentNode.id)) {
        // Clear ONLY this gate's own retry state.
        // CRITICAL: Never let an upstream gate (e.g. qa_engineer) wipe out a downstream gate's
        // retry count (e.g. visual_reviewer), which otherwise causes an infinite retry loop.
        retryCountByGateNode.delete(currentNode.id);
        lastRetrySignatureByGateNode.delete(currentNode.id);
        consecutiveSameErrorByGateNode.delete(currentNode.id);
        retryLoopGuard.clearBaselineSnapshot();

        if (activeRetryOwnerNodeId === currentNode.id && project.retry_count > 0) {
          activeRetryOwnerNodeId = null;
          project = { ...project, retry_count: 0 };
          await this.updateProjectStatus(project.id, { retry_count: 0 });
        }

        // Record resolved retry lessons into Episodic Memory now that the fix passed this gate
        for (const [recoveredRole, pending] of Array.from(pendingRetryFeedbackByRole.entries())) {
          if (pending.sourceRole !== roleKey) {
            continue;
          }
          pendingRetryFeedbackByRole.delete(recoveredRole);
          try {
            const drafts = extractLessonsDeterministically({
              roleKey: recoveredRole,
              stackTags: pending.stackTags,
              ...(pending.smartDiagnostics !== undefined
                ? { smartDiagnostics: pending.smartDiagnostics }
                : {}),
              retrySourceRole: pending.sourceRole,
              retryFeedback: pending.feedback,
            });
            if (drafts.length > 0) {
              trackHitLessonFingerprints(
                recoveredRole,
                drafts.map((d) => d.fingerprint),
              );
              const rec = await recordLessons({
                memoryRootDir: this.memoryRootDir,
                companySlug: company.slug,
                drafts,
              });
              console.info(
                `[memory] recorded ${drafts.length} lesson(s) for ${recoveredRole} (recovered from ${roleKey}; total=${rec.totalLessons})`,
              );
              await this.hybridContext.writeRawLog(sandbox, {
                projectId: project.id,
                nodeId: currentNode.id,
                roleKey: recoveredRole,
                event: 'memory_lesson_recorded',
                note: `Recorded ${drafts.length} lesson(s) after passing ${roleKey} (added=${rec.addedCount}, updated=${rec.updatedCount}).`,
              });
            }
          } catch (memoryErr: unknown) {
            const reason = memoryErr instanceof Error ? memoryErr.message : String(memoryErr);
            console.warn(`[memory] Non-fatal retry-recovery lesson warning: ${reason}`);
          }

          const failedSnap = failedAttemptsByRole.get(recoveredRole);
          const winningSnap = pendingTurnSnapshotsByRole.get(recoveredRole);
          if (failedSnap !== undefined && winningSnap !== undefined) {
            try {
              const dpoRes = await appendDpoPreferencePair({
                memoryRootDir: this.memoryRootDir,
                companySlug: company.slug,
                roleKey: recoveredRole,
                stackTags: pending.stackTags,
                failureCategory: failedSnap.failureCategory,
                prompt: failedSnap.userPrompt,
                rejected: failedSnap.rejectedOutput,
                chosen: winningSnap.assistantOutput,
                attempts: 2,
                resolvedBy: roleKey,
                enabled: this.datasetCollectionEnabled,
              });
              if (dpoRes.written) {
                savedDpoCount += 1;
              }
              failedAttemptsByRole.delete(recoveredRole);
            } catch (dpoErr: unknown) {
              const reason = dpoErr instanceof Error ? dpoErr.message : String(dpoErr);
              console.warn(`[learning-data] Non-fatal DPO capture warning: ${reason}`);
            }
          }
        }
      }

      if (activeRetryDecision !== undefined && outcome.decision !== 'retry') {
        retryLoopGuard.recordAttemptSummary(activeRetryDecision.signature, outcome.summary);
      }

      let computedRetryDecision: RetryLoopDecision | undefined;
      if (outcome.decision === 'retry') {
        computedRetryDecision = await retryLoopGuard.evaluateRetry({
          sourceRole: roleKey,
          defaultTargetRole: outcome.retryTargetNodeId ?? 'frontend_dev',
          errorSummary: outcome.summary,
          ...(outcome.smartDiagnostics !== undefined
            ? { smartDiagnostics: outcome.smartDiagnostics }
            : {}),
          sandbox,
          availableNodeIds,
        });

        const failedPriorTurn = pendingTurnSnapshotsByRole.get(computedRetryDecision.targetRole);
        if (failedPriorTurn !== undefined) {
          failedAttemptsByRole.set(computedRetryDecision.targetRole, {
            systemPrompt: failedPriorTurn.systemPrompt,
            userPrompt: failedPriorTurn.userPrompt,
            rejectedOutput: failedPriorTurn.assistantOutput,
            failureCategory: computedRetryDecision.errorCategory,
          });
        }

        console.info(
          `[retry-guard] ${roleKey} -> ${computedRetryDecision.targetRole} (category=${computedRetryDecision.errorCategory}, sameErrorCount=${computedRetryDecision.sameErrorCount}, suppressSkills=${computedRetryDecision.suppressGeneralSkills}, escalateModel=${computedRetryDecision.shouldEscalateModel}${
            computedRetryDecision.reroutedFrom !== undefined
              ? `, reroutedFrom=${computedRetryDecision.reroutedFrom}`
              : ''
          })`,
        );

        const increment = outcome.retryIncrement ?? 1;
        const prevGateRetries =
          retryCountByGateNode.get(currentNode.id) ??
          (activeRetryOwnerNodeId === null ? project.retry_count : 0);
        const nextGateRetryCount = prevGateRetries + increment;
        retryCountByGateNode.set(currentNode.id, nextGateRetryCount);
        activeRetryOwnerNodeId = currentNode.id;
        totalRetriesInRun += increment;

        project = { ...project, retry_count: nextGateRetryCount };
        await this.updateProjectStatus(project.id, { retry_count: nextGateRetryCount });

        const currentFingerprint =
          outcome.errorFingerprint ?? computedRetryDecision.signature ?? normalizeErrorFingerprint(outcome.summary);
        const signature = `${currentNode.id}::${currentFingerprint}`;
        const prevGateSig = lastRetrySignatureByGateNode.get(currentNode.id);
        let consecutiveSameErrorCount = 1;
        if (prevGateSig === signature) {
          consecutiveSameErrorCount = (consecutiveSameErrorByGateNode.get(currentNode.id) ?? 1) + 1;
        } else {
          lastRetrySignatureByGateNode.set(currentNode.id, signature);
        }
        consecutiveSameErrorByGateNode.set(currentNode.id, consecutiveSameErrorCount);

        // Strict Per-Gate Loop Protection with Progress Awareness:
        // - Same error repeating at the same gate -> stop tightly at this.maxRetries (default 3).
        // - Visual Reviewer retries (often slightly reworded Vision descriptions) -> cap at this.maxRetries (default 3).
        // - Genuinely different progressive errors at QA -> allow up to LOOP_GUARDRAILS.maxRetriesCeiling (5).
        // - Hard per-run total retry cap across all gates prevents ping-pong loops forever.
        const isStuckSameError = consecutiveSameErrorCount >= this.maxRetries;
        const isVisualGate = currentNode.id === 'visual_reviewer' || roleKey === 'visual_reviewer';
        const effectiveCeiling =
          consecutiveSameErrorCount >= 2 || isVisualGate
            ? this.maxRetries
            : LOOP_GUARDRAILS.maxRetriesCeiling;
        const hitHardRunCap = totalRetriesInRun >= LOOP_GUARDRAILS.maxRetriesCeiling + 2;

        if (isStuckSameError || nextGateRetryCount >= effectiveCeiling || hitHardRunCap) {
          const ceilingLabel = isStuckSameError ? this.maxRetries : effectiveCeiling;
          const alertMessage =
            `Loop ceiling reached (${nextGateRetryCount}/${ceilingLabel} retries) at "${roleKey}". ` +
            `Auto-paused for Owner review. Last note: ${outcome.summary}`;

          try {
            const preventiveTargetRole =
              computedRetryDecision?.targetRole ?? outcome.retryTargetNodeId ?? roleKey;
            const blockingFeedback =
              computedRetryDecision !== undefined && computedRetryDecision.blockingErrors.length > 0
                ? computedRetryDecision.blockingErrors.join('; ')
                : outcome.summary;
            const preventiveDrafts = extractLessonsDeterministically({
              roleKey: preventiveTargetRole,
              stackTags: stackDetection.stacks,
              ...(outcome.smartDiagnostics !== undefined
                ? { smartDiagnostics: outcome.smartDiagnostics }
                : {}),
              retrySourceRole: roleKey,
              retryFeedback: blockingFeedback,
              source: 'loop_ceiling_pause',
            });
            if (preventiveDrafts.length > 0) {
              const rec = await recordLessons({
                memoryRootDir: this.memoryRootDir,
                companySlug: company.slug,
                drafts: preventiveDrafts,
              });
              console.info(
                `[memory] recorded ${preventiveDrafts.length} preventive lesson(s) on loop-ceiling pause for ${preventiveTargetRole} (total=${rec.totalLessons})`,
              );
              await this.hybridContext.writeRawLog(sandbox, {
                projectId: project.id,
                nodeId: currentNode.id,
                roleKey: preventiveTargetRole,
                event: 'memory_preventive_lesson_recorded',
                note: `Recorded ${preventiveDrafts.length} preventive lesson(s) on loop_ceiling_pause (added=${rec.addedCount}, updated=${rec.updatedCount}).`,
              });
            }
          } catch (memoryErr: unknown) {
            const reason = memoryErr instanceof Error ? memoryErr.message : String(memoryErr);
            console.warn(`[memory] Non-fatal loop-ceiling preventive lesson warning: ${reason}`);
          }

          await this.hybridContext.writeRawLog(sandbox, {
            projectId: project.id,
            nodeId: currentNode.id,
            roleKey,
            event: 'loop_ceiling_auto_pause',
            note: alertMessage,
          });
          await this.hybridContext.postSummaryMessage({
            projectId: project.id,
            senderAgentId: agent?.id ?? null,
            receiverAgentId: null,
            summaryText: alertMessage,
            stepStatus: 'paused',
          });
          await this.pauseController.requestPause(project.id, 'LOOP_CEILING_REACHED');
          await this.hybridContext.broadcastAgentEvent({
            company_id: company.id,
            project_id: project.id,
            agent_id: agentIdForBroadcast,
            event: 'agent:alert',
            message: alertMessage,
            timestamp: new Date().toISOString(),
          });
          this.hybridContext.clearActiveSnapshot(company.id, project.id);
          this.emitNotificationNonBlocking({
            type: 'agent:alert',
            companyName: company.name,
            companySlug: company.slug,
            projectId: project.id,
            projectTitle: project.title,
            projectSlug: project.slug,
            status: 'paused',
            summary: alertMessage,
            branchName: project.branch_name,
            prUrl: project.pr_url,
            timestamp: new Date().toISOString(),
          });
          return;
        }
      }

      const effectiveRetryTargetNodeId =
        computedRetryDecision !== undefined &&
        availableNodeIds.includes(computedRetryDecision.targetRole)
          ? computedRetryDecision.targetRole
          : outcome.retryTargetNodeId;

      let nextNode = this.routeNext(company.workflow_graph, currentNode.id, {
        decision: outcome.decision,
        explicitNextNodeId: outcome.nextNodeId,
        retryTargetNodeId: effectiveRetryTargetNodeId,
      });

      let nextRoleKey =
        nextNode !== null && typeof nextNode.data.role_key === 'string'
          ? nextNode.data.role_key
          : nextNode?.id;

      if (outcome.decision === 'next' && nextRoleKey === 'visual_reviewer') {
        const currentStackProfile = await loadWorkspaceStackProfile(sandbox, project.prompt);
        if (!currentStackProfile.hasUi) {
          const devopsNode =
            company.workflow_graph.nodes.find((n) => n.id === 'devops_release') ?? null;
          console.info(
            `[routing] Skipped visual_reviewer (hasUi=false; stack=${currentStackProfile.requestedStack}) -> ${devopsNode?.id ?? 'done'}.`,
          );
          await this.hybridContext.writeRawLog(sandbox, {
            projectId: project.id,
            nodeId: currentNode.id,
            roleKey,
            event: 'visual_reviewer_auto_skipped_non_ui',
            note: `Skipped visual_reviewer (${currentStackProfile.evidence}) -> ${devopsNode?.id ?? 'done'}.`,
          });
          nextNode = devopsNode;
          nextRoleKey =
            nextNode !== null && typeof nextNode.data.role_key === 'string'
              ? nextNode.data.role_key
              : nextNode?.id;
        }
      }

      if (
        outcome.decision === 'next' &&
        roleKey === 'frontend_dev' &&
        nextRoleKey === 'backend_dev'
      ) {
        const serverEntryExists =
          (await sandbox.exists('server.mjs')) ||
          (await sandbox.exists('src/server.mjs')) ||
          (await sandbox.exists('server.js')) ||
          (await sandbox.exists('src/server.ts'));
        const skipDecision = shouldSkipBackendAfterFrontend({
          roleKey,
          nextNodeId: nextRoleKey,
          availableNodeIds,
          ...(pendingRetryForRole?.sourceRole !== undefined
            ? { retrySourceRole: pendingRetryForRole.sourceRole }
            : {}),
          isRevisionMode: project.prompt.includes('## Revision Request'),
          ...(outcome.touchedFiles !== undefined ? { touchedFiles: outcome.touchedFiles } : {}),
          serverEntryExists,
        });
        if (skipDecision.skipBackend && skipDecision.targetNodeId !== undefined) {
          const reroutedNode = company.workflow_graph.nodes.find(
            (n) => n.id === skipDecision.targetNodeId,
          );
          if (reroutedNode !== undefined) {
            nextNode = reroutedNode;
            nextRoleKey =
              typeof nextNode.data.role_key === 'string'
                ? nextNode.data.role_key
                : nextNode.id;
            console.info(
              `[routing] ${skipDecision.reason ?? 'UI-only change; skipping backend_dev -> qa_engineer.'}`,
            );
          }
        }
      }

      if (outcome.decision === 'retry' && nextRoleKey !== undefined) {
        if (computedRetryDecision !== undefined) {
          pendingRetryDecisionByRole.set(nextRoleKey, computedRetryDecision);
        }
        if (outcome.retryScopeHint !== undefined) {
          pendingRetryScopeByRole.set(nextRoleKey, outcome.retryScopeHint);
        }
        pendingRetryFeedbackByRole.set(nextRoleKey, {
          sourceRole: roleKey,
          feedback: outcome.summary,
          stackTags: stackDetection.stacks,
          ...(outcome.smartDiagnostics !== undefined
            ? { smartDiagnostics: outcome.smartDiagnostics }
            : {}),
        });
      }
      const nextAgent =
        nextNode !== null && typeof nextNode.data.agent_id === 'string'
          ? (agentById.get(nextNode.data.agent_id) ??
            (nextRoleKey !== undefined ? (agentByRole.get(nextRoleKey) ?? null) : null))
          : nextRoleKey !== undefined
            ? (agentByRole.get(nextRoleKey) ?? null)
            : null;

      await this.hybridContext.postSummaryMessage({
        projectId: project.id,
        senderAgentId: agent?.id ?? null,
        receiverAgentId: nextAgent?.id ?? null,
        summaryText: outcome.summary,
        stepStatus: outcome.stepStatus ?? (outcome.decision === 'retry' ? 'retry' : 'completed'),
      });

      if (nextNode !== null) {
        await this.hybridContext.broadcastAgentEvent({
          company_id: company.id,
          project_id: project.id,
          agent_id: agentIdForBroadcast,
          target_agent_id: nextAgent?.id ?? nextNode.id,
          event: 'agent:handoff',
          message: outcome.summary,
          timestamp: new Date().toISOString(),
        });

        project = { ...project, current_node_id: nextNode.id };
        await this.updateProjectStatus(project.id, { current_node_id: nextNode.id });
      } else {
        await this.hybridContext.broadcastAgentEvent({
          company_id: company.id,
          project_id: project.id,
          agent_id: agentIdForBroadcast,
          event: 'agent:idle',
          timestamp: new Date().toISOString(),
        });
      }

      currentNode = nextNode;
      stepIndex += 1;
    }

    await this.processManager.stop(project.id);
    try {
      await recordCleanProjectRun(
        company.slug,
        hitLessonFingerprintsByRole,
        this.memoryRootDir,
      );
    } catch (memoryErr: unknown) {
      const reason = memoryErr instanceof Error ? memoryErr.message : String(memoryErr);
      console.warn(`[memory] Non-fatal clean-run governance warning: ${reason}`);
    }
    try {
      const stacksAtEnd = (await detectWorkspaceStack(sandbox)).stacks;
      const goldenRoles = new Set(['architect', 'ui_designer', 'frontend_dev', 'backend_dev']);
      const goldenDrafts: GoldenExampleDraft[] = [];
      let savedSftCount = 0;

      const verifiedBy = availableNodeIds.includes('visual_reviewer')
        ? 'visual_reviewer'
        : availableNodeIds.includes('qa_engineer')
          ? 'qa_engineer'
          : 'orchestrator';

      for (const [turnRole, snap] of pendingTurnSnapshotsByRole.entries()) {
        if (failedAttemptsByRole.has(turnRole)) {
          continue;
        }
        if (goldenRoles.has(turnRole)) {
          const draft = buildGoldenExampleDraft({
            roleKey: turnRole,
            projectTitle: project.title,
            projectPrompt: project.prompt,
            stepSummary: snap.stepSummary,
            stackTags: stacksAtEnd,
            filesTouched: snap.filesTouched,
            firstPassWin: snap.firstPass,
          });
          if (draft !== null) {
            goldenDrafts.push(draft);
          }
        }
        if (turnRole !== 'qa_engineer' && turnRole !== 'visual_reviewer') {
          const sftRes = await appendSftWinningRun({
            memoryRootDir: this.memoryRootDir,
            companySlug: company.slug,
            roleKey: turnRole,
            stackTags: stacksAtEnd,
            model: snap.model,
            systemPrompt: snap.systemPrompt,
            userPrompt: snap.userPrompt,
            assistantOutput: snap.assistantOutput,
            firstPass: snap.firstPass,
            verifiedBy,
            enabled: this.datasetCollectionEnabled,
          });
          if (sftRes.written) {
            savedSftCount += 1;
          }
        }
      }

      let savedGoldenCount = 0;
      if (goldenDrafts.length > 0) {
        const gRes = await recordGoldenExamples({
          memoryRootDir: this.memoryRootDir,
          companySlug: company.slug,
          drafts: goldenDrafts,
        });
        savedGoldenCount = gRes.addedCount + gRes.updatedCount;
      }

      if (savedGoldenCount > 0 || savedSftCount > 0 || savedDpoCount > 0) {
        console.info(
          `[learning-data] saved golden=${savedGoldenCount}, sft=${savedSftCount}, dpo=${savedDpoCount} for ${company.slug}`,
        );
      }
    } catch (learningErr: unknown) {
      const reason = learningErr instanceof Error ? learningErr.message : String(learningErr);
      console.warn(`[learning-data] Non-fatal golden/dataset collection warning: ${reason}`);
    }
    this.activeProjectIds.delete(project.id);
    await this.updateProjectStatus(project.id, {
      status: 'done',
      local_port: null,
    });
    await this.hybridContext.broadcastAgentEvent({
      company_id: company.id,
      project_id: project.id,
      agent_id: this.workerId,
      event: 'task:done',
      message: `Project "${project.title}" completed.`,
      timestamp: new Date().toISOString(),
    });
    this.emitNotificationNonBlocking({
      type: 'task:done',
      companyName: company.name,
      companySlug: company.slug,
      projectId: project.id,
      projectTitle: project.title,
      projectSlug: project.slug,
      status: 'done',
      summary: `Project "${project.title}" completed.`,
      branchName: project.branch_name,
      prUrl: project.pr_url,
      timestamp: new Date().toISOString(),
    });
  }

  private async handlePausedExit(project: Project, currentNodeId: string): Promise<void> {
    const activeSnapshot = this.hybridContext.getActiveSnapshot(project.company_id);
    const pausedAgentId =
      activeSnapshot?.payload.project_id === project.id
        ? activeSnapshot.payload.agent_id
        : undefined;
    this.hybridContext.clearActiveSnapshot(project.company_id, project.id);

    await this.processManager.stop(project.id);

    // CRITICAL: Only persist 'paused' if the project is still paused.
    // If the user already submitted a new Revision or clicked Resume while this old run was stopping,
    // NEVER overwrite the newly queued status or reset current_node_id back to the old step.
    const stillPaused = this.pauseController.isPaused(project.id) || this.isStopping;
    if (stillPaused) {
      await this.updateProjectStatus(project.id, {
        status: 'paused',
        current_node_id: currentNodeId,
        local_port: null,
      });
    } else {
      console.info(
        `[orchestrator] Previous run for "${project.slug}" yielded cleanly to newly queued revision/resume.`,
      );
      if (project.local_port !== null) {
        await this.updateProjectStatus(project.id, { local_port: null });
      }
      if (this.store.requeueIfStillRunningByWorker !== undefined) {
        const recovered = await this.store.requeueIfStillRunningByWorker(
          project.id,
          this.workerId,
        );
        if (recovered) {
          console.warn(
            `[orchestrator] Re-queued orphaned running project "${project.slug}" after yield to prevent stall.`,
          );
          this.pendingPollRequested = true;
        }
      }
    }

    if (pausedAgentId !== undefined) {
      await this.hybridContext.broadcastAgentEvent({
        company_id: project.company_id,
        project_id: project.id,
        agent_id: pausedAgentId,
        event: 'agent:idle',
        timestamp: new Date().toISOString(),
      });
    }
  }
}
