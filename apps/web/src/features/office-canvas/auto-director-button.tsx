import { Video } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface AutoDirectorButtonProps {
  readonly enabled: boolean;
  readonly compact?: boolean;
  readonly onToggle: () => void;
}

/**
 * Minimal top-right HUD pill for toggling Auto-Director Camera (`Follow Action`).
 */
export function AutoDirectorButton({
  enabled,
  compact = false,
  onToggle,
}: AutoDirectorButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={enabled}
      aria-label={enabled ? 'Disable Auto-Director camera' : 'Enable Auto-Director camera'}
      title={
        enabled
          ? 'Auto-Director: ON (Following active work — drag map to release)'
          : 'Auto-Director: OFF (Click to follow live work)'
      }
      className={cn(
        'flex h-7 items-center gap-1.5 rounded-full border text-[11px] font-medium shadow-lg backdrop-blur transition-colors cursor-pointer',
        compact ? 'px-2' : 'px-2.5',
        enabled
          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:border-emerald-400/70'
          : 'border-zinc-700/80 bg-zinc-900/85 text-zinc-400 hover:border-zinc-500 hover:text-zinc-100',
      )}
    >
      <Video className="h-3 w-3 shrink-0" />
      {!compact && <span>Follow</span>}
      {enabled && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
      )}
    </button>
  );
}
