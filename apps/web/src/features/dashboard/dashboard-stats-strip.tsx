import { Bot, Building2, FolderKanban, Radio } from 'lucide-react';
import type { DashboardTotals } from '@/features/dashboard/use-dashboard-overview';
import { cn } from '@/lib/utils';

export interface DashboardStatsStripProps {
  readonly onlineWorkers: number;
  readonly totalWorkers: number;
  readonly totals: DashboardTotals;
  readonly loading?: boolean;
}

export function DashboardStatsStrip({
  onlineWorkers,
  totalWorkers,
  totals,
  loading = false,
}: DashboardStatsStripProps) {
  const hasOnlineWorker = onlineWorkers > 0;
  const projectSubtext =
    totals.runningProjects > 0 || totals.queuedProjects > 0
      ? [
          totals.runningProjects > 0 ? `${totals.runningProjects} running` : null,
          totals.queuedProjects > 0 ? `${totals.queuedProjects} queued` : null,
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')
      : `${totals.doneProjects} completed`;

  return (
    <section
      aria-label="Workspace overview metrics"
      className="grid grid-cols-2 gap-3 lg:grid-cols-4"
    >
      {/* 1. Workers */}
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-4 py-3.5 transition-colors hover:border-zinc-700/80">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Workers
          </span>
          <Radio
            className={cn(
              'h-3.5 w-3.5',
              hasOnlineWorker ? 'text-emerald-400' : 'text-zinc-500',
            )}
          />
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-50">
            {onlineWorkers}/{totalWorkers}
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                hasOnlineWorker ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600',
              )}
            />
            {hasOnlineWorker ? 'Online' : 'Offline'}
          </span>
        </div>
      </div>

      {/* 2. Companies */}
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-4 py-3.5 transition-colors hover:border-zinc-700/80">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Companies
          </span>
          <Building2 className="h-3.5 w-3.5 text-zinc-400" />
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-50">
            {loading ? '—' : totals.totalCompanies}
          </span>
          <span className="font-mono text-[11px] text-zinc-500">Active</span>
        </div>
      </div>

      {/* 3. Agent Pool */}
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-4 py-3.5 transition-colors hover:border-zinc-700/80">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Agent Pool
          </span>
          <Bot className="h-3.5 w-3.5 text-zinc-400" />
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-50">
            {loading ? '—' : totals.totalAgentsInPool}
          </span>
          <span className="font-mono text-[11px] text-zinc-500">Roles</span>
        </div>
      </div>

      {/* 4. Projects */}
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-4 py-3.5 transition-colors hover:border-zinc-700/80">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Projects
          </span>
          <FolderKanban className="h-3.5 w-3.5 text-zinc-400" />
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="text-2xl font-semibold tabular-nums tracking-tight text-zinc-50">
            {loading ? '—' : totals.totalProjects}
          </span>
          <span className="truncate font-mono text-[11px] text-zinc-400">
            {loading ? '—' : projectSubtext}
          </span>
        </div>
      </div>
    </section>
  );
}
