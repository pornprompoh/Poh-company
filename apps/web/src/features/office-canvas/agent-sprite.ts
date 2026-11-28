import type { Agent, AgentVisualState, DeskPosition } from '@poh-company/shared';
import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { computeIsoDepth, gridToIso } from '@/features/office-canvas/isometric-math';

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

const WALK_SPEED_TILES_PER_SEC = 2.8;
const DELIVER_PAUSE_SEC = 0.35;
const CELEBRATE_DURATION_SEC = 1.4;

type HandoffPhase = 'none' | 'to_target' | 'delivering' | 'returning';

export interface AgentSpriteOptions {
  readonly agent: Agent;
  readonly homePosition: DeskPosition;
  readonly onSelect?: (agent: Agent, currentState: AgentVisualState, lastMessage: string | null) => void;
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

export class AgentSprite {
  public readonly container: Container;
  public readonly agent: Agent;
  public readonly homePosition: DeskPosition;

  // Swappable visual layers (Phase 5 Pixel Art replaces bodyLayer rendering only)
  private readonly shadowLayer: Graphics;
  private readonly ringLayer: Graphics;
  private readonly bodyLayer: Container;
  private readonly packetLayer: Graphics;
  private readonly statusIndicatorLayer: Graphics;
  private readonly labelLayer: Container;

  private readonly accentColor: number;
  private readonly onSelect?: (
    agent: Agent,
    currentState: AgentVisualState,
    lastMessage: string | null,
  ) => void;

  private currentGridPos: DeskPosition;
  private state: AgentVisualState = 'idle';
  private lastMessage: string | null = null;
  private elapsedSec = Math.random() * 6;
  private celebrateTimerSec = 0;

  private handoffPhase: HandoffPhase = 'none';
  private handoffTargetPos: DeskPosition | null = null;
  private handoffWaitSec = 0;
  private onHandoffDelivered: (() => void) | null = null;

  public constructor(options: AgentSpriteOptions) {
    this.agent = options.agent;
    this.homePosition = { ...options.homePosition };
    this.currentGridPos = { ...options.homePosition };
    this.accentColor = parseHexColor(options.agent.sprite_config.color, options.agent.role_key);
    this.onSelect = options.onSelect;

    this.container = new Container();
    this.container.eventMode = 'static';
    this.container.cursor = 'pointer';
    this.container.on('pointertap', (event) => {
      event.stopPropagation();
      this.onSelect?.(this.agent, this.state, this.lastMessage);
    });

    this.shadowLayer = new Graphics();
    this.ringLayer = new Graphics();
    this.bodyLayer = new Container();
    this.packetLayer = new Graphics();
    this.statusIndicatorLayer = new Graphics();
    this.labelLayer = new Container();

    this.container.addChild(
      this.ringLayer,
      this.shadowLayer,
      this.bodyLayer,
      this.packetLayer,
      this.statusIndicatorLayer,
      this.labelLayer,
    );

    this.renderShadow();
    this.renderPlaceholderVisual();
    this.renderPacketGraphic();
    this.renderRoleLabel();
    this.packetLayer.visible = false;

    this.syncScreenPosition(0);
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

  public getHandoffTargetGridPosition(): DeskPosition | null {
    return this.handoffPhase === 'to_target' && this.handoffTargetPos !== null
      ? { ...this.handoffTargetPos }
      : null;
  }

  public setState(nextState: AgentVisualState, message?: string): void {
    this.state = nextState;
    if (message !== undefined) {
      this.lastMessage = message;
    }

    if (nextState !== 'walk_handoff') {
      this.handoffPhase = 'none';
      this.handoffTargetPos = null;
      this.onHandoffDelivered = null;
      this.packetLayer.visible = false;
      this.currentGridPos = { ...this.homePosition };
      this.syncScreenPosition(0);
    }

    this.redrawStatusVisuals();
  }

  public startWalkHandoff(
    targetDeskPos: DeskPosition,
    message?: string,
    onDelivered?: () => void,
  ): void {
    // Stop slightly in front of the target desk so sprites never overlap directly
    const standPos: DeskPosition = {
      x: targetDeskPos.x - 0.35,
      y: targetDeskPos.y + 0.35,
    };

    this.state = 'walk_handoff';
    if (message !== undefined) {
      this.lastMessage = message;
    }
    this.handoffTargetPos = standPos;
    this.handoffPhase = 'to_target';
    this.handoffWaitSec = 0;
    this.onHandoffDelivered = onDelivered ?? null;
    this.packetLayer.visible = true;
    this.redrawStatusVisuals();
  }

  public triggerCelebrate(): void {
    this.celebrateTimerSec = CELEBRATE_DURATION_SEC;
    this.setState('idle', 'Task completed');
  }

  public tick(deltaSec: number): void {
    this.elapsedSec += deltaSec;

    if (this.celebrateTimerSec > 0) {
      this.celebrateTimerSec = Math.max(0, this.celebrateTimerSec - deltaSec);
      const jumpY = -Math.abs(Math.sin(this.elapsedSec * 12)) * 10;
      this.bodyLayer.y = jumpY;
      this.statusIndicatorLayer.y = jumpY;
      this.redrawStatusVisuals();
      return;
    }

    if (this.state === 'walk_handoff') {
      this.tickWalkHandoff(deltaSec);
      return;
    }

    if (this.state === 'working') {
      const typingBob = Math.sin(this.elapsedSec * 10) * 2.2;
      this.bodyLayer.y = typingBob;
      this.bodyLayer.x = 0;
      this.statusIndicatorLayer.y = typingBob;
    } else if (this.state === 'alert') {
      const shakeX = Math.sin(this.elapsedSec * 28) * 1.8;
      this.bodyLayer.x = shakeX;
      this.bodyLayer.y = -1;
      this.statusIndicatorLayer.y = -2;
    } else {
      // Subtle breathing animation in idle
      const idleBob = Math.sin(this.elapsedSec * 2.4) * 1.1;
      this.bodyLayer.x = 0;
      this.bodyLayer.y = idleBob;
      this.statusIndicatorLayer.y = idleBob;
    }

    this.redrawStatusVisuals();
  }

  public destroy(): void {
    this.container.destroy({ children: true });
  }

  /**
   * Isolated Placeholder Sprite Renderer — swap ONLY this method in Phase 5
   * to mount 16-bit/32-bit AnimatedSprite pixel art while keeping state machine & movement intact.
   */
  private renderPlaceholderVisual(): void {
    const g = new Graphics();

    // Torso (pixel-clean rounded capsule)
    g.roundRect(-10, -28, 20, 20, 5)
      .fill({ color: this.accentColor, alpha: 0.95 })
      .stroke({ color: 0x09090b, width: 1.5, alpha: 0.9 });

    // Subtle chest highlight
    g.roundRect(-6, -24, 12, 5, 2).fill({ color: 0xffffff, alpha: 0.18 });

    // Head
    g.circle(0, -37, 8.5)
      .fill({ color: 0xe4e4e7 })
      .stroke({ color: 0x09090b, width: 1.5 });

    // Visor / eyes accent
    g.roundRect(-5, -39, 10, 3.5, 1.5).fill({ color: 0x18181b });
    g.circle(-2.2, -37.3, 1).fill({ color: this.accentColor });
    g.circle(2.2, -37.3, 1).fill({ color: this.accentColor });

    // Feet
    g.roundRect(-7, -9, 5, 4, 1.5).fill({ color: 0x27272a });
    g.roundRect(2, -9, 5, 4, 1.5).fill({ color: 0x27272a });

    this.bodyLayer.addChild(g);
  }

  private renderShadow(): void {
    this.shadowLayer.clear();
    this.shadowLayer.ellipse(0, -3, 13, 6).fill({ color: 0x000000, alpha: 0.42 });
  }

  private renderPacketGraphic(): void {
    this.packetLayer.clear();
    this.packetLayer
      .roundRect(8, -26, 10, 8, 2)
      .fill({ color: 0xfef08a })
      .stroke({ color: 0x713f12, width: 1.2 });
    this.packetLayer.moveTo(9, -25).lineTo(13, -21).lineTo(17, -25).stroke({ color: 0x713f12, width: 1 });
  }

  private renderRoleLabel(): void {
    const labelText = new Text({
      text: getShortLabel(this.agent),
      style: new TextStyle({
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: 9.5,
        fontWeight: '600',
        fill: 0xe4e4e7,
        letterSpacing: 0.4,
      }),
    });
    labelText.anchor.set(0.5, 0.5);

    const padX = 6;
    const pillWidth = Math.max(30, labelText.width + padX * 2);
    const pillBg = new Graphics();
    pillBg
      .roundRect(-pillWidth / 2, 2, pillWidth, 15, 4)
      .fill({ color: 0x111114, alpha: 0.88 })
      .stroke({ color: this.accentColor, width: 1, alpha: 0.45 });

    labelText.position.set(0, 9.5);
    this.labelLayer.addChild(pillBg, labelText);
  }

  private redrawStatusVisuals(): void {
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 5);

    // 1. Floor status ring
    this.ringLayer.clear();
    if (this.state === 'working') {
      this.ringLayer
        .ellipse(0, -3, 18 + pulse * 3, 9 + pulse * 1.5)
        .stroke({ color: 0x38bdf8, width: 1.8, alpha: 0.45 + pulse * 0.4 });
    } else if (this.state === 'alert') {
      this.ringLayer
        .ellipse(0, -3, 19 + pulse * 4, 9.5 + pulse * 2)
        .fill({ color: 0xef4444, alpha: 0.14 + pulse * 0.1 })
        .stroke({ color: 0xef4444, width: 2, alpha: 0.65 + pulse * 0.35 });
    } else if (this.state === 'walk_handoff') {
      this.ringLayer
        .ellipse(0, -3, 16, 8)
        .stroke({ color: 0x22d3ee, width: 1.5, alpha: 0.65 });
    }

    // 2. Overhead indicator bubble
    this.statusIndicatorLayer.clear();
    if (this.state === 'idle') {
      this.statusIndicatorLayer
        .circle(0, -52, 2.8)
        .fill({ color: 0x71717a, alpha: 0.65 });
    } else if (this.state === 'working') {
      this.statusIndicatorLayer
        .roundRect(-13, -62, 26, 11, 5)
        .fill({ color: 0x0f172a, alpha: 0.92 })
        .stroke({ color: 0x38bdf8, width: 1.2, alpha: 0.85 });

      const activeDot = Math.floor(this.elapsedSec * 4) % 3;
      for (let i = 0; i < 3; i += 1) {
        const isLit = i === activeDot;
        this.statusIndicatorLayer
          .circle(-6 + i * 6, -56.5, isLit ? 2.1 : 1.5)
          .fill({ color: isLit ? 0x38bdf8 : 0x475569 });
      }
    } else if (this.state === 'alert') {
      this.statusIndicatorLayer
        .circle(0, -57, 8)
        .fill({ color: 0xef4444, alpha: 0.92 })
        .stroke({ color: 0xfef2f2, width: 1.2, alpha: 0.8 });
      // Exclamation mark
      this.statusIndicatorLayer.roundRect(-1.1, -61.5, 2.2, 5.5, 1).fill({ color: 0xffffff });
      this.statusIndicatorLayer.circle(0, -53.2, 1.2).fill({ color: 0xffffff });
    } else if (this.state === 'walk_handoff') {
      this.statusIndicatorLayer
        .roundRect(-11, -62, 22, 11, 5)
        .fill({ color: 0x083344, alpha: 0.92 })
        .stroke({ color: 0x22d3ee, width: 1.2 });
      this.statusIndicatorLayer.circle(0, -56.5, 2.4).fill({ color: 0xfef08a });
    }
  }

  private tickWalkHandoff(deltaSec: number): void {
    if (this.handoffPhase === 'to_target' && this.handoffTargetPos !== null) {
      const arrived = this.stepTowards(this.handoffTargetPos, deltaSec);
      const bounce = -Math.abs(Math.sin(this.elapsedSec * 14)) * 4.5;
      this.bodyLayer.y = bounce;
      this.packetLayer.y = bounce;
      this.statusIndicatorLayer.y = bounce;
      this.syncScreenPosition(22);

      if (arrived) {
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
      }
    } else if (this.handoffPhase === 'returning') {
      const arrivedHome = this.stepTowards(this.homePosition, deltaSec);
      const bounce = -Math.abs(Math.sin(this.elapsedSec * 14)) * 3.5;
      this.bodyLayer.y = bounce;
      this.statusIndicatorLayer.y = bounce;
      this.syncScreenPosition(22);

      if (arrivedHome) {
        this.setState('idle');
      }
    }

    this.redrawStatusVisuals();
  }

  private stepTowards(target: DeskPosition, deltaSec: number): boolean {
    const dx = target.x - this.currentGridPos.x;
    const dy = target.y - this.currentGridPos.y;
    const dist = Math.hypot(dx, dy);
    const maxStep = WALK_SPEED_TILES_PER_SEC * deltaSec;

    if (dist <= maxStep || dist < 0.02) {
      this.currentGridPos = { ...target };
      return true;
    }

    this.currentGridPos = {
      x: this.currentGridPos.x + (dx / dist) * maxStep,
      y: this.currentGridPos.y + (dy / dist) * maxStep,
    };
    return false;
  }

  private syncScreenPosition(depthOffset: number): void {
    const iso = gridToIso(this.currentGridPos.x, this.currentGridPos.y);
    // Offset slightly behind/beside desk center so sprite stands cleanly at workstation
    this.container.position.set(iso.x, iso.y + 8);
    this.container.zIndex = computeIsoDepth(this.currentGridPos.x, this.currentGridPos.y, depthOffset);
  }
}
