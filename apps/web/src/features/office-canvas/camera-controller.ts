import type { Container } from 'pixi.js';
import type { WorldScreenBounds } from '@/features/office-canvas/isometric-math';

const MIN_SCALE = 0.45;
const MAX_SCALE = 2.2;
const WHEEL_ZOOM_FACTOR = 0.0014;
const BUTTON_ZOOM_STEP = 1.2;
const DRAG_THRESHOLD_PX = 5;
const TOUCH_DRAG_THRESHOLD_PX = 8;
const POST_PINCH_TAP_SUPPRESS_MS = 200;
const FOCUS_ANIMATION_DURATION_SEC = 0.36;
const OVERVIEW_ANIMATION_DURATION_SEC = 0.48;
const DEFAULT_FOLLOW_LERP_RATE = 8.5;

export interface CameraControllerOptions {
  readonly hostElement: HTMLElement;
  readonly worldContainer: Container;
  readonly onBackgroundClick?: () => void;
  readonly onManualPanStart?: () => void;
  readonly onPinchStateChange?: (isPinching: boolean) => void;
}

export interface CameraFocusOptions {
  readonly targetScale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

export interface CameraFollowOptions {
  readonly targetScale?: number;
  readonly lerpRate?: number;
  readonly allowManualPanBreak?: boolean;
}

interface FocusAnimationState {
  readonly startX: number;
  readonly startY: number;
  readonly startScale: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetScale: number;
  readonly durationSec: number;
  elapsedSec: number;
}

interface FollowTargetState {
  x: number;
  y: number;
  targetScale: number;
  lerpRate: number;
  allowManualPanBreak: boolean;
}

interface TrackedPointer {
  x: number;
  y: number;
  readonly pointerType: string;
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

export class CameraController {
  private readonly host: HTMLElement;
  private readonly world: Container;
  private readonly onManualPanStart?: () => void;
  private readonly onPinchStateChange?: (isPinching: boolean) => void;

  private readonly activePointers = new Map<number, TrackedPointer>();
  private isDragging = false;
  private lastPointerWasDrag = false;
  private dragDistancePx = 0;
  private activePanPointerId: number | null = null;
  private activePanPointerType = 'mouse';
  private pointerStartX = 0;
  private pointerStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;

  private touchPanBlocked = false;
  private isPinchActive = false;
  private requireFreshPointerForPan = false;
  private prevPinchDistance = 0;
  private prevPinchMidLocalX = 0;
  private prevPinchMidLocalY = 0;
  private suppressTapUntilMs = 0;

  private lastViewportWidth = 0;
  private lastViewportHeight = 0;
  private lastWorldBounds: WorldScreenBounds | null = null;
  private focusAnim: FocusAnimationState | null = null;
  private followTarget: FollowTargetState | null = null;

  public constructor(options: CameraControllerOptions) {
    this.host = options.hostElement;
    this.world = options.worldContainer;
    this.onManualPanStart = options.onManualPanStart;
    this.onPinchStateChange = options.onPinchStateChange;

    this.host.style.cursor = 'grab';
    this.host.style.touchAction = 'none';
    this.host.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    window.addEventListener('blur', this.handleWindowBlur);
    this.host.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public wasDragging(): boolean {
    return (
      this.isDragging ||
      this.isPinchActive ||
      this.lastPointerWasDrag ||
      performance.now() < this.suppressTapUntilMs
    );
  }

  public isPinching(): boolean {
    return this.isPinchActive;
  }

  /**
   * Blocks 1-finger touch camera pan (e.g. while mobile floating joystick is active in Control Mode)
   * while ALWAYS preserving 2-finger Pinch-to-Zoom and Desktop mouse controls.
   */
  public setTouchPanBlocked(blocked: boolean): void {
    this.touchPanBlocked = blocked;
    if (blocked && this.activePanPointerType === 'touch') {
      this.activePanPointerId = null;
      this.isDragging = false;
    }
  }

  public getScale(): number {
    return this.world.scale.x;
  }

  public fitToViewport(
    viewportWidth: number,
    viewportHeight: number,
    worldBounds: WorldScreenBounds,
  ): void {
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      return;
    }

    this.focusAnim = null;
    this.followTarget = null;
    this.lastViewportWidth = viewportWidth;
    this.lastViewportHeight = viewportHeight;
    this.lastWorldBounds = worldBounds;

    const { targetScale, targetX, targetY } = this.computeOverviewTransform(
      viewportWidth,
      viewportHeight,
      worldBounds,
    );

    this.world.scale.set(targetScale);
    this.world.position.set(targetX, targetY);
  }

  public animateToOverview(): void {
    this.followTarget = null;
    if (this.lastWorldBounds === null) {
      return;
    }

    const viewportWidth = this.host.clientWidth || this.lastViewportWidth;
    const viewportHeight = this.host.clientHeight || this.lastViewportHeight;
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      return;
    }

    const { targetScale, targetX, targetY } = this.computeOverviewTransform(
      viewportWidth,
      viewportHeight,
      this.lastWorldBounds,
    );

    this.focusAnim = {
      startX: this.world.position.x,
      startY: this.world.position.y,
      startScale: this.world.scale.x,
      targetX,
      targetY,
      targetScale,
      durationSec: OVERVIEW_ANIMATION_DURATION_SEC,
      elapsedSec: 0,
    };
  }

  public setFollowTarget(
    worldX: number,
    worldY: number,
    options?: CameraFollowOptions,
  ): void {
    this.focusAnim = null;
    const lerpRate = options?.lerpRate ?? DEFAULT_FOLLOW_LERP_RATE;
    const allowManualPanBreak = options?.allowManualPanBreak === true;

    if (this.followTarget === null) {
      const initialScale = clampScale(
        options?.targetScale ?? Math.max(this.world.scale.x, 1.15),
      );
      this.followTarget = {
        x: worldX,
        y: worldY,
        targetScale: initialScale,
        lerpRate,
        allowManualPanBreak,
      };
      return;
    }

    this.followTarget.x = worldX;
    this.followTarget.y = worldY;
    this.followTarget.lerpRate = lerpRate;
    this.followTarget.allowManualPanBreak = allowManualPanBreak;
    if (options?.targetScale !== undefined && !this.isPinchActive) {
      this.followTarget.targetScale = clampScale(options.targetScale);
    }
  }

  public clearFollowTarget(): void {
    this.followTarget = null;
    if (!this.isDragging) {
      this.host.style.cursor = 'grab';
    }
  }

  public focusOnPoint(
    worldX: number,
    worldY: number,
    options: CameraFocusOptions = {},
  ): void {
    const viewportWidth = this.host.clientWidth || this.lastViewportWidth;
    const viewportHeight = this.host.clientHeight || this.lastViewportHeight;
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      return;
    }

    this.followTarget = null;
    const startScale = this.world.scale.x;
    const targetScale = clampScale(options.targetScale ?? Math.max(startScale, 1.15));
    const offsetX = options.offsetX ?? 0;
    const offsetY = options.offsetY ?? 0;

    const targetX = viewportWidth / 2 + offsetX - worldX * targetScale;
    const targetY = viewportHeight / 2 + offsetY - worldY * targetScale;

    this.focusAnim = {
      startX: this.world.position.x,
      startY: this.world.position.y,
      startScale,
      targetX,
      targetY,
      targetScale,
      durationSec: FOCUS_ANIMATION_DURATION_SEC,
      elapsedSec: 0,
    };
  }

  public tick(deltaSec: number): void {
    if (this.followTarget !== null) {
      const viewportWidth = this.host.clientWidth || this.lastViewportWidth;
      const viewportHeight = this.host.clientHeight || this.lastViewportHeight;
      if (viewportWidth <= 0 || viewportHeight <= 0) {
        return;
      }

      const alpha = 1 - Math.exp(-this.followTarget.lerpRate * deltaSec);
      const currentScale = this.world.scale.x;
      const nextScale = currentScale + (this.followTarget.targetScale - currentScale) * alpha;
      const desiredX = viewportWidth / 2 - this.followTarget.x * nextScale;
      const desiredY = viewportHeight / 2 - this.followTarget.y * nextScale;

      const nextX = this.world.position.x + (desiredX - this.world.position.x) * alpha;
      const nextY = this.world.position.y + (desiredY - this.world.position.y) * alpha;

      this.world.scale.set(nextScale);
      this.world.position.set(nextX, nextY);
      return;
    }

    if (this.focusAnim === null) {
      return;
    }

    this.focusAnim.elapsedSec += deltaSec;
    const rawProgress = this.focusAnim.elapsedSec / this.focusAnim.durationSec;
    const eased = easeOutCubic(rawProgress);

    const nextScale =
      this.focusAnim.startScale +
      (this.focusAnim.targetScale - this.focusAnim.startScale) * eased;
    const nextX =
      this.focusAnim.startX + (this.focusAnim.targetX - this.focusAnim.startX) * eased;
    const nextY =
      this.focusAnim.startY + (this.focusAnim.targetY - this.focusAnim.startY) * eased;

    this.world.scale.set(nextScale);
    this.world.position.set(nextX, nextY);

    if (rawProgress >= 1) {
      this.world.scale.set(this.focusAnim.targetScale);
      this.world.position.set(this.focusAnim.targetX, this.focusAnim.targetY);
      this.focusAnim = null;
    }
  }

  public resetView(): void {
    if (this.lastWorldBounds === null) {
      return;
    }
    const width = this.host.clientWidth || this.lastViewportWidth;
    const height = this.host.clientHeight || this.lastViewportHeight;
    this.fitToViewport(width, height, this.lastWorldBounds);
  }

  public zoomIn(): void {
    if (this.followTarget !== null) {
      this.followTarget.targetScale = clampScale(
        this.followTarget.targetScale * BUTTON_ZOOM_STEP,
      );
      return;
    }
    this.focusAnim = null;
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x * BUTTON_ZOOM_STEP,
    );
  }

  public zoomOut(): void {
    if (this.followTarget !== null) {
      this.followTarget.targetScale = clampScale(
        this.followTarget.targetScale / BUTTON_ZOOM_STEP,
      );
      return;
    }
    this.focusAnim = null;
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x / BUTTON_ZOOM_STEP,
    );
  }

  public destroy(): void {
    this.focusAnim = null;
    this.followTarget = null;
    this.activePointers.clear();
    this.setPinchActive(false);
    this.host.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.host.removeEventListener('wheel', this.handleWheel);
    this.host.style.cursor = '';
    this.host.style.touchAction = '';
  }

  private computeOverviewTransform(
    viewportWidth: number,
    viewportHeight: number,
    worldBounds: WorldScreenBounds,
  ): { readonly targetScale: number; readonly targetX: number; readonly targetY: number } {
    const paddingRatio = 0.88;
    const scaleX = (viewportWidth * paddingRatio) / worldBounds.width;
    const scaleY = (viewportHeight * paddingRatio) / worldBounds.height;
    const targetScale = clampScale(Math.min(scaleX, scaleY, 1.25));
    return {
      targetScale,
      targetX: viewportWidth / 2 - worldBounds.centerX * targetScale,
      targetY: viewportHeight / 2 - worldBounds.centerY * targetScale,
    };
  }

  private zoomAtViewportPoint(localX: number, localY: number, rawNextScale: number): void {
    const currentScale = this.world.scale.x;
    const nextScale = clampScale(rawNextScale);
    if (Math.abs(nextScale - currentScale) < 0.0001) {
      return;
    }

    const worldPointX = (localX - this.world.position.x) / currentScale;
    const worldPointY = (localY - this.world.position.y) / currentScale;

    this.world.scale.set(nextScale);
    this.world.position.set(
      localX - worldPointX * nextScale,
      localY - worldPointY * nextScale,
    );
  }

  private setPinchActive(active: boolean): void {
    if (this.isPinchActive === active) {
      return;
    }
    this.isPinchActive = active;
    this.onPinchStateChange?.(active);
  }

  private readPinchMetrics(): {
    readonly distance: number;
    readonly midLocalX: number;
    readonly midLocalY: number;
  } | null {
    const iter = this.activePointers.values();
    const p1 = iter.next().value;
    const p2 = iter.next().value;
    if (p1 === undefined || p2 === undefined) {
      return null;
    }
    const rect = this.host.getBoundingClientRect();
    const midClientX = (p1.x + p2.x) * 0.5;
    const midClientY = (p1.y + p2.y) * 0.5;
    return {
      distance: Math.hypot(p2.x - p1.x, p2.y - p1.y),
      midLocalX: midClientX - rect.left,
      midLocalY: midClientY - rect.top,
    };
  }

  private beginPinchGesture(): void {
    const metrics = this.readPinchMetrics();
    if (metrics === null) {
      return;
    }

    this.focusAnim = null;
    this.activePanPointerId = null;
    this.isDragging = false;
    this.lastPointerWasDrag = true;
    this.requireFreshPointerForPan = true;
    this.prevPinchDistance = metrics.distance;
    this.prevPinchMidLocalX = metrics.midLocalX;
    this.prevPinchMidLocalY = metrics.midLocalY;

    // Auto-Director yields cleanly when user pinches to inspect manually
    if (this.followTarget !== null && this.followTarget.allowManualPanBreak) {
      this.followTarget = null;
      this.onManualPanStart?.();
    }

    this.setPinchActive(true);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }

    this.activePointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      pointerType: event.pointerType,
    });

    // 2+ simultaneous pointers -> seamlessly enter 2-Finger Pinch-to-Zoom
    if (this.activePointers.size >= 2) {
      this.beginPinchGesture();
      return;
    }

    // Single pointer start
    this.focusAnim = null;
    this.isDragging = false;
    this.lastPointerWasDrag = false;
    this.dragDistancePx = 0;

    if (this.requireFreshPointerForPan) {
      return;
    }

    // In mobile Control Mode, 1-finger touch drag is owned by the Floating Joystick (not camera pan)
    if (event.pointerType === 'touch' && this.touchPanBlocked) {
      this.activePanPointerId = null;
      return;
    }

    this.activePanPointerId = event.pointerId;
    this.activePanPointerType = event.pointerType;
    this.pointerStartX = event.clientX;
    this.pointerStartY = event.clientY;
    this.worldStartX = this.world.position.x;
    this.worldStartY = this.world.position.y;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const tracked = this.activePointers.get(event.pointerId);
    if (tracked === undefined) {
      return;
    }
    tracked.x = event.clientX;
    tracked.y = event.clientY;

    // Handle active 2-Finger Pinch-to-Zoom + Two-Finger Pan
    if (this.isPinchActive && this.activePointers.size >= 2) {
      const metrics = this.readPinchMetrics();
      if (metrics === null) {
        return;
      }

      const scaleRatio =
        this.prevPinchDistance > 4 && metrics.distance > 4
          ? metrics.distance / this.prevPinchDistance
          : 1;
      const panDx = metrics.midLocalX - this.prevPinchMidLocalX;
      const panDy = metrics.midLocalY - this.prevPinchMidLocalY;

      this.prevPinchDistance = metrics.distance;
      this.prevPinchMidLocalX = metrics.midLocalX;
      this.prevPinchMidLocalY = metrics.midLocalY;
      this.lastPointerWasDrag = true;

      if (this.followTarget !== null) {
        const nextScale = clampScale(this.world.scale.x * scaleRatio);
        this.followTarget.targetScale = nextScale;
        const viewportW = this.host.clientWidth || this.lastViewportWidth;
        const viewportH = this.host.clientHeight || this.lastViewportHeight;
        if (viewportW > 0 && viewportH > 0) {
          this.zoomAtViewportPoint(viewportW * 0.5, viewportH * 0.5, nextScale);
        }
        return;
      }

      this.world.position.set(this.world.position.x + panDx, this.world.position.y + panDy);
      this.zoomAtViewportPoint(
        metrics.midLocalX,
        metrics.midLocalY,
        this.world.scale.x * scaleRatio,
      );
      return;
    }

    // Handle 1-Pointer Pan
    if (
      this.activePanPointerId === null ||
      event.pointerId !== this.activePanPointerId ||
      this.requireFreshPointerForPan
    ) {
      return;
    }
    if (event.pointerType === 'touch' && this.touchPanBlocked) {
      return;
    }

    const dx = event.clientX - this.pointerStartX;
    const dy = event.clientY - this.pointerStartY;
    this.dragDistancePx = Math.hypot(dx, dy);
    const threshold = event.pointerType === 'touch' ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;

    if (!this.isDragging && this.dragDistancePx > threshold) {
      this.isDragging = true;
      this.lastPointerWasDrag = true;

      // Immediately yield Auto-Director follow if user starts panning manually
      if (this.followTarget !== null && this.followTarget.allowManualPanBreak) {
        this.followTarget = null;
        this.worldStartX = this.world.position.x - dx;
        this.worldStartY = this.world.position.y - dy;
        this.onManualPanStart?.();
      } else if (this.followTarget === null) {
        this.onManualPanStart?.();
      }

      if (this.followTarget === null) {
        this.host.style.cursor = 'grabbing';
      }
    }

    if (this.isDragging && this.followTarget === null) {
      this.world.position.set(this.worldStartX + dx, this.worldStartY + dy);
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.activePointers.has(event.pointerId)) {
      return;
    }
    this.activePointers.delete(event.pointerId);

    // Exiting pinch cleanly with zero-jump guard on the remaining lone finger
    if (this.isPinchActive && this.activePointers.size < 2) {
      this.setPinchActive(false);
      this.lastPointerWasDrag = true;
      this.suppressTapUntilMs = performance.now() + POST_PINCH_TAP_SUPPRESS_MS;
      this.activePanPointerId = null;
      this.isDragging = false;
      this.requireFreshPointerForPan = this.activePointers.size > 0;
      return;
    }

    if (this.activePointers.size === 0) {
      this.requireFreshPointerForPan = false;
    }

    if (event.pointerId === this.activePanPointerId) {
      const threshold = event.pointerType === 'touch' ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;
      const didDrag = this.isDragging || this.dragDistancePx > threshold;
      this.lastPointerWasDrag = didDrag;
      this.isDragging = false;
      this.activePanPointerId = null;
      this.host.style.cursor =
        this.followTarget !== null && !this.followTarget.allowManualPanBreak ? 'default' : 'grab';
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.activePointers.clear();
    this.activePanPointerId = null;
    this.isDragging = false;
    this.requireFreshPointerForPan = false;
    this.setPinchActive(false);
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_FACTOR);

    if (this.followTarget !== null) {
      this.followTarget.targetScale = clampScale(this.followTarget.targetScale * factor);
      return;
    }

    this.focusAnim = null;
    const rect = this.host.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    this.zoomAtViewportPoint(localX, localY, this.world.scale.x * factor);
  };
}
