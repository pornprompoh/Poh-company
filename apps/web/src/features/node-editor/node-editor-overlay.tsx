import '@xyflow/react/dist/style.css';
import type { Agent, WorkflowGraph } from '@poh-company/shared';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type NodeTypes,
} from '@xyflow/react';
import {
  Check,
  CloudOff,
  LayoutGrid,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AgentWorkflowNode } from '@/features/node-editor/agent-workflow-node';
import { isRetryEdgeData } from '@/features/node-editor/dagre-layout';
import { useWorkflowEditor } from '@/features/node-editor/use-workflow-editor';
import { cn } from '@/lib/utils';

export interface NodeEditorOverlayProps {
  readonly companyId: string | undefined;
  readonly workflowGraph: WorkflowGraph | null;
  readonly poolAgents: readonly Agent[];
  readonly hasOnlineWorker?: boolean;
  readonly onClose: () => void;
  readonly onGraphSaved?: (graph: WorkflowGraph) => void;
}

const NODE_TYPES: NodeTypes = {
  agentNode: AgentWorkflowNode,
};

const DISCARD_CONFIRM_MS = 3000;

function NodeEditorCanvas({
  companyId,
  workflowGraph,
  poolAgents,
  hasOnlineWorker = true,
  onClose,
  onGraphSaved,
}: NodeEditorOverlayProps) {
  const { fitView } = useReactFlow();
  const {
    nodes,
    edges,
    dirty,
    saving,
    savedRecently,
    error,
    availablePoolAgents,
    onNodesChange,
    onEdgesChange,
    onConnect,
    addAgentFromPool,
    toggleEdgeKind,
    deleteEdge,
    runAutoLayout,
    saveWorkflow,
    resetChanges,
  } = useWorkflowEditor({
    companyId,
    workflowGraph,
    poolAgents,
    onGraphSaved,
  });

  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const selectedEdge: Edge | null =
    selectedEdgeId !== null ? (edges.find((edge) => edge.id === selectedEdgeId) ?? null) : null;

  useEffect(() => {
    if (!confirmDiscard) {
      return;
    }
    const timer = window.setTimeout(() => {
      setConfirmDiscard(false);
    }, DISCARD_CONFIRM_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [confirmDiscard]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (dirty) {
          setConfirmDiscard(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dirty, onClose]);

  const handleAutoLayout = (): void => {
    runAutoLayout('LR');
    window.requestAnimationFrame(() => {
      void fitView({ padding: 0.2, duration: 240 });
    });
  };

  const handleCloseClick = (): void => {
    if (!dirty) {
      onClose();
      return;
    }
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    resetChanges();
    setConfirmDiscard(false);
    onClose();
  };

  return (
    <div className="flex h-full w-full flex-col bg-zinc-950/95">
      {/* Minimal 4-action Overlay Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950/90 px-3 py-2 backdrop-blur">
        <div className="flex items-center gap-2">
          <Workflow className="h-4 w-4 text-zinc-400" />
          <span className="text-xs font-medium text-zinc-100">Workflow</span>
          <span className="font-mono text-[10px] text-zinc-500">
            {nodes.length} nodes · {edges.length} edges
          </span>
          {!hasOnlineWorker && (
            <span
              className="hidden items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300 sm:inline-flex"
              title="Changes save directly to Supabase Cloud and apply on next Worker run"
            >
              <CloudOff className="h-2.5 w-2.5" />
              <span>Offline Edit · Cloud</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* 1. Add from Pool */}
          <div className="relative inline-flex items-center">
            <Plus className="pointer-events-none absolute left-2 h-3 w-3 text-zinc-400" />
            <select
              aria-label="Add agent from pool"
              value=""
              disabled={availablePoolAgents.length === 0}
              onChange={(event) => {
                const chosen = availablePoolAgents.find((item) => item.id === event.target.value);
                if (chosen !== undefined) {
                  addAgentFromPool(chosen);
                }
              }}
              className="h-7 max-w-[165px] cursor-pointer rounded-md border border-zinc-800 bg-zinc-900 pl-6 pr-2 text-[11px] text-zinc-200 focus:border-zinc-600 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="">
                {availablePoolAgents.length === 0 ? 'All pool added' : 'Add from Pool'}
              </option>
              {availablePoolAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name} ({agent.role_key})
                </option>
              ))}
            </select>
          </div>

          {/* 2. Auto-Layout (Dagre) */}
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-[11px]"
            onClick={handleAutoLayout}
            disabled={nodes.length === 0}
          >
            <LayoutGrid className="h-3 w-3" />
            <span>Auto-Layout</span>
          </Button>

          {/* 3. Save */}
          <Button
            variant={dirty ? 'default' : 'outline'}
            size="sm"
            className="h-7 px-2.5 text-[11px]"
            onClick={() => void saveWorkflow()}
            disabled={saving || companyId === undefined}
          >
            {savedRecently && !dirty ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>Saved</span>
              </>
            ) : (
              <>
                <Save className="h-3 w-3" />
                <span>{saving ? 'Saving...' : 'Save'}</span>
                {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              </>
            )}
          </Button>

          {/* 4. Close */}
          <Button
            variant={confirmDiscard ? 'outline' : 'ghost'}
            size="sm"
            className={cn(
              'h-7 px-2 text-[11px]',
              confirmDiscard
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                : 'text-zinc-400 hover:text-zinc-100',
            )}
            onClick={handleCloseClick}
            aria-label="Close workflow editor"
          >
            <X className="h-3.5 w-3.5" />
            {confirmDiscard && <span>Discard?</span>}
          </Button>
        </div>
      </div>

      {error !== null && (
        <p className="shrink-0 border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
          {error}
        </p>
      )}

      {/* Interactive React Flow Canvas */}
      <div className="relative min-h-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onEdgeClick={(_event, edge) => setSelectedEdgeId(edge.id)}
          onPaneClick={() => setSelectedEdgeId(null)}
          onNodeClick={() => setSelectedEdgeId(null)}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          deleteKeyCode={['Backspace', 'Delete']}
          proOptions={{ hideAttribution: true }}
          className="dark bg-zinc-950"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#27272a" />
          <Controls
            showInteractive={false}
            className="!border-zinc-800 !bg-zinc-900/90 [&>button]:!border-zinc-800 [&>button]:!bg-zinc-900 [&>button]:!text-zinc-300 [&>button:hover]:!bg-zinc-800"
          />
        </ReactFlow>

        {/* Contextual Edge Pill (only visible when an edge is selected) */}
        {selectedEdge !== null && (
          <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/95 px-2.5 py-1.5 shadow-lg backdrop-blur">
            <span className="font-mono text-[10px] text-zinc-400">
              {selectedEdge.source} → {selectedEdge.target}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-6 px-2 font-mono text-[10px]"
              onClick={() => toggleEdgeKind(selectedEdge.id)}
            >
              <RefreshCw className="h-3 w-3" />
              <span>{isRetryEdgeData(selectedEdge.data) ? 'Set Normal' : 'Set Retry'}</span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-zinc-400 hover:text-red-300"
              onClick={() => {
                deleteEdge(selectedEdge.id);
                setSelectedEdgeId(null);
              }}
              aria-label="Delete selected edge"
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function NodeEditorOverlay(props: NodeEditorOverlayProps) {
  return (
    <ReactFlowProvider>
      <NodeEditorCanvas {...props} />
    </ReactFlowProvider>
  );
}
