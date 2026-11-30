export type LlmProvider = 'gemini' | 'groq' | 'ollama';

export interface ProviderRateLimitConfig {
  readonly minIntervalMs: number;
  readonly requestsPerMinute: number;
  readonly defaultCooldownMs: number;
}

export interface RateLimiterOptions {
  readonly providers?: Partial<Record<LlmProvider, Partial<ProviderRateLimitConfig>>>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface LlmProviderErrorOptions {
  readonly provider: LlmProvider;
  readonly message: string;
  readonly statusCode?: number;
  readonly isRateLimit?: boolean;
  readonly retryAfterMs?: number;
  readonly isAuthError?: boolean;
  readonly isTimeout?: boolean;
  readonly isNetworkError?: boolean;
}

export class LlmProviderError extends Error {
  public readonly provider: LlmProvider;
  public readonly statusCode: number | undefined;
  public readonly isRateLimit: boolean;
  public readonly retryAfterMs: number | undefined;
  public readonly isAuthError: boolean;
  public readonly isTimeout: boolean;
  public readonly isNetworkError: boolean;

  public constructor(options: LlmProviderErrorOptions) {
    super(options.message);
    this.name = 'LlmProviderError';
    this.provider = options.provider;
    this.statusCode = options.statusCode;
    this.isRateLimit = options.isRateLimit ?? false;
    this.retryAfterMs = options.retryAfterMs;
    this.isAuthError = options.isAuthError ?? false;
    this.isTimeout = options.isTimeout ?? false;
    this.isNetworkError = options.isNetworkError ?? false;
  }
}

const DEFAULT_PROVIDER_LIMITS: Record<LlmProvider, ProviderRateLimitConfig> = {
  gemini: {
    minIntervalMs: 4_000,
    requestsPerMinute: 12,
    defaultCooldownMs: 60_000,
  },
  groq: {
    minIntervalMs: 2_000,
    requestsPerMinute: 25,
    defaultCooldownMs: 60_000,
  },
  ollama: {
    minIntervalMs: 0,
    requestsPerMinute: 60,
    defaultCooldownMs: 15_000,
  },
};

const RATE_LIMIT_BODY_PATTERN =
  /(resource_exhausted|quota[ _-]?exceeded|exceeded your current quota|rate[ _-]?limit|too many requests|tokens per minute|\btpm\b|requests per minute|request too large|overloaded|capacity|high demand|currently unavailable)/i;

export function parseRetryAfterMs(retryAfterHeader: string | null, nowMs = Date.now()): number | undefined {
  if (retryAfterHeader === null) {
    return undefined;
  }

  const trimmed = retryAfterHeader.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number.parseFloat(trimmed);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1_000);
    }
    return undefined;
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs) && dateMs > nowMs) {
    return dateMs - nowMs;
  }

  return undefined;
}

export function isRateLimitResponse(statusCode: number, bodyText: string): boolean {
  if (statusCode === 429 || statusCode === 503 || statusCode === 413) {
    return true;
  }
  return RATE_LIMIT_BODY_PATTERN.test(bodyText);
}

interface ProviderState {
  queueTail: Promise<void>;
  lastRequestAtMs: number;
  recentTimestamps: number[];
  cooldownUntilMs: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RateLimiter {
  private readonly limits: Record<LlmProvider, ProviderRateLimitConfig>;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly state: Record<LlmProvider, ProviderState>;

  public constructor(options: RateLimiterOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;

    this.limits = {
      gemini: { ...DEFAULT_PROVIDER_LIMITS.gemini, ...options.providers?.gemini },
      groq: { ...DEFAULT_PROVIDER_LIMITS.groq, ...options.providers?.groq },
      ollama: { ...DEFAULT_PROVIDER_LIMITS.ollama, ...options.providers?.ollama },
    };

    const createInitialState = (): ProviderState => ({
      queueTail: Promise.resolve(),
      lastRequestAtMs: 0,
      recentTimestamps: [],
      cooldownUntilMs: 0,
    });

    this.state = {
      gemini: createInitialState(),
      groq: createInitialState(),
      ollama: createInitialState(),
    };
  }

  public isInCooldown(provider: LlmProvider): boolean {
    return this.getRemainingCooldownMs(provider) > 0;
  }

  public getRemainingCooldownMs(provider: LlmProvider): number {
    const remaining = this.state[provider].cooldownUntilMs - this.now();
    return remaining > 0 ? remaining : 0;
  }

  public markRateLimited(provider: LlmProvider, retryAfterMs?: number): number {
    const durationMs =
      retryAfterMs !== undefined && retryAfterMs > 0
        ? retryAfterMs
        : this.limits[provider].defaultCooldownMs;
    const until = this.now() + durationMs;
    if (until > this.state[provider].cooldownUntilMs) {
      this.state[provider].cooldownUntilMs = until;
    }
    return this.state[provider].cooldownUntilMs;
  }

  public clearCooldown(provider: LlmProvider): void {
    this.state[provider].cooldownUntilMs = 0;
  }

  public schedule<T>(provider: LlmProvider, task: () => Promise<T>): Promise<T> {
    const providerState = this.state[provider];

    const run = async (): Promise<T> => {
      await this.waitForSlot(provider);
      return task();
    };

    const resultPromise = providerState.queueTail.then(run, run);
    providerState.queueTail = resultPromise.then(
      () => undefined,
      () => undefined,
    );

    return resultPromise;
  }

  private async waitForSlot(provider: LlmProvider): Promise<void> {
    const providerState = this.state[provider];
    const config = this.limits[provider];

    // 1. Enforce minimum spacing between consecutive requests
    if (config.minIntervalMs > 0 && providerState.lastRequestAtMs > 0) {
      const elapsed = this.now() - providerState.lastRequestAtMs;
      if (elapsed < config.minIntervalMs) {
        await this.sleep(config.minIntervalMs - elapsed);
      }
    }

    // 2. Enforce rolling 60-second requests-per-minute window
    const windowMs = 60_000;
    const currentNow = this.now();
    providerState.recentTimestamps = providerState.recentTimestamps.filter(
      (ts) => currentNow - ts < windowMs,
    );

    if (
      config.requestsPerMinute > 0 &&
      providerState.recentTimestamps.length >= config.requestsPerMinute
    ) {
      const oldestTs = providerState.recentTimestamps[0];
      if (oldestTs !== undefined) {
        const waitMs = windowMs - (currentNow - oldestTs);
        if (waitMs > 0) {
          await this.sleep(waitMs);
        }
      }
      const afterWait = this.now();
      providerState.recentTimestamps = providerState.recentTimestamps.filter(
        (ts) => afterWait - ts < windowMs,
      );
    }

    const grantedAt = this.now();
    providerState.lastRequestAtMs = grantedAt;
    providerState.recentTimestamps.push(grantedAt);
  }
}
