import type { Project } from '@poh-company/shared';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';

export type StaleRunningProject = Pick<Project, 'id' | 'slug' | 'title' | 'current_node_id'>;

export interface CrashRecoveryStore {
  findStaleRunningProjects(workerId: string): Promise<readonly StaleRunningProject[]>;
  markProjectPausedAfterCrash(projectId: string): Promise<void>;
  insertCrashRecoveryMessage(projectId: string, summaryText: string): Promise<void>;
}

export interface CrashRecoveryOptions {
  readonly workerId: string;
  readonly supabase?: SupabaseAdminClient;
  readonly store?: CrashRecoveryStore;
}

export interface CrashRecoveryResult {
  readonly recoveredProjectIds: readonly string[];
  readonly recoveredCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseStaleProject(row: unknown): StaleRunningProject | null {
  if (!isRecord(row)) {
    return null;
  }
  const { id, slug, title, current_node_id } = row;
  if (typeof id !== 'string' || typeof slug !== 'string' || typeof title !== 'string') {
    return null;
  }
  return {
    id,
    slug,
    title,
    current_node_id: typeof current_node_id === 'string' ? current_node_id : null,
  };
}

export function createSupabaseCrashRecoveryStore(
  supabase: SupabaseAdminClient,
): CrashRecoveryStore {
  return {
    async findStaleRunningProjects(workerId: string): Promise<readonly StaleRunningProject[]> {
      const { data, error } = await supabase
        .from('projects')
        .select('id, slug, title, current_node_id')
        .eq('worker_id', workerId)
        .eq('status', 'running');

      if (error) {
        throw new Error(`CrashRecovery query failed: ${error.message}`);
      }

      return (data ?? [])
        .map((row: unknown) => parseStaleProject(row))
        .filter((item): item is StaleRunningProject => item !== null);
    },

    async markProjectPausedAfterCrash(projectId: string): Promise<void> {
      const { error } = await supabase
        .from('projects')
        .update({
          status: 'paused',
          local_port: null,
        })
        .eq('id', projectId)
        .eq('status', 'running');

      if (error) {
        throw new Error(`CrashRecovery failed to pause project "${projectId}": ${error.message}`);
      }
    },

    async insertCrashRecoveryMessage(projectId: string, summaryText: string): Promise<void> {
      const { error } = await supabase.from('project_messages').insert({
        project_id: projectId,
        sender_agent_id: null,
        receiver_agent_id: null,
        summary_text: summaryText,
        step_status: 'paused',
      });

      if (error) {
        throw new Error(
          `CrashRecovery failed to record recovery message for "${projectId}": ${error.message}`,
        );
      }
    },
  };
}

export class CrashRecoveryService {
  private readonly workerId: string;
  private readonly store: CrashRecoveryStore;

  public constructor(options: CrashRecoveryOptions) {
    this.workerId = options.workerId;
    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabaseCrashRecoveryStore(options.supabase);
    } else {
      throw new Error('CrashRecoveryService requires either "store" or "supabase".');
    }
  }

  public async recoverStaleRunningProjects(): Promise<CrashRecoveryResult> {
    const staleProjects = await this.store.findStaleRunningProjects(this.workerId);
    const recoveredProjectIds: string[] = [];

    for (const project of staleProjects) {
      await this.store.markProjectPausedAfterCrash(project.id);

      const nodeNote =
        project.current_node_id !== null ? ` at node "${project.current_node_id}"` : '';
      const summary =
        `Worker "${this.workerId}" restarted after an unexpected stop. ` +
        `Project "${project.title}" was automatically switched to paused${nodeNote} ` +
        `for safety. Click Resume in the dashboard to continue.`;

      await this.store.insertCrashRecoveryMessage(project.id, summary);
      recoveredProjectIds.push(project.id);
      console.warn(
        `[crash-recovery] Recovered stale running project "${project.slug}" (${project.id}) -> paused.`,
      );
    }

    if (recoveredProjectIds.length === 0) {
      console.info(
        `[crash-recovery] No stale running projects found for worker "${this.workerId}".`,
      );
    }

    return {
      recoveredProjectIds,
      recoveredCount: recoveredProjectIds.length,
    };
  }
}
