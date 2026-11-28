import type { Agent, ProjectMessage } from '@poh-company/shared';
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ChatMessageItemProps {
  readonly message: ProjectMessage;
  readonly agentMap: ReadonlyMap<string, Agent>;
}

function getAgentColor(agent: Agent | undefined): string {
  const raw = agent?.sprite_config.color;
  return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#71717a';
}

function getStepStatusClasses(status: string): string {
  const lower = status.toLowerCase();
  if (lower === 'completed' || lower === 'done' || lower === 'pass') {
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400';
  }
  if (lower === 'paused' || lower === 'retry' || lower === 'warning') {
    return 'border-amber-500/30 bg-amber-500/10 text-amber-400';
  }
  if (lower === 'failed' || lower === 'alert' || lower === 'error') {
    return 'border-red-500/30 bg-red-500/10 text-red-400';
  }
  return 'border-zinc-700/80 bg-zinc-800/70 text-zinc-400';
}

function formatMessageTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return '';
  }
  return new Date(parsed).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function ChatMessageItem({ message, agentMap }: ChatMessageItemProps) {
  const sender =
    message.sender_agent_id !== null ? agentMap.get(message.sender_agent_id) : undefined;
  const receiver =
    message.receiver_agent_id !== null ? agentMap.get(message.receiver_agent_id) : undefined;

  const senderLabel = sender?.name ?? (message.sender_agent_id !== null ? message.sender_agent_id.slice(0, 8) : 'System');
  const receiverLabel =
    receiver?.name ??
    (message.receiver_agent_id !== null ? message.receiver_agent_id.slice(0, 8) : null);

  return (
    <article className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3">
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-zinc-200">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: getAgentColor(sender) }}
          />
          <span className="truncate">{senderLabel}</span>

          {receiverLabel !== null && (
            <>
              <ArrowRight className="h-3 w-3 shrink-0 text-zinc-500" />
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: getAgentColor(receiver) }}
              />
              <span className="truncate text-zinc-300">{receiverLabel}</span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 font-mono text-[10px] leading-none',
              getStepStatusClasses(message.step_status),
            )}
          >
            {message.step_status}
          </span>
          <span className="font-mono text-[10px] text-zinc-500">
            {formatMessageTime(message.created_at)}
          </span>
        </div>
      </header>

      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-300">
        {message.summary_text}
      </p>
    </article>
  );
}
