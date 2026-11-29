import {
  DEFAULT_LLM_MODELS,
  type LlmModelOverrides,
} from '../config/env-loader.js';
import {
  type LlmMessage,
  type LlmMessageContentPart,
  type LlmTokenUsage,
  type OllamaClient,
} from './ollama-client.js';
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
  if (error.statusCode === 404) {
    return true;
  }
  return error.statusCode !== undefined && error.statusCode >= 500;
}

export class ModelRouter {
  private readonly rateLimiter: RateLimiter;
  private readonly ollamaClient: OllamaClient;
  private readonly geminiApiKey: string | undefined;
  private readonly groqApiKey: string | undefined;
  private readonly models: LlmModelOverrides;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;

  public constructor(options: ModelRouterOptions) {
    this.rateLimiter = options.rateLimiter;
    this.ollamaClient = options.ollamaClient;
    this.geminiApiKey = options.geminiApiKey;
    this.groqApiKey = options.groqApiKey;
    this.models = { ...DEFAULT_LLM_MODELS, ...options.modelOverrides };
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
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

    let fallbackReason: string | undefined;

    const preflightSkipReason = this.getPreflightSkipReason(primaryTarget.provider);
    if (preflightSkipReason !== undefined) {
      fallbackReason = preflightSkipReason;
    } else {
      try {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const primaryResult = await this.invokeLlmTarget(primaryTarget, messages, request);
        return {
          mode: 'llm',
          content: primaryResult.content,
          provider: primaryTarget.provider,
          requestedModel: request.primaryModel,
          actualModel: primaryResult.actualModel,
          usedFallback: false,
          ...(primaryResult.usage !== undefined ? { usage: primaryResult.usage } : {}),
          durationMs: Date.now() - startTime,
        };
      } catch (error: unknown) {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const providerError = this.normalizeProviderError(primaryTarget.provider, error);
        if (providerError.isRateLimit) {
          this.rateLimiter.markRateLimited(primaryTarget.provider, providerError.retryAfterMs);
        }

        if (!isFallbackEligibleError(providerError) || request.fallbackModel === undefined) {
          throw providerError;
        }

        fallbackReason = providerError.message;
      }
    }

    if (request.fallbackModel === undefined) {
      throw new LlmProviderError({
        provider: primaryTarget.provider,
        message: fallbackReason ?? `Primary model "${request.primaryModel}" unavailable and no fallback configured.`,
      });
    }

    return this.executeFallback(
      request,
      messages,
      primaryTarget.provider,
      fallbackReason,
      startTime,
    );
  }

  private async executeFallback(
    request: LlmCompletionRequest,
    messages: readonly LlmMessage[],
    primaryTargetProvider: LlmProvider,
    primaryFailureReason: string,
    startTime: number,
  ): Promise<LlmCompletionResult> {
    const fallbackAlias = request.fallbackModel as string;
    const fallbackTarget = this.resolveModelAlias(fallbackAlias);

    if (fallbackTarget.kind === 'dom_check_queue') {
      return {
        mode: 'dom_check_queue',
        content: '',
        provider: 'dom_check_queue',
        requestedModel: request.primaryModel,
        actualModel: 'dom_check_queue',
        usedFallback: true,
        fallbackReason: primaryFailureReason,
        durationMs: Date.now() - startTime,
      };
    }

    const allowEmergency = request.allowOllamaEmergencyFallback ?? true;
    const fallbackSkipReason = this.getPreflightSkipReason(fallbackTarget.provider);

    if (fallbackSkipReason === undefined) {
      try {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const fallbackResult = await this.invokeLlmTarget(fallbackTarget, messages, request);
        return {
          mode: 'llm',
          content: fallbackResult.content,
          provider: fallbackTarget.provider,
          requestedModel: request.primaryModel,
          actualModel: fallbackResult.actualModel,
          usedFallback: true,
          fallbackReason: primaryFailureReason,
          ...(fallbackResult.usage !== undefined ? { usage: fallbackResult.usage } : {}),
          durationMs: Date.now() - startTime,
        };
      } catch (error: unknown) {
        if (request.abortSignal?.aborted) {
          throw createCallerAbortError();
        }
        const providerError = this.normalizeProviderError(fallbackTarget.provider, error);
        if (providerError.isRateLimit) {
          this.rateLimiter.markRateLimited(fallbackTarget.provider, providerError.retryAfterMs);
        }

        if (!allowEmergency || fallbackTarget.provider === 'ollama') {
          const crossCloud = await this.tryCrossCloudFallback(
            request,
            messages,
            primaryTargetProvider,
            `${primaryFailureReason}; fallback ${fallbackAlias} failed: ${providerError.message}`,
            startTime,
          );
          if (crossCloud !== null) {
            return crossCloud;
          }

          throw new LlmProviderError({
            provider: providerError.provider,
            ...(providerError.statusCode !== undefined
              ? { statusCode: providerError.statusCode }
              : {}),
            isRateLimit: providerError.isRateLimit,
            ...(providerError.retryAfterMs !== undefined
              ? { retryAfterMs: providerError.retryAfterMs }
              : {}),
            isAuthError: providerError.isAuthError,
            isTimeout: providerError.isTimeout,
            isNetworkError: providerError.isNetworkError,
            message:
              `Primary "${request.primaryModel}" unavailable (${primaryFailureReason}); ` +
              `fallback "${fallbackAlias}" failed: ${providerError.message} ` +
              `(Set GEMINI_API_KEY / GROQ_API_KEY in apps/worker/.env or start local Ollama.)`,
          });
        }

        return this.executeOllamaEmergencyFallback(
          request,
          messages,
          `${primaryFailureReason}; fallback ${fallbackAlias} failed: ${providerError.message}`,
          startTime,
        );
      }
    }

    if (allowEmergency && fallbackTarget.provider !== 'ollama') {
      return this.executeOllamaEmergencyFallback(
        request,
        messages,
        `${primaryFailureReason}; fallback ${fallbackAlias} skipped: ${fallbackSkipReason}`,
        startTime,
      );
    }

    throw new LlmProviderError({
      provider: fallbackTarget.provider,
      message: `${primaryFailureReason}; fallback ${fallbackAlias} unavailable: ${fallbackSkipReason}`,
    });
  }

  private async tryCrossCloudFallback(
    request: LlmCompletionRequest,
    messages: readonly LlmMessage[],
    failedPrimaryProvider: LlmProvider,
    combinedReason: string,
    startTime: number,
  ): Promise<LlmCompletionResult | null> {
    const hasImages =
      request.imagesBase64Webp !== undefined && request.imagesBase64Webp.length > 0;

    // Cross-cloud free fallback when local Ollama is offline:
    // Gemini (non-vision) -> Groq, or Groq -> Gemini Flash
    const candidateTarget: Extract<ModelAliasTarget, { kind: 'llm' }> | null =
      failedPrimaryProvider === 'gemini' && !hasImages
        ? { kind: 'llm', provider: 'groq', modelId: this.models.groqDefault }
        : failedPrimaryProvider === 'groq'
          ? { kind: 'llm', provider: 'gemini', modelId: this.models.geminiFlash }
          : null;

    if (candidateTarget === null) {
      return null;
    }

    if (this.getPreflightSkipReason(candidateTarget.provider) !== undefined) {
      return null;
    }

    try {
      const result = await this.invokeLlmTarget(candidateTarget, messages, request);
      return {
        mode: 'llm',
        content: result.content,
        provider: candidateTarget.provider,
        requestedModel: request.primaryModel,
        actualModel: result.actualModel,
        usedFallback: true,
        fallbackReason: combinedReason,
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
        durationMs: Date.now() - startTime,
      };
    } catch {
      return null;
    }
  }

  private async executeOllamaEmergencyFallback(
    request: LlmCompletionRequest,
    messages: readonly LlmMessage[],
    combinedReason: string,
    startTime: number,
  ): Promise<LlmCompletionResult> {
    const emergencyTarget: Extract<ModelAliasTarget, { kind: 'llm' }> = {
      kind: 'llm',
      provider: 'ollama',
      modelId: this.models.ollamaQwen,
    };

    try {
      const result = await this.invokeLlmTarget(emergencyTarget, messages, request);
      return {
        mode: 'llm',
        content: result.content,
        provider: 'ollama',
        requestedModel: request.primaryModel,
        actualModel: result.actualModel,
        usedFallback: true,
        fallbackReason: combinedReason,
        ...(result.usage !== undefined ? { usage: result.usage } : {}),
        durationMs: Date.now() - startTime,
      };
    } catch (error: unknown) {
      const ollamaError = this.normalizeProviderError('ollama', error);
      throw new LlmProviderError({
        provider: 'ollama',
        isNetworkError: ollamaError.isNetworkError,
        isTimeout: ollamaError.isTimeout,
        message:
          `Primary "${request.primaryModel}" unavailable (${combinedReason}); ` +
          `emergency Ollama fallback failed: ${ollamaError.message} ` +
          `(Set GEMINI_API_KEY / GROQ_API_KEY in apps/worker/.env or start local Ollama.)`,
      });
    }
  }

  private getPreflightSkipReason(provider: LlmProvider): string | undefined {
    if (provider === 'gemini' && (this.geminiApiKey === undefined || this.geminiApiKey.length === 0)) {
      return 'Missing GEMINI_API_KEY';
    }
    if (provider === 'groq' && (this.groqApiKey === undefined || this.groqApiKey.length === 0)) {
      return 'Missing GROQ_API_KEY';
    }

    const remainingCooldownMs = this.rateLimiter.getRemainingCooldownMs(provider);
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
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;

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
