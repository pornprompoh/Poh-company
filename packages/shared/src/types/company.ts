export interface DeskPosition {
  x: number;
  y: number;
}

export interface WorkflowNodeData {
  label?: string;
  agent_id?: string;
  role_key?: string;
  [key: string]: unknown;
}

export interface WorkflowNode {
  id: string;
  type?: string;
  position: DeskPosition;
  data: WorkflowNodeData;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  type?: string;
  label?: string;
  animated?: boolean;
  data?: Record<string, unknown>;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface Company {
  id: string;
  slug: string;
  name: string;
  domain_type: string;
  workflow_graph: WorkflowGraph;
}

export interface CompanyAgent {
  id: string;
  company_id: string;
  agent_id: string;
  desk_position: DeskPosition;
}
