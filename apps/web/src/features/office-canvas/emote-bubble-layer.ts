import type { OfficeEmoteKey } from '@poh-company/shared';
import { Container, Graphics } from 'pixi.js';

interface PixelEmoteSpec {
  readonly accentColor: number;
  readonly palette: Readonly<Record<string, number>>;
  readonly bitmap: readonly string[];
}

interface ActiveEmoteBubble {
  readonly entityId: string;
  readonly container: Container;
  ageSec: number;
  readonly durationSec: number;
}

const EMOTE_DURATION_SEC = 2.2;
const POP_IN_SEC = 0.18;
const FADE_OUT_SEC = 0.45;
const HEAD_OFFSET_Y = 66;
const PIXEL_CELL_PX = 2;

/**
 * Crisp 11x11 procedural 16-bit Pixel Art matrices for all 5 office Quick Emotes.
 * Zero external assets and 100% visually consistent across Windows, macOS, iOS, and Android.
 */
const EMOTE_SPECS: Readonly<Record<OfficeEmoteKey, PixelEmoteSpec>> = {
  wave: {
    accentColor: 0xfbbf24,
    palette: {
      y: 0xfbbf24,
      h: 0xfef08a,
      s: 0xd97706,
      m: 0xfde68a,
    },
    bitmap: [
      '.m..h.h....',
      'm..yh.yh.h.',
      '...yy.yy.yh',
      '..hyyyyy.yy',
      '..hyyyyyyyy',
      '...yyyyyyys',
      '...yyyyyyys',
      '....yyyyyss',
      '....yyyyss.',
      '.....yyss..',
      '...........',
    ],
  },
  thumbs_up: {
    accentColor: 0x34d399,
    palette: {
      g: 0x34d399,
      h: 0xa7f3d0,
      s: 0x059669,
      c: 0x1e293b,
    },
    bitmap: [
      '.....hh....',
      '....hgg....',
      '....hgg....',
      '...hggggg..',
      '.cc.gggggh.',
      '.cc.gggggs.',
      '.cc.gggggs.',
      '.cc.gggggs.',
      '.cc.sssss..',
      '...........',
      '...........',
    ],
  },
  coffee: {
    accentColor: 0xf59e0b,
    palette: {
      v: 0xfef3c7,
      c: 0xf8fafc,
      b: 0xb45309,
      d: 0x78350f,
      h: 0xd97706,
    },
    bitmap: [
      '...v...v...',
      '....v...v..',
      '...v...v...',
      '..ccccccc..',
      '..cbbbbbcc.',
      '..cbbbbbc.c',
      '..cbbbbbc.c',
      '..cdddddc.c',
      '..cddddddcc',
      '...ccccc...',
      '..hhhhhhh..',
    ],
  },
  fire: {
    accentColor: 0xf97316,
    palette: {
      r: 0xef4444,
      o: 0xf97316,
      y: 0xfacc15,
      w: 0xfef9c3,
    },
    bitmap: [
      '.....o.....',
      '....roo....',
      '...rrooo...',
      '...rooyor..',
      '..rroyyyor.',
      '..rooywyor.',
      '..rooywyor.',
      '..rroyyyor.',
      '...rrooor..',
      '....rrrr...',
      '...........',
    ],
  },
  heart: {
    accentColor: 0xf43f5e,
    palette: {
      r: 0xf43f5e,
      l: 0xfb7185,
      w: 0xffe4e6,
      d: 0xbe123c,
    },
    bitmap: [
      '...........',
      '..rr...rr..',
      '.rwwr.rrrr.',
      '.rwlrrrrrd.',
      '.rlrrrrrrd.',
      '..rrrrrrd..',
      '...rrrrd...',
      '....rrd....',
      '.....d.....',
      '...........',
      '...........',
    ],
  },
};

function drawPixelEmoteGraphics(emote: OfficeEmoteKey): Container {
  const spec = EMOTE_SPECS[emote];
  const bubble = new Container();
  bubble.eventMode = 'none';
  bubble.alpha = 0;
  bubble.scale.set(0.5);

  const gridRows = spec.bitmap.length;
  const gridCols = spec.bitmap[0]?.length ?? 11;
  const iconW = gridCols * PIXEL_CELL_PX;
  const iconH = gridRows * PIXEL_CELL_PX;
  const padX = 7;
  const padY = 5;
  const boxW = iconW + padX * 2;
  const boxH = iconH + padY * 2;
  const tailH = 5;

  const g = new Graphics();

  // Crisp dark glass pixel bubble frame
  g.roundRect(-boxW / 2, -boxH - tailH, boxW, boxH, 5)
    .fill({ color: 0x0b1120, alpha: 0.94 })
    .stroke({ color: spec.accentColor, width: 1.5, alpha: 0.95 });

  // Pointer tail toward character head
  g.poly([-4, -tailH, 4, -tailH, 0, 0]).fill({ color: 0x0b1120, alpha: 0.94 });
  g.moveTo(-4, -tailH)
    .lineTo(0, 0)
    .lineTo(4, -tailH)
    .stroke({ color: spec.accentColor, width: 1.3, alpha: 0.95 });

  // Draw procedural pixel icon centered inside bubble
  const startX = -iconW / 2;
  const startY = -tailH - boxH + padY;
  for (let row = 0; row < gridRows; row += 1) {
    const line = spec.bitmap[row];
    if (line === undefined) continue;
    for (let col = 0; col < line.length; col += 1) {
      const ch = line[col];
      if (ch === undefined || ch === '.') continue;
      const color = spec.palette[ch];
      if (color === undefined) continue;
      g.rect(
        startX + col * PIXEL_CELL_PX,
        startY + row * PIXEL_CELL_PX,
        PIXEL_CELL_PX,
        PIXEL_CELL_PX,
      ).fill({ color });
    }
  }

  bubble.addChild(g);
  return bubble;
}

/**
 * Top-most PixiJS layer rendering crisp 16-bit Procedural Pixel Art Quick Emotes
 * above local or remote characters with Pop-in, gentle float, and auto-cleanup.
 */
export class EmoteBubbleLayer {
  public readonly container: Container;
  private readonly activeByEntityId = new Map<string, ActiveEmoteBubble>();

  public constructor() {
    this.container = new Container();
    this.container.eventMode = 'none';
    this.container.sortableChildren = true;
  }

  public showEmote(entityId: string, emote: OfficeEmoteKey): void {
    this.clearEmote(entityId);

    const bubble = drawPixelEmoteGraphics(emote);
    this.container.addChild(bubble);
    this.activeByEntityId.set(entityId, {
      entityId,
      container: bubble,
      ageSec: 0,
      durationSec: EMOTE_DURATION_SEC,
    });
  }

  public clearEmote(entityId: string): void {
    const existing = this.activeByEntityId.get(entityId);
    if (existing === undefined) {
      return;
    }
    this.activeByEntityId.delete(entityId);
    existing.container.removeFromParent();
    existing.container.destroy({ children: true, texture: false, textureSource: false });
  }

  public clearAll(): void {
    for (const entityId of Array.from(this.activeByEntityId.keys())) {
      this.clearEmote(entityId);
    }
  }

  public tick(
    deltaSec: number,
    resolveHeadWorldPos: (entityId: string) => { readonly x: number; readonly y: number } | null,
  ): void {
    for (const [entityId, entry] of Array.from(this.activeByEntityId.entries())) {
      entry.ageSec += deltaSec;
      if (entry.ageSec >= entry.durationSec) {
        this.clearEmote(entityId);
        continue;
      }

      const anchor = resolveHeadWorldPos(entityId);
      if (anchor === null) {
        this.clearEmote(entityId);
        continue;
      }

      let offsetY = 0;
      if (entry.ageSec < POP_IN_SEC) {
        const p = entry.ageSec / POP_IN_SEC;
        // Elastic pop overshoot: 0.5 -> 1.12 -> 1.0
        const overshoot = p < 0.7 ? 0.5 + (p / 0.7) * 0.62 : 1.12 - ((p - 0.7) / 0.3) * 0.12;
        entry.container.alpha = Math.min(1, p * 1.4);
        entry.container.scale.set(overshoot);
      } else if (entry.ageSec > entry.durationSec - FADE_OUT_SEC) {
        const fadeP = (entry.ageSec - (entry.durationSec - FADE_OUT_SEC)) / FADE_OUT_SEC;
        entry.container.alpha = Math.max(0, 1 - fadeP);
        entry.container.scale.set(1);
        offsetY = -10 * fadeP;
      } else {
        entry.container.alpha = 1;
        entry.container.scale.set(1);
        offsetY = Math.sin(entry.ageSec * 6.5) * 2.2;
      }

      entry.container.position.set(anchor.x, anchor.y - HEAD_OFFSET_Y + offsetY);
      entry.container.zIndex = Math.round(anchor.y + 1500);
    }
  }

  public destroy(): void {
    this.clearAll();
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }
}
