import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { ProjectScreenshot } from '@poh-company/shared';
import {
  buildCompactContractContext,
  extractDesignTokensFromMarkdown,
  loadDesignTokens,
} from '../contracts/contract-loader.js';
import type {
  AgentStepContext,
  AgentStepHandler,
  AgentStepResult,
} from '../engine/orchestrator.js';
import {
  evaluateDomFallback,
  type ViewportCaptureResult,
} from '../tools/playwright-qa.tool.js';
import {
  evaluateLayoutAudit,
  type ViewportDomSnapshot,
} from '../verification/layout-audit-evaluator.js';
import { evaluateFeatureCompleteness } from '../verification/feature-completeness-check.js';
import { normalizeLegacyCaptureToSnapshot } from '../verification/playwright-layout-auditor.js';
import { parseSmartErrors } from '../verification/smart-error-parser.js';
import {
  buildNativeStackCommands,
  loadWorkspaceStackProfile,
  probeAvailablePythonCommand,
} from '../verification/stack-adapter.js';
import type { StepRuntimeHealthSnapshot } from '../orchestrator/regression-rollback.js';
import type { RetryScope } from '../workspace/file-ownership-guard.js';
import { parsePrerequisiteBlockedStatus } from './blocked-gate.js';
import {
  ROLE_MASTERY_PROFILES,
  composeSpecialistSystemPrompt,
} from './role-mastery.js';
import {
  listWorkspaceTreeSummary,
  normalizeErrorFingerprint,
} from './self-heal-helper.js';
import {
  assertAgentToolAllowed,
  isRecord,
  parseStructuredLlmJson,
  readNonEmptyString,
} from './tool-guard.js';

interface ParsedStartCommand {
  readonly command: string;
  readonly args: readonly string[];
}

interface VisualIssueItem {
  readonly viewport: '1440' | '390' | 'both';
  readonly severity: 'high' | 'medium' | 'low';
  readonly description: string;
  readonly suggestedFix: string;
}

export interface VisualReviewerAgentOptions {
  readonly readyTimeoutMs?: number;
}

export interface VisionReviewIssueInput {
  readonly viewport?: string;
  readonly severity?: string;
  readonly description: string;
  readonly suggestedFix?: string;
}

export interface VisionReviewResultInput {
  readonly passed: boolean;
  readonly issues: readonly VisionReviewIssueInput[];
  readonly summary?: string;
  readonly hasCriticalRuntimeError?: boolean;
}

export interface VisualReviewClassification {
  readonly decision: 'completed' | 'retry';
  readonly downgradedAdvisory: boolean;
  readonly blockingReasons: readonly string[];
  readonly advisoryNotes: readonly string[];
}

const NEGATED_DEFECT_REGEX =
  /\b(?:no|zero|without|not)\s+(?:visual\s+|horizontal\s+|vertical\s+|layout\s+|console\s+|runtime\s+)?(?:errors?|overflow(?:ing)?|overlap(?:ping)?|broken|clipped|blank|missing|unstyled)\b/gi;

const VISUAL_BLOCKING_KEYWORD_REGEX =
  /\b(?:blank|unstyled|raw\s+html|missing\s+component|missing\s+feature|broken|overlap(?:ping|s)?|clipped|overflow(?:ing)?|unreadable|wrong\s+font\s+size|pageerror|runtime\s+error|console\s+error|syntax\s+error|error|crash(?:ed|es)?|empty\s+page|white\s+screen)\b/i;

const VISUAL_ADVISORY_KEYWORD_REGEX =
  /\b(?:padding|margin|spacing|polish|minor|subtle|could\s+be\s+improved|advisory|aesthetics?|cosmetic|nitpick|slightly|refine|whitespace|visual\s+hierarchy)\b/i;

function stripNegatedVisualPhrases(text: string): string {
  return text.replace(NEGATED_DEFECT_REGEX, ' ');
}

/**
 * Deterministic Blocking vs Advisory Visual Decision Gate.
 * Forces `completed` with advisory notes when Deterministic Audit passed and Vision LLM only
 * raises cosmetic/aesthetic polish concerns (even if marked `severity: 'high'`).
 */
export function classifyVisualReviewDecision(
  deterministicAuditPassed: boolean,
  visionResult: VisionReviewResultInput,
): VisualReviewClassification {
  const advisoryNotes: string[] = [];
  const blockingReasons: string[] = [];

  if (!deterministicAuditPassed) {
    blockingReasons.push('Deterministic Playwright Layout Audit failed.');
  }
  if (visionResult.hasCriticalRuntimeError) {
    blockingReasons.push('Critical runtime pageerror/console.error observed in browser capture.');
  }

  for (const issue of visionResult.issues) {
    const combinedText = `${issue.description} ${issue.suggestedFix ?? ''}`.trim();
    const cleaned = stripNegatedVisualPhrases(combinedText);
    const hasBlockingKeyword = VISUAL_BLOCKING_KEYWORD_REGEX.test(cleaned);
    const hasAdvisoryKeyword = VISUAL_ADVISORY_KEYWORD_REGEX.test(cleaned);
    const formattedNote = issue.suggestedFix
      ? `${issue.description} (${issue.suggestedFix})`
      : issue.description;

    if (hasBlockingKeyword) {
      blockingReasons.push(formattedNote);
    } else if (hasAdvisoryKeyword || issue.severity !== 'high') {
      advisoryNotes.push(formattedNote);
    } else {
      blockingReasons.push(formattedNote);
    }
  }

  if (
    blockingReasons.length === 0 &&
    visionResult.issues.length === 0 &&
    !visionResult.passed
  ) {
    const summaryText = visionResult.summary ?? '';
    const cleanedSummary = stripNegatedVisualPhrases(summaryText);
    if (VISUAL_BLOCKING_KEYWORD_REGEX.test(cleanedSummary)) {
      blockingReasons.push(summaryText);
    } else if (VISUAL_ADVISORY_KEYWORD_REGEX.test(cleanedSummary)) {
      if (summaryText.trim().length > 0) {
        advisoryNotes.push(summaryText.trim());
      }
    } else {
      blockingReasons.push(
        summaryText.trim().length > 0
          ? summaryText.trim()
          : 'Vision Reviewer marked failed without passing criteria.',
      );
    }
  }

  if (blockingReasons.length > 0) {
    return {
      decision: 'retry',
      downgradedAdvisory: false,
      blockingReasons,
      advisoryNotes,
    };
  }

  return {
    decision: 'completed',
    downgradedAdvisory: !visionResult.passed,
    blockingReasons: [],
    advisoryNotes,
  };
}

const UNSAFE_DIRECT_NODE_PATTERN = /["'`;|&<>(){}$*?]/;
const INLINE_NODE_FLAGS = new Set(['-e', '--eval', '-p', '--print']);

function summarizeDomFallbackReason(rawReason: string | undefined): string {
  if (rawReason === undefined || rawReason.trim().length === 0) {
    return 'Vision quota unavailable';
  }
  const normalized = rawReason.replace(/\s+/g, ' ').trim();
  if (/local-first/i.test(normalized)) {
    return 'Local-first Playwright Audit';
  }
  const cooldownMatch = /in cooldown \((\d+)ms/i.exec(normalized);
  if (cooldownMatch?.[1] !== undefined) {
    const secs = Math.max(1, Math.round(Number(cooldownMatch[1]) / 1_000));
    return `Vision cooldown (${secs}s)`;
  }
  if (/503|high demand|unavailable/i.test(normalized)) {
    return 'Gemini Vision temporarily unavailable (503)';
  }
  if (/429|quota|resource_exhausted/i.test(normalized)) {
    return 'Gemini Vision quota reached';
  }
  if (/missing gemini_api_key/i.test(normalized)) {
    return 'No Gemini key (Local Playwright Audit)';
  }
  return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
}

function parseSimpleNodeScript(scriptBody: string): ParsedStartCommand | null {
  const trimmed = scriptBody.trim();
  if (UNSAFE_DIRECT_NODE_PATTERN.test(trimmed)) {
    return null;
  }
  const match = /^node\s+(.+)$/i.exec(trimmed);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const tokens = match[1].trim().split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens.some((token) => INLINE_NODE_FLAGS.has(token.toLowerCase()))) {
    return null;
  }
  return { command: 'node', args: tokens };
}

async function resolvePreviewStartCommand(
  context: AgentStepContext,
): Promise<ParsedStartCommand | null> {
  if (await context.sandbox.exists('package.json')) {
    try {
      const raw = await context.sandbox.readFile('package.json');
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && isRecord(parsed.scripts)) {
        const scripts = parsed.scripts;
        const preferredKey =
          typeof scripts.start === 'string' && scripts.start.trim().length > 0
            ? 'start'
            : typeof scripts.dev === 'string' && scripts.dev.trim().length > 0
              ? 'dev'
              : typeof scripts.preview === 'string' && scripts.preview.trim().length > 0
                ? 'preview'
                : null;

        if (preferredKey !== null) {
          const scriptBody = String(scripts[preferredKey]);
          const directNode = parseSimpleNodeScript(scriptBody);
          if (directNode !== null) {
            return directNode;
          }
          return { command: 'pnpm', args: ['run', preferredKey] };
        }
      }
    } catch {
      // Ignore malformed package.json and check server entry fallback below
    }
  }

  for (const fallbackServerFile of ['server.mjs', 'src/server.mjs', 'server.js']) {
    if (await context.sandbox.exists(fallbackServerFile)) {
      return { command: 'node', args: [fallbackServerFile] };
    }
  }

  const stackProfile = await loadWorkspaceStackProfile(context.sandbox, context.project.prompt);
  if (stackProfile.requestedStack === 'python' || stackProfile.requestedStack === 'go') {
    const files = await context.sandbox.listFiles();
    const pythonCmd =
      stackProfile.requestedStack === 'python'
        ? await probeAvailablePythonCommand(context.terminalWhitelist)
        : null;
    if (stackProfile.requestedStack !== 'python' || pythonCmd !== null) {
      const plan = buildNativeStackCommands({
        profile: stackProfile,
        workspaceFiles: files,
        ...(pythonCmd !== null ? { pythonCmd } : {}),
      });
      if (plan.serverStartCommand !== null) {
        return {
          command: plan.serverStartCommand.command,
          args: plan.serverStartCommand.args,
        };
      }
    }
  }

  return null;
}

const CSS_ONLY_LAYOUT_CATEGORIES = new Set<string>([
  'typography',
  'overflow',
  'centering',
  'contrast',
  'overlap',
  'clipping',
  'interactive_target',
]);

function buildRuntimeHealthFromCaptures(
  auditSnapshots: readonly ViewportDomSnapshot[],
  usedLegacyMockDom: boolean,
  hasBlankPageViolation: boolean,
): StepRuntimeHealthSnapshot {
  const pageErrorCount = auditSnapshots.reduce((sum, s) => sum + s.pageErrors.length, 0);
  const consoleErrorCount = auditSnapshots.reduce((sum, s) => sum + s.consoleErrors.length, 0);
  const hasPrimaryHeading = usedLegacyMockDom
    ? true
    : auditSnapshots.every((s) => s.primaryHeading !== null);

  return {
    pageErrorCount,
    consoleErrorCount,
    hasBlankPage: hasBlankPageViolation,
    hasPrimaryHeading,
    hasSyntaxError: false,
  };
}

function parseVisionIssues(raw: unknown): VisualIssueItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const issues: VisualIssueItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const description = readNonEmptyString(item, 'description');
    if (description === undefined) {
      continue;
    }
    const rawVp = readNonEmptyString(item, 'viewport');
    const viewport: '1440' | '390' | 'both' =
      rawVp === '1440' || rawVp === '390' || rawVp === 'both' ? rawVp : 'both';
    const rawSev = readNonEmptyString(item, 'severity');
    const severity: 'high' | 'medium' | 'low' =
      rawSev === 'high' || rawSev === 'medium' || rawSev === 'low' ? rawSev : 'medium';
    const suggestedFix =
      readNonEmptyString(item, 'suggestedFix') ?? 'Adjust layout/styling to match DESIGN.md.';

    issues.push({ viewport, severity, description, suggestedFix });
  }
  return issues;
}

export interface ParsedVisualLlmVerdict {
  readonly schemaFormat: 'step617' | 'legacy' | 'fallback';
  readonly verdict: 'PASS' | 'FAIL' | 'BLOCKED';
  readonly passed: boolean;
  readonly auditMode?: 'vision_webp' | 'dom_check_queue' | 'none';
  readonly missingPrerequisites: readonly string[];
  readonly targetRole?: string | null;
  readonly issues: VisualIssueItem[];
  readonly nonBlockingNotes: readonly string[];
  readonly summary?: string;
}

function normalizeBlockingIssueViewport(raw: string | undefined): '1440' | '390' | 'both' {
  if (raw === undefined) {
    return 'both';
  }
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === '1440' || cleaned === '1440px') {
    return '1440';
  }
  if (cleaned === '390' || cleaned === '390px') {
    return '390';
  }
  return 'both';
}

/**
 * Parses Visual Reviewer LLM responses supporting BOTH:
 * 1) Step 6.17 Strict JSON (`verdict: PASS|FAIL|BLOCKED`, `blocking_issues`, `non_blocking_notes`, `evidence`, `target_role`, `missing_prerequisites`)
 * 2) Legacy Vision JSON (`passed`, `score`, `issues`, `summary`)
 * Falls back safely on malformed non-JSON responses so deterministic layout audits stay authoritative.
 */
export function parseVisualReviewerLlmVerdict(rawContent: string): ParsedVisualLlmVerdict {
  const parsed = parseStructuredLlmJson(rawContent);
  if (parsed === null || !isRecord(parsed)) {
    const blocked = parsePrerequisiteBlockedStatus(rawContent, null);
    if (blocked !== null) {
      return {
        schemaFormat: 'step617',
        verdict: 'BLOCKED',
        passed: false,
        auditMode: 'none',
        missingPrerequisites: blocked.missingPrerequisites,
        targetRole: blocked.requiredUpstreamRole ?? null,
        issues: [],
        nonBlockingNotes: [],
        summary: blocked.reason,
      };
    }
    return {
      schemaFormat: 'fallback',
      verdict: 'PASS',
      passed: true,
      missingPrerequisites: [],
      issues: [],
      nonBlockingNotes: [],
    };
  }

  const rawVerdict = readNonEmptyString(parsed, 'verdict')?.toUpperCase();
  const hasStep617Shape =
    rawVerdict === 'PASS' ||
    rawVerdict === 'FAIL' ||
    rawVerdict === 'BLOCKED' ||
    Array.isArray(parsed.blocking_issues) ||
    Array.isArray(parsed.non_blocking_notes) ||
    readNonEmptyString(parsed, 'evidence') !== undefined;

  if (hasStep617Shape) {
    const verdict: 'PASS' | 'FAIL' | 'BLOCKED' =
      rawVerdict === 'PASS' || rawVerdict === 'FAIL' || rawVerdict === 'BLOCKED'
        ? rawVerdict
        : Array.isArray(parsed.blocking_issues) && parsed.blocking_issues.length > 0
          ? 'FAIL'
          : 'PASS';

    const issues: VisualIssueItem[] = [];
    if (Array.isArray(parsed.blocking_issues)) {
      for (const item of parsed.blocking_issues) {
        if (!isRecord(item)) {
          continue;
        }
        const element = readNonEmptyString(item, 'element');
        const symptom = readNonEmptyString(item, 'symptom');
        const description =
          element !== undefined && symptom !== undefined
            ? `${element}: ${symptom}`
            : (symptom ?? element ?? readNonEmptyString(item, 'description'));
        if (description === undefined) {
          continue;
        }
        const viewport = normalizeBlockingIssueViewport(readNonEmptyString(item, 'viewport'));
        const exactCssFix =
          readNonEmptyString(item, 'exact_css_fix') ??
          readNonEmptyString(item, 'suggestedFix') ??
          'Adjust CSS/layout to fix blocking issue per DESIGN.md.';
        issues.push({
          viewport,
          severity: 'high',
          description,
          suggestedFix: exactCssFix,
        });
      }
    }

    const nonBlockingNotes: string[] = [];
    if (Array.isArray(parsed.non_blocking_notes)) {
      for (const note of parsed.non_blocking_notes) {
        if (typeof note === 'string' && note.trim().length > 0) {
          const cleanNote = note.trim();
          nonBlockingNotes.push(cleanNote);
          issues.push({
            viewport: 'both',
            severity: 'low',
            description: cleanNote,
            suggestedFix: 'Optional aesthetic refinement.',
          });
        }
      }
    }

    const missingPrerequisites = Array.isArray(parsed.missing_prerequisites)
      ? parsed.missing_prerequisites
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim())
          .filter((x) => x.length > 0)
      : [];

    const rawAuditMode = readNonEmptyString(parsed, 'audit_mode');
    const auditMode: 'vision_webp' | 'dom_check_queue' | 'none' | undefined =
      rawAuditMode === 'vision_webp' ||
      rawAuditMode === 'dom_check_queue' ||
      rawAuditMode === 'none'
        ? rawAuditMode
        : undefined;

    const targetRole =
      parsed.target_role === null ? null : readNonEmptyString(parsed, 'target_role');
    const summary =
      readNonEmptyString(parsed, 'evidence') ?? readNonEmptyString(parsed, 'summary');

    return {
      schemaFormat: 'step617',
      verdict,
      passed: verdict === 'PASS',
      ...(auditMode !== undefined ? { auditMode } : {}),
      missingPrerequisites,
      ...(targetRole !== undefined ? { targetRole } : {}),
      issues,
      nonBlockingNotes,
      ...(summary !== undefined ? { summary } : {}),
    };
  }

  const visionIssues = parseVisionIssues(parsed.issues);
  const visionPassed = typeof parsed.passed === 'boolean' ? parsed.passed : true;
  const rawSummary = readNonEmptyString(parsed, 'summary');
  return {
    schemaFormat: 'legacy',
    verdict: visionPassed ? 'PASS' : 'FAIL',
    passed: visionPassed,
    missingPrerequisites: [],
    issues: visionIssues,
    nonBlockingNotes: [],
    ...(rawSummary !== undefined ? { summary: rawSummary } : {}),
  };
}

function formatViewportAuditMetrics(snapshots: readonly ViewportDomSnapshot[]): string {
  return snapshots
    .map((s) => {
      const parts: string[] = [`scrollWidth=${Math.round(s.scrollWidth)}/${s.width}px`];
      if (s.primaryHeading !== null && s.primaryHeading.fontSizePx !== null) {
        parts.push(
          `${s.primaryHeading.selector}=${Math.round(s.primaryHeading.fontSizePx * 10) / 10}px`,
        );
      }
      if (s.bodyFontSizePx !== null) {
        parts.push(`body=${Math.round(s.bodyFontSizePx * 10) / 10}px`);
      }
      return `${s.viewport}px(${parts.join(', ')})`;
    })
    .join(' | ');
}

function summarizeDiagnosticsForPrompt(captures: readonly ViewportCaptureResult[]): string {
  return captures
    .map((capture) =>
      [
        `Viewport ${capture.viewport}px (${capture.width}x${capture.height}, ${capture.bytes} bytes WebP):`,
        `- visibleContent=${String(capture.domHealth.hasVisibleContent)}, horizontalOverflow=${String(capture.domHealth.hasHorizontalOverflow)}, brokenImages=${capture.domHealth.brokenImagesCount}`,
        `- pageErrors=${capture.pageErrors.length}, consoleErrors=${capture.consoleErrors.length}, failedRequests=${capture.failedRequests.length}`,
      ].join('\n'),
    )
    .join('\n\n');
}

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function pickPreferredStaticEntry(htmlFiles: readonly string[]): string | null {
  if (htmlFiles.length === 0) {
    return null;
  }
  const preferredOrder = [
    'public/index.html',
    'dist/index.html',
    'frontend/index.html',
    'index.html',
  ];
  for (const candidate of preferredOrder) {
    const match = htmlFiles.find((file) => file.replace(/\\/g, '/').toLowerCase() === candidate);
    if (match !== undefined) {
      return match;
    }
  }
  return htmlFiles[0] ?? null;
}

export async function startEphemeralStaticServer(
  projectRoot: string,
  entryHtmlRelPath: string,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const normalizedRel = entryHtmlRelPath.replace(/\\/g, '/');
  const entryAbs = path.resolve(projectRoot, normalizedRel);
  const serveRoot = path.dirname(entryAbs);
  const defaultFileName = path.basename(entryAbs);

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.pathname.startsWith('/api/')) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              error: `API route "${reqUrl.pathname}" unavailable in static fallback server (ensure package.json defines scripts.start).`,
            }),
          );
          return;
        }
        const relPath =
          reqUrl.pathname === '/' ? defaultFileName : reqUrl.pathname.replace(/^\/+/, '');
        const candidate = path.resolve(serveRoot, relPath);
        const insideServeRoot =
          candidate === serveRoot || candidate.startsWith(`${serveRoot}${path.sep}`);
        const targetFile = insideServeRoot ? candidate : entryAbs;

        const info = await stat(targetFile).catch(() => null);
        if (reqUrl.pathname !== '/' && (info === null || !info.isFile())) {
          if (path.extname(reqUrl.pathname).length > 0 || !insideServeRoot) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
          }
        }
        const fileToRead = info !== null && info.isFile() ? targetFile : entryAbs;
        const ext = path.extname(fileToRead).toLowerCase();
        const body = await readFile(fileToRead);
        res.writeHead(200, { 'Content-Type': STATIC_MIME_TYPES[ext] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export class VisualReviewerAgent implements AgentStepHandler {
  private readonly readyTimeoutMs: number;

  public constructor(options: VisualReviewerAgentOptions = {}) {
    this.readyTimeoutMs = options.readyTimeoutMs ?? 12_000;
  }

  public async execute(context: AgentStepContext): Promise<AgentStepResult> {
    assertAgentToolAllowed(context.agent, 'playwright_qa', context.roleKey);
    assertAgentToolAllowed(context.agent, 'upload_webp', context.roleKey);

    if (context.playwrightQaTool === undefined || context.storageCleanerTool === undefined) {
      throw new Error(
        'VisualReviewerAgent requires playwrightQaTool and storageCleanerTool in AgentStepContext.',
      );
    }

    const playwrightQaTool = context.playwrightQaTool;
    const storageCleanerTool = context.storageCleanerTool;
    const agent = context.agent!;

    const mdContext = await context.hybridContext.readRelevantMarkdown(context.sandbox, [
      'DESIGN.md',
      'SPEC.md',
      'BRIEF.md',
      'FRONTEND_HANDOFF.md',
      'QA_REPORT.md',
    ]);

    const startCommand = await resolvePreviewStartCommand(context);
    const hasDevOpsNode = context.company.workflow_graph.nodes.some(
      (node) => node.id === 'devops_release',
    );
    const staticEntryHtml =
      startCommand === null
        ? pickPreferredStaticEntry((await listWorkspaceTreeSummary(context.sandbox)).htmlFiles)
        : null;

    if (startCommand === null && staticEntryHtml === null) {
      const skippedReport = [
        '# Visual Review Report',
        '',
        `- Project: ${context.project.title}`,
        '- Status: **SKIPPED (No previewable UI / Dev Server)**',
        '- Note: Project has no start/dev/preview script in `package.json` and no `.html` entry file; skipped Playwright screenshot capture safely.',
        '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'VISUAL_REPORT.md',
        skippedReport,
      );

      return {
        decision: 'next',
        ...(hasDevOpsNode ? { nextNodeId: 'devops_release' } : {}),
        summary: 'Visual Reviewer skipped screenshot check (no previewable web UI server); handed off to DevOps.',
        stepStatus: 'completed',
      };
    }

    // ------------------------------------------------------------------------
    // 1. Launch temporary Dev Server (4100-4199) or ephemeral static HTML server
    //    + Capture Headless Screenshots with Guaranteed Auto-Kill in finally block
    // ------------------------------------------------------------------------
    let captures: ViewportCaptureResult[] = [];
    if (startCommand !== null) {
      try {
        const proc = await context.processManager.start({
          projectId: context.project.id,
          sandbox: context.sandbox,
          command: startCommand.command,
          args: startCommand.args,
          readyCheckPath: '/',
          readyTimeoutMs: this.readyTimeoutMs,
          maxLifetimeMs: 60_000,
        });

        await context.updateProjectPort(proc.port);
        captures = await playwrightQaTool.captureViewports(proc.url);
      } finally {
        await context.processManager.stop(context.project.id);
        await context.updateProjectPort(null);
      }
    } else if (staticEntryHtml !== null) {
      const staticServer = await startEphemeralStaticServer(
        context.sandbox.projectRoot,
        staticEntryHtml,
      );
      try {
        captures = await playwrightQaTool.captureViewports(staticServer.url);
      } finally {
        await staticServer.close();
      }
    }

    // ------------------------------------------------------------------------
    // 2. Upload WebP screenshots with 4-6 cap rotation + non-blocking 7-day purge
    // ------------------------------------------------------------------------
    const uploadedScreenshots: ProjectScreenshot[] = [];
    for (const capture of captures) {
      const uploadResult = await storageCleanerTool.uploadAndRotate({
        projectId: context.project.id,
        companySlug: context.company.slug,
        projectSlug: context.project.slug,
        viewport: capture.viewport,
        webpBuffer: capture.webpBuffer,
      });
      uploadedScreenshots.push(uploadResult.screenshot);
    }

    try {
      await storageCleanerTool.purgeExpiredScreenshots();
    } catch (cleanupErr: unknown) {
      const reason = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
      console.warn(`[visual-reviewer] Non-fatal expired screenshot cleanup warning: ${reason}`);
    }

    // ------------------------------------------------------------------------
    // 3. Stage 1 — Deterministic 6-Rule Playwright Layout & Design Token Audit
    //    Runs ALWAYS before Vision LLM; fails fast with exact px/selector feedback
    //    to save Gemini Vision quota and eliminate subjective guessing.
    // ------------------------------------------------------------------------
    const designTokens =
      (await loadDesignTokens(context.sandbox)) ??
      extractDesignTokensFromMarkdown(mdContext['DESIGN.md'] ?? '');
    const contractContext =
      context.contractContext ??
      (await buildCompactContractContext(context.sandbox, context.roleKey));

    const auditSnapshots: ViewportDomSnapshot[] = captures.map(
      (capture) =>
        capture.auditSnapshot ??
        normalizeLegacyCaptureToSnapshot({
          viewport: capture.viewport,
          width: capture.width,
          height: capture.height,
          domHealth: capture.domHealth,
          pageErrors: capture.pageErrors,
          consoleErrors: capture.consoleErrors,
          failedRequests: capture.failedRequests,
        }),
    );
    const layoutAudit = evaluateLayoutAudit(auditSnapshots, designTokens);
    const htmlTree = await listWorkspaceTreeSummary(context.sandbox);
    const htmlContents: string[] = [];
    for (const htmlFile of htmlTree.htmlFiles.slice(0, 6)) {
      try {
        htmlContents.push(await context.sandbox.readFile(htmlFile));
      } catch {
        // Ignore transient read error on HTML file
      }
    }
    const completenessAudit = evaluateFeatureCompleteness({
      prompt: context.project.prompt,
      ...(mdContext['BRIEF.md'] !== undefined ? { briefMd: mdContext['BRIEF.md'] } : {}),
      ...(mdContext['SPEC.md'] !== undefined ? { specMd: mdContext['SPEC.md'] } : {}),
      snapshots: auditSnapshots,
      htmlContents,
    });
    const runtimeHealth = buildRuntimeHealthFromCaptures(
      auditSnapshots,
      completenessAudit.measured.usedLegacyMockDom,
      layoutAudit.violations.some((v) => v.category === 'blank_page'),
    );

    const viewportMetricsSummary = formatViewportAuditMetrics(auditSnapshots);
    const diagnosticsText = summarizeDiagnosticsForPrompt(captures);
    const hasFrontendNode = context.company.workflow_graph.nodes.some(
      (node) => node.id === 'frontend_dev',
    );

    if (!layoutAudit.passed || !completenessAudit.passed) {
      const combinedAuditFeedback = [
        !layoutAudit.passed ? layoutAudit.actionableFeedback : '',
        !completenessAudit.passed ? completenessAudit.actionableFeedback : '',
      ]
        .filter((s) => s.length > 0)
        .join('\n');

      await context.hybridContext.writeRawLog(context.sandbox, {
        projectId: context.project.id,
        nodeId: context.node.id,
        roleKey: context.roleKey,
        event: 'visual_review_deterministic_fail',
        rawPrompt: viewportMetricsSummary,
        rawOutput: combinedAuditFeedback,
      });

      const deterministicFailReport = [
        '# Visual Review Report',
        '',
        `- Project: ${context.project.title}`,
        '- Evaluation Mode: Deterministic Playwright Layout & Completeness Audit (dom_check_queue — Vision skipped on blocking UI error)',
        '- Overall Status: **FAIL**',
        `- Measured Viewport Metrics: ${viewportMetricsSummary}`,
        `- Uploaded WebP Screenshots (${uploadedScreenshots.length}):`,
        ...uploadedScreenshots.map((shot) => `  - \`${shot.viewport}px\`: \`${shot.storage_path}\``),
        '',
        '## Deterministic Layout Audit Findings (Actionable Pixel-Level Feedback)',
        layoutAudit.actionableFeedback,
        ...(!completenessAudit.passed
          ? ['', '## Feature Completeness Audit (Anti-Stub Gate)', completenessAudit.actionableFeedback]
          : []),
        '',
        '## Playwright Diagnostics',
        diagnosticsText,
        '',
      ].join('\n');

      await context.hybridContext.writeContextMarkdown(
        context.sandbox,
        'VISUAL_REPORT.md',
        deterministicFailReport,
      );

      const blockingViolationCount = layoutAudit.errorCount + completenessAudit.issues.length;
      const failHeadlines = [
        ...layoutAudit.violations
          .filter((v) => v.severity === 'error')
          .map((v) => `[${v.viewport}px] ${v.category}: ${v.message}`),
        ...completenessAudit.issues.map((i) => i.message),
      ].slice(0, 2);

      const failSummary = `Visual Reviewer Deterministic Audit failed (${blockingViolationCount} blocking error(s) | ${viewportMetricsSummary}): ${failHeadlines.join('; ')}`;

      const visualSmartReport = await parseSmartErrors({
        rawOutput: `${combinedAuditFeedback}\n${diagnosticsText}`,
        workspaceDir: context.sandbox.projectRoot,
        sandbox: context.sandbox,
        failedStage: 'visual',
      });

      const availableNodeIds = new Set(context.company.workflow_graph.nodes.map((node) => node.id));
      const visualRetryTarget = availableNodeIds.has(visualSmartReport.targetRole)
        ? visualSmartReport.targetRole
        : hasFrontendNode
          ? 'frontend_dev'
          : undefined;

      const blockingViolations = layoutAudit.violations.filter((v) => v.severity === 'error');
      const hasFailedLocalRequest = auditSnapshots.some((s) => s.failedLocalRequests.length > 0);
      const cssOnlyEligible =
        completenessAudit.passed &&
        blockingViolations.length > 0 &&
        !hasFailedLocalRequest &&
        runtimeHealth.pageErrorCount === 0 &&
        runtimeHealth.consoleErrorCount === 0 &&
        blockingViolations.every((v) => CSS_ONLY_LAYOUT_CATEGORIES.has(v.category));
      const retryScopeHint: RetryScope = cssOnlyEligible ? 'css_only' : 'all';

      return {
        decision: 'retry',
        ...(visualRetryTarget !== undefined ? { retryTargetNodeId: visualRetryTarget } : {}),
        errorFingerprint: normalizeErrorFingerprint(combinedAuditFeedback),
        smartDiagnostics: visualSmartReport.diagnostics,
        runtimeHealth,
        retryScopeHint,
        summary: failSummary,
        stepStatus: 'retry',
      };
    }

    // ------------------------------------------------------------------------
    // 4. Stage 2 — Optional Gemini Vision Polish Check (or Deterministic Audit Pass on Cooldown)
    // ------------------------------------------------------------------------
    const imagesBase64Webp = captures.map((capture) => capture.webpBuffer.toString('base64'));

    const repoMapSection =
      context.repoMap !== undefined && context.repoMap.trim().length > 0
        ? `\n### Compact Repo Map\n${context.repoMap}\n`
        : '';
    const contractSection =
      contractContext.length > 0
        ? `\n### DESIGN_TOKENS.json (Machine-Readable Contract)\n${contractContext}\n`
        : '';

    const userPrompt = [
      `Project: ${context.project.title}`,
      'Review the attached Desktop (1440px) and Mobile (390px) WebP screenshots against DESIGN.md.',
      `Deterministic Playwright Audit ALREADY PASSED (${viewportMetricsSummary}).`,
      '',
      '### DESIGN.md',
      mdContext['DESIGN.md'] ?? '(no DESIGN.md provided)',
      contractSection,
      '### Playwright DOM & Console Diagnostics',
      diagnosticsText,
      repoMapSection,
      context.roleSkills !== undefined && context.roleSkills.length > 0
        ? `\n${context.roleSkills}\n`
        : '',
      context.lessonsLearned !== undefined && context.lessonsLearned.length > 0
        ? `\n${context.lessonsLearned}\n`
        : '',
      'Respond with ONLY a valid JSON object matching:',
      '{',
      '  "verdict": "PASS | FAIL | BLOCKED",',
      '  "audit_mode": "vision_webp | dom_check_queue | none",',
      '  "missing_prerequisites": [],',
      '  "evidence": "<max 300 chars concise summary covering 1440px/390px, overflow, contrast, and console status>",',
      '  "viewports": { "desktop_1440": { "status": "PASS | FAIL | SKIPPED", "horizontal_overflow": false }, "mobile_390": { "status": "PASS | FAIL | SKIPPED", "horizontal_overflow": false } },',
      '  "console_errors": [],',
      '  "target_role": "frontend_dev | qa_engineer | null",',
      '  "blocking_issues": [{ "viewport": "1440px | 390px", "element": "<selector>", "symptom": "<symptom>", "exact_css_fix": "<exact CSS rule>" }],',
      '  "non_blocking_notes": []',
      '}',
      'Rule 1: Fail ("verdict": "FAIL" with blocking_issues) ONLY for real blocking visual/functional defects (blank page, unstyled/raw HTML, missing component/core feature, severe overlapping or clipped text, horizontal overflow on 390px, unreadable contrast, wrong font size on headings/body, broken images, or runtime errors).',
      'Rule 2: NEVER fail by guessing exact CSS pixel numbers (e.g. estimating whether a heading is 72px vs 64px, exact margin px, or exact hex shade) from a compressed screenshot when Deterministic Playwright Audit already verified typography & layout.',
      'Rule 3: Pure aesthetic polish suggestions (padding, margin, spacing, minor alignment, subtle visual tweaks) MUST pass ("verdict": "PASS") and go into non_blocking_notes rather than triggering a retry.',
    ].join('\n');

    const mastery = ROLE_MASTERY_PROFILES.visual_reviewer;
    const completion = await context.modelRouter.complete({
      primaryModel: agent.primary_model,
      fallbackModel: agent.fallback_model,
      messages: [
        {
          role: 'system',
          content: composeSpecialistSystemPrompt('visual_reviewer', agent.system_prompt),
        },
        { role: 'user', content: userPrompt },
      ],
      imagesBase64Webp,
      jsonMode: true,
      temperature: mastery.temperature,
      maxTokens: mastery.maxTokens,
    });

    await context.hybridContext.writeRawLog(context.sandbox, {
      projectId: context.project.id,
      nodeId: context.node.id,
      roleKey: context.roleKey,
      event:
        completion.mode === 'dom_check_queue'
          ? 'visual_review_deterministic_pass_vision_cooldown'
          : 'visual_review_gemini_vision',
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
      rawPrompt: diagnosticsText,
      rawOutput: completion.content,
    });

    const domEval = evaluateDomFallback(captures);
    let passed = false;
    let evaluationModeLabel = 'Gemini Vision + Deterministic Layout Audit';
    let reportIssuesLines: string[] = [];
    let summary = '';

    let isBlockedVerdict = false;
    let blockedMissingPrerequisites: readonly string[] = [];
    let preferredTargetRole: string | null | undefined;

    if (completion.mode === 'dom_check_queue') {
      const compactReason = summarizeDomFallbackReason(completion.fallbackReason);
      evaluationModeLabel = `Deterministic Playwright Layout Audit (dom_check_queue — ${compactReason})`;
      passed = layoutAudit.passed && domEval.passed;
      reportIssuesLines = [
        ...layoutAudit.violations.map(
          (v) =>
            `- **[${v.severity.toUpperCase()} · ${v.viewport}px]** ${v.category}: ${v.message} → Fix: ${v.fixHint}`,
        ),
        ...domEval.issues.map(
          (issue) => `- **[${issue.severity.toUpperCase()} · ${issue.viewport}px]** ${issue.message}`,
        ),
      ];
      summary = `Visual Reviewer (${evaluationModeLabel}) passed all 6 layout/token rules (${viewportMetricsSummary}).`;
    } else {
      const llmVerdict = parseVisualReviewerLlmVerdict(completion.content);
      const visionIssues = llmVerdict.issues;
      const visionPassed = llmVerdict.passed;
      const rawSummary = llmVerdict.summary;
      preferredTargetRole = llmVerdict.targetRole;

      const hasCriticalRuntimeError = captures.some(
        (c) => c.pageErrors.length > 0 || c.consoleErrors.length > 0,
      );
      const deterministicAuditPassed = layoutAudit.passed && domEval.passed;

      if (
        llmVerdict.verdict === 'BLOCKED' &&
        (captures.length === 0 || llmVerdict.missingPrerequisites.length > 0)
      ) {
        isBlockedVerdict = true;
        blockedMissingPrerequisites = llmVerdict.missingPrerequisites;
        passed = false;
        reportIssuesLines = [
          `- **[BLOCKED]** Missing prerequisites: ${
            blockedMissingPrerequisites.length > 0
              ? blockedMissingPrerequisites.join(', ')
              : 'Playwright captures / UI artifacts'
          }`,
        ];
        summary =
          rawSummary ??
          `Visual Reviewer BLOCKED (missing: ${blockedMissingPrerequisites.join(', ') || 'UI telemetry'}).`;
      } else {
        const classification = classifyVisualReviewDecision(deterministicAuditPassed, {
          passed: visionPassed,
          issues: visionIssues,
          ...(rawSummary !== undefined ? { summary: rawSummary } : {}),
          hasCriticalRuntimeError,
        });

        passed = classification.decision === 'completed';

        reportIssuesLines = [
          ...layoutAudit.violations.map(
            (v) =>
              `- **[${v.severity.toUpperCase()} · ${v.viewport}px]** ${v.category}: ${v.message} → Fix: ${v.fixHint}`,
          ),
          ...visionIssues.map((i) => {
            const isAdvisoryTag =
              classification.decision === 'completed' && !classification.blockingReasons.length;
            const level = isAdvisoryTag
              ? `ADVISORY/${i.severity.toUpperCase()}`
              : i.severity.toUpperCase();
            return `- **[${level} · ${i.viewport}]** ${i.description} → Fix: ${i.suggestedFix}`;
          }),
          ...domEval.issues.map(
            (d) => `- **[RUNTIME · ${d.viewport}px]** ${d.message}`,
          ),
        ];

        summary = classification.downgradedAdvisory
          ? `Visual Reviewer passed with minor advisory notes (${viewportMetricsSummary}): ${rawSummary ?? `${Math.max(1, classification.advisoryNotes.length)} minor polish note(s).`}`
          : (rawSummary !== undefined
            ? `${rawSummary} [${viewportMetricsSummary}]`
            : passed
              ? `Visual Reviewer passed both 1440px and 390px via ${completion.actualModel} (${viewportMetricsSummary}).`
              : `Visual Reviewer found ${reportIssuesLines.length} visual/runtime issue(s) (${viewportMetricsSummary}).`);
      }
    }

    const overallStatusLabel = isBlockedVerdict ? 'BLOCKED' : passed ? 'PASS' : 'FAIL';
    const visualReportMarkdown = [
      '# Visual Review Report',
      '',
      `- Project: ${context.project.title}`,
      `- Evaluation Mode: ${evaluationModeLabel}`,
      `- Overall Status: **${overallStatusLabel}**`,
      `- Measured Viewport Metrics: ${viewportMetricsSummary}`,
      `- Uploaded WebP Screenshots (${uploadedScreenshots.length}):`,
      ...uploadedScreenshots.map((shot) => `  - \`${shot.viewport}px\`: \`${shot.storage_path}\``),
      '',
      '## Deterministic Layout Audit',
      layoutAudit.actionableFeedback,
      '',
      '## Playwright Diagnostics',
      diagnosticsText,
      '',
      '## Findings',
      reportIssuesLines.length > 0 ? reportIssuesLines.join('\n') : '- No blocking issues detected.',
      '',
    ].join('\n');

    await context.hybridContext.writeContextMarkdown(
      context.sandbox,
      'VISUAL_REPORT.md',
      visualReportMarkdown,
    );

    if (passed) {
      return {
        decision: 'next',
        ...(hasDevOpsNode ? { nextNodeId: 'devops_release' } : {}),
        runtimeHealth,
        summary,
        stepStatus: 'completed',
      };
    }

    const availableNodeIds = new Set(context.company.workflow_graph.nodes.map((node) => node.id));
    if (isBlockedVerdict && (preferredTargetRole === 'owner' || (preferredTargetRole !== undefined && preferredTargetRole !== null && !availableNodeIds.has(preferredTargetRole)))) {
      return {
        decision: 'pause',
        projectStatusUpdate: 'paused',
        runtimeHealth,
        summary,
        stepStatus: 'paused',
      };
    }

    const stage2SmartReport = await parseSmartErrors({
      rawOutput: `${reportIssuesLines.join('\n')}\n${diagnosticsText}`,
      workspaceDir: context.sandbox.projectRoot,
      sandbox: context.sandbox,
      failedStage: 'visual',
    });

    const stage2RetryTarget =
      preferredTargetRole !== undefined &&
      preferredTargetRole !== null &&
      preferredTargetRole !== context.node.id &&
      availableNodeIds.has(preferredTargetRole)
        ? preferredTargetRole
        : availableNodeIds.has(stage2SmartReport.targetRole)
          ? stage2SmartReport.targetRole
          : hasFrontendNode
            ? 'frontend_dev'
            : undefined;

    return {
      decision: 'retry',
      ...(stage2RetryTarget !== undefined ? { retryTargetNodeId: stage2RetryTarget } : {}),
      errorFingerprint: normalizeErrorFingerprint(reportIssuesLines.join('; ') || summary),
      smartDiagnostics: stage2SmartReport.diagnostics,
      runtimeHealth,
      summary,
      stepStatus: 'retry',
    };
  }
}
