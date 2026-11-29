import {
  PROVIDER_SAFE_INPUT_TOKENS,
  type ProviderHealthRegistry,
} from './provider-health.js';
import type { LlmProvider } from './rate-limiter.js';

export type ModelTieringMode = 'auto' | 'local_first' | 'strict_agent_config';
export type ExecutionPurpose =
  | 'planning'
  | 'coding'
  | 'inner_fix'
  | 'review'
  | 'vision'
  | 'escalate_retry';

export interface CandidateModelSpec {
  readonly alias: string;
  readonly provider: LlmProvider;
  readonly modelId: string;
  readonly isVisionCapable: boolean;
  readonly isAgentPrimary?: boolean;
  readonly isAgentFallback?: boolean;
}

export interface ResolvedModelCandidate extends CandidateModelSpec {
  readonly reason: string;
  readonly remainingCooldownMs: number;
  readonly exceedsSafeTpm: boolean;
}

export interface ResolveModelCandidatesInput {
  readonly roleKey: string;
  readonly executionPurpose: ExecutionPurpose;
  readonly primaryCandidate: CandidateModelSpec;
  readonly fallbackCandidate?: CandidateModelSpec | null;
  readonly providerDefaults: Partial<Record<LlmProvider, CandidateModelSpec>>;
  readonly configuredProviders: ReadonlySet<LlmProvider>;
  readonly health: ProviderHealthRegistry;
  readonly estimatedTokens: number;
  readonly tieringMode: ModelTieringMode;
}

export interface ModelTierResolution {
  readonly candidates: readonly ResolvedModelCandidate[];
  readonly summaryLog: string;
}

export function inferExecutionPurpose(
  roleKey: string,
  hasImages = false,
): ExecutionPurpose {
  if (hasImages) {
    return 'vision';
  }
  const lower = roleKey.trim().toLowerCase();
  if (
    lower === 'ceo_manager' ||
    lower === 'pm_ba' ||
    lower === 'architect' ||
    lower === 'ui_designer'
  ) {
    return 'planning';
  }
  if (lower === 'qa_engineer' || lower === 'visual_reviewer') {
    return 'review';
  }
  return 'coding';
}

export function isModelVisionCapable(provider: LlmProvider, alias: string, modelId: string): boolean {
  if (provider === 'gemini') {
    return true;
  }
  const combined = `${alias} ${modelId}`.toLowerCase();
  return combined.includes('vision') || combined.includes('llava') || combined.includes('vl');
}

function dedupeCandidates(specs: readonly CandidateModelSpec[]): CandidateModelSpec[] {
  const seen = new Set<string>();
  const out: CandidateModelSpec[] = [];
  for (const spec of specs) {
    const key = `${spec.provider}:${spec.modelId.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(spec);
  }
  return out;
}

/**
 * Pure deterministic Role-Based Model Tiering Resolver:
 * - Honors `strict_agent_config` verbatim (`primary -> fallback`)
 * - Enforces Vision Lock (`vision` requests NEVER route to text-only models)
 * - Conserves Cloud quota in `auto` mode by preferring healthy local `ollama` for `inner_fix`
 * - Enforces TPM Pre-Flight Guard (demotes providers whose safe token cap < `estimatedTokens`)
 * - Avoids providers currently in cooldown (falling back to shortest cooldown if all cooled down)
 */
export function resolveModelCandidates(
  input: ResolveModelCandidatesInput,
): ModelTierResolution {
  const {
    roleKey,
    executionPurpose,
    primaryCandidate,
    fallbackCandidate,
    providerDefaults,
    configuredProviders,
    health,
    estimatedTokens,
    tieringMode,
  } = input;

  // Build candidate pool starting from Agent's primary & fallback
  const basePool: CandidateModelSpec[] = [
    { ...primaryCandidate, isAgentPrimary: true },
    ...(fallbackCandidate !== undefined && fallbackCandidate !== null
      ? [{ ...fallbackCandidate, isAgentFallback: true }]
      : []),
  ];

  // In auto or local_first mode, also append other configured providers as graceful fallbacks
  if (tieringMode === 'auto' || tieringMode === 'local_first') {
    const extraOrder: readonly LlmProvider[] =
      tieringMode === 'local_first'
        ? executionPurpose === 'vision'
          ? ['ollama', 'gemini']
          : ['ollama', 'groq', 'gemini']
        : executionPurpose === 'inner_fix'
          ? ['ollama', 'groq', 'gemini']
          : executionPurpose === 'vision'
            ? ['gemini']
            : ['gemini', 'groq', 'ollama'];
    for (const provider of extraOrder) {
      if (!configuredProviders.has(provider)) {
        continue;
      }
      const def = providerDefaults[provider];
      if (def !== undefined) {
        basePool.push(def);
      }
    }
  }

  // Filter strictly to configured providers + enforce Vision Lock
  const eligible = dedupeCandidates(basePool).filter((spec) => {
    if (!configuredProviders.has(spec.provider)) {
      return false;
    }
    if (executionPurpose === 'vision' && !spec.isVisionCapable) {
      return false;
    }
    return true;
  });

  if (eligible.length === 0) {
    return {
      candidates: [],
      summaryLog: `[llm-tier] role=${roleKey} purpose=${executionPurpose} -> none (no eligible configured providers)`,
    };
  }

  // Mode 1: strict_agent_config preserves exact primary -> fallback order
  if (tieringMode === 'strict_agent_config') {
    const strictCandidates: ResolvedModelCandidate[] = eligible.map((spec) => {
      const rem = health.getRemainingCooldownMs(spec.provider);
      const exceedsSafeTpm = estimatedTokens > PROVIDER_SAFE_INPUT_TOKENS[spec.provider];
      return {
        ...spec,
        remainingCooldownMs: rem,
        exceedsSafeTpm,
        reason: spec.isAgentPrimary ? 'strict_primary' : 'strict_fallback',
      };
    });
    const first = strictCandidates[0]!;
    return {
      candidates: strictCandidates,
      summaryLog: `[llm-tier] role=${roleKey} purpose=${executionPurpose} mode=strict -> ${first.provider}/${first.modelId}`,
    };
  }

  // Mode 2: auto — score & order by Cooldown -> TPM Safety -> Purpose/Inner-Fix Tiering -> Agent Preference
  const scored = eligible.map((spec, originalIdx) => {
    const remainingCooldownMs = health.getRemainingCooldownMs(spec.provider);
    const inCooldown = remainingCooldownMs > 0;
    const exceedsSafeTpm = estimatedTokens > PROVIDER_SAFE_INPUT_TOKENS[spec.provider];

    let tierRank = 10 + originalIdx;
    let reason = spec.isAgentPrimary
      ? 'agent_primary'
      : spec.isAgentFallback
        ? 'agent_fallback'
        : 'configured_fallback';

    if (tieringMode === 'local_first' && executionPurpose !== 'vision') {
      if (spec.provider === 'ollama') {
        tierRank = 0;
        reason = 'local_first_ollama';
      } else {
        tierRank = 20 + originalIdx;
        reason = spec.isAgentPrimary ? 'local_first_cloud_fallback' : 'configured_cloud_fallback';
      }
    } else if (executionPurpose === 'escalate_retry') {
      // Escalate repeat failures to the strongest healthy Cloud model before local 7B Ollama
      if (spec.provider === 'ollama') {
        tierRank = 8;
        reason = 'escalate_retry_local_fallback';
      } else if (spec.isAgentPrimary) {
        tierRank = 1;
        reason = 'escalate_retry_strong_cloud';
      } else if (spec.provider === 'gemini') {
        tierRank = 2;
        reason = 'escalate_retry_cloud_gemini';
      } else if (spec.provider === 'groq') {
        tierRank = 3;
        reason = 'escalate_retry_cloud_groq';
      }
    } else if (executionPurpose === 'inner_fix' && spec.provider === 'ollama') {
      tierRank = 1;
      reason = 'inner_fix_local_ollama_quota_save';
    } else if (spec.isAgentPrimary) {
      tierRank = 2;
    } else if (spec.isAgentFallback) {
      tierRank = 4;
    }

    if (roleKey === 'ceo_manager' && !spec.isAgentPrimary && !inCooldown && tieringMode !== 'local_first') {
      const primaryCooldownMs = health.getRemainingCooldownMs(primaryCandidate.provider);
      if (primaryCooldownMs > 0) {
        reason = `ceo_fast_track_healthy_provider(skip_${primaryCandidate.provider})`;
      }
    } else if (
      tieringMode === 'auto' &&
      spec.provider === 'ollama' &&
      !inCooldown &&
      primaryCandidate.provider !== 'ollama' &&
      health.getRemainingCooldownMs(primaryCandidate.provider) > 0
    ) {
      reason = `cloud_cooldown_local_ollama(skip_${primaryCandidate.provider})`;
    }

    if (exceedsSafeTpm) {
      reason = `${reason}:tpm_exceeded(${estimatedTokens}>${PROVIDER_SAFE_INPUT_TOKENS[spec.provider]})`;
    }
    if (inCooldown) {
      reason = `${reason}:cooldown(${remainingCooldownMs}ms)`;
    }

    return {
      spec,
      inCooldown,
      remainingCooldownMs,
      exceedsSafeTpm,
      tierRank,
      reason,
    };
  });

  scored.sort((a, b) => {
    // 1. Healthy providers ALWAYS beat providers in cooldown
    if (a.inCooldown !== b.inCooldown) {
      return a.inCooldown ? 1 : -1;
    }
    // If both are in cooldown, prefer the one with shortest remaining cooldown
    if (a.inCooldown && b.inCooldown && a.remainingCooldownMs !== b.remainingCooldownMs) {
      return a.remainingCooldownMs - b.remainingCooldownMs;
    }
    // 2. Providers whose safe TPM cap fits the request beat providers that would overflow TPM
    if (a.exceedsSafeTpm !== b.exceedsSafeTpm) {
      return a.exceedsSafeTpm ? 1 : -1;
    }
    // 3. Purpose/agent preference rank
    return a.tierRank - b.tierRank;
  });

  const candidates: ResolvedModelCandidate[] = scored.map((item) => ({
    ...item.spec,
    remainingCooldownMs: item.remainingCooldownMs,
    exceedsSafeTpm: item.exceedsSafeTpm,
    reason: item.reason,
  }));

  const top = candidates[0]!;
  const summaryLog = `[llm-tier] role=${roleKey} purpose=${executionPurpose} -> ${top.provider}/${top.modelId} (${top.reason}; estTokens=${estimatedTokens})`;

  return {
    candidates,
    summaryLog,
  };
}
