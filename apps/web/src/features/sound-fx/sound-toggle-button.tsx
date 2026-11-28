import { Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { bgmPlayer } from '@/features/sound-fx/bgm-player';
import { soundFxController } from '@/features/sound-fx/sound-fx-engine';
import {
  toggleSoundEnabled,
  useSoundPreferences,
} from '@/features/sound-fx/sound-preferences';
import { cn } from '@/lib/utils';

export function SoundToggleButton() {
  const { enabled } = useSoundPreferences();

  const handleToggle = (): void => {
    const nextEnabled = toggleSoundEnabled();
    if (nextEnabled) {
      void bgmPlayer.unlock();
      void soundFxController.play('ui:toggle', { bypassCooldown: true });
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-sound-toggle="true"
      onClick={handleToggle}
      aria-label={enabled ? 'Mute all audio (SFX & BGM)' : 'Enable all audio (SFX & BGM)'}
      aria-pressed={enabled}
      title={enabled ? 'Audio (SFX & BGM): ON (Click to mute)' : 'Audio (SFX & BGM): Muted (Click to enable)'}
      className={cn(
        'h-8 w-8 transition-colors',
        enabled
          ? 'text-emerald-400 hover:bg-zinc-900 hover:text-emerald-300'
          : 'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300',
      )}
    >
      {enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
    </Button>
  );
}
