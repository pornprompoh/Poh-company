import type { Container } from 'pixi.js';
import type { WorldScreenBounds } from '@/features/office-canvas/isometric-math';

const MIN_SCALE = 0.45;
const MAX_SCALE = 2.2;
const WHEEL_ZOOM_FACTOR = 0.0014;
const BUTTON_ZOOM_STEP = 1.2;
const DRAG_THRESHOLD_PX = 5;
const FOCUS_ANIMATION_DURATION_SEC = 0.36;

export interface CameraControllerOptions {
  readonly hostElement: HTMLElement;
  readonly worldContainer: Container;
  readonly onBackgroundClick?: () => void;
}

export interface CameraFocusOptions {
  readonly targetScale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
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

  private isPointerDown = false;
  private isDragging = false;
  private lastPointerWasDrag = false;
  private dragDistancePx = 0;
  private activePointerId: number | null = null;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;

  private lastViewportWidth = 0;
  private lastViewportHeight = 0;
  private lastWorldBounds: WorldScreenBounds | null = null;
  private focusAnim: FocusAnimationState | null = null;

  public constructor(options: CameraControllerOptions) {
    this.host = options.hostElement;
    this.world = options.worldContainer;

    this.host.style.cursor = 'grab';
    this.host.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    this.host.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public wasDragging(): boolean {
    return this.isDragging || this.lastPointerWasDrag;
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
    this.lastViewportWidth = viewportWidth;
    this.lastViewportHeight = viewportHeight;
    this.lastWorldBounds = worldBounds;

    const paddingRatio = 0.88;
    const scaleX = (viewportWidth * paddingRatio) / worldBounds.width;
    const scaleY = (viewportHeight * paddingRatio) / worldBounds.height;
    const targetScale = clampScale(Math.min(scaleX, scaleY, 1.25));

    this.world.scale.set(targetScale);
    this.world.position.set(
      viewportWidth / 2 - worldBounds.centerX * targetScale,
      viewportHeight / 2 - worldBounds.centerY * targetScale,
    );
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
    this.focusAnim = null;
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x * BUTTON_ZOOM_STEP,
    );
  }

  public zoomOut(): void {
    this.focusAnim = null;
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x / BUTTON_ZOOM_STEP,
    );
  }

  public destroy(): void {
    this.focusAnim = null;
    this.host.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    this.host.removeEventListener('wheel', this.handleWheel);
    this.host.style.cursor = '';
  }

  private zoomAtViewportPoint(clientX: number, clientY: number, rawNextScale: number): void {
    const currentScale = this.world.scale.x;
    const nextScale = clampScale(rawNextScale);
    if (Math.abs(nextScale - currentScale) < 0.0001) {
      return;
    }

    const worldPointX = (clientX - this.world.position.x) / currentScale;
    const worldPointY = (clientY - this.world.position.y) / currentScale;

    this.world.scale.set(nextScale);
    this.world.position.set(
      clientX - worldPointX * nextScale,
      clientY - worldPointY * nextScale,
    );
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    this.focusAnim = null;
    this.isPointerDown = true;
    this.isDragging = false;
    this.lastPointerWasDrag = false;
    this.dragDistancePx = 0;
    this.activePointerId = event.pointerId;
    this.pointerStartX = event.clientX;
    this.pointerStartY = event.clientY;
    this.worldStartX = this.world.position.x;
    this.worldStartY = this.world.position.y;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.isPointerDown || event.pointerId !== this.activePointerId) {
      return;
    }

    const dx = event.clientX - this.pointerStartX;
    const dy = event.clientY - this.pointerStartY;
    this.dragDistancePx = Math.hypot(dx, dy);

    if (!this.isDragging && this.dragDistancePx > DRAG_THRESHOLD_PX) {
      this.isDragging = true;
      this.lastPointerWasDrag = true;
      this.host.style.cursor = 'grabbing';
    }

    if (this.isDragging) {
      this.world.position.set(this.worldStartX + dx, this.worldStartY + dy);
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.isPointerDown || event.pointerId !== this.activePointerId) {
      return;
    }

    const didDrag = this.isDragging || this.dragDistancePx > DRAG_THRESHOLD_PX;
    this.lastPointerWasDrag = didDrag;
    this.isPointerDown = false;
    this.isDragging = false;
    this.activePointerId = null;
    this.host.style.cursor = 'grab';
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.focusAnim = null;
    const rect = this.host.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;

    const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_FACTOR);
    this.zoomAtViewportPoint(localX, localY, this.world.scale.x * factor);
  };
}
