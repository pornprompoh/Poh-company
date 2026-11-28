import type { Worker } from '@poh-company/shared';

export const WORKER_STALE_THRESHOLD_MS = 45_000;

export interface WorkerAvailabilitySummary {
  readonly hasOnlineWorker: boolean;
  readonly onlineCount: number;
  readonly totalCount: number;
  readonly onlineWorkers: readonly Worker[];
}

export function isWorkerHeartbeatStale(
  worker: Pick<Worker, 'status' | 'last_heartbeat_at'>,
  nowMs: number = Date.now(),
  staleThresholdMs: number = WORKER_STALE_THRESHOLD_MS,
): boolean {
  if (worker.status !== 'online') {
    return false;
  }
  const heartbeatMs = Date.parse(worker.last_heartbeat_at);
  if (!Number.isFinite(heartbeatMs)) {
    return true;
  }
  return nowMs - heartbeatMs > staleThresholdMs;
}

export function isWorkerEffectivelyOnline(
  worker: Pick<Worker, 'status' | 'last_heartbeat_at'>,
  nowMs: number = Date.now(),
  staleThresholdMs: number = WORKER_STALE_THRESHOLD_MS,
): boolean {
  if (worker.status !== 'online') {
    return false;
  }
  const heartbeatMs = Date.parse(worker.last_heartbeat_at);
  if (!Number.isFinite(heartbeatMs)) {
    return false;
  }
  return nowMs - heartbeatMs <= staleThresholdMs;
}

export function summarizeWorkerAvailability(
  workers: readonly Worker[],
  nowMs: number = Date.now(),
  staleThresholdMs: number = WORKER_STALE_THRESHOLD_MS,
): WorkerAvailabilitySummary {
  const onlineWorkers = workers.filter((worker) =>
    isWorkerEffectivelyOnline(worker, nowMs, staleThresholdMs),
  );

  return {
    hasOnlineWorker: onlineWorkers.length > 0,
    onlineCount: onlineWorkers.length,
    totalCount: workers.length,
    onlineWorkers,
  };
}
