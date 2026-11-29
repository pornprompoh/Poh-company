import type { DeskPosition } from '@poh-company/shared';
import type { GridBounds } from '@/features/office-canvas/isometric-math';
import type { OfficePropKey } from '@/features/office-canvas/office-theme-registry';

export type FloorZoneKind = 'default' | 'ceo' | 'corridor';
export type PartitionKind = 'glass-left' | 'glass-right' | 'low-left' | 'low-right';

export interface FloorplanPartitionSegment {
  readonly kind: PartitionKind;
  /** Grid coordinate of the edge anchor: left-axis uses (gx, gy + 0.5), right-axis uses (gx + 0.5, gy). */
  readonly gx: number;
  readonly gy: number;
}

export interface FloorplanDoorPlacement {
  readonly id: string;
  readonly axis: 'left' | 'right';
  readonly gx: number;
  readonly gy: number;
  readonly triggerRadius: number;
}

export interface FloorplanPropPlacement {
  readonly prop: OfficePropKey;
  readonly gx: number;
  readonly gy: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

export interface DepartmentZoneSpec {
  readonly roleKey: string;
  readonly zoneLabel: string;
  readonly accentHex: string;
  readonly deskPosition: DeskPosition;
  readonly handoffStandPosition: DeskPosition;
  readonly entryWaypoint: DeskPosition;
  readonly isCeoExecutiveDesk?: boolean;
  readonly requiresCeoDoor?: boolean;
  readonly labelAnchor: DeskPosition;
}

export interface OfficeFloorplan {
  readonly bounds: GridBounds;
  readonly ceoRoomBounds: GridBounds;
  readonly corridorAxisX: number;
  readonly corridorAxisYTop: number;
  readonly corridorAxisYBottom: number;
  readonly ceoDoorInsideWaypoint: DeskPosition;
  readonly ceoDoorOutsideWaypoint: DeskPosition;
  readonly visitorSpawnGrid: DeskPosition;
  readonly wallSignPlacement: { readonly gx: number; readonly gy: number };
  readonly partitions: readonly FloorplanPartitionSegment[];
  readonly doors: readonly FloorplanDoorPlacement[];
  readonly props: readonly FloorplanPropPlacement[];
  readonly zones: readonly DepartmentZoneSpec[];
  readonly overflowSlots: readonly {
    readonly deskPosition: DeskPosition;
    readonly handoffStandPosition: DeskPosition;
    readonly entryWaypoint: DeskPosition;
  }[];
}

const CEO_ROOM_BOUNDS: GridBounds = { minX: 0, maxX: 3, minY: 0, maxY: 3 };

/**
 * 12x10 Zoned Isometric Office Blueprint inspired by POH SOFTWARE HOUSE:
 * - Upper-Left (0..3, 0..3): Glass-walled CEO Executive Suite with wood floor & auto door at (4, 2)
 * - Upper-Mid  (5..7, 0..3): PM / BA Zone with Kanban board & water cooler
 * - Upper-Right(8..11, 0..3): System Architect Zone with Blueprint board & "POH SOFTWARE HOUSE" wall sign
 * - Mid-Left   (0..3, 5..6): UI/UX Designer Zone with Wireframe board
 * - Mid-Center (5..7, 5..6): Frontend Dev Core Floor
 * - Mid-Right  (8..11, 5..6): Backend Dev Core Floor
 * - Low-Left   (0..3, 8..9): QA / Test Engineer Zone
 * - Low-Center (5..7, 8..9): Visual Reviewer Zone
 * - Low-Right  (8..11, 8..9): DevOps / Release Server Corner
 * - Corridors: Vertical spine gx=4 (gy 0..9) + Horizontal spines gy=4 & gy=7 (gx 0..11)
 */
export const ZONED_OFFICE_FLOORPLAN: OfficeFloorplan = {
  bounds: { minX: 0, maxX: 11, minY: 0, maxY: 9 },
  ceoRoomBounds: CEO_ROOM_BOUNDS,
  corridorAxisX: 4.5,
  corridorAxisYTop: 4.5,
  corridorAxisYBottom: 7.5,
  ceoDoorInsideWaypoint: { x: 3.25, y: 2.5 },
  ceoDoorOutsideWaypoint: { x: 4.5, y: 2.5 },
  visitorSpawnGrid: { x: 4.5, y: 8.15 },
  wallSignPlacement: { gx: 8.6, gy: 0 },
  partitions: [
    // CEO Glass Wall (front-right edge gx=4, with door gap at gy=2)
    { kind: 'glass-left', gx: 4, gy: 0 },
    { kind: 'glass-left', gx: 4, gy: 1 },
    { kind: 'glass-left', gx: 4, gy: 3 },
    // CEO Glass Wall (front-left edge gy=4, gx=0..3)
    { kind: 'glass-right', gx: 0, gy: 4 },
    { kind: 'glass-right', gx: 1, gy: 4 },
    { kind: 'glass-right', gx: 2, gy: 4 },
    { kind: 'glass-right', gx: 3, gy: 4 },

    // Low cubicle divider between PM/BA and System Architect
    { kind: 'low-left', gx: 8, gy: 1 },
    { kind: 'low-left', gx: 8, gy: 2 },

    // Low cubicle dividers framing Mid-Row (UI/UX, Frontend, Backend)
    { kind: 'low-right', gx: 0, gy: 7 },
    { kind: 'low-right', gx: 1, gy: 7 },
    { kind: 'low-right', gx: 2, gy: 7 },
    { kind: 'low-left', gx: 8, gy: 5 },
    { kind: 'low-left', gx: 8, gy: 6 },
    { kind: 'low-right', gx: 5, gy: 7 },
    { kind: 'low-right', gx: 6, gy: 7 },
    { kind: 'low-right', gx: 9, gy: 7 },
    { kind: 'low-right', gx: 10, gy: 7 },

    // Low cubicle dividers framing Lower-Row (QA, Visual, DevOps)
    { kind: 'low-left', gx: 8, gy: 8 },
    { kind: 'low-left', gx: 8, gy: 9 },
  ],
  doors: [
    {
      id: 'ceo-glass-door',
      axis: 'left',
      gx: 4,
      gy: 2,
      triggerRadius: 1.65,
    },
  ],
  props: [
    // CEO Executive Suite props
    { prop: 'trophyShelf', gx: 1, gy: 0, offsetY: -6 },
    { prop: 'plant', gx: 0, gy: 3 },

    // PM / BA zone props
    { prop: 'whiteboardKanban', gx: 6, gy: 0, offsetY: -4 },
    { prop: 'waterCooler', gx: 5, gy: 3 },

    // System Architect zone props
    { prop: 'blueprintBoard', gx: 10, gy: 0, offsetY: -4 },
    { prop: 'plant', gx: 11, gy: 1 },

    // UI/UX Designer zone props
    { prop: 'whiteboardWireframe', gx: 0, gy: 5, offsetX: -4 },
    { prop: 'plant', gx: 0, gy: 6 },

    // QA / Test Engineer zone props
    { prop: 'waterCooler', gx: 3, gy: 8 },
    { prop: 'plant', gx: 0, gy: 9 },

    // DevOps / Release server corner props
    { prop: 'serverRack', gx: 11, gy: 7 },
    { prop: 'serverRack', gx: 11, gy: 8 },
    { prop: 'serverRack', gx: 11, gy: 9 },
    { prop: 'coffeeStation', gx: 8, gy: 9 },

    // Main entrance interactive suggestion mailbox
    { prop: 'mailbox', gx: 4, gy: 9 },
  ],
  zones: [
    {
      roleKey: 'ceo_manager',
      zoneLabel: 'CEO / MANAGER',
      accentHex: '#F59E0B',
      deskPosition: { x: 1.8, y: 1.8 },
      handoffStandPosition: { x: 2.7, y: 2.3 },
      entryWaypoint: { x: 4.5, y: 2.5 },
      isCeoExecutiveDesk: true,
      requiresCeoDoor: true,
      labelAnchor: { x: 1.8, y: 0.4 },
    },
    {
      roleKey: 'pm_ba',
      zoneLabel: 'PM / BA',
      accentHex: '#38BDF8',
      deskPosition: { x: 6.2, y: 1.9 },
      handoffStandPosition: { x: 5.5, y: 2.4 },
      entryWaypoint: { x: 4.5, y: 2.5 },
      labelAnchor: { x: 6.2, y: 0.5 },
    },
    {
      roleKey: 'architect',
      zoneLabel: 'SYSTEM ARCHITECT',
      accentHex: '#818CF8',
      deskPosition: { x: 9.6, y: 2.0 },
      handoffStandPosition: { x: 9.2, y: 3.1 },
      entryWaypoint: { x: 9.5, y: 4.5 },
      labelAnchor: { x: 9.6, y: 0.6 },
    },
    {
      roleKey: 'ui_designer',
      zoneLabel: 'UI/UX DESIGNER',
      accentHex: '#EC4899',
      deskPosition: { x: 1.9, y: 5.6 },
      handoffStandPosition: { x: 2.4, y: 5.0 },
      entryWaypoint: { x: 2.2, y: 4.5 },
      labelAnchor: { x: 1.8, y: 4.9 },
    },
    {
      roleKey: 'frontend_dev',
      zoneLabel: 'FRONTEND DEV',
      accentHex: '#22C55E',
      deskPosition: { x: 6.1, y: 5.7 },
      handoffStandPosition: { x: 5.5, y: 5.0 },
      entryWaypoint: { x: 5.8, y: 4.5 },
      labelAnchor: { x: 6.1, y: 4.9 },
    },
    {
      roleKey: 'backend_dev',
      zoneLabel: 'BACKEND DEV',
      accentHex: '#14B8A6',
      deskPosition: { x: 9.6, y: 5.7 },
      handoffStandPosition: { x: 9.2, y: 5.0 },
      entryWaypoint: { x: 9.4, y: 4.5 },
      labelAnchor: { x: 9.6, y: 4.9 },
    },
    {
      roleKey: 'qa_engineer',
      zoneLabel: 'QA / TEST',
      accentHex: '#F97316',
      deskPosition: { x: 1.7, y: 8.6 },
      handoffStandPosition: { x: 2.1, y: 7.9 },
      entryWaypoint: { x: 2.1, y: 7.5 },
      labelAnchor: { x: 1.7, y: 7.9 },
    },
    {
      roleKey: 'visual_reviewer',
      zoneLabel: 'VISUAL REVIEWER',
      accentHex: '#A855F7',
      deskPosition: { x: 6.1, y: 8.6 },
      handoffStandPosition: { x: 5.6, y: 7.9 },
      entryWaypoint: { x: 5.8, y: 7.5 },
      labelAnchor: { x: 6.1, y: 7.9 },
    },
    {
      roleKey: 'devops_release',
      zoneLabel: 'DEVOPS / RELEASE',
      accentHex: '#06B6D4',
      deskPosition: { x: 9.5, y: 8.5 },
      handoffStandPosition: { x: 9.1, y: 7.9 },
      entryWaypoint: { x: 9.2, y: 7.5 },
      labelAnchor: { x: 9.5, y: 7.9 },
    },
  ],
  overflowSlots: [
    {
      deskPosition: { x: 7.1, y: 3.1 },
      handoffStandPosition: { x: 6.6, y: 3.8 },
      entryWaypoint: { x: 6.8, y: 4.5 },
    },
    {
      deskPosition: { x: 10.6, y: 3.2 },
      handoffStandPosition: { x: 10.2, y: 3.9 },
      entryWaypoint: { x: 10.2, y: 4.5 },
    },
    {
      deskPosition: { x: 3.1, y: 6.0 },
      handoffStandPosition: { x: 3.6, y: 5.3 },
      entryWaypoint: { x: 3.6, y: 4.5 },
    },
    {
      deskPosition: { x: 7.1, y: 6.1 },
      handoffStandPosition: { x: 6.6, y: 6.8 },
      entryWaypoint: { x: 6.8, y: 7.5 },
    },
    {
      deskPosition: { x: 3.1, y: 9.0 },
      handoffStandPosition: { x: 3.6, y: 8.2 },
      entryWaypoint: { x: 3.6, y: 7.5 },
    },
    {
      deskPosition: { x: 7.2, y: 9.0 },
      handoffStandPosition: { x: 6.8, y: 8.2 },
      entryWaypoint: { x: 6.8, y: 7.5 },
    },
  ],
};

export interface ResolvedAgentSeat {
  readonly deskPosition: DeskPosition;
  readonly handoffStandPosition: DeskPosition;
  readonly entryWaypoint: DeskPosition;
  readonly isCeoExecutiveDesk: boolean;
  readonly requiresCeoDoor: boolean;
}

export function classifyFloorTileKind(
  gx: number,
  gy: number,
  floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
): FloorZoneKind {
  const ceo = floorplan.ceoRoomBounds;
  if (gx >= ceo.minX && gx <= ceo.maxX && gy >= ceo.minY && gy <= ceo.maxY) {
    return 'ceo';
  }
  if (
    gx === Math.floor(floorplan.corridorAxisX) ||
    gy === Math.floor(floorplan.corridorAxisYTop) ||
    gy === Math.floor(floorplan.corridorAxisYBottom)
  ) {
    return 'corridor';
  }
  return 'default';
}

export function resolveAgentSeatOnFloorplan(
  roleKey: string,
  overflowIndex: number,
  floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
): ResolvedAgentSeat {
  const matched = floorplan.zones.find((zone) => zone.roleKey === roleKey);
  if (matched !== undefined) {
    return {
      deskPosition: { ...matched.deskPosition },
      handoffStandPosition: { ...matched.handoffStandPosition },
      entryWaypoint: { ...matched.entryWaypoint },
      isCeoExecutiveDesk: matched.isCeoExecutiveDesk === true,
      requiresCeoDoor: matched.requiresCeoDoor === true,
    };
  }

  const slot = floorplan.overflowSlots[overflowIndex % floorplan.overflowSlots.length]!;
  return {
    deskPosition: { ...slot.deskPosition },
    handoffStandPosition: { ...slot.handoffStandPosition },
    entryWaypoint: { ...slot.entryWaypoint },
    isCeoExecutiveDesk: false,
    requiresCeoDoor: false,
  };
}

function appendUniqueWaypoint(path: DeskPosition[], pt: DeskPosition): void {
  const prev = path[path.length - 1];
  if (prev !== undefined && Math.hypot(prev.x - pt.x, prev.y - pt.y) < 0.08) {
    return;
  }
  path.push({ x: pt.x, y: pt.y });
}

/**
 * Computes an obstacle-aware multi-waypoint corridor route from sender seat to target seat.
 * Guarantees any path entering or leaving the CEO glass suite passes strictly through the CEO glass door.
 */
export function computeCorridorWaypoints(
  fromSeat: ResolvedAgentSeat,
  toSeat: ResolvedAgentSeat,
  floorplan: OfficeFloorplan = ZONED_OFFICE_FLOORPLAN,
): readonly DeskPosition[] {
  const waypoints: DeskPosition[] = [];
  const spineX = floorplan.corridorAxisX;

  // 1. Exit source zone cleanly onto corridor
  if (fromSeat.requiresCeoDoor) {
    appendUniqueWaypoint(waypoints, floorplan.ceoDoorInsideWaypoint);
    appendUniqueWaypoint(waypoints, { x: 4.0, y: floorplan.ceoDoorInsideWaypoint.y });
    appendUniqueWaypoint(waypoints, floorplan.ceoDoorOutsideWaypoint);
  } else {
    appendUniqueWaypoint(waypoints, fromSeat.entryWaypoint);
  }

  const fromCorridor = fromSeat.requiresCeoDoor
    ? floorplan.ceoDoorOutsideWaypoint
    : fromSeat.entryWaypoint;
  const toCorridor = toSeat.requiresCeoDoor
    ? floorplan.ceoDoorOutsideWaypoint
    : toSeat.entryWaypoint;

  // 2. Traverse corridor spines without crossing walls or cubicles
  const sameHorizontalCorridor = Math.abs(fromCorridor.y - toCorridor.y) < 0.25;
  const sameVerticalCorridor = Math.abs(fromCorridor.x - toCorridor.x) < 0.25;

  if (sameHorizontalCorridor || sameVerticalCorridor) {
    appendUniqueWaypoint(waypoints, toCorridor);
  } else {
    appendUniqueWaypoint(waypoints, { x: spineX, y: fromCorridor.y });
    appendUniqueWaypoint(waypoints, { x: spineX, y: toCorridor.y });
    appendUniqueWaypoint(waypoints, toCorridor);
  }

  // 3. Enter destination zone (passing through CEO glass door if destination is CEO)
  if (toSeat.requiresCeoDoor) {
    appendUniqueWaypoint(waypoints, { x: 4.0, y: floorplan.ceoDoorInsideWaypoint.y });
    appendUniqueWaypoint(waypoints, floorplan.ceoDoorInsideWaypoint);
  }

  appendUniqueWaypoint(waypoints, toSeat.handoffStandPosition);
  return waypoints;
}
