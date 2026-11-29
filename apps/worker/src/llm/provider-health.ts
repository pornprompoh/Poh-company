import type { LlmMessage } from './ollama-client.js';
import type { LlmProvider, RateLimiter } from './rate-limiter.js';

export const PROVIDER_SAFE_INPUT_TOKENS: Readonly<Record<LlmProvider, number>> = {
  groq: 6_200,
  ollama: 10_000,
  gemini: 28_000,
};

export const PROVIDER_SAFE_INPUT_CHARS: Readonly<Record<LlmProvider, number>> = {
  groq: 23_500,
  ollama: 38_000,
  gemini: 106_000,
};

const DEFAULT_BASE_COOLDOWN_MS: Readonly<Record<LlmProvider, number>> = {
  gemini: 60_000,
  groq: 60_000,
  ollama: 15_000,
};

const MAX_STANDARD_BACKOFF_COOLDOWN_MS = 180_000;
const DAILY_QUOTA_COOLDOWN_MS = 600_000;
const MAX_QUOTA_COOLDOWN_MS = 600_000;
const TRANSIENT_FAILURE_COOLDOWN_MS = 45_000;
const AUTH_FAILURE_COOLDOWN_MS = 300_000;
const CHARS_PER_ESTIMATED_TOKEN = 3.8;
const DAILY_QUOTA_ERROR_PATTERN =
  /(per[ _-]?day|daily|requests per day|\brpd\b|generaterequestsperday|free[_ ]tier.*limit:\s*0)/i;

export function isDailyQuotaExhaustedMessage(message: string): boolean {
  return DAILY_QUOTA_ERROR_PATTERN.test(message);
}

/**
 * Computes an appropriate cooldown duration for failing Cloud providers so consecutive
 * pipeline steps shift immediately to healthy alternatives (e.g., Local Ollama)
 * instead of stalling repeatedly on an exhausted or overloaded endpoint.
 */
export function inferFailureCooldownMs(error: {
  readonly statusCode?: number;
  readonly isRateLimit: boolean;
  readonly retryAfterMs?: number;
  readonly isTimeout: boolean;
  readonly isNetworkError: boolean;
  readonly isAuthError: boolean;
  readonly message: string;
}): number | undefined {
  if (error.isRateLimit) {
    if (error.retryAfterMs !== undefined && error.retryAfterMs > 0) {
      return Math.min(error.retryAfterMs, MAX_QUOTA_COOLDOWN_MS);
    }
    if (isDailyQuotaExhaustedMessage(error.message)) {
      return DAILY_QUOTA_COOLDOWN_MS;
    }
    return undefined;
  }
  if (error.isAuthError) {
    return AUTH_FAILURE_COOLDOWN_MS;
  }
  if (
    error.isTimeout ||
    error.isNetworkError ||
    (error.statusCode !== undefined && error.statusCode >= 500)
  ) {
    return TRANSIENT_FAILURE_COOLDOWN_MS;
  }
  return undefined;
}

export interface ProviderHealthSnapshot {
  readonly provider: LlmProvider;
  readonly available: boolean;
  readonly cooldownUntilMs: number;
  readonly remainingCooldownMs: number;
  readonly consecutive429s: number;
  readonly lastError?: string;
}

export interface ProviderHealthRegistryOptions {
  readonly rateLimiter?: RateLimiter;
  readonly now?: () => number;
}

interface MutableHealthRecord {
  cooldownUntilMs: number;
  consecutive429s: number;
  lastError?: string;
}

/**
 * Deterministic token estimator (~3.8 chars/token) used for TPM Pre-Flight checks
 * before invoking rate-limited providers like Groq Free Tier (8,000 TPM).
 */
export function estimateTokenCount(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.ceil(text.length / CHARS_PER_ESTIMATED_TOKEN);
}

export function estimateMessagesTokens(messages: readonly LlmMessage[]): number {
  let totalChars = 0;
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      totalChars += msg.content.length;
    } else {
      for (const part of msg.content) {
        if (part.type === 'text') {
          totalChars += part.text.length;
        } else {
          // Image parts add modest fixed token overhead rather than raw base64 length
          totalChars += 1_000;
        }
      }
    }
  }
  return estimateTokenCount('x'.repeat(totalChars));
}

/**
 * Unified in-memory Provider Health & Cooldown Registry for `gemini`, `groq`, and `ollama`.
 * Synchronizes directly with `RateLimiter` when provided so there is a single source of truth.
 */
export class ProviderHealthRegistry {
  private readonly rateLimiter?: RateLimiter;
  private readonly now: () => number;
  private readonly records: Record<LlmProvider, MutableHealthRecord>;

  public constructor(options: ProviderHealthRegistryOptions = {}) {
    this.rateLimiter = options.rateLimiter;
    this.now = options.now ?? (() => Date.now());
    this.records = {
      gemini: { cooldownUntilMs: 0, consecutive429s: 0 },
      groq: { cooldownUntilMs: 0, consecutive429s: 0 },
      ollama: { cooldownUntilMs: 0, consecutive429s: 0 },
    };
  }

  public recordRateLimit(
    provider: LlmProvider,
    options: { readonly retryAfterMs?: number; readonly errorMessage?: string } = {},
  ): number {
    const rec = this.records[provider];
    rec.consecutive429s += 1;
    if (options.errorMessage !== undefined) {
      rec.lastError = options.errorMessage;
    }

    const backoffMultiplier = Math.min(4, 2 ** Math.max(0, rec.consecutive429s - 1));
    const computedDurationMs =
      options.retryAfterMs !== undefined && options.retryAfterMs > 0
        ? Math.min(options.retryAfterMs, MAX_QUOTA_COOLDOWN_MS)
        : Math.min(
            DEFAULT_BASE_COOLDOWN_MS[provider] * backoffMultiplier,
            MAX_STANDARD_BACKOFF_COOLDOWN_MS,
          );

    const until = this.now() + computedDurationMs;
    if (until > rec.cooldownUntilMs) {
      rec.cooldownUntilMs = until;
    }

    this.rateLimiter?.markRateLimited(provider, computedDurationMs);
    return rec.cooldownUntilMs;
  }

  public recordError(provider: LlmProvider, errorMessage: string): void {
    this.records[provider].lastError = errorMessage;
  }

  public recordSuccess(provider: LlmProvider): void {
    const rec = this.records[provider];
    rec.consecutive429s = 0;
    rec.cooldownUntilMs = 0;
    delete rec.lastError;
  }

  public getRemainingCooldownMs(provider: LlmProvider): number {
    const localRemaining = Math.max(0, this.records[provider].cooldownUntilMs - this.now());
    const limiterRemaining = this.rateLimiter?.getRemainingCooldownMs(provider) ?? 0;
    return Math.max(localRemaining, limiterRemaining);
  }

  public isProviderAvailable(provider: LlmProvider): boolean {
    return this.getRemainingCooldownMs(provider) === 0;
  }

  public getShortestCooldownMs(providers: readonly LlmProvider[]): number {
    let shortest = Number.POSITIVE_INFINITY;
    for (const provider of providers) {
      const rem = this.getRemainingCooldownMs(provider);
      if (rem < shortest) {
        shortest = rem;
      }
    }
    return Number.isFinite(shortest) ? shortest : 0;
  }

  public getSnapshot(provider: LlmProvider): ProviderHealthSnapshot {
    const rec = this.records[provider];
    const remainingCooldownMs = this.getRemainingCooldownMs(provider);
    return {
      provider,
      available: remainingCooldownMs === 0,
      cooldownUntilMs: Math.max(rec.cooldownUntilMs, this.now() + remainingCooldownMs),
      remainingCooldownMs,
      consecutive429s: rec.consecutive429s,
      ...(rec.lastError !== undefined ? { lastError: rec.lastError } : {}),
    };
  }
}
