import type { Agent, DeskPosition } from '@poh-company/shared';
import type {
  ControllableEntity,
  ControllableEntityKind,
} from '@/features/office-canvas/controllable-entity';
import { TILE_HEIGHT, TILE_WIDTH } from '@/features/office-canvas/isometric-math';
import {
  findWalkablePath,
  type OfficeWalkability,
} from '@/features/office-canvas/office-walkability';

export type ControlModeState =
  | 'inactive'
  | 'manual'
  | 'returning_for_work'
  | 'returning_manual';

export type SpeedBuffKind = 'coffee' | 'water';

export interface ActiveSpeedBuff {
  readonly kind: SpeedBuffKind;
  readonly label: string;
  readonly speedMultiplier: number;
  readonly durationMs: number;
  readonly expiresAtMs: number;
}

export interface ControlSessionSnapshot {
  readonly mode: ControlModeState;
  readonly entityKind: ControllableEntityKind | null;
  readonly displayName: string | null;
  readonly avatarSrc: string | null;
  readonly accentColorHex: string | null;
  readonly agent: Agent | null;
  readonly recallReason: string | null;
  readonly activeBuff: ActiveSpeedBuff | null;
  readonly nearbyInteractionLabel: string | null;
}

export interface StartControlOptions {
  readonly allowAutoRecall?: boolean;
  readonly allowEscExit?: boolean;
}

/**
 * Generic contract satisfied by any controllable entity (`AgentSprite` or `VisitorSprite`).
 */
export type ControllableAgentTarget = ControllableEntity;

export interface AgentPlayerControllerOptions {
  readonly resolveTarget: (entityId: string) => ControllableEntity | undefined;
  readonly getWalkability: () => OfficeWalkability;
  readonly onSessionChange?: (snapshot: ControlSessionSnapshot) => void;
  readonly onControlCompleted?: (entityId: string, reason: 'work' | 'manual') => void;
  readonly onFootstep?: (gridX: number, gridY: number) => void;
  readonly onInteractPressed?: () => void;
}

const MANUAL_WALK_SPEED_TILES_PER_SEC = 3.5;
const RETURN_FOR_WORK_SPEED_MULTIPLIER = 1.28;
const RETURN_MANUAL_SPEED_MULTIPLIER = 1.15;
const AT_DESK_THRESHOLD_TILES = 0.32;
const BASE_FOOTSTEP_STRIDE_TILES = 0.62;
const BUFFED_FOOTSTEP_STRIDE_TILES = 0.52;

const SPEED_BUFF_CONFIGS: Readonly<
  Record<SpeedBuffKind, { readonly label: string; readonly speedMultiplier: number; readonly durationMs: number }>
> = {
  coffee: { label: 'Caffeine Boost', speedMultiplier: 1.45, durationMs: 10_000 },
  water: { label: 'Refreshed', speedMultiplier: 1.25, durationMs: 8_000 },
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return target.closest('[contenteditable="true"]') !== null;
}

/**
 * Universal keyboard & click-to-move character controller.
 * Completely role-agnostic: binds to any AgentSprite via `agentId`,
 * handles screen-aligned isometric WASD/Arrows, collision sliding, BFS Click-to-Move,
 * temporary speed buffs, stride-based footstep callbacks, `[E]` interaction trigger,
 * and automatic return-to-desk when incoming work arrives.
 */
export class AgentPlayerController {
  private readonly resolveTarget: (agentId: string) => ControllableAgentTarget | undefined;
  private readonly getWalkability: () => OfficeWalkability;
  private readonly onSessionChange?: (snapshot: ControlSessionSnapshot) => void;
  private readonly onControlCompleted?: (agentId: string, reason: 'work' | 'manual') => void;
  private readonly onFootstep?: (gridX: number, gridY: number) => void;
  private readonly onInteractPressed?: () => void;

  private mode: ControlModeState = 'inactive';
  private controlledAgentId: string | null = null;
  private recallReason: string | null = null;
  private activeBuff: ActiveSpeedBuff | null = null;
  private nearbyInteractionLabel: string | null = null;
  private allowAutoRecall = true;
  private allowEscExit = true;
  private inputLocked = false;
  private currentFacing: 1 | -1 = 1;
  private activePath: DeskPosition[] = [];
  private activePathIndex = 0;
  private strideAccumulator = 0;

  private readonly pressedKeys = new Set<string>();
  private isDestroyed = false;

  public constructor(options: AgentPlayerControllerOptions) {
    this.resolveTarget = options.resolveTarget;
    this.getWalkability = options.getWalkability;
    this.onSessionChange = options.onSessionChange;
    this.onControlCompleted = options.onControlCompleted;
    this.onFootstep = options.onFootstep;
    this.onInteractPressed = options.onInteractPressed;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
  }

  public getMode(): ControlModeState {
    return this.mode;
  }

  public getControlledAgentId(): string | null {
    return this.controlledAgentId;
  }

  public isControlling(agentId?: string): boolean {
    if (this.mode === 'inactive' || this.controlledAgentId === null) {
      return false;
    }
    return agentId === undefined ? true : this.controlledAgentId === agentId;
  }

  public getSnapshot(): ControlSessionSnapshot {
    const target =
      this.controlledAgentId !== null ? this.resolveTarget(this.controlledAgentId) : undefined;
    return {
      mode: this.mode,
      entityKind: target?.kind ?? null,
      displayName: target?.displayName ?? null,
      avatarSrc: target?.avatarSrc ?? null,
      accentColorHex: target?.accentColorHex ?? null,
      agent: target?.agent ?? null,
      recallReason: this.recallReason,
      activeBuff: this.activeBuff,
      nearbyInteractionLabel: this.mode === 'manual' ? this.nearbyInteractionLabel : null,
    };
  }

  public setInputLocked(locked: boolean): void {
    this.inputLocked = locked;
    if (locked) {
      this.pressedKeys.clear();
      this.activePath = [];
      this.activePathIndex = 0;
      if (this.controlledAgentId !== null) {
        const target = this.resolveTarget(this.controlledAgentId);
        if (target !== undefined) {
          const pos = target.getCurrentGridPosition();
          target.setManualPosition(pos.x, pos.y, this.currentFacing, false);
        }
      }
    }
  }

  public applySpeedBuff(kind: SpeedBuffKind): void {
    if (this.mode !== 'manual') {
      return;
    }
    const cfg = SPEED_BUFF_CONFIGS[kind];
    this.activeBuff = {
      kind,
      label: cfg.label,
      speedMultiplier: cfg.speedMultiplier,
      durationMs: cfg.durationMs,
      expiresAtMs: Date.now() + cfg.durationMs,
    };
    this.emitSnapshot();
  }

  public setNearbyInteractionLabel(label: string | null): void {
    const next = this.mode === 'manual' ? label : null;
    if (this.nearbyInteractionLabel === next) {
      return;
    }
    this.nearbyInteractionLabel = next;
    if (this.mode !== 'inactive') {
      this.emitSnapshot();
    }
  }

  public startControl(agentId: string, options?: StartControlOptions): boolean {
    const target = this.resolveTarget(agentId);
    if (target === undefined) {
      return false;
    }

    if (this.controlledAgentId !== null && this.controlledAgentId !== agentId) {
      const prev = this.resolveTarget(this.controlledAgentId);
      prev?.finishManualReturnToDesk();
    }

    this.controlledAgentId = agentId;
    this.mode = 'manual';
    this.allowAutoRecall = options?.allowAutoRecall ?? true;
    this.allowEscExit = options?.allowEscExit ?? true;
    this.inputLocked = false;
    this.recallReason = null;
    this.activeBuff = null;
    this.nearbyInteractionLabel = null;
    this.activePath = [];
    this.activePathIndex = 0;
    this.strideAccumulator = 0;
    this.pressedKeys.clear();
    target.setManualControlActive(true);
    const pos = target.getCurrentGridPosition();
    target.setManualPosition(pos.x, pos.y, this.currentFacing, false);
    this.emitSnapshot();
    return true;
  }

  public moveToGridPoint(goal: DeskPosition): boolean {
    if (this.mode !== 'manual' || this.controlledAgentId === null || this.inputLocked) {
      return false;
    }
    const target = this.resolveTarget(this.controlledAgentId);
    if (target === undefined) {
      return false;
    }

    const path = findWalkablePath(target.getCurrentGridPosition(), goal, this.getWalkability(), {
      ignoredAgentId: this.controlledAgentId,
    });
    if (path.length === 0) {
      return false;
    }

    this.activePath = [...path];
    this.activePathIndex = 0;
    return true;
  }

  public requestManualExit(): void {
    if (this.mode !== 'manual' || this.controlledAgentId === null) {
      return;
    }
    const target = this.resolveTarget(this.controlledAgentId);
    if (target === undefined) {
      this.forceReset();
      return;
    }

    const cur = target.getCurrentGridPosition();
    const desk = target.getDeskGridPosition();
    if (Math.hypot(cur.x - desk.x, cur.y - desk.y) <= AT_DESK_THRESHOLD_TILES) {
      this.completeReturn('manual');
      return;
    }

    this.pressedKeys.clear();
    this.mode = 'returning_manual';
    this.recallReason = null;
    this.nearbyInteractionLabel = null;
    this.prepareReturnPath(target);
    this.emitSnapshot();
  }

  /**
   * Automatically locks manual input and walks the controlled character back to their desk
   * along walkable corridors/doors when an incoming task or handoff arrives.
   */
  public recallForWork(reason = 'Incoming task'): void {
    if (this.mode === 'inactive' || this.controlledAgentId === null || !this.allowAutoRecall) {
      return;
    }
    const target = this.resolveTarget(this.controlledAgentId);
    if (target === undefined) {
      this.forceReset();
      return;
    }

    const cur = target.getCurrentGridPosition();
    const desk = target.getDeskGridPosition();
    if (Math.hypot(cur.x - desk.x, cur.y - desk.y) <= AT_DESK_THRESHOLD_TILES) {
      this.completeReturn('work');
      return;
    }

    this.pressedKeys.clear();
    this.mode = 'returning_for_work';
    this.recallReason = reason;
    this.nearbyInteractionLabel = null;
    this.prepareReturnPath(target);
    this.emitSnapshot();
  }

  public forceReset(): void {
    if (this.controlledAgentId !== null) {
      const target = this.resolveTarget(this.controlledAgentId);
      target?.finishManualReturnToDesk();
    }
    const wasActive = this.mode !== 'inactive';
    this.mode = 'inactive';
    this.controlledAgentId = null;
    this.recallReason = null;
    this.activeBuff = null;
    this.nearbyInteractionLabel = null;
    this.activePath = [];
    this.activePathIndex = 0;
    this.strideAccumulator = 0;
    this.pressedKeys.clear();
    if (wasActive) {
      this.emitSnapshot();
    }
  }

  /**
   * Re-binds the controlled agent smoothly after a scene rebuild (e.g. live agent config edit).
   */
  public syncAfterRebuild(preservedPosition?: DeskPosition): void {
    if (this.mode === 'inactive' || this.controlledAgentId === null) {
      return;
    }
    const target = this.resolveTarget(this.controlledAgentId);
    if (target === undefined) {
      this.forceReset();
      return;
    }

    target.setManualControlActive(true);
    if (preservedPosition !== undefined) {
      target.setManualPosition(
        preservedPosition.x,
        preservedPosition.y,
        this.currentFacing,
        false,
      );
    }
    this.emitSnapshot();
  }

  public tick(deltaSec: number): void {
    if (this.mode === 'inactive' || this.controlledAgentId === null) {
      return;
    }

    if (this.activeBuff !== null && Date.now() >= this.activeBuff.expiresAtMs) {
      this.activeBuff = null;
      this.emitSnapshot();
    }

    const target = this.resolveTarget(this.controlledAgentId);
    if (target === undefined) {
      this.forceReset();
      return;
    }

    if (this.mode === 'manual') {
      this.tickManualMode(target, deltaSec);
      return;
    }

    const speedMult =
      this.mode === 'returning_for_work'
        ? RETURN_FOR_WORK_SPEED_MULTIPLIER
        : RETURN_MANUAL_SPEED_MULTIPLIER;
    const finished = this.advanceAlongActivePath(
      target,
      deltaSec,
      MANUAL_WALK_SPEED_TILES_PER_SEC * speedMult,
    );

    if (finished) {
      this.completeReturn(this.mode === 'returning_for_work' ? 'work' : 'manual');
    }
  }

  public destroy(): void {
    this.isDestroyed = true;
    this.pressedKeys.clear();
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
  }

  private getCurrentWalkSpeed(): number {
    const buffMult = this.activeBuff !== null ? this.activeBuff.speedMultiplier : 1;
    return MANUAL_WALK_SPEED_TILES_PER_SEC * buffMult;
  }

  private recordStepDistance(distTiles: number, pos: DeskPosition): void {
    if (distTiles <= 0.001) {
      return;
    }
    const stride =
      this.activeBuff !== null ? BUFFED_FOOTSTEP_STRIDE_TILES : BASE_FOOTSTEP_STRIDE_TILES;
    this.strideAccumulator += distTiles;
    if (this.strideAccumulator >= stride) {
      this.strideAccumulator %= stride;
      this.onFootstep?.(pos.x, pos.y);
    }
  }

  private tickManualMode(target: ControllableAgentTarget, deltaSec: number): void {
    if (this.inputLocked) {
      const pos = target.getCurrentGridPosition();
      target.setManualPosition(pos.x, pos.y, this.currentFacing, false);
      return;
    }

    const walkSpeed = this.getCurrentWalkSpeed();
    const screenInput = this.readKeyboardScreenVector();
    if (screenInput.x !== 0 || screenInput.y !== 0) {
      // Manual keyboard input cancels any active Click-to-Move path immediately
      this.activePath = [];
      this.activePathIndex = 0;

      // Inverse Isometric transform: map screen-aligned input to grid velocity
      const rawGx = screenInput.x / (TILE_WIDTH / 2) + screenInput.y / (TILE_HEIGHT / 2);
      const rawGy = screenInput.y / (TILE_HEIGHT / 2) - screenInput.x / (TILE_WIDTH / 2);
      const len = Math.hypot(rawGx, rawGy);
      if (len > 0.0001) {
        const step = walkSpeed * deltaSec;
        const dx = (rawGx / len) * step;
        const dy = (rawGy / len) * step;

        const current = target.getCurrentGridPosition();
        const next = this.getWalkability().resolveSlideMovement(
          current,
          dx,
          dy,
          this.controlledAgentId,
        );

        const movedDist = Math.hypot(next.x - current.x, next.y - current.y);
        if (Math.abs(screenInput.x) > 0.01) {
          this.currentFacing = screenInput.x < 0 ? -1 : 1;
        }
        target.setManualPosition(next.x, next.y, this.currentFacing, movedDist > 0.002);
        this.recordStepDistance(movedDist, next);
        return;
      }
    }

    if (this.activePathIndex < this.activePath.length) {
      this.advanceAlongActivePath(target, deltaSec, walkSpeed);
      return;
    }

    const pos = target.getCurrentGridPosition();
    target.setManualPosition(pos.x, pos.y, this.currentFacing, false);
  }

  private prepareReturnPath(target: ControllableAgentTarget): void {
    const desk = target.getDeskGridPosition();
    const path = findWalkablePath(target.getCurrentGridPosition(), desk, this.getWalkability(), {
      ignoredAgentId: this.controlledAgentId,
      allowGoalOnIgnoredDesk: true,
    });

    this.activePath = path.length > 0 ? [...path] : [{ ...desk }];
    this.activePathIndex = 0;
  }

  private advanceAlongActivePath(
    target: ControllableAgentTarget,
    deltaSec: number,
    speedTilesPerSec: number,
  ): boolean {
    let remainingBudget = speedTilesPerSec * deltaSec;
    let current = target.getCurrentGridPosition();
    let totalMovedThisFrame = 0;

    while (this.activePathIndex < this.activePath.length) {
      const waypoint = this.activePath[this.activePathIndex];
      if (waypoint === undefined) {
        return true;
      }

      const dx = waypoint.x - current.x;
      const dy = waypoint.y - current.y;
      const dist = Math.hypot(dx, dy);

      const isoDx = (dx - dy) * (TILE_WIDTH / 2);
      if (Math.abs(isoDx) > 0.5) {
        this.currentFacing = isoDx < 0 ? -1 : 1;
      }

      if (dist <= remainingBudget || dist < 0.03) {
        totalMovedThisFrame += dist;
        current = { x: waypoint.x, y: waypoint.y };
        remainingBudget = Math.max(0, remainingBudget - dist);
        this.activePathIndex += 1;
        continue;
      }

      totalMovedThisFrame += remainingBudget;
      current = {
        x: current.x + (dx / dist) * remainingBudget,
        y: current.y + (dy / dist) * remainingBudget,
      };
      target.setManualPosition(current.x, current.y, this.currentFacing, true);
      this.recordStepDistance(totalMovedThisFrame, current);
      return false;
    }

    target.setManualPosition(current.x, current.y, this.currentFacing, false);
    this.recordStepDistance(totalMovedThisFrame, current);
    this.activePath = [];
    this.activePathIndex = 0;
    return true;
  }

  private completeReturn(reason: 'work' | 'manual'): void {
    const agentId = this.controlledAgentId;
    if (agentId !== null) {
      const target = this.resolveTarget(agentId);
      target?.finishManualReturnToDesk();
    }

    this.mode = 'inactive';
    this.controlledAgentId = null;
    this.recallReason = null;
    this.activeBuff = null;
    this.nearbyInteractionLabel = null;
    this.activePath = [];
    this.activePathIndex = 0;
    this.strideAccumulator = 0;
    this.pressedKeys.clear();

    this.emitSnapshot();
    if (agentId !== null) {
      this.onControlCompleted?.(agentId, reason);
    }
  }

  private readKeyboardScreenVector(): { readonly x: number; readonly y: number } {
    let x = 0;
    let y = 0;

    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) {
      y -= 1;
    }
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) {
      y += 1;
    }
    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) {
      x -= 1;
    }
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) {
      x += 1;
    }

    return { x, y };
  }

  private emitSnapshot(): void {
    if (!this.isDestroyed) {
      this.onSessionChange?.(this.getSnapshot());
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.mode === 'inactive' || this.inputLocked) {
      return;
    }

    // Strict typing guard: never intercept WASD/Arrows/E/Esc while typing in inputs/chat
    if (isEditableElement(document.activeElement) || isEditableElement(event.target)) {
      this.pressedKeys.clear();
      return;
    }
    if (document.querySelector('[role="dialog"]') !== null) {
      return;
    }

    if (event.key === 'Escape') {
      if (this.mode === 'manual' && this.allowEscExit) {
        event.preventDefault();
        this.requestManualExit();
      }
      return;
    }

    if (this.mode !== 'manual') {
      return;
    }

    const code = event.code;
    if (code === 'KeyE' && !event.repeat) {
      event.preventDefault();
      this.onInteractPressed?.();
      return;
    }

    if (
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      event.preventDefault();
      this.pressedKeys.add(code);
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
  };
}
