import {
  OFFICE_EMOTE_KEYS,
  type OfficeEmoteKey,
  type PresenceEmotePayload,
  type PresenceMovePayload,
  type PresencePeerMeta,
  type PresenceWarpOutPayload,
  type RemotePresencePeer,
  type UserAccessRole,
} from '@poh-company/shared';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

const MOVE_BROADCAST_THROTTLE_MS = 90;
const MOVE_DISTANCE_EPSILON = 0.04;
const MAX_REMOTE_PEERS = 20;
const MAX_DISPLAY_NAME_CHARS = 14;

const VALID_EMOTES: ReadonlySet<string> = new Set<string>(OFFICE_EMOTE_KEYS);
const FALLBACK_VISITOR_SKINS = ['guest-cyan', 'guest-amber', 'guest-rose', 'guest-mint'] as const;

function resolveFallbackSkinForSession(sessionId: string): string {
  let hash = 0;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash = (hash * 31 + sessionId.charCodeAt(i)) | 0;
  }
  return FALLBACK_VISITOR_SKINS[Math.abs(hash) % FALLBACK_VISITOR_SKINS.length] ?? 'guest-cyan';
}

export interface PublishLocalMoveInput {
  readonly controlledAgentId: string | null;
  readonly gridX: number;
  readonly gridY: number;
  readonly facingSign: 1 | -1;
  readonly isMoving: boolean;
}

export interface UseOfficePresenceOptions {
  readonly companyId: string | undefined;
  readonly userId: string | undefined;
  readonly role: UserAccessRole;
  readonly displayName: string;
  readonly skinKey: string | null;
  readonly initialGridX?: number;
  readonly initialGridY?: number;
  readonly onPeersSync?: (peers: readonly RemotePresencePeer[]) => void;
  readonly onPeerJoin?: (peer: RemotePresencePeer) => void;
  readonly onPeerLeave?: (sessionId: string) => void;
  readonly onRemoteMove?: (payload: PresenceMovePayload) => void;
  readonly onRemoteEmote?: (payload: PresenceEmotePayload) => void;
  readonly onRemoteWarpOut?: (sessionId: string) => void;
}

export interface UseOfficePresenceResult {
  readonly sessionId: string;
  readonly onlineCount: number;
  readonly remotePeers: readonly RemotePresencePeer[];
  readonly publishLocalMove: (input: PublishLocalMoveInput) => void;
  readonly broadcastEmote: (emote: OfficeEmoteKey, targetEntityId: string | null) => void;
  readonly broadcastWarpOut: () => void;
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeDisplayName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return 'Visitor';
  }
  return trimmed.length <= MAX_DISPLAY_NAME_CHARS
    ? trimmed
    : trimmed.slice(0, MAX_DISPLAY_NAME_CHARS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePeerMeta(raw: unknown): PresencePeerMeta | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.sessionId !== 'string' ||
    typeof raw.userId !== 'string' ||
    (raw.role !== 'owner' && raw.role !== 'visitor') ||
    typeof raw.displayName !== 'string' ||
    typeof raw.gridX !== 'number' ||
    typeof raw.gridY !== 'number' ||
    !Number.isFinite(raw.gridX) ||
    !Number.isFinite(raw.gridY) ||
    typeof raw.joinedAt !== 'number'
  ) {
    return null;
  }

  return {
    sessionId: raw.sessionId,
    userId: raw.userId,
    role: raw.role,
    displayName: sanitizeDisplayName(raw.displayName),
    skinKey: typeof raw.skinKey === 'string' && raw.skinKey.length > 0 ? raw.skinKey : null,
    controlledAgentId:
      typeof raw.controlledAgentId === 'string' && raw.controlledAgentId.length > 0
        ? raw.controlledAgentId
        : null,
    gridX: raw.gridX,
    gridY: raw.gridY,
    facingSign: raw.facingSign === -1 ? -1 : 1,
    joinedAt: raw.joinedAt,
  };
}

function parseMovePayload(raw: unknown): PresenceMovePayload | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.sessionId !== 'string' ||
    typeof raw.gridX !== 'number' ||
    typeof raw.gridY !== 'number' ||
    !Number.isFinite(raw.gridX) ||
    !Number.isFinite(raw.gridY)
  ) {
    return null;
  }
  return {
    sessionId: raw.sessionId,
    controlledAgentId:
      typeof raw.controlledAgentId === 'string' && raw.controlledAgentId.length > 0
        ? raw.controlledAgentId
        : null,
    gridX: raw.gridX,
    gridY: raw.gridY,
    facingSign: raw.facingSign === -1 ? -1 : 1,
    isMoving: raw.isMoving === true,
  };
}

function parseEmotePayload(raw: unknown): PresenceEmotePayload | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.sessionId !== 'string' ||
    typeof raw.emote !== 'string' ||
    !VALID_EMOTES.has(raw.emote)
  ) {
    return null;
  }
  return {
    sessionId: raw.sessionId,
    targetEntityId:
      typeof raw.targetEntityId === 'string' && raw.targetEntityId.length > 0
        ? raw.targetEntityId
        : null,
    emote: raw.emote as OfficeEmoteKey,
  };
}

function parseWarpOutPayload(raw: unknown): PresenceWarpOutPayload | null {
  if (!isRecord(raw) || typeof raw.sessionId !== 'string') {
    return null;
  }
  return { sessionId: raw.sessionId };
}

/**
 * Ephemeral RAM-only Supabase Realtime Presence & Throttled Broadcast hook
 * on dedicated channel `presence:company:${companyId}` (zero DB writes).
 */
export function useOfficePresence({
  companyId,
  userId,
  role,
  displayName,
  skinKey,
  initialGridX = 4.5,
  initialGridY = 8.15,
  onPeersSync,
  onPeerJoin,
  onPeerLeave,
  onRemoteMove,
  onRemoteEmote,
  onRemoteWarpOut,
}: UseOfficePresenceOptions): UseOfficePresenceResult {
  const sessionId = useMemo<string>(() => generateSessionId(), []);
  const joinedAt = useMemo<number>(() => Date.now(), []);
  const [onlineCount, setOnlineCount] = useState(1);
  const [remotePeers, setRemotePeers] = useState<readonly RemotePresencePeer[]>([]);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const isSubscribedRef = useRef(false);
  const hasCompletedInitialSyncRef = useRef(false);

  const localStateRef = useRef<{
    gridX: number;
    gridY: number;
    facingSign: 1 | -1;
    controlledAgentId: string | null;
    isMoving: boolean;
    skinKey: string | null;
  }>({
    gridX: initialGridX,
    gridY: initialGridY,
    facingSign: 1,
    controlledAgentId: null,
    isMoving: false,
    skinKey,
  });

  const lastBroadcastRef = useRef<{
    sentAtMs: number;
    gridX: number;
    gridY: number;
    facingSign: 1 | -1;
    isMoving: boolean;
    controlledAgentId: string | null;
  }>({
    sentAtMs: 0,
    gridX: initialGridX,
    gridY: initialGridY,
    facingSign: 1,
    isMoving: false,
    controlledAgentId: null,
  });

  const callbacksRef = useRef({
    onPeersSync,
    onPeerJoin,
    onPeerLeave,
    onRemoteMove,
    onRemoteEmote,
    onRemoteWarpOut,
  });
  callbacksRef.current = {
    onPeersSync,
    onPeerJoin,
    onPeerLeave,
    onRemoteMove,
    onRemoteEmote,
    onRemoteWarpOut,
  };

  const buildLocalTrackMeta = useCallback((): PresencePeerMeta => {
    const state = localStateRef.current;
    const resolvedSkinKey =
      role === 'visitor'
        ? (state.skinKey ?? resolveFallbackSkinForSession(sessionId))
        : null;
    return {
      sessionId,
      userId: userId ?? 'anonymous',
      role,
      displayName: sanitizeDisplayName(displayName),
      skinKey: resolvedSkinKey,
      controlledAgentId: state.controlledAgentId,
      gridX: Number(state.gridX.toFixed(2)),
      gridY: Number(state.gridY.toFixed(2)),
      facingSign: state.facingSign,
      joinedAt,
    };
  }, [displayName, joinedAt, role, sessionId, userId]);

  // Update tracked skinKey once resolved from OfficeScene (single track call, never per-frame)
  useEffect(() => {
    if (localStateRef.current.skinKey === skinKey) {
      return;
    }
    localStateRef.current.skinKey = skinKey;
    if (isSubscribedRef.current && channelRef.current !== null) {
      void channelRef.current.track(buildLocalTrackMeta());
    }
  }, [skinKey, buildLocalTrackMeta]);

  useEffect(() => {
    if (
      companyId === undefined ||
      companyId.length === 0 ||
      userId === undefined ||
      userId.length === 0
    ) {
      setOnlineCount(1);
      setRemotePeers([]);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;
    hasCompletedInitialSyncRef.current = false;
    isSubscribedRef.current = false;

    const channel = supabase.channel(`presence:company:${companyId}`, {
      config: {
        presence: { key: sessionId },
        broadcast: { self: false },
      },
    });
    channelRef.current = channel;

    const readCurrentPeers = (): {
      readonly totalCount: number;
      readonly remotes: RemotePresencePeer[];
    } => {
      const state = channel.presenceState<Record<string, unknown>>();
      const remoteBySession = new Map<string, RemotePresencePeer>();
      let includesSelf = false;

      for (const presences of Object.values(state)) {
        if (!Array.isArray(presences)) {
          continue;
        }
        for (const rawEntry of presences) {
          const parsed = parsePeerMeta(rawEntry);
          if (parsed === null) {
            continue;
          }
          if (parsed.sessionId === sessionId) {
            includesSelf = true;
            continue;
          }
          remoteBySession.set(parsed.sessionId, { ...parsed, isMoving: false });
        }
      }

      const sortedRemotes = Array.from(remoteBySession.values())
        .sort((a, b) => b.joinedAt - a.joinedAt)
        .slice(0, MAX_REMOTE_PEERS);

      const totalCount = remoteBySession.size + (includesSelf ? 1 : 1);
      return {
        totalCount: Math.max(1, totalCount),
        remotes: sortedRemotes,
      };
    };

    channel
      .on('presence', { event: 'sync' }, () => {
        if (!active) {
          return;
        }
        const { totalCount, remotes } = readCurrentPeers();
        setOnlineCount(totalCount);
        setRemotePeers(remotes);
        callbacksRef.current.onPeersSync?.(remotes);
        hasCompletedInitialSyncRef.current = true;
      })
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        if (!active || !hasCompletedInitialSyncRef.current || !Array.isArray(newPresences)) {
          return;
        }
        for (const rawEntry of newPresences) {
          const parsed = parsePeerMeta(rawEntry);
          if (parsed !== null && parsed.sessionId !== sessionId) {
            callbacksRef.current.onPeerJoin?.({ ...parsed, isMoving: false });
          }
        }
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        if (!active || !Array.isArray(leftPresences)) {
          return;
        }
        for (const rawEntry of leftPresences) {
          const parsed = parsePeerMeta(rawEntry);
          if (parsed !== null && parsed.sessionId !== sessionId) {
            callbacksRef.current.onPeerLeave?.(parsed.sessionId);
          }
        }
      })
      .on('broadcast', { event: 'presence:move' }, ({ payload }) => {
        if (!active) {
          return;
        }
        const parsed = parseMovePayload(payload);
        if (parsed !== null && parsed.sessionId !== sessionId) {
          callbacksRef.current.onRemoteMove?.(parsed);
        }
      })
      .on('broadcast', { event: 'presence:emote' }, ({ payload }) => {
        if (!active) {
          return;
        }
        const parsed = parseEmotePayload(payload);
        if (parsed !== null && parsed.sessionId !== sessionId) {
          callbacksRef.current.onRemoteEmote?.(parsed);
        }
      })
      .on('broadcast', { event: 'presence:warp_out' }, ({ payload }) => {
        if (!active) {
          return;
        }
        const parsed = parseWarpOutPayload(payload);
        if (parsed !== null && parsed.sessionId !== sessionId) {
          callbacksRef.current.onRemoteWarpOut?.(parsed.sessionId);
        }
      })
      .subscribe((status) => {
        if (!active) {
          return;
        }
        if (status === 'SUBSCRIBED') {
          isSubscribedRef.current = true;
          void channel.track(buildLocalTrackMeta());
        }
      });

    return () => {
      active = false;
      isSubscribedRef.current = false;
      channelRef.current = null;
      void channel.untrack();
      void supabase.removeChannel(channel);
    };
  }, [companyId, userId, sessionId, buildLocalTrackMeta]);

  const publishLocalMove = useCallback(
    (input: PublishLocalMoveInput): void => {
      const prevControlId = localStateRef.current.controlledAgentId;
      localStateRef.current.gridX = input.gridX;
      localStateRef.current.gridY = input.gridY;
      localStateRef.current.facingSign = input.facingSign;
      localStateRef.current.controlledAgentId = input.controlledAgentId;
      localStateRef.current.isMoving = input.isMoving;

      const channel = channelRef.current;
      if (!isSubscribedRef.current || channel === null) {
        return;
      }

      const controlChanged = prevControlId !== input.controlledAgentId;
      if (controlChanged) {
        // Update Presence state ONLY when Owner enters/exits AI Control Mode so latecomers see it
        void channel.track(buildLocalTrackMeta());
      }

      const last = lastBroadcastRef.current;
      const nowMs = performance.now();
      const dist = Math.hypot(input.gridX - last.gridX, input.gridY - last.gridY);
      const facingChanged = input.facingSign !== last.facingSign;
      const movingChanged = input.isMoving !== last.isMoving;
      const stoppedNow = last.isMoving && !input.isMoving;

      const shouldBypassThrottle = stoppedNow || controlChanged;
      const hasMeaningfulChange =
        dist > MOVE_DISTANCE_EPSILON || facingChanged || movingChanged || controlChanged;

      if (!hasMeaningfulChange) {
        return;
      }
      if (!shouldBypassThrottle && nowMs - last.sentAtMs < MOVE_BROADCAST_THROTTLE_MS) {
        return;
      }

      lastBroadcastRef.current = {
        sentAtMs: nowMs,
        gridX: input.gridX,
        gridY: input.gridY,
        facingSign: input.facingSign,
        isMoving: input.isMoving,
        controlledAgentId: input.controlledAgentId,
      };

      const payload: PresenceMovePayload = {
        sessionId,
        controlledAgentId: input.controlledAgentId,
        gridX: Number(input.gridX.toFixed(2)),
        gridY: Number(input.gridY.toFixed(2)),
        facingSign: input.facingSign,
        isMoving: input.isMoving,
      };

      void channel.send({
        type: 'broadcast',
        event: 'presence:move',
        payload,
      });
    },
    [buildLocalTrackMeta, sessionId],
  );

  const broadcastEmote = useCallback(
    (emote: OfficeEmoteKey, targetEntityId: string | null): void => {
      const channel = channelRef.current;
      if (!isSubscribedRef.current || channel === null) {
        return;
      }
      const payload: PresenceEmotePayload = {
        sessionId,
        targetEntityId,
        emote,
      };
      void channel.send({
        type: 'broadcast',
        event: 'presence:emote',
        payload,
      });
    },
    [sessionId],
  );

  const broadcastWarpOut = useCallback((): void => {
    const channel = channelRef.current;
    if (!isSubscribedRef.current || channel === null) {
      return;
    }
    const payload: PresenceWarpOutPayload = { sessionId };
    void channel.send({
      type: 'broadcast',
      event: 'presence:warp_out',
      payload,
    });
  }, [sessionId]);

  return {
    sessionId,
    onlineCount,
    remotePeers,
    publishLocalMove,
    broadcastEmote,
    broadcastWarpOut,
  };
}
