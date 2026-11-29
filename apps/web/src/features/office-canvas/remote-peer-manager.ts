import type {
  DeskPosition,
  PresenceMovePayload,
  RemotePresencePeer,
} from '@poh-company/shared';
import type { Container } from 'pixi.js';
import type { AgentSprite } from '@/features/office-canvas/agent-sprite';
import type { FootstepDustLayer } from '@/features/office-canvas/footstep-dust-layer';
import type { IsoPoint } from '@/features/office-canvas/isometric-math';
import type { OfficeFloorplan } from '@/features/office-canvas/office-floorplan';
import { resolveFloorSurface } from '@/features/office-canvas/office-interaction';
import type { OfficeAnchor, OfficeThemeId } from '@/features/office-canvas/office-theme-registry';
import {
  getCachedVisitorTextures,
  isVisitorSkinKey,
  loadVisitorSkinTextures,
  pickDeterministicVisitorSkin,
  type LoadedFxAssets,
  type VisitorSkinKey,
} from '@/features/office-canvas/pixel-asset-loader';
import { VisitorSprite } from '@/features/office-canvas/visitor-sprite';
import type { WarpEffectLayer } from '@/features/office-canvas/warp-effect-layer';

const MAX_RENDERED_REMOTE_PEERS = 20;
const INTERPOLATION_RATE = 12;
const ARRIVAL_EPSILON = 0.035;
const REMOTE_DUST_STRIDE_TILES = 0.75;

interface RemoteVisitorEntry {
  readonly sessionId: string;
  readonly entityId: string;
  readonly displayName: string;
  skinKey: VisitorSkinKey;
  readonly joinedAt: number;
  sprite: VisitorSprite | null;
  currentX: number;
  currentY: number;
  targetX: number;
  targetY: number;
  facingSign: 1 | -1;
  remoteIsMoving: boolean;
  strideAcc: number;
  warpingIn: boolean;
  warpingOut: boolean;
  disposed: boolean;
}

interface RemoteOwnerControlEntry {
  readonly sessionId: string;
  agentId: string;
  currentX: number;
  currentY: number;
  targetX: number;
  targetY: number;
  facingSign: 1 | -1;
  remoteIsMoving: boolean;
}

export interface RemotePeerManagerOptions {
  readonly floorplan: OfficeFloorplan;
  readonly warpEffectLayer: WarpEffectLayer;
  readonly footstepDustLayer: FootstepDustLayer;
  readonly getEntityLayer: () => Container | null;
  readonly getOverlayLabelLayer: () => Container | null;
  readonly getThemeId: () => OfficeThemeId;
  readonly getFxAssets: () => LoadedFxAssets | null;
  readonly getCharacterAnchor: () => OfficeAnchor | undefined;
  readonly resolveAgentSprite: (agentId: string) => AgentSprite | undefined;
  readonly isAgentLocallyControlled: (agentId: string) => boolean;
  readonly onRemoteWarpSound?: (kind: 'in' | 'out') => void;
}

function resolvePeerSkinKey(raw: string | null, sessionId: string): VisitorSkinKey {
  if (isVisitorSkinKey(raw)) {
    return raw;
  }
  return pickDeterministicVisitorSkin(sessionId);
}

export function toRemoteVisitorEntityId(sessionId: string): string {
  return `remote:${sessionId}`;
}

/**
 * Manages live multiplayer remote peers inside the PixiJS scene:
 * - Spawns up to 20 interpolated `VisitorSprite` avatars with Warp-In / Warp-Out VFX,
 *   subtle footstep dust, and `DoorSprite` trigger coordinates.
 * - Synchronizes AI employee movement when a remote Owner enters Control Mode.
 */
export class RemotePeerManager {
  private readonly floorplan: OfficeFloorplan;
  private readonly warpEffectLayer: WarpEffectLayer;
  private readonly footstepDustLayer: FootstepDustLayer;
  private readonly getEntityLayer: () => Container | null;
  private readonly getOverlayLabelLayer: () => Container | null;
  private readonly getThemeId: () => OfficeThemeId;
  private readonly getFxAssets: () => LoadedFxAssets | null;
  private readonly getCharacterAnchor: () => OfficeAnchor | undefined;
  private readonly resolveAgentSprite: (agentId: string) => AgentSprite | undefined;
  private readonly isAgentLocallyControlled: (agentId: string) => boolean;
  private readonly onRemoteWarpSound?: (kind: 'in' | 'out') => void;

  private readonly visitorsBySession = new Map<string, RemoteVisitorEntry>();
  private readonly ownerControlsBySession = new Map<string, RemoteOwnerControlEntry>();
  private readonly latestPeersBySession = new Map<string, RemotePresencePeer>();

  public constructor(options: RemotePeerManagerOptions) {
    this.floorplan = options.floorplan;
    this.warpEffectLayer = options.warpEffectLayer;
    this.footstepDustLayer = options.footstepDustLayer;
    this.getEntityLayer = options.getEntityLayer;
    this.getOverlayLabelLayer = options.getOverlayLabelLayer;
    this.getThemeId = options.getThemeId;
    this.getFxAssets = options.getFxAssets;
    this.getCharacterAnchor = options.getCharacterAnchor;
    this.resolveAgentSprite = options.resolveAgentSprite;
    this.isAgentLocallyControlled = options.isAgentLocallyControlled;
    this.onRemoteWarpSound = options.onRemoteWarpSound;
  }

  public syncPeers(peers: readonly RemotePresencePeer[]): void {
    const capped = [...peers]
      .sort((a, b) => b.joinedAt - a.joinedAt)
      .slice(0, MAX_RENDERED_REMOTE_PEERS);

    const activeIds = new Set<string>();
    for (const peer of capped) {
      activeIds.add(peer.sessionId);
      this.latestPeersBySession.set(peer.sessionId, peer);

      if (peer.role === 'visitor') {
        const existing = this.visitorsBySession.get(peer.sessionId);
        if (existing === undefined) {
          this.spawnRemoteVisitor(peer, false);
        } else if (!existing.warpingOut) {
          existing.targetX = peer.gridX;
          existing.targetY = peer.gridY;
          existing.facingSign = peer.facingSign;
          // Hot-swap visitor skin live if Presence synced a real skinKey after initial spawn
          const resolvedSkin = resolvePeerSkinKey(peer.skinKey, peer.sessionId);
          if (isVisitorSkinKey(peer.skinKey) && resolvedSkin !== existing.skinKey) {
            existing.skinKey = resolvedSkin;
            this.hydrateVisitorSpriteSkin(existing, resolvedSkin);
          }
        }
      } else if (peer.role === 'owner') {
        this.syncRemoteOwnerControl(
          peer.sessionId,
          peer.controlledAgentId,
          peer.gridX,
          peer.gridY,
          peer.facingSign,
          peer.isMoving,
        );
      }
    }

    // Remove peers no longer present in the sync snapshot
    for (const sessionId of Array.from(this.latestPeersBySession.keys())) {
      if (!activeIds.has(sessionId)) {
        this.latestPeersBySession.delete(sessionId);
        this.triggerWarpOutAndRemove(sessionId);
      }
    }
  }

  public handlePeerJoin(peer: RemotePresencePeer): void {
    this.latestPeersBySession.set(peer.sessionId, peer);
    if (peer.role === 'visitor') {
      const existing = this.visitorsBySession.get(peer.sessionId);
      if (existing === undefined && this.visitorsBySession.size < MAX_RENDERED_REMOTE_PEERS) {
        this.spawnRemoteVisitor(peer, true);
      }
    } else if (peer.role === 'owner' && peer.controlledAgentId !== null) {
      this.syncRemoteOwnerControl(
        peer.sessionId,
        peer.controlledAgentId,
        peer.gridX,
        peer.gridY,
        peer.facingSign,
        peer.isMoving,
      );
    }
  }

  public applyRemoteMove(payload: PresenceMovePayload): void {
    const visitor = this.visitorsBySession.get(payload.sessionId);
    if (visitor !== undefined && !visitor.warpingOut) {
      visitor.targetX = payload.gridX;
      visitor.targetY = payload.gridY;
      visitor.facingSign = payload.facingSign;
      visitor.remoteIsMoving = payload.isMoving;
      return;
    }

    const meta = this.latestPeersBySession.get(payload.sessionId);
    if (meta?.role === 'owner' || payload.controlledAgentId !== null) {
      this.syncRemoteOwnerControl(
        payload.sessionId,
        payload.controlledAgentId,
        payload.gridX,
        payload.gridY,
        payload.facingSign,
        payload.isMoving,
      );
    }
  }

  public triggerWarpOutAndRemove(sessionId: string): void {
    this.releaseRemoteOwnerControl(sessionId);

    const entry = this.visitorsBySession.get(sessionId);
    if (entry === undefined || entry.warpingOut || entry.disposed) {
      return;
    }

    entry.warpingOut = true;
    const sprite = entry.sprite;
    if (sprite === null) {
      this.disposeVisitorEntry(entry);
      return;
    }

    const anchor = sprite.getHeadAnchorWorldPos();
    this.onRemoteWarpSound?.('out');
    void this.warpEffectLayer
      .playWarpOut(anchor.x, anchor.y, this.getThemeId(), (progress) => {
        if (entry.disposed || entry.sprite !== sprite) {
          return;
        }
        const scaleX = Math.max(0.22, 1 - progress * 0.72);
        const scaleY = 1 + progress * 0.85;
        const offsetY = -progress * 42;
        const alpha = Math.max(0, 1 - progress * 1.18);
        sprite.setWarpVisual(alpha, scaleX, scaleY, offsetY);
      })
      .then(() => {
        this.disposeVisitorEntry(entry);
      });
  }

  /**
   * Re-mounts existing remote visitor sprites cleanly after an OfficeScene rebuild.
   */
  public remountAfterSceneRebuild(): void {
    const entityLayer = this.getEntityLayer();
    const overlayLayer = this.getOverlayLabelLayer();
    if (entityLayer === null || overlayLayer === null) {
      return;
    }

    const snapshot = Array.from(this.latestPeersBySession.values());
    this.clearVisualSpritesOnly();
    for (const peer of snapshot) {
      if (peer.role === 'visitor') {
        const prev = this.visitorsBySession.get(peer.sessionId);
        const updatedPeer: RemotePresencePeer =
          prev !== undefined
            ? {
                ...peer,
                gridX: prev.currentX,
                gridY: prev.currentY,
                facingSign: prev.facingSign,
              }
            : peer;
        this.visitorsBySession.delete(peer.sessionId);
        this.spawnRemoteVisitor(updatedPeer, false);
      }
    }
  }

  public resolveHeadAnchorForRemote(sessionId: string, targetEntityId: string | null): IsoPoint | null {
    if (targetEntityId !== null) {
      const agent = this.resolveAgentSprite(targetEntityId);
      if (agent !== undefined) {
        return agent.getHeadAnchorWorldPos();
      }
    }
    const visitor = this.visitorsBySession.get(sessionId);
    if (visitor?.sprite !== null && visitor?.sprite !== undefined) {
      return visitor.sprite.getHeadAnchorWorldPos();
    }
    const ownerControl = this.ownerControlsBySession.get(sessionId);
    if (ownerControl !== undefined) {
      return this.resolveAgentSprite(ownerControl.agentId)?.getHeadAnchorWorldPos() ?? null;
    }
    return null;
  }

  public resolveHeadAnchorByEntityId(entityId: string): IsoPoint | null {
    if (!entityId.startsWith('remote:')) {
      return null;
    }
    const sessionId = entityId.slice('remote:'.length);
    const visitor = this.visitorsBySession.get(sessionId);
    return visitor?.sprite?.getHeadAnchorWorldPos() ?? null;
  }

  public getActiveWalkingPositions(): readonly DeskPosition[] {
    const positions: DeskPosition[] = [];
    for (const entry of this.visitorsBySession.values()) {
      if (!entry.disposed && !entry.warpingOut && entry.sprite !== null) {
        positions.push({ x: entry.currentX, y: entry.currentY });
      }
    }
    for (const ctrl of this.ownerControlsBySession.values()) {
      positions.push({ x: ctrl.currentX, y: ctrl.currentY });
    }
    return positions;
  }

  public tick(deltaSec: number): void {
    const lerpFactor = 1 - Math.exp(-INTERPOLATION_RATE * deltaSec);

    // 1. Interpolate remote visitors + spawn subtle footstep dust
    for (const entry of this.visitorsBySession.values()) {
      if (entry.disposed || entry.sprite === null) {
        continue;
      }

      if (!entry.warpingOut) {
        const dx = entry.targetX - entry.currentX;
        const dy = entry.targetY - entry.currentY;
        const dist = Math.hypot(dx, dy);

        let movedThisFrame = 0;
        if (dist > ARRIVAL_EPSILON) {
          const nextX = entry.currentX + dx * lerpFactor;
          const nextY = entry.currentY + dy * lerpFactor;
          movedThisFrame = Math.hypot(nextX - entry.currentX, nextY - entry.currentY);
          entry.currentX = nextX;
          entry.currentY = nextY;
        } else {
          entry.currentX = entry.targetX;
          entry.currentY = entry.targetY;
        }

        const visuallyMoving = entry.remoteIsMoving || dist > ARRIVAL_EPSILON;
        entry.sprite.setManualPosition(
          entry.currentX,
          entry.currentY,
          entry.facingSign,
          visuallyMoving,
        );

        if (movedThisFrame > 0.002) {
          entry.strideAcc += movedThisFrame;
          if (entry.strideAcc >= REMOTE_DUST_STRIDE_TILES) {
            entry.strideAcc %= REMOTE_DUST_STRIDE_TILES;
            const surface = resolveFloorSurface(
              entry.currentX,
              entry.currentY,
              this.floorplan,
              this.getThemeId(),
            );
            this.footstepDustLayer.spawnDust(
              entry.sprite.container.position.x,
              entry.sprite.container.position.y,
              surface,
              true,
            );
          }
        }
      }

      entry.sprite.tick(deltaSec);
    }

    // 2. Interpolate remote Owner-controlled AI employees
    for (const ctrl of this.ownerControlsBySession.values()) {
      if (this.isAgentLocallyControlled(ctrl.agentId)) {
        continue;
      }
      const agentSprite = this.resolveAgentSprite(ctrl.agentId);
      if (agentSprite === undefined || agentSprite.getState() === 'walk_handoff') {
        continue;
      }

      const dx = ctrl.targetX - ctrl.currentX;
      const dy = ctrl.targetY - ctrl.currentY;
      const dist = Math.hypot(dx, dy);
      if (dist > ARRIVAL_EPSILON) {
        ctrl.currentX += dx * lerpFactor;
        ctrl.currentY += dy * lerpFactor;
      } else {
        ctrl.currentX = ctrl.targetX;
        ctrl.currentY = ctrl.targetY;
      }

      agentSprite.setManualControlActive(true);
      agentSprite.setManualPosition(
        ctrl.currentX,
        ctrl.currentY,
        ctrl.facingSign,
        ctrl.remoteIsMoving || dist > ARRIVAL_EPSILON,
      );
    }
  }

  public clearVisualSpritesOnly(): void {
    for (const entry of this.visitorsBySession.values()) {
      if (entry.sprite !== null) {
        entry.sprite.destroy();
        entry.sprite = null;
      }
    }
  }

  public destroy(): void {
    for (const sessionId of Array.from(this.ownerControlsBySession.keys())) {
      this.releaseRemoteOwnerControl(sessionId);
    }
    for (const entry of Array.from(this.visitorsBySession.values())) {
      this.disposeVisitorEntry(entry);
    }
    this.latestPeersBySession.clear();
  }

  private hydrateVisitorSpriteSkin(
    entry: RemoteVisitorEntry,
    skinKey: VisitorSkinKey,
  ): void {
    const cached = getCachedVisitorTextures(skinKey);
    if (cached !== null && cached.idle !== null && entry.sprite !== null) {
      entry.sprite.applyTextures(cached);
      return;
    }

    void loadVisitorSkinTextures(skinKey).then((loaded) => {
      if (
        entry.disposed ||
        entry.warpingOut ||
        entry.sprite === null ||
        entry.skinKey !== skinKey ||
        loaded.idle === null
      ) {
        return;
      }
      entry.sprite.applyTextures(loaded);
    });
  }

  private spawnRemoteVisitor(peer: RemotePresencePeer, playWarpIn: boolean): void {
    const skinKey = resolvePeerSkinKey(peer.skinKey, peer.sessionId);
    const entry: RemoteVisitorEntry = {
      sessionId: peer.sessionId,
      entityId: toRemoteVisitorEntityId(peer.sessionId),
      displayName: peer.displayName,
      skinKey,
      joinedAt: peer.joinedAt,
      sprite: null,
      currentX: peer.gridX,
      currentY: peer.gridY,
      targetX: peer.gridX,
      targetY: peer.gridY,
      facingSign: peer.facingSign,
      remoteIsMoving: peer.isMoving,
      strideAcc: 0,
      warpingIn: playWarpIn,
      warpingOut: false,
      disposed: false,
    };

    this.visitorsBySession.set(peer.sessionId, entry);

    const mountWithTextures = (textures: ReturnType<typeof getCachedVisitorTextures>): void => {
      if (entry.disposed || entry.warpingOut) {
        return;
      }
      const entityLayer = this.getEntityLayer();
      const overlayLayer = this.getOverlayLabelLayer();
      if (entityLayer === null || overlayLayer === null) {
        return;
      }

      const sprite = new VisitorSprite({
        id: entry.entityId,
        displayName: entry.displayName,
        skinKey: entry.skinKey,
        spawnPosition: { x: entry.currentX, y: entry.currentY },
        textures,
        fxTextures: this.getFxAssets(),
        characterAnchor: this.getCharacterAnchor(),
        isRemote: true,
      });

      entry.sprite = sprite;
      entityLayer.addChild(sprite.container);
      overlayLayer.addChild(sprite.labelContainer);

      // If textures were not yet cached synchronously, hydrate immediately once loaded
      if (textures === null || textures.idle === null) {
        this.hydrateVisitorSpriteSkin(entry, entry.skinKey);
      }

      if (playWarpIn) {
        sprite.setWarpVisual(0, 0.58, 1.35, -18);
        const anchor = sprite.getHeadAnchorWorldPos();
        this.onRemoteWarpSound?.('in');
        void this.warpEffectLayer
          .playWarpIn(anchor.x, anchor.y, this.getThemeId(), (progress) => {
            if (entry.disposed || entry.warpingOut || entry.sprite !== sprite) {
              return;
            }
            const eased = 1 - Math.pow(1 - progress, 3);
            const scaleX = 0.58 + 0.42 * eased;
            const scaleY = 1.35 - 0.35 * eased;
            const offsetY = -18 * (1 - eased);
            sprite.setWarpVisual(Math.min(1, eased * 1.15), scaleX, scaleY, offsetY);
          })
          .then(() => {
            entry.warpingIn = false;
            if (!entry.disposed && !entry.warpingOut && entry.sprite === sprite) {
              sprite.setWarpVisual(1, 1, 1, 0);
            }
          });
      }
    };

    const cached = getCachedVisitorTextures(skinKey);
    if (cached !== null && cached.idle !== null) {
      mountWithTextures(cached);
      return;
    }

    void loadVisitorSkinTextures(skinKey).then((loaded) => {
      if (entry.disposed || entry.warpingOut) {
        return;
      }
      if (entry.sprite !== null) {
        if (entry.skinKey === loaded.skinKey && loaded.idle !== null) {
          entry.sprite.applyTextures(loaded);
        }
        return;
      }
      mountWithTextures(loaded);
    });
  }

  private syncRemoteOwnerControl(
    sessionId: string,
    controlledAgentId: string | null,
    gridX: number,
    gridY: number,
    facingSign: 1 | -1,
    isMoving: boolean,
  ): void {
    const existing = this.ownerControlsBySession.get(sessionId);

    if (controlledAgentId === null) {
      if (existing !== undefined) {
        this.releaseRemoteOwnerControl(sessionId);
      }
      return;
    }

    if (existing !== undefined && existing.agentId !== controlledAgentId) {
      this.releaseRemoteOwnerControl(sessionId);
    }

    const current = this.ownerControlsBySession.get(sessionId);
    if (current === undefined) {
      this.ownerControlsBySession.set(sessionId, {
        sessionId,
        agentId: controlledAgentId,
        currentX: gridX,
        currentY: gridY,
        targetX: gridX,
        targetY: gridY,
        facingSign,
        remoteIsMoving: isMoving,
      });
    } else {
      current.targetX = gridX;
      current.targetY = gridY;
      current.facingSign = facingSign;
      current.remoteIsMoving = isMoving;
    }
  }

  private releaseRemoteOwnerControl(sessionId: string): void {
    const existing = this.ownerControlsBySession.get(sessionId);
    if (existing === undefined) {
      return;
    }
    this.ownerControlsBySession.delete(sessionId);
    if (!this.isAgentLocallyControlled(existing.agentId)) {
      const sprite = this.resolveAgentSprite(existing.agentId);
      if (sprite !== undefined && sprite.getState() !== 'walk_handoff') {
        sprite.finishManualReturnToDesk();
      }
    }
  }

  private disposeVisitorEntry(entry: RemoteVisitorEntry): void {
    entry.disposed = true;
    this.visitorsBySession.delete(entry.sessionId);
    if (entry.sprite !== null) {
      entry.sprite.destroy();
      entry.sprite = null;
    }
  }
}
