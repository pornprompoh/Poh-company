import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ModelRouter } from '../model-router.js';
import { OllamaClient } from '../ollama-client.js';
import { RateLimiter } from '../rate-limiter.js';

function createJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function createOpenAiBody(content: string): Record<string, unknown> {
  return {
    id: 'chatcmpl-test',
    choices: [{ index: 0, message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  };
}

describe('Phase 2 Step 2.2 — LLM Free-Tier Resilience', () => {
  describe('RateLimiter', () => {
    it('enforces per-provider spacing and tracks cooldown after 429', async () => {
      let virtualNow = 10_000;
      const sleptDurations: number[] = [];

      const limiter = new RateLimiter({
        providers: {
          gemini: { minIntervalMs: 1_000, requestsPerMinute: 10, defaultCooldownMs: 30_000 },
        },
        now: () => virtualNow,
        sleep: async (ms: number) => {
          sleptDurations.push(ms);
          virtualNow += ms;
        },
      });

      const executionOrder: number[] = [];
      await Promise.all([
        limiter.schedule('gemini', async () => {
          executionOrder.push(1);
        }),
        limiter.schedule('gemini', async () => {
          executionOrder.push(2);
        }),
      ]);

      assert.deepEqual(executionOrder, [1, 2]);
      assert.deepEqual(sleptDurations, [1_000]);

      assert.equal(limiter.isInCooldown('gemini'), false);
      limiter.markRateLimited('gemini', 45_000);
      assert.equal(limiter.isInCooldown('gemini'), true);
      assert.equal(limiter.getRemainingCooldownMs('gemini'), 45_000);

      virtualNow += 45_000;
      assert.equal(limiter.isInCooldown('gemini'), false);
    });
  });

  describe('OllamaClient', () => {
    it('sends OpenAI-compatible /v1/chat/completions payload and resolves closest local model', async () => {
      let capturedUrl = '';
      let capturedBody: Record<string, unknown> = {};

      const mockFetch: typeof fetch = async (input, init) => {
        capturedUrl = typeof input === 'string' ? input : input.toString();
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return createJsonResponse(createOpenAiBody('local ollama reply'));
      };

      const client = new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        fetchFn: mockFetch,
        listLocalModels: async () => ['qwen2.5-coder:14b', 'llama3.2:3b', 'qwen3:cloud'],
      });

      const res = await client.chat({
        model: 'qwen2.5-coder:7b',
        messages: [{ role: 'user', content: 'hello local' }],
        temperature: 0.2,
      });

      assert.equal(capturedUrl, 'http://127.0.0.1:11434/v1/chat/completions');
      assert.equal(capturedBody.model, 'qwen2.5-coder:14b');
      assert.equal(capturedBody.stream, false);
      assert.equal(res.provider, 'ollama');
      assert.equal(res.model, 'qwen2.5-coder:14b');
      assert.equal(capturedBody.reasoning_effort, undefined);
      assert.equal(res.content, 'local ollama reply');
      assert.equal(res.usage?.totalTokens, 30);
    });

    it('sets reasoning_effort="none" automatically when qwen3 is invoked with jsonMode: true so Ollama JSON mode never returns empty {}', async () => {
      let capturedBody: Record<string, unknown> = {};
      const mockFetch: typeof fetch = async (_input, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return createJsonResponse(createOpenAiBody('{"action":"route_next","nextNodeId":"pm_ba"}'));
      };

      const client = new OllamaClient({
        baseUrl: 'http://127.0.0.1:11434',
        fetchFn: mockFetch,
        listLocalModels: async () => ['qwen3:8b', 'qwen2.5-coder:7b'],
      });

      const res = await client.chat({
        model: 'qwen3:8b',
        messages: [{ role: 'user', content: 'route task' }],
        jsonMode: true,
      });

      assert.equal(capturedBody.model, 'qwen3:8b');
      assert.equal(capturedBody.reasoning_effort, 'none');
      assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
      assert.ok(res.content.includes('route_next'));
    });
  });

  describe('ModelRouter', () => {
    const createFastLimiter = (): RateLimiter =>
      new RateLimiter({
        providers: {
          gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 60_000 },
          groq: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 60_000 },
          ollama: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 15_000 },
        },
      });

    it('resolves all 9 seeded agent primary/fallback aliases accurately', () => {
      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          listLocalModels: async () => ['qwen2.5:7b'],
        }),
      });

      assert.deepEqual(router.resolveModelAlias('gemini-flash'), {
        kind: 'llm',
        provider: 'gemini',
        modelId: 'gemini-3.1-flash-lite',
      });
      assert.deepEqual(router.resolveModelAlias('gemini-pro-free'), {
        kind: 'llm',
        provider: 'gemini',
        modelId: 'gemini-3.5-flash',
      });
      assert.deepEqual(router.resolveModelAlias('gemini-vision'), {
        kind: 'llm',
        provider: 'gemini',
        modelId: 'gemini-3.1-flash-lite',
      });
      assert.deepEqual(router.resolveModelAlias('groq'), {
        kind: 'llm',
        provider: 'groq',
        modelId: 'openai/gpt-oss-120b',
      });
      assert.deepEqual(router.resolveModelAlias('ollama/qwen'), {
        kind: 'llm',
        provider: 'ollama',
        modelId: 'qwen2.5:7b',
      });
      assert.deepEqual(router.resolveModelAlias('ollama/coder'), {
        kind: 'llm',
        provider: 'ollama',
        modelId: 'qwen2.5-coder:7b',
      });
      assert.deepEqual(router.resolveModelAlias('ollama/lightweight'), {
        kind: 'llm',
        provider: 'ollama',
        modelId: 'qwen2.5:3b',
      });
      assert.deepEqual(router.resolveModelAlias('dom_check_queue'), {
        kind: 'dom_check_queue',
      });
    });

    it('calls primary Gemini/Groq model directly when healthy (usedFallback: false)', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        calledUrls.push(typeof input === 'string' ? input : input.toString());
        return createJsonResponse(createOpenAiBody('gemini primary ok'));
      };

      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => ['qwen2.5:7b'],
        }),
        geminiApiKey: 'test-gemini-key',
        groqApiKey: 'test-groq-key',
        fetchFn: mockFetch,
      });

      const result = await router.complete({
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'write spec' }],
      });

      assert.equal(result.mode, 'llm');
      assert.equal(result.provider, 'gemini');
      assert.equal(result.usedFallback, false);
      assert.equal(result.content, 'gemini primary ok');
      assert.equal(calledUrls.length, 1);
      assert.ok(calledUrls[0]?.includes('generativelanguage.googleapis.com'));
    });

    it('records cooldown on 429, switches to fallback, and skips primary on subsequent request', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);

        if (url.includes('generativelanguage.googleapis.com')) {
          return createJsonResponse(
            { error: { message: 'RESOURCE_EXHAUSTED: free tier quota exceeded' } },
            429,
            { 'Retry-After': '60' },
          );
        }
        return createJsonResponse(createOpenAiBody('groq fallback ok'));
      };

      const limiter = createFastLimiter();
      const router = new ModelRouter({
        rateLimiter: limiter,
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => ['qwen2.5:7b'],
        }),
        geminiApiKey: 'test-gemini-key',
        groqApiKey: 'test-groq-key',
        fetchFn: mockFetch,
      });

      // First call: tries Gemini -> 429 -> marks cooldown -> falls back to Groq
      const first = await router.complete({
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'task 1' }],
      });
      assert.equal(first.provider, 'groq');
      assert.equal(first.usedFallback, true);
      assert.equal(first.content, 'groq fallback ok');
      assert.equal(limiter.isInCooldown('gemini'), true);
      assert.equal(calledUrls.length, 2);

      // Second call: Gemini is in cooldown -> skips Gemini completely -> hits Groq directly
      const second = await router.complete({
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'task 2' }],
      });
      assert.equal(second.provider, 'groq');
      assert.equal(second.usedFallback, true);
      assert.ok(second.fallbackReason?.includes('cooldown'));
      assert.equal(calledUrls.length, 3);
      assert.ok(calledUrls[2]?.includes('api.groq.com'));
    });

    it('returns dom_check_queue mode when gemini-vision hits 429 quota limit', async () => {
      const mockFetch: typeof fetch = async () =>
        createJsonResponse({ error: { message: 'Quota exceeded' } }, 429);

      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => [],
        }),
        geminiApiKey: 'test-gemini-key',
        fetchFn: mockFetch,
      });

      const result = await router.complete({
        primaryModel: 'gemini-vision',
        fallbackModel: 'dom_check_queue',
        messages: [{ role: 'user', content: 'inspect screenshot' }],
        imagesBase64Webp: ['UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='],
      });

      assert.equal(result.mode, 'dom_check_queue');
      assert.equal(result.provider, 'dom_check_queue');
      assert.equal(result.actualModel, 'dom_check_queue');
      assert.equal(result.usedFallback, true);
      assert.ok(result.fallbackReason !== undefined);
    });

    it('skips missing Cloud API key and falls back to Ollama automatically without crashing', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);
        return createJsonResponse(createOpenAiBody('ollama local fallback ok'));
      };

      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => ['qwen2.5-coder:7b'],
        }),
        // Intentionally omit geminiApiKey and groqApiKey
        fetchFn: mockFetch,
      });

      const result = await router.complete({
        primaryModel: 'gemini-pro-free',
        fallbackModel: 'ollama/coder',
        messages: [{ role: 'user', content: 'design schema' }],
      });

      assert.equal(result.mode, 'llm');
      assert.equal(result.provider, 'ollama');
      assert.equal(result.actualModel, 'qwen2.5-coder:7b');
      assert.equal(result.usedFallback, true);
      assert.ok(result.fallbackReason?.includes('Missing GEMINI_API_KEY'));
      assert.equal(calledUrls.length, 1);
      assert.ok(calledUrls[0]?.includes('127.0.0.1:11434/v1/chat/completions'));
    });

    it('falls back to cross-cloud Groq when Gemini returns HTTP 404/503 and local Ollama is offline', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);
        if (url.includes('generativelanguage.googleapis.com')) {
          return createJsonResponse({ error: { message: 'Model no longer available' } }, 404);
        }
        return createJsonResponse(createOpenAiBody('groq cross-cloud ok'));
      };

      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => [], // Ollama offline / no local models
        }),
        geminiApiKey: 'test-gemini-key',
        groqApiKey: 'test-groq-key',
        fetchFn: mockFetch,
      });

      const result = await router.complete({
        primaryModel: 'gemini-flash',
        fallbackModel: 'ollama/qwen',
        messages: [{ role: 'user', content: 'route task' }],
      });

      assert.equal(result.mode, 'llm');
      assert.equal(result.provider, 'groq');
      assert.equal(result.usedFallback, true);
      assert.equal(result.content, 'groq cross-cloud ok');
      assert.ok(calledUrls.some((u) => u.includes('api.groq.com')));
    });

    it('shifts seamlessly to Local Ollama when Gemini (503) and Groq (413 TPM) fail, and keeps routing locally on subsequent calls', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);
        if (url.includes('generativelanguage.googleapis.com')) {
          return createJsonResponse(
            { error: { code: 503, message: 'This model is currently experiencing high demand.' } },
            503,
          );
        }
        if (url.includes('api.groq.com')) {
          return createJsonResponse(
            { error: { message: 'Request too large for model: Limit 8000, Requested 8500 (TPM)' } },
            413,
          );
        }
        return createJsonResponse(createOpenAiBody('local ollama seamless takeover'));
      };

      const limiter = createFastLimiter();
      const router = new ModelRouter({
        rateLimiter: limiter,
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => ['qwen2.5:7b', 'qwen2.5-coder:7b'],
        }),
        geminiApiKey: 'test-gemini-key',
        groqApiKey: 'test-groq-key',
        fetchFn: mockFetch,
      });

      const first = await router.complete({
        roleKey: 'frontend_dev',
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'build UI' }],
      });
      assert.equal(first.provider, 'ollama');
      assert.equal(first.actualModel, 'qwen2.5-coder:7b');
      assert.equal(first.usedFallback, true);
      assert.equal(first.content, 'local ollama seamless takeover');
      assert.equal(limiter.isInCooldown('gemini'), true);
      assert.equal(limiter.isInCooldown('groq'), true);

      // Next request immediately skips BOTH failing Cloud providers and hits Local Ollama directly (1 request only)
      calledUrls.length = 0;
      const second = await router.complete({
        roleKey: 'backend_dev',
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'build server' }],
      });
      assert.equal(second.provider, 'ollama');
      assert.equal(calledUrls.length, 1);
      assert.ok(calledUrls[0]?.includes('127.0.0.1:11434'));
    });

    it('local_first mode prefers Local Ollama with zero Cloud calls and uses dom_check_queue cleanly for Visual Reviewer', async () => {
      const calledUrls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        calledUrls.push(url);
        return createJsonResponse(createOpenAiBody('local-first reply'));
      };

      const router = new ModelRouter({
        rateLimiter: createFastLimiter(),
        ollamaClient: new OllamaClient({
          baseUrl: 'http://127.0.0.1:11434',
          fetchFn: mockFetch,
          listLocalModels: async () => ['qwen2.5:7b', 'qwen2.5-coder:7b'],
        }),
        geminiApiKey: 'test-gemini-key',
        groqApiKey: 'test-groq-key',
        tieringMode: 'local_first',
        fetchFn: mockFetch,
      });

      const textResult = await router.complete({
        roleKey: 'ceo_manager',
        primaryModel: 'gemini-flash',
        fallbackModel: 'groq',
        messages: [{ role: 'user', content: 'route task locally' }],
      });
      assert.equal(textResult.provider, 'ollama');
      assert.equal(calledUrls.length, 1);
      assert.ok(calledUrls[0]?.includes('127.0.0.1:11434'));

      calledUrls.length = 0;
      const visionResult = await router.complete({
        roleKey: 'visual_reviewer',
        primaryModel: 'gemini-vision',
        fallbackModel: 'dom_check_queue',
        messages: [{ role: 'user', content: 'check layout' }],
        imagesBase64Webp: ['UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='],
      });
      assert.equal(visionResult.mode, 'dom_check_queue');
      assert.equal(calledUrls.length, 0);
      assert.ok(visionResult.fallbackReason?.includes('Local-first mode'));
    });
  });
});
