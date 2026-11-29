import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

export const PROMPT_HEIGHT_STORAGE_KEY = 'poh-company:chat-prompt-height';
export const MIN_PROMPT_HEIGHT_PX = 44;
export const DEFAULT_PROMPT_HEIGHT_PX = 44;
export const MAX_FEED_RATIO = 0.5;
const FALLBACK_MAX_HEIGHT_PX = 320;
const MIN_FEED_READABLE_SPACE_PX = 160;
const KEYBOARD_STEP_PX = 24;
const KEYBOARD_LARGE_STEP_PX = 64;

interface PersistedPromptHeightState {
  readonly pinnedHeightPx: number;
}

export interface UseResizablePromptOptions {
  readonly feedContainerRef: RefObject<HTMLDivElement | null>;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly value: string;
  readonly storageKey?: string;
  readonly extraTopChromePx?: number;
}

export interface UseResizablePromptResult {
  readonly pinnedHeightPx: number;
  readonly effectiveHeightPx: number;
  readonly minHeightPx: number;
  readonly maxHeightPx: number;
  readonly isDragging: boolean;
  readonly isExpandedToHalf: boolean;
  readonly toggleHalfScreen: () => void;
  readonly resetHeight: () => void;
  readonly handleResizePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly handleResizeDoubleClick: () => void;
  readonly handleResizeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampHeight(value: number, minPx: number, maxPx: number): number {
  const rounded = Math.round(value);
  if (rounded < minPx) {
    return minPx;
  }
  if (rounded > maxPx) {
    return maxPx;
  }
  return rounded;
}

export function computeMaxPromptHeightPx(
  feedHeightPx: number,
  extraTopChromePx = 0,
): number {
  if (!Number.isFinite(feedHeightPx) || feedHeightPx <= 0) {
    return FALLBACK_MAX_HEIGHT_PX;
  }

  const ratioCeiling = Math.floor(feedHeightPx * MAX_FEED_RATIO);
  const safeAvailableCeiling = Math.floor(
    feedHeightPx - MIN_FEED_READABLE_SPACE_PX - Math.max(0, extraTopChromePx),
  );
  const boundedCeiling = Math.min(
    ratioCeiling,
    Math.max(MIN_PROMPT_HEIGHT_PX + 80, safeAvailableCeiling),
  );

  return Math.max(MIN_PROMPT_HEIGHT_PX + 80, Math.min(ratioCeiling, boundedCeiling));
}

function readPersistedPinnedHeight(storageKey: string): number {
  if (typeof window === 'undefined') {
    return DEFAULT_PROMPT_HEIGHT_PX;
  }

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null || raw.length === 0) {
      return DEFAULT_PROMPT_HEIGHT_PX;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.pinnedHeightPx === 'number' &&
      Number.isFinite(parsed.pinnedHeightPx)
    ) {
      return Math.max(MIN_PROMPT_HEIGHT_PX, Math.round(parsed.pinnedHeightPx));
    }
    return DEFAULT_PROMPT_HEIGHT_PX;
  } catch {
    return DEFAULT_PROMPT_HEIGHT_PX;
  }
}

function writePersistedPinnedHeight(storageKey: string, pinnedHeightPx: number): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    const payload: PersistedPromptHeightState = {
      pinnedHeightPx: Math.max(MIN_PROMPT_HEIGHT_PX, Math.round(pinnedHeightPx)),
    };
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

/**
 * Pure hook managing a vertically resizable, persistent, text-aware multi-line prompt composer:
 * - Dynamic 50% ceiling computed via ResizeObserver on the Feed container.
 * - Persists user-pinned height in localStorage across sends, project switches, and refreshes.
 * - Auto-expands smoothly for long text up to 50%, returns to pinned height when cleared,
 *   and respects deliberate manual shrinking below content height without snapping back.
 */
export function useResizablePrompt({
  feedContainerRef,
  textareaRef,
  value,
  storageKey = PROMPT_HEIGHT_STORAGE_KEY,
  extraTopChromePx = 0,
}: UseResizablePromptOptions): UseResizablePromptResult {
  const [pinnedHeightPx, setPinnedHeightPx] = useState<number>(() =>
    readPersistedPinnedHeight(storageKey),
  );
  const [feedHeightPx, setFeedHeightPx] = useState<number>(0);
  const [textareaWidthPx, setTextareaWidthPx] = useState<number>(0);
  const [contentHeightPx, setContentHeightPx] = useState<number>(MIN_PROMPT_HEIGHT_PX);
  const [manualShrunkBelowContent, setManualShrunkBelowContent] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const storageKeyRef = useRef(storageKey);
  const pinnedHeightRef = useRef(pinnedHeightPx);
  const contentHeightRef = useRef(contentHeightPx);
  const valueRef = useRef(value);
  const maxHeightRef = useRef<number>(FALLBACK_MAX_HEIGHT_PX);
  const effectiveHeightRef = useRef<number>(DEFAULT_PROMPT_HEIGHT_PX);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  const maxHeightPx = computeMaxPromptHeightPx(feedHeightPx, extraTopChromePx);
  const clampedPinnedPx = clampHeight(pinnedHeightPx, MIN_PROMPT_HEIGHT_PX, maxHeightPx);
  const effectiveHeightPx = manualShrunkBelowContent
    ? clampedPinnedPx
    : clampHeight(Math.max(clampedPinnedPx, contentHeightPx), MIN_PROMPT_HEIGHT_PX, maxHeightPx);

  storageKeyRef.current = storageKey;
  pinnedHeightRef.current = pinnedHeightPx;
  contentHeightRef.current = contentHeightPx;
  valueRef.current = value;
  maxHeightRef.current = maxHeightPx;
  effectiveHeightRef.current = effectiveHeightPx;

  // Observe Feed container height for dynamic 50% ceiling
  useEffect(() => {
    const feedEl = feedContainerRef.current;
    if (feedEl === null) {
      return;
    }

    const syncFeedHeight = (): void => {
      const nextHeight = Math.round(feedEl.getBoundingClientRect().height);
      if (nextHeight > 0) {
        setFeedHeightPx((prev) => (prev === nextHeight ? prev : nextHeight));
      }
    };

    syncFeedHeight();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(syncFeedHeight);
    observer.observe(feedEl);
    return () => {
      observer.disconnect();
    };
  }, [feedContainerRef]);

  // Observe textarea width so left-right split-pane resizing immediately reflows content height
  useEffect(() => {
    const el = textareaRef.current;
    if (el === null) {
      return;
    }

    const syncWidth = (): void => {
      const nextWidth = Math.round(el.getBoundingClientRect().width);
      if (nextWidth > 0) {
        setTextareaWidthPx((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };

    syncWidth();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(syncWidth);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [textareaRef]);

  // Synchronously measure natural wrapped text height before paint (zero flicker)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el === null) {
      return;
    }

    if (value.length === 0) {
      setContentHeightPx(MIN_PROMPT_HEIGHT_PX);
      setManualShrunkBelowContent(false);
      return;
    }

    const prevHeight = el.style.height;
    const prevTransition = el.style.transition;
    const prevScrollTop = el.scrollTop;
    el.style.transition = 'none';
    el.style.height = '0px';
    const measured = Math.max(MIN_PROMPT_HEIGHT_PX, Math.ceil(el.scrollHeight + 2));
    el.style.height = prevHeight;
    el.style.transition = prevTransition;
    el.scrollTop = prevScrollTop;

    setContentHeightPx((prev) => (prev === measured ? prev : measured));
    if (pinnedHeightRef.current >= measured) {
      setManualShrunkBelowContent(false);
    }
  }, [textareaRef, value, textareaWidthPx]);

  // Cleanup any in-flight drag listeners & body cursor styles on unmount
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const commitPinnedHeight = useCallback((nextRawHeightPx: number): void => {
    const clamped = clampHeight(nextRawHeightPx, MIN_PROMPT_HEIGHT_PX, maxHeightRef.current);
    pinnedHeightRef.current = clamped;
    setPinnedHeightPx(clamped);

    if (valueRef.current.length > 0 && clamped < contentHeightRef.current - 2) {
      setManualShrunkBelowContent(true);
    } else {
      setManualShrunkBelowContent(false);
    }

    writePersistedPinnedHeight(storageKeyRef.current, clamped);
  }, []);

  const isExpandedToHalf = effectiveHeightPx >= maxHeightPx - 12;

  const toggleHalfScreen = useCallback((): void => {
    if (effectiveHeightRef.current >= maxHeightRef.current - 12) {
      commitPinnedHeight(DEFAULT_PROMPT_HEIGHT_PX);
    } else {
      commitPinnedHeight(maxHeightRef.current);
    }
  }, [commitPinnedHeight]);

  const resetHeight = useCallback((): void => {
    commitPinnedHeight(DEFAULT_PROMPT_HEIGHT_PX);
  }, [commitPinnedHeight]);

  const handleResizeDoubleClick = useCallback((): void => {
    resetHeight();
  }, [resetHeight]);

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      const step = event.shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX;
      const current = effectiveHeightRef.current;

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        commitPinnedHeight(current + step);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        commitPinnedHeight(current - step);
      } else if (event.key === 'Home') {
        event.preventDefault();
        commitPinnedHeight(MIN_PROMPT_HEIGHT_PX);
      } else if (event.key === 'End') {
        event.preventDefault();
        commitPinnedHeight(maxHeightRef.current);
      }
    },
    [commitPinnedHeight],
  );

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }

      event.preventDefault();
      activeDragCleanupRef.current?.();

      const startClientY = event.clientY;
      const startHeightPx = effectiveHeightRef.current;
      let latestHeightPx = startHeightPx;

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'ns-resize';
      document.body.style.userSelect = 'none';
      setIsDragging(true);

      const handlePointerMove = (moveEvent: PointerEvent): void => {
        const deltaY = startClientY - moveEvent.clientY;
        const clamped = clampHeight(
          startHeightPx + deltaY,
          MIN_PROMPT_HEIGHT_PX,
          maxHeightRef.current,
        );
        latestHeightPx = clamped;
        pinnedHeightRef.current = clamped;
        setPinnedHeightPx(clamped);

        if (valueRef.current.length > 0 && clamped < contentHeightRef.current - 2) {
          setManualShrunkBelowContent(true);
        } else {
          setManualShrunkBelowContent(false);
        }
      };

      const cleanup = (): void => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerEnd);
        window.removeEventListener('pointercancel', handlePointerEnd);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        activeDragCleanupRef.current = null;
        setIsDragging(false);
      };

      const handlePointerEnd = (): void => {
        cleanup();
        writePersistedPinnedHeight(storageKeyRef.current, latestHeightPx);
      };

      activeDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerEnd);
      window.addEventListener('pointercancel', handlePointerEnd);
    },
    [],
  );

  return {
    pinnedHeightPx: clampedPinnedPx,
    effectiveHeightPx,
    minHeightPx: MIN_PROMPT_HEIGHT_PX,
    maxHeightPx,
    isDragging,
    isExpandedToHalf,
    toggleHalfScreen,
    resetHeight,
    handleResizePointerDown,
    handleResizeDoubleClick,
    handleResizeKeyDown,
  };
}
