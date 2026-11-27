import type { Worker, WorkerStatus } from '@poh-company/shared';
import type { OllamaDetector } from './ollama-detector.js';
import type { SupabaseAdminClient } from './supabase-admin.js';

type WorkerHeartbeatRecord = Pick<
  Worker,
  'id' | 'name' | 'status' | 'available_local_models' | 'last_heartbeat_at'
>;

export interface HeartbeatServiceOptions {
  readonly supabase: SupabaseAdminClient;
  readonly ollamaDetector: OllamaDetector;
  readonly workerId: string;
  readonly workerName: string;
  readonly intervalMs: number;
}

export class HeartbeatService {
  private readonly supabase: SupabaseAdminClient;
  private readonly ollamaDetector: OllamaDetector;
  private readonly workerId: string;
  private readonly workerName: string;
  private readonly intervalMs: number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  private isStopped = false;
  private lastKnownModels: string[] = [];

  public constructor(options: HeartbeatServiceOptions) {
    this.supabase = options.supabase;
    this.ollamaDetector = options.ollamaDetector;
    this.workerId = options.workerId;
    this.workerName = options.workerName;
    this.intervalMs = options.intervalMs;
  }

  public async start(): Promise<void> {
    if (this.timer !== null) {
      return;
    }

    this.isStopped = false;
    await this.triggerTick();

    if (this.isStopped) {
      return;
    }

    this.timer = setInterval(() => {
      if (this.isStopped || this.inFlight !== null) {
        return;
      }
      void this.triggerTick();
    }, this.intervalMs);
  }

  public async stop(): Promise<void> {
    if (this.isStopped) {
      return;
    }

    this.isStopped = true;

    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.inFlight !== null) {
      await this.inFlight;
    }

    await this.upsertWorkerStatus('offline', this.lastKnownModels);
  }

  private triggerTick(): Promise<void> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const task = (async (): Promise<void> => {
      const models = await this.ollamaDetector.detectModels();
      this.lastKnownModels = models;

      if (this.isStopped) {
        return;
      }

      await this.upsertWorkerStatus('online', models);
    })().finally(() => {
      this.inFlight = null;
    });

    this.inFlight = task;
    return task;
  }

  private async upsertWorkerStatus(
    status: WorkerStatus,
    models: string[],
  ): Promise<void> {
    const payload: WorkerHeartbeatRecord = {
      id: this.workerId,
      name: this.workerName,
      status,
      available_local_models: models,
      last_heartbeat_at: new Date().toISOString(),
    };

    try {
      const { error } = await this.supabase
        .from('workers')
        .upsert(payload, { onConflict: 'id' });

      if (error) {
        console.error(
          `[heartbeat] Failed to update worker "${this.workerId}" to "${status}": ${error.message}`,
        );
        return;
      }

      console.info(
        `[heartbeat] Worker "${this.workerId}" -> ${status} (local models: ${models.length})`,
      );
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(
        `[heartbeat] Network error updating worker "${this.workerId}" to "${status}": ${reason}`,
      );
    }
  }
}
