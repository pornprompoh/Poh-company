export type WorkerStatus = 'online' | 'offline';

export interface Worker {
  id: string;
  name: string;
  status: WorkerStatus;
  available_local_models: string[];
  last_heartbeat_at: string;
}

export type AgentRoleKey =
  | 'ceo_manager'
  | 'pm_ba'
  | 'architect'
  | 'ui_designer'
  | 'frontend_dev'
  | 'backend_dev'
  | 'qa_engineer'
  | 'visual_reviewer'
  | 'devops_release';

export type AgentToolKey =
  | 'route_next'
  | 'update_status'
  | 'read_file'
  | 'write_md'
  | 'write_sql'
  | 'write_file'
  | 'run_build'
  | 'run_test'
  | 'process_manager'
  | 'terminal_whitelist'
  | 'playwright_qa'
  | 'upload_webp'
  | 'git_manager'
  | 'github_pr';

export interface AgentSpriteConfig {
  variant?: string;
  color?: string;
  spriteSheetKey?: string;
  scale?: number;
  frameWidth?: number;
  frameHeight?: number;
  animations?: Record<string, string[]>;
}

export interface Agent {
  id: string;
  role_key: AgentRoleKey | (string & {});
  name: string;
  system_prompt: string;
  primary_model: string;
  fallback_model: string;
  allowed_tools: AgentToolKey[];
  sprite_config: AgentSpriteConfig;
}
