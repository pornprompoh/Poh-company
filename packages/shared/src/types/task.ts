export type ProjectStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed';

export type ProjectGithubRepoMode = 'auto_create' | 'single_repo';

export interface Project {
  id: string;
  company_id: string;
  worker_id: string | null;
  slug: string;
  title: string;
  prompt: string;
  status: ProjectStatus;
  current_node_id: string | null;
  retry_count: number;
  branch_name: string | null;
  pr_url: string | null;
  local_port: number | null;
  github_repo_mode?: ProjectGithubRepoMode | null;
  github_target_repo?: string | null;
}

export interface ProjectMessage {
  id: string;
  project_id: string;
  sender_agent_id: string | null;
  receiver_agent_id: string | null;
  summary_text: string;
  step_status: string;
  created_at: string;
}

export type ScreenshotViewport = 1440 | 390;

export interface ProjectScreenshot {
  id: string;
  project_id: string;
  viewport: ScreenshotViewport;
  storage_path: string;
  created_at: string;
  expires_at: string;
}
