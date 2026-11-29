import { Building2, FolderGit2, Radio } from 'lucide-react';
import { AppTopbar } from '@/components/layout/app-topbar';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { useAuth } from '@/features/auth/use-auth';
import {
  CompanyOverviewCard,
  RecentProjectsCard,
  useDashboardOverview,
} from '@/features/dashboard';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';
import { WorkerStatusCard } from '@/features/workers/worker-status-card';
import { cn } from '@/lib/utils';

export function Dashboard() {
  const { isOwner, isVisitor } = useAuth();
  const { workers, loading: workersLoading, error: workersError } = useWorkersRealtime({
    enabled: isOwner,
  });
  const {
    companySummaries,
    recentProjects,
    totalProjectsCount,
    loading: overviewLoading,
    error: overviewError,
  } = useDashboardOverview({ isVisitor });

  const onlineCount = workers.filter((worker) => worker.effectiveStatus === 'online').length;
  const hasMultipleCompanies = companySummaries.length > 1;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-50">
      <AppTopbar />

      <main className="h-[calc(100dvh-3.5rem)] w-full overflow-y-auto scrollbar-none">
        {isVisitor ? (
          /* Clean Centered Visitor Showcase Directory (Companies only — no Workers or Recent Projects) */
          <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
            <section aria-label="Companies" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-zinc-400" />
                  <h2 className="text-sm font-medium text-zinc-100">Open Offices</h2>
                </div>
                <span className="font-mono text-[11px] text-zinc-500">
                  {overviewLoading
                    ? '—'
                    : `${companySummaries.length} ${companySummaries.length === 1 ? 'company' : 'companies'}`}
                </span>
              </div>

              {overviewError !== null && (
                <p className="text-xs text-red-400" role="alert">
                  {overviewError}
                </p>
              )}

              {overviewLoading ? (
                <div className="h-40 animate-pulse rounded-xl border border-zinc-800/80 bg-zinc-900/50" />
              ) : companySummaries.length === 0 ? (
                <Card className="border-zinc-800/80 bg-zinc-900/50">
                  <CardContent className="py-10 text-center text-xs text-zinc-500">
                    No open companies available to visit right now.
                  </CardContent>
                </Card>
              ) : (
                <div
                  className={cn(
                    'grid gap-4',
                    hasMultipleCompanies ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
                  )}
                >
                  {companySummaries.map((summary) => (
                    <CompanyOverviewCard key={summary.company.id} summary={summary} isVisitor />
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* Owner 2-Column Command Center Grid */
          <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              {/* Left Column: Companies + Recent Projects */}
              <div className="min-w-0 space-y-6 lg:col-span-7">
                <section aria-label="Companies" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-zinc-400" />
                      <h2 className="text-sm font-medium text-zinc-100">Companies</h2>
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {overviewLoading
                        ? '—'
                        : `${companySummaries.length} ${companySummaries.length === 1 ? 'workspace' : 'workspaces'}`}
                    </span>
                  </div>

                  {overviewError !== null && (
                    <p className="text-xs text-red-400" role="alert">
                      {overviewError}
                    </p>
                  )}

                  {overviewLoading ? (
                    <div className="h-40 animate-pulse rounded-xl border border-zinc-800/80 bg-zinc-900/50" />
                  ) : companySummaries.length === 0 ? (
                    <Card className="border-zinc-800/80 bg-zinc-900/50">
                      <CardContent className="py-8 text-center text-xs text-zinc-500">
                        No companies found.
                      </CardContent>
                    </Card>
                  ) : (
                    <div
                      className={cn(
                        'grid gap-3',
                        hasMultipleCompanies ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1',
                      )}
                    >
                      {companySummaries.map((summary) => (
                        <CompanyOverviewCard key={summary.company.id} summary={summary} />
                      ))}
                    </div>
                  )}
                </section>

                <section aria-label="Recent projects" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FolderGit2 className="h-4 w-4 text-zinc-400" />
                      <h2 className="text-sm font-medium text-zinc-100">Recent Projects</h2>
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {overviewLoading
                        ? '—'
                        : `Latest ${recentProjects.length}${totalProjectsCount > recentProjects.length ? ` of ${totalProjectsCount}` : ''}`}
                    </span>
                  </div>

                  <RecentProjectsCard
                    items={recentProjects}
                    showCompanyName={hasMultipleCompanies}
                    loading={overviewLoading}
                  />
                </section>
              </div>

              {/* Right Column: Local Workers */}
              <section aria-label="Workers" className="min-w-0 space-y-3 lg:col-span-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Radio
                      className={cn(
                        'h-4 w-4',
                        onlineCount > 0 ? 'text-emerald-400' : 'text-zinc-500',
                      )}
                    />
                    <h2 className="text-sm font-medium text-zinc-100">Workers</h2>
                  </div>
                  <Badge variant={onlineCount > 0 ? 'online' : 'offline'}>
                    {onlineCount}/{workers.length} online
                  </Badge>
                </div>

                {workersError !== null && (
                  <p className="text-xs text-red-400" role="alert">
                    {workersError}
                  </p>
                )}

                {workersLoading ? (
                  <div className="h-40 animate-pulse rounded-xl border border-zinc-800/80 bg-zinc-900/50" />
                ) : workers.length === 0 ? (
                  <Card className="border-zinc-800/80 bg-zinc-900/50">
                    <CardContent className="py-8 text-center text-xs text-zinc-500">
                      No worker nodes connected.
                    </CardContent>
                  </Card>
                ) : (
                  <div className="space-y-3">
                    {workers.map((worker) => (
                      <WorkerStatusCard key={worker.id} worker={worker} />
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
