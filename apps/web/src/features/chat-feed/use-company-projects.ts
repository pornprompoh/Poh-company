import {
  LOOP_GUARDRAILS,
  type Project,
  type ProjectGithubRepoMode,
  type ProjectStatus,
  type WorkerControlCommand,
  type WorkerControlEvent,
} from '@poh-company/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';
import { deleteProjectPermanently } from '@/features/chat-feed/delete-project.service';
import { soundFxController } from '@/features/sound-fx';

const WORKER_CONTROL_CHANNEL = 'worker-control';
const WORKER_CONTROL_EVENT = 'control';
const PROJECT_SELECT_COLUMNS =
  'id, company_id, worker_id, slug, title, prompt, status, current_node_id, retry_count, branch_name, pr_url, local_port, github_repo_mode, github_target_repo, created_at';

export interface CreateProjectInput {
  readonly title: string;
  readonly prompt: string;
  readonly githubRepoMode?: ProjectGithubRepoMode;
  readonly githubTargetRepo?: string;
}

export interface SubmitRevisionInput {
  readonly projectId: string;
  readonly revisionPrompt: string;
}

export interface UseCompanyProjectsResult {
  readonly projects: readonly Project[];
  readonly queuePositionMap: ReadonlyMap<string, number>;
  readonly queuedCount: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly createProject: (input: CreateProjectInput) => Promise<string | null>;
  readonly submitRevision: (input: SubmitRevisionInput) => Promise<boolean>;
  readonly pauseProject: (project: Project) => Promise<boolean>;
  readonly resumeProject: (project: Project) => Promise<boolean>;
  readonly deleteProject: (project: Project, companySlug: string) => Promise<void>;
}

interface StoredProjectEntry {
  readonly project: Project;
  readonly createdAtMs: number;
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

function parseProjectEntry(row: unknown): StoredProjectEntry | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    id,
    company_id,
    worker_id,
    slug,
    title,
    prompt,
    status,
    current_node_id,
    retry_count,
    branch_name,
    pr_url,
    local_port,
    github_repo_mode,
    github_target_repo,
    created_at,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof company_id !== 'string' ||
    typeof slug !== 'string' ||
    typeof title !== 'string' ||
    typeof prompt !== 'string' ||
    !isProjectStatus(status)
  ) {
    return null;
  }

  const parsedCreatedAt = typeof created_at === 'string' ? Date.parse(created_at) : Number.NaN;
  const parsedRepoMode: ProjectGithubRepoMode | null =
    github_repo_mode === 'auto_create' || github_repo_mode === 'single_repo'
      ? github_repo_mode
      : null;

  return {
    project: {
      id,
      company_id,
      worker_id: typeof worker_id === 'string' ? worker_id : null,
      slug,
      title,
      prompt,
      status,
      current_node_id: typeof current_node_id === 'string' ? current_node_id : null,
      retry_count: typeof retry_count === 'number' ? retry_count : 0,
      branch_name: typeof branch_name === 'string' ? branch_name : null,
      pr_url: typeof pr_url === 'string' ? pr_url : null,
      local_port: typeof local_port === 'number' ? local_port : null,
      github_repo_mode: parsedRepoMode,
      github_target_repo:
        typeof github_target_repo === 'string' && github_target_repo.trim().length > 0
          ? github_target_repo.trim()
          : null,
    },
    createdAtMs: Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : Date.now(),
  };
}

const RESERVED_FOLDER_SLUGS = new Set<string>([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
  'apps',
  'packages',
  'supabase',
  'docs',
  'node_modules',
]);

function formatTimestampSlug(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const h = pad(now.getHours());
  const min = pad(now.getMinutes());
  return `project-${y}${m}${d}-${h}${min}`;
}

export function buildCleanProjectSlug(
  title: string,
  existingSlugs: ReadonlySet<string>,
  now: Date = new Date(),
): string {
  const asciiBase = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  let base = asciiBase.length > 0 ? asciiBase : formatTimestampSlug(now);
  if (RESERVED_FOLDER_SLUGS.has(base)) {
    base = `project-${base}`;
  }

  if (!existingSlugs.has(base)) {
    return base;
  }

  let suffix = 2;
  while (existingSlugs.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export interface UseCompanyProjectsOptions {
  readonly enabled?: boolean;
}

export function useCompanyProjects(
  companyId: string | undefined,
  requestedByEmail?: string,
  options?: UseCompanyProjectsOptions,
): UseCompanyProjectsResult {
  const enabled = options?.enabled !== false;
  const [entries, setEntries] = useState<StoredProjectEntry[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || companyId === undefined || companyId.length === 0) {
      setEntries([]);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const loadProjects = async (): Promise<void> => {
      const { data, error: queryError } = await supabase
        .from('projects')
        .select(PROJECT_SELECT_COLUMNS)
        .eq('company_id', companyId)
        .order('updated_at', { ascending: false });

      if (!active) {
        return;
      }

      if (queryError) {
        setError(queryError.message);
        setLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseProjectEntry(row))
        .filter((item): item is StoredProjectEntry => item !== null);

      setEntries(parsed);
      setError(null);
      setLoading(false);
    };

    setLoading(true);
    void loadProjects();

    const channel = supabase
      .channel(`chat-feed-projects-${companyId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'projects', filter: `company_id=eq.${companyId}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const oldId =
              isRecord(payload.old) && typeof payload.old.id === 'string' ? payload.old.id : null;
            if (oldId !== null) {
              setEntries((prev) => prev.filter((item) => item.project.id !== oldId));
            }
            return;
          }

          const updated = parseProjectEntry(payload.new);
          if (updated === null) {
            return;
          }

          setEntries((prev) => {
            const existing = prev.find((item) => item.project.id === updated.project.id);
            const prevStatus = existing?.project.status;
            const nextStatus = updated.project.status;

            if (prevStatus !== undefined && prevStatus !== nextStatus) {
              if (nextStatus === 'failed') {
                void soundFxController.play('task:failed');
              } else if (
                nextStatus === 'paused' &&
                (prevStatus === 'running' || prevStatus === 'queued')
              ) {
                void soundFxController.play('task:stopped');
              }
            }

            const preservedEntry: StoredProjectEntry = {
              project: updated.project,
              createdAtMs:
                existing !== undefined && typeof payload.new.created_at !== 'string'
                  ? existing.createdAtMs
                  : updated.createdAtMs,
            };
            const without = prev.filter((item) => item.project.id !== updated.project.id);
            return [preservedEntry, ...without];
          });
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [companyId, enabled]);

  const sendWorkerControlBroadcast = useCallback(
    (project: Project, command: WorkerControlCommand): void => {
      if (companyId === undefined) {
        return;
      }

      const supabase = getSupabaseClient();
      const payload: WorkerControlEvent = {
        company_id: companyId,
        project_id: project.id,
        ...(project.worker_id !== null ? { worker_id: project.worker_id } : {}),
        command,
        ...(requestedByEmail !== undefined && requestedByEmail.length > 0
          ? { requested_by: requestedByEmail }
          : {}),
        timestamp: new Date().toISOString(),
      };

      const channel = supabase.channel(WORKER_CONTROL_CHANNEL);
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void channel
            .send({
              type: 'broadcast',
              event: WORKER_CONTROL_EVENT,
              payload,
            })
            .finally(() => {
              void supabase.removeChannel(channel);
            });
        }
      });
    },
    [companyId, requestedByEmail],
  );

  const createProject = useCallback(
    async (input: CreateProjectInput): Promise<string | null> => {
      if (companyId === undefined) {
        return null;
      }
      const cleanTitle = input.title.trim();
      const cleanPrompt = input.prompt.trim();
      if (cleanTitle.length === 0 || cleanPrompt.length === 0) {
        return null;
      }

      setError(null);
      const existingSlugs = new Set<string>(entries.map((item) => item.project.slug));
      const cleanSlug = buildCleanProjectSlug(cleanTitle, existingSlugs);
      const cleanTargetRepo = input.githubTargetRepo?.trim() ?? '';

      const supabase = getSupabaseClient();
      const { data, error: insertError } = await supabase
        .from('projects')
        .insert({
          company_id: companyId,
          slug: cleanSlug,
          title: cleanTitle,
          prompt: cleanPrompt,
          status: 'queued',
          github_repo_mode: input.githubRepoMode ?? null,
          github_target_repo:
            input.githubRepoMode === 'single_repo' && cleanTargetRepo.length > 0
              ? cleanTargetRepo
              : null,
        })
        .select(PROJECT_SELECT_COLUMNS)
        .single();

      if (insertError) {
        setError(insertError.message);
        return null;
      }

      const created = parseProjectEntry(data);
      if (created !== null) {
        setEntries((prev) => [
          created,
          ...prev.filter((item) => item.project.id !== created.project.id),
        ]);
        void soundFxController.play('task:queued');
        return created.project.id;
      }

      void soundFxController.play('task:queued');
      return isRecord(data) && typeof data.id === 'string' ? data.id : null;
    },
    [companyId, entries],
  );

  const submitRevision = useCallback(
    async (input: SubmitRevisionInput): Promise<boolean> => {
      const cleanPrompt = input.revisionPrompt.trim();
      if (cleanPrompt.length === 0) {
        return false;
      }

      setError(null);
      const supabase = getSupabaseClient();
      const { data, error: updateError } = await supabase
        .from('projects')
        .update({
          prompt: cleanPrompt,
          status: 'queued',
          worker_id: null,
          current_node_id: null,
          retry_count: 0,
        })
        .eq('id', input.projectId)
        .select(PROJECT_SELECT_COLUMNS)
        .single();

      if (updateError) {
        setError(updateError.message);
        return false;
      }

      const updated = parseProjectEntry(data);
      if (updated !== null) {
        setEntries((prev) => [
          updated,
          ...prev.filter((item) => item.project.id !== updated.project.id),
        ]);
        // Wake worker immediately, clear any lingering paused flag, and supersede any winding-down run
        sendWorkerControlBroadcast(updated.project, 'resume');
      }

      void soundFxController.play('task:queued');
      return true;
    },
    [sendWorkerControlBroadcast],
  );

  const pauseProject = useCallback(
    async (project: Project): Promise<boolean> => {
      setError(null);
      const supabase = getSupabaseClient();
      const { error: updateError } = await supabase
        .from('projects')
        .update({ status: 'paused' })
        .eq('id', project.id);

      if (updateError) {
        setError(updateError.message);
        return false;
      }

      setEntries((prev) =>
        prev.map((item) =>
          item.project.id === project.id
            ? { ...item, project: { ...item.project, status: 'paused' } }
            : item,
        ),
      );

      sendWorkerControlBroadcast(project, 'pause');
      void soundFxController.play('task:stopped');
      return true;
    },
    [sendWorkerControlBroadcast],
  );

  const resumeProject = useCallback(
    async (project: Project): Promise<boolean> => {
      setError(null);
      const shouldResetRetries = project.retry_count >= LOOP_GUARDRAILS.defaultMaxRetries;
      const updatePayload = shouldResetRetries
        ? { status: 'queued' as const, worker_id: null, retry_count: 0 }
        : { status: 'queued' as const, worker_id: null };
      const supabase = getSupabaseClient();
      const { error: updateError } = await supabase
        .from('projects')
        .update(updatePayload)
        .eq('id', project.id);

      if (updateError) {
        setError(updateError.message);
        return false;
      }

      setEntries((prev) =>
        prev.map((item) =>
          item.project.id === project.id
            ? {
                ...item,
                project: {
                  ...item.project,
                  status: 'queued',
                  ...(shouldResetRetries ? { retry_count: 0 } : {}),
                },
              }
            : item,
        ),
      );

      sendWorkerControlBroadcast(project, 'resume');
      return true;
    },
    [sendWorkerControlBroadcast],
  );

  const deleteProject = useCallback(
    async (project: Project, companySlug: string): Promise<void> => {
      setError(null);
      await deleteProjectPermanently(project, companySlug);
      setEntries((prev) => prev.filter((item) => item.project.id !== project.id));
    },
    [],
  );

  const projects = useMemo<readonly Project[]>(
    () => entries.map((entry) => entry.project),
    [entries],
  );

  const queuePositionMap = useMemo<ReadonlyMap<string, number>>(() => {
    const queuedEntries = entries
      .filter((entry) => entry.project.status === 'queued')
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    const map = new Map<string, number>();
    queuedEntries.forEach((entry, index) => {
      map.set(entry.project.id, index + 1);
    });
    return map;
  }, [entries]);

  return {
    projects,
    queuePositionMap,
    queuedCount: queuePositionMap.size,
    loading,
    error,
    createProject,
    submitRevision,
    pauseProject,
    resumeProject,
    deleteProject,
  };
}
