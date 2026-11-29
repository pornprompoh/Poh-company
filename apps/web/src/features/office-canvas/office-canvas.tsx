import type {
  Agent,
  AgentRealtimeBroadcastPayload,
  AgentVisualState,
  OfficeEmoteKey,
  PresenceEmotePayload,
  PresenceMovePayload,
  Project,
  ProjectMessage,
  RemotePresencePeer,
} from '@poh-company/shared';
import { Minus, Plus, Radio, RotateCcw } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import type { RealtimeBridgeStatus } from '@/core/company-realtime-bridge';
import { clientEventBus } from '@/core/event-bus';
import { AgentInspectorPanel } from '@/features/office-canvas/agent-inspector-panel';
import type { ControlSessionSnapshot } from '@/features/office-canvas/agent-player-controller';
import { AutoDirectorButton } from '@/features/office-canvas/auto-director-button';
import { BoardSummaryModal } from '@/features/office-canvas/board-summary-modal';
import { ControlModeHud } from '@/features/office-canvas/control-mode-hud';
import {
  getStoredLightingMode,
  setStoredLightingMode,
  type LightingMode,
} from '@/features/office-canvas/day-night-lighting';
import type { HydratedAgentState } from '@/features/office-canvas/hydrate-working-state';
import { LightingModeSwitcher } from '@/features/office-canvas/lighting-mode-switcher';
import { MobileInteractButton } from '@/features/office-canvas/mobile-interact-button';
import {
  HIDDEN_JOYSTICK_STATE,
  JOYSTICK_ACTIVATION_DRAG_PX,
  JOYSTICK_OUTER_RADIUS_PX,
  MobileTouchJoystick,
  computeJoystickVector,
  type FloatingJoystickVisualState,
} from '@/features/office-canvas/mobile-touch-joystick';
import type {
  BoardTargetInfo,
  FloorSurfaceKind,
  InteractionTarget,
} from '@/features/office-canvas/office-interaction';
import {
  OfficeScene,
  type LocalPlayerMoveEvent,
  type SelectedAgentInfo,
} from '@/features/office-canvas/office-scene';
import {
  getStoredCompanyThemeId,
  resolveCompanyThemeId,
  setStoredCompanyThemeId,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';
import type { VisitorSkinKey } from '@/features/office-canvas/pixel-asset-loader';
import {
  PipelineProgressBar,
  sortEntitiesByPipelineOrder,
} from '@/features/office-canvas/pipeline-progress-bar';
import { ThemeSwitcher } from '@/features/office-canvas/theme-switcher';
import { useCompanyAgents } from '@/features/office-canvas/use-company-agents';
import { useIsTouchDevice } from '@/features/office-canvas/use-is-touch-device';
import { cn } from '@/lib/utils';

const PIPELINE_BAR_MIN_STAGE_WIDTH_PX = 480;
const PIPELINE_BAR_FULL_MIN_WIDTH_PX = 760;
const CONTROLS_FULL_MIN_WIDTH_PX = 860;
const THEME_FULL_LABEL_MIN_WIDTH_PX = 960;
const THEME_SHORT_LABEL_MIN_WIDTH_PX = 640;
const STATUS_LABEL_MIN_WIDTH_PX = 600;

export interface OfficeCanvasStateSnapshot {
  readonly activeThemeId: OfficeThemeId;
  readonly lightingMode: LightingMode;
  readonly autoDirectorEnabled: boolean;
  readonly isControllingAgent: boolean;
  readonly orderedAgents: readonly Agent[];
}

export interface OfficeCanvasHandle {
  readonly focusAgentById: (agentId: string) => void;
  readonly focusAgentByPipelineIndex: (zeroBasedIndex: number) => void;
  readonly startControlAgentById: (agentId: string) => void;
  readonly resetCameraOverview: () => void;
  readonly setTheme: (themeId: OfficeThemeId) => void;
  readonly setLightingMode: (mode: LightingMode) => void;
  readonly toggleAutoDirector: () => void;
  readonly triggerVisitorWarpOut: () => Promise<void>;
  readonly syncRemotePeers: (peers: readonly RemotePresencePeer[]) => void;
  readonly handleRemotePeerJoin: (peer: RemotePresencePeer) => void;
  readonly applyRemoteMove: (payload: PresenceMovePayload) => void;
  readonly triggerRemoteEmote: (payload: PresenceEmotePayload) => void;
  readonly triggerRemoteWarpOut: (sessionId: string) => void;
}

export interface OfficeCanvasProps {
  readonly companyId: string | undefined;
  readonly companyDomainType?: string | null;
  readonly companySlug?: string | null;
  readonly realtimeStatus: RealtimeBridgeStatus;
  readonly lastEvent: AgentRealtimeBroadcastPayload | null;
  readonly activeProject?: Project | null;
  readonly hydratedActiveAgent?: HydratedAgentState | null;
  readonly recentMessages?: readonly ProjectMessage[];
  readonly overlayOpen?: boolean;
  readonly agentRefreshToken?: number;
  readonly authReady?: boolean;
  readonly isReadOnlyVisitor?: boolean;
  readonly visitorDisplayName?: string;
  readonly visitorSkinKey?: VisitorSkinKey | null;
  readonly mailboxUnreadCount?: number;
  readonly onlineCount?: number;
  readonly remotePeers?: readonly RemotePresencePeer[];
  readonly syncedThemeId?: OfficeThemeId;
  readonly syncedLightingMode?: LightingMode;
  readonly onEditAgent?: (agent: Agent) => void;
  readonly onSelectSound?: () => void;
  readonly onThemeChange?: (themeId: OfficeThemeId, userInitiated: boolean) => void;
  readonly onLightingModeChange?: (mode: LightingMode, userInitiated: boolean) => void;
  readonly onDoorSound?: (action: 'open' | 'close') => void;
  readonly onHandoffReceiveSound?: () => void;
  readonly onFootstepSurface?: (surface: FloorSurfaceKind) => void;
  readonly onInteractSound?: (kind: 'buff' | 'greet') => void;
  readonly onWarpSound?: (kind: 'in' | 'out') => void;
  readonly onRemoteWarpSound?: (kind: 'in' | 'out') => void;
  readonly onOpenMailbox?: () => void;
  readonly onRequestVisitorExit?: () => void;
  readonly onLocalPlayerMove?: (state: LocalPlayerMoveEvent) => void;
  readonly onLocalEmote?: (emote: OfficeEmoteKey, targetEntityId: string | null) => void;
  readonly onLocalVisitorSkinReady?: (skinKey: VisitorSkinKey) => void;
  readonly onStateSnapshot?: (snapshot: OfficeCanvasStateSnapshot) => void;
}

export const OfficeCanvas = forwardRef<OfficeCanvasHandle, OfficeCanvasProps>(
  function OfficeCanvas(
    {
      companyId,
      companyDomainType,
      companySlug,
      realtimeStatus,
      lastEvent,
      activeProject = null,
      hydratedActiveAgent = null,
      recentMessages = [],
      overlayOpen = false,
      agentRefreshToken = 0,
      authReady = true,
      isReadOnlyVisitor = true,
      visitorDisplayName,
      visitorSkinKey = null,
      mailboxUnreadCount = 0,
      onlineCount = 1,
      remotePeers = [],
      syncedThemeId,
      syncedLightingMode,
      onEditAgent,
      onSelectSound,
      onThemeChange,
      onLightingModeChange,
      onDoorSound,
      onHandoffReceiveSound,
      onFootstepSurface,
      onInteractSound,
      onWarpSound,
      onRemoteWarpSound,
      onOpenMailbox,
      onRequestVisitorExit,
      onLocalPlayerMove,
      onLocalEmote,
      onLocalVisitorSkinReady,
      onStateSnapshot,
    },
    ref,
  ) {
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const sceneRef = useRef<OfficeScene | null>(null);
    const onSelectSoundRef = useRef(onSelectSound);
    const onThemeChangeRef = useRef(onThemeChange);
    const onLightingModeChangeRef = useRef(onLightingModeChange);
    const onDoorSoundRef = useRef(onDoorSound);
    const onHandoffReceiveSoundRef = useRef(onHandoffReceiveSound);
    const onFootstepSurfaceRef = useRef(onFootstepSurface);
    const onInteractSoundRef = useRef(onInteractSound);
    const onWarpSoundRef = useRef(onWarpSound);
    const onRemoteWarpSoundRef = useRef(onRemoteWarpSound);
    const onOpenMailboxRef = useRef(onOpenMailbox);
    const onRequestVisitorExitRef = useRef(onRequestVisitorExit);
    const onLocalPlayerMoveRef = useRef(onLocalPlayerMove);
    const onLocalEmoteRef = useRef(onLocalEmote);
    const onLocalVisitorSkinReadyRef = useRef(onLocalVisitorSkinReady);
    const onStateSnapshotRef = useRef(onStateSnapshot);
    const remotePeersRef = useRef(remotePeers);
    const hydratedActiveAgentRef = useRef(hydratedActiveAgent);
    const prevSelectedIdRef = useRef<string | null>(null);
    onSelectSoundRef.current = onSelectSound;
    onThemeChangeRef.current = onThemeChange;
    onLightingModeChangeRef.current = onLightingModeChange;
    onDoorSoundRef.current = onDoorSound;
    onHandoffReceiveSoundRef.current = onHandoffReceiveSound;
    onFootstepSurfaceRef.current = onFootstepSurface;
    onInteractSoundRef.current = onInteractSound;
    onWarpSoundRef.current = onWarpSound;
    onRemoteWarpSoundRef.current = onRemoteWarpSound;
    onOpenMailboxRef.current = onOpenMailbox;
    onRequestVisitorExitRef.current = onRequestVisitorExit;
    onLocalPlayerMoveRef.current = onLocalPlayerMove;
    onLocalEmoteRef.current = onLocalEmote;
    onLocalVisitorSkinReadyRef.current = onLocalVisitorSkinReady;
    onStateSnapshotRef.current = onStateSnapshot;
    remotePeersRef.current = remotePeers;
    hydratedActiveAgentRef.current = hydratedActiveAgent;

    const companyKey = companySlug ?? companyId ?? null;
    const defaultCompanyThemeId = resolveCompanyThemeId({
      domain_type: companyDomainType,
      slug: companySlug,
    });

    const [activeThemeId, setActiveThemeId] = useState<OfficeThemeId>(() =>
      isReadOnlyVisitor
        ? (syncedThemeId ?? defaultCompanyThemeId)
        : (getStoredCompanyThemeId(companyKey) ?? defaultCompanyThemeId),
    );
    const [lightingMode, setLightingMode] = useState<LightingMode>(() =>
      isReadOnlyVisitor ? (syncedLightingMode ?? 'auto') : getStoredLightingMode(),
    );
    const [autoDirectorEnabled, setAutoDirectorEnabled] = useState(false);
    const [isThemeSwitching, setIsThemeSwitching] = useState(false);
    const [stageWidthPx, setStageWidthPx] = useState(1024);

    const seenMessageIdsRef = useRef<Set<string>>(new Set());
    const lastMessagesProjectIdRef = useRef<string | null>(null);

    const { entities, loading, error, refetch } = useCompanyAgents(
      companyId,
      isReadOnlyVisitor,
      authReady,
    );
    const entitiesRef = useRef(entities);
    entitiesRef.current = entities;
    const orderedEntities = useMemo(() => sortEntitiesByPipelineOrder(entities), [entities]);
    const orderedAgents = useMemo(
      () => orderedEntities.map((item) => item.agent),
      [orderedEntities],
    );

    const [selectedAgent, setSelectedAgent] = useState<SelectedAgentInfo | null>(null);
    const [agentVisualStates, setAgentVisualStates] = useState<
      Readonly<Record<string, AgentVisualState>>
    >({});
    const [controlSession, setControlSession] = useState<ControlSessionSnapshot>({
      mode: 'inactive',
      entityKind: null,
      displayName: null,
      avatarSrc: null,
      accentColorHex: null,
      agent: null,
      recallReason: null,
      activeBuff: null,
      nearbyInteractionLabel: null,
    });
    const [openBoard, setOpenBoard] = useState<BoardTargetInfo | null>(null);
    const [isWarpingOut, setIsWarpingOut] = useState(false);
    const [activeInteractionTarget, setActiveInteractionTarget] =
      useState<InteractionTarget | null>(null);
    const [joystickState, setJoystickState] =
      useState<FloatingJoystickVisualState>(HIDDEN_JOYSTICK_STATE);
    const isTouchDevice = useIsTouchDevice();
    const resetTouchJoystickRef = useRef<() => void>(() => {
      setJoystickState(HIDDEN_JOYSTICK_STATE);
      sceneRef.current?.clearTouchAnalogInput();
    });

    const agentNameById = useMemo<ReadonlyMap<string, string>>(() => {
      const map = new Map<string, string>();
      for (const entity of entities) {
        map.set(entity.agent.id, entity.agent.name);
      }
      return map;
    }, [entities]);

    // Measure stage width so PipelineProgressBar automatically hides before colliding with side HUD pills
    useEffect(() => {
      const el = wrapperRef.current;
      if (el === null) {
        return;
      }
      const syncWidth = (): void => {
        const w = Math.round(el.getBoundingClientRect().width);
        if (w > 0) {
          setStageWidthPx((prev) => (prev === w ? prev : w));
        }
      };
      syncWidth();
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver(syncWidth);
      observer.observe(el);
      return () => {
        observer.disconnect();
      };
    }, []);

    // Refetch company agents whenever an external edit completes
    useEffect(() => {
      if (agentRefreshToken > 0) {
        void refetch();
      }
    }, [agentRefreshToken, refetch]);

    // Mount & cleanly destroy PixiJS OfficeScene
    useEffect(() => {
      const hostElement = hostRef.current;
      if (hostElement === null) {
        return;
      }

      const initialThemeId = isReadOnlyVisitor
        ? (syncedThemeId ?? defaultCompanyThemeId)
        : (getStoredCompanyThemeId(companyKey) ?? defaultCompanyThemeId);
      const initialLightingMode = isReadOnlyVisitor
        ? (syncedLightingMode ?? 'auto')
        : getStoredLightingMode();
      const scene = new OfficeScene({
        hostElement,
        eventBus: clientEventBus,
        themeId: initialThemeId,
        lightingMode: initialLightingMode,
        isVisitorMode: isReadOnlyVisitor,
        visitorDisplayName,
        visitorSkinKey,
        mailboxUnreadCount,
        onAgentSelect: (info) => {
          const nextId = info?.agent.id ?? null;
          if (nextId !== null && nextId !== prevSelectedIdRef.current) {
            onSelectSoundRef.current?.();
          }
          prevSelectedIdRef.current = nextId;
          setSelectedAgent(info);
        },
        onControlStateChange: (snapshot) => {
          setControlSession(snapshot);
          if (snapshot.mode !== 'manual') {
            setOpenBoard(null);
            setActiveInteractionTarget(null);
            resetTouchJoystickRef.current();
          }
        },
        onAutoDirectorChange: (enabled) => {
          setAutoDirectorEnabled(enabled);
        },
        onVisualStatesChange: (states) => {
          setAgentVisualStates(states);
        },
        onDoorSound: (action) => {
          onDoorSoundRef.current?.(action);
        },
        onHandoffReceiveSound: () => {
          onHandoffReceiveSoundRef.current?.();
        },
        onFootstepSurface: (surface) => {
          onFootstepSurfaceRef.current?.(surface);
        },
        onInteractSound: (kind) => {
          onInteractSoundRef.current?.(kind);
        },
        onWarpSound: (kind) => {
          onWarpSoundRef.current?.(kind);
        },
        onRemoteWarpSound: (kind) => {
          onRemoteWarpSoundRef.current?.(kind);
        },
        onLocalPlayerMove: (state) => {
          onLocalPlayerMoveRef.current?.(state);
        },
        onLocalEmote: (emote, targetEntityId) => {
          onLocalEmoteRef.current?.(emote, targetEntityId);
        },
        onLocalVisitorSkinReady: (skinKey) => {
          onLocalVisitorSkinReadyRef.current?.(skinKey);
        },
        onOpenBoardSummary: (board) => {
          resetTouchJoystickRef.current();
          setOpenBoard(board);
        },
        onOpenMailbox: () => {
          resetTouchJoystickRef.current();
          onOpenMailboxRef.current?.();
        },
        onInteractionTargetChange: (target) => {
          setActiveInteractionTarget(target);
        },
        onPinchStateChange: (isPinching) => {
          if (isPinching) {
            resetTouchJoystickRef.current();
          }
        },
      });
      sceneRef.current = scene;
      scene.hydrateActiveAgent(hydratedActiveAgentRef.current ?? null);
      void scene.init().then(() => {
        if (sceneRef.current === scene) {
          if (entitiesRef.current.length > 0) {
            scene.setEntities(entitiesRef.current);
          }
          if (remotePeersRef.current.length > 0) {
            scene.syncRemotePeers(remotePeersRef.current);
          }
          scene.hydrateActiveAgent(hydratedActiveAgentRef.current ?? null);
        }
      });

      return () => {
        scene.destroy();
        if (sceneRef.current === scene) {
          sceneRef.current = null;
        }
      };
    }, [isReadOnlyVisitor]);

    // Sync live Owner Mailbox unread count to the floating pixel badge above the mailbox prop
    useEffect(() => {
      sceneRef.current?.setMailboxUnreadCount(mailboxUnreadCount);
    }, [mailboxUnreadCount]);

    // Sync Presence remote peers snapshot whenever Presence sync updates
    useEffect(() => {
      sceneRef.current?.syncRemotePeers(remotePeers);
    }, [remotePeers]);

    // Sync Layer 2 instant working state hydration (strictly yields to Live Worker Broadcast events inside OfficeScene)
    useEffect(() => {
      sceneRef.current?.hydrateActiveAgent(hydratedActiveAgent ?? null);
    }, [hydratedActiveAgent]);

    // Block 1-finger touch camera pan during mobile Control Mode while keeping 2-finger pinch-zoom active
    useEffect(() => {
      sceneRef.current?.setTouchPanBlocked(isTouchDevice && controlSession.mode === 'manual');
    }, [isTouchDevice, controlSession.mode]);

    // Mobile Floating Dynamic Virtual Joystick + Multi-Touch Gesture Arbitration
    useEffect(() => {
      const hostEl = hostRef.current;
      const wrapperEl = wrapperRef.current;
      const joystickEligible =
        isTouchDevice &&
        controlSession.mode === 'manual' &&
        !overlayOpen &&
        !isWarpingOut &&
        openBoard === null;

      if (!joystickEligible || hostEl === null || wrapperEl === null) {
        setJoystickState(HIDDEN_JOYSTICK_STATE);
        sceneRef.current?.clearTouchAnalogInput();
        resetTouchJoystickRef.current = () => {
          setJoystickState(HIDDEN_JOYSTICK_STATE);
          sceneRef.current?.clearTouchAnalogInput();
        };
        return;
      }

      const activeTouchIds = new Set<number>();
      let pinchInterrupted = false;
      let session: {
        readonly pointerId: number;
        readonly startX: number;
        readonly startY: number;
        readonly originX: number;
        readonly originY: number;
        readonly downTimeMs: number;
        activated: boolean;
      } | null = null;

      const clearSession = (): void => {
        session = null;
        setJoystickState(HIDDEN_JOYSTICK_STATE);
        sceneRef.current?.clearTouchAnalogInput();
      };

      resetTouchJoystickRef.current = clearSession;

      const handlePointerDown = (event: PointerEvent): void => {
        if (event.pointerType !== 'touch') {
          return;
        }
        if (document.querySelector('[role="dialog"]') !== null) {
          clearSession();
          return;
        }

        activeTouchIds.add(event.pointerId);

        // 2nd finger down -> immediately dismiss floating joystick and yield to 2-finger Pinch-to-Zoom
        if (activeTouchIds.size >= 2) {
          pinchInterrupted = true;
          clearSession();
          sceneRef.current?.suppressManualFloorTap(240);
          return;
        }

        if (pinchInterrupted) {
          return;
        }

        const rect = wrapperEl.getBoundingClientRect();
        const pad = JOYSTICK_OUTER_RADIUS_PX + 10;
        const rawOriginX = event.clientX - rect.left;
        const rawOriginY = event.clientY - rect.top;
        const originX =
          rect.width > pad * 2 ? Math.max(pad, Math.min(rect.width - pad, rawOriginX)) : rawOriginX;
        const originY =
          rect.height > pad * 2
            ? Math.max(pad, Math.min(rect.height - pad, rawOriginY))
            : rawOriginY;

        session = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX,
          originY,
          downTimeMs: performance.now(),
          activated: false,
        };
      };

      const handlePointerMove = (event: PointerEvent): void => {
        if (event.pointerType !== 'touch') {
          return;
        }
        if (session === null || event.pointerId !== session.pointerId) {
          return;
        }
        if (pinchInterrupted || activeTouchIds.size >= 2) {
          clearSession();
          return;
        }
        if (document.querySelector('[role="dialog"]') !== null) {
          clearSession();
          return;
        }

        const dx = event.clientX - session.startX;
        const dy = event.clientY - session.startY;
        const dist = Math.hypot(dx, dy);

        if (!session.activated) {
          if (dist <= JOYSTICK_ACTIVATION_DRAG_PX) {
            return;
          }
          session.activated = true;
        }

        const vec = computeJoystickVector(dx, dy);
        setJoystickState({
          visible: true,
          originX: session.originX,
          originY: session.originY,
          knobOffsetX: vec.knobOffsetX,
          knobOffsetY: vec.knobOffsetY,
          magnitude: vec.magnitude,
        });
        sceneRef.current?.setTouchAnalogInput(vec.analogX, vec.analogY);
      };

      const handlePointerEnd = (event: PointerEvent): void => {
        if (event.pointerType !== 'touch') {
          return;
        }
        activeTouchIds.delete(event.pointerId);

        if (session !== null && event.pointerId === session.pointerId) {
          const wasActivated = session.activated;
          const heldMs = performance.now() - session.downTimeMs;
          clearSession();
          if (wasActivated || heldMs >= 260) {
            sceneRef.current?.suppressManualFloorTap(220);
          }
        }

        if (activeTouchIds.size === 0) {
          pinchInterrupted = false;
        }
      };

      const handleWindowBlur = (): void => {
        activeTouchIds.clear();
        pinchInterrupted = false;
        clearSession();
      };

      hostEl.addEventListener('pointerdown', handlePointerDown);
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerEnd);
      window.addEventListener('pointercancel', handlePointerEnd);
      window.addEventListener('blur', handleWindowBlur);

      return () => {
        hostEl.removeEventListener('pointerdown', handlePointerDown);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerEnd);
        window.removeEventListener('pointercancel', handlePointerEnd);
        window.removeEventListener('blur', handleWindowBlur);
        clearSession();
      };
    }, [isTouchDevice, controlSession.mode, overlayOpen, isWarpingOut, openBoard]);

    // Re-resolve stored per-company theme for Owner, or follow Owner's synced showcase theme for Visitor
    useEffect(() => {
      const nextThemeId = isReadOnlyVisitor
        ? (syncedThemeId ?? defaultCompanyThemeId)
        : (getStoredCompanyThemeId(companyKey) ?? defaultCompanyThemeId);
      setActiveThemeId(nextThemeId);
      onThemeChangeRef.current?.(nextThemeId, false);
      void sceneRef.current?.setTheme(nextThemeId);
    }, [companyKey, defaultCompanyThemeId, isReadOnlyVisitor, syncedThemeId]);

    // Sync Owner's live lighting mode updates to Visitors
    useEffect(() => {
      if (!isReadOnlyVisitor || syncedLightingMode === undefined) {
        return;
      }
      setLightingMode(syncedLightingMode);
      sceneRef.current?.setLightingMode(syncedLightingMode);
    }, [isReadOnlyVisitor, syncedLightingMode]);

    const handleSelectTheme = useCallback(
      (nextThemeId: OfficeThemeId): void => {
        if (isReadOnlyVisitor) {
          return;
        }
        setActiveThemeId(nextThemeId);
        setStoredCompanyThemeId(companyKey, nextThemeId);
        onThemeChangeRef.current?.(nextThemeId, true);

        const scene = sceneRef.current;
        if (scene === null) {
          return;
        }

        setIsThemeSwitching(true);
        void scene.setTheme(nextThemeId).finally(() => {
          setIsThemeSwitching(false);
        });
      },
      [companyKey, isReadOnlyVisitor],
    );

    const handleChangeLightingMode = useCallback(
      (nextMode: LightingMode): void => {
        setLightingMode(nextMode);
        if (!isReadOnlyVisitor) {
          setStoredLightingMode(nextMode);
        }
        onSelectSoundRef.current?.();
        onLightingModeChangeRef.current?.(nextMode, true);
        sceneRef.current?.setLightingMode(nextMode);
      },
      [isReadOnlyVisitor],
    );

    const handleToggleAutoDirector = useCallback((): void => {
      onSelectSoundRef.current?.();
      setAutoDirectorEnabled((prev) => {
        const next = !prev;
        sceneRef.current?.setAutoDirectorEnabled(next);
        return next;
      });
    }, []);

    const handleFocusAgentById = useCallback((agentId: string): void => {
      onSelectSoundRef.current?.();
      sceneRef.current?.selectAgent(agentId);
    }, []);

    const handleStartControlAgentById = useCallback(
      (agentId: string): void => {
        if (isReadOnlyVisitor) {
          return;
        }
        onSelectSoundRef.current?.();
        sceneRef.current?.startControlAgent(agentId);
      },
      [isReadOnlyVisitor],
    );

    useImperativeHandle(
      ref,
      () => ({
        focusAgentById: (agentId: string) => {
          handleFocusAgentById(agentId);
        },
        focusAgentByPipelineIndex: (zeroBasedIndex: number) => {
          const agent = orderedAgents[zeroBasedIndex];
          if (agent !== undefined) {
            handleFocusAgentById(agent.id);
          }
        },
        startControlAgentById: (agentId: string) => {
          handleStartControlAgentById(agentId);
        },
        resetCameraOverview: () => {
          onSelectSoundRef.current?.();
          sceneRef.current?.setAutoDirectorEnabled(false);
          sceneRef.current?.resetView();
        },
        setTheme: (themeId: OfficeThemeId) => {
          handleSelectTheme(themeId);
        },
        setLightingMode: (mode: LightingMode) => {
          handleChangeLightingMode(mode);
        },
        toggleAutoDirector: () => {
          handleToggleAutoDirector();
        },
        triggerVisitorWarpOut: async () => {
          resetTouchJoystickRef.current();
          setIsWarpingOut(true);
          setOpenBoard(null);
          const scene = sceneRef.current;
          if (scene === null) {
            return;
          }
          await scene.triggerVisitorWarpOut();
        },
        syncRemotePeers: (peers: readonly RemotePresencePeer[]) => {
          sceneRef.current?.syncRemotePeers(peers);
        },
        handleRemotePeerJoin: (peer: RemotePresencePeer) => {
          sceneRef.current?.handleRemotePeerJoin(peer);
        },
        applyRemoteMove: (payload: PresenceMovePayload) => {
          sceneRef.current?.applyRemoteMove(payload);
        },
        triggerRemoteEmote: (payload: PresenceEmotePayload) => {
          sceneRef.current?.triggerRemoteEmote(payload);
        },
        triggerRemoteWarpOut: (sessionId: string) => {
          sceneRef.current?.triggerRemoteWarpOut(sessionId);
        },
      }),
      [
        orderedAgents,
        handleFocusAgentById,
        handleStartControlAgentById,
        handleSelectTheme,
        handleChangeLightingMode,
        handleToggleAutoDirector,
      ],
    );

    // Report live state snapshot up to CompanyRoom for CommandPalette & shortcuts
    useEffect(() => {
      onStateSnapshotRef.current?.({
        activeThemeId,
        lightingMode,
        autoDirectorEnabled,
        isControllingAgent: controlSession.mode !== 'inactive',
        orderedAgents,
      });
    }, [
      activeThemeId,
      lightingMode,
      autoDirectorEnabled,
      controlSession.mode,
      orderedAgents,
    ]);

    // Trigger Live Pixel Speech Bubble only for newly arriving Realtime feed messages
    useEffect(() => {
      const activeProjectId = recentMessages[0]?.project_id ?? null;
      if (activeProjectId !== lastMessagesProjectIdRef.current) {
        lastMessagesProjectIdRef.current = activeProjectId;
        seenMessageIdsRef.current = new Set(recentMessages.map((msg) => msg.id));
        return;
      }

      for (const msg of recentMessages) {
        if (seenMessageIdsRef.current.has(msg.id)) {
          continue;
        }
        seenMessageIdsRef.current.add(msg.id);
        if (msg.sender_agent_id !== null && msg.summary_text.trim().length > 0) {
          sceneRef.current?.showAgentSpeech(msg.sender_agent_id, msg.summary_text);
        }
      }
    }, [recentMessages]);

    // Push latest company agents + desk positions into PixiJS scene
    useEffect(() => {
      sceneRef.current?.setEntities(entities);
    }, [entities]);

    // Auto-close Inspector, Board Summary & Control Mode when Workflow NodeEditorOverlay opens
    useEffect(() => {
      if (overlayOpen) {
        setOpenBoard(null);
        sceneRef.current?.selectAgent(null);
        sceneRef.current?.forceExitControlMode();
      }
    }, [overlayOpen]);

    // Press Esc to deselect & close Inspector (ignored while in Control Mode or while a modal dialog/drawer is open)
    useEffect(() => {
      if (selectedAgent === null || overlayOpen || controlSession.mode !== 'inactive') {
        return;
      }

      const handleKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') {
          return;
        }
        if (document.querySelector('[role="dialog"]') !== null) {
          return;
        }
        sceneRef.current?.selectAgent(null);
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
      };
    }, [selectedAgent, overlayOpen, controlSession.mode]);

    // Keep selected inspector card's state fresh when broadcast events arrive
    useEffect(() => {
      if (selectedAgent === null) {
        return;
      }
      const unsub = clientEventBus.onAny((event, payload) => {
        if (
          payload.agent_id !== selectedAgent.agent.id &&
          payload.agent_id !== selectedAgent.agent.role_key
        ) {
          if (event === 'task:done') {
            setSelectedAgent((prev) => (prev ? { ...prev, state: 'idle' } : null));
          }
          return;
        }

        const nextState: AgentVisualState =
          event === 'agent:working'
            ? 'working'
            : event === 'agent:alert'
              ? 'alert'
              : event === 'agent:handoff'
                ? 'walk_handoff'
                : 'idle';

        setSelectedAgent((prev) =>
          prev
            ? {
                ...prev,
                state: nextState,
                lastMessage: payload.message ?? prev.lastMessage,
              }
            : null,
        );
      });

      return unsub;
    }, [selectedAgent]);

    const selectedEntityIndex =
      selectedAgent !== null
        ? orderedEntities.findIndex((entity) => entity.agent.id === selectedAgent.agent.id)
        : -1;

    const handleCloseInspector = useCallback((): void => {
      sceneRef.current?.selectAgent(null);
    }, []);

    const handleStartControlAgent = useCallback((agent: Agent): void => {
      handleStartControlAgentById(agent.id);
    }, [handleStartControlAgentById]);

    const handleExitControlMode = useCallback((): void => {
      resetTouchJoystickRef.current();
      if (controlSession.entityKind === 'visitor') {
        setIsWarpingOut(true);
        setOpenBoard(null);
        onRequestVisitorExitRef.current?.();
        return;
      }
      onSelectSoundRef.current?.();
      sceneRef.current?.exitControlMode();
    }, [controlSession.entityKind]);

    const handleMobileInteract = useCallback((): void => {
      resetTouchJoystickRef.current();
      sceneRef.current?.triggerInteract();
    }, []);

    const handleTriggerLocalEmote = useCallback((emote: OfficeEmoteKey): void => {
      sceneRef.current?.triggerLocalEmote(emote);
    }, []);

    const handleStepAgent = useCallback(
      (delta: -1 | 1): void => {
        if (orderedEntities.length === 0 || selectedEntityIndex < 0) {
          return;
        }
        const nextIndex =
          (selectedEntityIndex + delta + orderedEntities.length) % orderedEntities.length;
        const targetEntity = orderedEntities[nextIndex];
        if (targetEntity !== undefined) {
          sceneRef.current?.selectAgent(targetEntity.agent.id);
        }
      },
      [orderedEntities, selectedEntityIndex],
    );

    const hasActiveWorkingAgent = useMemo(
      () =>
        Object.values(agentVisualStates).some(
          (state) => state === 'working' || state === 'walk_handoff',
        ),
      [agentVisualStates],
    );

    const showPipelineBar =
      stageWidthPx >= PIPELINE_BAR_MIN_STAGE_WIDTH_PX &&
      activeProject !== null &&
      orderedAgents.length > 0 &&
      !overlayOpen;
    const isPipelineCompact = stageWidthPx < PIPELINE_BAR_FULL_MIN_WIDTH_PX;
    const isControlsCompact = stageWidthPx < CONTROLS_FULL_MIN_WIDTH_PX;
    const isStatusCompact = stageWidthPx < STATUS_LABEL_MIN_WIDTH_PX;
    const themeDensity: 'full' | 'short' | 'icon' =
      stageWidthPx >= THEME_FULL_LABEL_MIN_WIDTH_PX
        ? 'full'
        : stageWidthPx >= THEME_SHORT_LABEL_MIN_WIDTH_PX
          ? 'short'
          : 'icon';

    return (
      <div
        ref={wrapperRef}
        style={{ WebkitTouchCallout: 'none' }}
        className="relative h-full w-full touch-none overflow-hidden bg-zinc-950 select-none"
      >
        {/* PixiJS WebGL / Canvas Mount Host */}
        <div ref={hostRef} className="h-full w-full touch-none overflow-hidden select-none" />

        {/* Mobile-Only Floating Dynamic Virtual Joystick (strictly hidden unless dragging on touch) */}
        {isTouchDevice && (
          <MobileTouchJoystick
            state={joystickState}
            accent={controlSession.entityKind === 'visitor' ? 'sky' : 'emerald'}
          />
        )}

        {/* Unified Single-Row Container-Responsive Top Stage HUD (zero overlap at every stage width) */}
        <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-center justify-between gap-2">
          {/* Left: Live Realtime Status Pill */}
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            <div
              className="flex h-7 items-center gap-1.5 rounded-full border border-zinc-800/90 bg-zinc-900/85 px-2.5 text-[11px] text-zinc-300 shadow-lg backdrop-blur"
              title={`Realtime: ${realtimeStatus} · ${entities.length} agent(s)`}
            >
              <Radio
                className={cn(
                  'h-3 w-3 shrink-0',
                  realtimeStatus === 'connected'
                    ? 'text-emerald-400'
                    : realtimeStatus === 'connecting'
                      ? 'text-amber-400 animate-pulse'
                      : 'text-zinc-500',
                )}
              />
              {!isStatusCompact && <span className="font-mono">{realtimeStatus}</span>}
              {!isStatusCompact && <span className="text-zinc-600">·</span>}
              <span className="font-mono text-zinc-400">{entities.length}</span>
              {onlineCount > 1 && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="font-mono text-sky-300">{onlineCount} live</span>
                </>
              )}
            </div>

            {lastEvent !== null && !showPipelineBar && stageWidthPx >= 420 && (
              <div className="hidden h-7 max-w-[160px] items-center gap-1.5 truncate rounded-full border border-zinc-800/90 bg-zinc-900/85 px-2.5 font-mono text-[11px] text-zinc-300 shadow-lg backdrop-blur sm:flex">
                <span className="truncate text-emerald-400">{lastEvent.event}</span>
              </div>
            )}
          </div>

          {/* Center: Slim Pipeline Progress Bar smoothly centered in remaining horizontal space */}
          {showPipelineBar && (
            <div className="pointer-events-none flex min-w-0 flex-1 justify-center">
              <div className="pointer-events-auto max-w-full">
                <PipelineProgressBar
                  orderedAgents={orderedAgents}
                  activeProject={activeProject}
                  recentMessages={recentMessages}
                  agentVisualStates={agentVisualStates}
                  inline
                  compact={isPipelineCompact}
                  onFocusAgent={handleFocusAgentById}
                />
              </div>
            </div>
          )}

          {/* Right: Auto-Director, Lighting & Base Theme Controls HUD */}
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            <AutoDirectorButton
              enabled={autoDirectorEnabled}
              compact={isControlsCompact}
              onToggle={handleToggleAutoDirector}
            />
            {!isReadOnlyVisitor && (
              <LightingModeSwitcher
                mode={lightingMode}
                compact={isControlsCompact}
                onChangeMode={handleChangeLightingMode}
              />
            )}
            {!isReadOnlyVisitor && (
              <ThemeSwitcher
                embedded
                density={themeDensity}
                activeThemeId={activeThemeId}
                isSwitching={isThemeSwitching}
                onSelectTheme={handleSelectTheme}
              />
            )}
          </div>
        </div>

        {/* Loading / Error / Empty Overlay */}
        {loading && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs text-zinc-500">
            Loading office...
          </div>
        )}

        {!loading && error !== null && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-red-400">
            {error}
          </div>
        )}

        {!loading && error === null && entities.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs text-zinc-600">
            No agents assigned to this office yet.
          </div>
        )}

        {/* Interactive Agent Inspector Panel (Bottom-Left; hidden while in Control Mode) */}
        {selectedAgent !== null && !overlayOpen && controlSession.mode === 'inactive' && (
          <AgentInspectorPanel
            agent={selectedAgent.agent}
            visualState={selectedAgent.state}
            statusText={selectedAgent.lastMessage}
            recentMessages={recentMessages}
            currentIndex={Math.max(0, selectedEntityIndex)}
            totalAgents={orderedEntities.length}
            isReadOnlyVisitor={isReadOnlyVisitor}
            onControl={isReadOnlyVisitor ? undefined : handleStartControlAgent}
            onEdit={isReadOnlyVisitor ? undefined : onEditAgent}
            onClose={handleCloseInspector}
            onSelectPrev={() => handleStepAgent(-1)}
            onSelectNext={() => handleStepAgent(1)}
          />
        )}

        {/* Minimal Control Mode HUD (Bottom-Left when controlling any agent or exploring as Visitor) */}
        {!overlayOpen && controlSession.mode !== 'inactive' && (
          <ControlModeHud
            session={controlSession}
            isWarpingOut={isWarpingOut}
            isTouchDevice={isTouchDevice}
            onRequestExit={handleExitControlMode}
            onTriggerEmote={handleTriggerLocalEmote}
          />
        )}

        {/* Mobile-Only Tap-to-Interact Button (appears only when near interactive prop/coworker on touch) */}
        {isTouchDevice && (
          <MobileInteractButton
            target={activeInteractionTarget}
            visible={
              controlSession.mode === 'manual' &&
              !overlayOpen &&
              !isWarpingOut &&
              openBoard === null
            }
            onInteract={handleMobileInteract}
          />
        )}

        {/* Board Summary Popover opened by pressing [E] near Kanban / Wireframe / Blueprint board */}
        {!overlayOpen && openBoard !== null && (
          <BoardSummaryModal
            board={openBoard}
            project={activeProject}
            recentMessages={isReadOnlyVisitor ? [] : recentMessages}
            agentNameById={agentNameById}
            isReadOnlyVisitor={isReadOnlyVisitor}
            hasActiveWorkingAgent={hasActiveWorkingAgent}
            onClose={() => setOpenBoard(null)}
          />
        )}

        {/* Minimal Camera Controls HUD (Bottom-Right) */}
        <div className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-zinc-800/90 bg-zinc-900/80 p-1 backdrop-blur">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
            onClick={() => sceneRef.current?.zoomIn()}
            aria-label="Zoom in"
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
            onClick={() => sceneRef.current?.zoomOut()}
            aria-label="Zoom out"
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-zinc-400 hover:text-zinc-100"
            onClick={() => {
              sceneRef.current?.setAutoDirectorEnabled(false);
              sceneRef.current?.resetView();
            }}
            aria-label="Reset view"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    );
  },
);
