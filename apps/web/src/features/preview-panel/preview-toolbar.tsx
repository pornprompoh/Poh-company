import {
  SCREENSHOT_POLICY,
  type Project,
  type ScreenshotViewport,
} from '@poh-company/shared';
import {
  ExternalLink,
  GitBranch,
  Globe,
  Monitor,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface PreviewToolbarProps {
  readonly project: Project | null;
  readonly viewport: ScreenshotViewport;
  readonly onViewportChange: (viewport: ScreenshotViewport) => void;
  readonly totalCount: number;
  readonly clearing: boolean;
  readonly isReadOnlyVisitor?: boolean;
  readonly onClearCache: () => Promise<void>;
}

const CONFIRM_RESET_MS = 3000;

export function PreviewToolbar({
  project,
  viewport,
  onViewportChange,
  totalCount,
  clearing,
  isReadOnlyVisitor = false,
  onClearCache,
}: PreviewToolbarProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) {
      return;
    }
    const timer = window.setTimeout(() => {
      setConfirmClear(false);
    }, CONFIRM_RESET_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [confirmClear]);

  useEffect(() => {
    setConfirmClear(false);
  }, [project?.id]);

  const handleClearClick = (): void => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    void onClearCache();
  };

  return (
    <div className="shrink-0 space-y-2 border-b border-zinc-800/80 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-0.5 rounded-md bg-zinc-900 p-0.5"
          role="group"
          aria-label="Viewport size"
        >
          {SCREENSHOT_POLICY.viewports.map((vp) => {
            const active = viewport === vp;
            return (
              <button
                key={vp}
                type="button"
                onClick={() => onViewportChange(vp)}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] transition-colors cursor-pointer',
                  active
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                {vp === 1440 ? (
                  <Monitor className="h-3 w-3" />
                ) : (
                  <Smartphone className="h-3 w-3" />
                )}
                <span>{vp}px</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <span
            className="font-mono text-[10px] text-zinc-500"
            title="Rolling screenshot quota per project"
          >
            {totalCount}/{SCREENSHOT_POLICY.maxCapPerProject}
          </span>

          {!isReadOnlyVisitor && (
            <Button
              variant={confirmClear ? 'outline' : 'ghost'}
              size="sm"
              disabled={project === null || totalCount === 0 || clearing}
              onClick={handleClearClick}
              className={cn(
                'h-7 px-2 text-[11px]',
                confirmClear
                  ? 'border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:text-red-200'
                  : 'text-zinc-400 hover:text-zinc-100',
              )}
              aria-label={confirmClear ? 'Confirm clear screenshot cache' : 'Clear screenshot cache'}
            >
              <Trash2 className="h-3 w-3" />
              <span>{clearing ? 'Clearing...' : confirmClear ? 'Confirm?' : 'Clear Cache'}</span>
            </Button>
          )}
        </div>
      </div>

      {project !== null && (
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          {!isReadOnlyVisitor &&
            (project.local_port !== null ? (
              <a
                href={`http://127.0.0.1:${project.local_port}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 transition-colors hover:bg-emerald-500/20"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <Globe className="h-3 w-3" />
                <span>localhost:{project.local_port}</span>
              </a>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-0.5 text-zinc-500">
                <Globe className="h-3 w-3" />
                <span>Dev server idle</span>
              </span>
            ))}

          {project.pr_url !== null && (
            <a
              href={project.pr_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-zinc-200 transition-colors hover:border-zinc-600 hover:text-white"
            >
              <ExternalLink className="h-3 w-3 text-emerald-400" />
              <span>Pull Request</span>
            </a>
          )}

          {project.branch_name !== null && (
            <span
              className="inline-flex max-w-[180px] items-center gap-1 rounded-md border border-zinc-800/80 bg-zinc-900/50 px-2 py-0.5 text-zinc-400"
              title={project.branch_name}
            >
              <GitBranch className="h-3 w-3 shrink-0" />
              <span className="truncate">{project.branch_name}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
