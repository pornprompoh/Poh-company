import type { DeskPosition } from '@poh-company/shared';
import type { GridBounds } from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  type FloorplanDoorPlacement,
  type FloorplanPartitionSegment,
  type OfficeFloorplan,
} from '@/features/office-canvas/office-floorplan';

export interface DeskObstacle {
  readonly agentId: string;
  readonly position: DeskPosition;
}

export interface GridCell {
  readonly gx: number;
  readonly gy: number;
}

export interface FindWalkablePathOptions {
  readonly ignoredAgentId?: string | null;
  readonly allowGoalOnIgnoredDesk?: boolean;
}

const WALL_HALF_THICKNESS = 0.16;
const ROOM_EDGE_MARGIN = 0.28;
const PROP_BLOCK_RADIUS = 0.36;
const DESK_BLOCK_RADIUS = 0.42;

function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

function edgeKey(axis: 'left' | 'right', gx: number, gy: number): string {
  return `${axis}:${gx},${gy}`;
}

/**
 * Dynamic walkability & collision map generated from OfficeFloorplan + active agent desks.
 * Works generically for both seeded roles and future custom Agent Pool members on overflow slots.
 */
export class OfficeWalkability {
  public readonly bounds: GridBounds;

  private readonly blockedEdges = new Set<string>();
  private readonly doorEdges = new Set<string>();
  private readonly solidPartitions: readonly FloorplanPartitionSegment[];
  private readonly doors: readonly FloorplanDoorPlacement[];
  private readonly propCells = new Set<string>();
  private readonly propCenters: readonly DeskPosition[];
  private readonly deskObstacles: readonly DeskObstacle[];
  private readonly deskCellToAgentIds = new Map<string, Set<string>>();

  public constructor(
    floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
    desks: readonly DeskObstacle[] = [],
  ) {
    this.bounds = floorplan.bounds;
    this.doors = floorplan.doors;

    for (const door of floorplan.doors) {
      this.doorEdges.add(edgeKey(door.axis, door.gx, door.gy));
    }

    const activePartitions: FloorplanPartitionSegment[] = [];
    for (const part of floorplan.partitions) {
      const axis: 'left' | 'right' =
        part.kind === 'glass-left' || part.kind === 'low-left' ? 'left' : 'right';
      const key = edgeKey(axis, part.gx, part.gy);
      if (this.doorEdges.has(key)) {
        continue;
      }
      this.blockedEdges.add(key);
      activePartitions.push(part);
    }
    this.solidPartitions = activePartitions;

    const props: DeskPosition[] = [];
    for (const prop of floorplan.props) {
      this.propCells.add(cellKey(prop.gx, prop.gy));
      props.push({ x: prop.gx + 0.5, y: prop.gy + 0.5 });
    }
    this.propCenters = props;

    this.deskObstacles = desks.map((desk) => ({
      agentId: desk.agentId,
      position: { ...desk.position },
    }));

    for (const desk of this.deskObstacles) {
      const gx = Math.floor(desk.position.x);
      const gy = Math.floor(desk.position.y);
      const key = cellKey(gx, gy);
      const existing = this.deskCellToAgentIds.get(key) ?? new Set<string>();
      existing.add(desk.agentId);
      this.deskCellToAgentIds.set(key, existing);
    }
  }

  public isCellInBounds(gx: number, gy: number): boolean {
    return (
      gx >= this.bounds.minX &&
      gx <= this.bounds.maxX &&
      gy >= this.bounds.minY &&
      gy <= this.bounds.maxY
    );
  }

  public isCellWalkable(gx: number, gy: number, ignoredAgentId?: string | null): boolean {
    if (!this.isCellInBounds(gx, gy)) {
      return false;
    }

    const key = cellKey(gx, gy);
    if (this.propCells.has(key)) {
      return false;
    }

    const deskAgents = this.deskCellToAgentIds.get(key);
    if (deskAgents !== undefined && deskAgents.size > 0) {
      if (ignoredAgentId === undefined || ignoredAgentId === null) {
        return false;
      }
      for (const id of deskAgents) {
        if (id !== ignoredAgentId) {
          return false;
        }
      }
    }

    return true;
  }

  public isEdgeBlocked(fromGx: number, fromGy: number, toGx: number, toGy: number): boolean {
    const dx = toGx - fromGx;
    const dy = toGy - fromGy;

    if (Math.abs(dx) + Math.abs(dy) !== 1) {
      return true;
    }

    if (dx === 1) {
      return this.blockedEdges.has(edgeKey('left', toGx, fromGy));
    }
    if (dx === -1) {
      return this.blockedEdges.has(edgeKey('left', fromGx, fromGy));
    }
    if (dy === 1) {
      return this.blockedEdges.has(edgeKey('right', fromGx, toGy));
    }
    if (dy === -1) {
      return this.blockedEdges.has(edgeKey('right', fromGx, fromGy));
    }
    return false;
  }

  public isPointWalkable(x: number, y: number, ignoredAgentId?: string | null): boolean {
    // 1. Room outer wall boundaries
    if (
      x < this.bounds.minX + ROOM_EDGE_MARGIN ||
      x > this.bounds.maxX + 1 - ROOM_EDGE_MARGIN ||
      y < this.bounds.minY + ROOM_EDGE_MARGIN ||
      y > this.bounds.maxY + 1 - ROOM_EDGE_MARGIN
    ) {
      return false;
    }

    // 2. Partition bars (glass walls + low cubicle dividers; doorway gaps are not in solidPartitions)
    for (const part of this.solidPartitions) {
      const isLeftAxis = part.kind === 'glass-left' || part.kind === 'low-left';
      if (isLeftAxis) {
        if (
          Math.abs(x - part.gx) < WALL_HALF_THICKNESS &&
          y >= part.gy - 0.06 &&
          y <= part.gy + 1.06
        ) {
          return false;
        }
      } else {
        if (
          Math.abs(y - part.gy) < WALL_HALF_THICKNESS &&
          x >= part.gx - 0.06 &&
          x <= part.gx + 1.06
        ) {
          return false;
        }
      }
    }

    // 3. Department props
    for (const prop of this.propCenters) {
      if (Math.hypot(x - prop.x, y - prop.y) < PROP_BLOCK_RADIUS) {
        return false;
      }
    }

    // 4. Other agents' desks (ignore controlled agent's own desk so sitting/exiting feels natural)
    for (const desk of this.deskObstacles) {
      if (ignoredAgentId !== undefined && ignoredAgentId !== null && desk.agentId === ignoredAgentId) {
        continue;
      }
      const deskCenterX = desk.position.x - 0.12;
      const deskCenterY = desk.position.y - 0.12;
      if (Math.hypot(x - deskCenterX, y - deskCenterY) < DESK_BLOCK_RADIUS) {
        return false;
      }
    }

    return true;
  }

  /**
   * Validates a continuous step from `from` to `to`, preventing both endpoint overlap
   * and tunneling across thin partition lines during frame spikes.
   */
  public canStepTo(
    from: DeskPosition,
    to: DeskPosition,
    ignoredAgentId?: string | null,
  ): boolean {
    if (!this.isPointWalkable(to.x, to.y, ignoredAgentId)) {
      return false;
    }

    // Guard against tunneling through any partition line segment
    for (const part of this.solidPartitions) {
      const isLeftAxis = part.kind === 'glass-left' || part.kind === 'low-left';
      if (isLeftAxis) {
        const minX = Math.min(from.x, to.x);
        const maxX = Math.max(from.x, to.x);
        if (minX <= part.gx && maxX >= part.gx) {
          const midY = (from.y + to.y) * 0.5;
          if (midY >= part.gy - 0.05 && midY <= part.gy + 1.05) {
            return false;
          }
        }
      } else {
        const minY = Math.min(from.y, to.y);
        const maxY = Math.max(from.y, to.y);
        if (minY <= part.gy && maxY >= part.gy) {
          const midX = (from.x + to.x) * 0.5;
          if (midX >= part.gx - 0.05 && midX <= part.gx + 1.05) {
            return false;
          }
        }
      }
    }

    return true;
  }

  /**
   * Applies axis-separated collision sliding so walking diagonally against walls or desks glides smoothly.
   */
  public resolveSlideMovement(
    current: DeskPosition,
    deltaX: number,
    deltaY: number,
    ignoredAgentId?: string | null,
  ): DeskPosition {
    let nextX = current.x;
    let nextY = current.y;

    const fullTarget = { x: current.x + deltaX, y: current.y + deltaY };
    if (this.canStepTo(current, fullTarget, ignoredAgentId)) {
      return fullTarget;
    }

    if (Math.abs(deltaX) > 0.0001) {
      const slideX = { x: current.x + deltaX, y: current.y };
      if (this.canStepTo(current, slideX, ignoredAgentId)) {
        nextX = slideX.x;
      }
    }

    if (Math.abs(deltaY) > 0.0001) {
      const slideY = { x: nextX, y: current.y + deltaY };
      if (this.canStepTo({ x: nextX, y: current.y }, slideY, ignoredAgentId)) {
        nextY = slideY.y;
      }
    }

    return { x: nextX, y: nextY };
  }

  public clampToBounds(point: DeskPosition): DeskPosition {
    return {
      x: Math.max(
        this.bounds.minX + ROOM_EDGE_MARGIN,
        Math.min(this.bounds.maxX + 1 - ROOM_EDGE_MARGIN, point.x),
      ),
      y: Math.max(
        this.bounds.minY + ROOM_EDGE_MARGIN,
        Math.min(this.bounds.maxY + 1 - ROOM_EDGE_MARGIN, point.y),
      ),
    };
  }

  public getDoors(): readonly FloorplanDoorPlacement[] {
    return this.doors;
  }

  public findNearestWalkableCell(
    targetGx: number,
    targetGy: number,
    ignoredAgentId?: string | null,
  ): GridCell | null {
    const clampedGx = Math.max(this.bounds.minX, Math.min(this.bounds.maxX, targetGx));
    const clampedGy = Math.max(this.bounds.minY, Math.min(this.bounds.maxY, targetGy));

    if (this.isCellWalkable(clampedGx, clampedGy, ignoredAgentId)) {
      return { gx: clampedGx, gy: clampedGy };
    }

    const maxRadius = Math.max(
      this.bounds.maxX - this.bounds.minX,
      this.bounds.maxY - this.bounds.minY,
    );
    for (let radius = 1; radius <= maxRadius; radius += 1) {
      let best: GridCell | null = null;
      let bestDist = Number.POSITIVE_INFINITY;

      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) {
            continue;
          }
          const gx = clampedGx + dx;
          const gy = clampedGy + dy;
          if (!this.isCellWalkable(gx, gy, ignoredAgentId)) {
            continue;
          }
          const dist = Math.hypot(dx, dy);
          if (dist < bestDist) {
            bestDist = dist;
            best = { gx, gy };
          }
        }
      }

      if (best !== null) {
        return best;
      }
    }

    return null;
  }
}

const CARDINAL_DIRS: readonly GridCell[] = [
  { gx: 1, gy: 0 },
  { gx: -1, gy: 0 },
  { gx: 0, gy: 1 },
  { gx: 0, gy: -1 },
];

/**
 * Pure 2D Grid BFS Pathfinding respecting glass walls, low partitions, props, desks, and open door gaps.
 * Returns continuous waypoint coordinates (tile centers + exact final goal when walkable).
 */
export function findWalkablePath(
  fromGrid: DeskPosition,
  toGrid: DeskPosition,
  walkability: OfficeWalkability,
  options: FindWalkablePathOptions = {},
): readonly DeskPosition[] {
  const ignoredAgentId = options.ignoredAgentId ?? null;
  const startCellRaw: GridCell = {
    gx: Math.floor(fromGrid.x),
    gy: Math.floor(fromGrid.y),
  };
  const goalCellRaw: GridCell = {
    gx: Math.floor(toGrid.x),
    gy: Math.floor(toGrid.y),
  };

  const startCell = walkability.findNearestWalkableCell(
    startCellRaw.gx,
    startCellRaw.gy,
    ignoredAgentId,
  );
  const goalCell = walkability.findNearestWalkableCell(
    goalCellRaw.gx,
    goalCellRaw.gy,
    ignoredAgentId,
  );

  if (startCell === null || goalCell === null) {
    return [];
  }

  const exactGoalWalkable =
    (options.allowGoalOnIgnoredDesk === true && ignoredAgentId !== null) ||
    walkability.isPointWalkable(toGrid.x, toGrid.y, ignoredAgentId);

  if (startCell.gx === goalCell.gx && startCell.gy === goalCell.gy) {
    const finalPt = exactGoalWalkable
      ? walkability.clampToBounds(toGrid)
      : { x: goalCell.gx + 0.5, y: goalCell.gy + 0.5 };
    return [finalPt];
  }

  const queue: GridCell[] = [startCell];
  const visited = new Set<string>([cellKey(startCell.gx, startCell.gy)]);
  const parentMap = new Map<string, GridCell>();
  let found = false;

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) {
      break;
    }

    if (current.gx === goalCell.gx && current.gy === goalCell.gy) {
      found = true;
      break;
    }

    for (const dir of CARDINAL_DIRS) {
      const nx = current.gx + dir.gx;
      const ny = current.gy + dir.gy;
      const nKey = cellKey(nx, ny);

      if (visited.has(nKey)) {
        continue;
      }
      if (!walkability.isCellWalkable(nx, ny, ignoredAgentId)) {
        continue;
      }
      if (walkability.isEdgeBlocked(current.gx, current.gy, nx, ny)) {
        continue;
      }

      visited.add(nKey);
      parentMap.set(nKey, current);
      queue.push({ gx: nx, gy: ny });
    }
  }

  if (!found) {
    return [];
  }

  const cellPath: GridCell[] = [];
  let cursor: GridCell | undefined = goalCell;
  while (cursor !== undefined) {
    cellPath.push(cursor);
    if (cursor.gx === startCell.gx && cursor.gy === startCell.gy) {
      break;
    }
    cursor = parentMap.get(cellKey(cursor.gx, cursor.gy));
  }
  cellPath.reverse();

  // Convert tile centers to continuous waypoints (skip start tile to avoid jitter backward)
  const waypoints: DeskPosition[] = [];
  for (let i = 1; i < cellPath.length; i += 1) {
    const cell = cellPath[i];
    if (cell === undefined) {
      continue;
    }
    waypoints.push({ x: cell.gx + 0.5, y: cell.gy + 0.5 });
  }

  // Replace or append exact destination point inside the goal cell when reachable
  const finalTarget = exactGoalWalkable
    ? walkability.clampToBounds(toGrid)
    : { x: goalCell.gx + 0.5, y: goalCell.gy + 0.5 };
  const lastWp = waypoints[waypoints.length - 1];
  if (lastWp !== undefined && Math.hypot(lastWp.x - finalTarget.x, lastWp.y - finalTarget.y) < 0.85) {
    waypoints[waypoints.length - 1] = finalTarget;
  } else {
    waypoints.push(finalTarget);
  }

  return waypoints;
}
