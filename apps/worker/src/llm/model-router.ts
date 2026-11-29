import {
  DEFAULT_LLM_MODELS,
  type LlmModelOverrides,
} from '../config/env-loader.js';
import { assembleBudgetedContext } from '../context/context-budget-guard.js';
import {
  type ExecutionPurpose,
  type ModelTieringMode,
  type CandidateModelSpec,
  inferExecutionPurpose,
  isModelVisionCapable,
  resolveModelCandidates,
} from './model-tier-router.js';
import {
  type LlmMessage,
  type LlmMessageContentPart,
  type LlmTokenUsage,
  type OllamaClient,
} from './ollama-client.js';
import {
  PROVIDER_SAFE_INPUT_CHARS,
  ProviderHealthRegistry,
  estimateMessagesTokens,
  inferFailureCooldownMs,
} from './provider-health.js';
import {
  LlmProviderError,
  type LlmProvider,
  type RateLimiter,
  isRateLimitResponse,
  parseRetryAfterMs,
} from './rate-limiter.js';

const GEMINI_OPENAI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GROQ_OPENAI_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const LOCAL_OLLAMA_MIN_TIMEOUT_MS = 180_000;

export type ModelAliasTarget =
  | {
      readonly kind: 'llm';
      readonly provider: LlmProvider;
      readonly modelId: string;
    }
  | {
      readonly kind: 'dom_check_queue';
    };

export interface ModelRouterOptions {
  readonly rateLimiter: RateLimiter;
  readonly ollamaClient: OllamaClient;
  readonly geminiApiKey?: string;
  readonly groqApiKey?: string;
  readonly modelOverrides?: Partial<LlmModelOverrides>;
  readonly defaultTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly healthRegistry?: ProviderHealthRegistry;
  readonly tieringMode?: ModelTieringMode;
}

export interface LlmCompletionRequest {
  readonly primaryModel: string;
  readonly fallbackModel?: string;
  readonly messages: readonly LlmMessage[];
  readonly imagesBase64Webp?: readonly string[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly jsonMode?: boolean;
  readonly timeoutMs?: number;
  readonly allowOllamaEmergencyFallback?: boolean;
  readonly abortSignal?: AbortSignal;
  readonly roleKey?: string;
  readonly executionPurpose?: ExecutionPurpose;
}

export interface LlmCompletionResult {
  readonly mode: 'llm' | 'dom_check_queue';
  readonly content: string;
  readonly provider: LlmProvider | 'dom_check_queue';
  readonly requestedModel: string;
  readonly actualModel: string;
  readonly usedFallback: boolean;
  readonly fallbackReason?: string;
  readonly usage?: LlmTokenUsage;
  readonly durationMs: number;
}

function createCallerAbortError(): Error {
  const err = new Error('LLM request aborted by caller.');
  err.name = 'AbortError';
  return err;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNumberField(record: Record<string, unknown>, key: string): number {
  const val = record[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function parseCloudCompletionPayload(
  provider: LlmProvider,
  payload: unknown,
): { readonly content: string; readonly usage?: LlmTokenUsage } {
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new LlmProviderError({
      provider,
      message: `Malformed response from ${provider}: missing choices array.`,
    });
  }

  const firstChoice = payload.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    throw new LlmProviderError({
      provider,
      message: `Malformed response from ${provider}: missing choices[0].message.`,
    });
  }

  const content = extractTextContent(firstChoice.message.content);
  let usage: LlmTokenUsage | undefined;
  if (isRecord(payload.usage)) {
    usage = {
      promptTokens: readNumberField(payload.usage, 'prompt_tokens'),
      completionTokens: readNumberField(payload.usage, 'completion_tokens'),
      totalTokens: readNumberField(payload.usage, 'total_tokens'),
    };
  }

  return usage !== undefined ? { content, usage } : { content };
}

function attachWebpImages(
  messages: readonly LlmMessage[],
  imagesBase64Webp?: readonly string[],
): readonly LlmMessage[] {
  if (imagesBase64Webp === undefined || imagesBase64Webp.length === 0) {
    return messages;
  }

  const imageParts: LlmMessageContentPart[] = imagesBase64Webp.map((rawBase64) => {
    const url = rawBase64.startsWith('data:')
      ? rawBase64
      : `data:image/webp;base64,${rawBase64}`;
    return {
      type: 'image_url',
      image_url: { url },
    };
  });

  const cloned = [...messages];
  for (let i = cloned.length - 1; i >= 0; i -= 1) {
    const msg = cloned[i];
    if (msg !== undefined && msg.role === 'user') {
      const existingParts: LlmMessageContentPart[] =
        typeof msg.content === 'string'
          ? [{ type: 'text', text: msg.content }]
          : [...msg.content];
      cloned[i] = {
        role: 'user',
        content: [...existingParts, ...imageParts],
      };
      return cloned;
    }
  }

  cloned.push({ role: 'user', content: imageParts });
  return cloned;
}

function isFallbackEligibleError(error: LlmProviderError): boolean {
  if (error.isRateLimit || error.isTimeout || error.isNetworkError || error.isAuthError) {
    return true;
  }
  if (
    error.statusCode === 400 ||
    error.statusCode === 404 ||
    error.statusCode === 408 ||
    error.statusCode === 413
  ) {
    return true;
  }
  return error.statusCode !== undefined && error.statusCode >= 500;
}

export class ModelRouter {
  private readonly rateLimiter: RateLimiter;
  private readonly healthRegistry: ProviderHealthRegistry;
  private readonly tieringMode: ModelTieringMode;
  private readonly ollamaClient: OllamaClient;
  private readonly geminiApiKey: string | undefined;
  private readonly groqApiKey: string | undefined;
  private readonly models: LlmModelOverrides;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;

  public constructor(options: ModelRouterOptions) {
    this.rateLimiter = options.rateLimiter;
    this.healthRegistry =
      options.healthRegistry ?? new ProviderHealthRegistry({ rateLimiter: options.rateLimiter });
    this.tieringMode = options.tieringMode ?? 'auto';
    this.ollamaClient = options.ollamaClient;
    this.geminiApiKey = options.geminiApiKey;
    this.groqApiKey = options.groqApiKey;
    this.models = { ...DEFAULT_LLM_MODELS, ...options.modelOverrides };
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public getHealthRegistry(): ProviderHealthRegistry {
    return this.healthRegistry;
  }

  public getTieringMode(): ModelTieringMode {
    return this.tieringMode;
  }

  public resolveModelAlias(alias: string): ModelAliasTarget {
    const trimmed = alias.trim();
    const lower = trimmed.toLowerCase();

    if (lower === 'dom_check_queue') {
      return { kind: 'dom_check_queue' };
    }

    if (lower === 'gemini-flash') {
      return { kind: 'llm', provider: 'gemini', modelId: this.models.geminiFlash };
    }
    if (lower === 'gemini-pro-free') {
      return { kind: 'llm', provider: 'gemini', modelId: this.models.geminiPro };
    }
    if (lower === 'gemini-vision') {
      return { kind: 'llm', provider: 'gemini', modelId: this.models.geminiVision };
    }
    if (lower.startsWith('gemini-')) {
      return { kind: 'llm', provider: 'gemini', modelId: trimmed };
    }

    if (lower === 'groq') {
      return { kind: 'llm', provider: 'groq', modelId: this.models.groqDefault };
    }
    if (lower.startsWith('groq/')) {
      const modelId = trimmed.slice('groq/'.length).trim();
      return {
        kind: 'llm',
        provider: 'groq',
        modelId: modelId.length > 0 ? modelId : this.models.groqDefault,
      };
    }

    if (lower === 'ollama/qwen') {
      return { kind: 'llm', provider: 'ollama', modelId: this.models.ollamaQwen };
    }
    if (lower === 'ollama/coder') {
      return { kind: 'llm', provider: 'ollama', modelId: this.models.ollamaCoder };
    }
    if (lower === 'ollama/lightweight') {
      return { kind: 'llm', provider: 'ollama', modelId: this.models.ollamaLightweight };
    }
    if (lower.startsWith('ollama/')) {
      const modelId = trimmed.slice('ollama/'.length).trim();
      return {
        kind: 'llm',
        provider: 'ollama',
        modelId: modelId.length > 0 ? modelId : this.models.ollamaQwen,
      };
    }

    throw new Error(`Unsupported model alias "${alias}".`);
  }

  public async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const startTime = Date.now();
    const messages = attachWebpImages(request.messages, request.imagesBase64Webp);
    const primaryTarget = this.resolveModelAlias(request.primaryModel);

    if (primaryTarget.kind === 'dom_check_queue') {
      return {
        mode: 'dom_check_queue',
        content: '',
        provider: 'dom_check_queue',
        requestedModel: request.primaryModel,
        actualModel: 'dom_check_queue',
        usedFallback: false,
        durationMs: Date.now() - startTime,
      };
    }

    const fallbackTarget =
      request.fallbackModel !== undefined ? this.resolveModelAlias(request.fallbackModel) : null;
    const hasImages =
      request.imagesBase64Webp !== undefined && request.imagesBase64Webp.length > 0;
    const executionPurpose =
      request.executionPurpose ?? inferExecutionPurpose(request.roleKey ?? 'coding', hasImages);
    const estimatedTokens = estimateMessagesTokens(messages);

    const configuredProviders = new Set<LlmProvider>();
    if (this.geminiApiKey !== undefined && this.geminiApiKey.length > 0) {
      configuredProviders.add('gemini');
    }
    if (this.groqApiKey !== undefined && this.groqApiKey.length > 0) {
      configuredProviders.add('groq');
    }
    const allowOllama =
      (request.allowOllamaEmergencyFallback ?? true) ||
      primaryTarget.provider === 'ollama' ||
      (fallbackTarget !== null && fallbackTarget.kind === 'llm' && fallbackTarget.provider === 'ollama');
    if (allowOllama) {
      configuredProviders.add('ollama');
    }

    const primarySpec: CandidateModelSpec = {
      alias: request.primaryModel,
      provider: primaryTarget.provider,
      modelId: primaryTarget.modelId,
      isVisionCapable: isModelVisionCapable(
        primaryTarget.provider,
        request.primaryModel,
        primaryTarget.modelId,
      ),
      isAgentPrimary: true,
    };

    const fallbackSpec: CandidateModelSpec | null =
      fallbackTarget !== null && fallbackTarget.kind === 'llm'
        ? {
            alias: request.fallbackModel as string,
            provider: fallbackTarget.provider,
            modelId: fallbackTarget.modelId,
            isVisionCapable: isModelVisionCapable(
              fallbackTarget.provider,
              request.fallbackModel as string,
              fallbackTarget.modelId,
            ),
            isAgentFallback: true,
          }
        : null;

    const providerDefaults: Partial<Record<LlmProvider, CandidateModelSpec>> = {
      gemini: {
        alias: executionPurpose === 'vision' ? 'gemini-vision' : 'gemini-flash',
        provider: 'gemini',
        modelId:
          executionPurpose === 'vision' ? this.models.geminiVision : this.models.geminiFlash,
        isVisionCapable: true,
      },
      groq: {
        alias: 'groq',
        provider: 'groq',
        modelId: this.models.groqDefault,
        isVisionCapable: false,
      },
      ollama: {
        alias:
          executionPurpose === 'inner_fix' ||
          executionPurpose === 'coding' ||
          executionPurpose === 'escalate_retry'
            ? 'ollama/coder'
            : 'ollama/qwen',
        provider: 'ollama',
        modelId:
          executionPurpose === 'inner_fix' ||
          executionPurpose === 'coding' ||
          executionPurpose === 'escalate_retry'
            ? this.models.ollamaCoder
            : this.models.ollamaQwen,
        isVisionCapable: false,
      },
    };

    const tierResolution = resolveModelCandidates({
      roleKey: request.roleKey ?? 'agent',
      executionPurpose,
      primaryCandidate: primarySpec,
      fallbackCandidate: fallbackSpec,
      providerDefaults,
      configuredProviders,
      health: this.healthRegistry,
      estimatedTokens,
      tieringMode: this.tieringMode,
    });

    if (request.roleKey !== undefined || request.executionPurpose !== undefined) {
      console.info(tierResolution.summaryLog);
    }

    if (
      this.tieringMode === 'local_first' &&
      executionPurpose === 'vision' &&
      fallbackTarget !== null &&
      fallbackTarget.kind === 'dom_check_queue' &&
      !tierResolution.candidates.some((c) => c.provider === 'ollama' && c.isVisionCapable)
    ) {
      return {
        mode: 'dom_check_queue',
        content: '',
        provider: 'dom_check_queue',
        requestedModel: request.primaryModel,
        actualModel: 'dom_check_queue',
        usedFallback: true,
        fallbackReason: 'Local-first mode: Deterministic Playwright Audit (no local vision model)',
        durationMs: Date.now() - startTime,
      };
    }

    const failureReasons: string[] = [];
    const primaryPreflightReason = this.getPreflightSkipReason(primaryTarget.provider);
    if (primaryPreflightReason !== undefined) {
      failureReasons.push(primaryPreflightReason);
    }

    let lastError: LlmProviderError | null = null;

    for (const candidate of tierResolution.candidates) {
      if (request.abortSignal?.aborted) {
        throw createCallerAbortError();
      }

      const skipReason = this.getPreflightSkipReason(candidate.provider);
      if (skipReason !== undefined) {
        if (!failureReasons.includes(skipReason)) {
          failureReasons.push(skipReason);
        }
        continue;
      }

      const isPrimaryCandidate =
        candidate.provider === primaryTarget.provider && candidate.modelId === primaryTarget.modelId;

      // TPM pre-flight safety trim if this provider is about to exceed its safe input char window
      const safeMessages = candidate.exceedsSafeTpm
        ? this.compressMessagesForProvider(messages, candidate.provider)
        : messages;

      try {
        const invokeResult = await this.invokeLlmTarget(
          { kind: 'llm', provider: candidate.provider, modelId: candidate.modelId },
          safeMessages,
          request,
        );
        this.healthRegistry.recordSuccess(candidate.provider);
        const usedFallback = !isPrimaryCandidate;
        const fallbackReason =
          usedFallback && failureReasons.length > 0
            ? failureReasons.join('; ')
            : usedFallback
              ? candidate.reason
              : undefined;

        return {
          mode: 'llm',
          content: invokeResult.content,
          provider: candidate.provider,
          requestedModel: request.primaryModel,
          actualModel: invokeResult.actualModel,
          usedFallback,
          ...(fallbackReason !== undefined ? { fallbackReason } : {}),
          ...(invokeResult.usage !== undefined ? { usage: invokeResult.usage } : {}),
          durationMs: Date.now() - startTime,
        };
      } catch (error: unknown) {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const providerError = this.normalizeProviderError(candidate.provider, error);
        lastError = providerError;

        if (candidate.provider !== 'ollama') {
          const inferredCooldownMs = inferFailureCooldownMs(providerError);
          if (providerError.isRateLimit || inferredCooldownMs !== undefined) {
            this.healthRegistry.recordRateLimit(candidate.provider, {
              ...(inferredCooldownMs !== undefined ? { retryAfterMs: inferredCooldownMs } : {}),
              errorMessage: providerError.message,
            });
            const effectiveCooldownSec = Math.round(
              this.healthRegistry.getRemainingCooldownMs(candidate.provider) / 1_000,
            );
            console.warn(
              `[llm-fallback] ${candidate.provider}/${candidate.modelId} unavailable (` +
                `${providerError.statusCode ?? (providerError.isTimeout ? 'timeout' : 'error')}); ` +
                `cooling down ${effectiveCooldownSec}s -> shifting to next healthy provider (Local Ollama if ready).`,
            );
          } else {
            this.healthRegistry.recordError(candidate.provider, providerError.message);
          }
        } else if (providerError.isRateLimit) {
          this.healthRegistry.recordRateLimit('ollama', {
            ...(providerError.retryAfterMs !== undefined
              ? { retryAfterMs: providerError.retryAfterMs }
              : {}),
            errorMessage: providerError.message,
          });
        } else {
          this.healthRegistry.recordError('ollama', providerError.message);
        }

        failureReasons.push(`${candidate.provider}/${candidate.modelId}: ${providerError.message}`);

        if (
          isPrimaryCandidate &&
          !isFallbackEligibleError(providerError) &&
          request.fallbackModel === undefined
        ) {
          throw providerError;
        }
      }
    }

    if (fallbackTarget !== null && fallbackTarget.kind === 'dom_check_queue') {
      return {
        mode: 'dom_check_queue',
        content: '',
        provider: 'dom_check_queue',
        requestedModel: request.primaryModel,
        actualModel: 'dom_check_queue',
        usedFallback: true,
        fallbackReason:
          failureReasons.join('; ') || `Primary "${request.primaryModel}" unavailable.`,
        durationMs: Date.now() - startTime,
      };
    }

    throw new LlmProviderError({
      provider: lastError?.provider ?? primaryTarget.provider,
      ...(lastError?.statusCode !== undefined ? { statusCode: lastError.statusCode } : {}),
      isRateLimit: lastError?.isRateLimit ?? false,
      ...(lastError?.retryAfterMs !== undefined ? { retryAfterMs: lastError.retryAfterMs } : {}),
      isAuthError: lastError?.isAuthError ?? false,
      isTimeout: lastError?.isTimeout ?? false,
      isNetworkError: lastError?.isNetworkError ?? false,
      message:
        `Primary "${request.primaryModel}" unavailable (${failureReasons.join('; ') || 'no eligible provider'}). ` +
        `(Set GEMINI_API_KEY / GROQ_API_KEY in apps/worker/.env or start local Ollama.)`,
    });
  }

  private compressMessagesForProvider(
    messages: readonly LlmMessage[],
    provider: LlmProvider,
  ): readonly LlmMessage[] {
    const safeChars = PROVIDER_SAFE_INPUT_CHARS[provider];
    const cloned = [...messages];
    for (let i = cloned.length - 1; i >= 0; i -= 1) {
      const msg = cloned[i];
      if (msg !== undefined && msg.role === 'user' && typeof msg.content === 'string') {
        const budgeted = assembleBudgetedContext({
          taskAndErrors: msg.content,
          targetProvider: provider,
          maxTotalChars: Math.max(2_000, safeChars - 4_000),
        });
        if (budgeted.trimmedSections.length > 0) {
          console.info(
            `[context-guard] trimmed [${budgeted.trimmedSections.join(', ')}] to fit ${provider} budget (${budgeted.estimatedTokens} estTokens)`,
          );
          cloned[i] = { role: 'user', content: budgeted.assembledContext };
        }
        break;
      }
    }
    return cloned;
  }

  private getPreflightSkipReason(provider: LlmProvider): string | undefined {
    if (provider === 'gemini' && (this.geminiApiKey === undefined || this.geminiApiKey.length === 0)) {
      return 'Missing GEMINI_API_KEY';
    }
    if (provider === 'groq' && (this.groqApiKey === undefined || this.groqApiKey.length === 0)) {
      return 'Missing GROQ_API_KEY';
    }

    const remainingCooldownMs = this.healthRegistry.getRemainingCooldownMs(provider);
    if (remainingCooldownMs > 0) {
      return `Provider "${provider}" is in cooldown (${remainingCooldownMs}ms remaining)`;
    }

    return undefined;
  }

  private async invokeLlmTarget(
    target: Extract<ModelAliasTarget, { kind: 'llm' }>,
    messages: readonly LlmMessage[],
    request: LlmCompletionRequest,
  ): Promise<{ readonly content: string; readonly actualModel: string; readonly usage?: LlmTokenUsage }> {
    const timeoutMs =
      request.timeoutMs ??
      (target.provider === 'ollama' && this.defaultTimeoutMs >= 10_000
        ? Math.max(this.defaultTimeoutMs, LOCAL_OLLAMA_MIN_TIMEOUT_MS)
        : this.defaultTimeoutMs);

    if (target.provider === 'ollama') {
      const response = await this.rateLimiter.schedule('ollama', () =>
        this.ollamaClient.chat({
          model: target.modelId,
          messages,
          temperature: request.temperature,
          maxTokens: request.maxTokens,
          jsonMode: request.jsonMode,
          timeoutMs,
          ...(request.abortSignal !== undefined ? { abortSignal: request.abortSignal } : {}),
        }),
      );
      return {
        content: response.content,
        actualModel: response.model,
        ...(response.usage !== undefined ? { usage: response.usage } : {}),
      };
    }

    const endpoint = target.provider === 'gemini' ? GEMINI_OPENAI_ENDPOINT : GROQ_OPENAI_ENDPOINT;
    const apiKey = target.provider === 'gemini' ? this.geminiApiKey : this.groqApiKey;
    if (apiKey === undefined || apiKey.length === 0) {
      throw new LlmProviderError({
        provider: target.provider,
        message: `Missing API key for provider "${target.provider}".`,
        isAuthError: true,
      });
    }

    return this.rateLimiter.schedule(target.provider, async () => {
      const body: Record<string, unknown> = {
        model: target.modelId,
        messages,
      };
      if (request.temperature !== undefined) {
        body.temperature = request.temperature;
      }
      if (request.maxTokens !== undefined) {
        body.max_tokens = request.maxTokens;
      }
      if (request.jsonMode === true) {
        body.response_format = { type: 'json_object' };
      }

      if (request.abortSignal?.aborted) {
        throw createCallerAbortError();
      }

      const requestSignal =
        request.abortSignal !== undefined
          ? AbortSignal.any([AbortSignal.timeout(timeoutMs), request.abortSignal])
          : AbortSignal.timeout(timeoutMs);

      let response: Response;
      try {
        response = await this.fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: requestSignal,
        });
      } catch (error: unknown) {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const isTimeout =
          error instanceof Error &&
          (error.name === 'TimeoutError' || error.name === 'AbortError');
        const reason = error instanceof Error ? error.message : String(error);
        throw new LlmProviderError({
          provider: target.provider,
          message: `${target.provider} request failed: ${reason}`,
          isTimeout,
          isNetworkError: !isTimeout,
        });
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const isRateLimit = isRateLimitResponse(response.status, bodyText);
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const isAuthError = response.status === 401 || response.status === 403;

        throw new LlmProviderError({
          provider: target.provider,
          statusCode: response.status,
          isRateLimit,
          retryAfterMs,
          isAuthError,
          message: `${target.provider} HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
        });
      }

      const rawJson: unknown = await response.json();
      const parsed = parseCloudCompletionPayload(target.provider, rawJson);
      return {
        content: parsed.content,
        actualModel: target.modelId,
        ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
      };
    });
  }

  private normalizeProviderError(provider: LlmProvider, error: unknown): LlmProviderError {
    if (error instanceof LlmProviderError) {
      return error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    return new LlmProviderError({
      provider,
      message: `${provider} error: ${reason}`,
      isNetworkError: true,
    });
  }
}
