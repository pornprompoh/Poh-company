import { Gamepad2, LogOut, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ControlSessionSnapshot } from '@/features/office-canvas/agent-player-controller';
import {
  getCharacterAssetPaths,
  resolveCharacterCandidateKeys,
} from '@/features/office-canvas/office-theme-registry';
import { cn } from '@/lib/utils';

export interface ControlModeHudProps {
  readonly session: ControlSessionSnapshot;
  readonly onRequestExit: () => void;
}

function getAgentInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AG';
  if (parts.length === 1) return (parts[0] ?? 'AG').slice(0, 2).toUpperCase();
  return `${(parts[0] ?? '')[0] ?? ''}${(parts[1] ?? '')[0] ?? ''}`.toUpperCase();
}

/**
 * Compact dark-mode HUD pill shown only while actively controlling an agent
 * or while the agent walks back to their desk. Positioned bottom-left to avoid
 * colliding with top-left status pill, top-right ThemeSwitcher, and bottom-right Zoom HUD.
 */
export function ControlModeHud({ session, onRequestExit }: ControlModeHudProps) {
  const [avatarIndex, setAvatarIndex] = useState(0);
  const agent = session.agent;

  const avatarUrls = useMemo<readonly string[]>(() => {
    if (agent === null) {
      return [];
    }
    const keys = resolveCharacterCandidateKeys(agent);
    return keys.map((key) => getCharacterAssetPaths(key).idle);
  }, [agent]);

  useEffect(() => {
    setAvatarIndex(0);
  }, [agent?.id]);

  if (session.mode === 'inactive' || agent === null) {
    return null;
  }

  const activeAvatarUrl = avatarUrls[avatarIndex] ?? null;
  const accentColor = agent.sprite_config.color ?? '#34d399';
  const isReturningForWork = session.mode === 'returning_for_work';
  const isReturningManual = session.mode === 'returning_manual';
  const isReturning = isReturningForWork || isReturningManual;

  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-8.5rem)] flex-wrap items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/92 px-3 py-2 shadow-2xl backdrop-blur-md"
    >
      {/* Small Pixel Art Avatar */}
      <div
        className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-zinc-900"
        style={{ borderColor: `${accentColor}66` }}
      >
        {activeAvatarUrl !== null ? (
          <img
            src={activeAvatarUrl}
            alt={agent.name}
            onError={() => setAvatarIndex((idx) => idx + 1)}
            style={{ imageRendering: 'pixelated' }}
            className="h-6 w-6 object-contain"
            draggable={false}
          />
        ) : (
          <span className="font-mono text-[10px] font-bold" style={{ color: accentColor }}>
            {getAgentInitials(agent.name)}
          </span>
        )}
      </div>

      {/* Agent Name + Status */}
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-zinc-100">{agent.name}</span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
              isReturningForWork
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : isReturningManual
                  ? 'border-zinc-700 bg-zinc-800/80 text-zinc-300'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
            )}
          >
            {isReturning ? (
              <RotateCcw className="h-2.5 w-2.5 animate-spin" />
            ) : (
              <Gamepad2 className="h-2.5 w-2.5" />
            )}
            <span>
              {isReturningForWork
                ? `${session.recallReason ?? 'Incoming work'} · Returning to desk...`
                : isReturningManual
                  ? 'Returning to desk...'
                  : 'Controlling'}
            </span>
          </span>
        </div>

        {!isReturning && (
          <p className="mt-0.5 font-mono text-[10px] text-zinc-500">
            WASD / Arrows / Click floor
          </p>
        )}
      </div>

      {/* Return & Exit Button */}
      <button
        type="button"
        disabled={isReturning}
        onClick={onRequestExit}
        className={cn(
          'ml-1 inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors',
          isReturning
            ? 'cursor-not-allowed border-zinc-800 bg-zinc-900/60 text-zinc-500'
            : 'cursor-pointer border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 hover:text-white',
        )}
        title="Walk back to desk and exit control mode (Esc)"
      >
        <LogOut className="h-3 w-3" />
        <span>{isReturning ? 'Returning...' : 'Return & Exit'}</span>
        {!isReturning && <span className="font-mono text-[9px] text-zinc-500">Esc</span>}
      </button>
    </div>
  );
}
