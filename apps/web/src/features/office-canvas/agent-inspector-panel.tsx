import type { Agent, AgentVisualState, ProjectMessage } from '@poh-company/shared';
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Gamepad2,
  Pencil,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  getCharacterAssetPaths,
  resolveCharacterCandidateKeys,
  type CharacterPoseKey,
} from '@/features/office-canvas/office-theme-registry';
import { cn } from '@/lib/utils';

export interface AgentInspectorPanelProps {
  readonly agent: Agent;
  readonly visualState: AgentVisualState;
  readonly statusText: string | null;
  readonly recentMessages: readonly ProjectMessage[];
  readonly currentIndex: number;
  readonly totalAgents: number;
  readonly isReadOnlyVisitor?: boolean;
  readonly onControl?: (agent: Agent) => void;
  readonly onEdit?: (agent: Agent) => void;
  readonly onClose: () => void;
  readonly onSelectPrev: () => void;
  readonly onSelectNext: () => void;
}

const STATE_LABELS: Readonly<Record<AgentVisualState, string>> = {
  idle: 'Idle',
  working: 'Working',
  alert: 'Alert',
  walk_handoff: 'Handoff',
};

const STATE_PILL_STYLES: Readonly<Record<AgentVisualState, string>> = {
  idle: 'border-zinc-700/80 bg-zinc-900 text-zinc-300',
  working: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  alert: 'border-red-500/40 bg-red-500/15 text-red-300',
  walk_handoff: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
};

function mapVisualStateToPoseKey(state: AgentVisualState): CharacterPoseKey {
  if (state === 'working') return 'working';
  if (state === 'alert') return 'alert';
  if (state === 'walk_handoff') return 'walk';
  return 'idle';
}

function formatMessageTime(isoTimestamp: string): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) {
    return '--:--';
  }
  return new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getAgentInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'AG';
  if (parts.length === 1) return (parts[0] ?? 'AG').slice(0, 2).toUpperCase();
  return `${(parts[0] ?? '')[0] ?? ''}${(parts[1] ?? '')[0] ?? ''}`.toUpperCase();
}

export function AgentInspectorPanel({
  agent,
  visualState,
  statusText,
  recentMessages,
  currentIndex,
  totalAgents,
  isReadOnlyVisitor = false,
  onControl,
  onEdit,
  onClose,
  onSelectPrev,
  onSelectNext,
}: AgentInspectorPanelProps) {
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [avatarCandidateIndex, setAvatarCandidateIndex] = useState(0);

  const poseKey = mapVisualStateToPoseKey(visualState);
  const avatarUrls = useMemo<readonly string[]>(() => {
    const keys = resolveCharacterCandidateKeys(agent);
    return keys.map((key) => getCharacterAssetPaths(key)[poseKey]);
  }, [agent, poseKey]);

  // Reset fallback index & prompt expansion when switching inspected agent
  useEffect(() => {
    setAvatarCandidateIndex(0);
    setPromptExpanded(false);
  }, [agent.id]);

  // Reset fallback index when pose changes
  useEffect(() => {
    setAvatarCandidateIndex(0);
  }, [poseKey]);

  const activeAvatarUrl = avatarUrls[avatarCandidateIndex] ?? null;
  const accentColor = agent.sprite_config.color ?? '#38bdf8';

  const agentActivity = useMemo<readonly ProjectMessage[]>(() => {
    const matched = recentMessages.filter(
      (msg) => msg.sender_agent_id === agent.id || msg.receiver_agent_id === agent.id,
    );
    return matched.slice(-3).reverse();
  }, [agent.id, recentMessages]);

  return (
    <aside
      aria-label={`Agent inspector: ${agent.name}`}
      className="absolute bottom-3 left-3 z-10 flex max-h-[calc(100%-4.5rem)] w-[320px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/92 shadow-2xl backdrop-blur-md"
    >
      {/* Header: Pixel Avatar + Name/Role + Status + Actions */}
      <div className="flex shrink-0 items-start gap-2.5 border-b border-zinc-800/80 px-3.5 py-3">
        <div
          className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-zinc-900/90"
          style={{ borderColor: `${accentColor}66` }}
        >
          {activeAvatarUrl !== null ? (
            <img
              src={activeAvatarUrl}
              alt={agent.name}
              onError={() => setAvatarCandidateIndex((idx) => idx + 1)}
              style={{ imageRendering: 'pixelated' }}
              className="h-10 w-10 object-contain"
              draggable={false}
            />
          ) : (
            <span
              className="font-mono text-xs font-bold"
              style={{ color: accentColor }}
            >
              {getAgentInitials(agent.name)}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-xs font-semibold text-zinc-100">{agent.name}</h3>
            <span
              className={cn(
                'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none',
                STATE_PILL_STYLES[visualState],
              )}
            >
              {STATE_LABELS[visualState]}
            </span>
          </div>
          <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">{agent.role_key}</p>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {!isReadOnlyVisitor && onControl !== undefined && (
            <button
              type="button"
              onClick={() => onControl(agent)}
              title="Control character (WASD / Click floor)"
              aria-label={`Control ${agent.name}`}
              className="mr-0.5 inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 font-mono text-[10px] font-medium text-emerald-300 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20 hover:text-emerald-200 cursor-pointer"
            >
              <Gamepad2 className="h-3 w-3" />
              <span>Control</span>
            </button>
          )}

          {!isReadOnlyVisitor && onEdit !== undefined && (
            <button
              type="button"
              onClick={() => onEdit(agent)}
              title="Edit agent settings"
              aria-label="Edit agent settings"
              className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-emerald-300 cursor-pointer"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            title="Close inspector (Esc)"
            aria-label="Close inspector"
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Inspector Body (scrollbar hidden) */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3 scrollbar-none">
        {/* Live Broadcast Status (Owner-only — hides internal chat summaries from Visitors) */}
        {!isReadOnlyVisitor && statusText !== null && statusText.trim().length > 0 && (
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/75 px-2.5 py-2">
            <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">
              Live Status
            </p>
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-200">
              {statusText}
            </p>
          </div>
        )}

        {/* Recent Activity in Current Project (Owner-only — hidden from Visitors) */}
        {!isReadOnlyVisitor && (
          <div className="space-y-1.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Recent Activity
            </p>
            {agentActivity.length === 0 ? (
              <p className="rounded-lg border border-zinc-800/70 bg-zinc-900/40 px-2.5 py-2 text-[11px] text-zinc-500">
                No activity in this project yet
              </p>
            ) : (
              <div className="space-y-1.5">
                {agentActivity.map((msg) => {
                  const isSender = msg.sender_agent_id === agent.id;
                  return (
                    <div
                      key={msg.id}
                      className="rounded-lg border border-zinc-800/70 bg-zinc-900/55 px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[9px]">
                        <span className={isSender ? 'text-sky-300' : 'text-emerald-300'}>
                          {isSender ? 'Sent' : 'Received'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-zinc-800 px-1 py-0.25 text-zinc-400">
                            {msg.step_status}
                          </span>
                          <span className="text-zinc-500">{formatMessageTime(msg.created_at)}</span>
                        </div>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-zinc-300">
                        {msg.summary_text}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Public Visitor Notice (strictly zero internal models/tools/prompts exposed) */}
        {isReadOnlyVisitor && (
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/60 px-2.5 py-2">
            <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">
              Live Presence
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
              {visualState === 'working'
                ? 'Currently working on an active task in real time.'
                : visualState === 'walk_handoff'
                  ? 'Handing off work to a teammate across the office.'
                  : visualState === 'alert'
                    ? 'Waiting for owner review.'
                    : 'Standing by at their workstation.'}
            </p>
          </div>
        )}

        {/* Model Routing (Owner-only — never fetched or exposed to Visitors) */}
        {!isReadOnlyVisitor && (
          <div className="space-y-1.5">
            <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Model Routing
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="font-mono text-[10px]">
                {agent.primary_model}
              </Badge>
              <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
              <Badge variant="outline" className="font-mono text-[10px]">
                {agent.fallback_model}
              </Badge>
            </div>
          </div>
        )}

        {/* Allowed Tools (Owner-only — never fetched or exposed to Visitors) */}
        {!isReadOnlyVisitor && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Allowed Tools
              </p>
              <span className="font-mono text-[10px] text-zinc-500">
                {agent.allowed_tools.length}
              </span>
            </div>
            {agent.allowed_tools.length === 0 ? (
              <p className="font-mono text-[10px] text-zinc-600">None</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {agent.allowed_tools.map((tool) => (
                  <span
                    key={tool}
                    className="rounded border border-zinc-800 bg-zinc-900/80 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
                  >
                    {tool}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* System Prompt Preview (Owner-only — never exposed to Visitors) */}
        {!isReadOnlyVisitor && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                System Prompt
              </p>
              <button
                type="button"
                onClick={() => setPromptExpanded((prev) => !prev)}
                className="inline-flex items-center gap-0.5 font-mono text-[10px] text-zinc-400 transition-colors hover:text-zinc-100 cursor-pointer"
              >
                <span>{promptExpanded ? 'Collapse' : 'Expand'}</span>
                {promptExpanded ? (
                  <ChevronUp className="h-3 w-3" />
                ) : (
                  <ChevronDown className="h-3 w-3" />
                )}
              </button>
            </div>
            <p
              className={cn(
                'whitespace-pre-wrap rounded-lg border border-zinc-800/70 bg-zinc-900/50 p-2 font-mono text-[10px] leading-relaxed text-zinc-300',
                !promptExpanded && 'line-clamp-3',
              )}
            >
              {agent.system_prompt}
            </p>
          </div>
        )}
      </div>

      {/* Quick Prev / Next Footer Navigation */}
      {totalAgents > 1 && (
        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800/80 bg-zinc-950/80 px-3 py-1.5">
          <button
            type="button"
            onClick={onSelectPrev}
            aria-label="Previous agent"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>Prev</span>
          </button>

          <span className="font-mono text-[10px] tabular-nums text-zinc-500">
            {currentIndex + 1} / {totalAgents}
          </span>

          <button
            type="button"
            onClick={onSelectNext}
            aria-label="Next agent"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100 cursor-pointer"
          >
            <span>Next</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </aside>
  );
}
