import { Graph, layout } from '@dagrejs/dagre';
import type { DeskPosition } from '@poh-company/shared';

export const WORKFLOW_NODE_WIDTH = 216;
export const WORKFLOW_NODE_HEIGHT = 84;

export type LayoutDirection = 'LR' | 'TB';

export interface LayoutableNode {
  readonly id: string;
  readonly position: DeskPosition;
}

export interface LayoutableEdge {
  readonly source: string;
  readonly target: string;
  readonly data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isRetryEdgeData(data: unknown): boolean {
  return isRecord(data) && data.kind === 'retry';
}

export function applyDagreLayout<
  TNode extends LayoutableNode,
  TEdge extends LayoutableEdge,
>(
  nodes: readonly TNode[],
  edges: readonly TEdge[],
  direction: LayoutDirection = 'LR',
): TNode[] {
  if (nodes.length === 0) {
    return [];
  }

  const graph = new Graph({ multigraph: false, compound: false });
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({
    rankdir: direction,
    nodesep: 48,
    ranksep: 72,
    marginx: 32,
    marginy: 32,
  });

  const nodeIds = new Set<string>();
  for (const node of nodes) {
    nodeIds.add(node.id);
    graph.setNode(node.id, {
      width: WORKFLOW_NODE_WIDTH,
      height: WORKFLOW_NODE_HEIGHT,
    });
  }

  // Feed only forward edges into Dagre so retry back-edges do not invert rank order
  for (const edge of edges) {
    if (isRetryEdgeData(edge.data)) {
      continue;
    }
    if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target) || edge.source === edge.target) {
      continue;
    }
    graph.setEdge(edge.source, edge.target);
  }

  layout(graph);

  return nodes.map((node) => {
    const laidOut = graph.node(node.id);
    if (laidOut === undefined) {
      return node;
    }

    return {
      ...node,
      position: {
        x: Math.round(laidOut.x - WORKFLOW_NODE_WIDTH / 2),
        y: Math.round(laidOut.y - WORKFLOW_NODE_HEIGHT / 2),
      },
    };
  });
}

/**
 * Finds the next unoccupied isometric desk coordinate following the 2-tile
 * non-overlapping spacing pattern used by seeded desks:
 * columns x = 2, 4, 6, 8 and rows y = 1, 3, 5, 7, ...
 */
export function findNextAvailableDeskPosition(
  existingPositions: readonly DeskPosition[],
): DeskPosition {
  const occupied = new Set<string>(
    existingPositions.map((pos) => `${Math.round(pos.x)}:${Math.round(pos.y)}`),
  );

  const columns = [2, 4, 6, 8];
  for (let rowIndex = 0; rowIndex < 50; rowIndex += 1) {
    const y = 1 + rowIndex * 2;
    for (const x of columns) {
      if (!occupied.has(`${x}:${y}`)) {
        return { x, y };
      }
    }
  }

  return { x: 2, y: 1 + existingPositions.length * 2 };
}
