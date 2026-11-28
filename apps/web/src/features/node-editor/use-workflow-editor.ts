import {
  LOOP_GUARDRAILS,
  type Agent,
  type CompanyAgent,
  type DeskPosition,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from '@poh-company/shared';
import {
  addEdge,
  MarkerType,
  type Connection,
  type Edge,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';
import type { AgentFlowNode } from '@/features/node-editor/agent-workflow-node';
import {
  applyDagreLayout,
  findNextAvailableDeskPosition,
  isRetryEdgeData,
  type LayoutDirection,
} from '@/features/node-editor/dagre-layout';

export interface UseWorkflowEditorOptions {
  readonly companyId: string | undefined;
  readonly workflowGraph: WorkflowGraph | null;
  readonly poolAgents: readonly Agent[];
  readonly onGraphSaved?: (graph: WorkflowGraph) => void;
}

export interface UseWorkflowEditorResult {
  readonly nodes: AgentFlowNode[];
  readonly edges: Edge[];
  readonly direction: LayoutDirection;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly savedRecently: boolean;
  readonly error: string | null;
  readonly availablePoolAgents: readonly Agent[];
  readonly onNodesChange: OnNodesChange<AgentFlowNode>;
  readonly onEdgesChange: OnEdgesChange<Edge>;
  readonly onConnect: (connection: Connection) => void;
  readonly addAgentFromPool: (agent: Agent) => void;
  readonly removeNode: (nodeId: string) => void;
  readonly toggleEdgeKind: (edgeId: string) => void;
  readonly deleteEdge: (edgeId: string) => void;
  readonly runAutoLayout: (nextDirection?: LayoutDirection) => void;
  readonly saveWorkflow: () => Promise<boolean>;
  readonly resetChanges: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDeskPosition(value: unknown): DeskPosition {
  if (!isRecord(value)) {
    return { x: 2, y: 1 };
  }
  const x = typeof value.x === 'number' && Number.isFinite(value.x) ? value.x : 2;
  const y = typeof value.y === 'number' && Number.isFinite(value.y) ? value.y : 1;
  return { x, y };
}

function parseCompanyAgentRow(row: unknown): CompanyAgent | null {
  if (!isRecord(row)) {
    return null;
  }
  const { id, company_id, agent_id, desk_position } = row;
  if (typeof id !== 'string' || typeof company_id !== 'string' || typeof agent_id !== 'string') {
    return null;
  }
  return {
    id,
    company_id,
    agent_id,
    desk_position: parseDeskPosition(desk_position),
  };
}

function buildEdgeVisuals(edge: WorkflowEdge): Edge {
  const retry = isRetryEdgeData(edge.data);
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...(edge.sourceHandle !== undefined ? { sourceHandle: edge.sourceHandle } : {}),
    ...(edge.targetHandle !== undefined ? { targetHandle: edge.targetHandle } : {}),
    type: edge.type ?? 'smoothstep',
    animated: retry ? false : (edge.animated ?? true),
    ...(edge.label !== undefined ? { label: edge.label } : {}),
    ...(edge.data !== undefined ? { data: edge.data } : {}),
    style: retry
      ? { stroke: '#f59e0b', strokeWidth: 1.5, strokeDasharray: '5 4' }
      : { stroke: '#71717a', strokeWidth: 1.5 },
    labelStyle: { fill: retry ? '#fcd34d' : '#a1a1aa', fontSize: 10, fontFamily: 'monospace' },
    labelBgStyle: { fill: '#09090b', fillOpacity: 0.9 },
    labelBgPadding: [4, 2] as [number, number],
    markerEnd: {
      type: MarkerType.ArrowClosed,
      color: retry ? '#f59e0b' : '#71717a',
      width: 14,
      height: 14,
    },
  };
}

function buildFlowNodes(
  graph: WorkflowGraph,
  poolAgents: readonly Agent[],
  direction: LayoutDirection,
  onRemove: (nodeId: string) => void,
): AgentFlowNode[] {
  const agentById = new Map<string, Agent>(poolAgents.map((agent) => [agent.id, agent]));
  const agentByRole = new Map<string, Agent>(poolAgents.map((agent) => [agent.role_key, agent]));

  return graph.nodes.map((node) => {
    const roleKey =
      typeof node.data.role_key === 'string' && node.data.role_key.length > 0
        ? node.data.role_key
        : node.id;

    const matchedAgent =
      (typeof node.data.agent_id === 'string' ? agentById.get(node.data.agent_id) : undefined) ??
      agentByRole.get(roleKey);

    return {
      id: node.id,
      type: 'agentNode',
      position: {
        x: Number.isFinite(node.position.x) ? node.position.x : 0,
        y: Number.isFinite(node.position.y) ? node.position.y : 0,
      },
      data: {
        label: matchedAgent?.name ?? node.data.label ?? roleKey,
        role_key: roleKey,
        ...(matchedAgent !== undefined
          ? {
              agent_id: matchedAgent.id,
              primary_model: matchedAgent.primary_model,
              fallback_model: matchedAgent.fallback_model,
              accent_color: matchedAgent.sprite_config.color ?? '#71717A',
            }
          : typeof node.data.agent_id === 'string'
            ? { agent_id: node.data.agent_id }
            : {}),
        direction,
        onRemove,
      },
    };
  });
}

function serializeWorkflowGraph(nodes: readonly AgentFlowNode[], edges: readonly Edge[]): WorkflowGraph {
  const serializedNodes: WorkflowNode[] = nodes.map((node) => ({
    id: node.id,
    type: 'agentNode',
    position: {
      x: Math.round(node.position.x),
      y: Math.round(node.position.y),
    },
    data: {
      label: node.data.label,
      role_key: node.data.role_key,
      ...(typeof node.data.agent_id === 'string' ? { agent_id: node.data.agent_id } : {}),
    },
  }));

  const serializedEdges: WorkflowEdge[] = edges.map((edge) => {
    const retry = isRetryEdgeData(edge.data);
    const labelText = typeof edge.label === 'string' && edge.label.length > 0 ? edge.label : undefined;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle !== undefined && edge.sourceHandle !== null
        ? { sourceHandle: edge.sourceHandle }
        : {}),
      ...(edge.targetHandle !== undefined && edge.targetHandle !== null
        ? { targetHandle: edge.targetHandle }
        : {}),
      ...(labelText !== undefined ? { label: labelText } : {}),
      ...(retry
        ? {
            data: {
              kind: 'retry',
              max_retries:
                isRecord(edge.data) && typeof edge.data.max_retries === 'number'
                  ? edge.data.max_retries
                  : LOOP_GUARDRAILS.defaultMaxRetries,
            },
          }
        : { animated: true }),
    };
  });

  return {
    nodes: serializedNodes,
    edges: serializedEdges,
  };
}

export function useWorkflowEditor({
  companyId,
  workflowGraph,
  poolAgents,
  onGraphSaved,
}: UseWorkflowEditorOptions): UseWorkflowEditorResult {
  const [nodes, setNodes] = useState<AgentFlowNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [companyAgents, setCompanyAgents] = useState<CompanyAgent[]>([]);
  const [direction, setDirection] = useState<LayoutDirection>('LR');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedRecently, setSavedRecently] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const removeNode = useCallback((nodeId: string): void => {
    setNodes((prev) => prev.filter((node) => node.id !== nodeId));
    setEdges((prev) => prev.filter((edge) => edge.source !== nodeId && edge.target !== nodeId));
    setDirty(true);
  }, []);

  // Load existing company_agents rows so desk positions are preserved on save
  const loadCompanyAgentRows = useCallback(async (targetCompanyId: string): Promise<void> => {
    const supabase = getSupabaseClient();
    const { data, error: queryError } = await supabase
      .from('company_agents')
      .select('id, company_id, agent_id, desk_position')
      .eq('company_id', targetCompanyId);

    if (queryError) {
      setError(queryError.message);
      return;
    }

    const parsed = (data ?? [])
      .map((row: unknown) => parseCompanyAgentRow(row))
      .filter((item): item is CompanyAgent => item !== null);
    setCompanyAgents(parsed);
  }, []);

  useEffect(() => {
    if (companyId === undefined) {
      setCompanyAgents([]);
      return;
    }
    void loadCompanyAgentRows(companyId);
  }, [companyId, loadCompanyAgentRows]);

  // Hydrate React Flow graph from company.workflow_graph when clean
  useEffect(() => {
    if (workflowGraph === null || dirty) {
      return;
    }
    setNodes(buildFlowNodes(workflowGraph, poolAgents, direction, removeNode));
    setEdges(workflowGraph.edges.map((edge) => buildEdgeVisuals(edge)));
  }, [direction, dirty, poolAgents, removeNode, workflowGraph]);

  useEffect(() => {
    if (!savedRecently) {
      return;
    }
    const timer = window.setTimeout(() => {
      setSavedRecently(false);
    }, 2500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [savedRecently]);

  const onNodesChange: OnNodesChange<AgentFlowNode> = useCallback((changes): void => {
    setNodes((prev) => changes.applyTo(prev));
    const mutating = changes
      .toArray()
      .some((change) => change.type === 'position' || change.type === 'remove' || change.type === 'add');
    if (mutating) {
      setDirty(true);
    }
  }, []);

  const onEdgesChange: OnEdgesChange<Edge> = useCallback((changes): void => {
    setEdges((prev) => changes.applyTo(prev));
    const mutating = changes
      .toArray()
      .some((change) => change.type === 'remove' || change.type === 'add');
    if (mutating) {
      setDirty(true);
    }
  }, []);

  const onConnect = useCallback((connection: Connection): void => {
    if (connection.source === null || connection.target === null) {
      return;
    }
    if (connection.source === connection.target) {
      return;
    }

    setEdges((prev) => {
      const duplicate = prev.some(
        (edge) =>
          edge.source === connection.source &&
          edge.target === connection.target &&
          !isRetryEdgeData(edge.data),
      );
      if (duplicate) {
        return prev;
      }

      const newEdge = buildEdgeVisuals({
        id: `e-${connection.source}-${connection.target}-${Date.now().toString(36).slice(-4)}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        animated: true,
      });
      return addEdge(newEdge, prev);
    });
    setDirty(true);
  }, []);

  const addAgentFromPool = useCallback(
    (agent: Agent): void => {
      setNodes((prev) => {
        const alreadyPresent = prev.some(
          (node) => node.data.agent_id === agent.id || node.data.role_key === agent.role_key,
        );
        if (alreadyPresent) {
          return prev;
        }

        const maxX = prev.reduce((acc, node) => Math.max(acc, node.position.x), 80);
        const avgY =
          prev.length > 0
            ? Math.round(prev.reduce((acc, node) => acc + node.position.y, 0) / prev.length)
            : 200;

        const nodeId = prev.some((node) => node.id === agent.role_key)
          ? `${agent.role_key}_${Date.now().toString(36).slice(-4)}`
          : agent.role_key;

        const nextNode: AgentFlowNode = {
          id: nodeId,
          type: 'agentNode',
          position: { x: prev.length === 0 ? 80 : maxX + 260, y: avgY },
          data: {
            label: agent.name,
            role_key: agent.role_key,
            agent_id: agent.id,
            primary_model: agent.primary_model,
            fallback_model: agent.fallback_model,
            accent_color: agent.sprite_config.color ?? '#71717A',
            direction,
            onRemove: removeNode,
          },
        };

        return [...prev, nextNode];
      });
      setDirty(true);
    },
    [direction, removeNode],
  );

  const toggleEdgeKind = useCallback((edgeId: string): void => {
    setEdges((prev) =>
      prev.map((edge) => {
        if (edge.id !== edgeId) {
          return edge;
        }
        const currentlyRetry = isRetryEdgeData(edge.data);
        return buildEdgeVisuals(
          currentlyRetry
            ? {
                id: edge.id,
                source: edge.source,
                target: edge.target,
                animated: true,
              }
            : {
                id: edge.id,
                source: edge.source,
                target: edge.target,
                label: `Retry Fix (max ${LOOP_GUARDRAILS.defaultMaxRetries}-${LOOP_GUARDRAILS.maxRetriesCeiling} retries)`,
                data: { kind: 'retry', max_retries: LOOP_GUARDRAILS.defaultMaxRetries },
              },
        );
      }),
    );
    setDirty(true);
  }, []);

  const deleteEdge = useCallback((edgeId: string): void => {
    setEdges((prev) => prev.filter((edge) => edge.id !== edgeId));
    setDirty(true);
  }, []);

  const runAutoLayout = useCallback(
    (nextDirection?: LayoutDirection): void => {
      const targetDirection = nextDirection ?? direction;
      setDirection(targetDirection);
      setNodes((prev) => {
        const updatedDirection = prev.map((node) => ({
          ...node,
          data: {
            ...node.data,
            direction: targetDirection,
          },
        }));
        return applyDagreLayout(updatedDirection, edges, targetDirection);
      });
      setDirty(true);
    },
    [direction, edges],
  );

  const saveWorkflow = useCallback(async (): Promise<boolean> => {
    if (companyId === undefined) {
      return false;
    }

    setSaving(true);
    setError(null);

    try {
      const serialized = serializeWorkflowGraph(nodes, edges);
      const supabase = getSupabaseClient();

      // 1. Persist companies.workflow_graph
      const { error: companyError } = await supabase
        .from('companies')
        .update({ workflow_graph: serialized })
        .eq('id', companyId);

      if (companyError) {
        setError(companyError.message);
        return false;
      }

      // 2. Sync company_agents (add new desks with non-overlapping coordinates, remove deleted agents)
      const agentByRole = new Map<string, Agent>(poolAgents.map((agent) => [agent.role_key, agent]));
      const desiredAgentIds = new Set<string>();

      for (const node of serialized.nodes) {
        if (typeof node.data.agent_id === 'string' && node.data.agent_id.length > 0) {
          desiredAgentIds.add(node.data.agent_id);
        } else if (typeof node.data.role_key === 'string') {
          const matched = agentByRole.get(node.data.role_key);
          if (matched !== undefined) {
            desiredAgentIds.add(matched.id);
          }
        }
      }

      const existingByAgentId = new Map<string, CompanyAgent>(
        companyAgents.map((row) => [row.agent_id, row]),
      );

      const removedAgentIds = companyAgents
        .filter((row) => !desiredAgentIds.has(row.agent_id))
        .map((row) => row.agent_id);

      if (removedAgentIds.length > 0) {
        const { error: deleteError } = await supabase
          .from('company_agents')
          .delete()
          .eq('company_id', companyId)
          .in('agent_id', removedAgentIds);

        if (deleteError) {
          setError(deleteError.message);
          return false;
        }
      }

      const remainingPositions: DeskPosition[] = companyAgents
        .filter((row) => desiredAgentIds.has(row.agent_id))
        .map((row) => row.desk_position);

      const toInsert: {
        readonly company_id: string;
        readonly agent_id: string;
        readonly desk_position: DeskPosition;
      }[] = [];

      for (const agentId of desiredAgentIds) {
        if (!existingByAgentId.has(agentId)) {
          const nextDesk = findNextAvailableDeskPosition(remainingPositions);
          remainingPositions.push(nextDesk);
          toInsert.push({
            company_id: companyId,
            agent_id: agentId,
            desk_position: nextDesk,
          });
        }
      }

      if (toInsert.length > 0) {
        const { error: insertError } = await supabase
          .from('company_agents')
          .upsert(toInsert, { onConflict: 'company_id,agent_id' });

        if (insertError) {
          setError(insertError.message);
          return false;
        }
      }

      await loadCompanyAgentRows(companyId);
      setDirty(false);
      setSavedRecently(true);
      onGraphSaved?.(serialized);
      return true;
    } finally {
      setSaving(false);
    }
  }, [companyAgents, companyId, edges, loadCompanyAgentRows, nodes, onGraphSaved, poolAgents]);

  const resetChanges = useCallback((): void => {
    if (workflowGraph === null) {
      return;
    }
    setNodes(buildFlowNodes(workflowGraph, poolAgents, direction, removeNode));
    setEdges(workflowGraph.edges.map((edge) => buildEdgeVisuals(edge)));
    setDirty(false);
    setError(null);
  }, [direction, poolAgents, removeNode, workflowGraph]);

  const availablePoolAgents = useMemo<Agent[]>(() => {
    const activeIds = new Set<string>();
    const activeRoles = new Set<string>();
    for (const node of nodes) {
      if (typeof node.data.agent_id === 'string') {
        activeIds.add(node.data.agent_id);
      }
      activeRoles.add(node.data.role_key);
    }
    return poolAgents.filter(
      (agent) => !activeIds.has(agent.id) && !activeRoles.has(agent.role_key),
    );
  }, [nodes, poolAgents]);

  return {
    nodes,
    edges,
    direction,
    dirty,
    saving,
    savedRecently,
    error,
    availablePoolAgents,
    onNodesChange,
    onEdgesChange,
    onConnect,
    addAgentFromPool,
    removeNode,
    toggleEdgeKind,
    deleteEdge,
    runAutoLayout,
    saveWorkflow,
    resetChanges,
  };
}
