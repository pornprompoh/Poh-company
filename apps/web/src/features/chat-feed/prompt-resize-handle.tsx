import { Maximize2, Minimize2 } from 'lucide-react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { cn } from '@/lib/utils';

export interface PromptResizeHandleProps {
  readonly minHeightPx: number;
  readonly maxHeightPx: number;
  readonly currentHeightPx: number;
  readonly isDragging: boolean;
  readonly isExpandedToHalf: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onDoubleClick: () => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly onToggleHalfScreen: () => void;
}

/**
 * Minimal dark-mode vertical drag handle mounted along the top edge of the chat composer.
 * Supports mouse/touch drag (`ns-resize`), double-click reset, keyboard arrow resize,
 * and a 1-click 50% expand/restore icon button.
 */
export function PromptResizeHandle({
  minHeightPx,
  maxHeightPx,
  currentHeightPx,
  isDragging,
  isExpandedToHalf,
  onPointerDown,
  onDoubleClick,
  onKeyDown,
  onToggleHalfScreen,
}: PromptResizeHandleProps) {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize prompt input"
      aria-valuemin={minHeightPx}
      aria-valuemax={maxHeightPx}
      aria-valuenow={currentHeightPx}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className="group relative flex h-3.5 w-full shrink-0 cursor-ns-resize touch-none select-none items-center justify-center focus:outline-none"
    >
      {/* Subtle full-width seam line */}
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 transition-colors',
          isDragging
            ? 'bg-emerald-400/80'
            : 'bg-zinc-800/80 group-hover:bg-zinc-600/90 group-focus-visible:bg-emerald-400/80',
        )}
      />

      {/* Centered Grip Pill */}
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none relative z-10 h-1 w-10 rounded-full transition-colors',
          isDragging
            ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.45)]'
            : 'bg-zinc-700/75 group-hover:bg-zinc-400 group-focus-visible:bg-emerald-400',
        )}
      />

      {/* 1-Click 50% Expand / Restore Toggle Button */}
      <button
        type="button"
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={onToggleHalfScreen}
        aria-label={isExpandedToHalf ? 'Restore prompt size' : 'Expand prompt to 50%'}
        title={isExpandedToHalf ? 'Restore size' : 'Expand 50%'}
        className="absolute right-2.5 top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded border border-zinc-800/90 bg-zinc-900/95 text-zinc-400 opacity-75 transition-all hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500/60"
      >
        {isExpandedToHalf ? (
          <Minimize2 className="h-2.5 w-2.5" />
        ) : (
          <Maximize2 className="h-2.5 w-2.5" />
        )}
      </button>
    </div>
  );
}
