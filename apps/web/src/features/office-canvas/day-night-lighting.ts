import { Container, Graphics } from 'pixi.js';
import { gridToIso } from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  type OfficeFloorplan,
} from '@/features/office-canvas/office-floorplan';

export type LightingMode = 'auto' | 'day' | 'night';
export type ResolvedLightingPeriod = 'day' | 'afternoon' | 'night';

export const LIGHTING_MODE_STORAGE_KEY = 'poh-company:office-lighting';

interface LightingPreset {
  readonly tintR: number;
  readonly tintG: number;
  readonly tintB: number;
  readonly tintAlpha: number;
  readonly windowBeamAlpha: number;
  readonly windowBeamColor: number;
  readonly nightIntensity: number;
}

const LIGHTING_PRESETS: Readonly<Record<ResolvedLightingPeriod, LightingPreset>> = {
  day: {
    tintR: 224,
    tintG: 242,
    tintB: 254,
    tintAlpha: 0.0,
    windowBeamAlpha: 0.085,
    windowBeamColor: 0xe0f2fe,
    nightIntensity: 0,
  },
  afternoon: {
    tintR: 251,
    tintG: 146,
    tintB: 60,
    tintAlpha: 0.11,
    windowBeamAlpha: 0.12,
    windowBeamColor: 0xfdba74,
    nightIntensity: 0.35,
  },
  night: {
    tintR: 12,
    tintG: 20,
    tintB: 56,
    tintAlpha: 0.34,
    windowBeamAlpha: 0.03,
    windowBeamColor: 0x60a5fa,
    nightIntensity: 1.0,
  },
};

const CLOCK_POLL_INTERVAL_SEC = 60;
const TRANSITION_RATE = 7.5; // Smooth ~450ms settle

export function isValidLightingMode(value: unknown): value is LightingMode {
  return value === 'auto' || value === 'day' || value === 'night';
}

export function getStoredLightingMode(): LightingMode {
  if (typeof window === 'undefined') {
    return 'auto';
  }
  try {
    const raw = window.localStorage.getItem(LIGHTING_MODE_STORAGE_KEY);
    if (isValidLightingMode(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted modes.
  }
  return 'auto';
}

export function setStoredLightingMode(mode: LightingMode): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(LIGHTING_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function resolveLightingPeriod(
  mode: LightingMode,
  now: Date = new Date(),
): ResolvedLightingPeriod {
  if (mode === 'day') {
    return 'day';
  }
  if (mode === 'night') {
    return 'night';
  }
  const hour = now.getHours();
  if (hour >= 6 && hour < 16) {
    return 'day';
  }
  if (hour >= 16 && hour < 19) {
    return 'afternoon';
  }
  return 'night';
}

function rgbToHex(r: number, g: number, b: number): number {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  return (cr << 16) | (cg << 8) | cb;
}

/**
 * Procedural Real-Time Day / Afternoon / Night Lighting Overlay.
 * Placed below `ambientFxLayer`, `overlayLabelLayer`, and `speechBubbleLayer`
 * so night atmosphere deepens the room while keeping monitor glows, server LEDs,
 * labels, and speech bubbles crisp and bright.
 */
export class DayNightLighting {
  public readonly container: Container;

  private readonly floorplan: OfficeFloorplan;
  private readonly tintGraphics: Graphics;
  private readonly beamGraphics: Graphics;

  private mode: LightingMode;
  private targetPeriod: ResolvedLightingPeriod;
  private clockCheckAccumulatorSec = 0;

  // Smoothly interpolated live parameters
  private curR: number;
  private curG: number;
  private curB: number;
  private curAlpha: number;
  private curBeamAlpha: number;
  private curNightIntensity: number;
  private dirty = true;

  public constructor(
    floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
    initialMode: LightingMode = 'auto',
  ) {
    this.floorplan = floorplan;
    this.mode = initialMode;
    this.targetPeriod = resolveLightingPeriod(initialMode);

    const initialPreset = LIGHTING_PRESETS[this.targetPeriod];
    this.curR = initialPreset.tintR;
    this.curG = initialPreset.tintG;
    this.curB = initialPreset.tintB;
    this.curAlpha = initialPreset.tintAlpha;
    this.curBeamAlpha = initialPreset.windowBeamAlpha;
    this.curNightIntensity = initialPreset.nightIntensity;

    this.container = new Container();
    this.container.eventMode = 'none';

    this.tintGraphics = new Graphics();
    this.beamGraphics = new Graphics();
    this.container.addChild(this.tintGraphics, this.beamGraphics);

    this.redraw();
  }

  public setMode(mode: LightingMode): void {
    this.mode = mode;
    this.targetPeriod = resolveLightingPeriod(mode);
    this.clockCheckAccumulatorSec = 0;
    this.dirty = true;
  }

  public getMode(): LightingMode {
    return this.mode;
  }

  public getResolvedPeriod(): ResolvedLightingPeriod {
    return this.targetPeriod;
  }

  public getNightIntensity(): number {
    return this.curNightIntensity;
  }

  public tick(deltaSec: number): void {
    if (this.mode === 'auto') {
      this.clockCheckAccumulatorSec += deltaSec;
      if (this.clockCheckAccumulatorSec >= CLOCK_POLL_INTERVAL_SEC) {
        this.clockCheckAccumulatorSec = 0;
        const nextPeriod = resolveLightingPeriod('auto');
        if (nextPeriod !== this.targetPeriod) {
          this.targetPeriod = nextPeriod;
          this.dirty = true;
        }
      }
    }

    const target = LIGHTING_PRESETS[this.targetPeriod];
    const alphaDelta = Math.abs(target.tintAlpha - this.curAlpha);
    const beamDelta = Math.abs(target.windowBeamAlpha - this.curBeamAlpha);
    const nightDelta = Math.abs(target.nightIntensity - this.curNightIntensity);
    const colorDelta =
      Math.abs(target.tintR - this.curR) +
      Math.abs(target.tintG - this.curG) +
      Math.abs(target.tintB - this.curB);

    if (!this.dirty && alphaDelta < 0.001 && beamDelta < 0.001 && nightDelta < 0.002 && colorDelta < 0.5) {
      return;
    }

    const factor = 1 - Math.exp(-TRANSITION_RATE * deltaSec);
    this.curR += (target.tintR - this.curR) * factor;
    this.curG += (target.tintG - this.curG) * factor;
    this.curB += (target.tintB - this.curB) * factor;
    this.curAlpha += (target.tintAlpha - this.curAlpha) * factor;
    this.curBeamAlpha += (target.windowBeamAlpha - this.curBeamAlpha) * factor;
    this.curNightIntensity += (target.nightIntensity - this.curNightIntensity) * factor;

    if (alphaDelta < 0.002 && beamDelta < 0.002 && nightDelta < 0.004 && colorDelta < 1) {
      this.curR = target.tintR;
      this.curG = target.tintG;
      this.curB = target.tintB;
      this.curAlpha = target.tintAlpha;
      this.curBeamAlpha = target.windowBeamAlpha;
      this.curNightIntensity = target.nightIntensity;
      this.dirty = false;
    }

    this.redraw();
  }

  public destroy(): void {
    this.container.removeFromParent();
    this.container.destroy({ children: true, texture: false, textureSource: false });
  }

  private redraw(): void {
    const { minX, maxX, minY, maxY } = this.floorplan.bounds;
    const top = gridToIso(minX, minY);
    const right = gridToIso(maxX + 1, minY);
    const bottom = gridToIso(maxX + 1, maxY + 1);
    const left = gridToIso(minX, maxY + 1);

    // 1. Isometric room-hugging tint polygon (extends slightly upward over back walls)
    this.tintGraphics.clear();
    if (this.curAlpha > 0.003) {
      const wallLift = 92;
      const tintHex = rgbToHex(this.curR, this.curG, this.curB);
      this.tintGraphics
        .poly([
          top.x,
          top.y - wallLift,
          right.x,
          right.y - wallLift,
          right.x,
          right.y + 18,
          bottom.x,
          bottom.y + 18,
          left.x,
          left.y + 18,
          left.x,
          left.y - wallLift,
        ])
        .fill({ color: tintHex, alpha: this.curAlpha });
    }

    // 2. Soft diagonal sunlight / moonlight beams slanting from upper-left studio windows
    this.beamGraphics.clear();
    if (this.curBeamAlpha > 0.004) {
      const beamColor = LIGHTING_PRESETS[this.targetPeriod].windowBeamColor;
      const beamSpecs: readonly [number, number][] = [
        [0.4, 2.2],
        [4.2, 6.0],
      ];

      for (const [gyStart, gyEnd] of beamSpecs) {
        const w1 = gridToIso(minX, gyStart);
        const w2 = gridToIso(minX, gyEnd);
        const f2 = gridToIso(minX + 3.2, gyEnd + 0.6);
        const f1 = gridToIso(minX + 3.2, gyStart + 0.6);

        this.beamGraphics
          .poly([w1.x, w1.y - 44, w2.x, w2.y - 44, f2.x, f2.y, f1.x, f1.y])
          .fill({ color: beamColor, alpha: this.curBeamAlpha });
      }
    }
  }
}
