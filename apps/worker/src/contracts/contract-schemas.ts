export const API_CONTRACT_FILENAME = 'API_CONTRACT.json';
export const DESIGN_TOKENS_FILENAME = 'DESIGN_TOKENS.json';
export const DEFAULT_FONT_SIZE_TOLERANCE_PX = 2;

export type ApiContractHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ApiContractAppType = 'static' | 'fullstack' | 'api';

export interface ApiContractEndpoint {
  readonly method: ApiContractHttpMethod;
  readonly path: string;
  readonly expectedStatus: number;
  readonly responseKeys?: readonly string[];
}

export interface ApiContract {
  readonly version: 1;
  readonly appType: ApiContractAppType;
  readonly serverEntry?: string;
  readonly requiredExports?: readonly string[];
  readonly staticFiles?: readonly string[];
  readonly endpoints: readonly ApiContractEndpoint[];
}

export interface DesignTokensTheme {
  readonly background?: string;
  readonly surface?: string;
  readonly textPrimary?: string;
  readonly accent?: string;
}

export interface DesignTokensTypography {
  readonly headingDesktopPx?: number;
  readonly headingMobilePx?: number;
  readonly bodyPx?: number;
  readonly fontFamily?: string;
}

export interface DesignTokensLayout {
  readonly centered?: boolean;
  readonly maxWidthPx?: number;
  readonly allowHorizontalOverflow?: boolean;
}

export interface DesignTokensContract {
  readonly version: 1;
  readonly theme?: DesignTokensTheme;
  readonly typography?: DesignTokensTypography;
  readonly layout?: DesignTokensLayout;
  readonly requiredTextSnippets?: readonly string[];
}

const VALID_HTTP_METHODS = new Set<ApiContractHttpMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

const VALID_APP_TYPES = new Set<ApiContractAppType>(['static', 'fullstack', 'api']);
const IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/;
const SAFE_COLOR_PATTERN =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|hsla?\([^)]{3,40}\)|[a-zA-Z]{3,20})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeSafeRelativePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (
    normalized.length === 0 ||
    normalized.length > 180 ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.includes('..') ||
    normalized.includes('\0')
  ) {
    return undefined;
  }
  const lower = normalized.toLowerCase();
  const baseName = lower.split('/').pop() ?? '';
  if (baseName === '.env' || baseName.startsWith('.env.') || lower.startsWith('.git/')) {
    return undefined;
  }
  return normalized;
}

function sanitizeEndpointPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 200 || /\s/.test(trimmed)) {
    return undefined;
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function sanitizeStringList(
  raw: unknown,
  validator: (item: string) => string | undefined,
  maxItems: number,
): readonly string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const unique = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const clean = validator(item);
    if (clean !== undefined) {
      unique.add(clean);
    }
    if (unique.size >= maxItems) {
      break;
    }
  }
  return unique.size > 0 ? Array.from(unique) : undefined;
}

function sanitizePositiveNumber(
  raw: unknown,
  minValue: number,
  maxValue: number,
): number | undefined {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number.parseFloat(raw.replace(/px$/i, '').trim())
        : Number.NaN;
  if (!Number.isFinite(num) || num < minValue || num > maxValue) {
    return undefined;
  }
  return Math.round(num * 100) / 100;
}

function sanitizeColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 48) {
    return undefined;
  }
  return SAFE_COLOR_PATTERN.test(trimmed) ? trimmed : undefined;
}

function normalizeEndpoint(raw: unknown): ApiContractEndpoint | null {
  if (!isRecord(raw)) {
    return null;
  }
  const rawMethod = typeof raw.method === 'string' ? raw.method.trim().toUpperCase() : 'GET';
  if (!VALID_HTTP_METHODS.has(rawMethod as ApiContractHttpMethod)) {
    return null;
  }
  const endpointPath = sanitizeEndpointPath(raw.path);
  if (endpointPath === undefined) {
    return null;
  }

  const rawStatus =
    typeof raw.expectedStatus === 'number' && Number.isInteger(raw.expectedStatus)
      ? raw.expectedStatus
      : 200;
  const expectedStatus = rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 200;

  const responseKeys = sanitizeStringList(
    raw.responseKeys,
    (key) => {
      const cleaned = key.trim();
      return cleaned.length > 0 && cleaned.length <= 64 ? cleaned : undefined;
    },
    16,
  );

  return {
    method: rawMethod as ApiContractHttpMethod,
    path: endpointPath,
    expectedStatus,
    ...(responseKeys !== undefined ? { responseKeys } : {}),
  };
}

/**
 * Validates and normalizes an untrusted JSON payload into a strict `ApiContract` (version 1).
 * Returns `null` if the payload is structurally invalid or contains no useful contract data.
 */
export function validateAndNormalizeApiContract(raw: unknown): ApiContract | null {
  if (!isRecord(raw)) {
    return null;
  }

  const rawAppType = typeof raw.appType === 'string' ? raw.appType.trim().toLowerCase() : '';
  const serverEntry = sanitizeSafeRelativePath(raw.serverEntry);
  const requiredExports = sanitizeStringList(
    raw.requiredExports,
    (name) => {
      const cleaned = name.trim();
      return IDENTIFIER_PATTERN.test(cleaned) ? cleaned : undefined;
    },
    20,
  );
  const staticFiles = sanitizeStringList(
    raw.staticFiles,
    (filePath) => sanitizeSafeRelativePath(filePath),
    20,
  );

  const endpoints: ApiContractEndpoint[] = [];
  const seenEndpointKeys = new Set<string>();
  if (Array.isArray(raw.endpoints)) {
    for (const item of raw.endpoints) {
      const normalized = normalizeEndpoint(item);
      if (normalized === null) {
        continue;
      }
      const key = `${normalized.method}:${normalized.path}`;
      if (seenEndpointKeys.has(key)) {
        continue;
      }
      seenEndpointKeys.add(key);
      endpoints.push(normalized);
      if (endpoints.length >= 25) {
        break;
      }
    }
  }

  const appType: ApiContractAppType = VALID_APP_TYPES.has(rawAppType as ApiContractAppType)
    ? (rawAppType as ApiContractAppType)
    : serverEntry !== undefined && (staticFiles?.length ?? 0) > 0
      ? 'fullstack'
      : serverEntry !== undefined || endpoints.length > 0
        ? 'api'
        : 'static';

  const hasAnySignal =
    serverEntry !== undefined ||
    (requiredExports?.length ?? 0) > 0 ||
    (staticFiles?.length ?? 0) > 0 ||
    endpoints.length > 0 ||
    VALID_APP_TYPES.has(rawAppType as ApiContractAppType);

  if (!hasAnySignal) {
    return null;
  }

  return {
    version: 1,
    appType,
    ...(serverEntry !== undefined ? { serverEntry } : {}),
    ...(requiredExports !== undefined ? { requiredExports } : {}),
    ...(staticFiles !== undefined ? { staticFiles } : {}),
    endpoints,
  };
}

/**
 * Validates and normalizes an untrusted JSON payload into a strict `DesignTokensContract` (version 1).
 * Returns `null` if the payload is not an object or contains zero recognized token fields.
 */
export function validateAndNormalizeDesignTokens(raw: unknown): DesignTokensContract | null {
  if (!isRecord(raw)) {
    return null;
  }

  let theme: DesignTokensTheme | undefined;
  if (isRecord(raw.theme)) {
    const background = sanitizeColor(raw.theme.background);
    const surface = sanitizeColor(raw.theme.surface);
    const textPrimary = sanitizeColor(raw.theme.textPrimary);
    const accent = sanitizeColor(raw.theme.accent);
    if (
      background !== undefined ||
      surface !== undefined ||
      textPrimary !== undefined ||
      accent !== undefined
    ) {
      theme = {
        ...(background !== undefined ? { background } : {}),
        ...(surface !== undefined ? { surface } : {}),
        ...(textPrimary !== undefined ? { textPrimary } : {}),
        ...(accent !== undefined ? { accent } : {}),
      };
    }
  }

  let typography: DesignTokensTypography | undefined;
  if (isRecord(raw.typography)) {
    const headingDesktopPx = sanitizePositiveNumber(raw.typography.headingDesktopPx, 12, 320);
    const headingMobilePx = sanitizePositiveNumber(raw.typography.headingMobilePx, 12, 240);
    const bodyPx = sanitizePositiveNumber(raw.typography.bodyPx, 10, 64);
    const rawFont =
      typeof raw.typography.fontFamily === 'string' ? raw.typography.fontFamily.trim() : '';
    const fontFamily = rawFont.length > 0 && rawFont.length <= 120 ? rawFont : undefined;

    if (
      headingDesktopPx !== undefined ||
      headingMobilePx !== undefined ||
      bodyPx !== undefined ||
      fontFamily !== undefined
    ) {
      typography = {
        ...(headingDesktopPx !== undefined ? { headingDesktopPx } : {}),
        ...(headingMobilePx !== undefined ? { headingMobilePx } : {}),
        ...(bodyPx !== undefined ? { bodyPx } : {}),
        ...(fontFamily !== undefined ? { fontFamily } : {}),
      };
    }
  }

  let layout: DesignTokensLayout | undefined;
  if (isRecord(raw.layout)) {
    const centered = typeof raw.layout.centered === 'boolean' ? raw.layout.centered : undefined;
    const maxWidthPx = sanitizePositiveNumber(raw.layout.maxWidthPx, 240, 3840);
    const allowHorizontalOverflow =
      typeof raw.layout.allowHorizontalOverflow === 'boolean'
        ? raw.layout.allowHorizontalOverflow
        : false;

    layout = {
      ...(centered !== undefined ? { centered } : {}),
      ...(maxWidthPx !== undefined ? { maxWidthPx } : {}),
      allowHorizontalOverflow,
    };
  }

  const requiredTextSnippets = sanitizeStringList(
    raw.requiredTextSnippets,
    (snippet) => {
      const cleaned = snippet.trim();
      return cleaned.length > 0 && cleaned.length <= 120 ? cleaned : undefined;
    },
    12,
  );

  if (
    theme === undefined &&
    typography === undefined &&
    layout === undefined &&
    requiredTextSnippets === undefined
  ) {
    return null;
  }

  return {
    version: 1,
    ...(theme !== undefined ? { theme } : {}),
    ...(typography !== undefined ? { typography } : {}),
    ...(layout !== undefined ? { layout } : {}),
    ...(requiredTextSnippets !== undefined ? { requiredTextSnippets } : {}),
  };
}

export function serializeApiContract(contract: ApiContract): string {
  return `${JSON.stringify(contract, null, 2)}\n`;
}

export function serializeDesignTokens(contract: DesignTokensContract): string {
  return `${JSON.stringify(contract, null, 2)}\n`;
}
