export const DEFAULT_MAX_DATASET_FIELD_CHARS = 8_000;

export interface SanitizeTextOptions {
  readonly maxChars?: number;
}

const SECRET_ENV_ASSIGNMENT_REGEX =
  /\b(SUPABASE_SERVICE_ROLE_KEY|GEMINI_API_KEY|GROQ_API_KEY|GITHUB_TOKEN|DISCORD_WEBHOOK_URL)\s*([:=])\s*["']?[^\s"'\r\n]{8,}["']?/gi;

const BEARER_TOKEN_REGEX = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi;
const JWT_TOKEN_REGEX = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const KNOWN_API_KEY_REGEX =
  /\b(?:AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9_-]{20,}|sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sbp_[A-Za-z0-9_-]{20,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{16,})\b/g;
const AIZA_PARTIAL_REGEX = /AIza[0-9A-Za-z_-]{20,}/g;

const EMAIL_ADDRESS_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const LOCALHOST_URL_PORT_REGEX =
  /\b(https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])):\d{2,5}\b/gi;
const LOCALHOST_HOST_PORT_REGEX = /\b(127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}\b/gi;
const WINDOWS_ABS_PATH_REGEX = /[A-Za-z]:\\(?:[^\s"'`<>|*?)\]}\r\n]+\\?)*/g;
const POSIX_ABS_PATH_REGEX = /\/(?:Users|home|var\/folders|tmp|mnt)\/[^\s"'`<>)\]}\r\n]+/g;

/**
 * Deterministically scrubs API keys, Bearer/JWT secrets, emails, local OS paths,
 * and ephemeral localhost port numbers without altering ordinary code or Markdown structure.
 */
export function scrubSecretsAndPii(rawText: string): string {
  if (rawText.length === 0) {
    return '';
  }

  return rawText
    .replace(SECRET_ENV_ASSIGNMENT_REGEX, '$1$2[REDACTED_SECRET]')
    .replace(BEARER_TOKEN_REGEX, '$1[REDACTED_SECRET]')
    .replace(JWT_TOKEN_REGEX, '[REDACTED_SECRET]')
    .replace(KNOWN_API_KEY_REGEX, '[REDACTED_SECRET]')
    .replace(AIZA_PARTIAL_REGEX, '[REDACTED_SECRET]')
    .replace(EMAIL_ADDRESS_REGEX, '[REDACTED_EMAIL]')
    .replace(LOCALHOST_URL_PORT_REGEX, '$1:PORT')
    .replace(LOCALHOST_HOST_PORT_REGEX, '$1:PORT')
    .replace(WINDOWS_ABS_PATH_REGEX, '<WORKSPACE>')
    .replace(POSIX_ABS_PATH_REGEX, '<WORKSPACE>');
}

/**
 * Safely truncates text to `maxChars` while closing dangling Markdown triple-backtick code fences.
 */
export function trimTextSafely(
  rawText: string,
  maxChars: number = DEFAULT_MAX_DATASET_FIELD_CHARS,
): string {
  const limit = Math.max(32, maxChars);
  if (rawText.length <= limit) {
    return rawText;
  }

  const suffix = '\n... [truncated]';
  const sliceLen = Math.max(0, limit - suffix.length - 6);
  let clipped = rawText.slice(0, sliceLen).trimEnd();
  const fenceCount = (clipped.match(/```/g) ?? []).length;
  if (fenceCount % 2 === 1) {
    clipped = `${clipped}\n\`\`\``;
  }
  return `${clipped}${suffix}`;
}

/**
 * Sanitizes text for Golden Examples and SFT/DPO datasets: scrubs all secrets/PII/paths/ports
 * and caps character length cleanly within `maxChars` (default 8,000).
 */
export function sanitizeForDataset(
  rawText: string,
  options: SanitizeTextOptions = {},
): string {
  const scrubbed = scrubSecretsAndPii(rawText).trim();
  const maxChars = options.maxChars ?? DEFAULT_MAX_DATASET_FIELD_CHARS;
  return trimTextSafely(scrubbed, maxChars);
}

/**
 * Sanitizes short lists (keywords, stack tags, relative paths) cleanly without leaking secrets or OS roots.
 */
export function sanitizeStringArrayForDataset(
  items: readonly string[],
  maxItems = 12,
  maxItemChars = 160,
): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    const cleaned = scrubSecretsAndPii(item).trim().slice(0, maxItemChars);
    if (cleaned.length > 0 && cleaned !== '<WORKSPACE>') {
      seen.add(cleaned);
    }
    if (seen.size >= maxItems) {
      break;
    }
  }
  return Array.from(seen);
}
