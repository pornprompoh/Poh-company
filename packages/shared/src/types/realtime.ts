export type AgentVisualState = 'idle' | 'working' | 'alert' | 'walk_handoff';

export type ClientEventType =
  | 'agent:idle'
  | 'agent:working'
  | 'agent:alert'
  | 'agent:handoff'
  | 'task:done';

export const STATE_REQUEST_EVENT = 'state:request' as const;

export type StateRequestEventType = typeof STATE_REQUEST_EVENT;

export type CompanyRealtimeEventType = ClientEventType | StateRequestEventType;

export interface StateRequestPayload {
  company_id: string;
  requester_id: string;
  timestamp: string;
}

export interface AgentRealtimeBroadcastPayload {
  company_id: string;
  project_id: string;
  agent_id: string;
  target_agent_id?: string;
  event: ClientEventType;
  message?: string;
  timestamp: string;
}

export type WorkerControlCommand = 'pause' | 'resume';

export interface WorkerControlEvent {
  company_id: string;
  project_id: string;
  worker_id?: string;
  command: WorkerControlCommand;
  requested_by?: string;
  timestamp: string;
}
