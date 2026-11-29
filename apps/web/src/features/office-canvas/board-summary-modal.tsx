import type { Project, ProjectMessage, ProjectStatus } from '@poh-company/shared';
import { ExternalLink, GitBranch, LayoutGrid, X } from 'lucide-react';
import { useEffect } from 'react';
import type { BoardTargetInfo } from '@/features/office-canvas/office-interaction';
import { cn } from '@/lib/utils';

export interface BoardSummaryModalProps {
  readonly board: BoardTargetInfo;
  readonly project: Project | null;
  readonly recentMessages: readonly ProjectMessage[];
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly isReadOnlyVisitor?: boolean;
  readonly hasActiveWorkingAgent?: boolean;
  readonly onClose: () => void;
}

const STATUS_PILL_STYLES: Readonly<Record<ProjectStatus, string>> = {
  running: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  queued: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
  paused: 'border-zinc-700 bg-zinc-800/80 text-zinc-300',
  done: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  failed: 'border-red-500/35 bg-red-500/15 text-red-300',
};

function formatShortTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return '--:--';
  }
  return new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Compact dark-glass popover opened by pressing `[E]` next to a department board
 * (`Kanban Board`, `Wireframe Board`, or `Blueprint Board`).
 * Press `Esc` to close this modal without exiting Character Control Mode.
 */
export function BoardSummaryModal({
  board,
  project,
  recentMessages,
  agentNameById,
  isReadOnlyVisitor = false,
  hasActiveWorkingAgent = false,
  onClose,
}: BoardSummaryModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const latestSteps = recentMessages.slice(-5).reverse();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={board.label}
      onClick={onClose}
      className="absolute inset-0 z-20 flex items-center justify-center bg-zinc-950/60 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[80%] w-full max-w-sm flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/95 shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <LayoutGrid className="h-4 w-4 shrink-0 text-emerald-400" />
            <h3 className="truncate text-xs font-semibold text-zinc-100">{board.label}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close board summary"
            title="Close (Esc)"
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5 scrollbar-none">
          {isReadOnlyVisitor ? (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/65 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-zinc-100">Studio Status</p>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium',
                      hasActiveWorkingAgent
                        ? 'border-sky-500/35 bg-sky-500/15 text-sky-300'
                        : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
                    )}
                  >
                    {hasActiveWorkingAgent ? 'working' : 'open'}
                  </span>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-400">
                  Our AI software house team collaborates across the office floor in real time.
                  Walk around to greet coworkers or leave a note in the entrance mailbox!
                </p>
              </div>
            </div>
          ) : project === null ? (
            <p className="py-4 text-center text-xs text-zinc-500">No active project selected</p>
          ) : (
            <>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/65 p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="truncate text-xs font-medium text-zinc-100">{project.title}</p>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium',
                      STATUS_PILL_STYLES[project.status],
                    )}
                  >
                    {project.status}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2.5 font-mono text-[10px] text-zinc-400">
                  {project.branch_name !== null && project.branch_name.length > 0 && (
                    <span className="inline-flex items-center gap-1 truncate">
                      <GitBranch className="h-3 w-3 shrink-0 text-zinc-500" />
                      <span className="truncate">{project.branch_name}</span>
                    </span>
                  )}
                  {project.pr_url !== null && project.pr_url.length > 0 && (
                    <a
                      href={project.pr_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200"
                    >
                      <span>Open PR</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  Latest Progress
                </p>
                {latestSteps.length === 0 ? (
                  <p className="rounded-lg border border-zinc-800/70 bg-zinc-900/40 px-3 py-2 text-[11px] text-zinc-500">
                    No updates recorded yet
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {latestSteps.map((msg) => {
                      const senderName =
                        msg.sender_agent_id !== null
                          ? (agentNameById.get(msg.sender_agent_id) ?? 'Agent')
                          : 'System';
                      return (
                        <div
                          key={msg.id}
                          className="rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-2.5 py-2"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-[9px]">
                            <span className="truncate font-medium text-zinc-200">{senderName}</span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span className="rounded bg-zinc-800 px-1 text-zinc-400">
                                {msg.step_status}
                              </span>
                              <span className="text-zinc-500">
                                {formatShortTime(msg.created_at)}
                              </span>
                            </div>
                          </div>
                          <p className="mt-1 line-clamp-1 text-[11px] text-zinc-300">
                            {msg.summary_text}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
