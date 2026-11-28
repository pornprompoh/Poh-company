import { Check, CornerDownLeft, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export interface CommandPaletteItem {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly keywords?: string;
  readonly shortcut?: string;
  readonly active?: boolean;
  readonly dotColor?: string;
  readonly onSelect: () => void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly items: readonly CommandPaletteItem[];
  readonly onClose: () => void;
}

/**
 * Minimal Dark Mode Mini Command Bar (`Ctrl+K` / `Cmd+K`).
 * Pure React + Tailwind (zero external dependencies) with keyboard navigation,
 * real-time filtering, hidden scrollbars, and strict feature isolation.
 */
export function CommandPalette({ open, items, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const filteredItems = useMemo<readonly CommandPaletteItem[]>(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed.length === 0) {
      return items;
    }
    return items.filter((item) => {
      const haystack = `${item.group} ${item.label} ${item.keywords ?? ''}`.toLowerCase();
      return haystack.includes(trimmed);
    });
  }, [items, query]);

  const groupedSections = useMemo<
    readonly { readonly group: string; readonly entries: readonly { readonly item: CommandPaletteItem; readonly flatIndex: number }[] }[]
  >(() => {
    const byGroup = new Map<
      string,
      { readonly item: CommandPaletteItem; readonly flatIndex: number }[]
    >();
    filteredItems.forEach((item, flatIndex) => {
      const list = byGroup.get(item.group) ?? [];
      list.push({ item, flatIndex });
      byGroup.set(item.group, list);
    });

    return Array.from(byGroup.entries()).map(([group, entries]) => ({
      group,
      entries,
    }));
  }, [filteredItems]);

  // Reset search & focus input when opened
  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery('');
    setHighlightedIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, [open]);

  // Keep highlight index in valid bounds when filter changes
  useEffect(() => {
    setHighlightedIndex(0);
  }, [query]);

  // Scroll highlighted row cleanly into view
  useEffect(() => {
    if (!open) {
      return;
    }
    itemRefs.current.get(highlightedIndex)?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, open]);

  // Keyboard navigation inside the open palette
  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          filteredItems.length === 0 ? 0 : (prev + 1) % filteredItems.length,
        );
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          filteredItems.length === 0
            ? 0
            : (prev - 1 + filteredItems.length) % filteredItems.length,
        );
        return;
      }

      if (event.key === 'Enter') {
        const chosen = filteredItems[highlightedIndex];
        if (chosen !== undefined) {
          event.preventDefault();
          chosen.onSelect();
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, filteredItems, highlightedIndex, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[14vh] backdrop-blur-xs"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[68vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Search Header */}
        <div className="flex shrink-0 items-center gap-2.5 border-b border-zinc-800/80 px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-zinc-500" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search themes, music, agents, actions..."
            aria-label="Search commands"
            className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <kbd className="shrink-0 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
            Esc
          </kbd>
        </div>

        {/* Filtered Results List */}
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-none">
          {groupedSections.length === 0 ? (
            <p className="py-8 text-center text-xs text-zinc-500">No matching commands.</p>
          ) : (
            groupedSections.map((section) => (
              <div key={section.group} className="mb-1.5 last:mb-0">
                <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  {section.group}
                </p>
                <div className="space-y-0.5">
                  {section.entries.map(({ item, flatIndex }) => {
                    const isHighlighted = flatIndex === highlightedIndex;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          if (el !== null) {
                            itemRefs.current.set(flatIndex, el);
                          } else {
                            itemRefs.current.delete(flatIndex);
                          }
                        }}
                        type="button"
                        onMouseEnter={() => setHighlightedIndex(flatIndex)}
                        onClick={() => {
                          item.onSelect();
                          onClose();
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer',
                          isHighlighted
                            ? 'bg-zinc-800/90 text-zinc-50'
                            : 'text-zinc-300 hover:bg-zinc-900',
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {item.dotColor !== undefined && (
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: item.dotColor }}
                            />
                          )}
                          <span className="truncate">{item.label}</span>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          {item.active === true && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                              <Check className="h-2.5 w-2.5" />
                              <span>Active</span>
                            </span>
                          )}
                          {item.shortcut !== undefined && (
                            <kbd className="rounded border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              {item.shortcut}
                            </kbd>
                          )}
                          {isHighlighted && (
                            <CornerDownLeft className="h-3 w-3 text-zinc-500" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Reference Strip */}
        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800/80 bg-zinc-950/90 px-3.5 py-1.5 font-mono text-[10px] text-zinc-500">
          <span>↑↓ Navigate · ↵ Run</span>
          <span className="hidden sm:inline">Ctrl+B Panel · M Mute · 1–9 Focus</span>
        </div>
      </div>
    </div>
  );
}
