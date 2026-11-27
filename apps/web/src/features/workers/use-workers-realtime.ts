import type { Worker, WorkerStatus } from '@poh-company/shared';
import { useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

export const WORKER_STALE_THRESHOLD_MS = 45_000;
const STALE_CHECK_INTERVAL_MS = 10_000;

export interface WorkerViewModel extends Worker {
  readonly effectiveStatus: WorkerStatus;
  readonly isStale: boolean;
}

export interface UseWorkersRealtimeResult {
  readonly workers: readonly WorkerViewModel[];
  readonly loading: boolean;
  readonly error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseWorkerStatus(value: unknown): WorkerStatus {
  return value === 'online' ? 'online' : 'offline';
}

function parseModelList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function parseWorkerRow(row: unknown): Worker | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, name, status, available_local_models, last_heartbeat_at } = row;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof last_heartbeat_at !== 'string') {
    return null;
  }

  return {
    id,
    name,
    status: parseWorkerStatus(status),
    available_local_models: parseModelList(available_local_models),
    last_heartbeat_at,
  };
}

function sortWorkersByHeartbeat(list: readonly Worker[]): Worker[] {
  return [...list].sort(
    (a, b) => Date.parse(b.last_heartbeat_at) - Date.parse(a.last_heartbeat_at),
  );
}

export function useWorkersRealtime(): UseWorkersRealtimeResult {
  const [rawWorkers, setRawWorkers] = useState<Worker[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const supabase = getSupabaseClient();
    let active = true;

    const loadWorkers = async (): Promise<void> => {
      const { data, error: queryError } = await supabase
        .from('workers')
        .select('id, name, status, available_local_models, last_heartbeat_at')
        .order('last_heartbeat_at', { ascending: false });

      if (!active) {
        return;
      }

      if (queryError) {
        setError(queryError.message);
        setLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseWorkerRow(row))
        .filter((item): item is Worker => item !== null);

      setRawWorkers(sortWorkersByHeartbeat(parsed));
      setError(null);
      setLoading(false);
    };

    void loadWorkers();

    const channel = supabase
      .channel('workers-heartbeat')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'workers' },
        (payload) => {
          setNowMs(Date.now());

          if (payload.eventType === 'DELETE') {
            const oldRow = isRecord(payload.old) ? payload.old : null;
            const deletedId = oldRow && typeof oldRow.id === 'string' ? oldRow.id : null;
            if (deletedId !== null) {
              setRawWorkers((prev) => prev.filter((item) => item.id !== deletedId));
            }
            return;
          }

          const updated = parseWorkerRow(payload.new);
          if (updated === null) {
            return;
          }

          setRawWorkers((prev) => {
            const exists = prev.some((item) => item.id === updated.id);
            const next = exists
              ? prev.map((item) => (item.id === updated.id ? updated : item))
              : [...prev, updated];
            return sortWorkersByHeartbeat(next);
          });
        },
      )
      .subscribe();

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, STALE_CHECK_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, []);

  const workers = useMemo<WorkerViewModel[]>(() => {
    return rawWorkers.map((worker) => {
      const heartbeatMs = Date.parse(worker.last_heartbeat_at);
      const isStale =
        worker.status === 'online' &&
        Number.isFinite(heartbeatMs) &&
        nowMs - heartbeatMs > WORKER_STALE_THRESHOLD_MS;

      return {
        ...worker,
        isStale,
        effectiveStatus: isStale ? 'offline' : worker.status,
      };
    });
  }, [rawWorkers, nowMs]);

  return { workers, loading, error };
}
