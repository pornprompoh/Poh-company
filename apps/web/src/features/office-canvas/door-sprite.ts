import type { DeskPosition } from '@poh-company/shared';
import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import { computeIsoDepth, gridToIso } from '@/features/office-canvas/isometric-math';

export type DoorFrameState = 'closed' | 'half' | 'open';

export interface DoorTextureSet {
  readonly closed: Texture | null;
  readonly half: Texture | null;
  readonly open: Texture | null;
}

export interface DoorSpriteOptions {
  readonly id: string;
  readonly axis: 'left' | 'right';
  readonly gx: number;
  readonly gy: number;
  readonly triggerRadius?: number;
  readonly textures?: DoorTextureSet | null;
  readonly onDoorStateChange?: (action: 'open' | 'close') => void;
}

const DOOR_BASE_MIDPOINT_ANCHOR_Y = 81 / 96;
const HALF_STEP_SEC = 0.09;
const CLOSE_DELAY_SEC = 0.25;

/**
 * Interactive 3-frame isometric glass door (`closed` <-> `half` <-> `open`).
 * Automatically opens when walking agents approach within `triggerRadius` and closes smoothly after they pass.
 */
export class DoorSprite {
  public readonly id: string;
  public readonly container: Container;
  public readonly position: DeskPosition;

  private readonly axis: 'left' | 'right';
  private readonly triggerRadius: number;
  private readonly onDoorStateChange?: (action: 'open' | 'close') => void;

  private sprite: Sprite | null = null;
  private fallbackGraphics: Graphics;
  private textures: DoorTextureSet;

  private state: DoorFrameState = 'closed';
  private openProgress = 0; // 0 = closed, 0.5 = half, 1 = open
  private closeHoldTimerSec = 0;

  public constructor(options: DoorSpriteOptions) {
    this.id = options.id;
    this.axis = options.axis;
    this.triggerRadius = options.triggerRadius ?? 1.65;
    this.onDoorStateChange = options.onDoorStateChange;
    this.position =
      options.axis === 'left'
        ? { x: options.gx, y: options.gy + 0.5 }
        : { x: options.gx + 0.5, y: options.gy };
    this.textures = options.textures ?? { closed: null, half: null, open: null };

    this.container = new Container();
    const iso = gridToIso(this.position.x, this.position.y);
    this.container.position.set(iso.x, iso.y);
    // Slight negative offset from tile boundary so agents inside room (< gx) render behind glass,
    // and agents outside room (> gx) emerge cleanly in front.
    const depthX = options.axis === 'left' ? options.gx - 0.05 : options.gx + 0.5;
    const depthY = options.axis === 'left' ? options.gy + 0.5 : options.gy - 0.05;
    this.container.zIndex = computeIsoDepth(depthX, depthY, 12);

    this.fallbackGraphics = new Graphics();
    this.container.addChild(this.fallbackGraphics);
    this.syncVisualRepresentation();
  }

  public getState(): DoorFrameState {
    return this.state;
  }

  public getOpenProgress(): number {
    return this.openProgress;
  }

  public setTextures(nextTextures: DoorTextureSet | null): void {
    this.textures = nextTextures ?? { closed: null, half: null, open: null };
    this.syncVisualRepresentation();
  }

  public tick(deltaSec: number, walkingPositions: readonly DeskPosition[]): void {
    const hasAgentNearby = walkingPositions.some(
      (pos) => Math.hypot(pos.x - this.position.x, pos.y - this.position.y) <= this.triggerRadius,
    );

    const stepRate = 0.5 / HALF_STEP_SEC;

    if (hasAgentNearby) {
      this.closeHoldTimerSec = CLOSE_DELAY_SEC;
      this.openProgress = Math.min(1, this.openProgress + deltaSec * stepRate);
    } else if (this.closeHoldTimerSec > 0) {
      this.closeHoldTimerSec = Math.max(0, this.closeHoldTimerSec - deltaSec);
    } else if (this.openProgress > 0) {
      this.openProgress = Math.max(0, this.openProgress - deltaSec * stepRate);
    }

    const nextState: DoorFrameState =
      this.openProgress >= 0.75 ? 'open' : this.openProgress >= 0.25 ? 'half' : 'closed';

    if (nextState !== this.state) {
      const prevState = this.state;
      this.state = nextState;
      this.applyCurrentFrame();

      if (prevState === 'closed' && (nextState === 'half' || nextState === 'open')) {
        this.onDoorStateChange?.('open');
      } else if (prevState === 'open' && (nextState === 'half' || nextState === 'closed')) {
        this.onDoorStateChange?.('close');
      }
    }
  }

  public destroy(): void {
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }

  private getTextureForState(state: DoorFrameState): Texture | null {
    if (state === 'open') {
      return this.textures.open ?? this.textures.half ?? this.textures.closed;
    }
    if (state === 'half') {
      return this.textures.half ?? this.textures.closed;
    }
    return this.textures.closed;
  }

  private syncVisualRepresentation(): void {
    const tex = this.getTextureForState(this.state);
    if (tex !== null) {
      if (this.sprite === null) {
        this.sprite = new Sprite(tex);
        this.sprite.anchor.set(0.5, DOOR_BASE_MIDPOINT_ANCHOR_Y);
        this.container.addChild(this.sprite);
      } else {
        this.sprite.texture = tex;
        this.sprite.visible = true;
      }
      this.fallbackGraphics.clear();
      this.fallbackGraphics.visible = false;
      return;
    }

    if (this.sprite !== null) {
      this.sprite.visible = false;
    }
    this.fallbackGraphics.visible = true;
    this.drawFallbackDoor();
  }

  private applyCurrentFrame(): void {
    const tex = this.getTextureForState(this.state);
    if (this.sprite !== null && tex !== null) {
      this.sprite.texture = tex;
      this.sprite.visible = true;
      this.fallbackGraphics.visible = false;
      return;
    }
    this.drawFallbackDoor();
  }

  private drawFallbackDoor(): void {
    this.fallbackGraphics.clear();
    const dx = this.axis === 'left' ? -24 : 24;
    const dy = 12;
    const h = 58;
    const alpha = this.state === 'open' ? 0.12 : this.state === 'half' ? 0.35 : 0.62;
    const color = this.state === 'open' ? 0x22c55e : 0x38bdf8;
    this.fallbackGraphics
      .poly([-dx, -dy, dx, dy, dx, dy - h, -dx, -dy - h])
      .fill({ color, alpha })
      .stroke({ color: 0x94a3b8, width: 1.5, alpha: 0.9 });
  }
}
