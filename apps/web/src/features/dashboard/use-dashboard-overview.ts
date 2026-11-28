import type {
  Agent,
  AgentSpriteConfig,
  Company,
  CompanyAgent,
  Project,
  ProjectStatus,
} from '@poh-company/shared';
import { useEffect, useId, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

export type DashboardCompanyItem = Pick<Company, 'id' | 'slug' | 'name' | 'domain_type'>;
export type DashboardAgentItem = Pick<Agent, 'id' | 'name' | 'role_key' | 'sprite_config'>;
export type DashboardCompanyAgentItem = Pick<CompanyAgent, 'company_id' | 'agent_id'>;

export interface DashboardProjectItem
  extends Pick<
    Project,
    'id' | 'company_id' | 'title' | 'slug' | 'status' | 'branch_name' | 'pr_url'
  > {
  readonly updated_at: string;
  readonly created_at: string;
}

export interface CompanyOverviewSummary {
  readonly company: DashboardCompanyItem;
  readonly agentCount: number;
  readonly agentAccentColors: readonly string[];
  readonly runningCount: number;
  readonly queuedCount: number;
  readonly doneCount: number;
  readonly pausedCount: number;
  readonly failedCount: number;
  readonly totalProjects: number;
  readonly lastActivityAt: string | null;
}

export interface RecentProjectSummary {
  readonly project: DashboardProjectItem;
  readonly companySlug: string;
  readonly companyName: string;
}

export interface DashboardTotals {
  readonly totalCompanies: number;
  readonly totalAgentsInPool: number;
  readonly totalProjects: number;
  readonly runningProjects: number;
  readonly queuedProjects: number;
  readonly doneProjects: number;
}

export interface UseDashboardOverviewResult {
  readonly companySummaries: readonly CompanyOverviewSummary[];
  readonly recentProjects: readonly RecentProjectSummary[];
  readonly totals: DashboardTotals;
  readonly loading: boolean;
  readonly error: string | null;
}

const DEFAULT_AGENT_COLOR = '#71717a';
const MAX_RECENT_PROJECTS = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProjectStatus(value: unknown): ProjectStatus {
  if (
    value === 'queued' ||
    value === 'running' ||
    value === 'paused' ||
    value === 'done' ||
    value === 'failed'
  ) {
    return value;
  }
  return 'queued';
}

function parseCompanyRow(row: unknown): DashboardCompanyItem | null {
  if (!isRecord(row)) {
    return null;
  }
  const { id, slug, name, domain_type } = row;
  if (
    typeof id !== 'string' ||
    typeof slug !== 'string' ||
    typeof name !== 'string' ||
    typeof domain_type !== 'string'
  ) {
    return null;
  }
  return { id, slug, name, domain_type };
}

function parseAgentSpriteConfig(raw: unknown): AgentSpriteConfig {
  if (!isRecord(raw)) {
    return {};
  }
  return {
    ...(typeof raw.variant === 'string' ? { variant: raw.variant } : {}),
    ...(typeof raw.color === 'string' ? { color: raw.color } : {}),
    ...(typeof raw.spriteSheetKey === 'string' ? { spriteSheetKey: raw.spriteSheetKey } : {}),
  };
}

function parseAgentRow(row: unknown): DashboardAgentItem | null {
  if (!isRecord(row)) {
    return null;
  }
  const { id, name, role_key, sprite_config } = row;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof role_key !== 'string') {
    return null;
  }
  return {
    id,
    name,
    role_key,
    sprite_config: parseAgentSpriteConfig(sprite_config),
  };
}

function parseCompanyAgentRow(row: unknown): DashboardCompanyAgentItem | null {
  if (!isRecord(row)) {
    return null;
  }
  const { company_id, agent_id } = row;
  if (typeof company_id !== 'string' || typeof agent_id !== 'string') {
    return null;
  }
  return { company_id, agent_id };
}

function parseProjectRow(row: unknown): DashboardProjectItem | null {
  if (!isRecord(row)) {
    return null;
  }
  const { id, company_id, title, slug, status, branch_name, pr_url, updated_at, created_at } = row;
  if (
    typeof id !== 'string' ||
    typeof company_id !== 'string' ||
    typeof title !== 'string' ||
    typeof slug !== 'string'
  ) {
    return null;
  }

  const resolvedCreatedAt = typeof created_at === 'string' ? created_at : new Date().toISOString();
  const resolvedUpdatedAt = typeof updated_at === 'string' ? updated_at : resolvedCreatedAt;

  return {
    id,
    company_id,
    title,
    slug,
    status: parseProjectStatus(status),
    branch_name: typeof branch_name === 'string' ? branch_name : null,
    pr_url: typeof pr_url === 'string' ? pr_url : null,
    updated_at: resolvedUpdatedAt,
    created_at: resolvedCreatedAt,
  };
}

function sortProjectsByUpdatedDesc(
  list: readonly DashboardProjectItem[],
): DashboardProjectItem[] {
  return [...list].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

export function useDashboardOverview(): UseDashboardOverviewResult {
  const instanceId = useId();
  const [companies, setCompanies] = useState<DashboardCompanyItem[]>([]);
  const [agents, setAgents] = useState<DashboardAgentItem[]>([]);
  const [companyAgents, setCompanyAgents] = useState<DashboardCompanyAgentItem[]>([]);
  const [projects, setProjects] = useState<DashboardProjectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = getSupabaseClient();
    let active = true;

    const loadOverview = async (): Promise<void> => {
      const [companiesRes, agentsRes, companyAgentsRes, projectsRes] = await Promise.all([
        supabase
          .from('companies')
          .select('id, slug, name, domain_type')
          .order('created_at', { ascending: true }),
        supabase.from('agents').select('id, name, role_key, sprite_config'),
        supabase.from('company_agents').select('company_id, agent_id'),
        supabase
          .from('projects')
          .select(
            'id, company_id, title, slug, status, branch_name, pr_url, updated_at, created_at',
          )
          .order('updated_at', { ascending: false }),
      ]);

      if (!active) {
        return;
      }

      const firstError =
        companiesRes.error ?? agentsRes.error ?? companyAgentsRes.error ?? projectsRes.error;
      if (firstError !== null) {
        setError(firstError.message);
        setLoading(false);
        return;
      }

      setCompanies(
        (companiesRes.data ?? [])
          .map((row: unknown) => parseCompanyRow(row))
          .filter((item): item is DashboardCompanyItem => item !== null),
      );
      setAgents(
        (agentsRes.data ?? [])
          .map((row: unknown) => parseAgentRow(row))
          .filter((item): item is DashboardAgentItem => item !== null),
      );
      setCompanyAgents(
        (companyAgentsRes.data ?? [])
          .map((row: unknown) => parseCompanyAgentRow(row))
          .filter((item): item is DashboardCompanyAgentItem => item !== null),
      );
      setProjects(
        sortProjectsByUpdatedDesc(
          (projectsRes.data ?? [])
            .map((row: unknown) => parseProjectRow(row))
            .filter((item): item is DashboardProjectItem => item !== null),
        ),
      );
      setError(null);
      setLoading(false);
    };

    void loadOverview();

    const channel = supabase
      .channel(`dashboard-overview-${instanceId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'projects' },
        (payload) => {
          if (!active) {
            return;
          }

          if (payload.eventType === 'DELETE') {
            const oldRow = isRecord(payload.old) ? payload.old : null;
            const deletedId = oldRow && typeof oldRow.id === 'string' ? oldRow.id : null;
            if (deletedId !== null) {
              setProjects((prev) => prev.filter((item) => item.id !== deletedId));
            }
            return;
          }

          const updated = parseProjectRow(payload.new);
          if (updated === null) {
            return;
          }

          setProjects((prev) => {
            const exists = prev.some((item) => item.id === updated.id);
            const next = exists
              ? prev.map((item) => (item.id === updated.id ? updated : item))
              : [updated, ...prev];
            return sortProjectsByUpdatedDesc(next);
          });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'companies' },
        (payload) => {
          if (!active) {
            return;
          }

          if (payload.eventType === 'DELETE') {
            const oldRow = isRecord(payload.old) ? payload.old : null;
            const deletedId = oldRow && typeof oldRow.id === 'string' ? oldRow.id : null;
            if (deletedId !== null) {
              setCompanies((prev) => prev.filter((item) => item.id !== deletedId));
            }
            return;
          }

          const updated = parseCompanyRow(payload.new);
          if (updated === null) {
            return;
          }

          setCompanies((prev) => {
            const exists = prev.some((item) => item.id === updated.id);
            return exists
              ? prev.map((item) => (item.id === updated.id ? updated : item))
              : [...prev, updated];
          });
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [instanceId]);

  const companySummaries = useMemo<readonly CompanyOverviewSummary[]>(() => {
    const agentColorById = new Map<string, string>();
    for (const agent of agents) {
      const color =
        typeof agent.sprite_config.color === 'string' && agent.sprite_config.color.trim().length > 0
          ? agent.sprite_config.color.trim()
          : DEFAULT_AGENT_COLOR;
      agentColorById.set(agent.id, color);
    }

    const agentIdsByCompany = new Map<string, string[]>();
    for (const link of companyAgents) {
      const list = agentIdsByCompany.get(link.company_id) ?? [];
      list.push(link.agent_id);
      agentIdsByCompany.set(link.company_id, list);
    }

    return companies.map((company) => {
      const assignedAgentIds = agentIdsByCompany.get(company.id) ?? [];
      const agentAccentColors = assignedAgentIds.map(
        (agentId) => agentColorById.get(agentId) ?? DEFAULT_AGENT_COLOR,
      );

      let runningCount = 0;
      let queuedCount = 0;
      let doneCount = 0;
      let pausedCount = 0;
      let failedCount = 0;
      let lastActivityAt: string | null = null;

      for (const project of projects) {
        if (project.company_id !== company.id) {
          continue;
        }
        if (lastActivityAt === null || Date.parse(project.updated_at) > Date.parse(lastActivityAt)) {
          lastActivityAt = project.updated_at;
        }
        if (project.status === 'running') {
          runningCount += 1;
        } else if (project.status === 'queued') {
          queuedCount += 1;
        } else if (project.status === 'done') {
          doneCount += 1;
        } else if (project.status === 'paused') {
          pausedCount += 1;
        } else if (project.status === 'failed') {
          failedCount += 1;
        }
      }

      return {
        company,
        agentCount: assignedAgentIds.length,
        agentAccentColors,
        runningCount,
        queuedCount,
        doneCount,
        pausedCount,
        failedCount,
        totalProjects: runningCount + queuedCount + doneCount + pausedCount + failedCount,
        lastActivityAt,
      };
    });
  }, [companies, agents, companyAgents, projects]);

  const recentProjects = useMemo<readonly RecentProjectSummary[]>(() => {
    const companyById = new Map<string, DashboardCompanyItem>();
    for (const company of companies) {
      companyById.set(company.id, company);
    }

    return projects.slice(0, MAX_RECENT_PROJECTS).map((project) => {
      const company = companyById.get(project.company_id);
      return {
        project,
        companySlug: company?.slug ?? 'software-house',
        companyName: company?.name ?? 'Unknown Company',
      };
    });
  }, [companies, projects]);

  const totals = useMemo<DashboardTotals>(() => {
    let runningProjects = 0;
    let queuedProjects = 0;
    let doneProjects = 0;

    for (const project of projects) {
      if (project.status === 'running') {
        runningProjects += 1;
      } else if (project.status === 'queued') {
        queuedProjects += 1;
      } else if (project.status === 'done') {
        doneProjects += 1;
      }
    }

    return {
      totalCompanies: companies.length,
      totalAgentsInPool: agents.length,
      totalProjects: projects.length,
      runningProjects,
      queuedProjects,
      doneProjects,
    };
  }, [companies.length, agents.length, projects]);

  return {
    companySummaries,
    recentProjects,
    totals,
    loading,
    error,
  };
}
