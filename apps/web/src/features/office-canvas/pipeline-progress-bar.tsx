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
  readonly placement?: 'top' | 'second-row';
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
  placement = 'top',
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

  return (
    <div
      aria-label="Project pipeline progress"
      className={cn(
        'absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-zinc-800/85 bg-zinc-950/82 px-3 py-1.5 shadow-lg backdrop-blur',
        placement === 'second-row' ? 'top-12' : 'top-3',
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
                    'h-px w-2 transition-colors',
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
                className="flex h-4 w-4 items-center justify-center rounded-full transition-transform hover:scale-125 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-400 cursor-pointer"
              >
                <span className={cn('h-2 w-2 rounded-full transition-colors', DOT_STYLES[status])} />
              </button>
            </div>
          );
        })}
      </div>

      <span aria-hidden="true" className="h-3 w-px bg-zinc-800" />

      <span className="max-w-[140px] truncate font-mono text-[10px] font-medium text-zinc-300">
        {summaryText}
      </span>
    </div>
  );
}
