import type { OfficeShowcaseSettings } from '@poh-company/shared';
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getSupabaseClient } from '@/core/supabase-client';
import { useAuth } from '@/features/auth/use-auth';

export type ShowcaseSettingsPatch = Partial<
  Pick<
    OfficeShowcaseSettings,
    'base_theme_id' | 'lighting_mode' | 'bgm_track_id' | 'bgm_enabled' | 'intro_enabled'
  >
>;

export interface ShowcaseSettingsContextValue {
  readonly settings: OfficeShowcaseSettings;
  readonly loaded: boolean;
  readonly updateShowcaseSettings: (patch: ShowcaseSettingsPatch) => Promise<void>;
}

const DEFAULT_SHOWCASE_SETTINGS: OfficeShowcaseSettings = {
  id: 'default',
  base_theme_id: 'software-house',
  lighting_mode: 'auto',
  bgm_track_id: 'studio-focus',
  bgm_enabled: true,
  intro_enabled: true,
  updated_at: new Date(0).toISOString(),
};

const SHOWCASE_SELECT_COLUMNS =
  'id, base_theme_id, lighting_mode, bgm_track_id, bgm_enabled, intro_enabled, updated_at';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseShowcaseRow(row: unknown): OfficeShowcaseSettings | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    base_theme_id,
    lighting_mode,
    bgm_track_id,
    bgm_enabled,
    intro_enabled,
    updated_at,
  } = row;

  return {
    id: 'default',
    base_theme_id:
      typeof base_theme_id === 'string' && base_theme_id.trim().length > 0
        ? base_theme_id
        : DEFAULT_SHOWCASE_SETTINGS.base_theme_id,
    lighting_mode:
      typeof lighting_mode === 'string' && lighting_mode.trim().length > 0
        ? lighting_mode
        : DEFAULT_SHOWCASE_SETTINGS.lighting_mode,
    bgm_track_id:
      typeof bgm_track_id === 'string' && bgm_track_id.trim().length > 0
        ? bgm_track_id
        : DEFAULT_SHOWCASE_SETTINGS.bgm_track_id,
    bgm_enabled:
      typeof bgm_enabled === 'boolean' ? bgm_enabled : DEFAULT_SHOWCASE_SETTINGS.bgm_enabled,
    intro_enabled:
      typeof intro_enabled === 'boolean' ? intro_enabled : DEFAULT_SHOWCASE_SETTINGS.intro_enabled,
    updated_at:
      typeof updated_at === 'string' && updated_at.trim().length > 0
        ? updated_at
        : new Date().toISOString(),
  };
}

const ShowcaseSettingsContext = createContext<ShowcaseSettingsContextValue | null>(null);

export interface ShowcaseSettingsProviderProps {
  readonly children: ReactNode;
}

/**
 * Loads and subscribes via Supabase Realtime to `public.office_showcase_settings`.
 * Owner changes persist to DB and live-sync across all connected Visitors.
 */
export function ShowcaseSettingsProvider({ children }: ShowcaseSettingsProviderProps) {
  const { isOwner } = useAuth();
  const instanceId = useId();
  const [settings, setSettings] = useState<OfficeShowcaseSettings>(DEFAULT_SHOWCASE_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const settingsRef = useRef<OfficeShowcaseSettings>(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const supabase = getSupabaseClient();
    let active = true;

    const loadInitial = async (): Promise<void> => {
      const { data, error } = await supabase
        .from('office_showcase_settings')
        .select(SHOWCASE_SELECT_COLUMNS)
        .eq('id', 'default')
        .maybeSingle();

      if (!active) {
        return;
      }

      if (!error && data !== null) {
        const parsed = parseShowcaseRow(data);
        if (parsed !== null) {
          setSettings(parsed);
        }
      }
      setLoaded(true);
    };

    void loadInitial();

    const channel = supabase
      .channel(`office-showcase-settings-${instanceId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'office_showcase_settings',
          filter: 'id=eq.default',
        },
        (payload) => {
          if (!active || payload.eventType === 'DELETE') {
            return;
          }
          const parsed = parseShowcaseRow(payload.new);
          if (parsed !== null) {
            setSettings(parsed);
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [instanceId]);

  const updateShowcaseSettings = useCallback(
    async (patch: ShowcaseSettingsPatch): Promise<void> => {
      if (!isOwner) {
        return;
      }

      const current = settingsRef.current;
      const next: OfficeShowcaseSettings = {
        id: 'default',
        base_theme_id: patch.base_theme_id ?? current.base_theme_id,
        lighting_mode: patch.lighting_mode ?? current.lighting_mode,
        bgm_track_id: patch.bgm_track_id ?? current.bgm_track_id,
        bgm_enabled: patch.bgm_enabled ?? current.bgm_enabled,
        intro_enabled: patch.intro_enabled ?? current.intro_enabled,
        updated_at: new Date().toISOString(),
      };

      if (
        next.base_theme_id === current.base_theme_id &&
        next.lighting_mode === current.lighting_mode &&
        next.bgm_track_id === current.bgm_track_id &&
        next.bgm_enabled === current.bgm_enabled &&
        next.intro_enabled === current.intro_enabled
      ) {
        return;
      }

      setSettings(next);

      const supabase = getSupabaseClient();
      const { error } = await supabase
        .from('office_showcase_settings')
        .upsert(next, { onConflict: 'id' });

      if (error) {
        console.warn(`[showcase] Unable to persist office_showcase_settings: ${error.message}`);
      }
    },
    [isOwner],
  );

  const value = useMemo<ShowcaseSettingsContextValue>(
    () => ({
      settings,
      loaded,
      updateShowcaseSettings,
    }),
    [settings, loaded, updateShowcaseSettings],
  );

  return createElement(ShowcaseSettingsContext.Provider, { value }, children);
}

export function useShowcaseSettings(): ShowcaseSettingsContextValue {
  const ctx = useContext(ShowcaseSettingsContext);
  if (ctx === null) {
    throw new Error('useShowcaseSettings must be used inside ShowcaseSettingsProvider.');
  }
  return ctx;
}
