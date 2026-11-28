import type {
  Agent,
  AgentRealtimeBroadcastPayload,
  AgentVisualState,
  ClientEventType,
  DeskPosition,
} from '@poh-company/shared';
import { Application, Container, Graphics, type Ticker } from 'pixi.js';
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
  type WorldScreenBounds,
} from '@/features/office-canvas/isometric-math';
import type { OfficeAgentEntity } from '@/features/office-canvas/use-company-agents';

export interface SelectedAgentInfo {
  readonly agent: Agent;
  readonly state: AgentVisualState;
  readonly lastMessage: string | null;
}

export interface OfficeSceneOptions {
  readonly hostElement: HTMLElement;
  readonly eventBus: ClientEventBus;
  readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;
}

interface DeskVisual {
  readonly agentId: string;
  readonly position: DeskPosition;
  readonly container: Container;
  readonly screenGlow: Graphics;
}

interface ActiveRipple {
  readonly x: number;
  readonly y: number;
  readonly color: number;
  ageSec: number;
  readonly durationSec: number;
}

export class OfficeScene {
  private readonly host: HTMLElement;
  private readonly eventBus: ClientEventBus;
  private readonly onAgentSelect?: (info: SelectedAgentInfo | null) => void;

  private app: Application | null = null;
  private worldContainer: Container | null = null;
  private floorLayer: Container | null = null;
  private entityLayer: Container | null = null;
  private fxLayer: Graphics | null = null;
  private camera: CameraController | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly spritesById = new Map<string, AgentSprite>();
  private readonly spritesByRoleKey = new Map<string, AgentSprite>();
  private readonly desksById = new Map<string, DeskVisual>();
  private readonly ripples: ActiveRipple[] = [];

  private unsubscribeBus: (() => void) | null = null;
  private worldBounds: WorldScreenBounds | null = null;
  private pendingEntities: readonly OfficeAgentEntity[] = [];
  private isInitialized = false;
  private isDestroyed = false;

  public constructor(options: OfficeSceneOptions) {
    this.host = options.hostElement;
    this.eventBus = options.eventBus;
    this.onAgentSelect = options.onAgentSelect;
  }

  public async init(): Promise<void> {
    const app = new Application();
    await app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: true,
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
    this.host.appendChild(app.canvas);

    this.worldContainer = new Container();
    this.floorLayer = new Container();
    this.entityLayer = new Container();
    this.entityLayer.sortableChildren = true;
    this.fxLayer = new Graphics();

    this.worldContainer.addChild(this.floorLayer, this.entityLayer, this.fxLayer);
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
    this.rebuildWorld(this.pendingEntities);
  }

  public setEntities(entities: readonly OfficeAgentEntity[]): void {
    this.pendingEntities = entities;
    if (this.isInitialized && !this.isDestroyed) {
      this.rebuildWorld(entities);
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
    this.entityLayer = null;
    this.fxLayer = null;
  }

  private clearEntities(): void {
    for (const sprite of this.spritesById.values()) {
      sprite.destroy();
    }
    this.spritesById.clear();
    this.spritesByRoleKey.clear();

    for (const desk of this.desksById.values()) {
      desk.container.destroy({ children: true });
    }
    this.desksById.clear();
    this.floorLayer?.removeChildren().forEach((child) => child.destroy({ children: true }));
    this.ripples.length = 0;
  }

  private rebuildWorld(entities: readonly OfficeAgentEntity[]): void {
    if (this.floorLayer === null || this.entityLayer === null || this.camera === null) {
      return;
    }

    this.clearEntities();

    const positions = entities.map((item) => item.companyAgent.desk_position);
    const gridBounds = computeGridBounds(positions, 2);
    this.worldBounds = computeWorldScreenBounds(gridBounds);

    this.drawFloorGrid(gridBounds.minX, gridBounds.maxX, gridBounds.minY, gridBounds.maxY);

    for (const entity of entities) {
      const deskPos = entity.companyAgent.desk_position;
      const deskVisual = this.createDeskVisual(entity.agent.id, deskPos);
      this.entityLayer.addChild(deskVisual.container);
      this.desksById.set(entity.agent.id, deskVisual);

      const sprite = new AgentSprite({
        agent: entity.agent,
        homePosition: deskPos,
        onSelect: (agent, state, lastMessage) => {
          this.onAgentSelect?.({ agent, state, lastMessage });
        },
      });
      this.entityLayer.addChild(sprite.container);
      this.spritesById.set(entity.agent.id, sprite);
      this.spritesByRoleKey.set(entity.agent.role_key, sprite);
    }

    this.camera.fitToViewport(
      this.host.clientWidth || 800,
      this.host.clientHeight || 560,
      this.worldBounds,
    );
  }

  private drawFloorGrid(minX: number, maxX: number, minY: number, maxY: number): void {
    if (this.floorLayer === null) {
      return;
    }

    const halfW = TILE_WIDTH / 2;
    const halfH = TILE_HEIGHT / 2;
    const floor = new Graphics();

    // Subtle elevated platform slab under the grid
    const topCorner = gridToIso(minX, minY);
    const rightCorner = gridToIso(maxX + 1, minY);
    const bottomCorner = gridToIso(maxX + 1, maxY + 1);
    const leftCorner = gridToIso(minX, maxY + 1);
    const slabThickness = 12;

    // Left vertical edge of platform
    floor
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
      .fill({ color: 0x0c0c10 });

    // Right vertical edge of platform
    floor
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
      .fill({ color: 0x131318 });

    // Individual isometric tiles
    for (let gx = minX; gx <= maxX; gx += 1) {
      for (let gy = minY; gy <= maxY; gy += 1) {
        const c = gridToIso(gx + 0.5, gy + 0.5);
        const isChecker = (gx + gy) % 2 === 0;
        floor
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
          .fill({ color: isChecker ? 0x141419 : 0x111116 })
          .stroke({ color: 0x27272a, width: 0.8, alpha: 0.55 });
      }
    }

    // Crisp outer rim highlight
    floor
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
      .stroke({ color: 0x3f3f46, width: 1.2, alpha: 0.7 });

    this.floorLayer.addChild(floor);
  }

  private createDeskVisual(agentId: string, pos: DeskPosition): DeskVisual {
    const container = new Container();
    const iso = gridToIso(pos.x, pos.y);
    container.position.set(iso.x, iso.y - 6);
    container.zIndex = computeIsoDepth(pos.x, pos.y, 10);

    const desk = new Graphics();
    const w = 32;
    const h = 16;
    const depth = 11;

    // Desk drop shadow
    desk.ellipse(0, 6, 30, 14).fill({ color: 0x000000, alpha: 0.35 });

    // Desk front-left face
    desk
      .poly([-w, 0, 0, h, 0, h + depth, -w, depth])
      .fill({ color: 0x1f1f26 });

    // Desk front-right face
    desk
      .poly([0, h, w, 0, w, depth, 0, h + depth])
      .fill({ color: 0x272730 });

    // Desk top diamond
    desk
      .poly([0, -h, w, 0, 0, h, -w, 0])
      .fill({ color: 0x2e2e38 })
      .stroke({ color: 0x52525b, width: 1, alpha: 0.7 });

    // Monitor stand & bezel
    desk.rect(-2, -13, 4, 8).fill({ color: 0x18181b });
    desk
      .roundRect(-11, -24, 22, 13, 2)
      .fill({ color: 0x18181b })
      .stroke({ color: 0x52525b, width: 1 });

    const screenGlow = new Graphics();
    this.paintMonitorScreen(screenGlow, 'idle');

    container.addChild(desk, screenGlow);
    return { agentId, position: { ...pos }, container, screenGlow };
  }

  private paintMonitorScreen(glow: Graphics, state: AgentVisualState): void {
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
        this.ripples.push({ x: iso.x, y: iso.y + 4, color: 0x22c55e, ageSec: 0, durationSec: 1.1 });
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
      this.ripples.push({ x: iso.x, y: iso.y + 4, color: 0xef4444, ageSec: 0, durationSec: 0.9 });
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
        this.paintMonitorScreen(desk.screenGlow, sprite.getState());
      }
    }

    this.renderFxLayer(deltaSec);
  };

  private renderFxLayer(deltaSec: number): void {
    if (this.fxLayer === null) {
      return;
    }
    this.fxLayer.clear();

    // Draw subtle handoff trajectory lines
    for (const sprite of this.spritesById.values()) {
      const target = sprite.getHandoffTargetGridPosition();
      if (target !== null) {
        const fromIso = gridToIso(
          sprite.getCurrentGridPosition().x,
          sprite.getCurrentGridPosition().y,
        );
        const toIso = gridToIso(target.x, target.y);
        this.fxLayer
          .moveTo(fromIso.x, fromIso.y + 4)
          .lineTo(toIso.x, toIso.y + 4)
          .stroke({ color: 0x22d3ee, width: 1.5, alpha: 0.45 });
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
      this.fxLayer
        .ellipse(ripple.x, ripple.y, radiusX, radiusY)
        .stroke({ color: ripple.color, width: 2, alpha });
    }
  }
}
