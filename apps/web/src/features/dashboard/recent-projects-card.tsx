import type { ProjectStatus } from '@poh-company/shared';
import { GitBranch, GitPullRequest } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import type { RecentProjectSummary } from '@/features/dashboard/use-dashboard-overview';
import { cn } from '@/lib/utils';

export interface RecentProjectsCardProps {
  readonly items: readonly RecentProjectSummary[];
  readonly showCompanyName?: boolean;
  readonly loading?: boolean;
}

const STATUS_PILL_STYLES: Readonly<Record<ProjectStatus, string>> = {
  running: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  queued: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  paused: 'border-zinc-700/80 bg-zinc-800/70 text-zinc-300',
  done: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  failed: 'border-red-500/30 bg-red-500/10 text-red-300',
};

function formatRelativeTime(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return '—';
  }

  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 60) {
    return 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function RecentProjectsCard({
  items,
  showCompanyName = false,
  loading = false,
}: RecentProjectsCardProps) {
  const navigate = useNavigate();

  const openProject = (companySlug: string, projectId: string): void => {
    navigate(
      `/company/${encodeURIComponent(companySlug)}?project=${encodeURIComponent(projectId)}`,
    );
  };

  const handleRowKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    companySlug: string,
    projectId: string,
  ): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openProject(companySlug, projectId);
    }
  };

  if (loading) {
    return (
      <Card className="border-zinc-800/80 bg-zinc-900/60">
        <CardContent className="space-y-2.5 py-4">
          <div className="h-9 animate-pulse rounded-lg bg-zinc-800/50" />
          <div className="h-9 animate-pulse rounded-lg bg-zinc-800/40" />
          <div className="h-9 animate-pulse rounded-lg bg-zinc-800/30" />
        </CardContent>
      </Card>
    );
  }

  if (items.length === 0) {
    return (
      <Card className="border-zinc-800/80 bg-zinc-900/60">
        <CardContent className="py-6 text-center text-xs text-zinc-500">
          No projects yet — open an office to launch your first build.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden border-zinc-800/80 bg-zinc-900/60">
      <div className="divide-y divide-zinc-800/70">
        {items.map(({ project, companySlug, companyName }) => (
          <div
            key={project.id}
            role="link"
            tabIndex={0}
            onClick={() => openProject(companySlug, project.id)}
            onKeyDown={(event) => handleRowKeyDown(event, companySlug, project.id)}
            className="group flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-zinc-800/45 focus-visible:bg-zinc-800/60 focus-visible:outline-none cursor-pointer"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium text-zinc-100 group-hover:text-white">
                  {project.title}
                </span>
                {showCompanyName && (
                  <span className="hidden truncate font-mono text-[10px] text-zinc-500 sm:inline">
                    {companyName}
                  </span>
                )}
              </div>

              {project.branch_name !== null && project.branch_name.length > 0 && (
                <div className="mt-1 flex items-center gap-1 font-mono text-[10px] text-zinc-500">
                  <GitBranch className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{project.branch_name}</span>
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {project.pr_url !== null && project.pr_url.length > 0 && (
                <a
                  href={project.pr_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open Pull Request"
                  aria-label={`Open Pull Request for ${project.title}`}
                  onClick={(event) => event.stopPropagation()}
                  className="flex h-6 w-6 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-100"
                >
                  <GitPullRequest className="h-3 w-3" />
                </a>
              )}

              <span
                className={cn(
                  'inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium',
                  STATUS_PILL_STYLES[project.status],
                )}
              >
                {project.status}
              </span>

              <span className="w-14 text-right font-mono text-[10px] tabular-nums text-zinc-500">
                {formatRelativeTime(project.updated_at)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
