import type { ProjectStatus, WorkerControlEvent } from '@poh-company/shared';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';
import type { ProcessManagerTool } from '../tools/process-manager.tool.js';

export const WORKER_CONTROL_CHANNEL = 'worker-control';
export const WORKER_CONTROL_BROADCAST_EVENT = 'control';

export interface PauseControllerSubscriptionHandlers {
  readonly onProjectStatusChanged: (projectId: string, status: ProjectStatus) => void;
  readonly onWorkerControlEvent: (event: WorkerControlEvent) => void;
}

export interface PauseControllerStore {
  markProjectPaused(projectId: string): Promise<void>;
  subscribe(handlers: PauseControllerSubscriptionHandlers): Promise<() => Promise<void>>;
  isProjectQueued?(projectId: string): Promise<boolean>;
}

export interface PauseControllerOptions {
  readonly workerId: string;
  readonly processManager: Pick<ProcessManagerTool, 'stop'>;
  readonly supabase?: SupabaseAdminClient;
  readonly store?: PauseControllerStore;
  readonly onPauseRequested?: (projectId: string, reason: string) => void;
  readonly onResumeRequested?: (projectId: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isProjectStatus(value: unknown): value is ProjectStatus {
  return (
    value === 'queued' ||
    value === 'running' ||
    value === 'paused' ||
    value === 'done' ||
    value === 'failed'
  );
}

function parseWorkerControlEvent(payload: unknown): WorkerControlEvent | null {
  if (!isRecord(payload)) {
    return null;
  }

  const raw = isRecord(payload.payload) ? payload.payload : payload;
  const { company_id, project_id, worker_id, command, requested_by, timestamp } = raw;

  if (
    typeof company_id !== 'string' ||
    typeof project_id !== 'string' ||
    (command !== 'pause' && command !== 'resume') ||
    typeof timestamp !== 'string'
  ) {
    return null;
  }

  return {
    company_id,
    project_id,
    command,
    timestamp,
    ...(typeof worker_id === 'string' ? { worker_id } : {}),
    ...(typeof requested_by === 'string' ? { requested_by } : {}),
  };
}

export function createSupabasePauseControllerStore(
  supabase: SupabaseAdminClient,
): PauseControllerStore {
  return {
    async markProjectPaused(projectId: string): Promise<void> {
      const { error } = await supabase
        .from('projects')
        .update({
          status: 'paused',
          local_port: null,
        })
        .eq('id', projectId)
        .neq('status', 'paused');

      if (error) {
        console.error(
          `[pause-controller] Failed to persist paused state for project "${projectId}": ${error.message}`,
        );
      }
    },

    async isProjectQueued(projectId: string): Promise<boolean> {
      const { data, error } = await supabase
        .from('projects')
        .select('status')
        .eq('id', projectId)
        .maybeSingle();

      if (error || !isRecord(data)) {
        return false;
      }

      return data.status === 'queued';
    },

    async subscribe(handlers: PauseControllerSubscriptionHandlers): Promise<() => Promise<void>> {
      const dbChannel = supabase
        .channel('worker-projects-pause-watch')
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'projects' },
          (payload) => {
            if (!isRecord(payload.new)) {
              return;
            }
            const id = payload.new.id;
            const status = payload.new.status;
            if (typeof id === 'string' && isProjectStatus(status)) {
              handlers.onProjectStatusChanged(id, status);
            }
          },
        )
        .subscribe();

      const broadcastChannel = supabase
        .channel(WORKER_CONTROL_CHANNEL)
        .on('broadcast', { event: WORKER_CONTROL_BROADCAST_EVENT }, (message) => {
          const parsed = parseWorkerControlEvent(message);
          if (parsed !== null) {
            handlers.onWorkerControlEvent(parsed);
          }
        })
        .subscribe();

      return async () => {
        await Promise.allSettled([
          supabase.removeChannel(dbChannel),
          supabase.removeChannel(broadcastChannel),
        ]);
      };
    },
  };
}

interface ActiveRunEntry {
  readonly controller: AbortController;
  readonly claimEpoch: number;
}

export class PauseController {
  private readonly workerId: string;
  private readonly processManager: Pick<ProcessManagerTool, 'stop'>;
  private readonly store: PauseControllerStore;
  private readonly onPauseRequested?: (projectId: string, reason: string) => void;
  private readonly onResumeRequested?: (projectId: string) => void;

  private readonly activeAbortControllers = new Map<string, ActiveRunEntry>();
  private readonly pausedProjects = new Set<string>();
  private readonly verifyingSupersedeKeys = new Set<string>();
  private nextClaimEpoch = 0;
  private unsubscribeFn: (() => Promise<void>) | null = null;

  public constructor(options: PauseControllerOptions) {
    this.workerId = options.workerId;
    this.processManager = options.processManager;
    this.onPauseRequested = options.onPauseRequested;
    this.onResumeRequested = options.onResumeRequested;

    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabasePauseControllerStore(options.supabase);
    } else {
      throw new Error('PauseController requires either "store" or "supabase".');
    }
  }

  public async start(): Promise<void> {
    if (this.unsubscribeFn !== null) {
      return;
    }

    this.unsubscribeFn = await this.store.subscribe({
      onProjectStatusChanged: (projectId, status) => {
        this.handleProjectStatusChange(projectId, status);
      },
      onWorkerControlEvent: (event) => {
        this.handleWorkerControlEvent(event);
      },
    });
  }

  public async stop(): Promise<void> {
    if (this.unsubscribeFn !== null) {
      const unsub = this.unsubscribeFn;
      this.unsubscribeFn = null;
      await unsub();
    }

    for (const [projectId, entry] of this.activeAbortControllers.entries()) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort('WORKER_SHUTTING_DOWN');
      }
      await this.processManager.stop(projectId);
    }
    this.activeAbortControllers.clear();
  }

  public registerActiveProject(projectId: string): AbortSignal {
    this.pausedProjects.delete(projectId);
    this.nextClaimEpoch += 1;
    const controller = new AbortController();
    this.activeAbortControllers.set(projectId, {
      controller,
      claimEpoch: this.nextClaimEpoch,
    });
    return controller.signal;
  }

  public unregisterActiveProject(projectId: string): void {
    this.activeAbortControllers.delete(projectId);
  }

  public isPaused(projectId: string): boolean {
    return this.pausedProjects.has(projectId);
  }

  public getAbortSignal(projectId: string): AbortSignal | undefined {
    return this.activeAbortControllers.get(projectId)?.controller.signal;
  }

  public async requestPause(projectId: string, reason = 'PAUSED_BY_USER'): Promise<void> {
    this.pausedProjects.add(projectId);

    const entry = this.activeAbortControllers.get(projectId);
    if (entry !== undefined && !entry.controller.signal.aborted) {
      entry.controller.abort(reason);
    }

    await this.processManager.stop(projectId);
    await this.store.markProjectPaused(projectId);

    console.info(`[pause-controller] Project "${projectId}" paused (${reason}).`);
    this.onPauseRequested?.(projectId, reason);
  }

  private async verifyQueuedAndSupersede(
    projectId: string,
    expectedEntry: ActiveRunEntry,
  ): Promise<void> {
    if (this.store.isProjectQueued === undefined) {
      return;
    }

    const dedupeKey = `${projectId}:${expectedEntry.claimEpoch}`;
    if (this.verifyingSupersedeKeys.has(dedupeKey)) {
      return;
    }

    this.verifyingSupersedeKeys.add(dedupeKey);
    try {
      let stillQueued = false;
      try {
        stillQueued = await this.store.isProjectQueued(projectId);
      } catch {
        return;
      }

      const currentEntry = this.activeAbortControllers.get(projectId);

      // CRITICAL RACE GUARD:
      // If a brand-new run already claimed DB status 'queued' -> 'running' BEFORE a delayed
      // realtime DB update or 'resume' broadcast arrived, DB status is no longer 'queued'.
      // Never abort the newly claimed run with 'SUPERSEDED_BY_NEW_RUN'!
      if (
        !stillQueued ||
        currentEntry === undefined ||
        currentEntry.claimEpoch !== expectedEntry.claimEpoch ||
        currentEntry.controller.signal.aborted
      ) {
        return;
      }

      currentEntry.controller.abort('SUPERSEDED_BY_NEW_RUN');
      console.info(
        `[pause-controller] Superseding active run for queued project "${projectId}".`,
      );
      this.onResumeRequested?.(projectId);
    } finally {
      this.verifyingSupersedeKeys.delete(dedupeKey);
    }
  }

  public handleResume(projectId: string): void {
    this.pausedProjects.delete(projectId);
    const activeEntry = this.activeAbortControllers.get(projectId);

    if (activeEntry !== undefined && !activeEntry.controller.signal.aborted) {
      if (this.store.isProjectQueued !== undefined) {
        void this.verifyQueuedAndSupersede(projectId, activeEntry);
        return;
      }
      activeEntry.controller.abort('SUPERSEDED_BY_NEW_RUN');
    }

    console.info(`[pause-controller] Resume requested for project "${projectId}".`);
    this.onResumeRequested?.(projectId);
  }

  public handleProjectStatusChange(projectId: string, status: ProjectStatus): void {
    if (
      status === 'paused' &&
      this.activeAbortControllers.has(projectId) &&
      !this.pausedProjects.has(projectId)
    ) {
      void this.requestPause(projectId, 'PAUSED_VIA_DB_UPDATE');
      return;
    }

    if (
      status === 'queued' &&
      (this.pausedProjects.has(projectId) || this.activeAbortControllers.has(projectId))
    ) {
      this.handleResume(projectId);
    }
  }

  public handleWorkerControlEvent(event: WorkerControlEvent): void {
    if (event.worker_id !== undefined && event.worker_id !== this.workerId) {
      return;
    }

    if (event.command === 'pause') {
      if (this.pausedProjects.has(event.project_id)) {
        return;
      }
      void this.requestPause(event.project_id, 'PAUSED_VIA_REALTIME_BROADCAST');
      return;
    }

    if (event.command === 'resume') {
      this.handleResume(event.project_id);
    }
  }
}
