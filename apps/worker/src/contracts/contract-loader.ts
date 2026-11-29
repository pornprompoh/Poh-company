import type { FileSandboxTool } from '../tools/file-sandbox.tool.js';
import {
  resolveArtifactReadRelativePath,
  resolveArtifactWriteRelativePath,
} from '../workspace/artifact-paths.js';
import {
  API_CONTRACT_FILENAME,
  DESIGN_TOKENS_FILENAME,
  serializeApiContract,
  serializeDesignTokens,
  validateAndNormalizeApiContract,
  validateAndNormalizeDesignTokens,
  type ApiContract,
  type ApiContractEndpoint,
  type ApiContractHttpMethod,
  type DesignTokensContract,
} from './contract-schemas.js';

export const DEFAULT_CONTRACT_CONTEXT_MAX_CHARS = 2_000;

export async function loadApiContract(sandbox: FileSandboxTool): Promise<ApiContract | null> {
  const readPath = await resolveArtifactReadRelativePath(sandbox.projectRoot, API_CONTRACT_FILENAME);
  if (!(await sandbox.exists(readPath))) {
    return null;
  }
  try {
    await sandbox.resolveSafePath(readPath);
    const raw = await sandbox.readFile(readPath);
    const parsed: unknown = JSON.parse(raw);
    return validateAndNormalizeApiContract(parsed);
  } catch {
    return null;
  }
}

export async function saveApiContract(
  sandbox: FileSandboxTool,
  contract: ApiContract,
): Promise<void> {
  const writePath = resolveArtifactWriteRelativePath(API_CONTRACT_FILENAME);
  await sandbox.resolveSafePath(writePath);
  await sandbox.writeFile(writePath, serializeApiContract(contract));
}

export async function loadDesignTokens(
  sandbox: FileSandboxTool,
): Promise<DesignTokensContract | null> {
  const readPath = await resolveArtifactReadRelativePath(
    sandbox.projectRoot,
    DESIGN_TOKENS_FILENAME,
  );
  if (!(await sandbox.exists(readPath))) {
    return null;
  }
  try {
    await sandbox.resolveSafePath(readPath);
    const raw = await sandbox.readFile(readPath);
    const parsed: unknown = JSON.parse(raw);
    return validateAndNormalizeDesignTokens(parsed);
  } catch {
    return null;
  }
}

export async function saveDesignTokens(
  sandbox: FileSandboxTool,
  contract: DesignTokensContract,
): Promise<void> {
  const writePath = resolveArtifactWriteRelativePath(DESIGN_TOKENS_FILENAME);
  await sandbox.resolveSafePath(writePath);
  await sandbox.writeFile(writePath, serializeDesignTokens(contract));
}

function matchFirstPx(text: string, patterns: readonly RegExp[]): number | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match !== null && match[1] !== undefined) {
      const value = Number.parseFloat(match[1]);
      if (Number.isFinite(value) && value >= 10 && value <= 320) {
        return value;
      }
    }
  }
  return undefined;
}

function matchFirstColor(text: string, patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match !== null && match[1] !== undefined) {
      return match[1].trim();
    }
  }
  return undefined;
}

/**
 * Deterministic fallback extractor that derives a baseline `DesignTokensContract`
 * from `DESIGN.md` when a smaller LLM omits `DESIGN_TOKENS.json`.
 */
export function extractDesignTokensFromMarkdown(markdown: string): DesignTokensContract | null {
  const source = markdown.trim();
  if (source.length === 0) {
    return null;
  }

  const headingDesktopPx = matchFirstPx(source, [
    /(?:desktop|1440\s*px)[^\n]{0,60}?(?:h1|heading|title|display|font(?:-size)?)[^\n]{0,40}?(\d{2,3}(?:\.\d+)?)\s*px/i,
    /(?:h1|heading|title|display)[^\n]{0,60}?(?:desktop|1440\s*px)[^\n]{0,30}?(\d{2,3}(?:\.\d+)?)\s*px/i,
    /(\d{2,3}(?:\.\d+)?)\s*px\s*(?:\(\s*desktop\s*\)|desktop|on\s+desktop|for\s+desktop|@\s*1440)/i,
    /(?:desktop\s*\(\s*1440\s*px\s*\)|desktop)[^:\n]{0,20}:\s*`?(\d{2,3}(?:\.\d+)?)\s*px`?/i,
  ]);

  const headingMobilePx = matchFirstPx(source, [
    /(?:mobile|390\s*px)[^\n]{0,60}?(?:h1|heading|title|display|font(?:-size)?)[^\n]{0,40}?(\d{2,3}(?:\.\d+)?)\s*px/i,
    /(?:h1|heading|title|display)[^\n]{0,60}?(?:mobile|390\s*px)[^\n]{0,30}?(\d{2,3}(?:\.\d+)?)\s*px/i,
    /(\d{2,3}(?:\.\d+)?)\s*px\s*(?:\(\s*mobile\s*\)|mobile|on\s+mobile|for\s+mobile|@\s*390)/i,
    /(?:mobile\s*\(\s*390\s*px\s*\)|mobile)[^:\n]{0,20}:\s*`?(\d{2,3}(?:\.\d+)?)\s*px`?/i,
  ]);

  const bodyPx = matchFirstPx(source, [
    /(?:body|base\s+font|paragraph)[^\n]{0,40}?(\d{2}(?:\.\d+)?)\s*px/i,
  ]);

  const fontFamilyMatch =
    /font[- ]?family\s*[:=]\s*`?([A-Za-z0-9"',\-\s]{2,80})`?/i.exec(source);
  const fontFamily =
    fontFamilyMatch !== null && fontFamilyMatch[1] !== undefined
      ? fontFamilyMatch[1].replace(/[.;]+$/, '').trim()
      : undefined;

  const background = matchFirstColor(source, [
    /(?:background|bg(?:\s+primary)?)\s*[:=-]\s*`?(#[0-9a-fA-F]{3,8})`?/i,
  ]);
  const surface = matchFirstColor(source, [
    /(?:surface|card(?:\s+bg)?)\s*[:=-]\s*`?(#[0-9a-fA-F]{3,8})`?/i,
  ]);
  const textPrimary = matchFirstColor(source, [
    /(?:text(?:\s+primary)?|foreground)\s*[:=-]\s*`?(#[0-9a-fA-F]{3,8})`?/i,
  ]);
  const accent = matchFirstColor(source, [
    /\baccent(?:\s+color)?\s*[:=-]\s*`?(#[0-9a-fA-F]{3,8})`?/i,
    /(?<!text\s)(?<!bg\s)(?<!background\s)\bprimary(?:\s+color)?\s*[:=-]\s*`?(#[0-9a-fA-F]{3,8})`?/i,
  ]);

  const centeredMentioned =
    /\b(?:centered|center-aligned|center aligned|horizontally and vertically centered|vertically and horizontally centered|flex.*justify-content:\s*center|place-items:\s*center)\b/i.test(
      source,
    ) || /จัดกึ่งกลาง|กึ่งกลางหน้าจอ|กึ่งกลาง/.test(source);

  const maxWidthMatch = /max[- ]?width\s*[:=]\s*`?(\d{3,4})\s*px`?/i.exec(source);
  const maxWidthPx =
    maxWidthMatch !== null && maxWidthMatch[1] !== undefined
      ? Number.parseInt(maxWidthMatch[1], 10)
      : undefined;

  return validateAndNormalizeDesignTokens({
    version: 1,
    theme: {
      ...(background !== undefined ? { background } : {}),
      ...(surface !== undefined ? { surface } : {}),
      ...(textPrimary !== undefined ? { textPrimary } : {}),
      ...(accent !== undefined ? { accent } : {}),
    },
    typography: {
      ...(headingDesktopPx !== undefined ? { headingDesktopPx } : {}),
      ...(headingMobilePx !== undefined ? { headingMobilePx } : {}),
      ...(bodyPx !== undefined ? { bodyPx } : {}),
      ...(fontFamily !== undefined ? { fontFamily } : {}),
    },
    layout: {
      ...(centeredMentioned ? { centered: true } : {}),
      ...(maxWidthPx !== undefined ? { maxWidthPx } : {}),
      allowHorizontalOverflow: false,
    },
  });
}

/**
 * Deterministic fallback extractor that derives a baseline `ApiContract`
 * from `ARCHITECTURE.md` when a smaller LLM omits `API_CONTRACT.json`.
 */
export function extractApiContractFromMarkdown(markdown: string): ApiContract | null {
  const source = markdown.trim();
  if (source.length === 0) {
    return null;
  }

  // Detect server entry file (e.g., server.mjs, src/server.mjs, server/index.mjs)
  const serverEntryMatch =
    /`?((?:src\/|server\/|backend\/)?(?:server|index|app)\.(?:mjs|js|cjs))`?/i.exec(source);
  const serverEntry =
    serverEntryMatch !== null && serverEntryMatch[1] !== undefined
      ? serverEntryMatch[1].replace(/^\.\//, '')
      : undefined;

  // Detect common exported factory/server names mentioned in ARCHITECTURE.md
  const exportSet = new Set<string>();
  const exportPatterns = [
    /\bexport\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/g,
    /`(createAppServer|createServer|startServer|createApp|buildServer)`/g,
  ];
  for (const pattern of exportPatterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1] !== undefined) {
        exportSet.add(match[1]);
      }
    }
  }

  // Detect static entry files (e.g., public/index.html, index.html)
  const staticFilesSet = new Set<string>();
  for (const match of source.matchAll(/`?((?:public\/|frontend\/|src\/)?index\.html)`?/gi)) {
    if (match[1] !== undefined) {
      staticFilesSet.add(match[1].replace(/^\.\//, ''));
    }
  }

  // Detect REST endpoints like `GET /api/health` or `POST /api/tasks`
  const endpoints: ApiContractEndpoint[] = [];
  const seen = new Set<string>();
  const endpointRegex = /\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)`?/g;
  for (const match of source.matchAll(endpointRegex)) {
    const method = match[1] as ApiContractHttpMethod | undefined;
    const rawPath = match[2];
    if (method === undefined || rawPath === undefined) {
      continue;
    }
    // Strip trailing markdown punctuation and skip parameterized paths for live GET probes if clearly template-only?
    // Keep all declared routes in contract; verifier filters parameter templates when probing live.
    const cleanedPath = rawPath.replace(/[),.;:`]+$/, '');
    if (cleanedPath.length === 0 || cleanedPath.startsWith('//')) {
      continue;
    }
    const key = `${method}:${cleanedPath}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    endpoints.push({
      method,
      path: cleanedPath,
      expectedStatus: method === 'POST' ? 201 : 200,
    });
  }

  const staticOnlyMentioned = /\b(?:static\/client-only|no\s+backend\s+api|static\s+site)\b/i.test(
    source,
  );
  const appType =
    staticOnlyMentioned && endpoints.length === 0 && serverEntry === undefined
      ? 'static'
      : serverEntry !== undefined && staticFilesSet.size > 0
        ? 'fullstack'
        : serverEntry !== undefined || endpoints.length > 0
          ? 'api'
          : 'static';

  return validateAndNormalizeApiContract({
    version: 1,
    appType,
    ...(serverEntry !== undefined ? { serverEntry } : {}),
    ...(exportSet.size > 0 ? { requiredExports: Array.from(exportSet) } : {}),
    ...(staticFilesSet.size > 0 ? { staticFiles: Array.from(staticFilesSet) } : {}),
    endpoints,
  });
}

/**
 * Ensures `API_CONTRACT.json` exists after `architect` finishes.
 * Never overwrites an already-valid `API_CONTRACT.json` produced directly by the agent.
 */
export async function ensureApiContractFromArchitecture(
  sandbox: FileSandboxTool,
  architectureMarkdown?: string,
): Promise<ApiContract | null> {
  const existing = await loadApiContract(sandbox);
  if (existing !== null) {
    return existing;
  }

  const markdown =
    architectureMarkdown ??
    ((await sandbox.exists('ARCHITECTURE.md'))
      ? await sandbox.readFile('ARCHITECTURE.md')
      : '');
  const extracted = extractApiContractFromMarkdown(markdown);
  if (extracted === null) {
    return null;
  }

  await saveApiContract(sandbox, extracted);
  return extracted;
}

/**
 * Ensures `DESIGN_TOKENS.json` exists after `ui_designer` finishes.
 * Never overwrites an already-valid `DESIGN_TOKENS.json` produced directly by the agent.
 */
export async function ensureDesignTokensFromDesignMd(
  sandbox: FileSandboxTool,
  designMarkdown?: string,
): Promise<DesignTokensContract | null> {
  const existing = await loadDesignTokens(sandbox);
  if (existing !== null) {
    return existing;
  }

  const markdown =
    designMarkdown ??
    ((await sandbox.exists('DESIGN.md')) ? await sandbox.readFile('DESIGN.md') : '');
  const extracted = extractDesignTokensFromMarkdown(markdown);
  if (extracted === null) {
    return null;
  }

  await saveDesignTokens(sandbox, extracted);
  return extracted;
}

function formatApiContractCompact(contract: ApiContract): string {
  const lines: string[] = [
    `API_CONTRACT.json (appType=${contract.appType}${
      contract.serverEntry !== undefined ? `, serverEntry=${contract.serverEntry}` : ''
    })`,
  ];
  if (contract.requiredExports !== undefined && contract.requiredExports.length > 0) {
    lines.push(`- requiredExports: ${contract.requiredExports.join(', ')}`);
  }
  if (contract.staticFiles !== undefined && contract.staticFiles.length > 0) {
    lines.push(`- staticFiles: ${contract.staticFiles.join(', ')}`);
  }
  if (contract.endpoints.length > 0) {
    lines.push('- endpoints:');
    for (const ep of contract.endpoints.slice(0, 12)) {
      const keys =
        ep.responseKeys !== undefined && ep.responseKeys.length > 0
          ? ` keys=[${ep.responseKeys.join(', ')}]`
          : '';
      lines.push(`  - ${ep.method} ${ep.path} -> ${ep.expectedStatus}${keys}`);
    }
  }
  return lines.join('\n');
}

function formatDesignTokensCompact(tokens: DesignTokensContract): string {
  const lines: string[] = ['DESIGN_TOKENS.json'];
  if (tokens.typography !== undefined) {
    const parts: string[] = [];
    if (tokens.typography.headingDesktopPx !== undefined) {
      parts.push(`h1@1440px=${tokens.typography.headingDesktopPx}px`);
    }
    if (tokens.typography.headingMobilePx !== undefined) {
      parts.push(`h1@390px=${tokens.typography.headingMobilePx}px`);
    }
    if (tokens.typography.bodyPx !== undefined) {
      parts.push(`body=${tokens.typography.bodyPx}px`);
    }
    if (tokens.typography.fontFamily !== undefined) {
      parts.push(`font=${tokens.typography.fontFamily}`);
    }
    if (parts.length > 0) {
      lines.push(`- typography: ${parts.join(', ')}`);
    }
  }
  if (tokens.theme !== undefined) {
    const parts: string[] = [];
    if (tokens.theme.background !== undefined) parts.push(`bg=${tokens.theme.background}`);
    if (tokens.theme.surface !== undefined) parts.push(`surface=${tokens.theme.surface}`);
    if (tokens.theme.textPrimary !== undefined) parts.push(`text=${tokens.theme.textPrimary}`);
    if (tokens.theme.accent !== undefined) parts.push(`accent=${tokens.theme.accent}`);
    if (parts.length > 0) {
      lines.push(`- theme: ${parts.join(', ')}`);
    }
  }
  if (tokens.layout !== undefined) {
    const parts: string[] = [];
    if (tokens.layout.centered !== undefined) {
      parts.push(`centered=${String(tokens.layout.centered)}`);
    }
    if (tokens.layout.maxWidthPx !== undefined) {
      parts.push(`maxWidth=${tokens.layout.maxWidthPx}px`);
    }
    parts.push(`allowHorizontalOverflow=${String(tokens.layout.allowHorizontalOverflow ?? false)}`);
    lines.push(`- layout: ${parts.join(', ')}`);
  }
  if (tokens.requiredTextSnippets !== undefined && tokens.requiredTextSnippets.length > 0) {
    lines.push(`- requiredTextSnippets: ${tokens.requiredTextSnippets.map((s) => `"${s}"`).join(', ')}`);
  }
  return lines.join('\n');
}

/**
 * Builds a role-tailored, token-budgeted (<= 2,000 chars) summary of machine-readable
 * workspace contracts (`API_CONTRACT.json` / `DESIGN_TOKENS.json`) for downstream agents.
 */
export async function buildCompactContractContext(
  sandbox: FileSandboxTool,
  roleKey: string,
  maxChars: number = DEFAULT_CONTRACT_CONTEXT_MAX_CHARS,
): Promise<string> {
  const needsApi =
    roleKey === 'frontend_dev' || roleKey === 'backend_dev' || roleKey === 'qa_engineer';
  const needsDesign = roleKey === 'frontend_dev' || roleKey === 'visual_reviewer';

  const sections: string[] = [];

  if (needsDesign) {
    const designTokens = await loadDesignTokens(sandbox);
    if (designTokens !== null) {
      sections.push(formatDesignTokensCompact(designTokens));
    }
  }

  if (needsApi) {
    const apiContract = await loadApiContract(sandbox);
    if (apiContract !== null) {
      sections.push(formatApiContractCompact(apiContract));
    }
  }

  const combined = sections.join('\n\n').trim();
  if (combined.length <= maxChars) {
    return combined;
  }
  return `${combined.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}
