import type { Agent, DeskPosition } from '@poh-company/shared';
import type { IsoPoint } from '@/features/office-canvas/isometric-math';

export type ControllableEntityKind = 'agent' | 'visitor';

/**
 * Shared contract implemented by both AI employee sprites (`AgentSprite`)
 * and live visitor avatars (`VisitorSprite`) so `AgentPlayerController`
 * can drive walking, click-to-move, camera tracking, and `[E]` interactions
 * uniformly without duplicating movement logic.
 */
export interface ControllableEntity {
  readonly id: string;
  readonly kind: ControllableEntityKind;
  readonly displayName: string;
  readonly accentColorHex: string;
  readonly avatarSrc: string;
  readonly agent?: Agent;
  getCurrentGridPosition(): DeskPosition;
  getDeskGridPosition(): DeskPosition;
  getWorldFocusPoint(): IsoPoint;
  getHeadAnchorWorldPos(): IsoPoint;
  setManualPosition(gx: number, gy: number, facingDir: 1 | -1, isMoving: boolean): void;
  setManualControlActive(active: boolean): void;
  finishManualReturnToDesk(): void;
}
