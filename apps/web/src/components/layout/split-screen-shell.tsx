import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useSplitPane } from '@/components/layout/use-split-pane';
import { cn } from '@/lib/utils';

export interface SplitScreenShellProps {
  readonly stageSlot: ReactNode;
  readonly panelSlot: ReactNode;
  readonly overlaySlot?: ReactNode;
  readonly overlayOpen?: boolean;
  readonly stageLabel?: string;
  readonly panelLabel?: string;
  readonly storageKey?: string;
  readonly defaultRightWidthPx?: number;
  readonly toggleCollapseSignal?: number;
  readonly onPanelCollapsedChange?: (collapsed: boolean) => void;
}

export function SplitScreenShell({
  stageSlot,
  panelSlot,
  overlaySlot,
  overlayOpen = false,
  stageLabel = 'Office',
  panelLabel = 'Control',
  storageKey,
  defaultRightWidthPx,
  toggleCollapseSignal = 0,
  onPanelCollapsedChange,
}: SplitScreenShellProps) {
  const [mobilePane, setMobilePane] = useState<'stage' | 'panel'>('stage');
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const lastHandledToggleSignalRef = useRef(toggleCollapseSignal);

  const {
    effectiveRightWidthPx,
    minRightWidthPx,
    maxRightWidthPx,
    isCollapsed,
    isDragging,
    isSnapCollapseHint,
    collapse,
    expand,
    toggleCollapsed,
    handleSeparatorPointerDown,
    handleSeparatorDoubleClick,
    handleSeparatorKeyDown,
  } = useSplitPane({
    containerRef: workspaceRef,
    storageKey,
    defaultRightWidthPx,
    onCollapsedChange: onPanelCollapsedChange,
  });

  useEffect(() => {
    if (toggleCollapseSignal !== lastHandledToggleSignalRef.current) {
      lastHandledToggleSignalRef.current = toggleCollapseSignal;
      toggleCollapsed();
    }
  }, [toggleCollapseSignal, toggleCollapsed]);

  const panelStyle = {
    '--split-panel-width': `${isCollapsed ? 0 : effectiveRightWidthPx}px`,
  } as CSSProperties;

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] w-full flex-col overflow-hidden bg-zinc-950">
      {/* Mobile / Tablet Pane Switcher (< lg) */}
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

      {/* Main Split Workspace */}
      <div ref={workspaceRef} className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Left Stage (PixiJS Office + Workflow Overlay) */}
        <section
          aria-label="Office stage"
          className={cn(
            'relative h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-zinc-950',
            mobilePane === 'stage' ? 'block' : 'hidden lg:block',
          )}
        >
          {/* Drag Shield prevents PixiJS WebGL canvas from intercepting pointer events during resize */}
          <div
            className={cn(
              'h-full w-full overflow-hidden',
              isDragging && 'pointer-events-none select-none',
            )}
          >
            {stageSlot}
          </div>

          {overlayOpen && overlaySlot !== undefined && (
            <div className="absolute inset-0 z-20 overflow-hidden bg-zinc-950/92 backdrop-blur-sm">
              {overlaySlot}
            </div>
          )}
        </section>

        {/* Desktop Draggable Divider (visible only when right panel is expanded) */}
        {!isCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize side panel"
            aria-valuemin={minRightWidthPx}
            aria-valuemax={maxRightWidthPx}
            aria-valuenow={effectiveRightWidthPx}
            tabIndex={0}
            title="Drag to resize · Double-click to reset"
            onPointerDown={handleSeparatorPointerDown}
            onDoubleClick={handleSeparatorDoubleClick}
            onKeyDown={handleSeparatorKeyDown}
            className={cn(
              'group relative z-20 -mx-1.5 hidden w-3 shrink-0 cursor-col-resize select-none items-center justify-center focus:outline-none lg:flex',
            )}
          >
            {/* 1px Visual Seam Line */}
            <div
              className={cn(
                'pointer-events-none h-full w-px transition-all duration-150',
                isSnapCollapseHint
                  ? 'w-0.5 bg-amber-400/90 shadow-[0_0_10px_rgba(251,191,36,0.55)]'
                  : isDragging
                    ? 'w-0.5 bg-emerald-400/85 shadow-[0_0_10px_rgba(52,211,153,0.45)]'
                    : 'bg-zinc-800/80 group-hover:w-0.5 group-hover:bg-zinc-500/85 group-focus-visible:w-0.5 group-focus-visible:bg-emerald-400/85',
              )}
            />

            {/* Center Grip Handle Indicator */}
            <div
              className={cn(
                'pointer-events-none absolute top-1/2 h-9 w-1 -translate-y-1/2 rounded-full transition-all duration-150',
                isSnapCollapseHint
                  ? 'bg-amber-400'
                  : isDragging
                    ? 'bg-emerald-400'
                    : 'bg-zinc-700/75 group-hover:bg-zinc-300 group-focus-visible:bg-emerald-400',
              )}
            />

            {/* Quick Collapse Button (stopPropagation prevents accidental drag start) */}
            <button
              type="button"
              aria-label={`Collapse ${panelLabel} panel`}
              title={`Collapse ${panelLabel} panel`}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={collapse}
              className={cn(
                'absolute top-[calc(50%-2.75rem)] flex h-7 w-5 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900/95 text-zinc-400 shadow-sm backdrop-blur-sm transition-all duration-150 hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 cursor-pointer',
                isDragging
                  ? 'pointer-events-none opacity-0'
                  : 'opacity-75 group-hover:opacity-100 focus-visible:opacity-100',
              )}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Right Side Panel (stays mounted when collapsed to preserve draft text & Realtime subscriptions) */}
        <aside
          aria-label="Control and live feed"
          style={panelStyle}
          className={cn(
            'h-full min-h-0 shrink-0 overflow-hidden bg-zinc-950',
            mobilePane === 'panel' ? 'block w-full flex-1 lg:flex-none' : 'hidden lg:block',
            'lg:w-[var(--split-panel-width)]',
            isDragging
              ? 'lg:transition-none'
              : 'lg:transition-[width,opacity] lg:duration-200 lg:ease-out',
            isCollapsed
              ? 'lg:pointer-events-none lg:border-l-0 lg:opacity-0'
              : 'lg:opacity-100',
          )}
        >
          <div className="h-full w-full overflow-y-auto scrollbar-none lg:min-w-[320px]">
            {panelSlot}
          </div>
        </aside>

        {/* Desktop Floating Reopen Edge Tab (centered vertically to avoid ThemeSwitcher & Zoom HUD) */}
        {isCollapsed && (
          <button
            type="button"
            aria-label={`Expand ${panelLabel} panel`}
            title={`Show ${panelLabel} panel`}
            onClick={expand}
            className="group absolute right-0 top-1/2 z-20 hidden -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 border-zinc-700/80 bg-zinc-900/90 py-3 pl-1.5 pr-1 text-zinc-300 shadow-lg backdrop-blur-md transition-colors hover:border-zinc-600 hover:bg-zinc-800/95 hover:text-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 cursor-pointer lg:flex"
          >
            <ChevronLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
          </button>
        )}
      </div>
    </div>
  );
}
