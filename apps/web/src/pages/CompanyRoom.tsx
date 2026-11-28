import type {
  Agent,
  Company,
  Project,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from '@poh-company/shared';
import { Workflow } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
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
import { NodeEditorOverlay } from '@/features/node-editor';
import {
  OfficeCanvas,
  type FloorSurfaceKind,
  type OfficeThemeId,
} from '@/features/office-canvas';
import { PreviewPanel } from '@/features/preview-panel';
import { attachSoundFxListener, soundFxController } from '@/features/sound-fx';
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

export function CompanyRoom() {
  const { slug = '' } = useParams();
  const [searchParams] = useSearchParams();
  const requestedProjectId = searchParams.get('project');
  const consumedQueryProjectIdRef = useRef<string | null>(null);
  const { user } = useAuth();

  const [company, setCompany] = useState<Company | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [workflowOverlayOpen, setWorkflowOverlayOpen] = useState(false);
  const [officeSyncVersion, setOfficeSyncVersion] = useState(0);
  const [agentRefreshToken, setAgentRefreshToken] = useState(0);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [sideTab, setSideTab] = useState<'feed' | 'preview'>('feed');

  const { agents: poolAgents, createAgent, updateAgent } = useAgentPool();
  const { workers, availability } = useWorkersRealtime();
  const { status: realtimeStatus, lastEvent } = useCompanyRealtimeBridge(company?.id);
  const projectMessagesResult = useProjectMessages(selectedProjectId);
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
  } = useCompanyProjects(company?.id, user?.email);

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
      const { data } = await supabase
        .from('companies')
        .select('id, slug, name, domain_type, workflow_graph')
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
          workflow_graph: parseWorkflowGraph(data.workflow_graph),
        });
      }
    };

    void loadCompany();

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
  }, [slug]);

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
      }
    },
    [],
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

  const officeStageSlot = (
    <OfficeCanvas
      key={officeSyncVersion}
      companyId={company?.id}
      companyDomainType={company?.domain_type}
      companySlug={company?.slug ?? slug}
      realtimeStatus={realtimeStatus}
      lastEvent={lastEvent}
      activeProject={selectedProject}
      recentMessages={projectMessagesResult.messages}
      overlayOpen={workflowOverlayOpen}
      agentRefreshToken={agentRefreshToken}
      onEditAgent={handleEditAgentFromInspector}
      onSelectSound={handleSelectAgentSound}
      onThemeChange={handleOfficeThemeChange}
      onDoorSound={handleOfficeDoorSound}
      onHandoffReceiveSound={handleOfficeHandoffReceiveSound}
      onFootstepSurface={handleOfficeFootstepSurface}
      onInteractSound={handleOfficeInteractSound}
    />
  );

  const workflowOverlaySlot = (
    <NodeEditorOverlay
      companyId={company?.id}
      workflowGraph={company?.workflow_graph ?? null}
      poolAgents={poolAgents}
      hasOnlineWorker={availability.hasOnlineWorker}
      onClose={() => setWorkflowOverlayOpen(false)}
      onGraphSaved={handleGraphSaved}
    />
  );

  const sidePanelSlot = (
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
          <PreviewPanel project={selectedProject} />
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-50">
      <AppTopbar
        companyName={company?.name ?? slug}
        companySlug={slug}
        actions={
          <Button
            variant={workflowOverlayOpen ? 'secondary' : 'outline'}
            size="sm"
            className="h-8 px-2.5 text-xs"
            onClick={() => setWorkflowOverlayOpen((open) => !open)}
          >
            <Workflow className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Workflow</span>
          </Button>
        }
      />

      <SplitScreenShell
        stageSlot={officeStageSlot}
        panelSlot={sidePanelSlot}
        overlaySlot={workflowOverlaySlot}
        overlayOpen={workflowOverlayOpen}
        stageLabel="Office"
        panelLabel={sideTab === 'feed' ? 'Feed' : 'Preview'}
        storageKey="poh-company:room-split-pane"
        onPanelCollapsedChange={handlePanelCollapsedChange}
      />

      <AgentFormDrawer
        open={editingAgent !== null}
        agent={editingAgent}
        localOllamaModels={localOllamaModels}
        onClose={() => setEditingAgent(null)}
        onCreate={handleCreateAgentFromRoom}
        onUpdate={handleUpdateAgentFromRoom}
      />
    </div>
  );
}
