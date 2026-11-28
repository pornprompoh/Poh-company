import { Container, Graphics } from 'pixi.js';
import type { FloorSurfaceKind } from '@/features/office-canvas/office-interaction';
import {
  DEFAULT_OFFICE_THEME_ID,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  sizePx: number;
  color: number;
  maxAlpha: number;
  ageSec: number;
  durationSec: number;
}

const MAX_DUST_PARTICLES = 90;

function resolveDustColor(surface: FloorSurfaceKind, themeId: OfficeThemeId): number {
  if (surface === 'wood') {
    return 0xd6b58c;
  }
  if (themeId === 'cyberpunk-lab') {
    return 0x67e8f9;
  }
  return 0xcbd5e1;
}

/**
 * Procedural Pixel Footstep Dust Layer (Zero External Assets).
 * Spawns small 2–3px dust puffs beneath walking feet and cleans them up automatically.
 */
export class FootstepDustLayer {
  public readonly container: Container;
  private readonly graphics: Graphics;
  private readonly particles: DustParticle[] = [];
  private activeThemeId: OfficeThemeId;

  public constructor(themeId: OfficeThemeId = DEFAULT_OFFICE_THEME_ID) {
    this.activeThemeId = themeId;
    this.container = new Container();
    this.container.eventMode = 'none';
    this.graphics = new Graphics();
    this.container.addChild(this.graphics);
  }

  public setTheme(themeId: OfficeThemeId): void {
    this.activeThemeId = themeId;
  }

  public spawnDust(
    worldX: number,
    worldY: number,
    surface: FloorSurfaceKind,
    subtle = false,
  ): void {
    const count = subtle ? 2 : 3;
    const color = resolveDustColor(surface, this.activeThemeId);
    const maxAlpha = subtle ? 0.24 : 0.42;

    for (let i = 0; i < count; i += 1) {
      if (this.particles.length >= MAX_DUST_PARTICLES) {
        this.particles.shift();
      }
      this.particles.push({
        x: worldX + (Math.random() - 0.5) * 10,
        y: worldY - 1 + (Math.random() - 0.5) * 4,
        vx: (Math.random() - 0.5) * 18,
        vy: -(8 + Math.random() * 12),
        sizePx: Math.random() > 0.45 ? 3 : 2,
        color,
        maxAlpha,
        ageSec: 0,
        durationSec: 0.28 + Math.random() * 0.1,
      });
    }
  }

  public tick(deltaSec: number): void {
    if (this.particles.length === 0) {
      this.graphics.clear();
      return;
    }

    this.graphics.clear();
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      if (p === undefined) {
        continue;
      }

      p.ageSec += deltaSec;
      if (p.ageSec >= p.durationSec) {
        this.particles.splice(i, 1);
        continue;
      }

      const progress = p.ageSec / p.durationSec;
      p.x += p.vx * deltaSec;
      p.y += p.vy * deltaSec;
      p.vx *= 0.92;
      p.vy *= 0.9;

      const alpha = p.maxAlpha * (1 - progress);
      if (alpha > 0.02) {
        this.graphics
          .rect(Math.round(p.x), Math.round(p.y), p.sizePx, p.sizePx)
          .fill({ color: p.color, alpha });
      }
    }
  }

  public destroy(): void {
    this.particles.length = 0;
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }
}
