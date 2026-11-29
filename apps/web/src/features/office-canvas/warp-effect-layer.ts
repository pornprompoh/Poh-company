import { Container, Graphics } from 'pixi.js';
import type { OfficeThemeId } from '@/features/office-canvas/office-theme-registry';

interface WarpThemeColors {
  readonly primary: number;
  readonly core: number;
  readonly sparkle: number;
}

interface WarpSparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  ageSec: number;
  maxAgeSec: number;
  color: number;
}

interface ActiveWarpAnimation {
  readonly mode: 'in' | 'out';
  readonly worldX: number;
  readonly worldY: number;
  readonly colors: WarpThemeColors;
  readonly durationSec: number;
  readonly onProgress?: (progress: number) => void;
  readonly resolve: () => void;
  ageSec: number;
  spawnAccumulator: number;
}

const WARP_IN_DURATION_SEC = 0.65;
const WARP_OUT_DURATION_SEC = 0.6;
const BEAM_HEIGHT_PX = 210;

const WARP_THEME_PALETTE: Readonly<Record<OfficeThemeId, WarpThemeColors>> = {
  'software-house': {
    primary: 0x38bdf8,
    core: 0xe0f2fe,
    sparkle: 0x7dd3fc,
  },
  'cyberpunk-lab': {
    primary: 0xe879f9,
    core: 0x22d3ee,
    sparkle: 0xf0abfc,
  },
  'cozy-loft': {
    primary: 0xfbbf24,
    core: 0xfef3c7,
    sparkle: 0xfde68a,
  },
};

function resolveWarpColors(themeId: OfficeThemeId): WarpThemeColors {
  return WARP_THEME_PALETTE[themeId] ?? WARP_THEME_PALETTE['software-house'];
}

/**
 * Self-contained PixiJS procedural Pixel-Art Teleport VFX layer.
 * Renders a crisp stepped vertical light beam, expanding/contracting isometric
 * ground ring, and floating pixel sparkles for Visitor Warp-In and Warp-Out.
 */
export class WarpEffectLayer {
  public readonly container: Container;
  private readonly beamGraphics: Graphics;
  private readonly particleGraphics: Graphics;
  private activeWarp: ActiveWarpAnimation | null = null;
  private readonly sparkles: WarpSparkle[] = [];

  public constructor() {
    this.container = new Container();
    this.container.eventMode = 'none';

    this.beamGraphics = new Graphics();
    this.particleGraphics = new Graphics();
    this.container.addChild(this.beamGraphics, this.particleGraphics);
  }

  public playWarpIn(
    worldX: number,
    worldY: number,
    themeId: OfficeThemeId,
    onProgress?: (progress: number) => void,
  ): Promise<void> {
    return this.startWarp('in', worldX, worldY, themeId, WARP_IN_DURATION_SEC, onProgress);
  }

  public playWarpOut(
    worldX: number,
    worldY: number,
    themeId: OfficeThemeId,
    onProgress?: (progress: number) => void,
  ): Promise<void> {
    return this.startWarp('out', worldX, worldY, themeId, WARP_OUT_DURATION_SEC, onProgress);
  }

  public isAnimating(): boolean {
    return this.activeWarp !== null;
  }

  public tick(deltaSec: number): void {
    this.beamGraphics.clear();
    this.particleGraphics.clear();

    if (this.activeWarp !== null) {
      const anim = this.activeWarp;
      anim.ageSec += deltaSec;
      const rawProgress = Math.min(1, anim.ageSec / anim.durationSec);
      anim.onProgress?.(rawProgress);

      this.drawBeamAndRing(anim, rawProgress);

      // Emit pixel sparkles throughout active warp
      anim.spawnAccumulator += deltaSec;
      const emitInterval = 0.028;
      while (anim.spawnAccumulator >= emitInterval && rawProgress < 0.92) {
        anim.spawnAccumulator -= emitInterval;
        this.spawnSparkle(anim, rawProgress);
      }

      if (rawProgress >= 1) {
        const done = anim.resolve;
        this.activeWarp = null;
        this.beamGraphics.clear();
        done();
      }
    }

    // Update & render lingering pixel sparkles
    for (let i = this.sparkles.length - 1; i >= 0; i -= 1) {
      const p = this.sparkles[i];
      if (p === undefined) {
        continue;
      }
      p.ageSec += deltaSec;
      if (p.ageSec >= p.maxAgeSec) {
        this.sparkles.splice(i, 1);
        continue;
      }
      p.x += p.vx * deltaSec;
      p.y += p.vy * deltaSec;
      const lifeRatio = 1 - p.ageSec / p.maxAgeSec;
      const px = Math.round(p.x / 2) * 2;
      const py = Math.round(p.y / 2) * 2;
      this.particleGraphics
        .rect(px - p.size / 2, py - p.size / 2, p.size, p.size)
        .fill({ color: p.color, alpha: Math.min(1, lifeRatio * 1.15) });
    }
  }

  public clear(): void {
    if (this.activeWarp !== null) {
      const resolvePrev = this.activeWarp.resolve;
      this.activeWarp = null;
      resolvePrev();
    }
    this.sparkles.length = 0;
    this.beamGraphics.clear();
    this.particleGraphics.clear();
  }

  public destroy(): void {
    this.clear();
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }

  private startWarp(
    mode: 'in' | 'out',
    worldX: number,
    worldY: number,
    themeId: OfficeThemeId,
    durationSec: number,
    onProgress?: (progress: number) => void,
  ): Promise<void> {
    if (this.activeWarp !== null) {
      const prevResolve = this.activeWarp.resolve;
      this.activeWarp = null;
      prevResolve();
    }

    const colors = resolveWarpColors(themeId);
    // Initial burst of crisp pixel sparkles
    for (let i = 0; i < 8; i += 1) {
      const angle = (Math.PI * 2 * i) / 8;
      this.sparkles.push({
        x: worldX + Math.cos(angle) * 10,
        y: worldY - 8 + Math.sin(angle) * 5,
        vx: Math.cos(angle) * (mode === 'in' ? 28 : -16),
        vy: mode === 'in' ? -40 - (i % 3) * 18 : -85 - (i % 3) * 22,
        size: i % 2 === 0 ? 4 : 2,
        ageSec: 0,
        maxAgeSec: 0.36 + (i % 3) * 0.08,
        color: i % 2 === 0 ? colors.core : colors.sparkle,
      });
    }

    return new Promise<void>((resolve) => {
      this.activeWarp = {
        mode,
        worldX,
        worldY,
        colors,
        durationSec,
        ...(onProgress !== undefined ? { onProgress } : {}),
        resolve,
        ageSec: 0,
        spawnAccumulator: 0,
      };
    });
  }

  private drawBeamAndRing(anim: ActiveWarpAnimation, p: number): void {
    const { worldX, worldY, colors, mode } = anim;

    // Intensity envelope: fast peak then crisp taper
    const envelope =
      mode === 'in'
        ? p < 0.25
          ? p / 0.25
          : Math.max(0, 1 - (p - 0.25) / 0.75)
        : p < 0.35
          ? p / 0.35
          : Math.max(0, 1 - (p - 0.35) / 0.65);

    const beamHalfW =
      mode === 'in'
        ? Math.max(2, Math.round((18 * (1 - p * 0.72) + 2) / 2) * 2)
        : Math.max(2, Math.round((4 + Math.sin(p * Math.PI) * 16) / 2) * 2);

    const coreHalfW = Math.max(2, Math.round(beamHalfW * 0.45));
    const topY = worldY - BEAM_HEIGHT_PX;

    // Outer pixel beam column
    this.beamGraphics
      .rect(worldX - beamHalfW, topY, beamHalfW * 2, BEAM_HEIGHT_PX + 2)
      .fill({ color: colors.primary, alpha: 0.34 * envelope });

    // Bright inner core column
    this.beamGraphics
      .rect(worldX - coreHalfW, topY, coreHalfW * 2, BEAM_HEIGHT_PX + 2)
      .fill({ color: colors.core, alpha: 0.65 * envelope });

    // Horizontal scanline pixel notches moving along the beam
    const scanStep = 28;
    const scrollPx = Math.round((mode === 'in' ? p : -p) * 120);
    for (let y = topY + 12; y < worldY - 8; y += scanStep) {
      const sy = y + (scrollPx % scanStep);
      if (sy >= topY && sy <= worldY - 4) {
        this.beamGraphics
          .rect(worldX - beamHalfW - 4, sy, (beamHalfW + 4) * 2, 2)
          .fill({ color: colors.core, alpha: 0.48 * envelope });
      }
    }

    // Isometric ground ring (expands on Warp-In, contracts sharply on Warp-Out)
    const ringRadiusX = mode === 'in' ? 10 + p * 26 : 32 * (1 - p * 0.78);
    const ringRadiusY = ringRadiusX * 0.48;
    const ringAlpha = Math.max(0, (1 - Math.abs(p - 0.45) * 1.4) * 0.9);

    this.beamGraphics
      .ellipse(worldX, worldY + 2, ringRadiusX, ringRadiusY)
      .fill({ color: colors.primary, alpha: 0.16 * envelope })
      .stroke({ color: colors.primary, width: 2.2, alpha: Math.max(0.15, ringAlpha) });

    this.beamGraphics
      .ellipse(worldX, worldY + 2, Math.max(4, ringRadiusX * 0.6), Math.max(2, ringRadiusY * 0.6))
      .stroke({ color: colors.core, width: 1.4, alpha: Math.max(0.15, ringAlpha) });
  }

  private spawnSparkle(anim: ActiveWarpAnimation, progress: number): void {
    const spreadX = (Math.random() - 0.5) * 30;
    const startY =
      anim.mode === 'in'
        ? anim.worldY - 4 - Math.random() * 68
        : anim.worldY - 2 - Math.random() * 44;

    this.sparkles.push({
      x: anim.worldX + spreadX,
      y: startY,
      vx: anim.mode === 'in' ? spreadX * 0.9 : -spreadX * 0.55,
      vy: anim.mode === 'in' ? -24 - Math.random() * 45 : -95 - Math.random() * 75,
      size: Math.random() > 0.45 ? 4 : 2,
      ageSec: 0,
      maxAgeSec: 0.24 + (1 - progress * 0.4) * 0.22,
      color: Math.random() > 0.4 ? anim.colors.sparkle : anim.colors.core,
    });
  }
}
