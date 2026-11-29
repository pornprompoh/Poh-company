import type { OfficeEmoteKey } from '@poh-company/shared';
import { Coffee, Droplets, Gamepad2, LogOut, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ControlSessionSnapshot } from '@/features/office-canvas/agent-player-controller';
import {
  getCharacterAssetPaths,
  resolveCharacterCandidateKeys,
} from '@/features/office-canvas/office-theme-registry';
import { cn } from '@/lib/utils';

export interface ControlModeHudProps {
  readonly session: ControlSessionSnapshot;
  readonly isWarpingOut?: boolean;
  readonly isTouchDevice?: boolean;
  readonly onRequestExit: () => void;
  readonly onTriggerEmote?: (emote: OfficeEmoteKey) => void;
}

interface QuickEmoteButtonSpec {
  readonly key: OfficeEmoteKey;
  readonly label: string;
  readonly shortcut: string;
  readonly ringClass: string;
}

const QUICK_EMOTE_BUTTONS: readonly QuickEmoteButtonSpec[] = [
  { key: 'wave', label: 'Wave', shortcut: '1', ringClass: 'hover:border-amber-400/60' },
  { key: 'thumbs_up', label: 'Nice!', shortcut: '2', ringClass: 'hover:border-emerald-400/60' },
  { key: 'coffee', label: 'Coffee', shortcut: '3', ringClass: 'hover:border-amber-500/60' },
  { key: 'fire', label: 'On Fire', shortcut: '4', ringClass: 'hover:border-orange-500/60' },
  { key: 'heart', label: 'Love', shortcut: '5', ringClass: 'hover:border-rose-400/60' },
] as const;

function PixelEmoteSvg({ emote }: { readonly emote: OfficeEmoteKey }) {
  if (emote === 'wave') {
    return (
      <svg viewBox="0 0 11 11" className="h-4 w-4" shapeRendering="crispEdges" aria-hidden="true">
        <rect x="1" y="0" width="1" height="1" fill="#fde68a" />
        <rect x="0" y="1" width="1" height="1" fill="#fde68a" />
        <rect x="4" y="0" width="1" height="4" fill="#fef08a" />
        <rect x="6" y="0" width="1" height="4" fill="#fef08a" />
        <rect x="8" y="1" width="1" height="3" fill="#fef08a" />
        <rect x="2" y="3" width="8" height="4" fill="#fbbf24" />
        <rect x="3" y="7" width="6" height="2" fill="#fbbf24" />
        <rect x="4" y="9" width="4" height="1" fill="#d97706" />
        <rect x="9" y="5" width="1" height="3" fill="#d97706" />
      </svg>
    );
  }
  if (emote === 'thumbs_up') {
    return (
      <svg viewBox="0 0 11 11" className="h-4 w-4" shapeRendering="crispEdges" aria-hidden="true">
        <rect x="5" y="0" width="2" height="1" fill="#a7f3d0" />
        <rect x="4" y="1" width="3" height="2" fill="#34d399" />
        <rect x="3" y="3" width="6" height="5" fill="#34d399" />
        <rect x="4" y="8" width="5" height="1" fill="#059669" />
        <rect x="1" y="4" width="2" height="5" fill="#64748b" />
      </svg>
    );
  }
  if (emote === 'coffee') {
    return (
      <svg viewBox="0 0 11 11" className="h-4 w-4" shapeRendering="crispEdges" aria-hidden="true">
        <rect x="3" y="0" width="1" height="2" fill="#fef3c7" />
        <rect x="7" y="0" width="1" height="2" fill="#fef3c7" />
        <rect x="2" y="3" width="6" height="6" fill="#f8fafc" />
        <rect x="3" y="4" width="4" height="4" fill="#b45309" />
        <rect x="8" y="4" width="2" height="4" fill="#f8fafc" />
        <rect x="8" y="5" width="1" height="2" fill="#09090b" />
        <rect x="2" y="9" width="7" height="1" fill="#d97706" />
      </svg>
    );
  }
  if (emote === 'fire') {
    return (
      <svg viewBox="0 0 11 11" className="h-4 w-4" shapeRendering="crispEdges" aria-hidden="true">
        <rect x="5" y="0" width="1" height="1" fill="#f97316" />
        <rect x="4" y="1" width="3" height="2" fill="#f97316" />
        <rect x="3" y="3" width="5" height="6" fill="#ef4444" />
        <rect x="2" y="4" width="7" height="4" fill="#f97316" />
        <rect x="4" y="4" width="3" height="4" fill="#facc15" />
        <rect x="5" y="5" width="1" height="2" fill="#fef9c3" />
        <rect x="4" y="9" width="3" height="1" fill="#ef4444" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 11 11" className="h-4 w-4" shapeRendering="crispEdges" aria-hidden="true">
      <rect x="2" y="1" width="2" height="1" fill="#f43f5e" />
      <rect x="7" y="1" width="2" height="1" fill="#f43f5e" />
      <rect x="1" y="2" width="4" height="3" fill="#f43f5e" />
      <rect x="6" y="2" width="4" height="3" fill="#f43f5e" />
      <rect x="5" y="3" width="1" height="2" fill="#f43f5e" />
      <rect x="2" y="2" width="2" height="1" fill="#ffe4e6" />
      <rect x="2" y="5" width="7" height="1" fill="#f43f5e" />
      <rect x="3" y="6" width="5" height="1" fill="#f43f5e" />
      <rect x="4" y="7" width="3" height="1" fill="#be123c" />
      <rect x="5" y="8" width="1" height="1" fill="#be123c" />
    </svg>
  );
}

function getEntityInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'VS';
  if (parts.length === 1) return (parts[0] ?? 'VS').slice(0, 2).toUpperCase();
  return `${(parts[0] ?? '')[0] ?? ''}${(parts[1] ?? '')[0] ?? ''}`.toUpperCase();
}

/**
 * Compact dark-mode HUD pill shown while controlling an AI agent (Owner)
 * or exploring the office as a live Visitor avatar. Includes active speed buff
 * countdown, compact 5-button Quick Emotes bar, `[E]` / touch hint, and exit / Warp Out.
 */
export function ControlModeHud({
  session,
  isWarpingOut = false,
  isTouchDevice = false,
  onRequestExit,
  onTriggerEmote,
}: ControlModeHudProps) {
  const [avatarIndex, setAvatarIndex] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [emoteCooldown, setEmoteCooldown] = useState(false);
  const cooldownTimerRef = useRef<number | null>(null);
  const agent = session.agent;
  const activeBuff = session.activeBuff;
  const isVisitorEntity = session.entityKind === 'visitor';
  const displayName = session.displayName ?? agent?.name ?? null;

  const avatarUrls = useMemo<readonly string[]>(() => {
    if (agent !== null) {
      const keys = resolveCharacterCandidateKeys(agent);
      return keys.map((key) => getCharacterAssetPaths(key).idle);
    }
    if (session.avatarSrc !== null && session.avatarSrc.length > 0) {
      return [session.avatarSrc];
    }
    return [];
  }, [agent, session.avatarSrc]);

  useEffect(() => {
    setAvatarIndex(0);
  }, [agent?.id, session.avatarSrc]);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current !== null) {
        window.clearTimeout(cooldownTimerRef.current);
      }
    };
  }, []);

  // Tick buff countdown smoothly only while a speed buff is active
  useEffect(() => {
    if (activeBuff === null) {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 200);
    return () => {
      window.clearInterval(timer);
    };
  }, [activeBuff]);

  if (session.mode === 'inactive' || displayName === null) {
    return null;
  }

  const activeAvatarUrl = avatarUrls[avatarIndex] ?? null;
  const accentColor =
    session.accentColorHex ?? agent?.sprite_config.color ?? (isVisitorEntity ? '#38bdf8' : '#34d399');
  const isReturningForWork = session.mode === 'returning_for_work';
  const isReturningManual = session.mode === 'returning_manual';
  const isReturning = isReturningForWork || isReturningManual;
  const isActionBusy = isReturning || isWarpingOut;
  const showQuickEmotes =
    session.mode === 'manual' && !isActionBusy && onTriggerEmote !== undefined;

  const handleEmoteClick = (emote: OfficeEmoteKey): void => {
    if (emoteCooldown || onTriggerEmote === undefined) {
      return;
    }
    onTriggerEmote(emote);
    setEmoteCooldown(true);
    if (cooldownTimerRef.current !== null) {
      window.clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = window.setTimeout(() => {
      setEmoteCooldown(false);
      cooldownTimerRef.current = null;
    }, 900);
  };

  const buffRemainingMs =
    activeBuff !== null ? Math.max(0, activeBuff.expiresAtMs - nowMs) : 0;
  const buffRemainingSec = Math.ceil(buffRemainingMs / 1000);
  const buffPercent =
    activeBuff !== null && activeBuff.durationMs > 0
      ? Math.max(0, Math.min(100, (buffRemainingMs / activeBuff.durationMs) * 100))
      : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      onPointerDown={(event) => event.stopPropagation()}
      className="absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-8.5rem)] flex-col gap-2 rounded-xl border border-zinc-800 bg-zinc-950/92 px-3 py-2 shadow-2xl backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {/* Small Pixel Art Avatar */}
        <div
          className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-zinc-900"
          style={{ borderColor: `${accentColor}66` }}
        >
          {activeAvatarUrl !== null ? (
            <img
              src={activeAvatarUrl}
              alt={displayName}
              onError={() => setAvatarIndex((idx) => idx + 1)}
              style={{ imageRendering: 'pixelated' }}
              className="h-6 w-6 object-contain"
              draggable={false}
            />
          ) : (
            <span className="font-mono text-[10px] font-bold" style={{ color: accentColor }}>
              {getEntityInitials(displayName)}
            </span>
          )}
        </div>

        {/* Name + Status + Optional Buff Countdown */}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-xs font-medium text-zinc-100">{displayName}</span>
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
                isWarpingOut
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                  : isReturningForWork
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : isReturningManual
                      ? 'border-zinc-700 bg-zinc-800/80 text-zinc-300'
                      : isVisitorEntity
                        ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                        : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
              )}
            >
              {isReturning ? (
                <RotateCcw className="h-2.5 w-2.5 animate-spin" />
              ) : isVisitorEntity ? (
                <Sparkles className="h-2.5 w-2.5" />
              ) : (
                <Gamepad2 className="h-2.5 w-2.5" />
              )}
              <span>
                {isWarpingOut
                  ? 'Warping out...'
                  : isReturningForWork
                    ? `${session.recallReason ?? 'Incoming work'} · Returning to desk...`
                    : isReturningManual
                      ? 'Returning to desk...'
                      : isVisitorEntity
                        ? 'Visiting'
                        : 'Controlling'}
              </span>
            </span>

            {/* Active Speed Buff Pill + Mini Progress */}
            {activeBuff !== null && buffRemainingMs > 0 && !isActionBusy && (
              <span
                className={cn(
                  'relative inline-flex shrink-0 items-center gap-1 overflow-hidden rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
                  activeBuff.kind === 'coffee'
                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                    : 'border-sky-500/45 bg-sky-500/15 text-sky-200',
                )}
              >
                {activeBuff.kind === 'coffee' ? (
                  <Coffee className="h-2.5 w-2.5 shrink-0" />
                ) : (
                  <Droplets className="h-2.5 w-2.5 shrink-0" />
                )}
                <span>
                  {activeBuff.label} · {buffRemainingSec}s
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute bottom-0 left-0 h-[2px] transition-all duration-200',
                    activeBuff.kind === 'coffee' ? 'bg-amber-400' : 'bg-sky-400',
                  )}
                  style={{ width: `${buffPercent}%` }}
                />
              </span>
            )}
          </div>

          {!isActionBusy && (
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
              {isTouchDevice ? (
                <span>Drag to move · Pinch to zoom</span>
              ) : (
                <>
                  <span>WASD / Arrows / Click floor</span>
                  {session.nearbyInteractionLabel !== null ? (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1',
                        isVisitorEntity ? 'text-sky-300' : 'text-emerald-300',
                      )}
                    >
                      <kbd
                        className={cn(
                          'rounded px-1 text-[9px] font-bold',
                          isVisitorEntity
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-emerald-500/20 text-emerald-300',
                        )}
                      >
                        E
                      </kbd>
                      <span>{session.nearbyInteractionLabel}</span>
                    </span>
                  ) : (
                    isVisitorEntity && (
                      <span className="text-zinc-500">· [E] Mailbox &amp; Props</span>
                    )
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Action Button: Warp Out (Visitor) or Return & Exit (Owner) */}
        <button
          type="button"
          disabled={isActionBusy}
          onClick={onRequestExit}
          className={cn(
            'ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors',
            isActionBusy
              ? 'cursor-not-allowed border-zinc-800 bg-zinc-900/60 text-zinc-500'
              : isVisitorEntity
                ? 'cursor-pointer border-sky-500/40 bg-sky-500/15 text-sky-200 hover:border-sky-400/70 hover:bg-sky-500/25 hover:text-white'
                : 'cursor-pointer border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800 hover:text-white',
          )}
          title={
            isVisitorEntity
              ? 'Warp out and return to Dashboard'
              : 'Walk back to desk and exit control mode (Esc)'
          }
        >
          {isVisitorEntity ? (
            <Sparkles className="h-3 w-3" />
          ) : (
            <LogOut className="h-3 w-3" />
          )}
          <span>
            {isVisitorEntity
              ? isWarpingOut
                ? 'Warping out...'
                : 'Warp Out'
              : isReturning
                ? 'Returning...'
                : 'Return & Exit'}
          </span>
          {!isActionBusy && !isVisitorEntity && !isTouchDevice && (
            <span className="font-mono text-[9px] text-zinc-500">Esc</span>
          )}
        </button>
      </div>

      {/* Compact 5-Button Quick Emotes Bar (shown strictly in manual Control Mode) */}
      {showQuickEmotes && (
        <div
          className="flex items-center gap-1 border-t border-zinc-800/80 pt-1.5"
          aria-label="Quick emotes"
        >
          {QUICK_EMOTE_BUTTONS.map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={emoteCooldown}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => handleEmoteClick(item.key)}
              title={isTouchDevice ? item.label : `${item.label} (${item.shortcut})`}
              aria-label={item.label}
              className={cn(
                'relative flex shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/90 transition-all active:scale-95',
                isTouchDevice ? 'h-9 w-9' : 'h-8 w-8',
                emoteCooldown
                  ? 'cursor-not-allowed opacity-50'
                  : `cursor-pointer hover:bg-zinc-800 ${item.ringClass}`,
              )}
            >
              <PixelEmoteSvg emote={item.key} />
              {!isTouchDevice && (
                <span className="pointer-events-none absolute bottom-0.5 right-0.5 font-mono text-[8px] leading-none text-zinc-500">
                  {item.shortcut}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
