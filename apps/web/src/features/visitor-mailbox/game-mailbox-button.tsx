import type { MouseEvent, PointerEvent, TouchEvent } from 'react';
import { cn } from '@/lib/utils';

export interface GameMailboxButtonProps {
  readonly isOwner: boolean;
  readonly unreadCount?: number;
  readonly onClick: () => void;
  readonly className?: string;
}

function PixelMailboxIcon({ hasAlert }: { readonly hasAlert: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={20}
      height={20}
      aria-hidden="true"
      shapeRendering="crispEdges"
      className="h-5 w-5 shrink-0"
    >
      {/* Post base */}
      <rect x="7" y="11" width="2" height="5" fill="#71717a" />
      <rect x="8" y="11" width="1" height="5" fill="#52525b" />
      <rect x="6" y="15" width="4" height="1" fill="#3f3f46" />

      {/* Mailbox outer outline & roof dome */}
      <rect x="3" y="4" width="9" height="1" fill="#7dd3fc" />
      <rect x="2" y="5" width="11" height="6" fill="#0284c7" />
      <rect x="3" y="5" width="9" height="1" fill="#38bdf8" />
      <rect x="2" y="10" width="11" height="1" fill="#0369a1" />

      {/* Front face & dark recessed mail slot */}
      <rect x="3" y="6" width="5" height="4" fill="#0ea5e9" />
      <rect x="4" y="7" width="4" height="2" fill="#09090b" />

      {/* White envelope peeking out of the slot */}
      <rect x="4" y="7" width="3" height="2" fill="#f8fafc" />
      <rect x="5" y="8" width="1" height="1" fill="#cbd5e1" />

      {/* Side panel shading */}
      <rect x="9" y="6" width="3" height="4" fill="#0369a1" />

      {/* Raised red mailbox flag (classic retro game indicator) */}
      <rect x="12" y="3" width="1" height="6" fill="#ef4444" />
      <rect x="13" y="3" width="2" height="2" fill={hasAlert ? '#fbbf24' : '#f87171'} />
      <rect x="13" y="4" width="2" height="1" fill="#dc2626" />
    </svg>
  );
}

/**
 * Retro Pixel-Art Game HUD button for opening the Office Mailbox from anywhere on the map
 * (both Desktop and Mobile) without interfering with PixiJS canvas pointer/touch controls.
 */
export function GameMailboxButton({
  isOwner,
  unreadCount = 0,
  onClick,
  className,
}: GameMailboxButtonProps) {
  const hasUnread = isOwner && unreadCount > 0;
  const badgeText = unreadCount > 9 ? '9+' : String(unreadCount);

  const stopCanvasPropagation = (
    event: PointerEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>,
  ): void => {
    event.stopPropagation();
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    onClick();
  };

  return (
    <button
      type="button"
      onPointerDown={stopCanvasPropagation}
      onTouchStart={stopCanvasPropagation}
      onClick={handleClick}
      aria-label={
        isOwner
          ? hasUnread
            ? `Open Visitor Mailbox (${unreadCount} unread)`
            : 'Open Visitor Mailbox'
          : 'Open Mailbox to leave a note'
      }
      title={isOwner ? 'Visitor Mailbox' : 'Mailbox — Leave a note'}
      className={cn(
        'group relative inline-flex min-h-[40px] items-center gap-2 rounded-lg border-2 px-2.5 py-1.5 font-mono text-xs font-semibold tracking-wide backdrop-blur-md select-none cursor-pointer transition-all duration-100',
        'bg-zinc-900/92 text-zinc-100 shadow-[0_3px_0_0_rgba(0,0,0,0.75)]',
        'active:translate-y-[2px] active:shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70',
        hasUnread
          ? 'border-amber-400/80 text-amber-100 hover:border-amber-300 hover:bg-zinc-800/95'
          : 'border-sky-400/55 hover:border-amber-300/80 hover:bg-zinc-800/95',
        className,
      )}
    >
      <PixelMailboxIcon hasAlert={hasUnread} />
      <span className="text-[11px] sm:text-xs">Mailbox</span>

      {hasUnread ? (
        <span
          aria-hidden="true"
          className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-sm border border-red-300/80 bg-red-600 px-1 font-mono text-[10px] font-bold leading-none text-white shadow-sm"
        >
          {badgeText}
        </span>
      ) : (
        !isOwner && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-xs border border-amber-200/80 bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)] animate-pulse"
          />
        )
      )}
    </button>
  );
}
