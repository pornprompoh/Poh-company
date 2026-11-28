import { Clock, Moon, Sun } from 'lucide-react';
import type { LightingMode } from '@/features/office-canvas/day-night-lighting';
import { cn } from '@/lib/utils';

export interface LightingModeSwitcherProps {
  readonly mode: LightingMode;
  readonly onChangeMode: (mode: LightingMode) => void;
}

const LIGHTING_OPTIONS: readonly {
  readonly id: LightingMode;
  readonly label: string;
  readonly title: string;
}[] = [
  { id: 'auto', label: 'Auto', title: 'Auto lighting (follows local clock)' },
  { id: 'day', label: 'Day', title: 'Daytime office lighting' },
  { id: 'night', label: 'Night', title: 'Nighttime lighting with enhanced glows' },
];

function renderLightingIcon(mode: LightingMode, isActive: boolean) {
  const iconClass = cn('h-3 w-3 shrink-0', isActive ? 'text-emerald-300' : 'text-zinc-400');
  if (mode === 'day') {
    return <Sun className={iconClass} />;
  }
  if (mode === 'night') {
    return <Moon className={iconClass} />;
  }
  return <Clock className={iconClass} />;
}

/**
 * Minimal dark-mode segmented pill for switching office lighting (`Auto / Day / Night`).
 * Designed to pair seamlessly alongside `ThemeSwitcher` in the top-right HUD cluster.
 */
export function LightingModeSwitcher({ mode, onChangeMode }: LightingModeSwitcherProps) {
  return (
    <div
      role="radiogroup"
      aria-label="Office lighting mode"
      className="flex items-center rounded-full border border-zinc-700/80 bg-zinc-900/85 p-0.5 shadow-lg backdrop-blur"
    >
      {LIGHTING_OPTIONS.map((option) => {
        const isActive = option.id === mode;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={isActive}
            title={option.title}
            onClick={() => {
              if (!isActive) {
                onChangeMode(option.id);
              }
            }}
            className={cn(
              'flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
              isActive
                ? 'bg-zinc-800 text-zinc-50'
                : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            {renderLightingIcon(option.id, isActive)}
            <span className={cn(isActive ? 'inline' : 'hidden sm:inline')}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
