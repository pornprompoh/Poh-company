import type { DeskPosition } from '@poh-company/shared';
import { Container, Graphics, Sprite, Text, TextStyle } from 'pixi.js';
import type { ControllableEntity } from '@/features/office-canvas/controllable-entity';
import {
  computeIsoDepth,
  gridToIso,
  type IsoPoint,
} from '@/features/office-canvas/isometric-math';
import {
  parseCssHexToNumber,
  type OfficeAnchor,
} from '@/features/office-canvas/office-theme-registry';
import {
  VISITOR_SKIN_ACCENTS,
  getVisitorAssetPaths,
  type LoadedFxAssets,
  type LoadedVisitorTextures,
  type VisitorSkinKey,
} from '@/features/office-canvas/pixel-asset-loader';

export interface VisitorSpriteOptions {
  readonly id?: string;
  readonly displayName: string;
  readonly skinKey: VisitorSkinKey;
  readonly spawnPosition: DeskPosition;
  readonly textures: LoadedVisitorTextures | null;
  readonly fxTextures: LoadedFxAssets | null;
  readonly characterAnchor?: OfficeAnchor;
  readonly isRemote?: boolean;
}

const DEFAULT_CHARACTER_ANCHOR: OfficeAnchor = { x: 0.5, y: 0.85 };
const MAX_LABEL_CHARS = 14;

function formatVisitorBadgeName(raw: string): string {
  const cleaned = raw.trim();
  if (cleaned.length === 0) {
    return 'Visitor';
  }
  if (cleaned.length <= MAX_LABEL_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_LABEL_CHARS - 1).trimEnd()}…`;
}

/**
 * Controllable PixiJS sprite representing a live logged-in Visitor exploring the office.
 * Implements `ControllableEntity` so `AgentPlayerController` drives movement,
 * click-to-move, footstep dust/SFX, doors, and `[E]` interactions identically to AI agents.
 */
export class VisitorSprite implements ControllableEntity {
  public readonly id: string;
  public readonly kind = 'visitor' as const;
  public readonly displayName: string;
  public accentColorHex: string;
  public avatarSrc: string;
  public skinKey: VisitorSkinKey;
  public readonly container: Container;
  public readonly labelContainer: Container;

  private readonly spawnPosition: DeskPosition;
  private readonly characterAnchor: OfficeAnchor;
  private readonly isRemote: boolean;
  private readonly bodyLayer: Container;
  private readonly ringLayer: Graphics;
  private accentColor: number;
  private pixelSprite: Sprite | null;
  private fallbackBody: Graphics | null;
  private textures: LoadedVisitorTextures | null;
  private destroyed = false;

  private currentGridPos: DeskPosition;
  private facingDir: 1 | -1 = 1;
  private isMoving = false;
  private manualControlActive = false;
  private elapsedSec = 0;

  // Warp-In / Warp-Out visual transform overrides
  private warpScaleX = 1;
  private warpScaleY = 1;
  private warpOffsetY = 0;

  public constructor(options: VisitorSpriteOptions) {
    this.id = options.id ?? 'visitor-local';
    this.skinKey = options.skinKey;
    this.isRemote = options.isRemote === true;
    this.displayName = formatVisitorBadgeName(options.displayName);
    this.accentColorHex = VISITOR_SKIN_ACCENTS[options.skinKey] ?? '#38bdf8';
    this.accentColor = parseCssHexToNumber(this.accentColorHex, 0x38bdf8);
    this.avatarSrc = getVisitorAssetPaths(options.skinKey).idle;
    this.spawnPosition = { ...options.spawnPosition };
    this.currentGridPos = { ...options.spawnPosition };
    this.characterAnchor = options.characterAnchor ?? DEFAULT_CHARACTER_ANCHOR;
    this.textures = options.textures;

    this.container = new Container();
    this.container.eventMode = 'none';

    this.ringLayer = new Graphics();
    this.container.addChild(this.ringLayer);

    // Ground shadow
    if (options.fxTextures?.shadow !== null && options.fxTextures?.shadow !== undefined) {
      const shadowSprite = new Sprite(options.fxTextures.shadow);
      shadowSprite.anchor.set(0.5, 0.5);
      shadowSprite.position.set(0, 1);
      shadowSprite.alpha = 0.85;
      this.container.addChild(shadowSprite);
    } else {
      const shadow = new Graphics();
      shadow.ellipse(0, 1, 14, 6.5).fill({ color: 0x000000, alpha: 0.36 });
      this.container.addChild(shadow);
    }

    this.bodyLayer = new Container();
    this.pixelSprite = null;
    this.fallbackBody = null;
    if (options.textures !== null && options.textures.idle !== null) {
      this.mountPixelSprite(options.textures);
    } else {
      const g = new Graphics();
      g.roundRect(-8, -32, 16, 20, 4).fill({ color: this.accentColor });
      g.circle(0, -40, 8).fill({ color: 0xf3c6a5 });
      this.bodyLayer.addChild(g);
      this.fallbackBody = g;
    }
    this.container.addChild(this.bodyLayer);

    // Floating crisp name badge rendered on overlayLabelLayer (never occluded by walls/desks)
    this.labelContainer = new Container();
    this.labelContainer.eventMode = 'none';
    this.buildNamePill();

    this.syncScreenPosition();
    this.redrawFootRing();
  }

  public getCurrentGridPosition(): DeskPosition {
    return { ...this.currentGridPos };
  }

  public getDeskGridPosition(): DeskPosition {
    return { ...this.spawnPosition };
  }

  public getWorldFocusPoint(): IsoPoint {
    return {
      x: this.container.position.x,
      y: this.container.position.y - 16,
    };
  }

  public getHeadAnchorWorldPos(): IsoPoint {
    return {
      x: this.container.position.x,
      y: this.container.position.y,
    };
  }

  public setManualPosition(gx: number, gy: number, facingDir: 1 | -1, isMoving: boolean): void {
    this.currentGridPos = { x: gx, y: gy };
    this.facingDir = facingDir;
    this.isMoving = isMoving;
    this.syncTexture();
    this.syncScreenPosition();
  }

  public setManualControlActive(active: boolean): void {
    this.manualControlActive = active;
    if (!active) {
      this.isMoving = false;
      this.syncTexture();
    }
    this.redrawFootRing();
  }

  public finishManualReturnToDesk(): void {
    this.manualControlActive = false;
    this.isMoving = false;
    this.syncTexture();
    this.redrawFootRing();
  }

  public setWarpVisual(alpha: number, scaleX: number, scaleY: number, offsetY = 0): void {
    this.container.alpha = alpha;
    this.labelContainer.alpha = alpha;
    this.warpScaleX = scaleX;
    this.warpScaleY = scaleY;
    this.warpOffsetY = offsetY;
    this.applyBodyTransform(0);
  }

  public setVisible(visible: boolean): void {
    this.container.visible = visible;
    this.labelContainer.visible = visible;
  }

  /**
   * Hydrates or hot-swaps pixel-art visitor textures after async loading or skin sync.
   * Immediately removes any fallback placeholder graphics and preserves facing/warp scale.
   */
  public applyTextures(textures: LoadedVisitorTextures): void {
    if (this.destroyed || textures.idle === null) {
      return;
    }

    const skinChanged = this.skinKey !== textures.skinKey;
    this.skinKey = textures.skinKey;
    this.accentColorHex = VISITOR_SKIN_ACCENTS[textures.skinKey] ?? '#38bdf8';
    this.accentColor = parseCssHexToNumber(this.accentColorHex, 0x38bdf8);
    this.avatarSrc = getVisitorAssetPaths(textures.skinKey).idle;
    this.textures = textures;

    textures.idle.source.scaleMode = 'nearest';
    if (textures.walk !== null) {
      textures.walk.source.scaleMode = 'nearest';
    }

    if (this.fallbackBody !== null) {
      this.fallbackBody.removeFromParent();
      this.fallbackBody.destroy();
      this.fallbackBody = null;
    }

    this.mountPixelSprite(textures);
    this.syncTexture();
    this.applyBodyTransform(0);

    if (skinChanged) {
      this.rebuildNamePill();
    }
  }

  private mountPixelSprite(textures: LoadedVisitorTextures): void {
    if (textures.idle === null) {
      return;
    }
    textures.idle.source.scaleMode = 'nearest';
    if (textures.walk !== null) {
      textures.walk.source.scaleMode = 'nearest';
    }
    if (this.pixelSprite === null) {
      const sp = new Sprite(textures.idle);
      sp.anchor.set(this.characterAnchor.x, this.characterAnchor.y);
      this.bodyLayer.addChild(sp);
      this.pixelSprite = sp;
    } else {
      this.pixelSprite.texture = textures.idle;
      this.pixelSprite.anchor.set(this.characterAnchor.x, this.characterAnchor.y);
    }
  }

  private rebuildNamePill(): void {
    this.labelContainer
      .removeChildren()
      .forEach((child) => child.destroy({ children: true, texture: false, textureSource: false }));
    this.buildNamePill();
  }

  public tick(deltaSec: number): void {
    this.elapsedSec += deltaSec;

    let bobY = 0;
    if (this.isMoving) {
      bobY = -Math.abs(Math.sin(this.elapsedSec * 14)) * 3.6;
      // Subtle stride cadence between idle & walk frames for crisp 2-frame pixel walk
      if (this.pixelSprite !== null && this.textures !== null) {
        const useWalkFrame = Math.floor(this.elapsedSec * 7.5) % 2 === 0;
        const targetTex = useWalkFrame ? (this.textures.walk ?? this.textures.idle) : this.textures.idle;
        if (targetTex !== null && this.pixelSprite.texture !== targetTex) {
          this.pixelSprite.texture = targetTex;
        }
      }
    } else {
      bobY = Math.sin(this.elapsedSec * 2.8) * 1.0;
    }

    this.applyBodyTransform(bobY);
    this.redrawFootRing();
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
    this.labelContainer.removeFromParent();
    this.labelContainer.destroy({ children: true, texture: false, textureSource: false });
  }

  private buildNamePill(): void {
    const labelText = new Text({
      text: this.displayName,
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 8.5,
        fontWeight: '700',
        fill: 0xe0f2fe,
        letterSpacing: 0.35,
      }),
    });
    labelText.anchor.set(0, 0.5);

    const dotRadius = 2.5;
    const padX = 6;
    const gap = 4.5;
    const totalW = padX * 2 + dotRadius * 2 + gap + labelText.width;
    const totalH = 15;

    const borderCol = this.isRemote ? this.accentColor : 0x38bdf8;
    const pillBg = new Graphics();
    pillBg
      .roundRect(-totalW / 2, -totalH / 2, totalW, totalH, 4)
      .fill({ color: 0x090e18, alpha: 0.86 })
      .stroke({ color: borderCol, width: 1.05, alpha: this.isRemote ? 0.6 : 0.78 });

    const dot = new Graphics();
    dot.circle(-totalW / 2 + padX + dotRadius, 0, dotRadius).fill({ color: borderCol, alpha: 0.96 });

    labelText.position.set(-totalW / 2 + padX + dotRadius * 2 + gap, 0);
    this.labelContainer.addChild(pillBg, dot, labelText);
  }

  private syncTexture(): void {
    if (this.pixelSprite === null || this.textures === null) {
      return;
    }
    const nextTex = this.isMoving ? (this.textures.walk ?? this.textures.idle) : this.textures.idle;
    if (nextTex !== null && this.pixelSprite.texture !== nextTex) {
      this.pixelSprite.texture = nextTex;
    }
  }

  private applyBodyTransform(bobY: number): void {
    this.bodyLayer.y = bobY + this.warpOffsetY;
    if (this.pixelSprite !== null) {
      this.pixelSprite.scale.set(this.facingDir * this.warpScaleX, this.warpScaleY);
    } else if (this.fallbackBody !== null) {
      this.fallbackBody.scale.set(this.facingDir * this.warpScaleX, this.warpScaleY);
    }
  }

  private redrawFootRing(): void {
    this.ringLayer.clear();
    if (!this.manualControlActive) {
      return;
    }
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 3.4);
    this.ringLayer
      .ellipse(0, -1, 22 + pulse * 2.2, 11 + pulse * 1.1)
      .fill({ color: 0x38bdf8, alpha: 0.14 + pulse * 0.08 })
      .stroke({ color: 0x38bdf8, width: 2.0, alpha: 0.82 + pulse * 0.16 });
    this.ringLayer
      .ellipse(0, -1, 15.5, 7.8)
      .stroke({ color: 0xe0f2fe, width: 1.0, alpha: 0.65 });
  }

  private syncScreenPosition(): void {
    const iso = gridToIso(this.currentGridPos.x, this.currentGridPos.y);
    const posX = iso.x;
    const posY = iso.y + 6;
    const zIndex = computeIsoDepth(this.currentGridPos.x, this.currentGridPos.y, 18);

    this.container.position.set(posX, posY);
    this.container.zIndex = zIndex;

    this.labelContainer.position.set(posX, posY + 20);
    this.labelContainer.zIndex = zIndex + 50;
  }
}
