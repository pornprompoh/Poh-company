import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

export const DEFAULT_SPLIT_PANE_STORAGE_KEY = 'poh-company:split-pane';
export const DEFAULT_RIGHT_WIDTH_PX = 420;
export const MIN_RIGHT_WIDTH_PX = 320;
export const MIN_LEFT_WIDTH_PX = 360;
export const MAX_RIGHT_RATIO = 0.65;
export const COLLAPSE_SNAP_THRESHOLD_PX = 180;
export const KEYBOARD_STEP_PX = 24;
export const KEYBOARD_LARGE_STEP_PX = 64;

interface PersistedSplitPaneState {
  readonly widthPx: number;
  readonly isCollapsed: boolean;
}

export interface UseSplitPaneOptions {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly storageKey?: string;
  readonly defaultRightWidthPx?: number;
  readonly onCollapsedChange?: (collapsed: boolean) => void;
}

export interface UseSplitPaneResult {
  readonly rightWidthPx: number;
  readonly effectiveRightWidthPx: number;
  readonly minRightWidthPx: number;
  readonly maxRightWidthPx: number;
  readonly isCollapsed: boolean;
  readonly isDragging: boolean;
  readonly isSnapCollapseHint: boolean;
  readonly collapse: () => void;
  readonly expand: () => void;
  readonly toggleCollapsed: () => void;
  readonly resetWidth: () => void;
  readonly handleSeparatorPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly handleSeparatorDoubleClick: () => void;
  readonly handleSeparatorKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

export interface SplitPaneBounds {
  readonly minWidthPx: number;
  readonly maxWidthPx: number;
}

export function getSplitPaneBounds(containerWidthPx: number): SplitPaneBounds {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return {
      minWidthPx: MIN_RIGHT_WIDTH_PX,
      maxWidthPx: Math.max(DEFAULT_RIGHT_WIDTH_PX, 720),
    };
  }

  const maxByRatio = Math.floor(containerWidthPx * MAX_RIGHT_RATIO);
  const maxByLeftMin = Math.floor(containerWidthPx - MIN_LEFT_WIDTH_PX);
  const maxWidthPx = Math.max(0, Math.min(maxByRatio, maxByLeftMin));
  const minWidthPx = Math.min(MIN_RIGHT_WIDTH_PX, maxWidthPx);

  return { minWidthPx, maxWidthPx };
}

export function clampRightWidth(desiredWidthPx: number, containerWidthPx: number): number {
  const { minWidthPx, maxWidthPx } = getSplitPaneBounds(containerWidthPx);
  const rounded = Math.round(desiredWidthPx);
  if (rounded < minWidthPx) {
    return minWidthPx;
  }
  if (rounded > maxWidthPx) {
    return maxWidthPx;
  }
  return rounded;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPersistedState(
  storageKey: string,
  defaultWidthPx: number,
): PersistedSplitPaneState {
  const fallback: PersistedSplitPaneState = {
    widthPx: Math.max(MIN_RIGHT_WIDTH_PX, Math.round(defaultWidthPx)),
    isCollapsed: false,
  };

  if (typeof window === 'undefined') {
    return fallback;
  }

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null || raw.length === 0) {
      return fallback;
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return fallback;
    }

    const parsedWidth =
      typeof parsed.widthPx === 'number' && Number.isFinite(parsed.widthPx)
        ? Math.max(MIN_RIGHT_WIDTH_PX, Math.round(parsed.widthPx))
        : fallback.widthPx;
    const parsedCollapsed =
      typeof parsed.isCollapsed === 'boolean' ? parsed.isCollapsed : fallback.isCollapsed;

    return {
      widthPx: parsedWidth,
      isCollapsed: parsedCollapsed,
    };
  } catch {
    return fallback;
  }
}

function writePersistedState(storageKey: string, state: PersistedSplitPaneState): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function useSplitPane({
  containerRef,
  storageKey = DEFAULT_SPLIT_PANE_STORAGE_KEY,
  defaultRightWidthPx = DEFAULT_RIGHT_WIDTH_PX,
  onCollapsedChange,
}: UseSplitPaneOptions): UseSplitPaneResult {
  const initialState = readPersistedState(storageKey, defaultRightWidthPx);

  const [rightWidthPx, setRightWidthPx] = useState<number>(initialState.widthPx);
  const [isCollapsed, setIsCollapsed] = useState<boolean>(initialState.isCollapsed);
  const [containerWidthPx, setContainerWidthPx] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isSnapCollapseHint, setIsSnapCollapseHint] = useState<boolean>(false);

  const storageKeyRef = useRef(storageKey);
  const rightWidthRef = useRef(rightWidthPx);
  const isCollapsedRef = useRef(isCollapsed);
  const containerWidthRef = useRef(containerWidthPx);
  const onCollapsedChangeRef = useRef(onCollapsedChange);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  storageKeyRef.current = storageKey;
  rightWidthRef.current = rightWidthPx;
  isCollapsedRef.current = isCollapsed;
  containerWidthRef.current = containerWidthPx;
  onCollapsedChangeRef.current = onCollapsedChange;

  // Reload persisted state if storageKey changes dynamically
  useEffect(() => {
    const next = readPersistedState(storageKey, defaultRightWidthPx);
    setRightWidthPx(next.widthPx);
    setIsCollapsed(next.isCollapsed);
  }, [storageKey, defaultRightWidthPx]);

  // Track container width via ResizeObserver so effective width always stays within safe bounds
  useEffect(() => {
    const element = containerRef.current;
    if (element === null) {
      return;
    }

    const syncWidth = (): void => {
      const nextWidth = Math.round(element.getBoundingClientRect().width);
      if (nextWidth > 0) {
        setContainerWidthPx((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };

    syncWidth();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      syncWidth();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [containerRef]);

  // Cleanup any in-flight drag listeners & body cursor styles on unmount
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const bounds = getSplitPaneBounds(containerWidthPx);
  const effectiveRightWidthPx = clampRightWidth(rightWidthPx, containerWidthPx);

  const applyCollapsedState = useCallback((nextCollapsed: boolean): void => {
    if (isCollapsedRef.current === nextCollapsed) {
      return;
    }

    isCollapsedRef.current = nextCollapsed;
    setIsCollapsed(nextCollapsed);
    writePersistedState(storageKeyRef.current, {
      widthPx: rightWidthRef.current,
      isCollapsed: nextCollapsed,
    });
    onCollapsedChangeRef.current?.(nextCollapsed);
  }, []);

  const collapse = useCallback((): void => {
    applyCollapsedState(true);
  }, [applyCollapsedState]);

  const expand = useCallback((): void => {
    applyCollapsedState(false);
  }, [applyCollapsedState]);

  const toggleCollapsed = useCallback((): void => {
    applyCollapsedState(!isCollapsedRef.current);
  }, [applyCollapsedState]);

  const resetWidth = useCallback((): void => {
    const nextWidth = clampRightWidth(defaultRightWidthPx, containerWidthRef.current);
    rightWidthRef.current = nextWidth;
    setRightWidthPx(nextWidth);
    writePersistedState(storageKeyRef.current, {
      widthPx: nextWidth,
      isCollapsed: isCollapsedRef.current,
    });
  }, [defaultRightWidthPx]);

  const handleSeparatorDoubleClick = useCallback((): void => {
    resetWidth();
  }, [resetWidth]);

  const handleSeparatorKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      const step = event.shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX;
      const currentBounds = getSplitPaneBounds(containerWidthRef.current);
      const currentEffective = clampRightWidth(rightWidthRef.current, containerWidthRef.current);

      let nextWidth: number | null = null;

      if (event.key === 'ArrowLeft') {
        nextWidth = clampRightWidth(currentEffective + step, containerWidthRef.current);
      } else if (event.key === 'ArrowRight') {
        nextWidth = clampRightWidth(currentEffective - step, containerWidthRef.current);
      } else if (event.key === 'Home') {
        nextWidth = currentBounds.minWidthPx;
      } else if (event.key === 'End') {
        nextWidth = currentBounds.maxWidthPx;
      } else {
        return;
      }

      event.preventDefault();
      rightWidthRef.current = nextWidth;
      setRightWidthPx(nextWidth);
      writePersistedState(storageKeyRef.current, {
        widthPx: nextWidth,
        isCollapsed: isCollapsedRef.current,
      });
    },
    [],
  );

  const handleSeparatorPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) {
        return;
      }

      const containerEl = containerRef.current;
      if (containerEl === null) {
        return;
      }

      event.preventDefault();
      activeDragCleanupRef.current?.();

      const preDragWidthPx = clampRightWidth(rightWidthRef.current, containerWidthRef.current);
      let latestWidthPx = preDragWidthPx;
      let shouldSnapCollapse = false;

      const prevBodyCursor = document.body.style.cursor;
      const prevBodyUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      setIsDragging(true);
      setIsSnapCollapseHint(false);

      const handlePointerMove = (moveEvent: PointerEvent): void => {
        const rect = containerEl.getBoundingClientRect();
        if (rect.width <= 0) {
          return;
        }

        const rawRightWidth = rect.right - moveEvent.clientX;
        if (rawRightWidth < COLLAPSE_SNAP_THRESHOLD_PX) {
          shouldSnapCollapse = true;
          setIsSnapCollapseHint(true);
          const minClamped = clampRightWidth(MIN_RIGHT_WIDTH_PX, rect.width);
          latestWidthPx = minClamped;
          rightWidthRef.current = minClamped;
          setRightWidthPx(minClamped);
          return;
        }

        shouldSnapCollapse = false;
        setIsSnapCollapseHint(false);
        const clamped = clampRightWidth(rawRightWidth, rect.width);
        latestWidthPx = clamped;
        rightWidthRef.current = clamped;
        setRightWidthPx(clamped);
      };

      const cleanup = (): void => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerEnd);
        window.removeEventListener('pointercancel', handlePointerEnd);
        document.body.style.cursor = prevBodyCursor;
        document.body.style.userSelect = prevBodyUserSelect;
        activeDragCleanupRef.current = null;
        setIsDragging(false);
        setIsSnapCollapseHint(false);
      };

      const handlePointerEnd = (): void => {
        cleanup();

        if (shouldSnapCollapse) {
          // Restore pre-drag width so re-opening returns to the user's preferred panel width
          rightWidthRef.current = preDragWidthPx;
          setRightWidthPx(preDragWidthPx);
          isCollapsedRef.current = true;
          setIsCollapsed(true);
          writePersistedState(storageKeyRef.current, {
            widthPx: preDragWidthPx,
            isCollapsed: true,
          });
          onCollapsedChangeRef.current?.(true);
          return;
        }

        writePersistedState(storageKeyRef.current, {
          widthPx: latestWidthPx,
          isCollapsed: isCollapsedRef.current,
        });
      };

      activeDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerEnd);
      window.addEventListener('pointercancel', handlePointerEnd);
    },
    [containerRef],
  );

  return {
    rightWidthPx,
    effectiveRightWidthPx,
    minRightWidthPx: bounds.minWidthPx,
    maxRightWidthPx: bounds.maxWidthPx,
    isCollapsed,
    isDragging,
    isSnapCollapseHint,
    collapse,
    expand,
    toggleCollapsed,
    resetWidth,
    handleSeparatorPointerDown,
    handleSeparatorDoubleClick,
    handleSeparatorKeyDown,
  };
}
