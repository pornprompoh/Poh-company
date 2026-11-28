import { Container, Graphics, Text, TextStyle } from 'pixi.js';

export interface SpeechBubbleOptions {
  readonly agentId: string;
  readonly text: string;
  readonly accentColor?: number;
  readonly durationSec?: number;
}

interface ActiveBubble {
  readonly agentId: string;
  readonly container: Container;
  readonly durationSec: number;
  ageSec: number;
}

const MAX_BUBBLE_CHARS = 25;
const DEFAULT_DURATION_SEC = 3.0;
const POP_IN_SEC = 0.2;
const FADE_OUT_SEC = 0.6;
const FLOAT_UP_PX = 6;
const HEAD_OFFSET_Y = 62;

/**
 * Strips markdown & newlines and truncates text cleanly to <= 25 chars for crisp pixel speech bubbles.
 */
export function formatBubbleText(raw: string): string {
  const cleaned = raw
    .replace(/[`*_#>\[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length === 0) {
    return '';
  }
  if (cleaned.length <= MAX_BUBBLE_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_BUBBLE_CHARS - 3).trimEnd()}...`;
}

/**
 * Top-most PixiJS layer rendering crisp pixel-styled speech bubbles above agents' heads.
 * Tracks live agent world coordinates every frame (seated, walking, break, or controlled)
 * and cleans up automatically with zero memory leaks.
 */
export class SpeechBubbleLayer {
  public readonly container: Container;
  private readonly activeByAgentId = new Map<string, ActiveBubble>();

  public constructor() {
    this.container = new Container();
    this.container.eventMode = 'none';
    this.container.sortableChildren = true;
  }

  public showBubble(options: SpeechBubbleOptions): void {
    const formatted = formatBubbleText(options.text);
    if (formatted.length === 0) {
      return;
    }

    // Replace existing bubble on the same agent so bubbles never stack
    this.clearBubble(options.agentId);

    const accentColor = options.accentColor ?? 0x38bdf8;
    const durationSec = Math.max(1.2, options.durationSec ?? DEFAULT_DURATION_SEC);

    const bubbleContainer = new Container();
    bubbleContainer.eventMode = 'none';
    bubbleContainer.alpha = 0;
    bubbleContainer.scale.set(0.85);

    const label = new Text({
      text: formatted,
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9.5,
        fontWeight: '600',
        fill: 0xf8fafc,
        letterSpacing: 0.2,
      }),
    });
    label.anchor.set(0.5, 0.5);

    const padX = 7;
    const padY = 4;
    const boxW = Math.ceil(label.width + padX * 2);
    const boxH = Math.ceil(label.height + padY * 2);
    const tailH = 4;

    const bg = new Graphics();
    // Main pixel-crisp dark card
    bg.roundRect(-boxW / 2, -boxH - tailH, boxW, boxH, 4)
      .fill({ color: 0x0f172a, alpha: 0.94 })
      .stroke({ color: accentColor, width: 1.35, alpha: 0.9 });

    // Downward pointer tail toward agent's head
    bg.poly([-3.5, -tailH, 3.5, -tailH, 0, 0])
      .fill({ color: 0x0f172a, alpha: 0.94 });
    bg.moveTo(-3.5, -tailH)
      .lineTo(0, 0)
      .lineTo(3.5, -tailH)
      .stroke({ color: accentColor, width: 1.2, alpha: 0.9 });

    label.position.set(0, -tailH - boxH / 2);
    bubbleContainer.addChild(bg, label);

    this.container.addChild(bubbleContainer);
    this.activeByAgentId.set(options.agentId, {
      agentId: options.agentId,
      container: bubbleContainer,
      durationSec,
      ageSec: 0,
    });
  }

  public clearBubble(agentId: string): void {
    const existing = this.activeByAgentId.get(agentId);
    if (existing === undefined) {
      return;
    }
    this.activeByAgentId.delete(agentId);
    existing.container.removeFromParent();
    existing.container.destroy({ children: true, texture: false, textureSource: false });
  }

  public clearAll(): void {
    for (const agentId of Array.from(this.activeByAgentId.keys())) {
      this.clearBubble(agentId);
    }
  }

  public tick(
    deltaSec: number,
    resolveAgentWorldPos: (agentId: string) => { readonly x: number; readonly y: number } | null,
  ): void {
    for (const [agentId, bubble] of Array.from(this.activeByAgentId.entries())) {
      bubble.ageSec += deltaSec;
      if (bubble.ageSec >= bubble.durationSec) {
        this.clearBubble(agentId);
        continue;
      }

      const anchor = resolveAgentWorldPos(agentId);
      if (anchor === null) {
        this.clearBubble(agentId);
        continue;
      }

      let floatOffsetY = 0;
      if (bubble.ageSec < POP_IN_SEC) {
        const p = bubble.ageSec / POP_IN_SEC;
        const eased = 1 - Math.pow(1 - p, 3);
        bubble.container.alpha = eased;
        bubble.container.scale.set(0.85 + 0.15 * eased);
      } else if (bubble.ageSec > bubble.durationSec - FADE_OUT_SEC) {
        const fadeProgress =
          (bubble.ageSec - (bubble.durationSec - FADE_OUT_SEC)) / FADE_OUT_SEC;
        bubble.container.alpha = Math.max(0, 1 - fadeProgress);
        bubble.container.scale.set(1);
        floatOffsetY = -FLOAT_UP_PX * fadeProgress;
      } else {
        bubble.container.alpha = 1;
        bubble.container.scale.set(1);
      }

      bubble.container.position.set(anchor.x, anchor.y - HEAD_OFFSET_Y + floatOffsetY);
      bubble.container.zIndex = Math.round(anchor.y + 1000);
    }
  }

  public destroy(): void {
    this.clearAll();
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }
}
