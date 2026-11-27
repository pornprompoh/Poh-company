const DEFAULT_TIMEOUT_MS = 3_000;

export interface OllamaDetectorOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
}

interface OllamaTagModel {
  readonly name: string;
}

interface OllamaTagsResponse {
  readonly models?: readonly OllamaTagModel[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function extractModelNames(payload: unknown): string[] {
  if (!isRecord(payload) || !Array.isArray(payload.models)) {
    return [];
  }

  const names = new Set<string>();
  for (const item of payload.models) {
    if (isRecord(item) && typeof item.name === 'string') {
      const trimmed = item.name.trim();
      if (trimmed.length > 0) {
        names.add(trimmed);
      }
    }
  }

  return Array.from(names).sort();
}

export class OllamaDetector {
  private readonly tagsEndpoint: string;
  private readonly timeoutMs: number;
  private lastState: 'unknown' | 'reachable' | 'unreachable' = 'unknown';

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
      const models = extractModelNames(data);

      if (this.lastState === 'unreachable') {
        console.info(
          `[ollama-detector] Reconnected to Ollama (${models.length} local model(s) found).`,
        );
      }
      this.lastState = 'reachable';
      return models;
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
