import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthGuard } from '@/features/auth/auth-guard';
import { OwnerOnlyGuard } from '@/features/auth/owner-only-guard';
import { useAuth } from '@/features/auth/use-auth';
import { ShowcaseSettingsProvider, useShowcaseSettings } from '@/features/showcase';
import {
  resolveAudioThemeId,
  resolveBgmTrackId,
  soundFxController,
  updateSoundPreferences,
  useBackgroundMusic,
  useWebIntroAudio,
} from '@/features/sound-fx';
import { CompanyRoom } from '@/pages/CompanyRoom';
import { Dashboard } from '@/pages/Dashboard';
import { Settings } from '@/pages/Settings';

function AuthenticatedRoutesShell() {
  const { isVisitor } = useAuth();
  const { settings, loaded } = useShowcaseSettings();

  useWebIntroAudio();
  useBackgroundMusic();

  // Keep Visitor's BGM track, BGM/Intro toggles, and SFX theme synced with Owner's showcase settings
  // while preserving Visitor's own Master Mute/Unmute (`enabled`) preference.
  useEffect(() => {
    if (!isVisitor || !loaded) {
      return;
    }

    const syncedTrackId = resolveBgmTrackId(settings.bgm_track_id);
    const syncedThemeId = resolveAudioThemeId(settings.base_theme_id);
    soundFxController.setActiveTheme(syncedThemeId);
    updateSoundPreferences({
      bgmTrackId: syncedTrackId,
      bgmEnabled: settings.bgm_enabled,
      introEnabled: settings.intro_enabled,
    });
  }, [
    isVisitor,
    loaded,
    settings.base_theme_id,
    settings.bgm_enabled,
    settings.bgm_track_id,
    settings.intro_enabled,
  ]);

  return (
    <Routes>
      <Route path="/" element={<Dashboard />} />
      <Route path="/company/:slug" element={<CompanyRoom />} />
      <Route
        path="/settings"
        element={
          <OwnerOnlyGuard>
            <Settings />
          </OwnerOnlyGuard>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthGuard>
        <ShowcaseSettingsProvider>
          <AuthenticatedRoutesShell />
        </ShowcaseSettingsProvider>
      </AuthGuard>
    </BrowserRouter>
  );
}
