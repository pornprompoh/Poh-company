import path from 'node:path';
import { shouldIgnoreRepoMapPath } from '../context/repo-map-builder.js';
import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import { readFileRangeInSandbox } from '../tools/read-file-range-tool.js';
import { AGENTS_ROOT_DIR } from '../workspace/artifact-paths.js';
import {
  type ErrorCategory,
  type ParsedDiagnostic,
  parseSmartErrors,
} from '../verification/smart-error-parser.js';

const MAX_EXCERPT_BLOCKS = 4;
const MAX_EXCERPT_CHARS = 380;
const MAX_TOTAL_EXCERPT_CHARS = 2_000;
const EXCERPT_RADIUS_LINES = 6;

const SEARCHABLE_WORKSPACE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.mjs',
  '.cjs',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.css',
  '.json',
]);

export interface RetryAttemptRecord {
  readonly signature: string;
  readonly attemptCount: number;
  readonly targetRole: string;
  readonly previousFixSummary?: string;
  readonly errorCategory: ErrorCategory;
  readonly blockingErrors: readonly string[];
  readonly assetPaths: readonly string[];
}

export interface OffendingFileExcerpt {
  readonly file: string;
  readonly matchedTerm: string;
  readonly line: number;
  readonly excerpt: string;
}

export interface EvaluateRetryInput {
  readonly sourceRole: string;
  readonly defaultTargetRole: string;
  readonly errorSummary: string;
  readonly rawDiagnostics?: string;
  readonly smartDiagnostics?: readonly ParsedDiagnostic[];
  readonly sandbox: FileSandboxTool;
  readonly availableNodeIds: readonly string[];
}

export interface RetryLoopDecision {
  readonly signature: string;
  readonly sameErrorCount: number;
  readonly errorCategory: ErrorCategory;
  readonly blockingErrors: readonly string[];
  readonly assetPaths: readonly string[];
  readonly targetRole: string;
  readonly reroutedFrom?: string;
  readonly rerouteReason?: string;
  readonly existingAssetPaths: readonly string[];
  readonly suppressGeneralSkills: boolean;
  readonly allowLayoutStyleSkills: boolean;
  readonly shouldEscalateModel: boolean;
  readonly offendingExcerpts: readonly OffendingFileExcerpt[];
  readonly focusedRetryPrompt: string;
}

export interface Smart404RouteResolution {
  readonly targetRole: string;
  readonly reroutedFrom?: string;
  readonly rerouteReason?: string;
  readonly existingAssetPaths: readonly string[];
}

function normalizeDynamicTokens(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):\d+/gi, 'http://$1:PORT')
    .replace(/\bport\s+\d{2,5}\b/gi, 'port PORT')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
    .replace(/\b\d+ms\b/gi, '<MS>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function computeBlockingErrorSignature(
  errorText: string,
  diagnostics: readonly ParsedDiagnostic[] = [],
): string {
  if (diagnostics.length > 0) {
    const tokens = diagnostics.slice(0, 4).map((diag) => {
      const targetPart = diag.assetPath ?? diag.file ?? diag.symbol ?? '';
      return `${diag.category}|${targetPart.toLowerCase()}|${normalizeDynamicTokens(diag.message).slice(0, 120)}`;
    });
    return tokens.join(';;');
  }

  return normalizeDynamicTokens(errorText).slice(0, 260) || 'unknown_retry_error';
}

export function shouldSuppressGeneralSkills(
  category: ErrorCategory,
  errorText = '',
): {
  readonly suppressGeneralSkills: boolean;
  readonly allowLayoutStyleSkills: boolean;
} {
  const has404OrMissingAssetSignal =
    category === 'missing_asset' ||
    /\b404\b|missing_asset|broken local asset/i.test(errorText);

  if (has404OrMissingAssetSignal) {
    return {
      suppressGeneralSkills: true,
      allowLayoutStyleSkills: false,
    };
  }

  if (category === 'css_or_dom') {
    return {
      suppressGeneralSkills: false,
      allowLayoutStyleSkills: true,
    };
  }

  if (category === 'unknown') {
    const looksLikeLayoutOrStyle =
      /(?:horizontal overflow|font-size|typography|contrast|centering|overlap|clipped|390px|1440px)/i.test(
        errorText,
      );
    return {
      suppressGeneralSkills: !looksLikeLayoutOrStyle,
      allowLayoutStyleSkills: looksLikeLayoutOrStyle,
    };
  }

  return {
    suppressGeneralSkills: true,
    allowLayoutStyleSkills: false,
  };
}

function isSearchableWorkspaceFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  if (
    normalized.startsWith(`${AGENTS_ROOT_DIR}/`) ||
    normalized.startsWith('.git/') ||
    normalized.startsWith('node_modules/') ||
    normalized.startsWith('dist/assets/') ||
    shouldIgnoreRepoMapPath(normalized)
  ) {
    return false;
  }
  const ext = path.posix.extname(normalized).toLowerCase();
  return SEARCHABLE_WORKSPACE_EXTENSIONS.has(ext);
}

function excerptPriority(filePath: string): number {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 0;
  if (lower.endsWith('server.mjs') || lower.endsWith('server.js')) return 1;
  if (lower === 'package.json') return 2;
  return 3;
}

export async function findMissingAssetMatchesInWorkspace(
  sandbox: FileSandboxTool,
  assetPath: string,
): Promise<string[]> {
  const cleanTarget = assetPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^(?:\.\/)+/, '')
    .toLowerCase();

  if (cleanTarget.length === 0) {
    return [];
  }

  const allFiles = await sandbox.listFiles();
  const matches: string[] = [];

  for (const relPath of allFiles) {
    const normalized = relPath.replace(/\\/g, '/');
    if (
      normalized.startsWith(`${AGENTS_ROOT_DIR}/`) ||
      normalized.startsWith('.git/') ||
      normalized.startsWith('node_modules/')
    ) {
      continue;
    }

    const lower = normalized.toLowerCase();
    if (lower === cleanTarget || lower.endsWith(`/${cleanTarget}`)) {
      matches.push(normalized);
    }
  }

  return matches.sort();
}

export async function resolveSmart404Route(params: {
  readonly sandbox: FileSandboxTool;
  readonly defaultTargetRole: string;
  readonly assetPaths: readonly string[];
  readonly previousTargetRole?: string;
  readonly availableNodeIds: readonly string[];
}): Promise<Smart404RouteResolution> {
  const { sandbox, defaultTargetRole, assetPaths, previousTargetRole, availableNodeIds } = params;

  if (assetPaths.length === 0) {
    return {
      targetRole: defaultTargetRole,
      existingAssetPaths: [],
    };
  }

  const foundSet = new Set<string>();
  for (const asset of assetPaths) {
    const matches = await findMissingAssetMatchesInWorkspace(sandbox, asset);
    for (const match of matches) {
      foundSet.add(match);
    }
  }

  const existingAssetPaths = Array.from(foundSet).sort();

  // If the 404 asset exists elsewhere in workspace (e.g. src/index.js or public/index.js)
  // AND frontend_dev already attempted a fix and hit the exact same 404, re-route to backend_dev.
  if (
    existingAssetPaths.length > 0 &&
    previousTargetRole === 'frontend_dev' &&
    availableNodeIds.includes('backend_dev')
  ) {
    return {
      targetRole: 'backend_dev',
      reroutedFrom: 'frontend_dev',
      rerouteReason: `Asset(s) [${assetPaths.join(', ')}] exist on disk at [${existingAssetPaths.join(', ')}], but returned HTTP 404 after frontend_dev retry. Re-routing to backend_dev to align static file serving.`,
      existingAssetPaths,
    };
  }

  // If asset does not exist anywhere in workspace, keep/route to frontend_dev (fix/remove tag or create file).
  const targetRole =
    existingAssetPaths.length === 0 && availableNodeIds.includes('frontend_dev')
      ? 'frontend_dev'
      : defaultTargetRole;

  return {
    targetRole,
    existingAssetPaths,
  };
}

export async function collectOffendingFileExcerpts(
  sandbox: FileSandboxTool,
  diagnostics: readonly ParsedDiagnostic[],
  extraTerms: readonly string[],
): Promise<OffendingFileExcerpt[]> {
  const excerpts: OffendingFileExcerpt[] = [];
  const seenFileRanges = new Set<string>();
  let totalChars = 0;

  const tryAddExcerpt = async (
    filePath: string,
    line: number,
    matchedTerm: string,
  ): Promise<void> => {
    if (excerpts.length >= MAX_EXCERPT_BLOCKS || totalChars >= MAX_TOTAL_EXCERPT_CHARS) {
      return;
    }

    const startLine = Math.max(1, line - EXCERPT_RADIUS_LINES);
    const endLine = line + EXCERPT_RADIUS_LINES;
    const key = `${filePath}:${startLine}-${endLine}`;
    if (seenFileRanges.has(key)) {
      return;
    }

    try {
      if (!(await sandbox.exists(filePath))) {
        return;
      }
      const range = await readFileRangeInSandbox(sandbox, {
        path: filePath,
        startLine,
        endLine,
      });
      const clipped =
        range.content.length > MAX_EXCERPT_CHARS
          ? `${range.content.slice(0, MAX_EXCERPT_CHARS - 3).trimEnd()}...`
          : range.content;
      if (totalChars + clipped.length > MAX_TOTAL_EXCERPT_CHARS && excerpts.length > 0) {
        return;
      }
      seenFileRanges.add(key);
      excerpts.push({
        file: filePath,
        matchedTerm,
        line,
        excerpt: clipped,
      });
      totalChars += clipped.length;
    } catch {
      // Skip unreadable file excerpt safely
    }
  };

  // 1. Direct diagnostic file + line references first
  for (const diag of diagnostics) {
    if (diag.file !== undefined) {
      await tryAddExcerpt(diag.file, diag.line ?? 1, diag.assetPath ?? diag.symbol ?? diag.file);
    }
  }

  // 2. Search workspace HTML/code files referencing missing assets or failing symbols
  const searchTerms = Array.from(
    new Set(
      [
        ...diagnostics.map((d) => d.assetPath).filter((v): v is string => v !== undefined),
        ...extraTerms,
      ]
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !t.includes(' ')),
    ),
  );

  if (searchTerms.length === 0 || excerpts.length >= MAX_EXCERPT_BLOCKS) {
    return excerpts;
  }

  const candidateFiles = (await sandbox.listFiles())
    .filter(isSearchableWorkspaceFile)
    .sort((a, b) => excerptPriority(a) - excerptPriority(b));

  for (const relPath of candidateFiles) {
    if (excerpts.length >= MAX_EXCERPT_BLOCKS || totalChars >= MAX_TOTAL_EXCERPT_CHARS) {
      break;
    }

    let content: string;
    try {
      content = await sandbox.readFile(relPath);
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (const term of searchTerms) {
      const termLower = term.toLowerCase();
      const baseTermLower = path.posix.basename(termLower);
      const matchedIdx = lines.findIndex((lineText) => {
        const lowerLine = lineText.toLowerCase();
        return (
          lowerLine.includes(termLower) ||
          (baseTermLower.length >= 3 && lowerLine.includes(baseTermLower))
        );
      });
      if (matchedIdx !== -1) {
        await tryAddExcerpt(relPath, matchedIdx + 1, term);
        break;
      }
    }
  }

  return excerpts;
}

export function buildFocusedRetryPrompt(params: {
  readonly sourceRole: string;
  readonly targetRole: string;
  readonly sameErrorCount: number;
  readonly errorCategory: ErrorCategory;
  readonly blockingErrors: readonly string[];
  readonly previousFixSummary?: string;
  readonly rerouteReason?: string;
  readonly existingAssetPaths: readonly string[];
  readonly offendingExcerpts: readonly OffendingFileExcerpt[];
}): string {
  const {
    sourceRole,
    targetRole,
    sameErrorCount,
    errorCategory,
    blockingErrors,
    previousFixSummary,
    rerouteReason,
    existingAssetPaths,
    offendingExcerpts,
  } = params;

  const sections: string[] = [];
  const primaryError = blockingErrors[0] ?? 'Verification failure';

  if (sameErrorCount >= 2) {
    const prevSummaryText =
      previousFixSummary !== undefined && previousFixSummary.trim().length > 0
        ? previousFixSummary.trim()
        : 'no effective fix recorded';
    sections.push(
      `## REPEAT FAILURE WARNING (Attempt ${sameErrorCount})`,
      `Your previous change ("${prevSummaryText}") did NOT resolve "${primaryError}".`,
      'STOP repeating the same approach. Take a different approach, verify the exact missing file / broken tag / static route, and apply changes via `patch_file` or `write_file` directly on the offending file.',
      '',
    );
  }

  sections.push(
    `## FOCUSED RETRY MODE (${sourceRole} -> ${targetRole} | Category: \`${errorCategory}\`)`,
    'Fix ONLY these blocking errors. Do NOT touch unrelated styling, typography, colors, or layout unless explicitly listed below.',
    '',
    '### Blocking Error(s)',
    ...blockingErrors.map((err) => `- ${err}`),
  );

  if (rerouteReason !== undefined) {
    sections.push('', '### Smart 404 Re-Routing Note', rerouteReason);
  } else if (errorCategory === 'missing_asset' && existingAssetPaths.length === 0) {
    sections.push(
      '',
      '### Missing Local Asset Resolution Hint',
      'The failing local asset does NOT exist anywhere in the workspace. Either remove/fix the broken `<script src>` / `<link href>` / `<img src>` tag in the HTML file, OR create the missing client file directly.',
    );
  }

  if (offendingExcerpts.length > 0) {
    sections.push('', '### Offending Workspace File Excerpts (±6 lines)');
    for (const item of offendingExcerpts) {
      sections.push(
        `- \`${item.file}:${item.line}\` (matched \`${item.matchedTerm}\`):`,
        '```',
        item.excerpt,
        '```',
      );
    }
  }

  return sections.join('\n').trim();
}

function collectDiagnosticMessages(
  errorSummary: string,
  diagnostics: readonly ParsedDiagnostic[],
): string[] {
  const messages = diagnostics.map((diag) => {
    const loc =
      diag.file !== undefined
        ? diag.line !== undefined
          ? `${diag.file}:${diag.line}`
          : diag.file
        : undefined;
    return loc !== undefined ? `[${diag.category}] ${loc}: ${diag.message}` : diag.message;
  });
  if (messages.length > 0) {
    return messages;
  }
  return [errorSummary.trim() || 'Unspecified blocking verification failure.'];
}

export class RetryLoopGuard {
  private readonly historyBySignature = new Map<string, RetryAttemptRecord>();

  public async evaluateRetry(input: EvaluateRetryInput): Promise<RetryLoopDecision> {
    let diagnostics = input.smartDiagnostics ? [...input.smartDiagnostics] : [];
    const combinedRaw = [input.errorSummary, input.rawDiagnostics ?? ''].filter(Boolean).join('\n');

    const failedStage =
      input.sourceRole === 'visual_reviewer'
        ? 'visual'
        : input.sourceRole === 'qa_engineer'
          ? 'dev_server'
          : 'build';

    if (diagnostics.length === 0 && combinedRaw.trim().length > 0) {
      const parsed = await parseSmartErrors({
        rawOutput: combinedRaw,
        workspaceDir: input.sandbox.projectRoot,
        sandbox: input.sandbox,
        failedStage,
      });
      diagnostics = [...parsed.diagnostics];
    }

    const errorCategory: ErrorCategory = diagnostics[0]?.category ?? 'unknown';
    const blockingErrors = collectDiagnosticMessages(input.errorSummary, diagnostics);
    const assetPaths = Array.from(
      new Set(
        diagnostics
          .map((d) => d.assetPath)
          .filter((value): value is string => value !== undefined && value.length > 0),
      ),
    );

    const signature = computeBlockingErrorSignature(input.errorSummary, diagnostics);
    const prevRecord = this.historyBySignature.get(signature);
    const sameErrorCount = (prevRecord?.attemptCount ?? 0) + 1;

    const routeResolution = await resolveSmart404Route({
      sandbox: input.sandbox,
      defaultTargetRole: input.defaultTargetRole,
      assetPaths,
      ...(prevRecord !== undefined ? { previousTargetRole: prevRecord.targetRole } : {}),
      availableNodeIds: input.availableNodeIds,
    });

    const extraSearchTerms = [
      ...assetPaths,
      ...diagnostics
        .map((d) => d.symbol)
        .filter((s): s is string => s !== undefined && !s.startsWith('GET ') && !s.startsWith('POST ')),
    ];
    const offendingExcerpts = await collectOffendingFileExcerpts(
      input.sandbox,
      diagnostics,
      extraSearchTerms,
    );

    const skillPolicy = shouldSuppressGeneralSkills(errorCategory, combinedRaw);
    const shouldEscalateModel = sameErrorCount >= 2;

    const focusedRetryPrompt = buildFocusedRetryPrompt({
      sourceRole: input.sourceRole,
      targetRole: routeResolution.targetRole,
      sameErrorCount,
      errorCategory,
      blockingErrors,
      ...(prevRecord?.previousFixSummary !== undefined
        ? { previousFixSummary: prevRecord.previousFixSummary }
        : {}),
      ...(routeResolution.rerouteReason !== undefined
        ? { rerouteReason: routeResolution.rerouteReason }
        : {}),
      existingAssetPaths: routeResolution.existingAssetPaths,
      offendingExcerpts,
    });

    this.historyBySignature.set(signature, {
      signature,
      attemptCount: sameErrorCount,
      targetRole: routeResolution.targetRole,
      ...(prevRecord?.previousFixSummary !== undefined
        ? { previousFixSummary: prevRecord.previousFixSummary }
        : {}),
      errorCategory,
      blockingErrors,
      assetPaths,
    });

    return {
      signature,
      sameErrorCount,
      errorCategory,
      blockingErrors,
      assetPaths,
      targetRole: routeResolution.targetRole,
      ...(routeResolution.reroutedFrom !== undefined
        ? { reroutedFrom: routeResolution.reroutedFrom }
        : {}),
      ...(routeResolution.rerouteReason !== undefined
        ? { rerouteReason: routeResolution.rerouteReason }
        : {}),
      existingAssetPaths: routeResolution.existingAssetPaths,
      suppressGeneralSkills: skillPolicy.suppressGeneralSkills,
      allowLayoutStyleSkills: skillPolicy.allowLayoutStyleSkills,
      shouldEscalateModel,
      offendingExcerpts,
      focusedRetryPrompt,
    };
  }

  public recordAttemptSummary(signature: string, summary: string): void {
    const existing = this.historyBySignature.get(signature);
    if (existing === undefined) {
      return;
    }
    this.historyBySignature.set(signature, {
      ...existing,
      previousFixSummary: summary.trim().slice(0, 220),
    });
  }

  public getAttemptHistory(signature: string): RetryAttemptRecord | undefined {
    return this.historyBySignature.get(signature);
  }
}
