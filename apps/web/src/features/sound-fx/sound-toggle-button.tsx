import { Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
      aria-label={enabled ? 'Mute sound effects' : 'Enable sound effects'}
      aria-pressed={enabled}
      title={enabled ? 'Sound FX: ON (Click to mute)' : 'Sound FX: Muted (Click to enable)'}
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
