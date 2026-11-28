import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { X } from 'lucide-react';
import type { LayoutDirection } from '@/features/node-editor/dagre-layout';
import { cn } from '@/lib/utils';

export interface AgentFlowNodeData extends Record<string, unknown> {
  readonly label: string;
  readonly role_key: string;
  readonly agent_id?: string;
  readonly primary_model?: string;
  readonly fallback_model?: string;
  readonly accent_color?: string;
  readonly direction?: LayoutDirection;
  readonly onRemove?: (nodeId: string) => void;
}

export type AgentFlowNode = Node<AgentFlowNodeData, 'agentNode'>;

export function AgentWorkflowNode({ id, data, selected }: NodeProps<AgentFlowNode>) {
  const direction = data.direction ?? 'LR';
  const targetPosition = direction === 'TB' ? Position.Top : Position.Left;
  const sourcePosition = direction === 'TB' ? Position.Bottom : Position.Right;
  const accentColor = data.accent_color ?? '#71717A';

  return (
    <div
      className={cn(
        'group relative w-[216px] rounded-lg border bg-zinc-900/95 px-3 py-2.5 text-left shadow-md transition-colors',
        selected
          ? 'border-zinc-400 ring-1 ring-zinc-500/60'
          : 'border-zinc-800 hover:border-zinc-700',
      )}
    >
      <Handle
        type="target"
        position={targetPosition}
        className="!h-2.5 !w-2.5 !border-zinc-500 !bg-zinc-950"
      />

      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: accentColor }}
          />
          <span className="truncate text-xs font-medium text-zinc-100">{data.label}</span>
        </div>

        {data.onRemove !== undefined && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              data.onRemove?.(id);
            }}
            aria-label={`Remove ${data.label}`}
            className={cn(
              'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-zinc-500 transition-opacity hover:bg-zinc-800 hover:text-red-300 cursor-pointer',
              selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            )}
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      <p className="mt-1 truncate font-mono text-[10px] text-zinc-500">{data.role_key}</p>

      {(data.primary_model !== undefined || data.fallback_model !== undefined) && (
        <div className="mt-1.5 flex items-center gap-1 truncate font-mono text-[10px] text-zinc-400">
          <span className="truncate rounded bg-zinc-950/90 px-1.5 py-0.5 text-zinc-300">
            {data.primary_model ?? '—'}
          </span>
          {data.fallback_model !== undefined && (
            <span className="truncate text-zinc-500">/ {data.fallback_model}</span>
          )}
        </div>
      )}

      <Handle
        type="source"
        position={sourcePosition}
        className="!h-2.5 !w-2.5 !border-zinc-500 !bg-zinc-950"
      />
    </div>
  );
}
