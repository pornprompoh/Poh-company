import { useSyncExternalStore } from 'react';
import {
  getBgmAssetUrl,
  resolveBgmTrackId,
  type BgmTrackId,
} from '@/features/sound-fx/bgm-registry';

export type BgmPlaybackStatus = 'idle' | 'loading' | 'playing' | 'blocked';

export interface BgmPlaybackState {
  readonly status: BgmPlaybackStatus;
  readonly activeTrackId: BgmTrackId | null;
}

interface ActiveTrackNode {
  readonly trackId: BgmTrackId;
  readonly source: AudioBufferSourceNode;
  readonly trackGain: GainNode;
}

const FADE_IN_INITIAL_SEC = 0.4;
const CROSSFADE_OUT_SEC = 0.25;
const CROSSFADE_IN_SEC = 0.3;
const STOP_FADE_OUT_SEC = 0.18;
const VOLUME_SMOOTH_TIME_CONSTANT = 0.05;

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

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

/**
 * Gapless Web Audio Background Music (BGM) Player:
 * - Decodes & caches each BGM WAV AudioBuffer per trackId
 * - Loops seamlessly via AudioBufferSourceNode (loop = true)
 * - Uses per-track GainNode -> master BGM GainNode for click-free fade-in, crossfade, and smooth volume sliders
 * - Guards rapid track switching with monotonic requestId
 */
export class BackgroundMusicPlayer {
  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeNode: ActiveTrackNode | null = null;
  private readonly bufferCache = new Map<BgmTrackId, AudioBuffer>();
  private readonly inFlightLoads = new Map<BgmTrackId, Promise<AudioBuffer | null>>();
  private readonly listeners = new Set<() => void>();
  private requestId = 0;
  private targetVolume = 0.35;
  private state: BgmPlaybackState = { status: 'idle', activeTrackId: null };

  public getState(): BgmPlaybackState {
    return this.state;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setVolume(volume: number): void {
    const safeVolume = clampUnit(volume);
    this.targetVolume = safeVolume;

    if (this.audioCtx === null || this.masterGain === null) {
      return;
    }

    try {
      this.masterGain.gain.setTargetAtTime(
        safeVolume,
        this.audioCtx.currentTime,
        VOLUME_SMOOTH_TIME_CONSTANT,
      );
    } catch {
      this.masterGain.gain.value = safeVolume;
    }
  }

  public async unlock(): Promise<boolean> {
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

    return ctx.state === 'running';
  }

  public async play(trackId: BgmTrackId, volume?: number): Promise<boolean> {
    const resolvedTrackId = resolveBgmTrackId(trackId);
    if (volume !== undefined) {
      this.setVolume(volume);
    }

    // Already seamlessly looping this track on a running context
    if (
      this.activeNode !== null &&
      this.activeNode.trackId === resolvedTrackId &&
      this.audioCtx !== null &&
      this.audioCtx.state === 'running'
    ) {
      this.updateState({ status: 'playing', activeTrackId: resolvedTrackId });
      return true;
    }

    const myRequestId = ++this.requestId;
    const ctx = this.ensureContext();
    if (ctx === null || this.masterGain === null) {
      this.updateState({ status: 'idle', activeTrackId: null });
      return false;
    }

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Browser autoplay policy blocked before user gesture
      }
    }

    if (myRequestId !== this.requestId) {
      return false;
    }

    if (ctx.state !== 'running') {
      this.updateState({ status: 'blocked', activeTrackId: resolvedTrackId });
      return false;
    }

    this.updateState({ status: 'loading', activeTrackId: resolvedTrackId });

    const buffer = await this.loadTrackBuffer(ctx, resolvedTrackId);
    if (myRequestId !== this.requestId) {
      return false;
    }
    if (buffer === null || this.audioCtx !== ctx || this.masterGain === null) {
      this.updateState({ status: 'idle', activeTrackId: null });
      return false;
    }

    const now = ctx.currentTime;
    const previousNode = this.activeNode;
    const isCrossfade = previousNode !== null;

    if (previousNode !== null) {
      this.activeNode = null;
      this.fadeOutAndDisposeNode(ctx, previousNode, CROSSFADE_OUT_SEC);
    }

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const trackGain = ctx.createGain();
      const fadeInDuration = isCrossfade ? CROSSFADE_IN_SEC : FADE_IN_INITIAL_SEC;
      trackGain.gain.setValueAtTime(0.0001, now);
      trackGain.gain.linearRampToValueAtTime(1, now + fadeInDuration);

      source.connect(trackGain);
      trackGain.connect(this.masterGain);
      source.start(now);

      const nextNode: ActiveTrackNode = {
        trackId: resolvedTrackId,
        source,
        trackGain,
      };
      this.activeNode = nextNode;

      source.onended = () => {
        try {
          source.disconnect();
          trackGain.disconnect();
        } catch {
          // Ignore already disconnected node errors.
        }
        if (this.activeNode === nextNode) {
          this.activeNode = null;
          this.updateState({ status: 'idle', activeTrackId: null });
        }
      };

      this.setVolume(this.targetVolume);
      this.updateState({ status: 'playing', activeTrackId: resolvedTrackId });
      return true;
    } catch {
      this.updateState({ status: 'idle', activeTrackId: null });
      return false;
    }
  }

  public stop(): void {
    this.requestId += 1;

    if (this.audioCtx !== null && this.activeNode !== null) {
      const nodeToStop = this.activeNode;
      this.activeNode = null;
      this.fadeOutAndDisposeNode(this.audioCtx, nodeToStop, STOP_FADE_OUT_SEC);
    } else {
      this.activeNode = null;
    }

    this.updateState({ status: 'idle', activeTrackId: null });
  }

  public dispose(): void {
    this.stop();
    this.bufferCache.clear();
    this.inFlightLoads.clear();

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
      const masterGain = ctx.createGain();
      masterGain.gain.value = this.targetVolume;
      masterGain.connect(ctx.destination);
      this.audioCtx = ctx;
      this.masterGain = masterGain;
      return ctx;
    } catch {
      return null;
    }
  }

  private async loadTrackBuffer(
    ctx: AudioContext,
    trackId: BgmTrackId,
  ): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(trackId);
    if (cached !== undefined) {
      return cached;
    }

    const pending = this.inFlightLoads.get(trackId);
    if (pending !== undefined) {
      return pending;
    }

    const url = getBgmAssetUrl(trackId);
    const loadPromise = (async (): Promise<AudioBuffer | null> => {
      try {
        const response = await fetch(url);
        if (!response.ok) {
          return null;
        }
        const rawBytes = await response.arrayBuffer();
        const decoded = await ctx.decodeAudioData(rawBytes);
        this.bufferCache.set(trackId, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.inFlightLoads.delete(trackId);
      }
    })();

    this.inFlightLoads.set(trackId, loadPromise);
    return loadPromise;
  }

  private fadeOutAndDisposeNode(
    ctx: AudioContext,
    node: ActiveTrackNode,
    fadeDurationSec: number,
  ): void {
    const now = ctx.currentTime;
    const stopAt = now + fadeDurationSec + 0.02;

    try {
      node.trackGain.gain.cancelScheduledValues(now);
      const currentValue = Math.max(0.0001, node.trackGain.gain.value);
      node.trackGain.gain.setValueAtTime(currentValue, now);
      node.trackGain.gain.linearRampToValueAtTime(0.0001, now + fadeDurationSec);
      node.source.stop(stopAt);
    } catch {
      try {
        node.source.stop();
      } catch {
        // Already stopped
      }
      try {
        node.source.disconnect();
        node.trackGain.disconnect();
      } catch {
        // Already disconnected
      }
    }
  }

  private updateState(next: BgmPlaybackState): void {
    if (
      this.state.status === next.status &&
      this.state.activeTrackId === next.activeTrackId
    ) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const bgmPlayer = new BackgroundMusicPlayer();

export function useBgmPlaybackState(): BgmPlaybackState {
  return useSyncExternalStore(
    (listener) => bgmPlayer.subscribe(listener),
    () => bgmPlayer.getState(),
    () => ({ status: 'idle', activeTrackId: null }),
  );
}
