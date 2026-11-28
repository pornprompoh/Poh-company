import type { AgentRealtimeBroadcastPayload, AgentVisualState } from '@poh-company/shared';
import { Minus, Plus, Radio, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { RealtimeBridgeStatus } from '@/core/company-realtime-bridge';
import { clientEventBus } from '@/core/event-bus';
import { OfficeScene, type SelectedAgentInfo } from '@/features/office-canvas/office-scene';
import { resolveCompanyThemeId } from '@/features/office-canvas/office-theme-registry';
import { useCompanyAgents } from '@/features/office-canvas/use-company-agents';
import { cn } from '@/lib/utils';

export interface OfficeCanvasProps {
  readonly companyId: string | undefined;
  readonly companyDomainType?: string | null;
  readonly companySlug?: string | null;
  readonly realtimeStatus: RealtimeBridgeStatus;
  readonly lastEvent: AgentRealtimeBroadcastPayload | null;
}

function getVisualStateBadgeVariant(
  state: AgentVisualState,
): 'online' | 'stale' | 'secondary' | 'outline' {
  if (state === 'working' || state === 'walk_handoff') {
    return 'online';
  }
  if (state === 'alert') {
    return 'stale';
  }
  return 'outline';
}

export function OfficeCanvas({
  companyId,
  companyDomainType,
  companySlug,
  realtimeStatus,
  lastEvent,
}: OfficeCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<OfficeScene | null>(null);

  const resolvedThemeId = resolveCompanyThemeId({
    domain_type: companyDomainType,
    slug: companySlug,
  });
  const { entities, loading, error } = useCompanyAgents(companyId);
  const [selectedAgent, setSelectedAgent] = useState<SelectedAgentInfo | null>(null);

  // Mount & cleanly destroy PixiJS OfficeScene
  useEffect(() => {
    const hostElement = hostRef.current;
    if (hostElement === null) {
      return;
    }

    const scene = new OfficeScene({
      hostElement,
      eventBus: clientEventBus,
      themeId: resolvedThemeId,
      onAgentSelect: (info) => {
        setSelectedAgent(info);
      },
    });
    sceneRef.current = scene;
    void scene.init();

    return () => {
      scene.destroy();
      if (sceneRef.current === scene) {
        sceneRef.current = null;
      }
    };
  }, []);

  // Sync company theme id when switching companies (future Multi-Theme support)
  useEffect(() => {
    sceneRef.current?.setTheme(resolvedThemeId);
  }, [resolvedThemeId]);

  // Push latest company agents + desk positions into PixiJS scene
  useEffect(() => {
    sceneRef.current?.setEntities(entities);
  }, [entities]);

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

  return (
    <div className="relative h-full w-full overflow-hidden bg-zinc-950 select-none">
      {/* PixiJS WebGL / Canvas Mount Host */}
      <div ref={hostRef} className="h-full w-full overflow-hidden" />

      {/* Minimal Top-Left Live Realtime Status Pill */}
      <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-2">
        <div className="flex items-center gap-1.5 rounded-full border border-zinc-800/90 bg-zinc-900/80 px-2.5 py-1 text-[11px] text-zinc-300 backdrop-blur">
          <Radio
            className={cn(
              'h-3 w-3',
              realtimeStatus === 'connected'
                ? 'text-emerald-400'
                : realtimeStatus === 'connecting'
                  ? 'text-amber-400 animate-pulse'
                  : 'text-zinc-500',
            )}
          />
          <span className="font-mono">{realtimeStatus}</span>
          <span className="text-zinc-600">·</span>
          <span className="font-mono text-zinc-400">{entities.length}</span>
        </div>

        {lastEvent !== null && (
          <div className="hidden max-w-xs items-center gap-1.5 truncate rounded-full border border-zinc-800/90 bg-zinc-900/80 px-2.5 py-1 font-mono text-[11px] text-zinc-300 backdrop-blur sm:flex">
            <span className="text-emerald-400">{lastEvent.event}</span>
          </div>
        )}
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

      {/* Minimal Floating Inspector Badge (Bottom-Left) when an Agent is Clicked */}
      {selectedAgent !== null && (
        <div className="absolute bottom-3 left-3 z-10 w-64 rounded-xl border border-zinc-800/90 bg-zinc-900/90 p-3.5 backdrop-blur">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-medium text-zinc-100">
                {selectedAgent.agent.name}
              </p>
              <p className="truncate font-mono text-[10px] text-zinc-500">
                {selectedAgent.agent.role_key}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedAgent(null)}
              className="rounded p-0.5 text-zinc-500 transition-colors hover:text-zinc-200 cursor-pointer"
              aria-label="Close inspector"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <Badge variant={getVisualStateBadgeVariant(selectedAgent.state)} className="font-mono text-[10px]">
              {selectedAgent.state}
            </Badge>
            <span className="truncate font-mono text-[10px] text-zinc-400">
              {selectedAgent.agent.primary_model} → {selectedAgent.agent.fallback_model}
            </span>
          </div>

          {selectedAgent.lastMessage !== null && (
            <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-zinc-300">
              {selectedAgent.lastMessage}
            </p>
          )}
        </div>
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
          onClick={() => sceneRef.current?.resetView()}
          aria-label="Reset view"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
