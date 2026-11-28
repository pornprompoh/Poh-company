import type {
  Agent,
  AgentRealtimeBroadcastPayload,
  AgentVisualState,
  ClientEventType,
  DeskPosition,
} from '@poh-company/shared';
import { Application, Container, Graphics, Sprite, type Texture, type Ticker } from 'pixi.js';
import type { ClientEventBus } from '@/core/event-bus';
import { AgentSprite } from '@/features/office-canvas/agent-sprite';
import { CameraController } from '@/features/office-canvas/camera-controller';
import {
  TILE_HEIGHT,
  TILE_WIDTH,
  computeGridBounds,
  computeIsoDepth,
  computeWorldScreenBounds,
  gridToIso,
  type GridBounds,
  type WorldScreenBounds,
} from '@/features/office-canvas/isometric-math';
import {
  DEFAULT_OFFICE_THEME_ID,
  parseCssHexToNumber,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';
import {
  loadOfficeAssetBundle,
  loadThemeAssetsOnly,
  type LoadedOfficeAssetBundle,
} from '@/features/office-canvas/pixel-asset-loader';
import type { OfficeAgentEntity } from '@/features/office-canvas/use-company-agents';

export interface SelectedAgentInfo {
  readonly agent: Agent;
  readonly state: AgentVisualState;
  readonly lastMessage: string | null;
}

export interface OfficeSceneOptions {
  readonly hostElement: HTMLElement;
  readonly eventBus: ClientEventBus;
  readonly themeId?: OfficeThemeId;
  readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;
}

interface DeskVisual {
  readonly agentId: string;
  readonly position: DeskPosition;
  readonly container: Container;
  readonly deskSprite: Sprite | null;
  readonly fallbackScreenGlow: Graphics | null;
  lastRenderedState: AgentVisualState;
}

interface ActiveRipple {
  readonly x: number;
  readonly y: number;
  readonly color: number;
  ageSec: number;
  readonly durationSec: number;
}

const WALL_BASE_MIDPOINT_ANCHOR_Y = 81 / 96;

export class OfficeScene {
  private readonly host: HTMLElement;
  private readonly eventBus: ClientEventBus;
  private readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;

  private app: Application | null = null;
  private worldContainer: Container | null = null;
  private floorLayer: Container | null = null;
  private wallLayer: Container | null = null;
  private propsLayer: Container | null = null;
  private entityLayer: Container | null = null;
  private fxLayer: Container | null = null;
  private fxGraphics: Graphics | null = null;
  private overlayLabelLayer: Container | null = null;

  private camera: CameraController | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly spritesById = new Map<string, AgentSprite>();
  private readonly spritesByRoleKey = new Map<string, AgentSprite>();
  private readonly desksById = new Map<string, DeskVisual>();
  private readonly ripples: ActiveRipple[] = [];

  private unsubscribeBus: (() => void) | null = null;
  private worldBounds: WorldScreenBounds | null = null;
  private lastGridBounds: GridBounds | null = null;
  private lastDeskPositions: readonly DeskPosition[] = [];
  private pendingEntities: readonly OfficeAgentEntity[] = [];
  private activeThemeId: OfficeThemeId;
  private loadedAssets: LoadedOfficeAssetBundle | null = null;
  private assetLoadGeneration = 0;
  private themeSwapRequestId = 0;
  private isInitialized = false;
  private isDestroyed = false;

  public constructor(options: OfficeSceneOptions) {
    this.host = options.hostElement;
    this.eventBus = options.eventBus;
    this.activeThemeId = options.themeId ?? DEFAULT_OFFICE_THEME_ID;
    this.onAgentSelect = options.onAgentSelect;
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

    // React StrictMode safety: bail out cleanly if destroyed while init() was awaiting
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
    this.propsLayer = new Container();
    this.propsLayer.sortableChildren = true;
    this.entityLayer = new Container();
    this.entityLayer.sortableChildren = true;
    this.fxLayer = new Container();
    this.fxGraphics = new Graphics();
    this.fxLayer.addChild(this.fxGraphics);
    this.overlayLabelLayer = new Container();
    this.overlayLabelLayer.sortableChildren = true;

    // Strict layer stack: floor -> walls -> props -> depth-sorted desks & agents -> FX -> top overlay labels
    this.worldContainer.addChild(
      this.floorLayer,
      this.wallLayer,
      this.propsLayer,
      this.entityLayer,
      this.fxLayer,
      this.overlayLabelLayer,
    );
    app.stage.addChild(this.worldContainer);

    this.camera = new CameraController({
      hostElement: this.host,
      worldContainer: this.worldContainer,
      onBackgroundClick: () => {
        this.onAgentSelect?.(null);
      },
    });

    this.unsubscribeBus = this.eventBus.onAny((event, payload) => {
      this.handleBusEvent(event, payload);
    });

    app.ticker.add(this.handleTick);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isDestroyed || this.app === null) {
        return;
      }
      this.app.resize();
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

  public async setTheme(themeId: OfficeThemeId): Promise<void> {
    if (this.activeThemeId === themeId) {
      return;
    }
    this.activeThemeId = themeId;

    if (!this.isInitialized || this.isDestroyed) {
      return;
    }

    // If initial scene assets haven't mounted yet, trigger a full asset load for the new theme.
    if (this.loadedAssets === null || this.lastGridBounds === null) {
      await this.loadAssetsAndRebuild();
      return;
    }

    // Live Theme Swap with Race Condition Guard:
    // Preserves camera Pan/Zoom, active AgentSprite states/walk_handoff, and overlayLabelLayer.
    const swapId = ++this.themeSwapRequestId;
    const nextTheme = await loadThemeAssetsOnly(themeId);

    if (
      this.isDestroyed ||
      swapId !== this.themeSwapRequestId ||
      this.loadedAssets === null ||
      this.lastGridBounds === null
    ) {
      return;
    }

    this.loadedAssets = {
      ...this.loadedAssets,
      themeId,
      theme: nextTheme,
    };

    this.clearEnvironmentLayers();
    this.drawFloorGrid(this.lastGridBounds);
    this.drawBackWalls(this.lastGridBounds);
    this.drawThemeProps(this.lastGridBounds, this.lastDeskPositions);

    for (const desk of this.desksById.values()) {
      const liveState = this.spritesById.get(desk.agentId)?.getState() ?? 'idle';
      this.syncDeskVisualState(desk, liveState, true);
    }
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
    this.propsLayer = null;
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

    const bundle = await loadOfficeAssetBundle(
      themeSnapshot,
      entitiesSnapshot.map((item) => item.agent),
    );

    if (this.isDestroyed || generation !== this.assetLoadGeneration) {
      return;
    }

    this.loadedAssets = bundle;
    this.rebuildWorld(entitiesSnapshot);
  }

  private clearEnvironmentLayers(): void {
    const destroyOpts = { children: true, texture: false, textureSource: false } as const;
    this.floorLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.wallLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.propsLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
  }

  private clearEntities(): void {
    const destroyOpts = { children: true, texture: false, textureSource: false } as const;

    for (const sprite of this.spritesById.values()) {
      sprite.destroy();
    }
    this.spritesById.clear();
    this.spritesByRoleKey.clear();

    for (const desk of this.desksById.values()) {
      desk.container.destroy(destroyOpts);
    }
    this.desksById.clear();

    this.clearEnvironmentLayers();
    this.overlayLabelLayer?.removeChildren().forEach((child) => child.destroy(destroyOpts));
    this.fxGraphics?.clear();
    this.ripples.length = 0;
  }

  private rebuildWorld(entities: readonly OfficeAgentEntity[]): void {
    if (
      this.floorLayer === null ||
      this.wallLayer === null ||
      this.propsLayer === null ||
      this.entityLayer === null ||
      this.overlayLabelLayer === null ||
      this.camera === null
    ) {
      return;
    }

    this.clearEntities();

    const positions = entities.map((item) => item.companyAgent.desk_position);
    const gridBounds = computeGridBounds(positions, 2);
    this.lastGridBounds = gridBounds;
    this.lastDeskPositions = positions;
    this.worldBounds = computeWorldScreenBounds(gridBounds);

    this.drawFloorGrid(gridBounds);
    this.drawBackWalls(gridBounds);
    this.drawThemeProps(gridBounds, positions);

    const assets = this.loadedAssets;
    const charAnchor = assets?.theme.manifest.anchors.character;

    for (const entity of entities) {
      const deskPos = entity.companyAgent.desk_position;
      const deskVisual = this.createDeskVisual(entity.agent.id, deskPos);
      this.entityLayer.addChild(deskVisual.container);
      this.desksById.set(entity.agent.id, deskVisual);

      const sprite = new AgentSprite({
        agent: entity.agent,
        homePosition: deskPos,
        characterTextures: assets?.charactersByAgentId.get(entity.agent.id) ?? null,
        fxTextures: assets?.fx ?? null,
        characterAnchor: charAnchor,
        onSelect: (agent, state, lastMessage) => {
          this.onAgentSelect?.({ agent, state, lastMessage });
        },
      });
      this.entityLayer.addChild(sprite.container);
      this.overlayLabelLayer.addChild(sprite.labelContainer);
      this.spritesById.set(entity.agent.id, sprite);
      this.spritesByRoleKey.set(entity.agent.role_key, sprite);
    }

    this.camera.fitToViewport(
      this.host.clientWidth || 800,
      this.host.clientHeight || 560,
      this.worldBounds,
    );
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
    const slabThickness = 14;

    // Platform base left & right edges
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

    const floorTex = this.loadedAssets?.theme.base.floorTile ?? null;
    const floorAltTex = this.loadedAssets?.theme.base.floorTileAlt ?? floorTex;
    const floorAnchor = this.loadedAssets?.theme.manifest.anchors.floor ?? { x: 0.5, y: 0.5 };

    if (floorTex !== null) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        for (let gy = minY; gy <= maxY; gy += 1) {
          const center = gridToIso(gx + 0.5, gy + 0.5);
          const isAlt = (gx + gy) % 2 !== 0;
          const tileSprite = new Sprite(isAlt && floorAltTex !== null ? floorAltTex : floorTex);
          tileSprite.anchor.set(floorAnchor.x, floorAnchor.y);
          tileSprite.position.set(center.x, center.y);
          this.floorLayer.addChild(tileSprite);
        }
      }
    } else {
      // Safe Graphics fallback when floor PNGs are unavailable
      const halfW = TILE_WIDTH / 2;
      const halfH = TILE_HEIGHT / 2;
      const fallbackTiles = new Graphics();
      for (let gx = minX; gx <= maxX; gx += 1) {
        for (let gy = minY; gy <= maxY; gy += 1) {
          const c = gridToIso(gx + 0.5, gy + 0.5);
          const isChecker = (gx + gy) % 2 === 0;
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
            .fill({ color: isChecker ? 0x1e2536 : 0x181e2c })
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
      .stroke({ color: rimColor, width: 1.4, alpha: 0.8 });
    this.floorLayer.addChild(rim);
  }

  private drawBackWalls(bounds: GridBounds): void {
    if (this.wallLayer === null) {
      return;
    }

    const wallLeftTex = this.loadedAssets?.theme.base.wallLeft ?? null;
    const wallRightTex = this.loadedAssets?.theme.base.wallRight ?? null;
    const { minX, maxX, minY, maxY } = bounds;

    // Back-left wall along gx = minX, gy = minY..maxY
    if (wallLeftTex !== null) {
      for (let gy = minY; gy <= maxY; gy += 1) {
        const edgeMid = gridToIso(minX, gy + 0.5);
        const wallSprite = new Sprite(wallLeftTex);
        wallSprite.anchor.set(0.5, WALL_BASE_MIDPOINT_ANCHOR_Y);
        wallSprite.position.set(edgeMid.x, edgeMid.y);
        this.wallLayer.addChild(wallSprite);
      }
    }

    // Back-right wall along gy = minY, gx = minX..maxX
    if (wallRightTex !== null) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        const edgeMid = gridToIso(gx + 0.5, minY);
        const wallSprite = new Sprite(wallRightTex);
        wallSprite.anchor.set(0.5, WALL_BASE_MIDPOINT_ANCHOR_Y);
        wallSprite.position.set(edgeMid.x, edgeMid.y);
        this.wallLayer.addChild(wallSprite);
      }
    }
  }

  private drawThemeProps(bounds: GridBounds, deskPositions: readonly DeskPosition[]): void {
    if (this.propsLayer === null || this.loadedAssets === null) {
      return;
    }

    const { manifest, props } = this.loadedAssets.theme;
    const propAnchor = manifest.anchors.prop;
    const occupiedKeys = new Set<string>();

    // Reserve each desk tile + immediate neighbor to prevent prop overlap
    for (const desk of deskPositions) {
      const rx = Math.round(desk.x);
      const ry = Math.round(desk.y);
      occupiedKeys.add(`${rx},${ry}`);
      occupiedKeys.add(`${rx - 1},${ry}`);
      occupiedKeys.add(`${rx},${ry - 1}`);
    }

    for (const placement of manifest.decorPlacements) {
      const texture: Texture | null = props[placement.prop];
      if (texture === null) {
        continue;
      }

      const gx = Math.min(bounds.maxX, Math.max(bounds.minX, bounds.minX + placement.offsetX));
      const gy = Math.min(bounds.maxY, Math.max(bounds.minY, bounds.minY + placement.offsetY));

      if (occupiedKeys.has(`${gx},${gy}`)) {
        continue;
      }
      occupiedKeys.add(`${gx},${gy}`);

      const iso = gridToIso(gx + 0.5, gy + 0.5);
      const propSprite = new Sprite(texture);
      propSprite.anchor.set(propAnchor.x, propAnchor.y);
      propSprite.position.set(iso.x, iso.y + 4);
      propSprite.zIndex = computeIsoDepth(gx, gy, 4);
      this.propsLayer.addChild(propSprite);
    }
  }

  private createDeskVisual(agentId: string, pos: DeskPosition): DeskVisual {
    const container = new Container();
    const iso = gridToIso(pos.x, pos.y);
    container.position.set(iso.x - 8, iso.y - 4);
    container.zIndex = computeIsoDepth(pos.x, pos.y, 6);

    const deskIdleTex = this.loadedAssets?.theme.furniture.deskIdle ?? null;
    const deskAnchor = this.loadedAssets?.theme.manifest.anchors.desk ?? { x: 0.5, y: 0.68 };

    if (deskIdleTex !== null) {
      const deskSprite = new Sprite(deskIdleTex);
      deskSprite.anchor.set(deskAnchor.x, deskAnchor.y);
      container.addChild(deskSprite);
      return {
        agentId,
        position: { ...pos },
        container,
        deskSprite,
        fallbackScreenGlow: null,
        lastRenderedState: 'idle',
      };
    }

    // Safe Placeholder Fallback if desk PNGs are missing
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
      const { deskIdle, deskWorking, deskAlert } = this.loadedAssets.theme.furniture;
      const deskAnchor = this.loadedAssets.theme.manifest.anchors.desk;
      const nextTex =
        state === 'alert'
          ? (deskAlert ?? deskIdle)
          : state === 'working' || state === 'walk_handoff'
            ? (deskWorking ?? deskIdle)
            : deskIdle;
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

  private handleBusEvent(event: ClientEventType, payload: AgentRealtimeBroadcastPayload): void {
    if (event === 'task:done') {
      for (const sprite of this.spritesById.values()) {
        sprite.triggerCelebrate();
        const pos = sprite.getCurrentGridPosition();
        const iso = gridToIso(pos.x, pos.y);
        this.ripples.push({
          x: iso.x,
          y: iso.y + 4,
          color: 0x22c55e,
          ageSec: 0,
          durationSec: 1.1,
        });
      }
      return;
    }

    const sprite = this.resolveSprite(payload.agent_id);
    if (sprite === undefined) {
      return;
    }

    if (event === 'agent:idle') {
      sprite.setState('idle', payload.message);
      return;
    }

    if (event === 'agent:working') {
      sprite.setState('working', payload.message);
      return;
    }

    if (event === 'agent:alert') {
      sprite.setState('alert', payload.message);
      const iso = gridToIso(sprite.homePosition.x, sprite.homePosition.y);
      this.ripples.push({
        x: iso.x,
        y: iso.y + 4,
        color: 0xef4444,
        ageSec: 0,
        durationSec: 0.9,
      });
      return;
    }

    if (event === 'agent:handoff') {
      const targetSprite =
        payload.target_agent_id !== undefined
          ? this.resolveSprite(payload.target_agent_id)
          : undefined;

      if (targetSprite !== undefined && targetSprite !== sprite) {
        sprite.startWalkHandoff(targetSprite.homePosition, payload.message, () => {
          const targetIso = gridToIso(targetSprite.homePosition.x, targetSprite.homePosition.y);
          this.ripples.push({
            x: targetIso.x,
            y: targetIso.y + 4,
            color: 0x22d3ee,
            ageSec: 0,
            durationSec: 0.7,
          });
          if (targetSprite.getState() === 'idle') {
            targetSprite.setState('working', payload.message);
          }
        });
      } else {
        sprite.setState('idle', payload.message);
      }
    }
  }

  private readonly handleTick = (ticker: Ticker): void => {
    const deltaSec = Math.min(ticker.deltaMS / 1_000, 0.05);

    for (const sprite of this.spritesById.values()) {
      sprite.tick(deltaSec);
      const desk = this.desksById.get(sprite.agent.id);
      if (desk !== undefined) {
        this.syncDeskVisualState(desk, sprite.getState());
      }
    }

    this.renderFxLayer(deltaSec);
  };

  private renderFxLayer(deltaSec: number): void {
    if (this.fxGraphics === null) {
      return;
    }
    this.fxGraphics.clear();

    const handoffLineColor = parseCssHexToNumber(
      this.loadedAssets?.theme.manifest.palette.handoffLine ?? '#22d3ee',
      0x22d3ee,
    );

    // Draw subtle handoff trajectory lines
    for (const sprite of this.spritesById.values()) {
      const target = sprite.getHandoffTargetGridPosition();
      if (target !== null) {
        const fromIso = gridToIso(
          sprite.getCurrentGridPosition().x,
          sprite.getCurrentGridPosition().y,
        );
        const toIso = gridToIso(target.x, target.y);
        this.fxGraphics
          .moveTo(fromIso.x, fromIso.y + 6)
          .lineTo(toIso.x, toIso.y + 6)
          .stroke({ color: handoffLineColor, width: 1.6, alpha: 0.5 });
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
