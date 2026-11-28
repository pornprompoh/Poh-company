import type { Agent, AgentVisualState, Project, ProjectMessage } from '@poh-company/shared';
import type { OfficeAgentEntity } from '@/features/office-canvas/use-company-agents';
import { cn } from '@/lib/utils';

export const PIPELINE_ROLE_ORDER: readonly string[] = [
  'ceo_manager',
  'pm_ba',
  'architect',
  'ui_designer',
  'frontend_dev',
  'backend_dev',
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
];

export function sortEntitiesByPipelineOrder(
  entities: readonly OfficeAgentEntity[],
): readonly OfficeAgentEntity[] {
  return [...entities].sort((a, b) => {
    const idxA = PIPELINE_ROLE_ORDER.indexOf(a.agent.role_key);
    const idxB = PIPELINE_ROLE_ORDER.indexOf(b.agent.role_key);
    const rankA = idxA === -1 ? 999 : idxA;
    const rankB = idxB === -1 ? 999 : idxB;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    return a.agent.name.localeCompare(b.agent.name);
  });
}

type StepDotStatus = 'done' | 'active' | 'alert' | 'pending';

export interface PipelineProgressBarProps {
  readonly orderedAgents: readonly Agent[];
  readonly activeProject: Project | null;
  readonly recentMessages: readonly ProjectMessage[];
  readonly agentVisualStates: Readonly<Record<string, AgentVisualState>>;
  readonly inline?: boolean;
  readonly compact?: boolean;
  readonly onFocusAgent: (agentId: string) => void;
}

const DOT_STYLES: Readonly<Record<StepDotStatus, string>> = {
  done: 'bg-emerald-400 ring-1 ring-emerald-400/40',
  active: 'bg-sky-400 ring-2 ring-sky-400/50 animate-pulse',
  alert: 'bg-amber-400 ring-2 ring-red-500/60 animate-pulse',
  pending: 'bg-zinc-700 hover:bg-zinc-500',
};

/**
 * Slim top-center pipeline telemetry strip showing 1 clickable dot per pipeline role
 * plus concise step status (`5/9 · Frontend Dev` or `9/9 · Done`).
 */
export function PipelineProgressBar({
  orderedAgents,
  activeProject,
  recentMessages,
  agentVisualStates,
  inline = false,
  compact = false,
  onFocusAgent,
}: PipelineProgressBarProps) {
  if (orderedAgents.length === 0 || activeProject === null) {
    return null;
  }

  const total = orderedAgents.length;
  const projectDone = activeProject.status === 'done';

  // Identify agents who have already sent a completed message in this project
  const completedAgentIds = new Set<string>();
  let latestMessageAgentId: string | null = null;
  for (const msg of recentMessages) {
    if (msg.sender_agent_id !== null) {
      completedAgentIds.add(msg.sender_agent_id);
      latestMessageAgentId = msg.sender_agent_id;
    }
  }

  // Determine live active/alert indices
  let activeIndex = -1;
  let alertIndex = -1;
  orderedAgents.forEach((agent, idx) => {
    const visual = agentVisualStates[agent.id] ?? 'idle';
    if (visual === 'alert') {
      alertIndex = idx;
    } else if (visual === 'working' || visual === 'walk_handoff') {
      activeIndex = idx;
    }
  });

  // Fallback latest completed index from messages
  let highestCompletedIndex = -1;
  orderedAgents.forEach((agent, idx) => {
    if (completedAgentIds.has(agent.id)) {
      highestCompletedIndex = idx;
    }
  });

  const stepStatuses: StepDotStatus[] = orderedAgents.map((agent, idx) => {
    if (projectDone) {
      return 'done';
    }
    const visual = agentVisualStates[agent.id] ?? 'idle';
    if (visual === 'alert') {
      return 'alert';
    }
    if (visual === 'working' || visual === 'walk_handoff') {
      return 'active';
    }
    if (completedAgentIds.has(agent.id)) {
      return 'done';
    }
    if (activeIndex > idx) {
      return 'done';
    }
    return 'pending';
  });

  let summaryText = `0/${total} · ${activeProject.status}`;
  if (projectDone) {
    summaryText = `${total}/${total} · Done`;
  } else if (alertIndex >= 0) {
    const alertAgent = orderedAgents[alertIndex];
    summaryText = `${alertIndex + 1}/${total} · ${alertAgent?.name ?? 'Alert'}`;
  } else if (activeIndex >= 0) {
    const activeAgent = orderedAgents[activeIndex];
    summaryText = `${activeIndex + 1}/${total} · ${activeAgent?.name ?? 'Working'}`;
  } else if (highestCompletedIndex >= 0) {
    const latestAgent =
      (latestMessageAgentId !== null
        ? orderedAgents.find((a) => a.id === latestMessageAgentId)
        : null) ?? orderedAgents[highestCompletedIndex];
    summaryText = `${highestCompletedIndex + 1}/${total} · ${latestAgent?.name ?? activeProject.status}`;
  }

  const compactCountText = projectDone
    ? `${total}/${total}`
    : alertIndex >= 0
      ? `${alertIndex + 1}/${total}`
      : activeIndex >= 0
        ? `${activeIndex + 1}/${total}`
        : highestCompletedIndex >= 0
          ? `${highestCompletedIndex + 1}/${total}`
          : `0/${total}`;

  return (
    <div
      aria-label="Project pipeline progress"
      className={cn(
        'flex h-7 items-center rounded-full border border-zinc-800/85 bg-zinc-950/85 shadow-lg backdrop-blur',
        compact ? 'gap-2 px-2.5' : 'gap-2.5 px-3',
        !inline && 'absolute left-1/2 top-3 z-10 -translate-x-1/2',
      )}
    >
      <div className="flex items-center">
        {orderedAgents.map((agent, idx) => {
          const status = stepStatuses[idx] ?? 'pending';
          return (
            <div key={agent.id} className="flex items-center">
              {idx > 0 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-px transition-colors',
                    compact ? 'w-1' : 'w-1.5',
                    status === 'done' || status === 'active'
                      ? 'bg-emerald-500/45'
                      : 'bg-zinc-800',
                  )}
                />
              )}
              <button
                type="button"
                onClick={() => onFocusAgent(agent.id)}
                title={`${idx + 1}. ${agent.name} (${status}) — Click to focus`}
                aria-label={`Focus ${agent.name} (step ${idx + 1} of ${total}, ${status})`}
                className={cn(
                  'flex items-center justify-center rounded-full transition-transform hover:scale-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400 cursor-pointer',
                  compact ? 'h-3.5 w-3.5' : 'h-4 w-4',
                )}
              >
                <span
                  className={cn(
                    'rounded-full transition-colors',
                    compact ? 'h-1.5 w-1.5' : 'h-2 w-2',
                    DOT_STYLES[status],
                  )}
                />
              </button>
            </div>
          );
        })}
      </div>

      <span aria-hidden="true" className="h-3 w-px bg-zinc-800" />

      <span
        className={cn(
          'truncate font-mono text-[10px] font-medium text-zinc-300',
          compact ? 'max-w-[40px]' : 'max-w-[130px]',
        )}
        title={summaryText}
      >
        {compact ? compactCountText : summaryText}
      </span>
    </div>
  );
}
