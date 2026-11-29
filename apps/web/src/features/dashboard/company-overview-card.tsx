import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CompanyOverviewSummary } from '@/features/dashboard/use-dashboard-overview';

export interface CompanyOverviewCardProps {
  readonly summary: CompanyOverviewSummary;
  readonly isVisitor?: boolean;
}

function formatShortRelativeTime(isoTimestamp: string | null): string | null {
  if (isoTimestamp === null) {
    return null;
  }
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return null;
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

export function CompanyOverviewCard({ summary, isVisitor = false }: CompanyOverviewCardProps) {
  const {
    company,
    agentCount,
    agentAccentColors,
    runningCount,
    queuedCount,
    doneCount,
    totalProjects,
    lastActivityAt,
  } = summary;

  const visibleColors = agentAccentColors.slice(0, 12);
  const extraCount = Math.max(0, agentAccentColors.length - visibleColors.length);
  const relativeUpdated = formatShortRelativeTime(lastActivityAt);

  return (
    <Link
      to={`/company/${encodeURIComponent(company.slug)}`}
      className="group block focus-visible:outline-none"
    >
      <Card className="h-full border-zinc-800/80 bg-zinc-900/60 transition-all duration-150 group-hover:border-zinc-600 group-hover:bg-zinc-900/80 group-focus-visible:border-emerald-500/60">
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="truncate text-base text-zinc-50">{company.name}</CardTitle>
              <Badge variant="outline" className="font-mono text-[10px] text-zinc-400">
                {company.domain_type}
              </Badge>
            </div>
            <CardDescription className="font-mono text-xs text-zinc-500">
              /{company.slug}
              {relativeUpdated !== null ? ` · updated ${relativeUpdated}` : ''}
            </CardDescription>
          </div>

          <ArrowUpRight className="h-4 w-4 shrink-0 text-zinc-500 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-zinc-100" />
        </CardHeader>

        <CardContent className="space-y-3.5 pt-0">
          {/* Agent Roster Color Dots */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800/70 bg-zinc-950/55 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleColors.length > 0 ? (
                visibleColors.map((color, index) => (
                  <span
                    key={`${company.id}-dot-${index}`}
                    className="h-2.5 w-2.5 rounded-full ring-1 ring-zinc-950"
                    style={{ backgroundColor: color }}
                  />
                ))
              ) : (
                <span className="h-2.5 w-2.5 rounded-full bg-zinc-700" />
              )}
              {extraCount > 0 && (
                <span className="font-mono text-[10px] text-zinc-500">+{extraCount}</span>
              )}
            </div>

            <span className="shrink-0 font-mono text-[11px] text-zinc-400">
              {agentCount} {agentCount === 1 ? 'agent' : 'agents'}
            </span>
          </div>

          {/* Live Project Status Counters (Owner) or Public Showcase Cue (Visitor) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-3">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
              {isVisitor ? (
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span>Open for visits</span>
                </span>
              ) : totalProjects === 0 ? (
                <span className="text-zinc-500">No projects yet</span>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                    <span className="tabular-nums text-zinc-200">{runningCount}</span>
                    <span className="text-zinc-500">running</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    <span className="tabular-nums text-zinc-200">{queuedCount}</span>
                    <span className="text-zinc-500">queued</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    <span className="tabular-nums text-zinc-200">{doneCount}</span>
                    <span className="text-zinc-500">done</span>
                  </span>
                </>
              )}
            </div>

            <span className="text-xs font-medium text-zinc-400 transition-colors group-hover:text-emerald-300">
              {isVisitor ? 'Visit Office →' : 'Open Office →'}
            </span>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
