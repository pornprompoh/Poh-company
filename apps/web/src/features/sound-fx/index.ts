export {
  AUDIO_ASSETS_BASE_URL,
  SOUND_CUE_CATALOG,
  getAudioAssetUrl,
  getAudioManifestUrl,
  getSoundCueCooldownMs,
  resolveAudioThemeId,
  type AudioThemeManifest,
  type SoundCueCatalogItem,
  type SoundCueCategory,
  type SoundCueKey,
} from '@/features/sound-fx/audio-theme-registry';
export {
  loadAudioBuffer,
  preloadThemeAudio,
} from '@/features/sound-fx/audio-asset-loader';
export {
  MultiThemeAudioEngine,
  defaultSoundFxEngine,
  soundFxController,
  type PlaySoundOptions,
  type SoundFxEngine,
} from '@/features/sound-fx/sound-fx-engine';
export {
  attachSoundFxListener,
  type SoundFxAudioHook,
  type SoundFxListenerOptions,
} from '@/features/sound-fx/sound-fx-listener';
export {
  SOUND_FX_STORAGE_KEY,
  SOUND_PREFS_STORAGE_KEY,
  getSoundFxEnabled,
  getSoundPreferences,
  setSoundFxEnabled,
  subscribeSoundPreferences,
  toggleSoundEnabled,
  updateSoundPreferences,
  useSoundPreferences,
  type SoundPreferences,
} from '@/features/sound-fx/sound-preferences';
export { SoundToggleButton } from '@/features/sound-fx/sound-toggle-button';
export { useWebIntroAudio } from '@/features/sound-fx/use-web-intro-audio';
