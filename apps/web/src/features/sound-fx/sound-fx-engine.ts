import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';

export interface SoundFxEngine {
  readonly name: string;
  playEvent(event: ClientEventType, payload?: AgentRealtimeBroadcastPayload): void;
  playTestTone(): void;
  dispose(): void;
}

interface SynthNote {
  readonly freqHz: number;
  readonly delaySec: number;
  readonly durationSec: number;
  readonly type: OscillatorType;
  readonly gain: number;
}

const EVENT_CHIMES: Readonly<Record<ClientEventType, readonly SynthNote[]>> = {
  'agent:idle': [{ freqHz: 392, delaySec: 0, durationSec: 0.06, type: 'sine', gain: 0.025 }],
  'agent:working': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.06, type: 'triangle', gain: 0.035 },
    { freqHz: 659.25, delaySec: 0.055, durationSec: 0.075, type: 'triangle', gain: 0.035 },
  ],
  'agent:handoff': [
    { freqHz: 440, delaySec: 0, durationSec: 0.055, type: 'triangle', gain: 0.038 },
    { freqHz: 587.33, delaySec: 0.05, durationSec: 0.055, type: 'triangle', gain: 0.038 },
    { freqHz: 783.99, delaySec: 0.1, durationSec: 0.08, type: 'triangle', gain: 0.04 },
  ],
  'agent:alert': [
    { freqHz: 329.63, delaySec: 0, durationSec: 0.1, type: 'sawtooth', gain: 0.035 },
    { freqHz: 261.63, delaySec: 0.11, durationSec: 0.14, type: 'sawtooth', gain: 0.038 },
  ],
  'task:done': [
    { freqHz: 523.25, delaySec: 0, durationSec: 0.07, type: 'triangle', gain: 0.042 },
    { freqHz: 659.25, delaySec: 0.07, durationSec: 0.07, type: 'triangle', gain: 0.042 },
    { freqHz: 783.99, delaySec: 0.14, durationSec: 0.08, type: 'triangle', gain: 0.044 },
    { freqHz: 1046.5, delaySec: 0.22, durationSec: 0.16, type: 'triangle', gain: 0.046 },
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
 * Lightweight zero-asset 8-bit/16-bit Web Audio synth for office events.
 * Always user-opt-in via localStorage (muted by default).
 */
export class WebAudioRetroSoundEngine implements SoundFxEngine {
  public readonly name = 'web-audio-retro-synth';

  private audioCtx: AudioContext | null = null;

  public playEvent(event: ClientEventType, _payload?: AgentRealtimeBroadcastPayload): void {
    const notes = EVENT_CHIMES[event];
    this.scheduleNotes(notes);
  }

  public playTestTone(): void {
    this.scheduleNotes(EVENT_CHIMES['task:done']);
  }

  public dispose(): void {
    if (this.audioCtx !== null) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      void ctx.close().catch(() => {
        // Ignore browser AudioContext close errors.
      });
    }
  }

  private getOrCreateContext(): AudioContext | null {
    if (this.audioCtx !== null && this.audioCtx.state !== 'closed') {
      return this.audioCtx;
    }
    const Ctor = resolveAudioContextConstructor();
    if (Ctor === null) {
      return null;
    }
    try {
      this.audioCtx = new Ctor();
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  private scheduleNotes(notes: readonly SynthNote[]): void {
    const ctx = this.getOrCreateContext();
    if (ctx === null) {
      return;
    }

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Browser autoplay policy may block until first user gesture.
      });
    }

    const baseTime = ctx.currentTime + 0.005;

    for (const note of notes) {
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
      gainNode.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(endTime + 0.01);
    }
  }
}

export const defaultSoundFxEngine: SoundFxEngine = new WebAudioRetroSoundEngine();
