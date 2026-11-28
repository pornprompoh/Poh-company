import { Check, ChevronDown, Loader2, Palette } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  OFFICE_THEMES,
  getOfficeThemeCatalogItem,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';
import { cn } from '@/lib/utils';

export interface ThemeSwitcherProps {
  readonly activeThemeId: OfficeThemeId;
  readonly isSwitching?: boolean;
  readonly embedded?: boolean;
  readonly density?: 'full' | 'short' | 'icon';
  readonly onSelectTheme: (themeId: OfficeThemeId) => void;
}

export function ThemeSwitcher({
  activeThemeId,
  isSwitching = false,
  embedded = false,
  density = 'full',
  onSelectTheme,
}: ThemeSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const activeTheme = getOfficeThemeCatalogItem(activeThemeId);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (rootRef.current !== null && target instanceof Node && !rootRef.current.contains(target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleChoose = (themeId: OfficeThemeId): void => {
    setOpen(false);
    if (themeId !== activeThemeId) {
      onSelectTheme(themeId);
    }
  };

  return (
    <div ref={rootRef} className={cn(embedded ? 'relative' : 'absolute right-3 top-3 z-10')}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Switch office base theme (${activeTheme.name})`}
        title={`Base Theme: ${activeTheme.name}`}
        className={cn(
          'flex h-7 items-center rounded-full border bg-zinc-900/85 text-[11px] font-medium text-zinc-200 shadow-lg backdrop-blur transition-colors cursor-pointer',
          density === 'icon' ? 'gap-1.5 px-2' : 'gap-1.5 px-2.5',
          open
            ? 'border-zinc-500 bg-zinc-900 text-zinc-50'
            : 'border-zinc-700/80 hover:border-zinc-500 hover:text-zinc-50',
        )}
      >
        <Palette className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span
          className="h-2 w-2 shrink-0 rounded-[2px] ring-1 ring-white/20"
          style={{ backgroundColor: activeTheme.previewSwatches[2] }}
        />
        {density !== 'icon' && (
          <span className="max-w-[132px] truncate">
            {density === 'full' && <span className="text-zinc-400">Base: </span>}
            <span>{activeTheme.name}</span>
          </span>
        )}
        {isSwitching ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-zinc-400" />
        ) : (
          <ChevronDown
            className={cn(
              'h-3 w-3 shrink-0 text-zinc-400 transition-transform',
              open ? 'rotate-180' : 'rotate-0',
            )}
          />
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-2 w-60 rounded-xl border border-zinc-800/95 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur"
        >
          <div className="px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
            Base Theme
          </div>

          <div className="space-y-0.5">
            {OFFICE_THEMES.map((theme) => {
              const isSelected = theme.id === activeTheme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => handleChoose(theme.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-zinc-800/90 text-zinc-50'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className="grid shrink-0 grid-cols-2 gap-[2px] rounded-md border border-zinc-700/80 bg-zinc-900 p-1"
                      aria-hidden="true"
                    >
                      {theme.previewSwatches.map((swatch, idx) => (
                        <span
                          key={`${theme.id}-${idx}`}
                          className="h-2.5 w-2.5 rounded-[1px]"
                          style={{ backgroundColor: swatch }}
                        />
                      ))}
                    </div>

                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium leading-tight">{theme.name}</p>
                      <p className="mt-0.5 truncate text-[10px] text-zinc-500">{theme.tagline}</p>
                    </div>
                  </div>

                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
