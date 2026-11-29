import { useEffect, useRef } from 'react';

export interface UseRoomShortcutsOptions {
  readonly isCommandPaletteOpen: boolean;
  readonly isControllingAgent: boolean;
  readonly onToggleCommandPalette: () => void;
  readonly onToggleChatPanel?: () => void;
  readonly onToggleMasterMute: () => void;
  readonly onFocusAgentIndex: (zeroBasedIndex: number) => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return target.closest('[contenteditable="true"]') !== null;
}

/**
 * Room-level keyboard shortcuts with strict Typing & Modal/Drawer guards:
 * - Ctrl/Cmd + K: Toggle Mini Command Bar (works anytime in CompanyRoom)
 * - Ctrl/Cmd + B: Collapse / Expand right chat panel (skipped when typing in inputs)
 * - M: Toggle Master Audio Mute/Unmute (skipped when typing or dialog open)
 * - 1..9: Focus camera on pipeline agent 1..9 (skipped when typing, dialog open, or controlling agent)
 */
export function useRoomShortcuts(options: UseRoomShortcutsOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const opts = optionsRef.current;
      const hasPrimaryMod = event.ctrlKey || event.metaKey;
      const lowerKey = event.key.toLowerCase();

      // 1. Ctrl/Cmd + K works anywhere inside CompanyRoom
      if (hasPrimaryMod && !event.altKey && lowerKey === 'k') {
        event.preventDefault();
        opts.onToggleCommandPalette();
        return;
      }

      const typing =
        isEditableElement(document.activeElement) || isEditableElement(event.target);

      // 2. Ctrl/Cmd + B toggles right chat panel when available and not typing in text inputs
      if (hasPrimaryMod && !event.altKey && lowerKey === 'b') {
        if (typing || opts.onToggleChatPanel === undefined) {
          return;
        }
        event.preventDefault();
        opts.onToggleChatPanel();
        return;
      }

      // Single-key shortcuts below require: no modifiers, not typing, and no modal/dialog open
      if (
        hasPrimaryMod ||
        event.altKey ||
        typing ||
        opts.isCommandPaletteOpen ||
        document.querySelector('[role="dialog"]') !== null
      ) {
        return;
      }

      // 3. M: Master Sound Mute/Unmute
      if (lowerKey === 'm' && !event.repeat) {
        event.preventDefault();
        opts.onToggleMasterMute();
        return;
      }

      // 4. 1–9: Focus camera on pipeline agent 1..9 (disabled while manually controlling an agent)
      if (!opts.isControllingAgent && event.key >= '1' && event.key <= '9' && !event.repeat) {
        const index = Number.parseInt(event.key, 10) - 1;
        if (index >= 0 && index <= 8) {
          event.preventDefault();
          opts.onFocusAgentIndex(index);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}
