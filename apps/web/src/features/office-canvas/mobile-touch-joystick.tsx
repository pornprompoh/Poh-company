import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';

export const JOYSTICK_OUTER_RADIUS_PX = 52;
export const JOYSTICK_KNOB_RADIUS_PX = 22;
export const JOYSTICK_DEADZONE_PX = 8;
export const JOYSTICK_ACTIVATION_DRAG_PX = 10;

export interface FloatingJoystickVisualState {
  readonly visible: boolean;
  readonly originX: number;
  readonly originY: number;
  readonly knobOffsetX: number;
  readonly knobOffsetY: number;
  readonly magnitude: number;
}

export interface ComputedJoystickVector {
  readonly knobOffsetX: number;
  readonly knobOffsetY: number;
  readonly analogX: number;
  readonly analogY: number;
  readonly magnitude: number;
}

export const HIDDEN_JOYSTICK_STATE: FloatingJoystickVisualState = {
  visible: false,
  originX: 0,
  originY: 0,
  knobOffsetX: 0,
  knobOffsetY: 0,
  magnitude: 0,
};

/**
 * Converts a raw pixel drag offset `(dx, dy)` from the touch origin into clamped knob
 * coordinates and a normalized 360-degree analog vector `[-1, 1]` respecting the deadzone.
 */
export function computeJoystickVector(dx: number, dy: number): ComputedJoystickVector {
  const rawDist = Math.hypot(dx, dy);
  if (rawDist < 0.0001) {
    return { knobOffsetX: 0, knobOffsetY: 0, analogX: 0, analogY: 0, magnitude: 0 };
  }

  const clampedDist = Math.min(rawDist, JOYSTICK_OUTER_RADIUS_PX);
  const nx = dx / rawDist;
  const ny = dy / rawDist;
  const knobOffsetX = nx * clampedDist;
  const knobOffsetY = ny * clampedDist;

  if (rawDist <= JOYSTICK_DEADZONE_PX) {
    return { knobOffsetX, knobOffsetY, analogX: 0, analogY: 0, magnitude: 0 };
  }

  const effectiveRange = Math.max(1, JOYSTICK_OUTER_RADIUS_PX - JOYSTICK_DEADZONE_PX);
  const magnitude = Math.min(1, Math.max(0, (clampedDist - JOYSTICK_DEADZONE_PX) / effectiveRange));

  return {
    knobOffsetX,
    knobOffsetY,
    analogX: nx * magnitude,
    analogY: ny * magnitude,
    magnitude,
  };
}

export interface MobileTouchJoystickProps {
  readonly state: FloatingJoystickVisualState;
  readonly accent?: 'emerald' | 'sky';
}

/**
 * Floating Dynamic Virtual Joystick overlay for touch devices.
 * Completely hidden (`null`) when idle; spawns dynamically under the user's touch origin
 * while actively dragging to walk in Control Mode, and vanishes immediately on release.
 */
export function MobileTouchJoystick({ state, accent = 'emerald' }: MobileTouchJoystickProps) {
  if (!state.visible) {
    return null;
  }

  const outerSize = JOYSTICK_OUTER_RADIUS_PX * 2;
  const knobSize = JOYSTICK_KNOB_RADIUS_PX * 2;
  const activeRingClass =
    accent === 'sky'
      ? 'border-sky-400/35 shadow-[0_0_24px_rgba(56,189,248,0.18)]'
      : 'border-emerald-400/35 shadow-[0_0_24px_rgba(52,211,153,0.18)]';
  const activeKnobClass =
    accent === 'sky'
      ? 'border-sky-200/70 bg-sky-300/35'
      : 'border-emerald-200/70 bg-emerald-300/35';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none"
    >
      {/* Dynamic Base Ring positioned directly at touch origin */}
      <div
        className={`absolute flex items-center justify-center rounded-full border bg-zinc-950/45 backdrop-blur-[2px] ${activeRingClass}`}
        style={{
          width: `${outerSize}px`,
          height: `${outerSize}px`,
          left: `${state.originX - JOYSTICK_OUTER_RADIUS_PX}px`,
          top: `${state.originY - JOYSTICK_OUTER_RADIUS_PX}px`,
        }}
      >
        {/* Subtle 4-way directional chevrons */}
        <ChevronUp className="absolute top-1.5 h-3 w-3 text-white/25" />
        <ChevronDown className="absolute bottom-1.5 h-3 w-3 text-white/25" />
        <ChevronLeft className="absolute left-1.5 h-3 w-3 text-white/25" />
        <ChevronRight className="absolute right-1.5 h-3 w-3 text-white/25" />

        {/* Subtle inner deadzone ring */}
        <div
          className="rounded-full border border-white/10"
          style={{
            width: `${JOYSTICK_DEADZONE_PX * 2.4}px`,
            height: `${JOYSTICK_DEADZONE_PX * 2.4}px`,
          }}
        />

        {/* Analog Thumb Knob */}
        <div
          className={`absolute rounded-full border shadow-lg transition-[background-color,border-color] duration-75 ${
            state.magnitude > 0.05 ? activeKnobClass : 'border-white/45 bg-white/25'
          }`}
          style={{
            width: `${knobSize}px`,
            height: `${knobSize}px`,
            transform: `translate3d(${state.knobOffsetX}px, ${state.knobOffsetY}px, 0)`,
          }}
        />
      </div>
    </div>
  );
}
