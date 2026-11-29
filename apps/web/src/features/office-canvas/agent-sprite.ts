import type { Agent, AgentVisualState, DeskPosition } from '@poh-company/shared';
import { Container, Graphics, Rectangle, Sprite, Text, TextStyle, type Texture } from 'pixi.js';
import type { ControllableEntity } from '@/features/office-canvas/controllable-entity';
import {
  TILE_WIDTH,
  computeIsoDepth,
  gridToIso,
} from '@/features/office-canvas/isometric-math';
import {
  getCharacterAssetPaths,
  type OfficeAnchor,
} from '@/features/office-canvas/office-theme-registry';
import type {
  LoadedCharacterTextures,
  LoadedFxAssets,
} from '@/features/office-canvas/pixel-asset-loader';

const ROLE_FALLBACK_COLORS: Readonly<Record<string, number>> = {
  ceo_manager: 0xf59e0b,
  pm_ba: 0x38bdf8,
  architect: 0x818cf8,
  ui_designer: 0xec4899,
  frontend_dev: 0x22c55e,
  backend_dev: 0x14b8a6,
  qa_engineer: 0xf97316,
  visual_reviewer: 0xa855f7,
  devops_release: 0x06b6d4,
};

const ROLE_SHORT_LABELS: Readonly<Record<string, string>> = {
  ceo_manager: 'CEO',
  pm_ba: 'PM/BA',
  architect: 'ARCH',
  ui_designer: 'UI/UX',
  frontend_dev: 'FE',
  backend_dev: 'BE',
  qa_engineer: 'QA',
  visual_reviewer: 'VISUAL',
  devops_release: 'DEVOPS',
};

const WALK_SPEED_TILES_PER_SEC = 3.6;
const DELIVER_PAUSE_SEC = 0.35;
const CELEBRATE_DURATION_SEC = 1.6;
const DEFAULT_CHARACTER_ANCHOR: OfficeAnchor = { x: 0.5, y: 0.85 };

type HandoffPhase = 'none' | 'to_target' | 'delivering' | 'returning';

export interface AgentSpriteOptions {
  readonly agent: Agent;
  readonly homePosition: DeskPosition;
  readonly characterTextures?: LoadedCharacterTextures | null;
  readonly fxTextures?: LoadedFxAssets | null;
  readonly characterAnchor?: OfficeAnchor;
  readonly onSelect?: (
    agent: Agent,
    currentState: AgentVisualState,
    lastMessage: string | null,
  ) => void;
  readonly onHoverChange?: (agentId: string, hovered: boolean) => void;
}

function parseHexColor(colorStr: string | undefined, roleKey: string): number {
  if (colorStr !== undefined) {
    const cleaned = colorStr.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
      return Number.parseInt(cleaned, 16);
    }
  }
  return ROLE_FALLBACK_COLORS[roleKey] ?? 0x94a3b8;
}

function getShortLabel(agent: Agent): string {
  return ROLE_SHORT_LABELS[agent.role_key] ?? agent.name.slice(0, 8).toUpperCase();
}

export class AgentSprite implements ControllableEntity {
  public readonly kind = 'agent' as const;
  public readonly container: Container;
  public readonly labelContainer: Container;
  public readonly agent: Agent;
  public readonly homePosition: DeskPosition;

  public get id(): string {
    return this.agent.id;
  }

  public get displayName(): string {
    return this.agent.name;
  }

  public get accentColorHex(): string {
    return this.agent.sprite_config.color ?? '#34d399';
  }

  public get avatarSrc(): string {
    return getCharacterAssetPaths(this.characterTextures?.resolvedKey ?? 'default').idle;
  }

  private readonly ringLayer: Graphics;
  private readonly shadowLayer: Container;
  private readonly bodyLayer: Container;
  private readonly packetLayer: Container;
  private readonly statusBubbleLayer: Container;
  private readonly fallbackBubbleGraphics: Graphics;

  private readonly characterTextures: LoadedCharacterTextures | null;
  private readonly fxTextures: LoadedFxAssets | null;
  private readonly characterAnchor: OfficeAnchor;
  private readonly baseSpriteScale: number;
  private readonly accentColor: number;
  private readonly onSelect?: (
    agent: Agent,
    currentState: AgentVisualState,
    lastMessage: string | null,
  ) => void;
  private readonly onHoverChange?: (agentId: string, hovered: boolean) => void;

  private characterSprite: Sprite | null = null;
  private statusBubbleSprite: Sprite | null = null;
  private labelStatusDot: Graphics | null = null;
  private labelPillBg: Graphics | null = null;
  private labelPillWidth = 44;
  private labelPillHeight = 16;

  private currentGridPos: DeskPosition;
  private state: AgentVisualState = 'idle';
  private lastMessage: string | null = null;
  private elapsedSec = Math.random() * 6;
  private celebrateTimerSec = 0;
  private celebrateDelaySec = 0;
  private miniHopTimerSec = 0;
  private facingDir: 1 | -1 = 1;
  private isHovered = false;
  private isSelected = false;
  private manualControlActive = false;
  private manualMoving = false;
  private breakWalkActive = false;
  private breakWalkMoving = false;
  private pendingVisualState: { readonly state: AgentVisualState; readonly message?: string } | null =
    null;

  private handoffPhase: HandoffPhase = 'none';
  private forwardWaypoints: DeskPosition[] = [];
  private returnWaypoints: DeskPosition[] = [];
  private activeWaypointIndex = 0;
  private handoffWaitSec = 0;
  private onHandoffDelivered: (() => void) | null = null;

  public constructor(options: AgentSpriteOptions) {
    this.agent = options.agent;
    this.homePosition = { ...options.homePosition };
    this.currentGridPos = { ...options.homePosition };
    this.characterTextures = options.characterTextures ?? null;
    this.fxTextures = options.fxTextures ?? null;
    this.characterAnchor = options.characterAnchor ?? DEFAULT_CHARACTER_ANCHOR;
    this.baseSpriteScale =
      typeof options.agent.sprite_config.scale === 'number' &&
      Number.isFinite(options.agent.sprite_config.scale) &&
      options.agent.sprite_config.scale > 0
        ? options.agent.sprite_config.scale
        : 1;
    this.accentColor = parseHexColor(options.agent.sprite_config.color, options.agent.role_key);
    this.onSelect = options.onSelect;
    this.onHoverChange = options.onHoverChange;

    this.container = new Container();
    this.container.eventMode = 'static';
    this.container.cursor = 'pointer';
    this.container.hitArea = new Rectangle(-24, -56, 48, 64);
    this.container.on('pointerover', () => {
      this.onHoverChange?.(this.agent.id, true);
    });
    this.container.on('pointerout', () => {
      this.onHoverChange?.(this.agent.id, false);
    });
    this.container.on('pointertap', (event) => {
      event.stopPropagation();
      this.onSelect?.(this.agent, this.state, this.lastMessage);
    });

    this.labelContainer = new Container();
    this.labelContainer.eventMode = 'static';
    this.labelContainer.cursor = 'pointer';
    this.labelContainer.on('pointerover', () => {
      this.onHoverChange?.(this.agent.id, true);
    });
    this.labelContainer.on('pointerout', () => {
      this.onHoverChange?.(this.agent.id, false);
    });
    this.labelContainer.on('pointertap', (event) => {
      event.stopPropagation();
      this.onSelect?.(this.agent, this.state, this.lastMessage);
    });

    this.ringLayer = new Graphics();
    this.shadowLayer = new Container();
    this.bodyLayer = new Container();
    this.packetLayer = new Container();
    this.statusBubbleLayer = new Container();
    this.fallbackBubbleGraphics = new Graphics();

    this.statusBubbleLayer.addChild(this.fallbackBubbleGraphics);
    this.container.addChild(
      this.ringLayer,
      this.shadowLayer,
      this.bodyLayer,
      this.packetLayer,
      this.statusBubbleLayer,
    );

    this.renderShadow();
    this.renderCharacterVisual();
    this.renderPacketVisual();
    this.renderStatusBubbleVisual();
    this.renderOverlayRoleLabel();
    this.packetLayer.visible = false;

    this.syncScreenPosition(14);
    this.syncCharacterPoseTexture();
    this.redrawStatusVisuals();
  }

  public getState(): AgentVisualState {
    return this.state;
  }

  public getLastMessage(): string | null {
    return this.lastMessage;
  }

  public getCurrentGridPosition(): DeskPosition {
    return { ...this.currentGridPos };
  }

  public getDeskGridPosition(): DeskPosition {
    return { ...this.homePosition };
  }

  public getAccentColorNumber(): number {
    return this.accentColor;
  }

  public getHeadAnchorWorldPos(): { readonly x: number; readonly y: number } {
    return {
      x: this.container.position.x,
      y: this.container.position.y + this.bodyLayer.y,
    };
  }

  public isUnderManualControl(): boolean {
    return this.manualControlActive;
  }

  public isOnIdleBreak(): boolean {
    return this.breakWalkActive;
  }

  public isIdleBreakEligible(): boolean {
    return (
      this.state === 'idle' &&
      !this.manualControlActive &&
      !this.breakWalkActive &&
      this.celebrateTimerSec <= 0 &&
      this.celebrateDelaySec <= 0
    );
  }

  public setBreakWalkActive(active: boolean): void {
    if (this.breakWalkActive === active) {
      return;
    }
    this.breakWalkActive = active;
    this.breakWalkMoving = false;
    this.syncCharacterPoseTexture();
    this.redrawStatusVisuals();
  }

  public setBreakWalkPosition(
    gridX: number,
    gridY: number,
    facingDir: 1 | -1,
    isMoving: boolean,
  ): void {
    this.currentGridPos = { x: gridX, y: gridY };
    if (this.facingDir !== facingDir) {
      this.facingDir = facingDir;
      this.applyFacingScale();
    }
    if (this.breakWalkMoving !== isMoving) {
      this.breakWalkMoving = isMoving;
      this.syncCharacterPoseTexture();
    }
    this.syncScreenPosition(18);
  }

  public finishBreakReturnToDesk(): void {
    this.breakWalkActive = false;
    this.breakWalkMoving = false;
    this.facingDir = 1;
    this.applyFacingScale();
    this.currentGridPos = { ...this.homePosition };
    this.bodyLayer.x = 0;
    this.bodyLayer.y = 0;
    this.statusBubbleLayer.y = 0;

    const pending = this.pendingVisualState;
    this.pendingVisualState = null;

    if (pending !== null) {
      this.setState(pending.state, pending.message);
    } else {
      this.syncScreenPosition(14);
      this.syncCharacterPoseTexture();
      this.redrawStatusVisuals();
    }
  }

  public setManualControlActive(active: boolean): void {
    if (this.manualControlActive === active) {
      return;
    }
    this.manualControlActive = active;
    this.manualMoving = false;

    if (active) {
      // Cancel any in-progress AI walk or idle break cleanly while keeping current position
      this.breakWalkActive = false;
      this.breakWalkMoving = false;
      this.handoffPhase = 'none';
      this.forwardWaypoints = [];
      this.returnWaypoints = [];
      this.activeWaypointIndex = 0;
      this.onHandoffDelivered = null;
      this.packetLayer.visible = false;
    }

    this.redrawLabelPillBg();
    this.syncCharacterPoseTexture();
    this.redrawStatusVisuals();
  }

  public setManualPosition(
    gridX: number,
    gridY: number,
    facingDir: 1 | -1,
    isMoving: boolean,
  ): void {
    this.currentGridPos = { x: gridX, y: gridY };
    if (this.facingDir !== facingDir) {
      this.facingDir = facingDir;
      this.applyFacingScale();
    }
    if (this.manualMoving !== isMoving) {
      this.manualMoving = isMoving;
      this.syncCharacterPoseTexture();
    }
    this.syncScreenPosition(18);
  }

  public setPendingVisualState(state: AgentVisualState, message?: string): void {
    this.pendingVisualState = { state, ...(message !== undefined ? { message } : {}) };
    if (message !== undefined) {
      this.lastMessage = message;
    }
  }

  public finishManualReturnToDesk(): void {
    this.manualControlActive = false;
    this.manualMoving = false;
    this.facingDir = 1;
    this.applyFacingScale();
    this.currentGridPos = { ...this.homePosition };
    this.bodyLayer.x = 0;
    this.bodyLayer.y = 0;
    this.statusBubbleLayer.y = 0;

    const pending = this.pendingVisualState;
    this.pendingVisualState = null;

    if (pending !== null) {
      this.setState(pending.state, pending.message);
    } else {
      this.syncScreenPosition(14);
      this.syncCharacterPoseTexture();
      this.redrawLabelPillBg();
      this.redrawStatusVisuals();
    }
  }

  public getWorldFocusPoint(): { readonly x: number; readonly y: number } {
    return {
      x: this.container.position.x,
      y: this.container.position.y - 20,
    };
  }

  public setHovered(hovered: boolean): void {
    if (this.isHovered === hovered) {
      return;
    }
    this.isHovered = hovered;
    this.redrawLabelPillBg();
    this.redrawStatusVisuals();
  }

  public setSelected(selected: boolean): void {
    if (this.isSelected === selected) {
      return;
    }
    this.isSelected = selected;
    this.redrawLabelPillBg();
    this.redrawStatusVisuals();
  }

  public getRemainingHandoffWaypoints(): readonly DeskPosition[] {
    if (this.handoffPhase !== 'to_target') {
      return [];
    }
    return this.forwardWaypoints.slice(this.activeWaypointIndex);
  }

  public setState(nextState: AgentVisualState, message?: string): void {
    this.state = nextState;
    if (message !== undefined) {
      this.lastMessage = message;
    }

    if (nextState !== 'walk_handoff') {
      if (nextState === 'working' || nextState === 'alert') {
        this.breakWalkActive = false;
        this.breakWalkMoving = false;
      }
      this.handoffPhase = 'none';
      this.forwardWaypoints = [];
      this.returnWaypoints = [];
      this.activeWaypointIndex = 0;
      this.onHandoffDelivered = null;
      this.packetLayer.visible = false;
      this.facingDir = 1;
      this.applyFacingScale();
      this.currentGridPos = { ...this.homePosition };
      this.syncScreenPosition(14);
    }

    this.syncCharacterPoseTexture();
    this.redrawStatusVisuals();
  }

  /**
   * Starts a multi-waypoint corridor walk handoff (or single target fallback),
   * delivering the handoff packet at the final waypoint and walking back along the reverse corridor path.
   */
  public startWalkHandoff(
    targetOrWaypoints: DeskPosition | readonly DeskPosition[],
    message?: string,
    onDelivered?: () => void,
  ): void {
    const rawList: readonly DeskPosition[] = Array.isArray(targetOrWaypoints)
      ? targetOrWaypoints
      : [
          {
            x: (targetOrWaypoints as DeskPosition).x - 0.35,
            y: (targetOrWaypoints as DeskPosition).y + 0.35,
          },
        ];

    const forward = rawList.map((pt) => ({ x: pt.x, y: pt.y }));
    if (forward.length === 0) {
      this.setState('idle', message);
      onDelivered?.();
      return;
    }

    const reversePath = [...forward].slice(0, -1).reverse();
    reversePath.push({ ...this.homePosition });

    this.state = 'walk_handoff';
    if (message !== undefined) {
      this.lastMessage = message;
    }
    this.forwardWaypoints = forward;
    this.returnWaypoints = reversePath;
    this.activeWaypointIndex = 0;
    this.handoffPhase = 'to_target';
    this.handoffWaitSec = 0;
    this.onHandoffDelivered = onDelivered ?? null;
    this.packetLayer.visible = true;
    const firstWaypoint = forward[0];
    if (firstWaypoint !== undefined) {
      this.updateFacingToward(firstWaypoint);
    }
    this.syncCharacterPoseTexture();
    this.redrawStatusVisuals();
  }

  public triggerCelebrate(): void {
    this.triggerCelebrateJump(0);
  }

  public triggerCelebrateJump(delaySec = 0): void {
    this.celebrateDelaySec = Math.max(0, delaySec);
    this.celebrateTimerSec = CELEBRATE_DURATION_SEC;
    if (!this.manualControlActive && !this.breakWalkActive) {
      this.setState('idle', 'Task completed');
    }
  }

  public faceTowardGrid(targetGridX: number, targetGridY: number): void {
    if (this.manualControlActive || this.state === 'walk_handoff') {
      return;
    }
    this.updateFacingToward({ x: targetGridX, y: targetGridY });
  }

  public triggerMiniHop(): void {
    if (this.manualControlActive || this.state === 'walk_handoff') {
      return;
    }
    this.miniHopTimerSec = 0.28;
  }

  public tick(deltaSec: number): void {
    this.elapsedSec += deltaSec;

    if (this.manualControlActive) {
      if (this.manualMoving) {
        const walkBounce = -Math.abs(Math.sin(this.elapsedSec * 14)) * 3.8;
        this.bodyLayer.x = 0;
        this.bodyLayer.y = walkBounce;
        this.statusBubbleLayer.y = walkBounce;
      } else {
        const idleBob = Math.sin(this.elapsedSec * 2.6) * 1.0;
        this.bodyLayer.x = 0;
        this.bodyLayer.y = idleBob;
        this.statusBubbleLayer.y = idleBob;
      }
      this.redrawStatusVisuals();
      return;
    }

    if (this.breakWalkActive) {
      if (this.breakWalkMoving) {
        const walkBounce = -Math.abs(Math.sin(this.elapsedSec * 12)) * 3.2;
        this.bodyLayer.x = 0;
        this.bodyLayer.y = walkBounce;
        this.statusBubbleLayer.y = walkBounce;
      } else {
        const chillBob = Math.sin(this.elapsedSec * 2.2) * 1.0;
        this.bodyLayer.x = 0;
        this.bodyLayer.y = chillBob;
        this.statusBubbleLayer.y = chillBob;
      }
      this.redrawStatusVisuals();
      return;
    }

    if (this.celebrateDelaySec > 0) {
      this.celebrateDelaySec = Math.max(0, this.celebrateDelaySec - deltaSec);
      const idleBob = Math.sin(this.elapsedSec * 2.4) * 1.0;
      this.bodyLayer.x = 0;
      this.bodyLayer.y = idleBob;
      this.statusBubbleLayer.y = idleBob;
      this.redrawStatusVisuals();
      return;
    }

    if (this.celebrateTimerSec > 0) {
      this.celebrateTimerSec = Math.max(0, this.celebrateTimerSec - deltaSec);
      const jumpY = -Math.abs(Math.sin(this.elapsedSec * 12)) * 9;
      this.bodyLayer.y = jumpY;
      this.statusBubbleLayer.y = jumpY;
      this.redrawStatusVisuals();
      return;
    }

    if (this.miniHopTimerSec > 0) {
      this.miniHopTimerSec = Math.max(0, this.miniHopTimerSec - deltaSec);
      const progress = 1 - this.miniHopTimerSec / 0.28;
      const hopY = -Math.sin(progress * Math.PI) * 6.5;
      this.bodyLayer.y = hopY;
      this.statusBubbleLayer.y = hopY;
      this.redrawStatusVisuals();
      return;
    }

    if (this.state === 'walk_handoff') {
      this.tickWalkHandoff(deltaSec);
      return;
    }

    if (this.state === 'working') {
      const typingBob = Math.sin(this.elapsedSec * 11) * 1.8;
      this.bodyLayer.y = typingBob;
      this.bodyLayer.x = 0;
      this.statusBubbleLayer.y = typingBob - 2;
    } else if (this.state === 'alert') {
      const shakeX = Math.sin(this.elapsedSec * 28) * 1.8;
      this.bodyLayer.x = shakeX;
      this.bodyLayer.y = -1.5;
      this.statusBubbleLayer.y = -3;
    } else {
      const idleBob = Math.sin(this.elapsedSec * 2.4) * 1.0;
      this.bodyLayer.x = 0;
      this.bodyLayer.y = idleBob;
      this.statusBubbleLayer.y = idleBob;
    }

    this.redrawStatusVisuals();
  }

  public destroy(): void {
    const destroyOpts = { children: true, texture: false, textureSource: false } as const;
    this.labelContainer.removeFromParent();
    this.labelContainer.destroy(destroyOpts);
    this.container.removeFromParent();
    this.container.destroy(destroyOpts);
  }

  private renderShadow(): void {
    const shadowTex = this.fxTextures?.shadow ?? null;
    if (shadowTex !== null) {
      const sprite = new Sprite(shadowTex);
      sprite.anchor.set(0.5, 0.5);
      sprite.position.set(0, -1);
      sprite.alpha = 0.85;
      this.shadowLayer.addChild(sprite);
      return;
    }

    const fallback = new Graphics();
    fallback.ellipse(0, -1, 14, 6).fill({ color: 0x000000, alpha: 0.42 });
    this.shadowLayer.addChild(fallback);
  }

  private renderCharacterVisual(): void {
    const initialTex = this.characterTextures?.idle ?? null;
    if (initialTex !== null) {
      const sprite = new Sprite(initialTex);
      sprite.anchor.set(this.characterAnchor.x, this.characterAnchor.y);
      sprite.scale.set(this.baseSpriteScale);
      this.characterSprite = sprite;
      this.bodyLayer.addChild(sprite);
      return;
    }

    this.renderPlaceholderVisual();
  }

  private renderPlaceholderVisual(): void {
    const g = new Graphics();
    g.roundRect(-10, -28, 20, 20, 5)
      .fill({ color: this.accentColor, alpha: 0.95 })
      .stroke({ color: 0x09090b, width: 1.5, alpha: 0.9 });
    g.roundRect(-6, -24, 12, 5, 2).fill({ color: 0xffffff, alpha: 0.18 });
    g.circle(0, -37, 8.5)
      .fill({ color: 0xe4e4e7 })
      .stroke({ color: 0x09090b, width: 1.5 });
    g.roundRect(-5, -39, 10, 3.5, 1.5).fill({ color: 0x18181b });
    g.circle(-2.2, -37.3, 1).fill({ color: this.accentColor });
    g.circle(2.2, -37.3, 1).fill({ color: this.accentColor });
    g.roundRect(-7, -9, 5, 4, 1.5).fill({ color: 0x27272a });
    g.roundRect(2, -9, 5, 4, 1.5).fill({ color: 0x27272a });
    this.bodyLayer.addChild(g);
  }

  private renderPacketVisual(): void {
    const packageTex = this.fxTextures?.handoffPackage ?? null;
    if (packageTex !== null) {
      const sprite = new Sprite(packageTex);
      sprite.anchor.set(0.5, 0.5);
      sprite.position.set(14, -22);
      this.packetLayer.addChild(sprite);
      return;
    }

    const fallback = new Graphics();
    fallback
      .roundRect(8, -26, 10, 8, 2)
      .fill({ color: 0xfef08a })
      .stroke({ color: 0x713f12, width: 1.2 });
    fallback
      .moveTo(9, -25)
      .lineTo(13, -21)
      .lineTo(17, -25)
      .stroke({ color: 0x713f12, width: 1 });
    this.packetLayer.addChild(fallback);
  }

  private renderStatusBubbleVisual(): void {
    const initialTex =
      this.fxTextures?.bubbleWorking ??
      this.fxTextures?.bubbleAlert ??
      this.fxTextures?.bubbleDone ??
      null;
    if (initialTex === null) {
      return;
    }

    const sprite = new Sprite(initialTex);
    sprite.anchor.set(0.5, 1);
    sprite.position.set(0, -56);
    sprite.visible = false;
    this.statusBubbleSprite = sprite;
    this.statusBubbleLayer.addChild(sprite);
  }

  private renderOverlayRoleLabel(): void {
    const labelText = new Text({
      text: getShortLabel(this.agent),
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9.5,
        fontWeight: '700',
        fill: 0xf4f4f5,
        letterSpacing: 0.5,
      }),
    });
    labelText.anchor.set(0, 0.5);

    const dotSpace = 10;
    const padX = 7;
    const pillHeight = 16;
    const pillWidth = Math.max(38, labelText.width + dotSpace + padX * 2);
    this.labelPillWidth = pillWidth;
    this.labelPillHeight = pillHeight;

    const pillBg = new Graphics();
    this.labelPillBg = pillBg;
    this.redrawLabelPillBg();

    const statusDot = new Graphics();
    statusDot.position.set(-pillWidth / 2 + padX + 2.5, 0);
    this.labelStatusDot = statusDot;

    labelText.position.set(-pillWidth / 2 + padX + dotSpace, 0.5);
    this.labelContainer.hitArea = new Rectangle(
      -pillWidth / 2 - 4,
      -pillHeight / 2 - 3,
      pillWidth + 8,
      pillHeight + 6,
    );
    this.labelContainer.addChild(pillBg, statusDot, labelText);
  }

  private redrawLabelPillBg(): void {
    if (this.labelPillBg === null) {
      return;
    }
    const w = this.labelPillWidth;
    const h = this.labelPillHeight;
    this.labelPillBg.clear();

    if (this.manualControlActive) {
      this.labelPillBg
        .roundRect(-w / 2 - 1.5, -h / 2 - 1.5, w + 3, h + 3, 5)
        .stroke({ color: 0x34d399, width: 1.5, alpha: 0.55 })
        .roundRect(-w / 2, -h / 2, w, h, 4)
        .fill({ color: 0x0f1f1a, alpha: 0.98 })
        .stroke({ color: 0x34d399, width: 1.8, alpha: 1 });
      return;
    }

    if (this.isSelected) {
      this.labelPillBg
        .roundRect(-w / 2 - 1.5, -h / 2 - 1.5, w + 3, h + 3, 5)
        .stroke({ color: this.accentColor, width: 1.4, alpha: 0.45 })
        .roundRect(-w / 2, -h / 2, w, h, 4)
        .fill({ color: 0x161b28, alpha: 0.98 })
        .stroke({ color: this.accentColor, width: 1.75, alpha: 1 });
      return;
    }

    if (this.isHovered) {
      this.labelPillBg
        .roundRect(-w / 2, -h / 2, w, h, 4)
        .fill({ color: 0x151926, alpha: 0.96 })
        .stroke({ color: this.accentColor, width: 1.5, alpha: 0.95 });
      return;
    }

    this.labelPillBg
      .roundRect(-w / 2, -h / 2, w, h, 4)
      .fill({ color: 0x090b10, alpha: 0.92 })
      .stroke({ color: this.accentColor, width: 1.15, alpha: 0.72 });
  }

  private syncCharacterPoseTexture(): void {
    if (this.characterSprite === null || this.characterTextures === null) {
      return;
    }

    let nextTexture: Texture | null = this.characterTextures.idle;
    if (this.manualControlActive) {
      nextTexture = this.manualMoving
        ? (this.characterTextures.walk ?? this.characterTextures.idle)
        : this.characterTextures.idle;
    } else if (this.breakWalkActive) {
      nextTexture = this.breakWalkMoving
        ? (this.characterTextures.walk ?? this.characterTextures.idle)
        : this.characterTextures.idle;
    } else if (this.state === 'working') {
      nextTexture = this.characterTextures.working ?? this.characterTextures.idle;
    } else if (this.state === 'alert') {
      nextTexture = this.characterTextures.alert ?? this.characterTextures.idle;
    } else if (this.state === 'walk_handoff') {
      nextTexture = this.characterTextures.walk ?? this.characterTextures.idle;
    }

    if (nextTexture !== null && this.characterSprite.texture !== nextTexture) {
      this.characterSprite.texture = nextTexture;
    }
  }

  private applyFacingScale(): void {
    if (this.characterSprite !== null) {
      this.characterSprite.scale.set(this.facingDir * this.baseSpriteScale, this.baseSpriteScale);
    } else {
      this.bodyLayer.scale.x = this.facingDir;
    }
    this.packetLayer.scale.x = this.facingDir;
  }

  private updateFacingToward(target: DeskPosition): void {
    const dx = target.x - this.currentGridPos.x;
    const dy = target.y - this.currentGridPos.y;
    const isoDx = (dx - dy) * (TILE_WIDTH / 2);
    if (Math.abs(isoDx) > 0.5) {
      this.facingDir = isoDx < 0 ? -1 : 1;
      this.applyFacingScale();
    }
  }

  private redrawStatusVisuals(): void {
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 5);
    const selectPulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 3.4);

    this.ringLayer.clear();

    // Controlled / Hover / Selected Foot Highlight Rings
    if (this.manualControlActive) {
      this.ringLayer
        .ellipse(0, -1, 24 + selectPulse * 2.5, 12 + selectPulse * 1.2)
        .fill({ color: 0x34d399, alpha: 0.16 + selectPulse * 0.08 })
        .stroke({ color: 0x34d399, width: 2.2, alpha: 0.85 + selectPulse * 0.15 });
      this.ringLayer
        .ellipse(0, -1, 17, 8.5)
        .stroke({ color: 0xffffff, width: 1.1, alpha: 0.65 });
    } else if (this.isSelected) {
      this.ringLayer
        .ellipse(0, -1, 23 + selectPulse * 2.5, 11.5 + selectPulse * 1.2)
        .fill({ color: this.accentColor, alpha: 0.14 + selectPulse * 0.08 })
        .stroke({ color: this.accentColor, width: 2.2, alpha: 0.78 + selectPulse * 0.22 });
      this.ringLayer
        .ellipse(0, -1, 17, 8.5)
        .stroke({ color: 0xffffff, width: 1, alpha: 0.55 });
    } else if (this.isHovered) {
      this.ringLayer
        .ellipse(0, -1, 21, 10.5)
        .fill({ color: this.accentColor, alpha: 0.1 })
        .stroke({ color: this.accentColor, width: 1.6, alpha: 0.75 });
    }

    if (this.state === 'working') {
      this.ringLayer
        .ellipse(0, -1, 18 + pulse * 3, 9 + pulse * 1.5)
        .stroke({ color: 0x38bdf8, width: 1.8, alpha: 0.45 + pulse * 0.4 });
    } else if (this.state === 'alert') {
      this.ringLayer
        .ellipse(0, -1, 19 + pulse * 4, 9.5 + pulse * 2)
        .fill({ color: 0xef4444, alpha: 0.14 + pulse * 0.1 })
        .stroke({ color: 0xef4444, width: 2, alpha: 0.65 + pulse * 0.35 });
    } else if (this.state === 'walk_handoff') {
      this.ringLayer
        .ellipse(0, -1, 16, 8)
        .stroke({ color: 0x22d3ee, width: 1.5, alpha: 0.65 });
    }

    if (this.labelStatusDot !== null) {
      this.labelStatusDot.clear();
      const dotColor =
        this.celebrateTimerSec > 0
          ? 0x22c55e
          : this.state === 'working'
            ? 0x38bdf8
            : this.state === 'alert'
              ? 0xef4444
              : this.state === 'walk_handoff'
                ? 0x22d3ee
                : this.accentColor;
      this.labelStatusDot.circle(0, 0, 2.5).fill({ color: dotColor, alpha: 0.95 });
    }

    this.fallbackBubbleGraphics.clear();
    if (this.statusBubbleSprite !== null) {
      this.statusBubbleSprite.visible = false;
    }

    if (this.celebrateTimerSec > 0) {
      const doneTex = this.fxTextures?.bubbleDone ?? null;
      if (this.statusBubbleSprite !== null && doneTex !== null) {
        this.statusBubbleSprite.texture = doneTex;
        this.statusBubbleSprite.visible = true;
        this.statusBubbleSprite.position.set(0, -56 - Math.sin(this.elapsedSec * 8) * 2);
      } else {
        this.fallbackBubbleGraphics
          .circle(0, -64, 8)
          .fill({ color: 0x22c55e, alpha: 0.95 })
          .stroke({ color: 0xf0fdf4, width: 1.2 });
      }
      return;
    }

    if (this.state === 'working') {
      const workTex = this.fxTextures?.bubbleWorking ?? null;
      if (this.statusBubbleSprite !== null && workTex !== null) {
        this.statusBubbleSprite.texture = workTex;
        this.statusBubbleSprite.visible = true;
        this.statusBubbleSprite.position.set(0, -56 + Math.sin(this.elapsedSec * 6) * 1.5);
      } else {
        this.fallbackBubbleGraphics
          .roundRect(-13, -68, 26, 11, 5)
          .fill({ color: 0x0f172a, alpha: 0.92 })
          .stroke({ color: 0x38bdf8, width: 1.2, alpha: 0.85 });
        const activeDot = Math.floor(this.elapsedSec * 4) % 3;
        for (let i = 0; i < 3; i += 1) {
          const isLit = i === activeDot;
          this.fallbackBubbleGraphics
            .circle(-6 + i * 6, -62.5, isLit ? 2.1 : 1.5)
            .fill({ color: isLit ? 0x38bdf8 : 0x475569 });
        }
      }
    } else if (this.state === 'alert') {
      const alertTex = this.fxTextures?.bubbleAlert ?? null;
      if (this.statusBubbleSprite !== null && alertTex !== null) {
        this.statusBubbleSprite.texture = alertTex;
        this.statusBubbleSprite.visible = true;
        this.statusBubbleSprite.position.set(Math.sin(this.elapsedSec * 22) * 1.2, -57);
      } else {
        this.fallbackBubbleGraphics
          .circle(0, -64, 8)
          .fill({ color: 0xef4444, alpha: 0.92 })
          .stroke({ color: 0xfef2f2, width: 1.2, alpha: 0.8 });
        this.fallbackBubbleGraphics.roundRect(-1.1, -68.5, 2.2, 5.5, 1).fill({ color: 0xffffff });
        this.fallbackBubbleGraphics.circle(0, -60.2, 1.2).fill({ color: 0xffffff });
      }
    } else if (this.state === 'walk_handoff') {
      this.fallbackBubbleGraphics
        .roundRect(-11, -68, 22, 11, 5)
        .fill({ color: 0x083344, alpha: 0.92 })
        .stroke({ color: 0x22d3ee, width: 1.2 });
      this.fallbackBubbleGraphics.circle(0, -62.5, 2.4).fill({ color: 0xfef08a });
    }
  }

  private tickWalkHandoff(deltaSec: number): void {
    if (this.handoffPhase === 'to_target') {
      const arrivedAll = this.advanceAlongWaypoints(this.forwardWaypoints, deltaSec);
      const bounce = -Math.abs(Math.sin(this.elapsedSec * 14)) * 4.0;
      this.bodyLayer.y = bounce;
      this.packetLayer.y = bounce;
      this.statusBubbleLayer.y = bounce;
      this.syncScreenPosition(18);

      if (arrivedAll) {
        this.handoffPhase = 'delivering';
        this.handoffWaitSec = DELIVER_PAUSE_SEC;
        this.packetLayer.visible = false;
        const deliverCb = this.onHandoffDelivered;
        this.onHandoffDelivered = null;
        deliverCb?.();
      }
    } else if (this.handoffPhase === 'delivering') {
      this.handoffWaitSec -= deltaSec;
      this.bodyLayer.y = 0;
      if (this.handoffWaitSec <= 0) {
        this.handoffPhase = 'returning';
        this.activeWaypointIndex = 0;
      }
    } else if (this.handoffPhase === 'returning') {
      const arrivedHome = this.advanceAlongWaypoints(this.returnWaypoints, deltaSec);
      const bounce = -Math.abs(Math.sin(this.elapsedSec * 14)) * 3.2;
      this.bodyLayer.y = bounce;
      this.statusBubbleLayer.y = bounce;
      this.syncScreenPosition(18);

      if (arrivedHome) {
        this.setState('idle');
      }
    }

    this.redrawStatusVisuals();
  }

  /**
   * Advances smoothly at constant speed across multi-segment corridor waypoints within a single frame.
   */
  private advanceAlongWaypoints(waypoints: readonly DeskPosition[], deltaSec: number): boolean {
    let remainingBudget = WALK_SPEED_TILES_PER_SEC * deltaSec;

    while (this.activeWaypointIndex < waypoints.length) {
      const target = waypoints[this.activeWaypointIndex];
      if (target === undefined) {
        return true;
      }

      this.updateFacingToward(target);
      const dx = target.x - this.currentGridPos.x;
      const dy = target.y - this.currentGridPos.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= remainingBudget || dist < 0.02) {
        this.currentGridPos = { x: target.x, y: target.y };
        remainingBudget = Math.max(0, remainingBudget - dist);
        this.activeWaypointIndex += 1;
        continue;
      }

      this.currentGridPos = {
        x: this.currentGridPos.x + (dx / dist) * remainingBudget,
        y: this.currentGridPos.y + (dy / dist) * remainingBudget,
      };
      return false;
    }

    return true;
  }

  private syncScreenPosition(depthOffset: number): void {
    const iso = gridToIso(this.currentGridPos.x, this.currentGridPos.y);
    const isAtDesk =
      !this.manualControlActive && !this.breakWalkActive && this.state !== 'walk_handoff';
    const posX = iso.x + (isAtDesk ? 12 : 0);
    const posY = iso.y + (isAtDesk ? 10 : 6);
    const zIndex = computeIsoDepth(this.currentGridPos.x, this.currentGridPos.y, depthOffset);

    this.container.position.set(posX, posY);
    this.container.zIndex = zIndex;

    this.labelContainer.position.set(isAtDesk ? iso.x : posX, isAtDesk ? iso.y + 26 : posY + 20);
    this.labelContainer.zIndex = zIndex;
  }
}
