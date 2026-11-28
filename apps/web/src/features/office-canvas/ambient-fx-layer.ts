import { Container, Graphics } from 'pixi.js';
import {
  gridToIso,
  type IsoPoint,
  type WorldScreenBounds,
} from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  type OfficeFloorplan,
} from '@/features/office-canvas/office-floorplan';
import {
  DEFAULT_OFFICE_THEME_ID,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';

interface ServerLedPoint {
  readonly x: number;
  readonly y: number;
  readonly colorIndex: number;
  readonly speedHz: number;
  readonly phase: number;
}

interface SteamParticle {
  readonly originX: number;
  readonly originY: number;
  x: number;
  y: number;
  vy: number;
  swayPhase: number;
  ageSec: number;
  maxAgeSec: number;
  sizePx: number;
}

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  swayFreq: number;
  swayPhase: number;
  color: number;
  widthPx: number;
  heightPx: number;
  ageSec: number;
  durationSec: number;
}

const CONFETTI_COLORS: readonly number[] = [
  0x34d399, // emerald
  0x38bdf8, // sky
  0xfbbf24, // amber
  0xf472b6, // pink
  0xa78bfa, // violet
  0x22d3ee, // cyan
];

const SERVER_LED_PALETTES: Readonly<Record<string, readonly number[]>> = {
  'software-house': [0x22c55e, 0x38bdf8, 0xf59e0b],
  'cyberpunk-lab': [0x22d3ee, 0xe879f9, 0xa3e635],
  'cozy-loft': [0xfbbf24, 0xf59e0b, 0xfde68a],
};

const MONITOR_GLOW_PALETTES: Readonly<Record<string, number>> = {
  'software-house': 0x38bdf8,
  'cyberpunk-lab': 0x22d3ee,
  'cozy-loft': 0xfbbf24,
};

const WALL_SIGN_GLOW_PALETTES: Readonly<Record<string, number>> = {
  'software-house': 0x38bdf8,
  'cyberpunk-lab': 0xe879f9,
  'cozy-loft': 0xf59e0b,
};

/**
 * Procedural Pixel-Art Ambient Micro-Animations & Celebration VFX Layer (Zero External Assets):
 * 1. Blinking pixel LEDs on DevOps server racks
 * 2. Gentle pixel steam drifting upward from the coffee station
 * 3. Soft pulsing monitor glow on actively working desks (+ subtle wall sign glow at night)
 * 4. Task-done Pixel Confetti burst across the office floor
 */
export class AmbientFxLayer {
  public readonly container: Container;

  private readonly floorplan: OfficeFloorplan;
  private readonly graphics: Graphics;
  private readonly serverLeds: ServerLedPoint[] = [];
  private readonly steamParticles: SteamParticle[] = [];
  private readonly confettiParticles: ConfettiParticle[] = [];
  private readonly wallSignPoint: IsoPoint;

  private activeThemeId: OfficeThemeId;
  private elapsedSec = 0;
  private nightIntensity = 0;

  public constructor(
    floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
    themeId: OfficeThemeId = DEFAULT_OFFICE_THEME_ID,
  ) {
    this.floorplan = floorplan;
    this.activeThemeId = themeId;

    this.container = new Container();
    this.container.eventMode = 'none';

    this.graphics = new Graphics();
    this.container.addChild(this.graphics);

    const signIso = gridToIso(
      this.floorplan.wallSignPlacement.gx,
      this.floorplan.wallSignPlacement.gy,
    );
    this.wallSignPoint = { x: signIso.x, y: signIso.y - 42 };

    this.initializePropAnchors();
  }

  public setTheme(themeId: OfficeThemeId): void {
    this.activeThemeId = themeId;
  }

  public setNightIntensity(intensity: number): void {
    this.nightIntensity = Math.max(0, Math.min(1, intensity));
  }

  public triggerCelebration(worldBounds: WorldScreenBounds | null): void {
    const minX = worldBounds !== null ? worldBounds.minX + worldBounds.width * 0.16 : -260;
    const width = worldBounds !== null ? worldBounds.width * 0.68 : 520;
    const baseY = worldBounds !== null ? worldBounds.minY + worldBounds.height * 0.28 : -80;

    const count = 52;
    for (let i = 0; i < count; i += 1) {
      const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? 0x34d399;
      this.confettiParticles.push({
        x: minX + Math.random() * width,
        y: baseY + Math.random() * 110,
        vx: (Math.random() - 0.5) * 90,
        vy: -(85 + Math.random() * 110),
        gravity: 210 + Math.random() * 80,
        swayFreq: 5 + Math.random() * 6,
        swayPhase: Math.random() * Math.PI * 2,
        color,
        widthPx: Math.random() > 0.45 ? 4 : 3,
        heightPx: Math.random() > 0.5 ? 3 : 2,
        ageSec: 0,
        durationSec: 2.1 + Math.random() * 0.5,
      });
    }
  }

  public tick(deltaSec: number, workingDeskPoints: readonly IsoPoint[]): void {
    this.elapsedSec += deltaSec;
    this.graphics.clear();

    const nightBoost = 1 + this.nightIntensity * 0.65;
    this.drawWallSignGlow();
    this.drawWorkingMonitorGlows(workingDeskPoints, nightBoost);
    this.drawServerLeds(nightBoost);
    this.updateAndDrawCoffeeSteam(deltaSec);
    this.updateAndDrawConfetti(deltaSec);
  }

  public destroy(): void {
    this.confettiParticles.length = 0;
    this.steamParticles.length = 0;
    this.serverLeds.length = 0;
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }

  private initializePropAnchors(): void {
    let ledCounter = 0;

    for (const prop of this.floorplan.props) {
      const iso = gridToIso(prop.gx + 0.5, prop.gy + 0.5);
      const baseX = iso.x + (prop.offsetX ?? 0);
      const baseY = iso.y + (prop.offsetY ?? 0);

      if (prop.prop === 'serverRack') {
        // 6 tiny pixel LED indicators arrayed down the isometric server rack front face
        const offsets: readonly [number, number][] = [
          [-7, -34],
          [-2, -32],
          [-7, -25],
          [-2, -23],
          [-7, -16],
          [-2, -14],
        ];
        for (const [ox, oy] of offsets) {
          this.serverLeds.push({
            x: baseX + ox,
            y: baseY + oy,
            colorIndex: ledCounter % 3,
            speedHz: 1.4 + ((ledCounter * 37) % 10) * 0.22,
            phase: ledCounter * 1.13,
          });
          ledCounter += 1;
        }
      } else if (prop.prop === 'coffeeStation') {
        // 5 gentle rising pixel steam particles per coffee station
        for (let i = 0; i < 5; i += 1) {
          const maxAge = 1.6 + (i % 3) * 0.35;
          this.steamParticles.push({
            originX: baseX - 2 + (i - 2) * 2.5,
            originY: baseY - 26,
            x: baseX,
            y: baseY - 26,
            vy: 11 + (i % 3) * 2.5,
            swayPhase: i * 1.4,
            ageSec: (i / 5) * maxAge,
            maxAgeSec: maxAge,
            sizePx: i % 2 === 0 ? 3 : 2,
          });
        }
      }
    }
  }

  private drawWallSignGlow(): void {
    if (this.nightIntensity < 0.05) {
      return;
    }
    const signColor = WALL_SIGN_GLOW_PALETTES[this.activeThemeId] ?? 0x38bdf8;
    const pulse = 0.85 + 0.15 * Math.sin(this.elapsedSec * 2.1);
    const alpha = this.nightIntensity * 0.16 * pulse;

    this.graphics
      .ellipse(this.wallSignPoint.x, this.wallSignPoint.y, 76, 22)
      .fill({ color: signColor, alpha });
    this.graphics
      .ellipse(this.wallSignPoint.x, this.wallSignPoint.y, 44, 12)
      .fill({ color: signColor, alpha: alpha * 1.25 });
  }

  private drawWorkingMonitorGlows(points: readonly IsoPoint[], nightBoost: number): void {
    if (points.length === 0) {
      return;
    }

    const glowColor = MONITOR_GLOW_PALETTES[this.activeThemeId] ?? 0x38bdf8;
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 4.2);
    const outerAlpha = Math.min(0.28, (0.08 + pulse * 0.05) * nightBoost);
    const innerAlpha = Math.min(0.45, (0.14 + pulse * 0.09) * nightBoost);

    for (const pt of points) {
      const gx = pt.x;
      const gy = pt.y - 16;
      this.graphics.ellipse(gx, gy, 24 + pulse * 4, 13 + pulse * 2).fill({
        color: glowColor,
        alpha: outerAlpha,
      });
      this.graphics.ellipse(gx, gy, 11, 6).fill({
        color: glowColor,
        alpha: innerAlpha,
      });
    }
  }

  private drawServerLeds(nightBoost: number): void {
    const palette = SERVER_LED_PALETTES[this.activeThemeId] ?? SERVER_LED_PALETTES['software-house']!;
    const themeAttenuation = this.activeThemeId === 'cozy-loft' ? 0.45 : 1;

    for (const led of this.serverLeds) {
      const wave = Math.sin(this.elapsedSec * Math.PI * 2 * led.speedHz + led.phase);
      const isLit = wave > -0.15;
      if (!isLit) {
        continue;
      }

      const color = palette[led.colorIndex % palette.length] ?? 0x22c55e;
      const brightness = Math.min(1, (0.55 + 0.45 * Math.max(0, wave)) * nightBoost * themeAttenuation);

      // Subtle night bloom halo around lit LED
      if (this.nightIntensity > 0.2) {
        this.graphics
          .circle(led.x + 1, led.y + 1, 3.2)
          .fill({ color, alpha: 0.22 * this.nightIntensity * themeAttenuation });
      }
      this.graphics.rect(led.x, led.y, 2, 2).fill({ color, alpha: brightness });
    }
  }

  private updateAndDrawCoffeeSteam(deltaSec: number): void {
    for (const p of this.steamParticles) {
      p.ageSec += deltaSec;
      if (p.ageSec >= p.maxAgeSec) {
        p.ageSec = p.ageSec % p.maxAgeSec;
      }

      const progress = p.ageSec / p.maxAgeSec;
      const rise = progress * p.vy * p.maxAgeSec;
      const sway = Math.sin(this.elapsedSec * 2.4 + p.swayPhase) * (2.2 + progress * 2.5);
      p.x = Math.round(p.originX + sway);
      p.y = Math.round(p.originY - rise);

      // Smooth fade-in then fade-out
      const alpha =
        progress < 0.2
          ? (progress / 0.2) * 0.36
          : (1 - (progress - 0.2) / 0.8) * 0.36;

      if (alpha > 0.02) {
        this.graphics.rect(p.x, p.y, p.sizePx, p.sizePx).fill({
          color: 0xf1f5f9,
          alpha,
        });
      }
    }
  }

  private updateAndDrawConfetti(deltaSec: number): void {
    for (let i = this.confettiParticles.length - 1; i >= 0; i -= 1) {
      const p = this.confettiParticles[i];
      if (p === undefined) {
        continue;
      }

      p.ageSec += deltaSec;
      if (p.ageSec >= p.durationSec) {
        this.confettiParticles.splice(i, 1);
        continue;
      }

      p.vy += p.gravity * deltaSec;
      p.vy = Math.min(p.vy, 115); // Gentle paper terminal velocity
      const flutter = Math.sin(p.ageSec * p.swayFreq + p.swayPhase) * 28;
      p.x += (p.vx + flutter) * deltaSec;
      p.y += p.vy * deltaSec;
      p.vx *= 0.985;

      const fadeStart = p.durationSec * 0.65;
      const alpha =
        p.ageSec > fadeStart
          ? Math.max(0, 1 - (p.ageSec - fadeStart) / (p.durationSec - fadeStart))
          : 0.95;

      this.graphics
        .rect(Math.round(p.x), Math.round(p.y), p.widthPx, p.heightPx)
        .fill({ color: p.color, alpha });
    }
  }
}
