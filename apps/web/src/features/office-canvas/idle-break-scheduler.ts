import type { Agent, AgentVisualState, DeskPosition } from '@poh-company/shared';
import { TILE_WIDTH } from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  type OfficeFloorplan,
} from '@/features/office-canvas/office-floorplan';
import type { OfficePropKey } from '@/features/office-canvas/office-theme-registry';
import {
  findWalkablePath,
  type OfficeWalkability,
} from '@/features/office-canvas/office-walkability';

export type IdleBreakPhase =
  | 'walking_to_spot'
  | 'chilling'
  | 'returning_to_desk'
  | 'rushing_back';

/**
 * Generic contract satisfied by any AgentSprite (seeded roles or future custom Agent Pool members).
 */
export interface IdleBreakAgentTarget {
  readonly agent: Agent;
  getState(): AgentVisualState;
  isIdleBreakEligible(): boolean;
  getCurrentGridPosition(): DeskPosition;
  getDeskGridPosition(): DeskPosition;
  setBreakWalkActive(active: boolean): void;
  setBreakWalkPosition(gridX: number, gridY: number, facingDir: 1 | -1, isMoving: boolean): void;
  finishBreakReturnToDesk(): void;
}

export interface IdleBreakSchedulerOptions {
  readonly floorplan?: OfficeFloorplan;
  readonly getWalkability: () => OfficeWalkability;
  readonly getAllTargets: () => readonly IdleBreakAgentTarget[];
  readonly resolveTarget: (agentId: string) => IdleBreakAgentTarget | undefined;
  readonly onBreakBubble?: (agentId: string, text: string) => void;
  readonly onClearBubble?: (agentId: string) => void;
}

interface BreakSpot {
  readonly key: string;
  readonly prop: OfficePropKey;
  readonly standPosition: DeskPosition;
  readonly messages: readonly string[];
}

interface ActiveBreakState {
  readonly agentId: string;
  readonly spotKey: string;
  readonly spotMessages: readonly string[];
  phase: IdleBreakPhase;
  path: DeskPosition[];
  pathIndex: number;
  facingDir: 1 | -1;
  chillRemainingSec: number;
}

const MAX_CONCURRENT_BREAKERS = 2;
const INITIAL_SPAWN_DELAY_SEC = 4.5;
const NEXT_SPAWN_MIN_SEC = 6.5;
const NEXT_SPAWN_MAX_SEC = 13.0;
const CHILL_MIN_SEC = 3.2;
const CHILL_MAX_SEC = 5.6;
const CHILL_WALK_SPEED = 2.25;
const RUSH_BACK_SPEED = 4.25;

const BREAK_PROP_MESSAGES: Readonly<Partial<Record<OfficePropKey, readonly string[]>>> = {
  coffeeStation: ['Coffee break', 'Fresh espresso', 'Caffeine refill'],
  waterCooler: ['Hydrating...', 'Quick water break', 'Stretch & water'],
  whiteboardKanban: ['Checking board', 'Reviewing sprint'],
  whiteboardWireframe: ['Checking wireframes', 'UI flow ideas'],
  blueprintBoard: ['Checking specs', 'Reviewing blueprint'],
};

function randomRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pickRandom<T>(items: readonly T[]): T | undefined {
  if (items.length === 0) {
    return undefined;
  }
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * Autonomous idle-break scheduler:
 * Picks 1–2 idle agents at a time to stroll via walkable BFS corridors/doors
 * to real office props (water cooler, coffee station, whiteboards), chill briefly,
 * and walk back to their desk. Instantly yields to incoming work or user Control Mode.
 */
export class IdleBreakScheduler {
  private readonly floorplan: OfficeFloorplan;
  private readonly getWalkability: () => OfficeWalkability;
  private readonly getAllTargets: () => readonly IdleBreakAgentTarget[];
  private readonly resolveTarget: (agentId: string) => IdleBreakAgentTarget | undefined;
  private readonly onBreakBubble?: (agentId: string, text: string) => void;
  private readonly onClearBubble?: (agentId: string) => void;

  private readonly activeBreaks = new Map<string, ActiveBreakState>();
  private readonly lastBreakEndedAtSec = new Map<string, number>();
  private breakSpots: BreakSpot[] = [];
  private elapsedSec = 0;
  private spawnCooldownSec = INITIAL_SPAWN_DELAY_SEC;

  public constructor(options: IdleBreakSchedulerOptions) {
    this.floorplan = options.floorplan ?? ZONED_OFFICE_FLOORPLAN;
    this.getWalkability = options.getWalkability;
    this.getAllTargets = options.getAllTargets;
    this.resolveTarget = options.resolveTarget;
    this.onBreakBubble = options.onBreakBubble;
    this.onClearBubble = options.onClearBubble;
    this.rebuildBreakSpots();
  }

  public rebuildBreakSpots(): void {
    const walkability = this.getWalkability();
    const spots: BreakSpot[] = [];

    for (const prop of this.floorplan.props) {
      const messages = BREAK_PROP_MESSAGES[prop.prop];
      if (messages === undefined || messages.length === 0) {
        continue;
      }

      const candidates = [
        { gx: prop.gx, gy: prop.gy + 1 },
        { gx: prop.gx - 1, gy: prop.gy },
        { gx: prop.gx + 1, gy: prop.gy },
        { gx: prop.gx, gy: prop.gy - 1 },
      ];

      let chosen: DeskPosition | null = null;
      for (const c of candidates) {
        if (
          walkability.isCellWalkable(c.gx, c.gy) &&
          !walkability.isEdgeBlocked(prop.gx, prop.gy, c.gx, c.gy)
        ) {
          chosen = { x: c.gx + 0.5, y: c.gy + 0.5 };
          break;
        }
      }

      if (chosen !== null) {
        spots.push({
          key: `${prop.prop}:${prop.gx},${prop.gy}`,
          prop: prop.prop,
          standPosition: chosen,
          messages,
        });
      }
    }

    this.breakSpots = spots;
  }

  public isAgentOnBreak(agentId: string): boolean {
    return this.activeBreaks.has(agentId);
  }

  public getActiveWalkingPositions(): readonly DeskPosition[] {
    const positions: DeskPosition[] = [];
    for (const agentId of this.activeBreaks.keys()) {
      const target = this.resolveTarget(agentId);
      if (target !== undefined) {
        positions.push(target.getCurrentGridPosition());
      }
    }
    return positions;
  }

  /**
   * Immediately rushes a breaking agent back to their desk when incoming work arrives.
   * Returns true if the agent was away on break and is now rushing back.
   */
  public recallAgentForWork(agentId: string): boolean {
    const record = this.activeBreaks.get(agentId);
    if (record === undefined) {
      return false;
    }

    const target = this.resolveTarget(agentId);
    if (target === undefined) {
      this.activeBreaks.delete(agentId);
      return false;
    }

    this.onClearBubble?.(agentId);

    const cur = target.getCurrentGridPosition();
    const desk = target.getDeskGridPosition();
    if (Math.hypot(cur.x - desk.x, cur.y - desk.y) <= 0.35) {
      this.finishBreak(agentId, target);
      return false;
    }

    record.phase = 'rushing_back';
    record.path = this.computeReturnPath(agentId, cur, desk);
    record.pathIndex = 0;
    return true;
  }

  /**
   * Releases an agent immediately at their current standing coordinate so User Control Mode
   * can take over smoothly without snapping them back to their desk.
   */
  public cancelAgentBreakForControl(agentId: string): void {
    const record = this.activeBreaks.get(agentId);
    if (record === undefined) {
      return;
    }
    this.activeBreaks.delete(agentId);
    this.onClearBubble?.(agentId);
    const target = this.resolveTarget(agentId);
    target?.setBreakWalkActive(false);
    this.lastBreakEndedAtSec.set(agentId, this.elapsedSec);
  }

  /**
   * Immediately cancels any active break and returns the agent to desk-ready state without
   * triggering stale pending state transitions (used during instant working state hydration).
   */
  public forceCancelBreakToDesk(agentId: string): void {
    const record = this.activeBreaks.get(agentId);
    if (record === undefined) {
      return;
    }
    this.activeBreaks.delete(agentId);
    this.onClearBubble?.(agentId);
    const target = this.resolveTarget(agentId);
    target?.setBreakWalkActive(false);
    this.lastBreakEndedAtSec.set(agentId, this.elapsedSec);
  }

  public clearAll(): void {
    for (const agentId of this.activeBreaks.keys()) {
      const target = this.resolveTarget(agentId);
      target?.finishBreakReturnToDesk();
    }
    this.activeBreaks.clear();
  }

  public tick(deltaSec: number): void {
    this.elapsedSec += deltaSec;

    // 1. Update all currently active break walkers
    for (const [agentId, record] of Array.from(this.activeBreaks.entries())) {
      const target = this.resolveTarget(agentId);
      if (target === undefined) {
        this.activeBreaks.delete(agentId);
        continue;
      }

      // Safety guard: never allow an actively working or alerted agent to remain out on break
      if (
        target.getState() !== 'idle' &&
        (record.phase === 'walking_to_spot' || record.phase === 'chilling')
      ) {
        this.recallAgentForWork(agentId);
      }

      if (record.phase === 'walking_to_spot') {
        const arrived = this.advanceAlongPath(target, record, deltaSec, CHILL_WALK_SPEED);
        if (arrived) {
          record.phase = 'chilling';
          record.chillRemainingSec = randomRange(CHILL_MIN_SEC, CHILL_MAX_SEC);
          const cur = target.getCurrentGridPosition();
          target.setBreakWalkPosition(cur.x, cur.y, record.facingDir, false);
          const bubbleText = pickRandom(record.spotMessages);
          if (bubbleText !== undefined) {
            this.onBreakBubble?.(agentId, bubbleText);
          }
        }
      } else if (record.phase === 'chilling') {
        record.chillRemainingSec -= deltaSec;
        if (record.chillRemainingSec <= 0) {
          record.phase = 'returning_to_desk';
          record.path = this.computeReturnPath(
            agentId,
            target.getCurrentGridPosition(),
            target.getDeskGridPosition(),
          );
          record.pathIndex = 0;
        }
      } else if (record.phase === 'returning_to_desk' || record.phase === 'rushing_back') {
        const speed = record.phase === 'rushing_back' ? RUSH_BACK_SPEED : CHILL_WALK_SPEED;
        const arrived = this.advanceAlongPath(target, record, deltaSec, speed);
        if (arrived) {
          this.finishBreak(agentId, target);
        }
      }
    }

    // 2. Periodically dispatch an idle agent to an unoccupied break spot
    this.spawnCooldownSec -= deltaSec;
    if (this.spawnCooldownSec <= 0) {
      this.tryDispatchNewBreaker();
      this.spawnCooldownSec = randomRange(NEXT_SPAWN_MIN_SEC, NEXT_SPAWN_MAX_SEC);
    }
  }

  private tryDispatchNewBreaker(): void {
    if (this.activeBreaks.size >= MAX_CONCURRENT_BREAKERS || this.breakSpots.length === 0) {
      return;
    }

    const occupiedSpotKeys = new Set<string>();
    for (const rec of this.activeBreaks.values()) {
      if (rec.phase === 'walking_to_spot' || rec.phase === 'chilling') {
        occupiedSpotKeys.add(rec.spotKey);
      }
    }

    const availableSpots = this.breakSpots.filter((spot) => !occupiedSpotKeys.has(spot.key));
    if (availableSpots.length === 0) {
      return;
    }

    const eligibleTargets = this.getAllTargets().filter((target) => {
      if (this.activeBreaks.has(target.agent.id) || !target.isIdleBreakEligible()) {
        return false;
      }
      const lastEnded = this.lastBreakEndedAtSec.get(target.agent.id) ?? -999;
      return this.elapsedSec - lastEnded >= 14;
    });

    const chosenTarget = pickRandom(eligibleTargets);
    const chosenSpot = pickRandom(availableSpots);
    if (chosenTarget === undefined || chosenSpot === undefined) {
      return;
    }

    const path = findWalkablePath(
      chosenTarget.getCurrentGridPosition(),
      chosenSpot.standPosition,
      this.getWalkability(),
      { ignoredAgentId: chosenTarget.agent.id },
    );
    if (path.length === 0) {
      return;
    }

    chosenTarget.setBreakWalkActive(true);
    this.activeBreaks.set(chosenTarget.agent.id, {
      agentId: chosenTarget.agent.id,
      spotKey: chosenSpot.key,
      spotMessages: chosenSpot.messages,
      phase: 'walking_to_spot',
      path: [...path],
      pathIndex: 0,
      facingDir: 1,
      chillRemainingSec: 0,
    });
  }

  private computeReturnPath(
    agentId: string,
    from: DeskPosition,
    desk: DeskPosition,
  ): DeskPosition[] {
    const path = findWalkablePath(from, desk, this.getWalkability(), {
      ignoredAgentId: agentId,
      allowGoalOnIgnoredDesk: true,
    });
    return path.length > 0 ? [...path] : [{ ...desk }];
  }

  private advanceAlongPath(
    target: IdleBreakAgentTarget,
    record: ActiveBreakState,
    deltaSec: number,
    speedTilesPerSec: number,
  ): boolean {
    let budget = speedTilesPerSec * deltaSec;
    let current = target.getCurrentGridPosition();

    while (record.pathIndex < record.path.length) {
      const wp = record.path[record.pathIndex];
      if (wp === undefined) {
        return true;
      }

      const dx = wp.x - current.x;
      const dy = wp.y - current.y;
      const dist = Math.hypot(dx, dy);

      const isoDx = (dx - dy) * (TILE_WIDTH / 2);
      if (Math.abs(isoDx) > 0.5) {
        record.facingDir = isoDx < 0 ? -1 : 1;
      }

      if (dist <= budget || dist < 0.03) {
        current = { x: wp.x, y: wp.y };
        budget = Math.max(0, budget - dist);
        record.pathIndex += 1;
        continue;
      }

      current = {
        x: current.x + (dx / dist) * budget,
        y: current.y + (dy / dist) * budget,
      };
      target.setBreakWalkPosition(current.x, current.y, record.facingDir, true);
      return false;
    }

    target.setBreakWalkPosition(current.x, current.y, record.facingDir, false);
    return true;
  }

  private finishBreak(agentId: string, target: IdleBreakAgentTarget): void {
    this.activeBreaks.delete(agentId);
    this.lastBreakEndedAtSec.set(agentId, this.elapsedSec);
    target.finishBreakReturnToDesk();
  }
}
