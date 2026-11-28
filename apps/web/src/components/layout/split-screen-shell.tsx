import { type ReactNode, useState } from 'react';
import { cn } from '@/lib/utils';

export interface SplitScreenShellProps {
  readonly stageSlot: ReactNode;
  readonly panelSlot: ReactNode;
  readonly overlaySlot?: ReactNode;
  readonly overlayOpen?: boolean;
  readonly stageLabel?: string;
  readonly panelLabel?: string;
}

export function SplitScreenShell({
  stageSlot,
  panelSlot,
  overlaySlot,
  overlayOpen = false,
  stageLabel = 'Office',
  panelLabel = 'Control',
}: SplitScreenShellProps) {
  const [mobilePane, setMobilePane] = useState<'stage' | 'panel'>('stage');

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] w-full flex-col overflow-hidden bg-zinc-950">
      <div className="flex shrink-0 border-b border-zinc-800/80 bg-zinc-950 px-3 py-1.5 lg:hidden">
        <div className="grid w-full grid-cols-2 gap-1 rounded-lg bg-zinc-900/90 p-1">
          <button
            type="button"
            onClick={() => setMobilePane('stage')}
            className={cn(
              'rounded-md py-1 text-xs font-medium transition-colors cursor-pointer',
              mobilePane === 'stage'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            {stageLabel}
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('panel')}
            className={cn(
              'rounded-md py-1 text-xs font-medium transition-colors cursor-pointer',
              mobilePane === 'panel'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            {panelLabel}
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1.45fr)_minmax(360px,1fr)]">
        <section
          aria-label="Office stage"
          className={cn(
            'relative h-full min-h-0 overflow-hidden bg-zinc-950 lg:border-r lg:border-zinc-800/80',
            mobilePane === 'stage' ? 'block' : 'hidden lg:block',
          )}
        >
          <div className="h-full w-full overflow-hidden">{stageSlot}</div>

          {overlayOpen && overlaySlot !== undefined && (
            <div className="absolute inset-0 z-20 overflow-hidden bg-zinc-950/92 backdrop-blur-sm">
              {overlaySlot}
            </div>
          )}
        </section>

        <aside
          aria-label="Control and live feed"
          className={cn(
            'h-full min-h-0 overflow-y-auto bg-zinc-950 scrollbar-none',
            mobilePane === 'panel' ? 'block' : 'hidden lg:block',
          )}
        >
          {panelSlot}
        </aside>
      </div>
    </div>
  );
}
