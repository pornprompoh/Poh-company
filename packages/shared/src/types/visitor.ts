export type UserAccessRole = 'owner' | 'visitor';

export type VisitorMailboxCategory = 'suggestion' | 'idea' | 'greeting';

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
