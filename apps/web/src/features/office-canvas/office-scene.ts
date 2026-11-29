import type {
  Agent,
  AgentRealtimeBroadcastPayload,
  AgentVisualState,
  ClientEventType,
  DeskPosition,
  OfficeEmoteKey,
  PresenceEmotePayload,
  PresenceMovePayload,
  RemotePresencePeer,
} from '@poh-company/shared';
import {
  Application,
  Container,
  Graphics,
  Rectangle,
  Sprite,
  Text,
  TextStyle,
  type FederatedPointerEvent,
  type PointData,
  type Texture,
  type Ticker,
} from 'pixi.js';
import type { ClientEventBus } from '@/core/event-bus';
import {
  AgentPlayerController,
  type ControlSessionSnapshot,
} from '@/features/office-canvas/agent-player-controller';
import { AgentSprite } from '@/features/office-canvas/agent-sprite';
import { AmbientFxLayer } from '@/features/office-canvas/ambient-fx-layer';
import { CameraController } from '@/features/office-canvas/camera-controller';
import type { ControllableEntity } from '@/features/office-canvas/controllable-entity';
import {
  DayNightLighting,
  type LightingMode,
} from '@/features/office-canvas/day-night-lighting';
import { DoorSprite, type DoorTextureSet } from '@/features/office-canvas/door-sprite';
import { EmoteBubbleLayer } from '@/features/office-canvas/emote-bubble-layer';
import { FootstepDustLayer } from '@/features/office-canvas/footstep-dust-layer';
import { IdleBreakScheduler } from '@/features/office-canvas/idle-break-scheduler';
import { InteractionPromptLayer } from '@/features/office-canvas/interaction-prompt-layer';
import {
  TILE_HEIGHT,
  TILE_WIDTH,
  computeIsoDepth,
  computeWorldScreenBounds,
  gridToIso,
  isoToGrid,
  type GridBounds,
  type IsoPoint,
  type WorldScreenBounds,
} from '@/features/office-canvas/isometric-math';
import {
  ZONED_OFFICE_FLOORPLAN,
  classifyFloorTileKind,
  computeCorridorWaypoints,
  resolveAgentSeatOnFloorplan,
  type FloorplanPartitionSegment,
  type FloorplanPropPlacement,
  type OfficeFloorplan,
  type ResolvedAgentSeat,
} from '@/features/office-canvas/office-floorplan';
import {
  COWORKER_BUMP_RADIUS_TILES,
  findNearestInteractionTarget,
  pickCoworkerGreeting,
  resolveFloorSurface,
  type BoardTargetInfo,
  type CoworkerCandidate,
  type FloorSurfaceKind,
  type InteractionTarget,
} from '@/features/office-canvas/office-interaction';
import {
  DEFAULT_OFFICE_THEME_ID,
  parseCssHexToNumber,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';
import {
  OfficeWalkability,
  type DeskObstacle,
} from '@/features/office-canvas/office-walkability';
import {
  isVisitorSkinKey,
  loadOfficeAssetBundle,
  loadThemeAssetsOnly,
  loadVisitorSkinTextures,
  pickRandomVisitorSkin,
  preloadAllVisitorSkins,
  type LoadedOfficeAssetBundle,
  type LoadedThemeAssets,
  type LoadedVisitorTextures,
  type VisitorSkinKey,
} from '@/features/office-canvas/pixel-asset-loader';
import {
  RemotePeerManager,
  toRemoteVisitorEntityId,
} from '@/features/office-canvas/remote-peer-manager';
import { SpeechBubbleLayer } from '@/features/office-canvas/speech-bubble-layer';
import type { OfficeAgentEntity } from '@/features/office-canvas/use-company-agents';
import { VisitorSprite } from '@/features/office-canvas/visitor-sprite';
import { WarpEffectLayer } from '@/features/office-canvas/warp-effect-layer';

export interface SelectedAgentInfo {
  readonly agent: Agent;
  readonly state: AgentVisualState;
  readonly lastMessage: string | null;
}

export interface LocalPlayerMoveEvent {
  readonly controlledAgentId: string | null;
  readonly gridX: number;
  readonly gridY: number;
  readonly facingSign: 1 | -1;
  readonly isMoving: boolean;
}

export interface OfficeSceneOptions {
  readonly hostElement: HTMLElement;
  readonly eventBus: ClientEventBus;
  readonly themeId?: OfficeThemeId;
  readonly lightingMode?: LightingMode;
  readonly floorplan?: OfficeFloorplan;
  readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;
  readonly onControlStateChange?: (snapshot: ControlSessionSnapshot) => void;
  readonly onAutoDirectorChange?: (enabled: boolean) => void;
  readonly onVisualStatesChange?: (states: Readonly<Record<string, AgentVisualState>>) => void;
  readonly onDoorSound?: (action: 'open' | 'close') => void;
  readonly onHandoffReceiveSound?: () => void;
  readonly onFootstepSurface?: (surface: FloorSurfaceKind) => void;
  readonly onInteractSound?: (kind: 'buff' | 'greet') => void;
  readonly onOpenBoardSummary?: (board: BoardTargetInfo) => void;
  readonly onInteractionTargetChange?: (target: InteractionTarget | null) => void;
  readonly onPinchStateChange?: (isPinching: boolean) => void;
  readonly isVisitorMode?: boolean;
  readonly visitorDisplayName?: string;
  readonly visitorSkinKey?: VisitorSkinKey | null;
  readonly mailboxUnreadCount?: number;
  readonly onOpenMailbox?: () => void;
  readonly onWarpSound?: (kind: 'in' | 'out') => void;
  readonly onRemoteWarpSound?: (kind: 'in' | 'out') => void;
  readonly onLocalPlayerMove?: (state: LocalPlayerMoveEvent) => void;
  readonly onLocalEmote?: (emote: OfficeEmoteKey, targetEntityId: string | null) => void;
  readonly onLocalVisitorSkinReady?: (skinKey: VisitorSkinKey) => void;
}

interface DeskVisual {
  readonly agentId: string;
  readonly position: DeskPosition;
  readonly isCeoExecutiveDesk: boolean;
  readonly container: Container;
  readonly deskSprite: Sprite | null;
  readonly fallbackScreenGlow: Graphics | null;
  lastRenderedState: AgentVisualState;
}

interface ThemeSwappableEntitySprite {
  readonly sprite: Sprite;
  readonly resolveTexture: (theme: LoadedThemeAssets) => Texture | null;
}

interface ActiveRipple {
  readonly x: number;
  readonly y: number;
  readonly color: number;
  ageSec: number;
  readonly durationSec: number;
}

const WALL_BASE_MIDPOINT_ANCHOR_Y = 81 / 96;
const LOW_PARTITION_BASE_MIDPOINT_ANCHOR_Y = 49 / 64;

export class OfficeScene {
  private readonly host: HTMLElement;
  private readonly eventBus: ClientEventBus;
  private readonly floorplan: OfficeFloorplan;
  private readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;
  private readonly onControlStateChange?: (snapshot: ControlSessionSnapshot) => void;
  private readonly onAutoDirectorChange?: (enabled: boolean) => void;
  private readonly onVisualStatesChange?: (states: Readonly<Record<string, AgentVisualState>>) => void;
  private readonly onDoorSound?: (action: 'open' | 'close') => void;
  private readonly onHandoffReceiveSound?: () => void;
  private readonly onFootstepSurface?: (surface: FloorSurfaceKind) => void;
  private readonly onInteractSound?: (kind: 'buff' | 'greet') => void;
  private readonly onOpenBoardSummary?: (board: BoardTargetInfo) => void;
  private readonly onInteractionTargetChange?: (target: InteractionTarget | null) => void;
  private readonly onPinchStateChange?: (isPinching: boolean) => void;
  private readonly onOpenMailbox?: () => void;
  private readonly onWarpSound?: (kind: 'in' | 'out') => void;
  private readonly onRemoteWarpSound?: (kind: 'in' | 'out') => void;
  private readonly onLocalPlayerMove?: (state: LocalPlayerMoveEvent) => void;
  private readonly onLocalEmote?: (emote: OfficeEmoteKey, targetEntityId: string | null) => void;
  private readonly isVisitorMode: boolean;
  private visitorDisplayName: string;
  private readonly playerController: AgentPlayerController;
  private readonly idleBreakScheduler: IdleBreakScheduler;
  private readonly dayNightLighting: DayNightLighting;
  private readonly ambientFxLayer: AmbientFxLayer;
  private readonly footstepDustLayer: FootstepDustLayer;
  private readonly warpEffectLayer: WarpEffectLayer;
  private readonly speechBubbleLayer: SpeechBubbleLayer;
  private readonly emoteBubbleLayer: EmoteBubbleLayer;
  private readonly interactionPromptLayer: InteractionPromptLayer;
  private readonly remotePeerManager: RemotePeerManager;
  private readonly coworkerBumpCooldownById = new Map<string, number>();
  private readonly npcDustTrackById = new Map<
    string,
    { lastX: number; lastY: number; strideAcc: number }
  >();
  private activeInteractionTarget: InteractionTarget | null = null;
  private lastEmittedInteractionId: string | null = null;
  private touchPanBlocked = false;
  private suppressManualTapUntilMs = 0;

  private app: Application | null = null;
  private worldContainer: Container | null = null;
  private floorLayer: Container | null = null;
  private wallLayer: Container | null = null;
  private entityLayer: Container | null = null;
  private fxLayer: Container | null = null;
  private fxGraphics: Graphics | null = null;
  private overlayLabelLayer: Container | null = null;

  private camera: CameraController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private walkability: OfficeWalkability;
  private pendingControlledHandoff: {
    readonly senderAgentId: string;
    readonly targetAgentId: string;
    readonly message?: string;
  } | null = null;

  private readonly spritesById = new Map<string, AgentSprite>();
  private readonly spritesByRoleKey = new Map<string, AgentSprite>();
  private readonly seatsByAgentId = new Map<string, ResolvedAgentSeat>();
  private readonly desksById = new Map<string, DeskVisual>();
  private readonly doors: DoorSprite[] = [];
  private readonly architectureSprites: ThemeSwappableEntitySprite[] = [];
  private readonly ripples: ActiveRipple[] = [];

  private unsubscribeBus: (() => void) | null = null;
  private worldBounds: WorldScreenBounds | null = null;
  private pendingEntities: readonly OfficeAgentEntity[] = [];
  private activeThemeId: OfficeThemeId;
  private loadedAssets: LoadedOfficeAssetBundle | null = null;
  private assetLoadGeneration = 0;
  private themeSwapRequestId = 0;
  private isInitialized = false;
  private isDestroyed = false;
  private hasFittedCameraOnce = false;
  private selectedAgentId: string | null = null;
  private hoveredAgentId: string | null = null;
  private autoDirectorEnabled = false;
  private autoDirectorWasTracking = false;
  private lastEmittedVisualStateSig = '';
  private hydratedActiveAgent: { readonly agentId: string; readonly statusText?: string } | null =
    null;
  private appliedHydratedAgentId: string | null = null;
  private hasShownHydratedBubbleForAgentId: string | null = null;
  private lastLiveRealtimeEventAt = 0;
  private readonly liveVisualByAgentKey = new Map<
    string,
    { readonly state: AgentVisualState; readonly message?: string }
  >();
  private visitorSkinKey: VisitorSkinKey | null = null;
  private visitorTextures: LoadedVisitorTextures | null = null;
  private visitorSprite: VisitorSprite | null = null;
  private hasPlayedVisitorWarpIn = false;
  private isLocalWarpAnimating = false;
  private activeWarpOutPromise: Promise<void> | null = null;
  private mailboxUnreadCount = 0;
  private mailboxAnchorWorldPos: IsoPoint | null = null;
  private mailboxBadgeContainer: Container | null = null;
  private mailboxBadgeElapsedSec = 0;

  public constructor(options: OfficeSceneOptions) {
    this.host = options.hostElement;
    this.eventBus = options.eventBus;
    this.floorplan = options.floorplan ?? ZONED_OFFICE_FLOORPLAN;
    this.activeThemeId = options.themeId ?? DEFAULT_OFFICE_THEME_ID;
    this.onAgentSelect = options.onAgentSelect;
    this.onControlStateChange = options.onControlStateChange;
    this.onAutoDirectorChange = options.onAutoDirectorChange;
    this.onVisualStatesChange = options.onVisualStatesChange;
    this.onDoorSound = options.onDoorSound;
    this.onHandoffReceiveSound = options.onHandoffReceiveSound;
    this.onFootstepSurface = options.onFootstepSurface;
    this.onInteractSound = options.onInteractSound;
    this.onOpenBoardSummary = options.onOpenBoardSummary;
    this.onInteractionTargetChange = options.onInteractionTargetChange;
    this.onPinchStateChange = options.onPinchStateChange;
    this.onOpenMailbox = options.onOpenMailbox;
    this.onWarpSound = options.onWarpSound;
    this.onRemoteWarpSound = options.onRemoteWarpSound;
    this.onLocalPlayerMove = options.onLocalPlayerMove;
    this.onLocalEmote = options.onLocalEmote;
    this.isVisitorMode = options.isVisitorMode === true;
    this.visitorDisplayName = options.visitorDisplayName?.trim() || 'Visitor';
    this.mailboxUnreadCount = Math.max(0, options.mailboxUnreadCount ?? 0);
    if (this.isVisitorMode) {
      this.visitorSkinKey = isVisitorSkinKey(options.visitorSkinKey)
        ? options.visitorSkinKey
        : pickRandomVisitorSkin();
      options.onLocalVisitorSkinReady?.(this.visitorSkinKey);
    }
    this.walkability = new OfficeWalkability(this.floorplan);
    this.dayNightLighting = new DayNightLighting(
      this.floorplan,
      options.lightingMode ?? 'auto',
    );
    this.ambientFxLayer = new AmbientFxLayer(this.floorplan, this.activeThemeId);
    this.footstepDustLayer = new FootstepDustLayer(this.activeThemeId);
    this.warpEffectLayer = new WarpEffectLayer();
    this.speechBubbleLayer = new SpeechBubbleLayer();
    this.emoteBubbleLayer = new EmoteBubbleLayer();
    this.interactionPromptLayer = new InteractionPromptLayer();
    this.remotePeerManager = new RemotePeerManager({
      floorplan: this.floorplan,
      warpEffectLayer: this.warpEffectLayer,
      footstepDustLayer: this.footstepDustLayer,
      getEntityLayer: () => this.entityLayer,
      getOverlayLabelLayer: () => this.overlayLabelLayer,
      getThemeId: () => this.activeThemeId,
      getFxAssets: () => this.loadedAssets?.fx ?? null,
      getCharacterAnchor: () => this.loadedAssets?.theme.manifest.anchors.character,
      resolveAgentSprite: (agentId) => this.spritesById.get(agentId),
      isAgentLocallyControlled: (agentId) => this.playerController.isControlling(agentId),
      onRemoteWarpSound: (kind) => {
        this.onRemoteWarpSound?.(kind);
      },
    });
    this.idleBreakScheduler = new IdleBreakScheduler({
      floorplan: this.floorplan,
      getWalkability: () => this.walkability,
      getAllTargets: () => Array.from(this.spritesById.values()),
      resolveTarget: (agentId) => this.spritesById.get(agentId),
      onBreakBubble: (agentId, text) => {
        const sprite = this.spritesById.get(agentId);
        this.speechBubbleLayer.showBubble({
          agentId,
          text,
          accentColor: sprite?.getAccentColorNumber() ?? 0x94a3b8,
          durationSec: 2.3,
        });
      },
      onClearBubble: (agentId) => {
        this.speechBubbleLayer.clearBubble(agentId);
      },
    });
    this.playerController = new AgentPlayerController({
      resolveTarget: (entityId) => this.resolveControllableEntity(entityId),
      getWalkability: () => this.walkability,
      onSessionChange: (snapshot) => {
        this.onControlStateChange?.(snapshot);
      },
      onControlCompleted: (agentId) => {
        this.activeInteractionTarget = null;
        this.interactionPromptLayer.setTarget(null);
        this.emitInteractionTargetIfChanged(null);
        this.camera?.clearFollowTarget();
        this.camera?.animateToOverview();
        if (!this.isVisitorMode) {
          this.onLocalPlayerMove?.({
            controlledAgentId: null,
            gridX: this.floorplan.visitorSpawnGrid.x,
            gridY: this.floorplan.visitorSpawnGrid.y,
            facingSign: 1,
            isMoving: false,
          });
        }
        const queuedHandoff = this.pendingControlledHandoff;
        if (queuedHandoff !== null && queuedHandoff.senderAgentId === agentId) {
          this.pendingControlledHandoff = null;
          this.executeHandoffWalk(
            queuedHandoff.senderAgentId,
            queuedHandoff.targetAgentId,
            queuedHandoff.message,
          );
        }
      },
      onFootstep: (gridX, gridY) => {
        const surface = resolveFloorSurface(gridX, gridY, this.floorplan, this.activeThemeId);
        const controlledId = this.playerController.getControlledAgentId();
        const controlledWorldPos =
          controlledId !== null ? this.resolveControllableWorldPos(controlledId) : null;
        if (controlledWorldPos !== null) {
          this.footstepDustLayer.spawnDust(
            controlledWorldPos.x,
            controlledWorldPos.y,
            surface,
            false,
          );
        }
        this.onFootstepSurface?.(surface);
      },
      onInteractPressed: () => {
        this.handleInteractPressed();
      },
      onLocalPositionUpdate: (state) => {
        this.onLocalPlayerMove?.({
          controlledAgentId: state.entityKind === 'agent' ? state.entityId : null,
          gridX: state.gridX,
          gridY: state.gridY,
          facingSign: state.facingSign,
          isMoving: state.isMoving,
        });
      },
      onQuickEmote: (emote) => {
        const controlledId = this.playerController.getControlledAgentId();
        if (controlledId === null) {
          return;
        }
        const entity = this.resolveControllableEntity(controlledId);
        this.emoteBubbleLayer.showEmote(controlledId, emote);
        this.onInteractSound?.('greet');
        this.onLocalEmote?.(emote, entity?.kind === 'agent' ? entity.id : null);
      },
    });

    // Subscribe immediately so early `state:request` replies arriving during async WebGL/asset init are never missed
    this.unsubscribeBus = this.eventBus.onAny((event, payload) => {
      this.handleBusEvent(event, payload);
    });
  }

  public async init(): Promise<void> {
    const app = new Application();
    await app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: false,
      roundPixels: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });

    if (this.isDestroyed) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    this.host.innerHTML = '';
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.imageRendering = 'pixelated';
    this.host.appendChild(app.canvas);

    this.worldContainer = new Container();
    this.floorLayer = new Container();
    this.wallLayer = new Container();
    this.entityLayer = new Container();
    this.entityLayer.sortableChildren = true;
    this.fxLayer = new Container();
    this.fxGraphics = new Graphics();
    this.fxLayer.addChild(this.fxGraphics);
    this.overlayLabelLayer = new Container();
    this.overlayLabelLayer.sortableChildren = true;

    // Layer order: floor -> outer back walls & sign -> 2.5D depth-sorted entities -> FX -> Footstep Dust -> Day/Night tint -> Ambient Glows & Confetti -> Warp VFX -> Overlay Labels -> Speech Bubbles -> [E] Interaction Prompt
    this.worldContainer.addChild(
      this.floorLayer,
      this.wallLayer,
      this.entityLayer,
      this.fxLayer,
      this.footstepDustLayer.container,
      this.dayNightLighting.container,
      this.ambientFxLayer.container,
      this.warpEffectLayer.container,
      this.overlayLabelLayer,
      this.speechBubbleLayer.container,
      this.emoteBubbleLayer.container,
      this.interactionPromptLayer.container,
    );
    app.stage.addChild(this.worldContainer);
    app.stage.eventMode = 'static';
    app.stage.hitArea = app.screen;
    app.stage.on('pointertap', (event: FederatedPointerEvent) => {
      if (this.camera?.wasDragging()) {
        return;
      }
      if (this.playerController.getMode() === 'manual') {
        this.handleManualFloorClick(event.global);
        return;
      }
      if (this.playerController.isControlling()) {
        return;
      }
      this.selectAgent(null);
    });

    this.camera = new CameraController({
      hostElement: this.host,
      worldContainer: this.worldContainer,
      onManualPanStart: () => {
        if (this.autoDirectorEnabled) {
          this.setAutoDirectorEnabled(false);
        }
      },
      onPinchStateChange: (isPinching) => {
        if (isPinching) {
          this.playerController.clearAnalogInput();
        }
        this.onPinchStateChange?.(isPinching);
      },
    });
    this.camera.setTouchPanBlocked(this.touchPanBlocked);

    app.ticker.add(this.handleTick);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isDestroyed || this.app === null) {
        return;
      }
      if (this.host.clientWidth <= 0 || this.host.clientHeight <= 0) {
        return;
      }
      this.app.resize();
      this.app.stage.hitArea = this.app.screen;
      this.app.render();
    });
    this.resizeObserver.observe(this.host);

    this.isInitialized = true;
    await this.loadAssetsAndRebuild();
  }

  public setEntities(entities: readonly OfficeAgentEntity[]): void {
    this.pendingEntities = entities;
    if (this.isInitialized && !this.isDestroyed) {
      void this.loadAssetsAndRebuild();
    }
  }

  /**
   * Layer 2 Instant Client Hydration (0ms fallback before Live Realtime reply):
   * Sets initial `working` visual state (`[...]` bubble + typing animation + monitor glow + break protection)
   * when a project is actively `running`, while strictly yielding to any Live Worker Broadcast event.
   * Passing `null` cleanly reverts any hydrated agent back to `idle`.
   */
  public hydrateActiveAgent(
    state: { readonly agentId: string; readonly statusText?: string } | null,
  ): void {
    this.hydratedActiveAgent = state;

    if (state === null) {
      this.hasShownHydratedBubbleForAgentId = null;
      this.clearAppliedHydratedAgent();
      return;
    }

    // Priority Guard: once a live Worker broadcast (including `state:request` reply) has arrived,
    // never let client hydration overwrite live ground-truth state.
    if (this.lastLiveRealtimeEventAt > 0) {
      return;
    }

    this.applyHydratedStateToScene(state);
  }

  public selectAgent(
    agentId: string | null,
    options?: { readonly focusCamera?: boolean },
  ): void {
    if (this.selectedAgentId !== null && this.selectedAgentId !== agentId) {
      this.spritesById.get(this.selectedAgentId)?.setSelected(false);
    }

    if (agentId === null) {
      this.selectedAgentId = null;
      this.onAgentSelect?.(null);
      return;
    }

    const sprite = this.spritesById.get(agentId);
    if (sprite === undefined) {
      this.selectedAgentId = null;
      this.onAgentSelect?.(null);
      return;
    }

    this.selectedAgentId = agentId;
    sprite.setSelected(true);
    this.onAgentSelect?.({
      agent: sprite.agent,
      state: sprite.getState(),
      lastMessage: sprite.getLastMessage(),
    });

    if (options?.focusCamera !== false) {
      if (this.autoDirectorEnabled) {
        this.setAutoDirectorEnabled(false);
      }
      this.focusAgent(agentId, { inspectorOpen: true });
    }
  }

  public focusAgent(agentId: string, options?: { readonly inspectorOpen?: boolean }): void {
    const sprite = this.spritesById.get(agentId);
    if (sprite === undefined || this.camera === null) {
      return;
    }

    const target = sprite.getWorldFocusPoint();
    const viewportWidth = this.host.clientWidth;
    const offsetX = options?.inspectorOpen && viewportWidth >= 680 ? 110 : 0;

    this.camera.focusOnPoint(target.x, target.y, {
      targetScale: Math.max(this.camera.getScale(), 1.25),
      offsetX,
      offsetY: -12,
    });
  }

  public startControlAgent(agentId: string): boolean {
    const sprite = this.spritesById.get(agentId);
    if (sprite === undefined) {
      return false;
    }

    if (this.autoDirectorEnabled) {
      this.setAutoDirectorEnabled(false);
    }
    this.idleBreakScheduler.cancelAgentBreakForControl(agentId);
    this.pendingControlledHandoff = null;
    this.selectAgent(null);

    const started = this.playerController.startControl(agentId);
    if (started && this.camera !== null) {
      const target = sprite.getWorldFocusPoint();
      this.camera.setFollowTarget(target.x, target.y, {
        targetScale: Math.max(this.camera.getScale(), 1.18),
      });
    }
    return started;
  }

  public setAutoDirectorEnabled(enabled: boolean): void {
    if (this.autoDirectorEnabled === enabled) {
      return;
    }
    this.autoDirectorEnabled = enabled;
    this.autoDirectorWasTracking = false;

    if (!enabled && !this.playerController.isControlling()) {
      this.camera?.clearFollowTarget();
    }
    this.onAutoDirectorChange?.(enabled);
  }

  public setLightingMode(mode: LightingMode): void {
    this.dayNightLighting.setMode(mode);
  }

  public showAgentSpeech(agentIdOrRoleKey: string, text: string, accentColor?: number): void {
    const sprite = this.resolveSprite(agentIdOrRoleKey);
    if (sprite === undefined) {
      return;
    }
    this.speechBubbleLayer.showBubble({
      agentId: sprite.agent.id,
      text,
      accentColor: accentColor ?? sprite.getAccentColorNumber(),
    });
  }

  public exitControlMode(): void {
    this.playerController.requestManualExit();
  }

  public setTouchAnalogInput(screenDx: number, screenDy: number): void {
    this.playerController.setAnalogInput(screenDx, screenDy);
  }

  public clearTouchAnalogInput(): void {
    this.playerController.clearAnalogInput();
  }

  public triggerInteract(): void {
    this.playerController.triggerActiveInteraction();
  }

  public setTouchPanBlocked(blocked: boolean): void {
    this.touchPanBlocked = blocked;
    this.camera?.setTouchPanBlocked(blocked);
  }

  public suppressManualFloorTap(durationMs = 200): void {
    this.suppressManualTapUntilMs = Math.max(
      this.suppressManualTapUntilMs,
      performance.now() + durationMs,
    );
  }

  public getLocalVisitorSkinKey(): VisitorSkinKey | null {
    return this.visitorSkinKey;
  }

  public syncRemotePeers(peers: readonly RemotePresencePeer[]): void {
    this.remotePeerManager.syncPeers(peers);
  }

  public handleRemotePeerJoin(peer: RemotePresencePeer): void {
    this.remotePeerManager.handlePeerJoin(peer);
  }

  public applyRemoteMove(payload: PresenceMovePayload): void {
    this.remotePeerManager.applyRemoteMove(payload);
  }

  public triggerRemoteEmote(payload: PresenceEmotePayload): void {
    const entityId =
      payload.targetEntityId !== null
        ? payload.targetEntityId
        : toRemoteVisitorEntityId(payload.sessionId);
    const anchor = this.remotePeerManager.resolveHeadAnchorForRemote(
      payload.sessionId,
      payload.targetEntityId,
    );
    if (anchor === null) {
      return;
    }
    this.emoteBubbleLayer.showEmote(entityId, payload.emote);
    this.onInteractSound?.('greet');
  }

  public triggerRemoteWarpOut(sessionId: string): void {
    this.remotePeerManager.triggerWarpOutAndRemove(sessionId);
  }

  public triggerLocalEmote(emote: OfficeEmoteKey): boolean {
    return this.playerController.triggerQuickEmote(emote);
  }

  public setMailboxUnreadCount(count: number): void {
    const normalized = Math.max(0, Math.floor(count));
    if (this.mailboxUnreadCount === normalized) {
      return;
    }
    this.mailboxUnreadCount = normalized;
    this.rebuildMailboxBadge();
  }

  /**
   * Plays the themed Pixel Teleport Warp-Out choreography (~600ms) for the active Visitor
   * before exiting the office room or signing out. Guarded against double-triggers and
   * protected by an 850ms hard safety timeout so exit navigation never hangs.
   */
  public triggerVisitorWarpOut(): Promise<void> {
    if (!this.isVisitorMode || this.visitorSprite === null || this.isDestroyed) {
      return Promise.resolve();
    }
    if (this.activeWarpOutPromise !== null) {
      return this.activeWarpOutPromise;
    }

    const visitor = this.visitorSprite;
    this.isLocalWarpAnimating = true;
    this.playerController.setInputLocked(true);
    this.activeInteractionTarget = null;
    this.interactionPromptLayer.setTarget(null);
    this.playerController.setNearbyInteractionLabel(null);
    this.emitInteractionTargetIfChanged(null);

    this.speechBubbleLayer.showBubble({
      agentId: visitor.id,
      text: 'See ya!',
      accentColor: 0x38bdf8,
      durationSec: 1.3,
    });
    this.onWarpSound?.('out');

    const anchor = visitor.getHeadAnchorWorldPos();
    const warpPromise = this.warpEffectLayer.playWarpOut(
      anchor.x,
      anchor.y,
      this.activeThemeId,
      (progress) => {
        if (this.isDestroyed || this.visitorSprite !== visitor) {
          return;
        }
        const scaleX = Math.max(0.22, 1 - progress * 0.72);
        const scaleY = 1 + progress * 0.85;
        const offsetY = -progress * 44;
        const alpha = Math.max(0, 1 - progress * 1.18);
        visitor.setWarpVisual(alpha, scaleX, scaleY, offsetY);
      },
    );

    const safetyTimeout = new Promise<void>((resolve) => {
      window.setTimeout(resolve, 850);
    });

    this.activeWarpOutPromise = Promise.race([warpPromise, safetyTimeout]).then(() => {
      this.isLocalWarpAnimating = false;
      if (!this.isDestroyed && this.visitorSprite === visitor) {
        visitor.setVisible(false);
      }
    });

    return this.activeWarpOutPromise;
  }

  public forceExitControlMode(): void {
    this.pendingControlledHandoff = null;
    this.activeInteractionTarget = null;
    this.interactionPromptLayer.setTarget(null);
    this.emitInteractionTargetIfChanged(null);
    const wasControlling = this.playerController.isControlling();
    this.playerController.forceReset();
    if (wasControlling) {
      this.camera?.clearFollowTarget();
      this.camera?.animateToOverview();
      if (!this.isVisitorMode) {
        this.onLocalPlayerMove?.({
          controlledAgentId: null,
          gridX: this.floorplan.visitorSpawnGrid.x,
          gridY: this.floorplan.visitorSpawnGrid.y,
          facingSign: 1,
          isMoving: false,
        });
      }
    }
  }

  private emitInteractionTargetIfChanged(target: InteractionTarget | null): void {
    const nextId = target?.id ?? null;
    if (nextId === this.lastEmittedInteractionId) {
      return;
    }
    this.lastEmittedInteractionId = nextId;
    this.onInteractionTargetChange?.(target);
  }

  private resolveControllableEntity(entityId: string): ControllableEntity | undefined {
    const agentSprite = this.spritesById.get(entityId);
    if (agentSprite !== undefined) {
      return agentSprite;
    }
    if (this.visitorSprite !== null && this.visitorSprite.id === entityId) {
      return this.visitorSprite;
    }
    return undefined;
  }

  private resolveControllableWorldPos(entityId: string): IsoPoint | null {
    const agentSprite = this.spritesById.get(entityId);
    if (agentSprite !== undefined) {
      return {
        x: agentSprite.container.position.x,
        y: agentSprite.container.position.y,
      };
    }
    if (this.visitorSprite !== null && this.visitorSprite.id === entityId) {
      return {
        x: this.visitorSprite.container.position.x,
        y: this.visitorSprite.container.position.y,
      };
    }
    return null;
  }

  private handleInteractPressed(): void {
    const target = this.activeInteractionTarget;
    const controlledId = this.playerController.getControlledAgentId();
    if (target === null || controlledId === null || this.playerController.getMode() !== 'manual') {
      return;
    }

    if (target.kind === 'coffee') {
      this.playerController.applySpeedBuff('coffee');
      this.speechBubbleLayer.showBubble({
        agentId: controlledId,
        text: '☕ Caffeine Boost!',
        accentColor: 0xfbbf24,
        durationSec: 2.6,
      });
      this.onInteractSound?.('buff');
      return;
    }

    if (target.kind === 'water') {
      this.playerController.applySpeedBuff('water');
      this.speechBubbleLayer.showBubble({
        agentId: controlledId,
        text: '💧 Refreshed!',
        accentColor: 0x38bdf8,
        durationSec: 2.6,
      });
      this.onInteractSound?.('buff');
      return;
    }

    if (target.kind === 'board' && target.boardInfo !== undefined) {
      this.onInteractSound?.('greet');
      this.onOpenBoardSummary?.(target.boardInfo);
      return;
    }

    if (target.kind === 'mailbox') {
      this.onInteractSound?.('greet');
      this.onOpenMailbox?.();
      return;
    }

    if (target.kind === 'coworker' && target.agentId !== undefined) {
      this.greetCoworker(target.agentId);
    }
  }

  private greetCoworker(coworkerAgentId: string): void {
    const controlledId = this.playerController.getControlledAgentId();
    const playerEntity =
      controlledId !== null ? this.resolveControllableEntity(controlledId) : undefined;
    const coworkerSprite = this.spritesById.get(coworkerAgentId);
    if (playerEntity === undefined || coworkerSprite === undefined) {
      return;
    }

    this.coworkerBumpCooldownById.set(coworkerAgentId, Date.now());
    const playerGrid = playerEntity.getCurrentGridPosition();
    coworkerSprite.faceTowardGrid(playerGrid.x, playerGrid.y);
    coworkerSprite.triggerMiniHop();

    const greeting = pickCoworkerGreeting(coworkerSprite.agent.role_key);
    this.speechBubbleLayer.showBubble({
      agentId: coworkerSprite.agent.id,
      text: greeting,
      accentColor: coworkerSprite.getAccentColorNumber(),
      durationSec: 2.8,
    });
    this.onInteractSound?.('greet');
  }

  private handleManualFloorClick(globalPoint: PointData): void {
    if (
      this.worldContainer === null ||
      this.playerController.getMode() !== 'manual' ||
      this.playerController.hasActiveAnalogInput() ||
      performance.now() < this.suppressManualTapUntilMs
    ) {
      return;
    }
    const worldPt = this.worldContainer.toLocal(globalPoint);
    const gridPt = isoToGrid(worldPt.x, worldPt.y);
    const clamped = this.walkability.clampToBounds(gridPt);
    const moved = this.playerController.moveToGridPoint(clamped);
    if (moved) {
      const iso = gridToIso(clamped.x, clamped.y);
      this.ripples.push({
        x: iso.x,
        y: iso.y + 4,
        color: 0x34d399,
        ageSec: 0,
        durationSec: 0.45,
      });
    }
  }

  private setHoveredAgent(agentId: string | null): void {
    if (this.hoveredAgentId === agentId) {
      return;
    }
    if (this.hoveredAgentId !== null) {
      this.spritesById.get(this.hoveredAgentId)?.setHovered(false);
    }
    this.hoveredAgentId = agentId;
    if (agentId !== null) {
      this.spritesById.get(agentId)?.setHovered(true);
    }
  }

  /**
   * Live Theme Swap with Race Condition Guard:
   * Updates floors, outer walls, wall sign, glass walls, auto doors, low partitions,
   * department props, and CEO/standard desks IN PLACE without resetting camera or interrupting animations.
   */
  public async setTheme(themeId: OfficeThemeId): Promise<void> {
    if (this.activeThemeId === themeId) {
      return;
    }
    this.activeThemeId = themeId;

    if (!this.isInitialized || this.isDestroyed) {
      return;
    }

    if (this.loadedAssets === null) {
      await this.loadAssetsAndRebuild();
      return;
    }

    const swapId = ++this.themeSwapRequestId;
    const nextTheme = await loadThemeAssetsOnly(themeId);

    if (this.isDestroyed || swapId !== this.themeSwapRequestId || this.loadedAssets === null) {
      return;
    }

    this.loadedAssets = {
      ...this.loadedAssets,
      themeId,
      theme: nextTheme,
    };

    // 1. Redraw floor & outer walls (cached textures preserved with texture: false)
    this.clearBackdropLayers();
    this.drawFloorGrid(this.floorplan.bounds);
    this.drawBackWallsAndSign(this.floorplan.bounds);

    // 2. Live-swap textures on all 2.5D depth-sorted partitions & props inside entityLayer
    for (const item of this.architectureSprites) {
      const nextTex = item.resolveTexture(nextTheme);
      if (nextTex !== null) {
        item.sprite.texture = nextTex;
        item.sprite.visible = true;
      } else {
        item.sprite.visible = false;
      }
    }

    // 3. Live-swap 3-frame DoorSprite textures
    const doorTextures = this.extractDoorTextures(nextTheme);
    for (const door of this.doors) {
      door.setTextures(doorTextures);
    }

    // 4. Live-swap CEO & standard desk textures preserving live agent states
    for (const desk of this.desksById.values()) {
      const liveState = this.spritesById.get(desk.agentId)?.getState() ?? 'idle';
      this.syncDeskVisualState(desk, liveState, true);
    }

    // 5. Update ambient FX & footstep dust palettes
    this.ambientFxLayer.setTheme(themeId);
    this.footstepDustLayer.setTheme(themeId);
  }

  public zoomIn(): void {
    this.camera?.zoomIn();
  }

  public zoomOut(): void {
    this.camera?.zoomOut();
  }

  public resetView(): void {
    this.camera?.resetView();
  }

  public destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.assetLoadGeneration += 1;
    this.themeSwapRequestId += 1;

    this.unsubscribeBus?.();
    this.unsubscribeBus = null;

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.playerController.destroy();
    this.idleBreakScheduler.clearAll();
    this.dayNightLighting.destroy();
    this.ambientFxLayer.destroy();
    this.footstepDustLayer.destroy();
    this.warpEffectLayer.destroy();
    this.speechBubbleLayer.destroy();
    this.emoteBubbleLayer.destroy();
    this.interactionPromptLayer.destroy();
    this.remotePeerManager.destroy();
    this.coworkerBumpCooldownById.clear();
    this.npcDustTrackById.clear();
    this.liveVisualByAgentKey.clear();
    this.hydratedActiveAgent = null;
    this.appliedHydratedAgentId = null;
    this.hasShownHydratedBubbleForAgentId = null;
    this.camera?.destroy();
    this.camera = null;

    this.clearEntities();

    if (this.app !== null) {
      this.app.ticker.remove(this.handleTick);
      this.app.destroy(true, { children: true });
      this.app = null;
    }

    this.worldContainer = null;
    this.floorLayer = null;
    this.wallLayer = null;
    this.entityLayer = null;
    this.fxLayer = null;
    this.fxGraphics = null;
    this.overlayLabelLayer = null;
    this.loadedAssets = null;
  }

  private async loadAssetsAndRebuild(): Promise<void> {
    const generation = ++this.assetLoadGeneration;
    const entitiesSnapshot = this.pendingEntities;
    const themeSnapshot = this.activeThemeId;

    // Preload ALL 4 visitor skins on EVERY client (both Owner and Visitor) so remote visitors
    // always render crisp pixel-art sprites immediately on Frame 0 with zero fallback placeholder.
    const allVisitorSkinsPromise = preloadAllVisitorSkins();

    const [bundle, allVisitorSkins] = await Promise.all([
      loadOfficeAssetBundle(
        themeSnapshot,
        entitiesSnapshot.map((item) => item.agent),
      ),
      allVisitorSkinsPromise,
    ]);

    if (this.isDestroyed || generation !== this.assetLoadGeneration) {
      return;
    }

    this.loadedAssets = bundle;
    if (this.isVisitorMode && this.visitorSkinKey !== null) {
      const preloadedLocal = allVisitorSkins.get(this.visitorSkinKey) ?? null;
      this.visitorTextures =
        preloadedLocal !== null && preloadedLocal.idle !== null
          ? preloadedLocal
          : await loadVisitorSkinTextures(this.visitorSkinKey);
    }
    this.rebuildWorld(entitiesSnapshot);
  }

  private clearBackdropLayers(): void {
    const destroyOpts = { children: true, texture: false, textureSource: false } as const;
    this.floorLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.wallLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
  }

  private clearEntities(): void {
    const destroyOpts = { children: true, texture: false, textureSource: false } as const;

    for (const sprite of this.spritesById.values()) {
      sprite.destroy();
    }
    this.spritesById.clear();
    this.spritesByRoleKey.clear();
    this.seatsByAgentId.clear();

    if (this.visitorSprite !== null) {
      this.visitorSprite.destroy();
      this.visitorSprite = null;
    }
    this.remotePeerManager.clearVisualSpritesOnly();
    if (this.mailboxBadgeContainer !== null) {
      this.mailboxBadgeContainer.removeFromParent();
      this.mailboxBadgeContainer.destroy(destroyOpts);
      this.mailboxBadgeContainer = null;
    }
    this.mailboxAnchorWorldPos = null;

    for (const desk of this.desksById.values()) {
      desk.container.destroy(destroyOpts);
    }
    this.desksById.clear();

    for (const door of this.doors) {
      door.destroy();
    }
    this.doors.length = 0;

    for (const arch of this.architectureSprites) {
      arch.sprite.removeFromParent();
      arch.sprite.destroy(destroyOpts);
    }
    this.architectureSprites.length = 0;

    this.clearBackdropLayers();
    this.entityLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.overlayLabelLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.fxGraphics?.clear();
    this.ripples.length = 0;
  }

  private extractDoorTextures(theme: LoadedThemeAssets | undefined): DoorTextureSet {
    return {
      closed: theme?.doors.glassDoorClosed ?? null,
      half: theme?.doors.glassDoorHalf ?? null,
      open: theme?.doors.glassDoorOpen ?? null,
    };
  }

  private rebuildWorld(entities: readonly OfficeAgentEntity[]): void {
    if (
      this.floorLayer === null ||
      this.wallLayer === null ||
      this.entityLayer === null ||
      this.overlayLabelLayer === null ||
      this.camera === null
    ) {
      return;
    }

    const controlledIdBeforeRebuild = this.playerController.getControlledAgentId();
    const preservedControlledPos =
      controlledIdBeforeRebuild !== null
        ? this.resolveControllableEntity(controlledIdBeforeRebuild)?.getCurrentGridPosition()
        : undefined;
    const preservedVisitorPos = this.visitorSprite?.getCurrentGridPosition();

    this.idleBreakScheduler.clearAll();
    this.speechBubbleLayer.clearAll();
    this.clearEntities();

    const bounds = this.floorplan.bounds;
    this.worldBounds = computeWorldScreenBounds(bounds);

    // 1. Zoned floor tiles & outer studio walls + wall sign
    this.drawFloorGrid(bounds);
    this.drawBackWallsAndSign(bounds);

    // 2. Depth-sorted 2.5D interior partitions (CEO glass walls & low cubicle dividers)
    for (const segment of this.floorplan.partitions) {
      this.mountPartitionSegment(segment);
    }

    // 3. Interactive 3-frame auto-opening doors
    const doorTextures = this.extractDoorTextures(this.loadedAssets?.theme);
    for (const doorSpec of this.floorplan.doors) {
      const door = new DoorSprite({
        id: doorSpec.id,
        axis: doorSpec.axis,
        gx: doorSpec.gx,
        gy: doorSpec.gy,
        triggerRadius: doorSpec.triggerRadius,
        textures: doorTextures,
        onDoorStateChange: (action) => {
          this.onDoorSound?.(action);
        },
      });
      this.entityLayer.addChild(door.container);
      this.doors.push(door);
    }

    // 4. Depth-sorted department props (boards, server racks, trophy shelf, plants, water coolers)
    for (const propSpec of this.floorplan.props) {
      this.mountDepartmentProp(propSpec);
    }

    // 5. Minimal department zone plaques on top overlay layer
    this.drawZoneHeaderPlaques();

    // 6. Place desks & agents on their dedicated zoned seats (with overflow slots for custom Pool agents)
    const assets = this.loadedAssets;
    const charAnchor = assets?.theme.manifest.anchors.character;
    let overflowCounter = 0;
    const deskObstacles: DeskObstacle[] = [];

    for (const entity of entities) {
      const isStandardZone = this.floorplan.zones.some(
        (z) => z.roleKey === entity.agent.role_key,
      );
      const seat = resolveAgentSeatOnFloorplan(
        entity.agent.role_key,
        isStandardZone ? 0 : overflowCounter++,
        this.floorplan,
      );
      this.seatsByAgentId.set(entity.agent.id, seat);
      deskObstacles.push({ agentId: entity.agent.id, position: seat.deskPosition });

      const deskVisual = this.createDeskVisual(
        entity.agent.id,
        seat.deskPosition,
        seat.isCeoExecutiveDesk,
      );
      this.entityLayer.addChild(deskVisual.container);
      this.desksById.set(entity.agent.id, deskVisual);

      const sprite = new AgentSprite({
        agent: entity.agent,
        homePosition: seat.deskPosition,
        characterTextures: assets?.charactersByAgentId.get(entity.agent.id) ?? null,
        fxTextures: assets?.fx ?? null,
        characterAnchor: charAnchor,
        onSelect: (agent) => {
          if (this.camera?.wasDragging() || this.playerController.isControlling()) {
            return;
          }
          this.selectAgent(agent.id);
        },
        onHoverChange: (agentId, hovered) => {
          if (hovered) {
            this.setHoveredAgent(agentId);
          } else if (this.hoveredAgentId === agentId) {
            this.setHoveredAgent(null);
          }
        },
      });
      this.entityLayer.addChild(sprite.container);
      this.overlayLabelLayer.addChild(sprite.labelContainer);
      this.spritesById.set(entity.agent.id, sprite);
      this.spritesByRoleKey.set(entity.agent.role_key, sprite);
    }

    this.walkability = new OfficeWalkability(this.floorplan, deskObstacles);
    this.idleBreakScheduler.rebuildBreakSpots();

    // 7. Mount controllable Visitor Avatar & trigger Warp-In choreography once when entering as Visitor
    if (this.isVisitorMode && this.visitorSkinKey !== null) {
      const spawnGrid = preservedVisitorPos ?? this.floorplan.visitorSpawnGrid;
      const visitor = new VisitorSprite({
        id: 'visitor-local',
        displayName: this.visitorDisplayName,
        skinKey: this.visitorSkinKey,
        spawnPosition: spawnGrid,
        textures: this.visitorTextures,
        fxTextures: assets?.fx ?? null,
        characterAnchor: charAnchor,
      });
      this.entityLayer.addChild(visitor.container);
      this.overlayLabelLayer.addChild(visitor.labelContainer);
      this.visitorSprite = visitor;
    }

    // 8. Owner Mailbox Unread Badge (floating pixel pill above entrance mailbox)
    this.rebuildMailboxBadge();

    if (!this.hasFittedCameraOnce) {
      this.hasFittedCameraOnce = true;
      this.camera.fitToViewport(
        this.host.clientWidth || 800,
        this.host.clientHeight || 560,
        this.worldBounds,
      );
    }

    if (this.isVisitorMode && this.visitorSprite !== null) {
      if (!this.hasPlayedVisitorWarpIn) {
        this.startVisitorWarpInSequence(this.visitorSprite);
      } else {
        this.playerController.syncAfterRebuild(preservedVisitorPos);
        if (this.isLocalWarpAnimating) {
          this.playerController.setInputLocked(true);
        }
      }
    } else {
      this.playerController.syncAfterRebuild(preservedControlledPos);
    }

    // 9. Re-mount any live multiplayer remote visitors cleanly onto the freshly built layers
    this.remotePeerManager.remountAfterSceneRebuild();

    // 10. Re-apply live Worker visual state (Priority 1) or instant hydrated running state (Priority 2)
    this.applyPendingVisualStatesAfterRebuild();
    this.emitVisualStatesIfChanged();

    // Preserve active selection highlight & refresh inspector metadata after entity updates
    if (this.selectedAgentId !== null) {
      const refreshedSprite = this.spritesById.get(this.selectedAgentId);
      if (refreshedSprite !== undefined) {
        refreshedSprite.setSelected(true);
        this.onAgentSelect?.({
          agent: refreshedSprite.agent,
          state: refreshedSprite.getState(),
          lastMessage: refreshedSprite.getLastMessage(),
        });
      } else {
        this.selectedAgentId = null;
        this.onAgentSelect?.(null);
      }
    }
  }

  private drawFloorGrid(bounds: GridBounds): void {
    if (this.floorLayer === null) {
      return;
    }

    const { minX, maxX, minY, maxY } = bounds;
    const palette = this.loadedAssets?.theme.manifest.palette;
    const slabLeftColor = parseCssHexToNumber(palette?.slabLeft ?? '#0f131c', 0x0f131c);
    const slabRightColor = parseCssHexToNumber(palette?.slabRight ?? '#171d2b', 0x171d2b);
    const rimColor = parseCssHexToNumber(palette?.rimBorder ?? '#3b4760', 0x3b4760);

    const slab = new Graphics();
    const topCorner = gridToIso(minX, minY);
    const rightCorner = gridToIso(maxX + 1, minY);
    const bottomCorner = gridToIso(maxX + 1, maxY + 1);
    const leftCorner = gridToIso(minX, maxY + 1);
    const slabThickness = 16;

    slab
      .poly([
        leftCorner.x,
        leftCorner.y,
        bottomCorner.x,
        bottomCorner.y,
        bottomCorner.x,
        bottomCorner.y + slabThickness,
        leftCorner.x,
        leftCorner.y + slabThickness,
      ])
      .fill({ color: slabLeftColor });

    slab
      .poly([
        bottomCorner.x,
        bottomCorner.y,
        rightCorner.x,
        rightCorner.y,
        rightCorner.x,
        rightCorner.y + slabThickness,
        bottomCorner.x,
        bottomCorner.y + slabThickness,
      ])
      .fill({ color: slabRightColor });

    this.floorLayer.addChild(slab);

    const baseAssets = this.loadedAssets?.theme.base;
    const floorTex = baseAssets?.floorTile ?? null;
    const floorAltTex = baseAssets?.floorTileAlt ?? floorTex;
    const floorCeoTex = baseAssets?.floorCeo ?? floorTex;
    const floorCorridorTex = baseAssets?.floorCorridor ?? floorTex;
    const floorAnchor = this.loadedAssets?.theme.manifest.anchors.floor ?? { x: 0.5, y: 0.5 };

    if (floorTex !== null) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        for (let gy = minY; gy <= maxY; gy += 1) {
          const center = gridToIso(gx + 0.5, gy + 0.5);
          const kind = classifyFloorTileKind(gx, gy, this.floorplan);
          let chosenTex: Texture = floorTex;
          if (kind === 'ceo' && floorCeoTex !== null) {
            chosenTex = floorCeoTex;
          } else if (kind === 'corridor' && floorCorridorTex !== null) {
            chosenTex = floorCorridorTex;
          } else if ((gx + gy) % 2 !== 0 && floorAltTex !== null) {
            chosenTex = floorAltTex;
          }

          const tileSprite = new Sprite(chosenTex);
          tileSprite.anchor.set(floorAnchor.x, floorAnchor.y);
          tileSprite.position.set(center.x, center.y);
          this.floorLayer.addChild(tileSprite);
        }
      }
    } else {
      const halfW = TILE_WIDTH / 2;
      const halfH = TILE_HEIGHT / 2;
      const fallbackTiles = new Graphics();
      for (let gx = minX; gx <= maxX; gx += 1) {
        for (let gy = minY; gy <= maxY; gy += 1) {
          const c = gridToIso(gx + 0.5, gy + 0.5);
          const kind = classifyFloorTileKind(gx, gy, this.floorplan);
          const fillColor =
            kind === 'ceo'
              ? 0x3f2d20
              : kind === 'corridor'
                ? 0x252f42
                : (gx + gy) % 2 === 0
                  ? 0x1e2536
                  : 0x181e2c;
          fallbackTiles
            .poly([
              c.x,
              c.y - halfH,
              c.x + halfW,
              c.y,
              c.x,
              c.y + halfH,
              c.x - halfW,
              c.y,
            ])
            .fill({ color: fillColor })
            .stroke({ color: 0x2e374c, width: 0.8, alpha: 0.6 });
        }
      }
      this.floorLayer.addChild(fallbackTiles);
    }

    const rim = new Graphics();
    rim
      .poly([
        topCorner.x,
        topCorner.y,
        rightCorner.x,
        rightCorner.y,
        bottomCorner.x,
        bottomCorner.y,
        leftCorner.x,
        leftCorner.y,
      ])
      .stroke({ color: rimColor, width: 1.5, alpha: 0.85 });
    this.floorLayer.addChild(rim);
  }

  private drawBackWallsAndSign(bounds: GridBounds): void {
    if (this.wallLayer === null) {
      return;
    }

    const wallLeftTex = this.loadedAssets?.theme.base.wallLeft ?? null;
    const wallRightTex = this.loadedAssets?.theme.base.wallRight ?? null;
    const wallSignTex = this.loadedAssets?.theme.base.wallSign ?? null;
    const { minX, maxX, minY, maxY } = bounds;

    if (wallLeftTex !== null) {
      for (let gy = minY; gy <= maxY; gy += 1) {
        const edgeMid = gridToIso(minX, gy + 0.5);
        const wallSprite = new Sprite(wallLeftTex);
        wallSprite.anchor.set(0.5, WALL_BASE_MIDPOINT_ANCHOR_Y);
        wallSprite.position.set(edgeMid.x, edgeMid.y);
        this.wallLayer.addChild(wallSprite);
      }
    }

    if (wallRightTex !== null) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        const edgeMid = gridToIso(gx + 0.5, minY);
        const wallSprite = new Sprite(wallRightTex);
        wallSprite.anchor.set(0.5, WALL_BASE_MIDPOINT_ANCHOR_Y);
        wallSprite.position.set(edgeMid.x, edgeMid.y);
        this.wallLayer.addChild(wallSprite);
      }
    }

    // Glowing "POH SOFTWARE HOUSE" wall sign mounted along upper-right studio wall
    if (wallSignTex !== null) {
      const signIso = gridToIso(
        this.floorplan.wallSignPlacement.gx,
        this.floorplan.wallSignPlacement.gy,
      );
      const signSprite = new Sprite(wallSignTex);
      signSprite.anchor.set(0.5, 0.5);
      signSprite.position.set(signIso.x + 12, signIso.y - 34);
      this.wallLayer.addChild(signSprite);
    }
  }

  private mountPartitionSegment(segment: FloorplanPartitionSegment): void {
    if (this.entityLayer === null || this.loadedAssets === null) {
      return;
    }

    const resolveTexture = (theme: LoadedThemeAssets): Texture | null => {
      if (segment.kind === 'glass-left') return theme.partitions.glassWallLeft;
      if (segment.kind === 'glass-right') return theme.partitions.glassWallRight;
      if (segment.kind === 'low-left') return theme.partitions.partitionLowLeft;
      return theme.partitions.partitionLowRight;
    };

    const initialTex = resolveTexture(this.loadedAssets.theme);
    if (initialTex === null) {
      return;
    }

    const isLeftAxis = segment.kind === 'glass-left' || segment.kind === 'low-left';
    const isGlass = segment.kind === 'glass-left' || segment.kind === 'glass-right';
    const edgeMid = isLeftAxis
      ? gridToIso(segment.gx, segment.gy + 0.5)
      : gridToIso(segment.gx + 0.5, segment.gy);

    const sprite = new Sprite(initialTex);
    sprite.anchor.set(
      0.5,
      isGlass ? WALL_BASE_MIDPOINT_ANCHOR_Y : LOW_PARTITION_BASE_MIDPOINT_ANCHOR_Y,
    );
    sprite.position.set(edgeMid.x, edgeMid.y);

    const depthX = isLeftAxis ? segment.gx - 0.05 : segment.gx + 0.5;
    const depthY = isLeftAxis ? segment.gy + 0.5 : segment.gy - 0.05;
    sprite.zIndex = computeIsoDepth(depthX, depthY, isGlass ? 12 : 9);

    this.entityLayer.addChild(sprite);
    this.architectureSprites.push({ sprite, resolveTexture });
  }

  private mountDepartmentProp(spec: FloorplanPropPlacement): void {
    if (this.entityLayer === null || this.loadedAssets === null) {
      return;
    }

    const resolveTexture = (theme: LoadedThemeAssets): Texture | null => theme.props[spec.prop];
    const initialTex = resolveTexture(this.loadedAssets.theme);
    if (initialTex === null) {
      return;
    }

    const propAnchor = this.loadedAssets.theme.manifest.anchors.prop;
    const iso = gridToIso(spec.gx + 0.5, spec.gy + 0.5);
    const sprite = new Sprite(initialTex);
    sprite.anchor.set(propAnchor.x, propAnchor.y);
    sprite.position.set(iso.x + (spec.offsetX ?? 0), iso.y + 4 + (spec.offsetY ?? 0));
    sprite.zIndex = computeIsoDepth(spec.gx + 0.5, spec.gy + 0.5, 5);

    if (spec.prop === 'mailbox') {
      this.mailboxAnchorWorldPos = { x: sprite.position.x, y: sprite.position.y };
      sprite.eventMode = 'static';
      sprite.cursor = 'pointer';
      sprite.hitArea = new Rectangle(-24, -52, 48, 56);
      sprite.on('pointerover', () => {
        sprite.tint = 0xe0f2fe;
        sprite.scale.set(1.06);
      });
      sprite.on('pointerout', () => {
        sprite.tint = 0xffffff;
        sprite.scale.set(1);
      });
      sprite.on('pointertap', (event) => {
        if (this.camera?.wasDragging()) {
          return;
        }
        event.stopPropagation();
        this.onInteractSound?.('greet');
        this.onOpenMailbox?.();
      });
    }

    this.entityLayer.addChild(sprite);
    this.architectureSprites.push({ sprite, resolveTexture });
  }

  private startVisitorWarpInSequence(visitor: VisitorSprite): void {
    this.hasPlayedVisitorWarpIn = true;
    this.isLocalWarpAnimating = true;
    visitor.setWarpVisual(0, 0.58, 1.35, -18);

    this.playerController.startControl(visitor.id, {
      allowAutoRecall: false,
      allowEscExit: false,
    });
    this.playerController.setInputLocked(true);

    const focusPt = visitor.getWorldFocusPoint();
    this.camera?.setFollowTarget(focusPt.x, focusPt.y, {
      targetScale: Math.max(this.camera.getScale(), 1.16),
      lerpRate: 6.5,
    });

    const anchor = visitor.getHeadAnchorWorldPos();
    this.onWarpSound?.('in');
    void this.warpEffectLayer
      .playWarpIn(anchor.x, anchor.y, this.activeThemeId, (progress) => {
        if (this.isDestroyed || this.visitorSprite === null) {
          return;
        }
        const eased = 1 - Math.pow(1 - progress, 3);
        const bounce = progress > 0.72 ? Math.sin(((progress - 0.72) / 0.28) * Math.PI) * 0.08 : 0;
        const scaleX = 0.58 + 0.42 * eased + bounce;
        const scaleY = 1.35 - 0.35 * eased - bounce * 0.6;
        const offsetY = -18 * (1 - eased);
        this.visitorSprite.setWarpVisual(Math.min(1, eased * 1.15), scaleX, scaleY, offsetY);
      })
      .then(() => {
        this.isLocalWarpAnimating = false;
        if (this.isDestroyed || this.visitorSprite === null) {
          return;
        }
        this.visitorSprite.setWarpVisual(1, 1, 1, 0);
        this.playerController.setInputLocked(false);
        this.speechBubbleLayer.showBubble({
          agentId: this.visitorSprite.id,
          text: 'Warped in!',
          accentColor: 0x38bdf8,
          durationSec: 2.6,
        });
      });
  }

  private rebuildMailboxBadge(): void {
    if (this.mailboxBadgeContainer !== null) {
      this.mailboxBadgeContainer.removeFromParent();
      this.mailboxBadgeContainer.destroy({ children: true, texture: false, textureSource: false });
      this.mailboxBadgeContainer = null;
    }

    if (
      this.isVisitorMode ||
      this.mailboxUnreadCount <= 0 ||
      this.overlayLabelLayer === null ||
      this.mailboxAnchorWorldPos === null
    ) {
      return;
    }

    const badgeText = this.mailboxUnreadCount > 9 ? '9+' : String(this.mailboxUnreadCount);
    const badge = new Container();
    badge.eventMode = 'static';
    badge.cursor = 'pointer';
    badge.position.set(this.mailboxAnchorWorldPos.x, this.mailboxAnchorWorldPos.y - 58);
    badge.zIndex = 2400;
    badge.on('pointertap', (event) => {
      if (this.camera?.wasDragging()) {
        return;
      }
      event.stopPropagation();
      this.onInteractSound?.('greet');
      this.onOpenMailbox?.();
    });

    const label = new Text({
      text: badgeText,
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9,
        fontWeight: '700',
        fill: 0xffffff,
      }),
    });
    label.anchor.set(0.5, 0.5);

    const w = Math.max(17, Math.ceil(label.width + 10));
    const h = 16;
    const bg = new Graphics();
    bg.roundRect(-w / 2, -h / 2, w, h, 8)
      .fill({ color: 0xef4444, alpha: 0.96 })
      .stroke({ color: 0xfef2f2, width: 1.2, alpha: 0.9 });

    badge.addChild(bg, label);
    this.overlayLabelLayer.addChild(badge);
    this.mailboxBadgeContainer = badge;
  }

  private drawZoneHeaderPlaques(): void {
    if (this.overlayLabelLayer === null) {
      return;
    }

    for (const zone of this.floorplan.zones) {
      const iso = gridToIso(zone.labelAnchor.x, zone.labelAnchor.y);
      const accent = parseCssHexToNumber(zone.accentHex, 0x94a3b8);

      const plaque = new Container();
      plaque.position.set(iso.x, iso.y - 26);
      plaque.zIndex = 1; // Below active agent badges on overlayLabelLayer, above all walls/desks

      const labelText = new Text({
        text: zone.zoneLabel,
        style: new TextStyle({
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 8,
          fontWeight: '700',
          fill: 0xd4d4d8,
          letterSpacing: 0.6,
        }),
      });
      labelText.anchor.set(0.5, 0.5);

      const padX = 6;
      const w = labelText.width + padX * 2;
      const h = 13;
      const bg = new Graphics();
      bg.roundRect(-w / 2, -h / 2, w, h, 3)
        .fill({ color: 0x090b10, alpha: 0.72 })
        .stroke({ color: accent, width: 0.9, alpha: 0.45 });

      plaque.addChild(bg, labelText);
      this.overlayLabelLayer.addChild(plaque);
    }
  }

  private createDeskVisual(
    agentId: string,
    pos: DeskPosition,
    isCeoExecutiveDesk: boolean,
  ): DeskVisual {
    const container = new Container();
    const iso = gridToIso(pos.x, pos.y);
    container.position.set(iso.x - 8, iso.y - 4);
    container.zIndex = computeIsoDepth(pos.x, pos.y, 6);
    container.eventMode = 'static';
    container.cursor = 'pointer';
    container.hitArea = new Rectangle(-36, -34, 72, 54);
    container.on('pointerover', () => {
      this.setHoveredAgent(agentId);
    });
    container.on('pointerout', () => {
      if (this.hoveredAgentId === agentId) {
        this.setHoveredAgent(null);
      }
    });
    container.on('pointertap', (event) => {
      if (this.camera?.wasDragging()) {
        return;
      }
      if (this.playerController.getMode() === 'manual') {
        event.stopPropagation();
        this.handleManualFloorClick(event.global);
        return;
      }
      if (this.playerController.isControlling()) {
        return;
      }
      event.stopPropagation();
      this.selectAgent(agentId);
    });

    const furniture = this.loadedAssets?.theme.furniture;
    const deskIdleTex = isCeoExecutiveDesk
      ? (furniture?.deskCeoIdle ?? furniture?.deskIdle ?? null)
      : (furniture?.deskIdle ?? null);
    const deskAnchor = this.loadedAssets?.theme.manifest.anchors.desk ?? { x: 0.5, y: 0.68 };

    if (deskIdleTex !== null) {
      const deskSprite = new Sprite(deskIdleTex);
      deskSprite.anchor.set(deskAnchor.x, deskAnchor.y);
      container.addChild(deskSprite);
      return {
        agentId,
        position: { ...pos },
        isCeoExecutiveDesk,
        container,
        deskSprite,
        fallbackScreenGlow: null,
        lastRenderedState: 'idle',
      };
    }

    const desk = new Graphics();
    const w = 32;
    const h = 16;
    const depth = 11;
    desk.ellipse(0, 6, 30, 14).fill({ color: 0x000000, alpha: 0.35 });
    desk.poly([-w, 0, 0, h, 0, h + depth, -w, depth]).fill({ color: 0x1f1f26 });
    desk.poly([0, h, w, 0, w, depth, 0, h + depth]).fill({ color: 0x272730 });
    desk
      .poly([0, -h, w, 0, 0, h, -w, 0])
      .fill({ color: 0x2e2e38 })
      .stroke({ color: 0x52525b, width: 1, alpha: 0.7 });
    desk.rect(-2, -13, 4, 8).fill({ color: 0x18181b });
    desk
      .roundRect(-11, -24, 22, 13, 2)
      .fill({ color: 0x18181b })
      .stroke({ color: 0x52525b, width: 1 });

    const fallbackScreenGlow = new Graphics();
    this.paintFallbackMonitorScreen(fallbackScreenGlow, 'idle');
    container.addChild(desk, fallbackScreenGlow);

    return {
      agentId,
      position: { ...pos },
      isCeoExecutiveDesk,
      container,
      deskSprite: null,
      fallbackScreenGlow,
      lastRenderedState: 'idle',
    };
  }

  private syncDeskVisualState(desk: DeskVisual, state: AgentVisualState, force = false): void {
    if (!force && desk.lastRenderedState === state) {
      return;
    }
    desk.lastRenderedState = state;

    if (desk.deskSprite !== null && this.loadedAssets !== null) {
      const f = this.loadedAssets.theme.furniture;
      const idleTex = desk.isCeoExecutiveDesk ? (f.deskCeoIdle ?? f.deskIdle) : f.deskIdle;
      const workTex = desk.isCeoExecutiveDesk ? (f.deskCeoWorking ?? f.deskWorking) : f.deskWorking;
      const alertTex = desk.isCeoExecutiveDesk ? (f.deskCeoAlert ?? f.deskAlert) : f.deskAlert;
      const deskAnchor = this.loadedAssets.theme.manifest.anchors.desk;

      const nextTex =
        state === 'alert'
          ? (alertTex ?? idleTex)
          : state === 'working' || state === 'walk_handoff'
            ? (workTex ?? idleTex)
            : idleTex;

      desk.deskSprite.anchor.set(deskAnchor.x, deskAnchor.y);
      if (nextTex !== null && desk.deskSprite.texture !== nextTex) {
        desk.deskSprite.texture = nextTex;
      }
      return;
    }

    if (desk.fallbackScreenGlow !== null) {
      this.paintFallbackMonitorScreen(desk.fallbackScreenGlow, state);
    }
  }

  private paintFallbackMonitorScreen(glow: Graphics, state: AgentVisualState): void {
    glow.clear();
    const color =
      state === 'working'
        ? 0x38bdf8
        : state === 'alert'
          ? 0xef4444
          : state === 'walk_handoff'
            ? 0x22d3ee
            : 0x3f3f46;
    const alpha = state === 'idle' ? 0.55 : 0.92;
    glow.roundRect(-9, -22, 18, 9, 1).fill({ color, alpha });
  }

  private resolveSprite(agentIdOrRoleKey: string): AgentSprite | undefined {
    return this.spritesById.get(agentIdOrRoleKey) ?? this.spritesByRoleKey.get(agentIdOrRoleKey);
  }

  private executeHandoffWalk(
    senderIdOrRole: string,
    targetIdOrRole: string,
    message?: string,
  ): void {
    const sprite = this.resolveSprite(senderIdOrRole);
    const targetSprite = this.resolveSprite(targetIdOrRole);
    if (sprite === undefined) {
      return;
    }

    if (targetSprite !== undefined && targetSprite !== sprite) {
      const fromSeat = this.seatsByAgentId.get(sprite.agent.id);
      const toSeat = this.seatsByAgentId.get(targetSprite.agent.id);
      const corridorPath =
        fromSeat !== undefined && toSeat !== undefined
          ? computeCorridorWaypoints(fromSeat, toSeat, this.floorplan)
          : targetSprite.homePosition;

      sprite.startWalkHandoff(corridorPath, message, () => {
        this.onHandoffReceiveSound?.();
        const targetIso = gridToIso(targetSprite.homePosition.x, targetSprite.homePosition.y);
        this.ripples.push({
          x: targetIso.x,
          y: targetIso.y + 4,
          color: 0x22d3ee,
          ageSec: 0,
          durationSec: 0.7,
        });
        if (targetSprite.isUnderManualControl()) {
          targetSprite.setPendingVisualState('working', message);
          this.playerController.recallForWork('Incoming handoff');
        } else if (targetSprite.isOnIdleBreak()) {
          targetSprite.setPendingVisualState('working', message);
          this.idleBreakScheduler.recallAgentForWork(targetSprite.agent.id);
        } else if (targetSprite.getState() === 'idle') {
          targetSprite.setState('working', message);
        }
      });
    } else {
      sprite.setState('idle', message);
    }
  }

  private clearAppliedHydratedAgent(): void {
    if (this.appliedHydratedAgentId === null) {
      return;
    }
    const prevId = this.appliedHydratedAgentId;
    this.appliedHydratedAgentId = null;

    const prevSprite = this.spritesById.get(prevId);
    if (
      prevSprite !== undefined &&
      prevSprite.getState() === 'working' &&
      !prevSprite.isUnderManualControl()
    ) {
      prevSprite.setState('idle');
      const desk = this.desksById.get(prevSprite.agent.id);
      if (desk !== undefined) {
        this.syncDeskVisualState(desk, 'idle');
      }
      this.emitVisualStatesIfChanged();
    }
  }

  private applyHydratedStateToScene(state: {
    readonly agentId: string;
    readonly statusText?: string;
  }): void {
    const sprite = this.resolveSprite(state.agentId);
    if (sprite === undefined) {
      return;
    }

    if (this.appliedHydratedAgentId !== null && this.appliedHydratedAgentId !== sprite.agent.id) {
      this.clearAppliedHydratedAgent();
    }

    const statusText = state.statusText ?? 'Working on task...';
    this.idleBreakScheduler.forceCancelBreakToDesk(sprite.agent.id);

    if (sprite.isUnderManualControl()) {
      sprite.setPendingVisualState('working', statusText);
    } else {
      sprite.setState('working', statusText);
    }

    const desk = this.desksById.get(sprite.agent.id);
    if (desk !== undefined) {
      this.syncDeskVisualState(desk, sprite.getState());
    }

    this.appliedHydratedAgentId = sprite.agent.id;

    if (
      state.statusText !== undefined &&
      state.statusText.trim().length > 0 &&
      this.hasShownHydratedBubbleForAgentId !== sprite.agent.id
    ) {
      this.hasShownHydratedBubbleForAgentId = sprite.agent.id;
      this.speechBubbleLayer.showBubble({
        agentId: sprite.agent.id,
        text: state.statusText,
        accentColor: 0x38bdf8,
        durationSec: 2.8,
      });
    }

    this.emitVisualStatesIfChanged();
  }

  private applyPendingVisualStatesAfterRebuild(): void {
    if (this.liveVisualByAgentKey.size > 0) {
      for (const [agentKey, visual] of this.liveVisualByAgentKey.entries()) {
        const sprite = this.resolveSprite(agentKey);
        if (sprite === undefined) {
          continue;
        }
        this.idleBreakScheduler.forceCancelBreakToDesk(sprite.agent.id);
        if (sprite.isUnderManualControl()) {
          sprite.setPendingVisualState(visual.state, visual.message);
        } else {
          sprite.setState(visual.state, visual.message);
        }
        const desk = this.desksById.get(sprite.agent.id);
        if (desk !== undefined) {
          this.syncDeskVisualState(desk, sprite.getState());
        }
      }
      return;
    }

    if (this.hydratedActiveAgent !== null && this.lastLiveRealtimeEventAt === 0) {
      this.applyHydratedStateToScene(this.hydratedActiveAgent);
    }
  }

  private recordLiveVisualState(
    event: ClientEventType,
    payload: AgentRealtimeBroadcastPayload,
    resolvedSprite: AgentSprite | undefined,
  ): void {
    if (event === 'task:done') {
      this.liveVisualByAgentKey.clear();
      return;
    }

    const canonicalKey = resolvedSprite?.agent.id ?? payload.agent_id;

    if (event === 'agent:idle') {
      this.liveVisualByAgentKey.delete(payload.agent_id);
      if (resolvedSprite !== undefined) {
        this.liveVisualByAgentKey.delete(resolvedSprite.agent.id);
        this.liveVisualByAgentKey.delete(resolvedSprite.agent.role_key);
      }
      return;
    }

    if (event === 'agent:working') {
      // Only one agent per company actively works at a time; clear stale working markers
      for (const [key, entry] of Array.from(this.liveVisualByAgentKey.entries())) {
        if (entry.state === 'working') {
          this.liveVisualByAgentKey.delete(key);
        }
      }
      this.liveVisualByAgentKey.set(canonicalKey, {
        state: 'working',
        ...(payload.message !== undefined ? { message: payload.message } : {}),
      });
      return;
    }

    if (event === 'agent:alert') {
      this.liveVisualByAgentKey.set(canonicalKey, {
        state: 'alert',
        ...(payload.message !== undefined ? { message: payload.message } : {}),
      });
      return;
    }

    if (event === 'agent:handoff') {
      this.liveVisualByAgentKey.delete(payload.agent_id);
      if (resolvedSprite !== undefined) {
        this.liveVisualByAgentKey.delete(resolvedSprite.agent.id);
        this.liveVisualByAgentKey.delete(resolvedSprite.agent.role_key);
      }
      if (payload.target_agent_id !== undefined) {
        const targetSprite = this.resolveSprite(payload.target_agent_id);
        const targetKey = targetSprite?.agent.id ?? payload.target_agent_id;
        this.liveVisualByAgentKey.set(targetKey, {
          state: 'working',
          ...(payload.message !== undefined ? { message: payload.message } : {}),
        });
      }
    }
  }

  private handleBusEvent(event: ClientEventType, payload: AgentRealtimeBroadcastPayload): void {
    this.lastLiveRealtimeEventAt = Date.now();
    const sprite = event === 'task:done' ? undefined : this.resolveSprite(payload.agent_id);
    this.recordLiveVisualState(event, payload, sprite);

    if (event === 'task:done') {
      this.appliedHydratedAgentId = null;
      this.hasShownHydratedBubbleForAgentId = null;
      if (!this.isInitialized || this.spritesById.size === 0) {
        return;
      }
      this.ambientFxLayer.triggerCelebration(this.worldBounds);
      const celebrateTexts = ['Shipped!', 'Done!', 'All green!'];
      let idx = 0;

      for (const s of this.spritesById.values()) {
        if (s.isUnderManualControl()) {
          s.setPendingVisualState('idle', 'Task completed');
          continue;
        }
        s.triggerCelebrateJump(idx * 0.045);
        if (idx < celebrateTexts.length) {
          this.speechBubbleLayer.showBubble({
            agentId: s.agent.id,
            text: celebrateTexts[idx] ?? 'Done!',
            accentColor: 0x34d399,
            durationSec: 2.6,
          });
        }
        const pos = s.getCurrentGridPosition();
        const iso = gridToIso(pos.x, pos.y);
        this.ripples.push({
          x: iso.x,
          y: iso.y + 4,
          color: 0x22c55e,
          ageSec: 0,
          durationSec: 1.1,
        });
        idx += 1;
      }
      return;
    }

    if (sprite === undefined) {
      return;
    }

    // Live Worker broadcast supersedes any Layer 2 hydrated agent; revert if a different agent was hydrated
    if (this.appliedHydratedAgentId !== null && this.appliedHydratedAgentId !== sprite.agent.id) {
      this.clearAppliedHydratedAgent();
    } else if (this.appliedHydratedAgentId === sprite.agent.id) {
      this.appliedHydratedAgentId = null;
    }

    if (event === 'agent:idle') {
      if (sprite.isUnderManualControl() || sprite.isOnIdleBreak()) {
        sprite.setPendingVisualState('idle', payload.message);
        return;
      }
      sprite.setState('idle', payload.message);
      return;
    }

    if (event === 'agent:working') {
      const alreadyWorking = sprite.getState() === 'working';
      const nextText = payload.message ?? 'Working on task...';
      if (!alreadyWorking || sprite.getLastMessage() !== nextText) {
        this.speechBubbleLayer.showBubble({
          agentId: sprite.agent.id,
          text: nextText,
          accentColor: 0x38bdf8,
          durationSec: 3.1,
        });
      }
      if (sprite.isUnderManualControl()) {
        sprite.setPendingVisualState('working', payload.message);
        this.playerController.recallForWork('Incoming task');
        return;
      }
      if (sprite.isOnIdleBreak()) {
        sprite.setPendingVisualState('working', payload.message);
        this.idleBreakScheduler.recallAgentForWork(sprite.agent.id);
        return;
      }
      sprite.setState('working', payload.message);
      return;
    }

    if (event === 'agent:alert') {
      this.speechBubbleLayer.showBubble({
        agentId: sprite.agent.id,
        text: payload.message ?? 'Needs attention!',
        accentColor: 0xef4444,
        durationSec: 3.4,
      });
      const iso = gridToIso(sprite.homePosition.x, sprite.homePosition.y);
      this.ripples.push({
        x: iso.x,
        y: iso.y + 4,
        color: 0xef4444,
        ageSec: 0,
        durationSec: 0.9,
      });
      if (sprite.isUnderManualControl()) {
        sprite.setPendingVisualState('alert', payload.message);
        this.playerController.recallForWork('Agent alert');
        return;
      }
      if (sprite.isOnIdleBreak()) {
        sprite.setPendingVisualState('alert', payload.message);
        this.idleBreakScheduler.recallAgentForWork(sprite.agent.id);
        return;
      }
      sprite.setState('alert', payload.message);
      return;
    }

    if (event === 'agent:handoff') {
      const targetSprite =
        payload.target_agent_id !== undefined
          ? this.resolveSprite(payload.target_agent_id)
          : undefined;

      this.speechBubbleLayer.showBubble({
        agentId: sprite.agent.id,
        text:
          targetSprite !== undefined
            ? `Handoff -> ${targetSprite.agent.name}`
            : (payload.message ?? 'Handoff sent'),
        accentColor: 0x22d3ee,
        durationSec: 2.9,
      });

      // If the receiver is currently walking around under player control or on idle break, recall immediately
      if (targetSprite !== undefined && targetSprite.isUnderManualControl()) {
        targetSprite.setPendingVisualState('working', payload.message);
        this.playerController.recallForWork('Incoming handoff');
      } else if (targetSprite !== undefined && targetSprite.isOnIdleBreak()) {
        targetSprite.setPendingVisualState('working', payload.message);
        this.idleBreakScheduler.recallAgentForWork(targetSprite.agent.id);
      }

      // If the sender is currently walking around under player control, recall first then deliver
      if (sprite.isUnderManualControl()) {
        if (targetSprite !== undefined && targetSprite !== sprite) {
          this.pendingControlledHandoff = {
            senderAgentId: sprite.agent.id,
            targetAgentId: targetSprite.agent.id,
            ...(payload.message !== undefined ? { message: payload.message } : {}),
          };
          this.playerController.recallForWork('Outgoing handoff');
        } else {
          sprite.setPendingVisualState('idle', payload.message);
          this.playerController.recallForWork('Incoming task');
        }
        return;
      }

      // If sender was on an idle break, cancel break immediately and deliver handoff
      if (sprite.isOnIdleBreak()) {
        this.idleBreakScheduler.cancelAgentBreakForControl(sprite.agent.id);
      }

      if (targetSprite !== undefined && targetSprite !== sprite) {
        this.executeHandoffWalk(sprite.agent.id, targetSprite.agent.id, payload.message);
      } else {
        sprite.setState('idle', payload.message);
      }
    }
  }

  private readonly handleTick = (ticker: Ticker): void => {
    const deltaSec = Math.min(ticker.deltaMS / 1_000, 0.05);
    this.playerController.tick(deltaSec);
    this.idleBreakScheduler.tick(deltaSec);

    const controlledId = this.playerController.getControlledAgentId();
    const controlledEntity =
      controlledId !== null ? this.resolveControllableEntity(controlledId) : undefined;
    if (controlledEntity !== undefined) {
      const focusPt = controlledEntity.getWorldFocusPoint();
      this.camera?.setFollowTarget(focusPt.x, focusPt.y);
    } else if (this.autoDirectorEnabled) {
      // Auto-Director priority: walk_handoff -> alert -> working -> smooth return to overview
      let directorTarget: AgentSprite | null = null;
      let directorPriority = 0;

      for (const sprite of this.spritesById.values()) {
        const st = sprite.getState();
        const prio =
          st === 'walk_handoff' ? 3 : st === 'alert' ? 2 : st === 'working' ? 1 : 0;
        if (prio > directorPriority) {
          directorPriority = prio;
          directorTarget = sprite;
        }
      }

      if (directorTarget !== null && this.camera !== null) {
        this.autoDirectorWasTracking = true;
        const focusPt = directorTarget.getWorldFocusPoint();
        this.camera.setFollowTarget(focusPt.x, focusPt.y, {
          targetScale: Math.max(this.camera.getScale(), 1.12),
          lerpRate: 4.2,
          allowManualPanBreak: true,
        });
      } else if (this.autoDirectorWasTracking) {
        this.autoDirectorWasTracking = false;
        this.camera?.animateToOverview();
      }
    }

    this.camera?.tick(deltaSec);
    this.dayNightLighting.tick(deltaSec);
    this.ambientFxLayer.setNightIntensity(this.dayNightLighting.getNightIntensity());

    this.remotePeerManager.tick(deltaSec);
    const walkingPositions: DeskPosition[] = [
      ...this.idleBreakScheduler.getActiveWalkingPositions(),
      ...this.remotePeerManager.getActiveWalkingPositions(),
    ];
    if (this.visitorSprite !== null) {
      this.visitorSprite.tick(deltaSec);
      walkingPositions.push(this.visitorSprite.getCurrentGridPosition());
    }
    if (this.mailboxBadgeContainer !== null && this.mailboxAnchorWorldPos !== null) {
      this.mailboxBadgeElapsedSec += deltaSec;
      const bounceY = Math.sin(this.mailboxBadgeElapsedSec * 5.2) * 2.5;
      this.mailboxBadgeContainer.position.set(
        this.mailboxAnchorWorldPos.x,
        this.mailboxAnchorWorldPos.y - 58 + bounceY,
      );
    }
    const workingDeskPoints: IsoPoint[] = [];
    const coworkerCandidates: CoworkerCandidate[] = [];

    for (const sprite of this.spritesById.values()) {
      sprite.tick(deltaSec);
      const liveState = sprite.getState();
      const curGrid = sprite.getCurrentGridPosition();

      if (liveState === 'walk_handoff' || sprite.isUnderManualControl()) {
        walkingPositions.push(curGrid);
      }

      // Subtle dust puffs beneath walking NPCs (no NPC footstep audio to avoid noise clutter)
      if (!sprite.isUnderManualControl() && (liveState === 'walk_handoff' || sprite.isOnIdleBreak())) {
        const tracker = this.npcDustTrackById.get(sprite.agent.id);
        if (tracker !== undefined) {
          const moved = Math.hypot(curGrid.x - tracker.lastX, curGrid.y - tracker.lastY);
          tracker.lastX = curGrid.x;
          tracker.lastY = curGrid.y;
          tracker.strideAcc += moved;
          if (tracker.strideAcc >= 0.72) {
            tracker.strideAcc %= 0.72;
            const npcSurface = resolveFloorSurface(
              curGrid.x,
              curGrid.y,
              this.floorplan,
              this.activeThemeId,
            );
            this.footstepDustLayer.spawnDust(
              sprite.container.position.x,
              sprite.container.position.y,
              npcSurface,
              true,
            );
          }
        } else {
          this.npcDustTrackById.set(sprite.agent.id, {
            lastX: curGrid.x,
            lastY: curGrid.y,
            strideAcc: 0,
          });
        }
      } else {
        this.npcDustTrackById.delete(sprite.agent.id);
      }

      if (controlledId !== null && sprite.agent.id !== controlledId) {
        coworkerCandidates.push({
          agent: sprite.agent,
          gridPosition: curGrid,
          worldX: sprite.container.position.x,
          worldY: sprite.container.position.y,
        });
      }

      const desk = this.desksById.get(sprite.agent.id);
      if (desk !== undefined) {
        this.syncDeskVisualState(desk, liveState);
        if (liveState === 'working' && !sprite.isUnderManualControl() && !sprite.isOnIdleBreak()) {
          workingDeskPoints.push({ x: desk.container.position.x, y: desk.container.position.y });
        }
      }
    }

    // Proximity `[E]` target detection & gentle coworker bump greeting during manual control
    if (
      this.playerController.getMode() === 'manual' &&
      controlledId !== null &&
      controlledEntity !== undefined &&
      !this.isLocalWarpAnimating
    ) {
      const playerGrid = controlledEntity.getCurrentGridPosition();
      const nearest = findNearestInteractionTarget(
        playerGrid,
        controlledId,
        this.floorplan,
        coworkerCandidates,
      );
      this.activeInteractionTarget = nearest;
      this.interactionPromptLayer.setTarget(nearest);
      this.playerController.setNearbyInteractionLabel(nearest?.label ?? null);
      this.emitInteractionTargetIfChanged(nearest);

      const nowMs = Date.now();
      for (const coworker of coworkerCandidates) {
        const dist = Math.hypot(
          playerGrid.x - coworker.gridPosition.x,
          playerGrid.y - coworker.gridPosition.y,
        );
        if (dist <= COWORKER_BUMP_RADIUS_TILES) {
          const lastGreetedAt = this.coworkerBumpCooldownById.get(coworker.agent.id) ?? 0;
          if (nowMs - lastGreetedAt >= 4_500) {
            this.greetCoworker(coworker.agent.id);
            break;
          }
        }
      }
    } else {
      if (this.activeInteractionTarget !== null) {
        this.activeInteractionTarget = null;
        this.interactionPromptLayer.setTarget(null);
        this.playerController.setNearbyInteractionLabel(null);
        this.emitInteractionTargetIfChanged(null);
      }
    }

    // Update proximity-triggered 3-frame auto doors (AI handoffs + controlled agent/visitor + idle breaks)
    for (const door of this.doors) {
      door.tick(deltaSec, walkingPositions);
    }

    this.footstepDustLayer.tick(deltaSec);
    this.ambientFxLayer.tick(deltaSec, workingDeskPoints);
    this.warpEffectLayer.tick(deltaSec);
    const resolveHeadAnchor = (entityId: string): IsoPoint | null => {
      const agentHead = this.spritesById.get(entityId)?.getHeadAnchorWorldPos();
      if (agentHead !== undefined) {
        return agentHead;
      }
      if (this.visitorSprite !== null && this.visitorSprite.id === entityId) {
        return this.visitorSprite.getHeadAnchorWorldPos();
      }
      return this.remotePeerManager.resolveHeadAnchorByEntityId(entityId);
    };
    this.speechBubbleLayer.tick(deltaSec, resolveHeadAnchor);
    this.emoteBubbleLayer.tick(deltaSec, resolveHeadAnchor);
    this.interactionPromptLayer.tick(deltaSec);
    this.renderFxLayer(deltaSec);
    this.emitVisualStatesIfChanged();
  };

  private emitVisualStatesIfChanged(): void {
    if (this.onVisualStatesChange === undefined) {
      return;
    }

    const parts: string[] = [];
    const snapshot: Record<string, AgentVisualState> = {};
    for (const [id, sprite] of this.spritesById.entries()) {
      const state = sprite.getState();
      snapshot[id] = state;
      parts.push(`${id}:${state}`);
    }
    const sig = parts.join('|');
    if (sig !== this.lastEmittedVisualStateSig) {
      this.lastEmittedVisualStateSig = sig;
      this.onVisualStatesChange(snapshot);
    }
  }

  private renderFxLayer(deltaSec: number): void {
    if (this.fxGraphics === null) {
      return;
    }
    this.fxGraphics.clear();

    const handoffLineColor = parseCssHexToNumber(
      this.loadedAssets?.theme.manifest.palette.handoffLine ?? '#22d3ee',
      0x22d3ee,
    );

    // Draw multi-segment corridor handoff trajectory lines
    for (const sprite of this.spritesById.values()) {
      const remaining = sprite.getRemainingHandoffWaypoints();
      if (remaining.length > 0) {
        const currentIso = gridToIso(
          sprite.getCurrentGridPosition().x,
          sprite.getCurrentGridPosition().y,
        );
        this.fxGraphics.moveTo(currentIso.x, currentIso.y + 6);
        for (const wp of remaining) {
          const wpIso = gridToIso(wp.x, wp.y);
          this.fxGraphics.lineTo(wpIso.x, wpIso.y + 6);
        }
        this.fxGraphics.stroke({ color: handoffLineColor, width: 1.6, alpha: 0.45 });
      }
    }

    // Draw expanding ripples (delivery & task:done)
    for (let i = this.ripples.length - 1; i >= 0; i -= 1) {
      const ripple = this.ripples[i];
      if (ripple === undefined) {
        continue;
      }
      ripple.ageSec += deltaSec;
      if (ripple.ageSec >= ripple.durationSec) {
        this.ripples.splice(i, 1);
        continue;
      }

      const progress = ripple.ageSec / ripple.durationSec;
      const radiusX = 14 + progress * 34;
      const radiusY = 7 + progress * 17;
      const alpha = (1 - progress) * 0.75;
      this.fxGraphics
        .ellipse(ripple.x, ripple.y, radiusX, radiusY)
        .stroke({ color: ripple.color, width: 2, alpha });
    }
  }
}
