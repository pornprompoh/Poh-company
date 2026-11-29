import {
  DEFAULT_OFFICE_THEME_ID,
  isRegisteredOfficeThemeId,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';

export const AUDIO_ASSETS_BASE_URL = '/assets/audio';

export type SoundCueKey =
  | 'intro'
  | 'agent:working'
  | 'handoff:send'
  | 'handoff:receive'
  | 'agent:alert'
  | 'task:queued'
  | 'task:done'
  | 'task:failed'
  | 'task:stopped'
  | 'door:open'
  | 'door:close'
  | 'theme:switch'
  | 'footstep:wood'
  | 'footstep:tile'
  | 'interact:buff'
  | 'interact:greet'
  | 'warp:in'
  | 'warp:out'
  | 'mailbox:send'
  | 'ui:click'
  | 'ui:toggle';

export type SoundCueCategory = 'Intro' | 'Agents' | 'Tasks' | 'Environment' | 'UI';

export interface SoundCueCatalogItem {
  readonly key: SoundCueKey;
  readonly label: string;
  readonly category: SoundCueCategory;
  readonly cooldownMs: number;
  readonly isGlobalUi?: boolean;
}

export const SOUND_CUE_CATALOG: readonly SoundCueCatalogItem[] = [
  { key: 'intro', label: 'Startup Intro', category: 'Intro', cooldownMs: 800 },
  { key: 'agent:working', label: 'Working', category: 'Agents', cooldownMs: 260 },
  { key: 'handoff:send', label: 'Send Handoff', category: 'Agents', cooldownMs: 180 },
  { key: 'handoff:receive', label: 'Receive Handoff', category: 'Agents', cooldownMs: 180 },
  { key: 'agent:alert', label: 'Agent Alert', category: 'Agents', cooldownMs: 320 },
  { key: 'task:queued', label: 'Task Queued', category: 'Tasks', cooldownMs: 200 },
  { key: 'task:done', label: 'Task Done', category: 'Tasks', cooldownMs: 500 },
  { key: 'task:failed', label: 'Task Failed', category: 'Tasks', cooldownMs: 400 },
  { key: 'task:stopped', label: 'Task Stopped', category: 'Tasks', cooldownMs: 280 },
  { key: 'door:open', label: 'Door Open', category: 'Environment', cooldownMs: 220 },
  { key: 'door:close', label: 'Door Close', category: 'Environment', cooldownMs: 220 },
  { key: 'theme:switch', label: 'Theme Switch', category: 'Environment', cooldownMs: 220 },
  { key: 'footstep:wood', label: 'Step (Wood)', category: 'Environment', cooldownMs: 180 },
  { key: 'footstep:tile', label: 'Step (Tile)', category: 'Environment', cooldownMs: 180 },
  { key: 'interact:buff', label: 'Interact Buff', category: 'Environment', cooldownMs: 240 },
  { key: 'interact:greet', label: 'Coworker Greet', category: 'Environment', cooldownMs: 220 },
  { key: 'warp:in', label: 'Visitor Warp In', category: 'Environment', cooldownMs: 350 },
  { key: 'warp:out', label: 'Visitor Warp Out', category: 'Environment', cooldownMs: 350 },
  { key: 'mailbox:send', label: 'Mailbox Send', category: 'Environment', cooldownMs: 240 },
  { key: 'ui:click', label: 'Button Click', category: 'UI', cooldownMs: 80, isGlobalUi: true },
  { key: 'ui:toggle', label: 'Toggle Sound', category: 'UI', cooldownMs: 100, isGlobalUi: true },
] as const;

const THEME_RELATIVE_CUE_PATHS: Readonly<
  Record<Exclude<SoundCueKey, 'ui:click' | 'ui:toggle'>, string>
> = {
  intro: 'intro/startup-intro.wav',
  'agent:working': 'agents/agent-working.wav',
  'handoff:send': 'agents/handoff-send.wav',
  'handoff:receive': 'agents/handoff-receive.wav',
  'agent:alert': 'agents/agent-alert.wav',
  'task:queued': 'tasks/task-queued.wav',
  'task:done': 'tasks/task-done.wav',
  'task:failed': 'tasks/task-failed.wav',
  'task:stopped': 'tasks/task-stopped.wav',
  'door:open': 'environment/door-open.wav',
  'door:close': 'environment/door-close.wav',
  'theme:switch': 'environment/theme-switch.wav',
  'footstep:wood': 'environment/footstep-wood.wav',
  'footstep:tile': 'environment/footstep-tile.wav',
  'interact:buff': 'environment/interact-buff.wav',
  'interact:greet': 'environment/interact-greet.wav',
  'warp:in': 'environment/warp-in.wav',
  'warp:out': 'environment/warp-out.wav',
  'mailbox:send': 'environment/mailbox-send.wav',
};

const GLOBAL_UI_CUE_PATHS: Readonly<Record<'ui:click' | 'ui:toggle', string>> = {
  'ui:click': `${AUDIO_ASSETS_BASE_URL}/ui/button-click.wav`,
  'ui:toggle': `${AUDIO_ASSETS_BASE_URL}/ui/toggle-sound.wav`,
};

export interface AudioThemeManifest {
  readonly id: OfficeThemeId;
  readonly name: string;
  readonly style: string;
  readonly sampleRate: number;
  readonly cues: Readonly<Record<string, string>>;
}

export function resolveAudioThemeId(themeId?: OfficeThemeId | null): OfficeThemeId {
  if (typeof themeId === 'string' && isRegisteredOfficeThemeId(themeId)) {
    return themeId;
  }
  return DEFAULT_OFFICE_THEME_ID;
}

export function getAudioManifestUrl(themeId: OfficeThemeId): string {
  const safeTheme = resolveAudioThemeId(themeId);
  return `${AUDIO_ASSETS_BASE_URL}/themes/${encodeURIComponent(safeTheme)}/audio.manifest.json`;
}

export function getAudioAssetUrl(themeId: OfficeThemeId, cueKey: SoundCueKey): string {
  if (cueKey === 'ui:click' || cueKey === 'ui:toggle') {
    return GLOBAL_UI_CUE_PATHS[cueKey];
  }
  const safeTheme = resolveAudioThemeId(themeId);
  const relPath = THEME_RELATIVE_CUE_PATHS[cueKey];
  return `${AUDIO_ASSETS_BASE_URL}/themes/${encodeURIComponent(safeTheme)}/${relPath}`;
}

export function getSoundCueCooldownMs(cueKey: SoundCueKey): number {
  return SOUND_CUE_CATALOG.find((item) => item.key === cueKey)?.cooldownMs ?? 150;
}
