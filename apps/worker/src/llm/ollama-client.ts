import {
  OllamaDetector,
  isRemoteOrCloudOllamaModel,
} from '../core/ollama-detector.js';
import {
  LlmProviderError,
  isRateLimitResponse,
  parseRetryAfterMs,
} from './rate-limiter.js';

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MODEL_CACHE_TTL_MS = 30_000;

export type LlmRole = 'system' | 'user' | 'assistant';

export type LlmMessageContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image_url'; readonly image_url: { readonly url: string } };

export interface LlmMessage {
  readonly role: LlmRole;
  readonly content: string | readonly LlmMessageContentPart[];
}

export interface LlmTokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export interface OllamaClientOptions {
  readonly baseUrl: string;
  readonly fetchFn?: typeof fetch;
  readonly listLocalModels?: () => Promise<string[]>;
  readonly defaultTimeoutMs?: number;
  readonly modelCacheTtlMs?: number;
}

export interface OllamaChatRequest {
  readonly model: string;
  readonly messages: readonly LlmMessage[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly jsonMode?: boolean;
  readonly timeoutMs?: number;
  readonly abortSignal?: AbortSignal;
}

export interface OllamaChatResponse {
  readonly content: string;
  readonly requestedModel: string;
  readonly model: string;
  readonly provider: 'ollama';
  readonly usage?: LlmTokenUsage;
  readonly durationMs: number;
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

function parseOpenAiCompletionPayload(
  payload: unknown,
): { readonly content: string; readonly usage?: LlmTokenUsage } {
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0) {
    throw new Error('Malformed OpenAI-compatible response: missing choices array.');
  }

  const firstChoice = payload.choices[0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
    throw new Error('Malformed OpenAI-compatible response: missing choices[0].message.');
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

function normalizeModelName(name: string): string {
  return name.trim().toLowerCase();
}

function extractModelBaseName(name: string): string {
  const lower = normalizeModelName(name);
  const colonIndex = lower.indexOf(':');
  return colonIndex === -1 ? lower : lower.slice(0, colonIndex);
}

function selectBestLocalModel(requestedModel: string, installedLocalModels: readonly string[]): string {
  const requestedLower = normalizeModelName(requestedModel);
  const requestedBase = extractModelBaseName(requestedModel);

  // 1. Exact match
  const exact = installedLocalModels.find((m) => normalizeModelName(m) === requestedLower);
  if (exact !== undefined) {
    return exact;
  }

  // 2. Same base name (e.g., qwen2.5-coder:7b -> qwen2.5-coder:latest or qwen2.5-coder:14b)
  const sameBase = installedLocalModels.find((m) => extractModelBaseName(m) === requestedBase);
  if (sameBase !== undefined) {
    return sameBase;
  }

  // 3. Prefix match on base name (e.g., qwen2.5 -> qwen2.5-coder:7b)
  const prefixMatch = installedLocalModels.find((m) => {
    const installedBase = extractModelBaseName(m);
    return installedBase.startsWith(requestedBase) || requestedBase.startsWith(installedBase);
  });
  if (prefixMatch !== undefined) {
    return prefixMatch;
  }

  // 4. First installed local model as safe fallback
  const fallback = installedLocalModels[0];
  if (fallback === undefined) {
    throw new LlmProviderError({
      provider: 'ollama',
      message: 'No local Ollama models are installed.',
      isNetworkError: true,
    });
  }
  return fallback;
}

export class OllamaClient {
  private readonly completionsEndpoint: string;
  private readonly fetchFn: typeof fetch;
  private readonly listLocalModelsFn: () => Promise<string[]>;
  private readonly defaultTimeoutMs: number;
  private readonly modelCacheTtlMs: number;

  private cachedModels: string[] | null = null;
  private cacheUpdatedAtMs = 0;

  public constructor(options: OllamaClientOptions) {
    const normalizedBase = options.baseUrl.replace(/\/+$/, '');
    this.completionsEndpoint = `${normalizedBase}/v1/chat/completions`;
    this.fetchFn = options.fetchFn ?? fetch;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.modelCacheTtlMs = options.modelCacheTtlMs ?? DEFAULT_MODEL_CACHE_TTL_MS;

    if (options.listLocalModels !== undefined) {
      this.listLocalModelsFn = options.listLocalModels;
    } else {
      const detector = new OllamaDetector({ baseUrl: normalizedBase });
      this.listLocalModelsFn = () => detector.detectModels();
    }
  }

  public async getAvailableLocalModels(forceRefresh = false): Promise<string[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedModels !== null &&
      now - this.cacheUpdatedAtMs < this.modelCacheTtlMs
    ) {
      return this.cachedModels;
    }

    const detected = await this.listLocalModelsFn();
    // Enforce zero-cost local-only guardrail even if custom listLocalModels is injected
    const safeLocalModels = detected.filter(
      (modelName) => !isRemoteOrCloudOllamaModel({}, modelName),
    );

    this.cachedModels = safeLocalModels;
    this.cacheUpdatedAtMs = now;
    return safeLocalModels;
  }

  public async resolveModel(requestedModel: string): Promise<string> {
    if (isRemoteOrCloudOllamaModel({}, requestedModel)) {
      throw new LlmProviderError({
        provider: 'ollama',
        message: `Blocked cloud Ollama model "${requestedModel}" (zero-cost local-only guardrail).`,
      });
    }

    const installed = await this.getAvailableLocalModels();
    if (installed.length === 0) {
      throw new LlmProviderError({
        provider: 'ollama',
        message: `Ollama has no local models available or is not running at ${this.completionsEndpoint}.`,
        isNetworkError: true,
      });
    }

    return selectBestLocalModel(requestedModel, installed);
  }

  public async chat(request: OllamaChatRequest): Promise<OllamaChatResponse> {
    const startTime = Date.now();
    const resolvedModel = await this.resolveModel(request.model);
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;

    const payload: Record<string, unknown> = {
      model: resolvedModel,
      messages: request.messages,
      stream: false,
    };

    if (request.temperature !== undefined) {
      payload.temperature = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      payload.max_tokens = request.maxTokens;
    }
    if (request.jsonMode === true) {
      payload.response_format = { type: 'json_object' };
      // Qwen3 / DeepSeek-R1 reasoning conflicts with Ollama JSON grammar unless reasoning_effort='none'
      if (/(?:^|[/:_-])(?:qwen3|deepseek-r1)(?:[:_-]|$)/i.test(resolvedModel)) {
        payload.reasoning_effort = 'none';
      }
    }

    if (request.abortSignal?.aborted) {
      const abortErr = new Error('Ollama request aborted by caller.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const requestSignal =
      request.abortSignal !== undefined
        ? AbortSignal.any([AbortSignal.timeout(timeoutMs), request.abortSignal])
        : AbortSignal.timeout(timeoutMs);

    let response: Response;
    try {
      response = await this.fetchFn(this.completionsEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: requestSignal,
      });
    } catch (error: unknown) {
      if (request.abortSignal?.aborted) {
        const abortErr = new Error('Ollama request aborted by caller.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const isTimeout =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmProviderError({
        provider: 'ollama',
        message: `Ollama request failed: ${reason}`,
        isTimeout,
        isNetworkError: !isTimeout,
      });
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const isRateLimit = isRateLimitResponse(response.status, bodyText);
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      throw new LlmProviderError({
        provider: 'ollama',
        statusCode: response.status,
        isRateLimit,
        retryAfterMs,
        message: `Ollama HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
      });
    }

    const rawJson: unknown = await response.json();
    const { content, usage } = parseOpenAiCompletionPayload(rawJson);

    return {
      content,
      requestedModel: request.model,
      model: resolvedModel,
      provider: 'ollama',
      ...(usage !== undefined ? { usage } : {}),
      durationMs: Date.now() - startTime,
    };
  }
}
