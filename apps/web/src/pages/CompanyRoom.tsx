import type {
  Agent,
  Company,
  OfficeEmoteKey,
  PresenceEmotePayload,
  PresenceMovePayload,
  Project,
  RemotePresencePeer,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from '@poh-company/shared';
import { Workflow } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppTopbar } from '@/components/layout/app-topbar';
import { SplitScreenShell } from '@/components/layout/split-screen-shell';
import { Button } from '@/components/ui/button';
import { useCompanyRealtimeBridge } from '@/core/company-realtime-bridge';
import { clientEventBus } from '@/core/event-bus';
import { getSupabaseClient } from '@/core/supabase-client';
import {
  AgentFormDrawer,
  useAgentPool,
  type CreateAgentInput,
  type UpdateAgentInput,
} from '@/features/agent-pool';
import { useAuth } from '@/features/auth/use-auth';
import {
  ChatFeedPanel,
  useCompanyProjects,
  useProjectMessages,
  type CreateProjectInput,
} from '@/features/chat-feed';
import {
  CommandPalette,
  useRoomShortcuts,
  type CommandPaletteItem,
} from '@/features/command-bar';
import { NodeEditorOverlay } from '@/features/node-editor';
import {
  DEFAULT_OFFICE_THEME_ID,
  OFFICE_THEMES,
  OfficeCanvas,
  deriveActiveWorkingAgent,
  pickRandomVisitorSkin,
  type FloorSurfaceKind,
  type LightingMode,
  type LocalPlayerMoveEvent,
  type OfficeCanvasHandle,
  type OfficeCanvasStateSnapshot,
  type OfficeThemeId,
  type VisitorSkinKey,
} from '@/features/office-canvas';
import { useOfficePresence } from '@/features/presence';
import { PreviewPanel } from '@/features/preview-panel';
import { useShowcaseSettings } from '@/features/showcase';
import {
  BGM_TRACK_CATALOG,
  attachSoundFxListener,
  bgmPlayer,
  soundFxController,
  toggleSoundEnabled,
  updateSoundPreferences,
  useSoundPreferences,
} from '@/features/sound-fx';
import {
  GameMailboxButton,
  MailboxModal,
  deriveDefaultSenderName,
  useVisitorMailbox,
} from '@/features/visitor-mailbox';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';
import { cn } from '@/lib/utils';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflowNode(raw: unknown): WorkflowNode | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') {
    return null;
  }
  const pos = isRecord(raw.position) ? raw.position : { x: 0, y: 0 };
  const x = typeof pos.x === 'number' && Number.isFinite(pos.x) ? pos.x : 0;
  const y = typeof pos.y === 'number' && Number.isFinite(pos.y) ? pos.y : 0;
  const data = isRecord(raw.data) ? raw.data : {};

  return {
    id: raw.id,
    ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
    position: { x, y },
    data: {
      ...data,
      ...(typeof data.label === 'string' ? { label: data.label } : {}),
      ...(typeof data.agent_id === 'string' ? { agent_id: data.agent_id } : {}),
      ...(typeof data.role_key === 'string' ? { role_key: data.role_key } : {}),
    },
  };
}

function parseWorkflowEdge(raw: unknown): WorkflowEdge | null {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    typeof raw.source !== 'string' ||
    typeof raw.target !== 'string'
  ) {
    return null;
  }

  return {
    id: raw.id,
    source: raw.source,
    target: raw.target,
    ...(typeof raw.sourceHandle === 'string' || raw.sourceHandle === null
      ? { sourceHandle: raw.sourceHandle }
      : {}),
    ...(typeof raw.targetHandle === 'string' || raw.targetHandle === null
      ? { targetHandle: raw.targetHandle }
      : {}),
    ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
    ...(typeof raw.label === 'string' ? { label: raw.label } : {}),
    ...(typeof raw.animated === 'boolean' ? { animated: raw.animated } : {}),
    ...(isRecord(raw.data) ? { data: raw.data } : {}),
  };
}

function parseWorkflowGraph(raw: unknown): WorkflowGraph {
  if (!isRecord(raw)) {
    return { nodes: [], edges: [] };
  }

  const nodes = Array.isArray(raw.nodes)
    ? raw.nodes
        .map((item: unknown) => parseWorkflowNode(item))
        .filter((item): item is WorkflowNode => item !== null)
    : [];

  const edges = Array.isArray(raw.edges)
    ? raw.edges
        .map((item: unknown) => parseWorkflowEdge(item))
        .filter((item): item is WorkflowEdge => item !== null)
    : [];

  return { nodes, edges };
}

function parseShowcaseLightingMode(raw: string): LightingMode {
  if (raw === 'day' || raw === 'night' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function CompanyRoom() {
  const navigate = useNavigate();
  const { slug = '' } = useParams();
  const [searchParams] = useSearchParams();
  const requestedProjectId = searchParams.get('project');
  const consumedQueryProjectIdRef = useRef<string | null>(null);
  const { status: authStatus, user, isOwner, isVisitor } = useAuth();
  const authReady = authStatus === 'authenticated';
  const {
    settings: showcaseSettings,
    loaded: showcaseLoaded,
    updateShowcaseSettings,
  } = useShowcaseSettings();

  const [company, setCompany] = useState<Company | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [workflowOverlayOpen, setWorkflowOverlayOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [mailboxOpen, setMailboxOpen] = useState(false);
  const [panelToggleSignal, setPanelToggleSignal] = useState(0);
  const [officeSyncVersion, setOfficeSyncVersion] = useState(0);
  const [agentRefreshToken, setAgentRefreshToken] = useState(0);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [sideTab, setSideTab] = useState<'feed' | 'preview'>('feed');
  const [officeSnapshot, setOfficeSnapshot] = useState<OfficeCanvasStateSnapshot>({
    activeThemeId: DEFAULT_OFFICE_THEME_ID,
    lightingMode: 'auto',
    autoDirectorEnabled: false,
    isControllingAgent: false,
    orderedAgents: [],
  });
  const officeCanvasRef = useRef<OfficeCanvasHandle | null>(null);
  const isVisitorExitingRef = useRef(false);
  // Single source of truth for Visitor skin shared synchronously by both OfficeScene and Presence
  const localVisitorSkinKey = useMemo<VisitorSkinKey | null>(
    () => (isVisitor ? pickRandomVisitorSkin() : null),
    [isVisitor],
  );
  const soundPrefs = useSoundPreferences();

  const visitorDisplayName = useMemo(
    () => deriveDefaultSenderName(user?.email),
    [user?.email],
  );

  const handlePresencePeersSync = useCallback((peers: readonly RemotePresencePeer[]): void => {
    officeCanvasRef.current?.syncRemotePeers(peers);
  }, []);

  const handlePresencePeerJoin = useCallback((peer: RemotePresencePeer): void => {
    officeCanvasRef.current?.handleRemotePeerJoin(peer);
  }, []);

  const handlePresencePeerLeave = useCallback((peerSessionId: string): void => {
    officeCanvasRef.current?.triggerRemoteWarpOut(peerSessionId);
  }, []);

  const handlePresenceRemoteMove = useCallback((payload: PresenceMovePayload): void => {
    officeCanvasRef.current?.applyRemoteMove(payload);
  }, []);

  const handlePresenceRemoteEmote = useCallback((payload: PresenceEmotePayload): void => {
    officeCanvasRef.current?.triggerRemoteEmote(payload);
  }, []);

  const handlePresenceRemoteWarpOut = useCallback((peerSessionId: string): void => {
    officeCanvasRef.current?.triggerRemoteWarpOut(peerSessionId);
  }, []);

  const presence = useOfficePresence({
    companyId: company?.id,
    userId: user?.id,
    role: isOwner ? 'owner' : 'visitor',
    displayName: visitorDisplayName,
    skinKey: isVisitor ? localVisitorSkinKey : null,
    onPeersSync: handlePresencePeersSync,
    onPeerJoin: handlePresencePeerJoin,
    onPeerLeave: handlePresencePeerLeave,
    onRemoteMove: handlePresenceRemoteMove,
    onRemoteEmote: handlePresenceRemoteEmote,
    onRemoteWarpOut: handlePresenceRemoteWarpOut,
  });

  const mailbox = useVisitorMailbox({
    companyId: company?.id,
    userEmail: user?.email,
    isOwner,
  });

  const { agents: poolAgents, createAgent, updateAgent } = useAgentPool({ enabled: isOwner });
  const { workers, availability } = useWorkersRealtime({ enabled: isOwner });
  const { status: realtimeStatus, lastEvent } = useCompanyRealtimeBridge(company?.id);
  const projectMessagesResult = useProjectMessages(isOwner ? selectedProjectId : null);
  const {
    projects,
    queuePositionMap,
    queuedCount,
    error: projectError,
    createProject,
    submitRevision,
    pauseProject,
    resumeProject,
    deleteProject,
  } = useCompanyProjects(company?.id, user?.email, { enabled: isOwner });

  // Attach future-proof Sound FX subscriber to Client Event Bus
  useEffect(() => {
    const detach = attachSoundFxListener(clientEventBus);
    return detach;
  }, []);

  // Load company metadata + workflow_graph by slug and subscribe to updates
  useEffect(() => {
    if (slug.length === 0) {
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const loadCompany = async (): Promise<void> => {
      const selectCols = isOwner
        ? 'id, slug, name, domain_type, workflow_graph'
        : 'id, slug, name, domain_type';
      const { data } = await supabase
        .from('companies')
        .select(selectCols)
        .eq('slug', slug)
        .maybeSingle();

      if (!active || !isRecord(data)) {
        return;
      }

      if (
        typeof data.id === 'string' &&
        typeof data.slug === 'string' &&
        typeof data.name === 'string' &&
        typeof data.domain_type === 'string'
      ) {
        setCompany({
          id: data.id,
          slug: data.slug,
          name: data.name,
          domain_type: data.domain_type,
          workflow_graph: isOwner
            ? parseWorkflowGraph(data.workflow_graph)
            : { nodes: [], edges: [] },
        });
      }
    };

    void loadCompany();

    if (!isOwner) {
      return () => {
        active = false;
      };
    }

    const channel = supabase
      .channel(`company-detail-${slug}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'companies', filter: `slug=eq.${slug}` },
        (payload) => {
          if (!active || !isRecord(payload.new)) {
            return;
          }
          const row = payload.new;
          if (
            typeof row.id === 'string' &&
            typeof row.slug === 'string' &&
            typeof row.name === 'string' &&
            typeof row.domain_type === 'string'
          ) {
            setCompany({
              id: row.id,
              slug: row.slug,
              name: row.name,
              domain_type: row.domain_type,
              workflow_graph: parseWorkflowGraph(row.workflow_graph),
            });
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [isOwner, slug]);

  // Keep selectedProjectId valid, honoring optional ?project=<id> deep-link first
  useEffect(() => {
    if (projects.length === 0) {
      setSelectedProjectId(null);
      return;
    }

    if (
      requestedProjectId !== null &&
      consumedQueryProjectIdRef.current !== requestedProjectId &&
      projects.some((item) => item.id === requestedProjectId)
    ) {
      consumedQueryProjectIdRef.current = requestedProjectId;
      setSelectedProjectId(requestedProjectId);
      return;
    }

    setSelectedProjectId((current) =>
      current !== null && projects.some((item) => item.id === current)
        ? current
        : (projects[0]?.id ?? null),
    );
  }, [projects, requestedProjectId]);

  const agentMap = useMemo<ReadonlyMap<string, Agent>>(() => {
    const map = new Map<string, Agent>();
    for (const agent of poolAgents) {
      map.set(agent.id, agent);
    }
    return map;
  }, [poolAgents]);

  const localOllamaModels = useMemo<string[]>(() => {
    const models = new Set<string>();
    for (const worker of workers) {
      for (const model of worker.available_local_models) {
        if (model.trim().length > 0) {
          models.add(model.trim());
        }
      }
    }
    return Array.from(models);
  }, [workers]);

  const selectedProject = useMemo<Project | null>(
    () => projects.find((item) => item.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const hydratedActiveAgent = useMemo(
    () =>
      isVisitor
        ? null
        : deriveActiveWorkingAgent({
            projects,
            activeProjectId: selectedProjectId,
            messages: projectMessagesResult.messages,
            agents:
              officeSnapshot.orderedAgents.length > 0 ? officeSnapshot.orderedAgents : poolAgents,
            workflowGraph: company?.workflow_graph ?? null,
          }),
    [
      isVisitor,
      projects,
      selectedProjectId,
      projectMessagesResult.messages,
      officeSnapshot.orderedAgents,
      poolAgents,
      company?.workflow_graph,
    ],
  );

  const handleCreateProject = useCallback(
    async (input: CreateProjectInput): Promise<void> => {
      const createdId = await createProject(input);
      if (createdId !== null) {
        setSelectedProjectId(createdId);
      }
    },
    [createProject],
  );

  const handleSubmitRevision = useCallback(
    async (projectId: string, revisionPrompt: string): Promise<void> => {
      await submitRevision({ projectId, revisionPrompt });
    },
    [submitRevision],
  );

  const handlePauseProject = useCallback(
    async (project: Project): Promise<void> => {
      await pauseProject(project);
    },
    [pauseProject],
  );

  const handleResumeProject = useCallback(
    async (project: Project): Promise<void> => {
      await resumeProject(project);
    },
    [resumeProject],
  );

  const handleDeleteProject = useCallback(
    async (project: Project): Promise<void> => {
      await deleteProject(project, company?.slug ?? slug);
    },
    [company?.slug, deleteProject, slug],
  );

  const handleGraphSaved = useCallback((savedGraph: WorkflowGraph): void => {
    setCompany((prev) => (prev !== null ? { ...prev, workflow_graph: savedGraph } : null));
    setOfficeSyncVersion((version) => version + 1);
  }, []);

  const handlePanelCollapsedChange = useCallback((): void => {
    void soundFxController.play('ui:click');
  }, []);

  const handleSelectAgentSound = useCallback((): void => {
    void soundFxController.play('ui:click');
  }, []);

  const handleOfficeThemeChange = useCallback(
    (themeId: OfficeThemeId, userInitiated: boolean): void => {
      soundFxController.setActiveTheme(themeId);
      if (userInitiated) {
        void soundFxController.play('theme:switch', { themeOverride: themeId });
        if (isOwner) {
          void updateShowcaseSettings({ base_theme_id: themeId });
        }
      }
    },
    [isOwner, updateShowcaseSettings],
  );

  const handleOfficeLightingChange = useCallback(
    (mode: LightingMode, userInitiated: boolean): void => {
      if (userInitiated && isOwner) {
        void updateShowcaseSettings({ lighting_mode: mode });
      }
    },
    [isOwner, updateShowcaseSettings],
  );

  const handleOfficeDoorSound = useCallback((action: 'open' | 'close'): void => {
    void soundFxController.play(action === 'open' ? 'door:open' : 'door:close');
  }, []);

  const handleOfficeHandoffReceiveSound = useCallback((): void => {
    void soundFxController.play('handoff:receive');
  }, []);

  const handleOfficeFootstepSurface = useCallback((surface: FloorSurfaceKind): void => {
    void soundFxController.play(surface === 'wood' ? 'footstep:wood' : 'footstep:tile');
  }, []);

  const handleOfficeInteractSound = useCallback((kind: 'buff' | 'greet'): void => {
    void soundFxController.play(kind === 'buff' ? 'interact:buff' : 'interact:greet');
  }, []);

  const handleOfficeWarpSound = useCallback((kind: 'in' | 'out'): void => {
    void soundFxController.play(kind === 'in' ? 'warp:in' : 'warp:out', {
      bypassCooldown: true,
    });
  }, []);

  const handleRemoteWarpSound = useCallback((kind: 'in' | 'out'): void => {
    void soundFxController.play(kind === 'in' ? 'warp:in' : 'warp:out');
  }, []);

  const handleLocalPlayerMove = useCallback(
    (state: LocalPlayerMoveEvent): void => {
      presence.publishLocalMove(state);
    },
    [presence.publishLocalMove],
  );

  const handleLocalEmote = useCallback(
    (emote: OfficeEmoteKey, targetEntityId: string | null): void => {
      presence.broadcastEmote(emote, targetEntityId);
    },
    [presence.broadcastEmote],
  );

  const handleMailboxSentSound = useCallback((): void => {
    void soundFxController.play('mailbox:send', { bypassCooldown: true });
  }, []);

  const handleOpenMailbox = useCallback((): void => {
    setMailboxOpen(true);
  }, []);

  const handleVisitorExitWithWarp = useCallback(
    (proceed: () => void): void => {
      if (!isVisitor) {
        proceed();
        return;
      }
      if (isVisitorExitingRef.current) {
        return;
      }
      isVisitorExitingRef.current = true;
      setMailboxOpen(false);
      setCommandPaletteOpen(false);
      presence.broadcastWarpOut();

      const warpPromise = officeCanvasRef.current?.triggerVisitorWarpOut() ?? Promise.resolve();
      const hardCapPromise = new Promise<void>((resolve) => {
        window.setTimeout(resolve, 900);
      });

      void Promise.race([warpPromise, hardCapPromise]).finally(() => {
        proceed();
      });
    },
    [isVisitor, presence.broadcastWarpOut],
  );

  const handleRequestVisitorExit = useCallback((): void => {
    handleVisitorExitWithWarp(() => {
      navigate('/');
    });
  }, [handleVisitorExitWithWarp, navigate]);

  const handleEditAgentFromInspector = useCallback((agent: Agent): void => {
    void soundFxController.play('ui:click');
    setEditingAgent(agent);
  }, []);

  const handleCreateAgentFromRoom = useCallback(
    async (input: CreateAgentInput): Promise<Agent | null> => {
      const created = await createAgent(input);
      if (created !== null) {
        setAgentRefreshToken((token) => token + 1);
      }
      return created;
    },
    [createAgent],
  );

  const handleUpdateAgentFromRoom = useCallback(
    async (id: string, input: UpdateAgentInput): Promise<Agent | null> => {
      const updated = await updateAgent(id, input);
      if (updated !== null) {
        setAgentRefreshToken((token) => token + 1);
      }
      return updated;
    },
    [updateAgent],
  );

  const handleToggleMasterMuteShortcut = useCallback((): void => {
    const nextEnabled = toggleSoundEnabled();
    if (nextEnabled) {
      void bgmPlayer.unlock();
      void soundFxController.play('ui:toggle', { bypassCooldown: true });
    }
  }, []);

  const handleToggleChatPanelShortcut = useCallback((): void => {
    setPanelToggleSignal((sig) => sig + 1);
  }, []);

  const handleToggleCommandPalette = useCallback((): void => {
    void soundFxController.play('ui:click');
    setCommandPaletteOpen((open) => !open);
  }, []);

  const handleFocusAgentShortcut = useCallback((zeroBasedIndex: number): void => {
    officeCanvasRef.current?.focusAgentByPipelineIndex(zeroBasedIndex);
  }, []);

  useRoomShortcuts({
    isCommandPaletteOpen: commandPaletteOpen,
    isControllingAgent: officeSnapshot.isControllingAgent,
    onToggleCommandPalette: handleToggleCommandPalette,
    onToggleChatPanel: isOwner ? handleToggleChatPanelShortcut : undefined,
    onToggleMasterMute: handleToggleMasterMuteShortcut,
    onFocusAgentIndex: handleFocusAgentShortcut,
  });

  const commandPaletteItems = useMemo<readonly CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      // 1. Quick Actions
      ...(isOwner
        ? [
            {
              id: 'action:toggle-panel',
              group: 'Quick Actions',
              label: 'Toggle Chat / Control Panel',
              keywords: 'collapse expand split pane sidebar feed',
              shortcut: 'Ctrl+B',
              onSelect: handleToggleChatPanelShortcut,
            },
          ]
        : []),
      {
        id: 'action:toggle-sound',
        group: 'Quick Actions',
        label: soundPrefs.enabled ? 'Mute All Audio (SFX & BGM)' : 'Enable All Audio (SFX & BGM)',
        keywords: 'sound volume mute unmute audio',
        shortcut: 'M',
        active: soundPrefs.enabled,
        onSelect: handleToggleMasterMuteShortcut,
      },
      {
        id: 'action:toggle-director',
        group: 'Quick Actions',
        label: officeSnapshot.autoDirectorEnabled
          ? 'Disable Auto-Director Camera'
          : 'Enable Auto-Director Camera (Follow Action)',
        keywords: 'camera follow director broadcast track',
        active: officeSnapshot.autoDirectorEnabled,
        onSelect: () => officeCanvasRef.current?.toggleAutoDirector(),
      },
      ...(isOwner
        ? [
            {
              id: 'action:toggle-workflow',
              group: 'Quick Actions',
              label: workflowOverlayOpen
                ? 'Close Workflow Node Editor'
                : 'Open Workflow Node Editor',
              keywords: 'graph nodes edges workflow pipeline',
              active: workflowOverlayOpen,
              onSelect: () => {
                void soundFxController.play('ui:click');
                setWorkflowOverlayOpen((open) => !open);
              },
            },
          ]
        : []),
      {
        id: 'action:open-mailbox',
        group: 'Quick Actions',
        label: isOwner
          ? mailbox.unreadCount > 0
            ? `Open Visitor Mailbox (${mailbox.unreadCount} unread)`
            : 'Open Visitor Mailbox'
          : 'Open Office Mailbox (Leave a Note)',
        keywords: 'mailbox inbox suggestion note feedback message',
        onSelect: handleOpenMailbox,
      },
      {
        id: 'action:reset-camera',
        group: 'Quick Actions',
        label: 'Reset Camera Overview',
        keywords: 'zoom fit view center map reset',
        onSelect: () => officeCanvasRef.current?.resetCameraOverview(),
      },
    ];

    if (isOwner) {
      // 2. Base Themes (Owner only)
      for (const theme of OFFICE_THEMES) {
        items.push({
          id: `theme:${theme.id}`,
          group: 'Base Themes',
          label: `Theme: ${theme.name}`,
          keywords: `base theme skin ${theme.id} ${theme.tagline}`,
          dotColor: theme.previewSwatches[2],
          active: officeSnapshot.activeThemeId === theme.id,
          onSelect: () => officeCanvasRef.current?.setTheme(theme.id),
        });
      }

      // 3. Lighting (Owner only)
      const lightingEntries: readonly { readonly mode: LightingMode; readonly label: string }[] = [
        { mode: 'auto', label: 'Lighting: Auto (Real-time)' },
        { mode: 'day', label: 'Lighting: Day' },
        { mode: 'night', label: 'Lighting: Night' },
      ];
      for (const entry of lightingEntries) {
        items.push({
          id: `lighting:${entry.mode}`,
          group: 'Lighting',
          label: entry.label,
          keywords: `light sun moon day night auto ${entry.mode}`,
          active: officeSnapshot.lightingMode === entry.mode,
          onSelect: () => officeCanvasRef.current?.setLightingMode(entry.mode),
        });
      }

      // 4. Background Music (Owner only — synced to showcase_settings)
      items.push({
        id: 'bgm:toggle',
        group: 'Background Music',
        label: soundPrefs.bgmEnabled
          ? 'Pause Background Music (BGM)'
          : 'Play Background Music (BGM)',
        keywords: 'music bgm audio toggle play pause',
        active: soundPrefs.bgmEnabled,
        onSelect: () => {
          const next = updateSoundPreferences({ bgmEnabled: !soundPrefs.bgmEnabled });
          void updateShowcaseSettings({ bgm_enabled: next.bgmEnabled });
          if (next.enabled && next.bgmEnabled) {
            void bgmPlayer.unlock();
          }
          void soundFxController.play('ui:click');
        },
      });
      for (const track of BGM_TRACK_CATALOG) {
        items.push({
          id: `bgm:${track.id}`,
          group: 'Background Music',
          label: `Music: ${track.title}`,
          keywords: `bgm track music lofi synth ${track.mood}`,
          dotColor: track.accentHex,
          active: soundPrefs.bgmTrackId === track.id,
          onSelect: () => {
            void bgmPlayer.unlock();
            updateSoundPreferences({ bgmTrackId: track.id, bgmEnabled: true });
            void updateShowcaseSettings({ bgm_track_id: track.id, bgm_enabled: true });
            void soundFxController.play('ui:click');
          },
        });
      }
    }

    // 5. Agents (Focus available to everyone; Control restricted to Owner)
    officeSnapshot.orderedAgents.forEach((agent, idx) => {
      const color = agent.sprite_config.color ?? '#38bdf8';
      items.push({
        id: `focus:${agent.id}`,
        group: 'Focus Agent',
        label: `Focus: ${agent.name}`,
        keywords: `agent focus camera inspect ${agent.role_key}`,
        dotColor: color,
        ...(idx < 9 ? { shortcut: String(idx + 1) } : {}),
        onSelect: () => officeCanvasRef.current?.focusAgentById(agent.id),
      });
    });

    if (isOwner) {
      for (const agent of officeSnapshot.orderedAgents) {
        const color = agent.sprite_config.color ?? '#34d399';
        items.push({
          id: `control:${agent.id}`,
          group: 'Control Character',
          label: `Control: ${agent.name}`,
          keywords: `agent control walk wasd play ${agent.role_key}`,
          dotColor: color,
          onSelect: () => officeCanvasRef.current?.startControlAgentById(agent.id),
        });
      }
    }

    return items;
  }, [
    handleOpenMailbox,
    handleToggleChatPanelShortcut,
    handleToggleMasterMuteShortcut,
    isOwner,
    mailbox.unreadCount,
    officeSnapshot.activeThemeId,
    officeSnapshot.autoDirectorEnabled,
    officeSnapshot.lightingMode,
    officeSnapshot.orderedAgents,
    soundPrefs.bgmEnabled,
    soundPrefs.bgmTrackId,
    soundPrefs.enabled,
    updateShowcaseSettings,
    workflowOverlayOpen,
  ]);

  const syncedShowcaseThemeId: OfficeThemeId | undefined =
    isVisitor && showcaseLoaded ? showcaseSettings.base_theme_id : undefined;
  const syncedShowcaseLightingMode: LightingMode | undefined =
    isVisitor && showcaseLoaded
      ? parseShowcaseLightingMode(showcaseSettings.lighting_mode)
      : undefined;

  const officeStageSlot = (
    <OfficeCanvas
      ref={officeCanvasRef}
      key={officeSyncVersion}
      companyId={company?.id}
      companyDomainType={company?.domain_type}
      companySlug={company?.slug ?? slug}
      realtimeStatus={realtimeStatus}
      lastEvent={lastEvent}
      activeProject={selectedProject}
      hydratedActiveAgent={hydratedActiveAgent}
      recentMessages={isVisitor ? [] : projectMessagesResult.messages}
      overlayOpen={isOwner && workflowOverlayOpen}
      agentRefreshToken={agentRefreshToken}
      authReady={authReady}
      isReadOnlyVisitor={!isOwner}
      visitorDisplayName={visitorDisplayName}
      visitorSkinKey={localVisitorSkinKey}
      mailboxUnreadCount={isOwner ? mailbox.unreadCount : 0}
      onlineCount={presence.onlineCount}
      remotePeers={presence.remotePeers}
      syncedThemeId={syncedShowcaseThemeId}
      syncedLightingMode={syncedShowcaseLightingMode}
      onEditAgent={isOwner ? handleEditAgentFromInspector : undefined}
      onSelectSound={handleSelectAgentSound}
      onThemeChange={handleOfficeThemeChange}
      onLightingModeChange={handleOfficeLightingChange}
      onDoorSound={handleOfficeDoorSound}
      onHandoffReceiveSound={handleOfficeHandoffReceiveSound}
      onFootstepSurface={handleOfficeFootstepSurface}
      onInteractSound={handleOfficeInteractSound}
      onWarpSound={handleOfficeWarpSound}
      onRemoteWarpSound={handleRemoteWarpSound}
      onOpenMailbox={handleOpenMailbox}
      onRequestVisitorExit={isVisitor ? handleRequestVisitorExit : undefined}
      onLocalPlayerMove={handleLocalPlayerMove}
      onLocalEmote={handleLocalEmote}
      onStateSnapshot={setOfficeSnapshot}
    />
  );

  const officeStageWithMailbox = (
    <div className="relative h-full w-full overflow-hidden">
      {officeStageSlot}
      {!(isOwner && workflowOverlayOpen) && (
        <GameMailboxButton
          isOwner={isOwner}
          unreadCount={isOwner ? mailbox.unreadCount : 0}
          onClick={handleOpenMailbox}
          className="absolute right-3 top-14 z-20"
        />
      )}
    </div>
  );

  const workflowOverlaySlot = isOwner ? (
    <NodeEditorOverlay
      companyId={company?.id}
      workflowGraph={company?.workflow_graph ?? null}
      poolAgents={poolAgents}
      hasOnlineWorker={availability.hasOnlineWorker}
      onClose={() => setWorkflowOverlayOpen(false)}
      onGraphSaved={handleGraphSaved}
    />
  ) : null;

  const sidePanelSlot = isOwner ? (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 bg-zinc-950/95 px-3 py-2 backdrop-blur">
        <div className="flex items-center gap-1 rounded-lg bg-zinc-900 p-0.5">
          <button
            type="button"
            onClick={() => setSideTab('feed')}
            className={cn(
              'rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
              sideTab === 'feed' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            Feed
          </button>
          <button
            type="button"
            onClick={() => setSideTab('preview')}
            className={cn(
              'rounded-md px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
              sideTab === 'preview'
                ? 'bg-zinc-800 text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-200',
            )}
          >
            Preview
          </button>
        </div>

        <span className="font-mono text-[11px] text-zinc-500">
          {projects.length} {projects.length === 1 ? 'project' : 'projects'}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {sideTab === 'feed' ? (
          <ChatFeedPanel
            companyReady={company !== null}
            companySlug={company?.slug ?? slug}
            hasOnlineWorker={availability.hasOnlineWorker}
            isReadOnlyVisitor={false}
            projects={projects}
            queuePositionMap={queuePositionMap}
            queuedCount={queuedCount}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            agentMap={agentMap}
            projectError={projectError}
            onCreateProject={handleCreateProject}
            onSubmitRevision={handleSubmitRevision}
            onPauseProject={handlePauseProject}
            onResumeProject={handleResumeProject}
            onDeleteProject={handleDeleteProject}
            prefetchedMessages={projectMessagesResult}
          />
        ) : (
          <PreviewPanel project={selectedProject} isReadOnlyVisitor={false} />
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-50">
      <AppTopbar
        companyName={company?.name ?? slug}
        companySlug={slug}
        onBeforeExitRoom={isVisitor ? handleVisitorExitWithWarp : undefined}
        actions={
          isOwner ? (
            <Button
              variant={workflowOverlayOpen ? 'secondary' : 'outline'}
              size="sm"
              className="h-8 px-2.5 text-xs"
              onClick={() => setWorkflowOverlayOpen((open) => !open)}
            >
              <Workflow className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Workflow</span>
            </Button>
          ) : undefined
        }
      />

      {isOwner ? (
        <SplitScreenShell
          stageSlot={officeStageWithMailbox}
          panelSlot={sidePanelSlot}
          overlaySlot={workflowOverlaySlot}
          overlayOpen={workflowOverlayOpen}
          stageLabel="Office"
          panelLabel={sideTab === 'feed' ? 'Feed' : 'Preview'}
          storageKey="poh-company:room-split-pane"
          toggleCollapseSignal={panelToggleSignal}
          onPanelCollapsedChange={handlePanelCollapsedChange}
        />
      ) : (
        <main
          aria-label="Office stage"
          className="relative h-[calc(100dvh-3.5rem)] w-full flex-1 overflow-hidden bg-zinc-950"
        >
          {officeStageWithMailbox}
        </main>
      )}

      <CommandPalette
        open={commandPaletteOpen}
        items={commandPaletteItems}
        onClose={() => setCommandPaletteOpen(false)}
      />

      <MailboxModal
        open={mailboxOpen}
        isOwner={isOwner}
        userEmail={user?.email}
        messages={mailbox.messages}
        unreadCount={mailbox.unreadCount}
        quota={mailbox.quota}
        loading={mailbox.loading}
        error={mailbox.error}
        onClose={() => setMailboxOpen(false)}
        onSendMessage={mailbox.sendMessage}
        onMarkAsRead={mailbox.markAsRead}
        onMarkAllAsRead={mailbox.markAllAsRead}
        onDeleteMessage={mailbox.deleteMessage}
        onSentSound={handleMailboxSentSound}
      />

      {isOwner && (
        <AgentFormDrawer
          open={editingAgent !== null}
          agent={editingAgent}
          localOllamaModels={localOllamaModels}
          onClose={() => setEditingAgent(null)}
          onCreate={handleCreateAgentFromRoom}
          onUpdate={handleUpdateAgentFromRoom}
        />
      )}
    </div>
  );
}
