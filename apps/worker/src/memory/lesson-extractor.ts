import { extractTriggerKeywords } from '../skills/stack-detector.js';
import type { SelfCheckIssue } from '../verification/dev-self-check.js';
import type { LayoutAuditViolation } from '../verification/layout-audit-evaluator.js';
import type { ParsedDiagnostic } from '../verification/smart-error-parser.js';
import type {
  LessonCategory,
  LessonDraft,
  LessonExtractionInput,
} from './memory-types.js';

const MAX_RULE_CHARS = 180;
const MAX_LESSONS_PER_EXTRACTION = 4;

/**
 * Strips Windows/POSIX absolute paths, stack trace noise, and excessive whitespace
 * so persisted lessons never leak local machine paths and stay crisp <= 180 chars.
 */
export function sanitizeLessonRule(rawRule: string): string {
  const cleaned = rawRule
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s"'`<>)\]]*)?/gi, '')
    .replace(/\b(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d+\b/gi, '')
    .replace(/[A-Za-z]:\\[^\s"'`)\]]+/g, '<path>')
    .replace(/\/(?:Users|home|var|tmp|mnt|opt|etc)\/[^\s"'`)\]]+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= MAX_RULE_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_RULE_CHARS - 3).trimEnd()}...`;
}

const GENERIC_STOPWORDS = new Set<string>([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'onto', 'only',
  'must', 'always', 'never', 'avoid', 'prevent', 'recurring', 'runtime', 'failure',
  'error', 'verify', 'inputs', 'state', 'handling', 'before', 'after', 'handoff',
  'path', 'at', 'in', 'on', 'to', 'of', 'by', 'as', 'is', 'are', 'was', 'be',
  'failed', 'blocking', 'blocked', 'detected', 'check', 'all', 'not', 'using',
]);

function generalizeErrorSummary(rawErrorText: string): {
  readonly normalizedErrorType: string;
  readonly summary: string;
  readonly meaningfulTokens: readonly string[];
} | null {
  const withoutNoise = rawErrorText
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s"'`<>)\]]*)?/gi, ' ')
    .replace(/\b(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d+\b/gi, ' ')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, ' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/[A-Za-z]:\\[^\s"'`)\]]+/g, ' ')
    .replace(/\/(?:Users|home|var|tmp|mnt|opt|etc)\/[^\s"'`)\]]+/g, ' ')
    .replace(/:\d+(?::\d+)?\b/g, ' ');

  const candidateLines = withoutNoise
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*[-*]\s*/, '')
        .replace(/\s+at\s+(?:<path>|[^\s]+)?\s*$/i, '')
        .replace(/\s+(?:from|at|in)\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(
      (line) =>
        line.length >= 12 &&
        !/^at\s+/i.test(line) &&
        !/^\(node:\d+\)/i.test(line) &&
        !/^node\.js v\d+/i.test(line),
    );

  if (candidateLines.length === 0) {
    return null;
  }

  const prioritizedLine =
    candidateLines.find((line) =>
      /\b(?:RangeError|TypeError|ReferenceError|SyntaxError|URIError|EvalError|AggregateError|ERR_[A-Z0-9_]+|HTTP\s*5\d{2}|CORS|JSON\.parse|EADDRINUSE|ECONNREFUSED|ENOENT|EPERM|[A-Z][a-z]+Error:)\b/i.test(
        line,
      ),
    ) ?? candidateLines[0]!;

  const typeMatch =
    /\b(RangeError|TypeError|ReferenceError|SyntaxError|URIError|EvalError|AggregateError|ERR_[A-Z0-9_]+|HTTP\s*5\d{2}|CORS|JSON\.parse|EADDRINUSE|ECONNREFUSED|ENOENT|EPERM)\b/i.exec(
      prioritizedLine,
    ) ?? /\b([A-Z][A-Za-z0-9]+Error)\b/.exec(prioritizedLine);

  const normalizedErrorType =
    typeMatch?.[1] !== undefined
      ? typeMatch[1].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
      : 'runtime';

  const summary = prioritizedLine
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/[.:\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (summary.length < 12) {
    return null;
  }

  const typeParts = new Set(normalizedErrorType.split('_').filter(Boolean));
  const meaningfulTokens = summary
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(
      (token) =>
        token.length >= 3 &&
        !GENERIC_STOPWORDS.has(token) &&
        !typeParts.has(token) &&
        !/^\d+$/.test(token),
    )
    .slice(0, 4);

  return {
    normalizedErrorType,
    summary,
    meaningfulTokens,
  };
}

/**
 * Deterministic 0-LLM fallback extractor for previously unseen runtime/build errors.
 * Produces a stable `generic:<errorType>:<top4Tokens>` fingerprint and <= 180-char rule without leaking paths/ports.
 */
export function extractGenericUnknownErrorLesson(params: {
  readonly roleKey: string;
  readonly rawErrorText: string;
  readonly stackTags?: readonly string[];
  readonly retrySourceRole?: string;
}): LessonDraft | null {
  const generalized = generalizeErrorSummary(params.rawErrorText);
  if (generalized === null) {
    return null;
  }

  const prefix = 'Avoid recurring runtime failure: ';
  const suffix = '. Verify inputs, state, and error handling before handoff.';
  const maxSummaryLen = MAX_RULE_CHARS - prefix.length - suffix.length;
  const clippedSummary =
    generalized.summary.length <= maxSummaryLen
      ? generalized.summary
      : `${generalized.summary.slice(0, Math.max(12, maxSummaryLen - 3)).trimEnd()}...`;
  const rule = sanitizeLessonRule(`${prefix}${clippedSummary}${suffix}`);

  const tokenSuffix =
    generalized.meaningfulTokens.length > 0
      ? generalized.meaningfulTokens.join('_')
      : 'general';
  const fingerprint = `generic:${generalized.normalizedErrorType}:${tokenSuffix}`;
  const keywords = extractTriggerKeywords(
    [
      generalized.normalizedErrorType,
      ...generalized.meaningfulTokens,
      ...(params.retrySourceRole !== undefined ? [params.retrySourceRole] : []),
    ],
    16,
  );

  return {
    roleKey: params.roleKey,
    category: 'runtime',
    rule,
    fingerprint,
    stackTags: params.stackTags ?? [],
    keywords,
  };
}

function createMissingAssetDraft(
  roleKey: string,
  stackTags: readonly string[],
  extraKeywords: readonly string[] = [],
): LessonDraft {
  const isBackendOwner = roleKey.trim().toLowerCase() === 'backend_dev';
  const rule = isBackendOwner
    ? 'Ensure static file routes in the server serve all referenced local assets without returning HTTP 404.'
    : 'Verify every local <script src> and <link href> in HTML matches an existing file; never reference missing assets that cause HTTP 404.';

  return createDraft({
    roleKey,
    category: 'missing_asset',
    rule,
    stackTags,
    extraKeywords: ['404', 'asset', 'html', 'script', 'link', ...extraKeywords],
  });
}

function buildFingerprint(category: LessonCategory, rule: string): string {
  const normalized = rule
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/\d+px/g, '#px')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${category}:${normalized}`;
}

function createDraft(params: {
  readonly roleKey: string;
  readonly category: LessonCategory;
  readonly rule: string;
  readonly stackTags: readonly string[];
  readonly extraKeywords?: readonly string[];
}): LessonDraft {
  const rule = sanitizeLessonRule(params.rule);
  const keywords = extractTriggerKeywords([rule, ...(params.extraKeywords ?? [])], 16);
  return {
    roleKey: params.roleKey,
    category: params.category,
    rule,
    fingerprint: buildFingerprint(params.category, rule),
    stackTags: params.stackTags,
    keywords,
  };
}

function extractFromSelfCheckIssue(
  roleKey: string,
  issue: SelfCheckIssue,
  stackTags: readonly string[],
): LessonDraft {
  const safeFile = issue.file.replace(/\\/g, '/').split('/').slice(-2).join('/');

  if (issue.category === 'export') {
    const symbolMatch =
      /(?:export|symbol)\s+["']?([A-Za-z_$][\w$]*)["']?/i.exec(issue.message) ??
      /["']([A-Za-z_$][\w$]*)["']/.exec(issue.message);
    const symbol = symbolMatch?.[1];
    const rule =
      symbol !== undefined
        ? `Always export '${symbol}' from '${safeFile}' to satisfy imports and API_CONTRACT.json.`
        : `Verify all named exports in '${safeFile}' match importing modules and API_CONTRACT.json.`;
    return createDraft({
      roleKey,
      category: 'export',
      rule,
      stackTags,
      extraKeywords: [safeFile, symbol ?? 'export', 'contract'],
    });
  }

  if (issue.category === 'missing_asset') {
    return createMissingAssetDraft(roleKey, stackTags, [safeFile]);
  }

  if (issue.category === 'dom_sync') {
    const isNullChain = /unguarded|cannot\s+set\s+properties\s+of\s+null|onsubmit|innerhtml|addEventListener/i.test(
      issue.message,
    );
    const rule = isNullChain
      ? `Guard DOM lookups with null checks (if (el) or ?.) before mutating .onsubmit/.innerHTML in '${safeFile}'.`
      : `Keep HTML id="..." attributes and JS getElementById/querySelector selectors synchronized between index.html and '${safeFile}'.`;
    return createDraft({
      roleKey,
      category: 'dom_sync',
      rule,
      stackTags,
      extraKeywords: [safeFile, 'dom', 'selector', 'null'],
    });
  }

  if (issue.category === 'css') {
    return createDraft({
      roleKey,
      category: 'layout',
      rule: `Keep linked stylesheet '${safeFile}' intact (>= 40 chars); never overwrite or wipe CSS rules.`,
      stackTags,
      extraKeywords: [safeFile, 'css', 'styles'],
    });
  }

  if (issue.category === 'build_script') {
    return createDraft({
      roleKey,
      category: 'build',
      rule: `Keep package.json "build" script finite and non-blocking (never start a persistent server or watcher in build).`,
      stackTags,
      extraKeywords: ['package', 'build', 'script', 'non-blocking'],
    });
  }

  if (issue.category === 'import') {
    const rule = `Verify relative import paths, file extensions (.mjs/.js), and declared files referenced by '${safeFile}' before handoff.`;
    return createDraft({
      roleKey,
      category: 'import',
      rule,
      stackTags,
      extraKeywords: [safeFile, 'import', 'esm'],
    });
  }

  if (issue.category === 'json') {
    const rule =
      safeFile.toLowerCase() === 'package.json'
        ? `Keep package.json valid JSON and ensure every script target file exists inside the workspace.`
        : `Validate JSON syntax in '${safeFile}' (no trailing commas or truncated braces) before handoff.`;
    return createDraft({
      roleKey,
      category: 'build',
      rule,
      stackTags,
      extraKeywords: [safeFile, 'json', 'package'],
    });
  }

  if (issue.category === 'syntax') {
    const rule = `Run clean JavaScript/ESM syntax without unclosed brackets or invalid tokens in '${safeFile}'.`;
    return createDraft({
      roleKey,
      category: 'syntax',
      rule,
      stackTags,
      extraKeywords: [safeFile, 'syntax'],
    });
  }

  const rule = `Ensure TypeScript types and module signatures compile cleanly in '${safeFile}'.`;
  return createDraft({
    roleKey,
    category: 'build',
    rule,
    stackTags,
    extraKeywords: [safeFile, 'typescript', 'typecheck'],
  });
}

function extractFromLayoutViolation(
  roleKey: string,
  violation: LayoutAuditViolation,
  stackTags: readonly string[],
): LessonDraft {
  if (violation.category === 'typography') {
    const rule = `Enforce explicit desktop (1440px) and mobile (390px) @media heading font-sizes matching DESIGN_TOKENS.json within ±2px.`;
    return createDraft({
      roleKey,
      category: 'typography',
      rule,
      stackTags,
      extraKeywords: ['390px', '1440px', 'font', 'typography', 'media', violation.selector ?? 'h1'],
    });
  }

  if (violation.category === 'overflow') {
    const rule = `Prevent horizontal overflow at ${violation.viewport}px using box-sizing: border-box, max-width: 100%, and responsive wrapping.`;
    return createDraft({
      roleKey,
      category: 'layout',
      rule,
      stackTags,
      extraKeywords: ['overflow', `${violation.viewport}px`, 'responsive', 'css'],
    });
  }

  if (violation.category === 'centering') {
    const rule = `Keep primary heading and main container centered horizontally (margin-inline: auto / text-align: center) when DESIGN_TOKENS.json sets centered=true.`;
    return createDraft({
      roleKey,
      category: 'layout',
      rule,
      stackTags,
      extraKeywords: ['centered', 'layout', 'css', `${violation.viewport}px`],
    });
  }

  if (violation.category === 'overlap' || violation.category === 'clipping') {
    const rule = `Avoid overlapping sibling buttons/headings or off-screen clipped controls at ${violation.viewport}px by adding flex/grid gap and wrapping.`;
    return createDraft({
      roleKey,
      category: 'layout',
      rule,
      stackTags,
      extraKeywords: ['overlap', 'clipping', `${violation.viewport}px`, 'button'],
    });
  }

  if (violation.category === 'contrast') {
    const rule = `Ensure clear foreground-to-background contrast on body and headings so text never blends into the background.`;
    return createDraft({
      roleKey,
      category: 'typography',
      rule,
      stackTags,
      extraKeywords: ['contrast', 'color', 'css'],
    });
  }

  if (
    violation.category === 'runtime' &&
    /(?:HTTP\s*404|failed to load resource.*404|broken local asset|127\.0\.0\.1:\d+\/)/i.test(
      violation.message,
    )
  ) {
    return createMissingAssetDraft(roleKey, stackTags);
  }

  const rule = `Ensure the initial page renders visible content with zero browser console/page errors or broken local assets.`;
  return createDraft({
    roleKey,
    category: 'qa',
    rule,
    stackTags,
    extraKeywords: ['runtime', 'blank', 'console'],
  });
}

function isMissingLocalAssetText(rawText: string): boolean {
  const unwrapped = rawText.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  if (/Broken local asset reference/i.test(unwrapped)) {
    return true;
  }
  const has404 =
    /(?:HTTP\s*404|status(?:\s+of)?\s+404|Failed to load resource.*404|\b404\b)/i.test(unwrapped);
  if (!has404) {
    return false;
  }
  // Ignore /api/* contract failures (owned by API pattern), focus on local asset 404s
  const hasLocalNonApiUrl =
    /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(?::\d+)?\/(?!api(?:\/|\b|\?))[^\s"'`<>)\]]+/i.test(
      unwrapped,
    );
  const hasStaticExtRef = /\.(?:js|mjs|css|png|jpg|jpeg|webp|svg|ico|woff2?)(?:[?#\s"'`<>)\]]|$)/i.test(
    unwrapped,
  );
  return hasLocalNonApiUrl || hasStaticExtRef;
}

function extractFromRetryFeedback(
  roleKey: string,
  feedback: string,
  retrySourceRole: string | undefined,
  stackTags: readonly string[],
  allowGenericFallback = true,
): LessonDraft[] {
  const text = feedback.trim();
  if (text.length === 0) {
    return [];
  }

  const lower = text.toLowerCase();
  const drafts: LessonDraft[] = [];

  // 0. Missing local static asset / HTTP 404 pattern (must run BEFORE API HTTP 4xx rule)
  const matchedMissingAsset = isMissingLocalAssetText(text);
  if (matchedMissingAsset) {
    drafts.push(createMissingAssetDraft(roleKey, stackTags));
  }

  // 1. Export mismatch pattern
  const exportMatch =
    /(?:missing\s+(?:required\s+)?export|does\s+not\s+export|named\s+export)\s+["'`]?([A-Za-z_$][\w$]*)["'`]?/i.exec(
      text,
    );
  if (exportMatch !== null && exportMatch[1] !== undefined) {
    drafts.push(
      createDraft({
        roleKey,
        category: 'export',
        rule: `Always export '${exportMatch[1]}' from the server/module entry to satisfy API_CONTRACT.json and tests.`,
        stackTags,
        extraKeywords: [exportMatch[1], 'export', 'contract'],
      }),
    );
  }

  // 2. Typography / font-size mismatch pattern
  if (/(?:font-size|typography|heading|72px|48px)/i.test(text)) {
    drafts.push(
      createDraft({
        roleKey,
        category: 'typography',
        rule: `Enforce explicit desktop (1440px) and mobile (390px) @media heading font-sizes matching DESIGN_TOKENS.json.`,
        stackTags,
        extraKeywords: ['typography', 'font', '390px', '1440px', 'media'],
      }),
    );
  }

  // 3. Horizontal overflow / overlap / centering pattern
  if (/(?:horizontal\s+overflow|scrollwidth|overlap|clipped|off-center|centering)/i.test(text)) {
    drafts.push(
      createDraft({
        roleKey,
        category: 'layout',
        rule: `Avoid horizontal overflow, clipped controls, and overlapping elements at 390px; keep main layout centered per DESIGN_TOKENS.json.`,
        stackTags,
        extraKeywords: ['overflow', 'layout', '390px', 'centered', 'overlap'],
      }),
    );
  }

  // 4. API Contract / HTTP endpoint status or keys failure (skip if error was exclusively local static asset 404)
  if (
    (!matchedMissingAsset || /\/api\//i.test(text)) &&
    /(?:api\s+contract|\/api\/|http\s+[45]\d\d|missing\s+key|expected\s+status)/i.test(text)
  ) {
    drafts.push(
      createDraft({
        roleKey,
        category: 'api',
        rule: `Verify all API_CONTRACT.json endpoints (including GET / and GET /api/health) return expected HTTP status codes and JSON keys.`,
        stackTags,
        extraKeywords: ['api', 'endpoint', 'health', 'contract'],
      }),
    );
  }

  // 5. Build / package.json / test script failure
  if (/(?:package\.json|build\s+failed|test\s+failed|scripts\.build|blocking\s+"build"\s+script|exit\s+[1-9])/i.test(lower)) {
    const isBlockingBuild = /(?:blocking\s+"build"\s+script|scripts\.build.*(?:server|watcher))/i.test(lower);
    drafts.push(
      createDraft({
        roleKey,
        category: 'build',
        rule: isBlockingBuild
          ? `Keep package.json "build" script finite and non-blocking; move server startup commands to "scripts.start".`
          : `Keep package.json build/test/start scripts aligned with real cross-platform files and verify tests pass on ephemeral port 0.`,
        stackTags,
        extraKeywords: ['package', 'build', 'test', 'scripts'],
      }),
    );
  }

  // 6. DOM sync / unguarded null-chain TypeError pattern
  if (
    /(?:cannot\s+set\s+properties\s+of\s+null|cannot\s+read\s+properties\s+of\s+null|dom_sync|dom\s+selector|getelementbyid.*null|queryselector.*null)/i.test(
      text,
    )
  ) {
    drafts.push(
      createDraft({
        roleKey,
        category: 'dom_sync',
        rule: `Guard DOM lookups with null checks (if (el) or ?.) and synchronize all HTML id attributes with JS selectors.`,
        stackTags,
        extraKeywords: ['dom', 'selector', 'null', 'getelementbyid'],
      }),
    );
  }

  // 7. Generic unknown-error deterministic fallback if none of the specific patterns matched
  if (drafts.length === 0 && allowGenericFallback) {
    const genericDraft = extractGenericUnknownErrorLesson({
      roleKey,
      rawErrorText: text,
      stackTags,
      ...(retrySourceRole !== undefined ? { retrySourceRole } : {}),
    });
    if (genericDraft !== null) {
      drafts.push(genericDraft);
    } else {
      const sourceLabel = retrySourceRole ?? 'verification';
      const compactSnippet = sanitizeLessonRule(text.split(/\r?\n/)[0] ?? text).slice(0, 110);
      drafts.push(
        createDraft({
          roleKey,
          category: sourceLabel === 'visual_reviewer' ? 'layout' : 'qa',
          rule: `Prevent ${sourceLabel} failure: ${compactSnippet}`,
          stackTags,
          extraKeywords: [sourceLabel, 'retry'],
        }),
      );
    }
  }

  return drafts;
}

function extractFromSmartDiagnostic(
  roleKey: string,
  diag: ParsedDiagnostic,
  stackTags: readonly string[],
): LessonDraft {
  const safeFile = diag.file ?? 'workspace';
  if (diag.category === 'missing_asset') {
    return createMissingAssetDraft(
      roleKey,
      stackTags,
      diag.assetPath !== undefined ? [diag.assetPath, safeFile] : [safeFile],
    );
  }
  if (diag.category === 'missing_export') {
    const sym = diag.symbol ?? 'required symbol';
    return createDraft({
      roleKey,
      category: 'export',
      rule: `Always export '${sym}' from '${safeFile}' to satisfy imports and API_CONTRACT.json.`,
      stackTags,
      extraKeywords: [sym, safeFile, 'export', 'contract'],
    });
  }
  if (diag.category === 'missing_module') {
    return createDraft({
      roleKey,
      category: 'import',
      rule: `Verify module '${diag.symbol ?? safeFile}' exists (use only Node built-ins or existing workspace files) in '${safeFile}'.`,
      stackTags,
      extraKeywords: [diag.symbol ?? '', safeFile, 'import'],
    });
  }
  if (diag.category === 'http_endpoint') {
    return createDraft({
      roleKey,
      category: 'api',
      rule: `Ensure endpoint '${diag.symbol ?? '/api/*'}' returns the exact HTTP status and JSON keys declared in API_CONTRACT.json.`,
      stackTags,
      extraKeywords: ['api', 'endpoint', 'contract'],
    });
  }
  if (diag.category === 'css_or_dom') {
    const isDomNull = /cannot\s+(?:set|read)\s+properties\s+of\s+null|dom\s+selector|getelementbyid|queryselector/i.test(
      diag.message,
    );
    if (isDomNull) {
      return createDraft({
        roleKey,
        category: 'dom_sync',
        rule: `Guard DOM lookups with null checks (if (el) or ?.) and synchronize HTML ids with JS selectors in '${safeFile}'.`,
        stackTags,
        extraKeywords: [safeFile, 'dom', 'null', 'selector'],
      });
    }
    return createDraft({
      roleKey,
      category: 'layout',
      rule: `Verify responsive CSS layout, heading font sizes, and overflow rules at 1440px and 390px per DESIGN_TOKENS.json.`,
      stackTags,
      extraKeywords: ['css', 'layout', '390px', '1440px'],
    });
  }
  if (diag.category === 'runtime' || diag.category === 'unknown') {
    const genericDraft = extractGenericUnknownErrorLesson({
      roleKey,
      rawErrorText: diag.message,
      stackTags,
    });
    if (genericDraft !== null) {
      return genericDraft;
    }
  }
  const mappedCategory: LessonCategory =
    diag.category === 'syntax'
      ? 'syntax'
      : diag.category === 'type_error' || diag.category === 'build_script'
        ? 'build'
        : 'qa';
  return createDraft({
    roleKey,
    category: mappedCategory,
    rule: `Prevent ${diag.category} in '${safeFile}': ${diag.message.slice(0, 110)}`,
    stackTags,
    extraKeywords: [safeFile, diag.category],
  });
}

/**
 * Deterministic 0-LLM lesson extractor that converts resolved Self-Check issues,
 * Layout Audit violations, Smart Diagnostics, and QA/Visual retry feedback into crisp actionable rules (<= 180 chars).
 */
export function extractLessonsDeterministically(input: LessonExtractionInput): LessonDraft[] {
  const stackTags = input.stackTags ?? [];
  const rawDrafts: LessonDraft[] = [];

  if (input.selfCheckIssues !== undefined) {
    for (const issue of input.selfCheckIssues) {
      rawDrafts.push(extractFromSelfCheckIssue(input.roleKey, issue, stackTags));
    }
  }

  if (input.smartDiagnostics !== undefined) {
    for (const diag of input.smartDiagnostics) {
      rawDrafts.push(extractFromSmartDiagnostic(input.roleKey, diag, stackTags));
    }
  }

  if (input.layoutViolations !== undefined) {
    for (const violation of input.layoutViolations) {
      if (violation.severity === 'error') {
        rawDrafts.push(extractFromLayoutViolation(input.roleKey, violation, stackTags));
      }
    }
  }

  if (input.retryFeedback !== undefined && input.retryFeedback.trim().length > 0) {
    rawDrafts.push(
      ...extractFromRetryFeedback(
        input.roleKey,
        input.retryFeedback,
        input.retrySourceRole,
        stackTags,
        rawDrafts.length === 0,
      ),
    );
  }

  // Deduplicate within this batch by fingerprint and cap batch size
  const seen = new Set<string>();
  const unique: LessonDraft[] = [];
  for (const draft of rawDrafts) {
    if (seen.has(draft.fingerprint)) {
      continue;
    }
    seen.add(draft.fingerprint);
    unique.push(draft);
    if (unique.length >= MAX_LESSONS_PER_EXTRACTION) {
      break;
    }
  }

  return unique;
}
