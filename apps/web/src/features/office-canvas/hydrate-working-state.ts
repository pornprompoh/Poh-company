import type { Agent, Project, ProjectMessage, WorkflowGraph } from '@poh-company/shared';

export interface HydratedAgentState {
  readonly agentId: string;
  readonly projectId: string;
  readonly statusText: string;
}

export interface DeriveActiveWorkingAgentInput {
  readonly projects: readonly Project[];
  readonly activeProjectId: string | null;
  readonly messages: readonly ProjectMessage[];
  readonly agents: readonly Agent[];
  readonly workflowGraph: WorkflowGraph | null;
}

function isRetryEdge(data: Record<string, unknown> | undefined): boolean {
  return data !== undefined && data.kind === 'retry';
}

function resolveAgentFromIdentifier(
  identifier: string | null | undefined,
  agentById: ReadonlyMap<string, Agent>,
  agentByRoleKey: ReadonlyMap<string, Agent>,
): Agent | null {
  if (identifier === null || identifier === undefined || identifier.trim().length === 0) {
    return null;
  }
  return agentById.get(identifier) ?? agentByRoleKey.get(identifier) ?? null;
}

function resolveAgentForNodeId(
  nodeId: string | null | undefined,
  workflowGraph: WorkflowGraph | null,
  agentById: ReadonlyMap<string, Agent>,
  agentByRoleKey: ReadonlyMap<string, Agent>,
): string | null {
  if (nodeId === null || nodeId === undefined || nodeId.trim().length === 0) {
    return null;
  }

  const node = workflowGraph?.nodes.find((item) => item.id === nodeId);
  const candidates = [node?.data.agent_id, node?.data.role_key, nodeId];

  if (agentById.size > 0) {
    for (const candidate of candidates) {
      const matched = resolveAgentFromIdentifier(candidate, agentById, agentByRoleKey);
      if (matched !== null) {
        return matched.id;
      }
    }
    return null;
  }

  // Fallback when agents list is still loading: OfficeScene resolves sprites by either id or role_key
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  return null;
}

function resolveEntryAgentId(
  workflowGraph: WorkflowGraph | null,
  agentById: ReadonlyMap<string, Agent>,
  agentByRoleKey: ReadonlyMap<string, Agent>,
): string | null {
  if (workflowGraph !== null && workflowGraph.nodes.length > 0) {
    const ceoNode = workflowGraph.nodes.find(
      (node) => node.id === 'ceo_manager' || node.data.role_key === 'ceo_manager',
    );
    if (ceoNode !== undefined) {
      const resolved = resolveAgentForNodeId(ceoNode.id, workflowGraph, agentById, agentByRoleKey);
      if (resolved !== null) {
        return resolved;
      }
    }

    const inDegree = new Map<string, number>();
    for (const node of workflowGraph.nodes) {
      inDegree.set(node.id, 0);
    }
    for (const edge of workflowGraph.edges) {
      if (isRetryEdge(edge.data)) {
        continue;
      }
      if (inDegree.has(edge.target)) {
        inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
      }
    }

    const entryNode =
      workflowGraph.nodes.find((node) => (inDegree.get(node.id) ?? 0) === 0) ??
      workflowGraph.nodes[0];
    if (entryNode !== undefined) {
      const resolved = resolveAgentForNodeId(
        entryNode.id,
        workflowGraph,
        agentById,
        agentByRoleKey,
      );
      if (resolved !== null) {
        return resolved;
      }
    }
  }

  const ceoAgent = agentByRoleKey.get('ceo_manager');
  return ceoAgent?.id ?? null;
}

function findLatestProjectMessage(
  messages: readonly ProjectMessage[],
  projectId: string,
): ProjectMessage | null {
  let latest: ProjectMessage | null = null;
  let latestTime = -Infinity;

  for (const msg of messages) {
    if (msg.project_id !== projectId) {
      continue;
    }
    const parsedTime = Date.parse(msg.created_at);
    const comparableTime = Number.isFinite(parsedTime) ? parsedTime : 0;
    if (latest === null || comparableTime >= latestTime) {
      latest = msg;
      latestTime = comparableTime;
    }
  }

  return latest;
}

/**
 * Pure client-side fallback hydrator (Layer 2 — 0ms before Realtime `state:request` reply arrives):
 * Derives which agent should immediately display as `working` ONLY when a project in this company
 * currently has `status === 'running'`. Never fabricates working state for `done`, `paused`,
 * `failed`, or `queued` projects, and never exposes private chat text.
 */
export function deriveActiveWorkingAgent(
  input: DeriveActiveWorkingAgentInput,
): HydratedAgentState | null {
  const { projects, activeProjectId, messages, agents, workflowGraph } = input;

  const selectedProject =
    activeProjectId !== null
      ? (projects.find((project) => project.id === activeProjectId) ?? null)
      : null;

  const runningProject =
    selectedProject !== null && selectedProject.status === 'running'
      ? selectedProject
      : (projects.find((project) => project.status === 'running') ?? null);

  if (runningProject === null) {
    return null;
  }

  const agentById = new Map<string, Agent>();
  const agentByRoleKey = new Map<string, Agent>();
  for (const agent of agents) {
    agentById.set(agent.id, agent);
    agentByRoleKey.set(agent.role_key, agent);
  }

  // 1. Primary ground-truth DB pointer: `projects.current_node_id` updated by Worker before every step
  const fromCurrentNode = resolveAgentForNodeId(
    runningProject.current_node_id,
    workflowGraph,
    agentById,
    agentByRoleKey,
  );
  if (fromCurrentNode !== null) {
    return {
      agentId: fromCurrentNode,
      projectId: runningProject.id,
      statusText: 'Working on task...',
    };
  }

  // 2. Secondary fallback: latest project message handoff target / sender (Owner feed)
  const latestMessage = findLatestProjectMessage(messages, runningProject.id);
  if (latestMessage !== null) {
    const receiverMatch = resolveAgentFromIdentifier(
      latestMessage.receiver_agent_id,
      agentById,
      agentByRoleKey,
    );
    if (receiverMatch !== null) {
      return {
        agentId: receiverMatch.id,
        projectId: runningProject.id,
        statusText: 'Working on task...',
      };
    }

    const senderMatch = resolveAgentFromIdentifier(
      latestMessage.sender_agent_id,
      agentById,
      agentByRoleKey,
    );
    if (senderMatch !== null) {
      return {
        agentId: senderMatch.id,
        projectId: runningProject.id,
        statusText: 'Working on task...',
      };
    }
  }

  // 3. Initial step fallback: workflow entry node (or CEO Manager)
  const entryAgentId = resolveEntryAgentId(workflowGraph, agentById, agentByRoleKey);
  if (entryAgentId !== null) {
    return {
      agentId: entryAgentId,
      projectId: runningProject.id,
      statusText: 'Working on task...',
    };
  }

  return null;
}
