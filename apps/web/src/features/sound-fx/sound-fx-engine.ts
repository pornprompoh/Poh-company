import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';
import {
  DEFAULT_OFFICE_THEME_ID,
  type OfficeThemeId,
} from '@/features/office-canvas/office-theme-registry';
import { loadAudioBuffer, preloadThemeAudio } from '@/features/sound-fx/audio-asset-loader';
import {
  getSoundCueCooldownMs,
  resolveAudioThemeId,
  type SoundCueKey,
} from '@/features/sound-fx/audio-theme-registry';
import {
  getSoundPreferences,
  subscribeSoundPreferences,
} from '@/features/sound-fx/sound-preferences';

export interface PlaySoundOptions {
  readonly themeOverride?: OfficeThemeId;
  readonly bypassCooldown?: boolean;
  readonly forceWhenMuted?: boolean;
}

export interface SoundFxEngine {
  readonly name: string;
  play(cue: SoundCueKey, options?: PlaySoundOptions): Promise<boolean>;
  playEvent(event: ClientEventType, payload?: AgentRealtimeBroadcastPayload): void;
  playTestTone(themeOverride?: OfficeThemeId): void;
  setActiveTheme(themeId: OfficeThemeId): void;
  getActiveTheme(): OfficeThemeId;
  unlockAudioContext(): Promise<boolean>;
  dispose(): void;
}

interface FallbackSynthNote {
  readonly freqHz: number;
  readonly delaySec: number;
  readonly durationSec: number;
  readonly type: OscillatorType;
  readonly gain: number;
}

const FALLBACK_SYNTH_NOTES: Readonly<Record<SoundCueKey, readonly FallbackSynthNote[]>> = {
  intro: [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.14, type: 'triangle', gain: 0.08 },
    { freqHz: 659.25, delaySec: 0.1, durationSec: 0.14, type: 'triangle', gain: 0.08 },
    { freqHz: 783.99, delaySec: 0.2, durationSec: 0.18, type: 'triangle', gain: 0.09 },
    { freqHz: 1046.5, delaySec: 0.34, durationSec: 0.35, type: 'triangle', gain: 0.09 },
  ],
  'agent:working': [
    { freqHz: 587.33, delaySec: 0, durationSec: 0.06, type: 'triangle', gain: 0.06 },
    { freqHz: 783.99, delaySec: 0.055, durationSec: 0.07, type: 'sine', gain: 0.06 },
  ],
  'handoff:send': [
    { freqHz: 440, delaySec: 0, durationSec: 0.07, type: 'triangle', gain: 0.07 },
    { freqHz: 698.46, delaySec: 0.06, durationSec: 0.09, type: 'triangle', gain: 0.07 },
  ],
  'handoff:receive': [
    { freqHz: 659.25, delaySec: 0, durationSec: 0.06, type: 'sine', gain: 0.07 },
    { freqHz: 987.77, delaySec: 0.065, durationSec: 0.12, type: 'triangle', gain: 0.08 },
  ],
  'agent:alert': [
    { freqHz: 440, delaySec: 0, durationSec: 0.11, type: 'sawtooth', gain: 0.06 },
    { freqHz: 329.63, delaySec: 0.13, durationSec: 0.14, type: 'sawtooth', gain: 0.06 },
  ],
  'task:queued': [
    { freqHz: 440, delaySec: 0, durationSec: 0.07, type: 'triangle', gain: 0.07 },
    { freqHz: 659.25, delaySec: 0.07, durationSec: 0.1, type: 'triangle', gain: 0.07 },
  ],
  'task:done': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.09, type: 'triangle', gain: 0.08 },
    { freqHz: 659.25, delaySec: 0.08, durationSec: 0.09, type: 'triangle', gain: 0.08 },
    { freqHz: 783.99, delaySec: 0.16, durationSec: 0.11, type: 'triangle', gain: 0.08 },
    { freqHz: 1046.5, delaySec: 0.26, durationSec: 0.24, type: 'triangle', gain: 0.09 },
  ],
  'task:failed': [
    { freqHz: 392, delaySec: 0, durationSec: 0.12, type: 'triangle', gain: 0.07 },
    { freqHz: 293.66, delaySec: 0.14, durationSec: 0.18, type: 'triangle', gain: 0.08 },
  ],
  'task:stopped': [{ freqHz: 440, delaySec: 0, durationSec: 0.16, type: 'sine', gain: 0.07 }],
  'door:open': [{ freqHz: 340, delaySec: 0, durationSec: 0.09, type: 'sine', gain: 0.05 }],
  'door:close': [{ freqHz: 240, delaySec: 0, durationSec: 0.09, type: 'sine', gain: 0.05 }],
  'theme:switch': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.08, type: 'sine', gain: 0.07 },
    { freqHz: 783.99, delaySec: 0.07, durationSec: 0.12, type: 'triangle', gain: 0.07 },
  ],
  'footstep:wood': [{ freqHz: 220, delaySec: 0, durationSec: 0.035, type: 'sine', gain: 0.025 }],
  'footstep:tile': [{ freqHz: 480, delaySec: 0, durationSec: 0.028, type: 'triangle', gain: 0.02 }],
  'interact:buff': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.06, type: 'triangle', gain: 0.06 },
    { freqHz: 659.25, delaySec: 0.05, durationSec: 0.06, type: 'triangle', gain: 0.06 },
    { freqHz: 987.77, delaySec: 0.1, durationSec: 0.09, type: 'triangle', gain: 0.07 },
  ],
  'interact:greet': [
    { freqHz: 587.33, delaySec: 0, durationSec: 0.05, type: 'sine', gain: 0.06 },
    { freqHz: 880, delaySec: 0.05, durationSec: 0.07, type: 'sine', gain: 0.06 },
  ],
  'warp:in': [
    { freqHz: 440, delaySec: 0, durationSec: 0.09, type: 'triangle', gain: 0.07 },
    { freqHz: 659.25, delaySec: 0.08, durationSec: 0.1, type: 'triangle', gain: 0.07 },
    { freqHz: 1046.5, delaySec: 0.18, durationSec: 0.16, type: 'sine', gain: 0.08 },
  ],
  'warp:out': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.08, type: 'sine', gain: 0.07 },
    { freqHz: 880, delaySec: 0.09, durationSec: 0.1, type: 'triangle', gain: 0.07 },
    { freqHz: 1318.5, delaySec: 0.18, durationSec: 0.14, type: 'triangle', gain: 0.07 },
  ],
  'mailbox:send': [
    { freqHz: 587.33, delaySec: 0, durationSec: 0.06, type: 'triangle', gain: 0.06 },
    { freqHz: 880, delaySec: 0.06, durationSec: 0.09, type: 'sine', gain: 0.07 },
  ],
  'ui:click': [{ freqHz: 880, delaySec: 0, durationSec: 0.035, type: 'sine', gain: 0.05 }],
  'ui:toggle': [
    { freqHz: 587.33, delaySec: 0, durationSec: 0.045, type: 'sine', gain: 0.06 },
    { freqHz: 880, delaySec: 0.045, durationSec: 0.06, type: 'triangle', gain: 0.06 },
  ],
};

function resolveAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  if (typeof window.AudioContext === 'function') {
    return window.AudioContext;
  }
  const winRecord = window as unknown as Record<string, unknown>;
  const webkitCtor = winRecord.webkitAudioContext;
  return typeof webkitCtor === 'function' ? (webkitCtor as new () => AudioContext) : null;
}

/**
 * Multi-theme WAV AudioBuffer player with GainNode volume control,
 * per-cue anti-spam cooldown, and automatic Web Audio Synth fallback.
 */
export class MultiThemeAudioEngine implements SoundFxEngine {
  public readonly name = 'multi-theme-wav-engine';

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeThemeId: OfficeThemeId = DEFAULT_OFFICE_THEME_ID;
  private readonly lastPlayedAtMs = new Map<string, number>();

  public constructor() {
    subscribeSoundPreferences(() => {
      this.syncMasterGain();
    });
  }

  public getActiveTheme(): OfficeThemeId {
    return this.activeThemeId;
  }

  public setActiveTheme(themeId: OfficeThemeId): void {
    const resolved = resolveAudioThemeId(themeId);
    this.activeThemeId = resolved;

    if (this.audioCtx !== null && this.audioCtx.state === 'running') {
      void preloadThemeAudio(this.audioCtx, resolved);
    }
  }

  public async unlockAudioContext(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (ctx === null) {
      return false;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (ctx.state === 'running') {
      void preloadThemeAudio(ctx, this.activeThemeId);
      return true;
    }

    return false;
  }

  public async play(cue: SoundCueKey, options: PlaySoundOptions = {}): Promise<boolean> {
    const prefs = getSoundPreferences();
    if (!options.forceWhenMuted && !prefs.enabled) {
      return false;
    }
    if (prefs.volume <= 0) {
      return false;
    }

    const themeId = resolveAudioThemeId(options.themeOverride ?? this.activeThemeId);
    const nowMs = Date.now();
    const cooldownMs = options.bypassCooldown ? 0 : getSoundCueCooldownMs(cue);
    const cooldownKey = `${themeId}:${cue}`;
    const prevPlayed = this.lastPlayedAtMs.get(cooldownKey) ?? 0;
    if (cooldownMs > 0 && nowMs - prevPlayed < cooldownMs) {
      return false;
    }

    const ctx = this.ensureContext();
    if (ctx === null || this.masterGain === null) {
      return false;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }

    if (ctx.state !== 'running') {
      return false;
    }

    this.syncMasterGain();
    this.lastPlayedAtMs.set(cooldownKey, nowMs);

    const buffer = await loadAudioBuffer(ctx, themeId, cue);
    if (buffer !== null && this.audioCtx === ctx && this.masterGain !== null) {
      try {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const cueGainScale =
          cue === 'footstep:wood' || cue === 'footstep:tile' ? 0.28 : 1;
        if (cueGainScale < 1) {
          const subGain = ctx.createGain();
          subGain.gain.value = cueGainScale;
          source.connect(subGain);
          subGain.connect(this.masterGain);
        } else {
          source.connect(this.masterGain);
        }
        source.start(0);
        return true;
      } catch {
        // Fall through to synth fallback
      }
    }

    this.playFallbackSynth(ctx, this.masterGain, cue);
    return true;
  }

  public playEvent(event: ClientEventType, _payload?: AgentRealtimeBroadcastPayload): void {
    if (event === 'agent:working') {
      void this.play('agent:working');
    } else if (event === 'agent:alert') {
      void this.play('agent:alert');
    } else if (event === 'agent:handoff') {
      void this.play('handoff:send');
    } else if (event === 'task:done') {
      void this.play('task:done');
    }
  }

  public playTestTone(themeOverride?: OfficeThemeId): void {
    void this.play('task:done', {
      ...(themeOverride !== undefined ? { themeOverride } : {}),
      bypassCooldown: true,
    });
  }

  public dispose(): void {
    if (this.audioCtx !== null) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      this.masterGain = null;
      void ctx.close().catch(() => {
        // Ignore AudioContext close errors.
      });
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.audioCtx !== null && this.audioCtx.state !== 'closed') {
      return this.audioCtx;
    }
    const Ctor = resolveAudioContextConstructor();
    if (Ctor === null) {
      return null;
    }
    try {
      const ctx = new Ctor();
      const gainNode = ctx.createGain();
      gainNode.gain.value = getSoundPreferences().volume;
      gainNode.connect(ctx.destination);
      this.audioCtx = ctx;
      this.masterGain = gainNode;
      return ctx;
    } catch {
      return null;
    }
  }

  private syncMasterGain(): void {
    if (this.audioCtx === null || this.masterGain === null) {
      return;
    }
    const prefs = getSoundPreferences();
    const targetGain = prefs.enabled ? prefs.volume : 0;
    try {
      this.masterGain.gain.setTargetAtTime(targetGain, this.audioCtx.currentTime, 0.015);
    } catch {
      this.masterGain.gain.value = targetGain;
    }
  }

  private playFallbackSynth(ctx: AudioContext, destination: GainNode, cue: SoundCueKey): void {
    const notes = FALLBACK_SYNTH_NOTES[cue];
    const baseTime = ctx.currentTime + 0.005;

    for (const note of notes) {
      try {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();
        const startTime = baseTime + note.delaySec;
        const endTime = startTime + note.durationSec;

        osc.type = note.type;
        osc.frequency.setValueAtTime(note.freqHz, startTime);

        gainNode.gain.setValueAtTime(0.0001, startTime);
        gainNode.gain.linearRampToValueAtTime(note.gain, startTime + 0.01);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, endTime);

        osc.connect(gainNode);
        gainNode.connect(destination);
        osc.start(startTime);
        osc.stop(endTime + 0.01);
      } catch {
        // Ignore synth fallback playback errors.
      }
    }
  }
}

export const soundFxController: SoundFxEngine = new MultiThemeAudioEngine();
export const defaultSoundFxEngine: SoundFxEngine = soundFxController;
