import type { Agent, DeskPosition } from '@poh-company/shared';
import { gridToIso } from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  classifyFloorTileKind,
  type OfficeFloorplan,
} from '@/features/office-canvas/office-floorplan';
import type { OfficePropKey, OfficeThemeId } from '@/features/office-canvas/office-theme-registry';

export type InteractionKind = 'coffee' | 'water' | 'board' | 'coworker' | 'mailbox';
export type FloorSurfaceKind = 'wood' | 'tile';

export interface BoardTargetInfo {
  readonly prop: 'whiteboardKanban' | 'whiteboardWireframe' | 'blueprintBoard';
  readonly label: string;
}

export interface InteractionTarget {
  readonly id: string;
  readonly kind: InteractionKind;
  readonly label: string;
  readonly gridPosition: DeskPosition;
  readonly worldX: number;
  readonly worldY: number;
  readonly distanceTiles: number;
  readonly boardInfo?: BoardTargetInfo;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly agentRoleKey?: string;
}

export interface CoworkerCandidate {
  readonly agent: Agent;
  readonly gridPosition: DeskPosition;
  readonly worldX: number;
  readonly worldY: number;
}

export const INTERACTION_RADIUS_TILES = 1.55;
export const COWORKER_BUMP_RADIUS_TILES = 0.85;

const BOARD_LABELS: Readonly<
  Partial<Record<OfficePropKey, BoardTargetInfo>>
> = {
  whiteboardKanban: { prop: 'whiteboardKanban', label: 'Kanban Board' },
  whiteboardWireframe: { prop: 'whiteboardWireframe', label: 'Wireframe Board' },
  blueprintBoard: { prop: 'blueprintBoard', label: 'Blueprint Board' },
};

const ROLE_GREETINGS: Readonly<Record<string, readonly string[]>> = {
  ceo_manager: ['Ship it clean!', 'Great momentum!', 'Keep shipping!'],
  pm_ba: ['Scope looks tight!', 'User flow ready!', 'Backlog updated!'],
  architect: ['Clean boundaries!', 'Schema is solid!', 'Scalable design!'],
  ui_designer: ['Pixel perfect!', 'Dark mode pops!', 'Spacing on point!'],
  frontend_dev: ['Zero layout shift!', 'Components crisp!', '60fps smooth!'],
  backend_dev: ['API is up!', 'Latency is low!', 'Endpoints green!'],
  qa_engineer: ['All tests green?', 'Zero regressions!', 'Edge cases covered!'],
  visual_reviewer: ['390px looks sharp!', '1440px approved!', 'Visual QA pass!'],
  devops_release: ['PR ready to merge!', 'Pipeline green!', 'Branch is clean!'],
};

const FALLBACK_GREETINGS: readonly string[] = [
  'Ready to help!',
  'On it!',
  'Clean code!',
  'Need a review?',
];

export function resolveFloorSurface(
  gridX: number,
  gridY: number,
  floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
  themeId?: OfficeThemeId,
): FloorSurfaceKind {
  if (themeId === 'cozy-loft') {
    return 'wood';
  }
  const tileKind = classifyFloorTileKind(Math.floor(gridX), Math.floor(gridY), floorplan);
  return tileKind === 'ceo' ? 'wood' : 'tile';
}

export function pickCoworkerGreeting(roleKey: string): string {
  const pool = ROLE_GREETINGS[roleKey] ?? FALLBACK_GREETINGS;
  return pool[Math.floor(Math.random() * pool.length)] ?? 'Ready to help!';
}

/**
 * Finds the single closest interactive prop or coworker within `radiusTiles` of the controlled character.
 * Guarantees only 1 `[E]` prompt is ever active at a time.
 */
export function findNearestInteractionTarget(
  playerGrid: DeskPosition,
  controlledAgentId: string,
  floorplan: OfficeFloorplan,
  coworkers: readonly CoworkerCandidate[],
  radiusTiles: number = INTERACTION_RADIUS_TILES,
): InteractionTarget | null {
  let nearest: InteractionTarget | null = null;

  const consider = (candidate: InteractionTarget): void => {
    if (candidate.distanceTiles > radiusTiles) {
      return;
    }
    if (nearest === null || candidate.distanceTiles < nearest.distanceTiles) {
      nearest = candidate;
    }
  };

  // 1. Interactive Props from Floorplan (Coffee, Water, Boards)
  for (const prop of floorplan.props) {
    const propGrid: DeskPosition = { x: prop.gx + 0.5, y: prop.gy + 0.5 };
    const distanceTiles = Math.hypot(playerGrid.x - propGrid.x, playerGrid.y - propGrid.y);
    if (distanceTiles > radiusTiles) {
      continue;
    }

    const iso = gridToIso(propGrid.x, propGrid.y);
    const worldX = iso.x + (prop.offsetX ?? 0);
    const worldY = iso.y + (prop.offsetY ?? 0) - 42;

    if (prop.prop === 'coffeeStation') {
      consider({
        id: `prop:coffee:${prop.gx},${prop.gy}`,
        kind: 'coffee',
        label: 'Coffee',
        gridPosition: propGrid,
        worldX,
        worldY,
        distanceTiles,
      });
    } else if (prop.prop === 'waterCooler') {
      consider({
        id: `prop:water:${prop.gx},${prop.gy}`,
        kind: 'water',
        label: 'Water',
        gridPosition: propGrid,
        worldX,
        worldY,
        distanceTiles,
      });
    } else if (prop.prop === 'mailbox') {
      consider({
        id: `prop:mailbox:${prop.gx},${prop.gy}`,
        kind: 'mailbox',
        label: 'Mailbox',
        gridPosition: propGrid,
        worldX,
        worldY: worldY - 4,
        distanceTiles,
      });
    } else {
      const boardInfo = BOARD_LABELS[prop.prop];
      if (boardInfo !== undefined) {
        consider({
          id: `prop:board:${prop.prop}:${prop.gx},${prop.gy}`,
          kind: 'board',
          label: boardInfo.label,
          gridPosition: propGrid,
          worldX,
          worldY: worldY - 6,
          distanceTiles,
          boardInfo,
        });
      }
    }
  }

  // 2. Coworkers (all agents except the currently controlled one)
  for (const coworker of coworkers) {
    if (coworker.agent.id === controlledAgentId) {
      continue;
    }
    const distanceTiles = Math.hypot(
      playerGrid.x - coworker.gridPosition.x,
      playerGrid.y - coworker.gridPosition.y,
    );
    if (distanceTiles > radiusTiles) {
      continue;
    }

    consider({
      id: `coworker:${coworker.agent.id}`,
      kind: 'coworker',
      label: coworker.agent.name,
      gridPosition: coworker.gridPosition,
      worldX: coworker.worldX,
      worldY: coworker.worldY - 58,
      distanceTiles,
      agentId: coworker.agent.id,
      agentName: coworker.agent.name,
      agentRoleKey: coworker.agent.role_key,
    });
  }

  return nearest;
}
