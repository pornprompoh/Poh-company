import type { Container } from 'pixi.js';
import type { WorldScreenBounds } from '@/features/office-canvas/isometric-math';

const MIN_SCALE = 0.45;
const MAX_SCALE = 2.2;
const WHEEL_ZOOM_FACTOR = 0.0014;
const BUTTON_ZOOM_STEP = 1.2;
const DRAG_THRESHOLD_PX = 4;

export interface CameraControllerOptions {
  readonly hostElement: HTMLElement;
  readonly worldContainer: Container;
  readonly onBackgroundClick?: () => void;
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

export class CameraController {
  private readonly host: HTMLElement;
  private readonly world: Container;
  private readonly onBackgroundClick?: () => void;

  private isPointerDown = false;
  private isDragging = false;
  private activePointerId: number | null = null;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private worldStartX = 0;
  private worldStartY = 0;

  private lastViewportWidth = 0;
  private lastViewportHeight = 0;
  private lastWorldBounds: WorldScreenBounds | null = null;

  public constructor(options: CameraControllerOptions) {
    this.host = options.hostElement;
    this.world = options.worldContainer;
    this.onBackgroundClick = options.onBackgroundClick;

    this.host.style.cursor = 'grab';
    this.host.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    this.host.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public fitToViewport(
    viewportWidth: number,
    viewportHeight: number,
    worldBounds: WorldScreenBounds,
  ): void {
    if (viewportWidth <= 0 || viewportHeight <= 0) {
      return;
    }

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

  public resetView(): void {
    if (this.lastWorldBounds === null) {
      return;
    }
    const width = this.host.clientWidth || this.lastViewportWidth;
    const height = this.host.clientHeight || this.lastViewportHeight;
    this.fitToViewport(width, height, this.lastWorldBounds);
  }

  public zoomIn(): void {
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x * BUTTON_ZOOM_STEP,
    );
  }

  public zoomOut(): void {
    this.zoomAtViewportPoint(
      this.host.clientWidth / 2,
      this.host.clientHeight / 2,
      this.world.scale.x / BUTTON_ZOOM_STEP,
    );
  }

  public destroy(): void {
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
    this.isPointerDown = true;
    this.isDragging = false;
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

    if (!this.isDragging && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      this.isDragging = true;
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

    const wasDragging = this.isDragging;
    this.isPointerDown = false;
    this.isDragging = false;
    this.activePointerId = null;
    this.host.style.cursor = 'grab';

    if (!wasDragging && event.target === this.host.querySelector('canvas')) {
      this.onBackgroundClick?.();
    }
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const rect = this.host.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;

    const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_FACTOR);
    this.zoomAtViewportPoint(localX, localY, this.world.scale.x * factor);
  };
}
