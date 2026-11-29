import type { UserAccessRole } from './visitor.js';

export type OfficeEmoteKey = 'wave' | 'thumbs_up' | 'coffee' | 'fire' | 'heart';

export const OFFICE_EMOTE_KEYS: readonly OfficeEmoteKey[] = [
  'wave',
  'thumbs_up',
  'coffee',
  'fire',
  'heart',
] as const;

export interface PresencePeerMeta {
  readonly sessionId: string;
  readonly userId: string;
  readonly role: UserAccessRole;
  readonly displayName: string;
  readonly skinKey: string | null;
  readonly controlledAgentId: string | null;
  readonly gridX: number;
  readonly gridY: number;
  readonly facingSign: 1 | -1;
  readonly joinedAt: number;
}

export interface PresenceMovePayload {
  readonly sessionId: string;
  readonly controlledAgentId: string | null;
  readonly gridX: number;
  readonly gridY: number;
  readonly facingSign: 1 | -1;
  readonly isMoving: boolean;
}

export interface PresenceEmotePayload {
  readonly sessionId: string;
  readonly targetEntityId: string | null;
  readonly emote: OfficeEmoteKey;
}

export interface PresenceWarpOutPayload {
  readonly sessionId: string;
}

export interface RemotePresencePeer extends PresencePeerMeta {
  readonly isMoving: boolean;
}
