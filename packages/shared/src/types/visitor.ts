import type { AgentRoleKey, AgentSpriteConfig } from './agent.js';
import type { DeskPosition } from './company.js';

export type UserAccessRole = 'owner' | 'visitor';

export type VisitorMailboxCategory = 'suggestion' | 'idea' | 'greeting';

export interface PublicCompanySummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly domain_type: string;
  readonly updated_at: string;
  readonly agent_count: number;
  readonly agent_accent_colors: readonly string[];
}

export interface PublicOfficeAgent {
  readonly id: string;
  readonly company_agent_id: string;
  readonly name: string;
  readonly role_key: AgentRoleKey | (string & {});
  readonly sprite_config: AgentSpriteConfig;
  readonly desk_position: DeskPosition;
  readonly position_order: number;
}

export interface VisitorMailboxQuota {
  readonly daily_limit: number;
  readonly used_last_24h: number;
  readonly remaining: number;
  readonly next_available_at: string | null;
}

export interface OfficeShowcaseSettings {
  readonly id: 'default';
  readonly base_theme_id: string;
  readonly lighting_mode: string;
  readonly bgm_track_id: string;
  readonly bgm_enabled: boolean;
  readonly intro_enabled: boolean;
  readonly updated_at: string;
}

export interface VisitorMailboxMessage {
  readonly id: string;
  readonly company_id: string;
  readonly sender_user_id: string;
  readonly sender_name: string;
  readonly sender_email: string | null;
  readonly category: VisitorMailboxCategory;
  readonly message: string;
  readonly is_read: boolean;
  readonly created_at: string;
}
