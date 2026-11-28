import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import type { InteractionTarget } from '@/features/office-canvas/office-interaction';

/**
 * Top-most PixiJS layer rendering a crisp pixel `[E] <label>` prompt above
 * the single closest interactive prop or coworker while in manual Control Mode.
 */
export class InteractionPromptLayer {
  public readonly container: Container;

  private readonly badgeContainer: Container;
  private readonly bgGraphics: Graphics;
  private readonly keyText: Text;
  private readonly labelText: Text;

  private currentTargetId: string | null = null;
  private currentLabel = '';
  private anchorX = 0;
  private anchorY = 0;
  private elapsedSec = 0;

  public constructor() {
    this.container = new Container();
    this.container.eventMode = 'none';

    this.badgeContainer = new Container();
    this.badgeContainer.eventMode = 'none';
    this.badgeContainer.visible = false;

    this.bgGraphics = new Graphics();

    this.keyText = new Text({
      text: 'E',
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9,
        fontWeight: '800',
        fill: 0x052e16,
      }),
    });
    this.keyText.anchor.set(0.5, 0.5);

    this.labelText = new Text({
      text: '',
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9,
        fontWeight: '600',
        fill: 0xf4f4f5,
      }),
    });
    this.labelText.anchor.set(0, 0.5);

    this.badgeContainer.addChild(this.bgGraphics, this.keyText, this.labelText);
    this.container.addChild(this.badgeContainer);
  }

  public setTarget(target: InteractionTarget | null): void {
    if (target === null) {
      this.currentTargetId = null;
      this.badgeContainer.visible = false;
      return;
    }

    this.anchorX = target.worldX;
    this.anchorY = target.worldY;
    this.badgeContainer.visible = true;

    const cleanLabel =
      target.label.length > 16 ? `${target.label.slice(0, 14).trimEnd()}..` : target.label;

    if (this.currentTargetId !== target.id || this.currentLabel !== cleanLabel) {
      this.currentTargetId = target.id;
      this.currentLabel = cleanLabel;
      this.redrawBadge(cleanLabel);
    }
  }

  public tick(deltaSec: number): void {
    if (!this.badgeContainer.visible) {
      return;
    }
    this.elapsedSec += deltaSec;
    const bobY = Math.sin(this.elapsedSec * 5.2) * 2.2;
    this.badgeContainer.position.set(Math.round(this.anchorX), Math.round(this.anchorY + bobY));
  }

  public destroy(): void {
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }

  private redrawBadge(label: string): void {
    this.labelText.text = label;

    const keyBoxSize = 14;
    const gap = 5;
    const padX = 5;
    const height = 20;
    const totalW = Math.ceil(padX + keyBoxSize + gap + this.labelText.width + padX + 2);
    const left = -totalW / 2;
    const top = -height - 4;

    this.bgGraphics.clear();
    // Outer dark pill
    this.bgGraphics
      .roundRect(left, top, totalW, height, 5)
      .fill({ color: 0x090b10, alpha: 0.94 })
      .stroke({ color: 0x34d399, width: 1.25, alpha: 0.9 });

    // Bright emerald `[E]` keycap
    const keyLeft = left + padX;
    const keyTop = top + (height - keyBoxSize) / 2;
    this.bgGraphics
      .roundRect(keyLeft, keyTop, keyBoxSize, keyBoxSize, 3)
      .fill({ color: 0x34d399 });

    // Tiny downward triangle pointer
    this.bgGraphics.poly([-3, top + height, 3, top + height, 0, top + height + 3.5]).fill({
      color: 0x34d399,
      alpha: 0.9,
    });

    this.keyText.position.set(keyLeft + keyBoxSize / 2, top + height / 2);
    this.labelText.position.set(keyLeft + keyBoxSize + gap, top + height / 2);
  }
}
