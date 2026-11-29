import { Database, Music, Play, ShieldCheck, User, Volume2, VolumeX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppTopbar } from '@/components/layout/app-topbar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabaseEnvStatus } from '@/core/supabase-client';
import { AgentPoolPanel } from '@/features/agent-pool';
import { useAuth } from '@/features/auth/use-auth';
import {
  DEFAULT_OFFICE_THEME_ID,
  OFFICE_THEMES,
  getStoredCompanyThemeId,
  type OfficeThemeId,
} from '@/features/office-canvas';
import { useShowcaseSettings } from '@/features/showcase';
import {
  BGM_TRACK_CATALOG,
  SOUND_CUE_CATALOG,
  bgmPlayer,
  getBgmTrackMeta,
  soundFxController,
  updateSoundPreferences,
  useBgmPlaybackState,
  useSoundPreferences,
  type BgmTrackId,
  type SoundCueCategory,
  type SoundCueKey,
} from '@/features/sound-fx';
import { useWorkersRealtime } from '@/features/workers/use-workers-realtime';
import { cn } from '@/lib/utils';

const SOUNDBOARD_CATEGORIES: readonly SoundCueCategory[] = [
  'Intro',
  'Agents',
  'Tasks',
  'Environment',
  'UI',
];

function extractSupabaseHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function Settings() {
  const { user } = useAuth();
  const { updateShowcaseSettings } = useShowcaseSettings();
  const { workers } = useWorkersRealtime();
  const soundPrefs = useSoundPreferences();
  const bgmPlayback = useBgmPlaybackState();
  const [previewThemeId, setPreviewThemeId] = useState<OfficeThemeId>(
    () => getStoredCompanyThemeId('software-house') ?? DEFAULT_OFFICE_THEME_ID,
  );
  const [lastPlayedCue, setLastPlayedCue] = useState<SoundCueKey | null>(null);
  const selectedBgmTrack = getBgmTrackMeta(soundPrefs.bgmTrackId);

  const localOllamaModels = useMemo<string[]>(() => {
    const models = new Set<string>();
    for (const worker of workers) {
      for (const model of worker.available_local_models) {
        if (model.trim().length > 0) {
          models.add(model.trim());
        }
      }
    }
    return Array.from(models);
  }, [workers]);

  const handleToggleMasterSound = (): void => {
    const next = updateSoundPreferences({ enabled: !soundPrefs.enabled });
    if (next.enabled) {
      void bgmPlayer.unlock();
      void soundFxController.play('ui:toggle', { bypassCooldown: true });
    }
  };

  const handleToggleIntroSound = (): void => {
    const next = updateSoundPreferences({ introEnabled: !soundPrefs.introEnabled });
    void updateShowcaseSettings({ intro_enabled: next.introEnabled });
    if (soundPrefs.enabled) {
      void soundFxController.play('ui:click', { bypassCooldown: true });
    }
  };

  const handleToggleBgm = (): void => {
    const next = updateSoundPreferences({ bgmEnabled: !soundPrefs.bgmEnabled });
    void updateShowcaseSettings({ bgm_enabled: next.bgmEnabled });
    if (next.enabled && next.bgmEnabled) {
      void bgmPlayer.unlock();
    }
    if (next.enabled) {
      void soundFxController.play('ui:click', { bypassCooldown: true });
    }
  };

  const handleSelectBgmTrack = (trackId: BgmTrackId): void => {
    void bgmPlayer.unlock();
    updateSoundPreferences({ bgmTrackId: trackId });
    void updateShowcaseSettings({ bgm_track_id: trackId });
    if (soundPrefs.enabled) {
      void soundFxController.play('ui:click', { bypassCooldown: true });
    }
  };

  const bgmStatusLabel = !soundPrefs.enabled
    ? 'Muted'
    : !soundPrefs.bgmEnabled
      ? 'Paused'
      : bgmPlayback.status === 'playing'
        ? `Playing · ${selectedBgmTrack.title}`
        : bgmPlayback.status === 'loading'
          ? `Loading · ${selectedBgmTrack.title}`
          : `Ready · ${selectedBgmTrack.title}`;

  const isBgmActivePlaying =
    soundPrefs.enabled && soundPrefs.bgmEnabled && bgmPlayback.status === 'playing';

  const handlePreviewCue = (cue: SoundCueKey): void => {
    setLastPlayedCue(cue);
    void soundFxController.play(cue, {
      themeOverride: previewThemeId,
      bypassCooldown: true,
      forceWhenMuted: true,
    });
  };

  return (
    <div className="flex min-h-dvh flex-col bg-zinc-950 text-zinc-50">
      <AppTopbar />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 overflow-y-auto px-6 py-8 scrollbar-none">
        <div className="grid gap-4 md:grid-cols-3">
          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-zinc-400" />
                <CardTitle>Owner</CardTitle>
              </div>
              <Badge variant="online">
                <ShieldCheck className="h-3 w-3" />
                <span>Verified</span>
              </Badge>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Email</span>
                <span className="truncate font-mono text-zinc-100">{user?.email ?? '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Provider</span>
                <span className="font-mono text-zinc-100">Google OAuth</span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-zinc-400" />
                <CardTitle>Supabase</CardTitle>
              </div>
              <Badge variant="online">Connected</Badge>
            </CardHeader>
            <CardContent className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Endpoint</span>
                <span className="truncate font-mono text-zinc-100">
                  {extractSupabaseHost(supabaseEnvStatus.supabaseUrl)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-500">Access</span>
                <span className="font-mono text-zinc-100">Anon Key + Owner RLS</span>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-zinc-900/60">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <div className="flex items-center gap-2">
                {soundPrefs.enabled ? (
                  <Volume2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <VolumeX className="h-4 w-4 text-zinc-500" />
                )}
                <CardTitle>Sound FX</CardTitle>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-3 text-xs"
                onClick={handleToggleMasterSound}
              >
                {soundPrefs.enabled ? 'Enabled' : 'Muted'}
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Startup Intro</span>
                <button
                  type="button"
                  onClick={handleToggleIntroSound}
                  className={cn(
                    'rounded-md border px-2 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                    soundPrefs.introEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-500',
                  )}
                >
                  {soundPrefs.introEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="shrink-0 text-zinc-400">Volume</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(soundPrefs.volume * 100)}
                  onChange={(event) =>
                    updateSoundPreferences({ volume: Number(event.target.value) / 100 })
                  }
                  aria-label="Master sound volume"
                  className="h-1.5 w-full accent-emerald-400 cursor-pointer"
                />
                <span className="w-8 shrink-0 text-right font-mono text-[11px] text-zinc-300">
                  {Math.round(soundPrefs.volume * 100)}%
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Background Music (BGM) */}
        <Card className="bg-zinc-900/60">
          <CardHeader className="flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <Music
                className={cn(
                  'h-4 w-4 shrink-0',
                  isBgmActivePlaying ? 'text-emerald-400' : 'text-zinc-500',
                )}
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>Background Music (BGM)</CardTitle>
                  <Badge variant={isBgmActivePlaying ? 'online' : 'secondary'}>
                    {bgmStatusLabel}
                  </Badge>
                </div>
                {!soundPrefs.enabled && (
                  <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                    Master sound is muted
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex w-44 items-center gap-2 text-xs">
                <span className="shrink-0 text-zinc-400">BGM</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(soundPrefs.bgmVolume * 100)}
                  onChange={(event) =>
                    updateSoundPreferences({ bgmVolume: Number(event.target.value) / 100 })
                  }
                  aria-label="Background music volume"
                  className="h-1.5 w-full accent-emerald-400 cursor-pointer"
                />
                <span className="w-8 shrink-0 text-right font-mono text-[11px] text-zinc-300">
                  {Math.round(soundPrefs.bgmVolume * 100)}%
                </span>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-3 text-xs"
                onClick={handleToggleBgm}
              >
                {soundPrefs.bgmEnabled ? 'BGM ON' : 'BGM OFF'}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {BGM_TRACK_CATALOG.map((track) => {
              const isSelected = track.id === soundPrefs.bgmTrackId;
              const isTrackPlaying = isSelected && isBgmActivePlaying;

              return (
                <button
                  key={track.id}
                  type="button"
                  onClick={() => handleSelectBgmTrack(track.id)}
                  aria-pressed={isSelected}
                  className={cn(
                    'flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer',
                    isSelected
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-zinc-50'
                      : 'border-zinc-800/80 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900/70 hover:text-zinc-100',
                  )}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: track.accentHex }}
                      />
                      <span className="truncate text-xs font-medium">{track.title}</span>
                    </div>
                    <p className="truncate text-[11px] text-zinc-400">{track.mood}</p>
                    <p className="font-mono text-[10px] text-zinc-500">
                      {track.bpm} BPM · {Math.round(track.durationSec)}s loop
                    </p>
                  </div>

                  <span
                    className={cn(
                      'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border',
                      isTrackPlaying
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : isSelected
                          ? 'border-zinc-700 bg-zinc-900 text-zinc-200'
                          : 'border-zinc-800 bg-zinc-900/80 text-zinc-500',
                    )}
                  >
                    {isTrackPlaying ? (
                      <Volume2 className="h-3.5 w-3.5" />
                    ) : (
                      <Music className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>
              );
            })}
          </CardContent>
        </Card>

        {/* Multi-Theme Audio Soundboard */}
        <Card className="bg-zinc-900/60">
          <CardHeader className="flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Multi-Theme Audio Soundboard</CardTitle>
              <p className="mt-1 font-mono text-[11px] text-zinc-500">
                Preview procedural 16-bit WAV audio cues across all 3 office base themes
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/80 p-1">
              {OFFICE_THEMES.map((theme) => {
                const isActive = theme.id === previewThemeId;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => {
                      setPreviewThemeId(theme.id);
                      void soundFxController.play('theme:switch', {
                        themeOverride: theme.id,
                        bypassCooldown: true,
                        forceWhenMuted: true,
                      });
                    }}
                    className={cn(
                      'flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                      isActive
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200',
                    )}
                  >
                    <span
                      className="h-2 w-2 rounded-[2px]"
                      style={{ backgroundColor: theme.previewSwatches[2] }}
                    />
                    <span>{theme.name}</span>
                  </button>
                );
              })}
            </div>
          </CardHeader>

          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {SOUNDBOARD_CATEGORIES.map((category) => {
              const items = SOUND_CUE_CATALOG.filter((cue) => cue.category === category);
              return (
                <div
                  key={category}
                  className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5"
                >
                  <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    {category}
                  </p>
                  <div className="flex flex-col gap-1">
                    {items.map((cue) => (
                      <button
                        key={cue.key}
                        type="button"
                        onClick={() => handlePreviewCue(cue.key)}
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer',
                          lastPlayedCue === cue.key
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                            : 'border-zinc-800/80 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700 hover:text-zinc-50',
                        )}
                      >
                        <span className="truncate">{cue.label}</span>
                        <Play className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <AgentPoolPanel localOllamaModels={localOllamaModels} />
      </main>
    </div>
  );
}
