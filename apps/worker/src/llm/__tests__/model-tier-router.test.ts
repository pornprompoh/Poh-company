import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveModelCandidates,
  type CandidateModelSpec,
} from '../model-tier-router.js';
import {
  PROVIDER_SAFE_INPUT_TOKENS,
  ProviderHealthRegistry,
  estimateTokenCount,
  inferFailureCooldownMs,
} from '../provider-health.js';
import { RateLimiter, type LlmProvider } from '../rate-limiter.js';

const DEFAULTS: Partial<Record<LlmProvider, CandidateModelSpec>> = {
  gemini: {
    alias: 'gemini-flash',
    provider: 'gemini',
    modelId: 'gemini-3.1-flash-lite',
    isVisionCapable: true,
  },
  groq: {
    alias: 'groq',
    provider: 'groq',
    modelId: 'openai/gpt-oss-120b',
    isVisionCapable: false,
  },
  ollama: {
    alias: 'ollama/coder',
    provider: 'ollama',
    modelId: 'qwen2.5-coder:7b',
    isVisionCapable: false,
  },
};

test('ProviderHealthRegistry tracks cooldowns with exponential backoff, syncs RateLimiter, and auto-recovers', () => {
  let fakeNow = 1_000_000;
  const limiter = new RateLimiter({
    now: () => fakeNow,
    providers: {
      gemini: { minIntervalMs: 0, requestsPerMinute: 100, defaultCooldownMs: 30_000 },
    },
  });
  const health = new ProviderHealthRegistry({ rateLimiter: limiter, now: () => fakeNow });

  assert.equal(health.isProviderAvailable('gemini'), true);
  assert.equal(estimateTokenCount('abcd'.repeat(100)), Math.ceil(400 / 3.8));

  health.recordRateLimit('gemini', { retryAfterMs: 30_000, errorMessage: '429 quota' });
  assert.equal(health.isProviderAvailable('gemini'), false);
  assert.equal(health.getRemainingCooldownMs('gemini'), 30_000);
  assert.equal(limiter.isInCooldown('gemini'), true);

  health.recordRateLimit('groq', { retryAfterMs: 10_000, errorMessage: '429 tpm' });
  assert.equal(health.getShortestCooldownMs(['gemini', 'groq']), 10_000);

  // Advance clock past groq cooldown -> groq becomes available again automatically
  fakeNow += 12_000;
  assert.equal(health.isProviderAvailable('groq'), true);
  assert.equal(health.isProviderAvailable('gemini'), false);

  health.recordSuccess('gemini');
  assert.equal(health.getSnapshot('gemini').consecutive429s, 0);
});

test('model-tier-router honors strict_agent_config verbatim and conserves Cloud quota via Ollama on auto inner_fix', () => {
  const health = new ProviderHealthRegistry();
  const configured = new Set<LlmProvider>(['gemini', 'groq', 'ollama']);

  // 1. strict_agent_config keeps exact primary -> fallback order
  const strict = resolveModelCandidates({
    roleKey: 'frontend_dev',
    executionPurpose: 'inner_fix',
    primaryCandidate: DEFAULTS.gemini!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: 1_500,
    tieringMode: 'strict_agent_config',
  });
  assert.equal(strict.candidates[0]?.provider, 'gemini');
  assert.equal(strict.candidates[1]?.provider, 'groq');

  // 2. auto mode for inner_fix promotes healthy local Ollama first to save Cloud quota
  const autoInnerFix = resolveModelCandidates({
    roleKey: 'frontend_dev',
    executionPurpose: 'inner_fix',
    primaryCandidate: DEFAULTS.gemini!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: 1_500,
    tieringMode: 'auto',
  });
  assert.equal(autoInnerFix.candidates[0]?.provider, 'ollama');
  assert.ok(autoInnerFix.summaryLog.includes('[llm-tier]'));
});

test('model-tier-router skips cooled-down provider, demotes Groq above 6,200 TPM safe cap, and enforces Vision Lock', () => {
  let fakeNow = 500_000;
  const health = new ProviderHealthRegistry({ now: () => fakeNow });
  const configured = new Set<LlmProvider>(['gemini', 'groq', 'ollama']);

  // 1. Cooldown avoidance: gemini in cooldown -> immediately chooses groq
  health.recordRateLimit('gemini', { retryAfterMs: 60_000 });
  const avoidCooldown = resolveModelCandidates({
    roleKey: 'architect',
    executionPurpose: 'planning',
    primaryCandidate: DEFAULTS.gemini!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: 2_000,
    tieringMode: 'auto',
  });
  assert.equal(avoidCooldown.candidates[0]?.provider, 'groq');

  // 2. TPM overflow bypass: groq is primary, but request is 7,500 tokens (> 6,200 groq safe cap) -> demotes groq behind healthy ollama/gemini
  health.recordSuccess('gemini');
  const tpmBypass = resolveModelCandidates({
    roleKey: 'backend_dev',
    executionPurpose: 'coding',
    primaryCandidate: DEFAULTS.groq!,
    fallbackCandidate: DEFAULTS.gemini!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: PROVIDER_SAFE_INPUT_TOKENS.groq + 1_300,
    tieringMode: 'auto',
  });
  assert.notEqual(tpmBypass.candidates[0]?.provider, 'groq');
  assert.equal(tpmBypass.candidates[0]?.provider, 'gemini');

  // 3. Vision Lock: vision requests NEVER route to text-only groq or ollama
  const visionOnly = resolveModelCandidates({
    roleKey: 'visual_reviewer',
    executionPurpose: 'vision',
    primaryCandidate: DEFAULTS.gemini!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: new Set<LlmProvider>(['groq', 'ollama']),
    health,
    estimatedTokens: 1_200,
    tieringMode: 'auto',
  });
  assert.equal(visionOnly.candidates.length, 0);
});

test('model-tier-router escalates repeat retries (escalate_retry) to healthy Cloud above local Ollama 7B and fast-tracks ceo_manager past cooldowns', () => {
  const health = new ProviderHealthRegistry();
  const configured = new Set<LlmProvider>(['gemini', 'groq', 'ollama']);

  // 1. Even if agent primary is local ollama/coder, escalate_retry puts healthy Cloud models first
  const escalated = resolveModelCandidates({
    roleKey: 'frontend_dev',
    executionPurpose: 'escalate_retry',
    primaryCandidate: DEFAULTS.ollama!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: 2_000,
    tieringMode: 'auto',
  });
  assert.notEqual(escalated.candidates[0]?.provider, 'ollama');
  assert.ok(
    escalated.candidates[0]?.provider === 'gemini' || escalated.candidates[0]?.provider === 'groq',
  );

  // 2. Single-provider fallback safety (Ollama-only machine): escalate_retry still succeeds cleanly
  const singleProvider = resolveModelCandidates({
    roleKey: 'frontend_dev',
    executionPurpose: 'escalate_retry',
    primaryCandidate: DEFAULTS.ollama!,
    providerDefaults: DEFAULTS,
    configuredProviders: new Set<LlmProvider>(['ollama']),
    health,
    estimatedTokens: 2_000,
    tieringMode: 'auto',
  });
  assert.equal(singleProvider.candidates.length, 1);
  assert.equal(singleProvider.candidates[0]?.provider, 'ollama');

  // 3. ceo_manager fast-track skips cooled-down primary provider immediately for healthy alternative
  health.recordRateLimit('gemini', { retryAfterMs: 45_000 });
  const ceoFast = resolveModelCandidates({
    roleKey: 'ceo_manager',
    executionPurpose: 'planning',
    primaryCandidate: DEFAULTS.gemini!,
    fallbackCandidate: DEFAULTS.groq!,
    providerDefaults: DEFAULTS,
    configuredProviders: configured,
    health,
    estimatedTokens: 700,
    tieringMode: 'auto',
  });
  assert.equal(ceoFast.candidates[0]?.provider, 'groq');
  assert.ok(ceoFast.candidates[0]?.reason.includes('ceo_fast_track_healthy_provider'));
});

test('model-tier-router supports local_first mode and inferFailureCooldownMs differentiates daily vs transient cloud failures', () => {
  const health = new ProviderHealthRegistry();
  const configured = new Set<LlmProvider>(['gemini', 'groq', 'ollama']);

  for (const purpose of ['planning', 'coding', 'review', 'escalate_retry'] as const) {
    const res = resolveModelCandidates({
      roleKey: purpose === 'planning' ? 'ceo_manager' : 'frontend_dev',
      executionPurpose: purpose,
      primaryCandidate: DEFAULTS.gemini!,
      fallbackCandidate: DEFAULTS.groq!,
      providerDefaults: DEFAULTS,
      configuredProviders: configured,
      health,
      estimatedTokens: 2_000,
      tieringMode: 'local_first',
    });
    assert.equal(res.candidates[0]?.provider, 'ollama');
    assert.equal(res.candidates[0]?.reason, 'local_first_ollama');
  }

  assert.equal(
    inferFailureCooldownMs({
      statusCode: 429,
      isRateLimit: true,
      isTimeout: false,
      isNetworkError: false,
      isAuthError: false,
      message: 'Quota exceeded for metric: GenerateRequestsPerDay free tier',
    }),
    600_000,
  );
  assert.equal(
    inferFailureCooldownMs({
      statusCode: 502,
      isRateLimit: false,
      isTimeout: false,
      isNetworkError: false,
      isAuthError: false,
      message: 'Bad Gateway',
    }),
    45_000,
  );
  assert.equal(
    inferFailureCooldownMs({
      statusCode: 403,
      isRateLimit: false,
      isTimeout: false,
      isNetworkError: false,
      isAuthError: true,
      message: 'Forbidden',
    }),
    300_000,
  );
});
