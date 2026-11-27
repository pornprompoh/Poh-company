const DEFAULT_TIMEOUT_MS = 3_000;

export interface OllamaDetectorOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
}

interface OllamaTagModel {
  readonly name: string;
  readonly remote_host?: string;
  readonly remote_model?: string;
}

interface OllamaTagsResponse {
  readonly models?: readonly OllamaTagModel[];
}

const CLOUD_MODEL_PATTERN = /(?:^|[:\-/])cloud$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isRemoteOrCloudOllamaModel(item: Record<string, unknown>, modelName: string): boolean {
  if (CLOUD_MODEL_PATTERN.test(modelName)) {
    return true;
  }
  if (typeof item.remote_host === 'string' && item.remote_host.trim().length > 0) {
    return true;
  }
  if (typeof item.remote_model === 'string' && item.remote_model.trim().length > 0) {
    return true;
  }
  return false;
}

export function extractLocalOnlyModelNames(payload: unknown): {
  readonly localModels: string[];
  readonly skippedCloudModels: string[];
} {
  if (!isRecord(payload) || !Array.isArray(payload.models)) {
    return { localModels: [], skippedCloudModels: [] };
  }

  const localNames = new Set<string>();
  const skippedCloudNames = new Set<string>();

  for (const item of payload.models) {
    if (isRecord(item) && typeof item.name === 'string') {
      const trimmed = item.name.trim();
      if (trimmed.length === 0) {
        continue;
      }

      if (isRemoteOrCloudOllamaModel(item, trimmed)) {
        skippedCloudNames.add(trimmed);
        continue;
      }

      localNames.add(trimmed);
    }
  }

  return {
    localModels: Array.from(localNames).sort(),
    skippedCloudModels: Array.from(skippedCloudNames).sort(),
  };
}

export class OllamaDetector {
  private readonly tagsEndpoint: string;
  private readonly timeoutMs: number;
  private lastState: 'unknown' | 'reachable' | 'unreachable' = 'unknown';
  private warnedCloudModels = new Set<string>();

  public constructor(options: OllamaDetectorOptions) {
    const normalizedBase = options.baseUrl.replace(/\/+$/, '');
    this.tagsEndpoint = `${normalizedBase}/api/tags`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async detectModels(): Promise<string[]> {
    try {
      const response = await fetch(this.tagsEndpoint, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        this.logUnreachable(`HTTP ${response.status} from ${this.tagsEndpoint}`);
        return [];
      }

      const data: unknown = (await response.json()) as OllamaTagsResponse;
      const { localModels, skippedCloudModels } = extractLocalOnlyModelNames(data);

      for (const cloudModel of skippedCloudModels) {
        if (!this.warnedCloudModels.has(cloudModel)) {
          this.warnedCloudModels.add(cloudModel);
          console.warn(
            `[ollama-detector] Ignored remote/cloud model "${cloudModel}" (zero-cost local-only guardrail).`,
          );
        }
      }

      if (this.lastState === 'unreachable') {
        console.info(
          `[ollama-detector] Reconnected to Ollama (${localModels.length} local model(s) found).`,
        );
      }
      this.lastState = 'reachable';
      return localModels;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logUnreachable(reason);
      return [];
    }
  }

  private logUnreachable(reason: string): void {
    if (this.lastState !== 'unreachable') {
      console.warn(
        `[ollama-detector] Ollama not reachable at ${this.tagsEndpoint} (${reason}). Reporting available_local_models=[].`,
      );
      this.lastState = 'unreachable';
    }
  }
}
