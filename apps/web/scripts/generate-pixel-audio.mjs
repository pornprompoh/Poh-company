#!/usr/bin/env node
/**
 * Deterministic Pure Node.js 16-bit PCM WAV Synthesizer (Zero External Dependencies)
 * Generates cohesive multi-theme game SFX in apps/web/public/assets/audio/ for:
 *   - themes/software-house/  (Clean 16-bit/32-bit Tech Studio)
 *   - themes/cyberpunk-lab/   (Synthwave Neon Sci-Fi)
 *   - themes/cozy-loft/       (Warm Lo-Fi Rhodes / Marimba)
 *   - ui/                     (Shared crisp UI sounds)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_ROOT = path.resolve(__dirname, '../public/assets/audio');
const SAMPLE_RATE = 22_050;

// ============================================================================
// WAV Encoder (16-bit Mono PCM) & DSP Primitives
// ============================================================================
function encodePcm16MonoWav(samples, sampleRate = SAMPLE_RATE) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32_767), 44 + i * 2);
  }

  return buf;
}

function createBuffer(durationSec) {
  return new Float32Array(Math.max(1, Math.ceil(durationSec * SAMPLE_RATE)));
}

function oscSample(wave, phase) {
  const p = phase - Math.floor(phase);
  if (wave === 'sine') return Math.sin(2 * Math.PI * p);
  if (wave === 'triangle') return 4 * Math.abs(p - 0.5) - 1;
  if (wave === 'square') return p < 0.5 ? 0.85 : -0.85;
  if (wave === 'saw') return 2 * p - 1;
  return Math.sin(2 * Math.PI * p);
}

// Deterministic PRNG for clean repeatable noise (e.g. glass door slide / hydraulic hiss)
function createRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

function envelope(t, dur, attackSec, releaseSec) {
  if (t < 0 || t > dur) return 0;
  let env = 1;
  if (attackSec > 0 && t < attackSec) {
    env = t / attackSec;
  }
  const timeLeft = dur - t;
  if (releaseSec > 0 && timeLeft < releaseSec) {
    env *= Math.max(0, timeLeft / releaseSec);
  }
  return env;
}

function addTone(buf, opts) {
  const {
    startSec = 0,
    durationSec = 0.2,
    freqStart = 440,
    freqEnd = freqStart,
    wave = 'triangle',
    gain = 0.35,
    attackSec = 0.008,
    releaseSec = Math.min(0.08, durationSec * 0.6),
    detuneRatio = 0,
    harmonic2 = 0,
    harmonic3 = 0,
  } = opts;

  const startIdx = Math.max(0, Math.floor(startSec * SAMPLE_RATE));
  const endIdx = Math.min(buf.length, Math.ceil((startSec + durationSec) * SAMPLE_RATE));
  let phase1 = 0;
  let phase2 = 0;

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = i / SAMPLE_RATE - startSec;
    const progress = Math.min(1, Math.max(0, t / durationSec));
    const freq = freqStart * Math.pow(freqEnd / freqStart, progress);
    phase1 += freq / SAMPLE_RATE;
    phase2 += (freq * (1 + detuneRatio)) / SAMPLE_RATE;

    let s = oscSample(wave, phase1);
    if (detuneRatio !== 0) {
      s = (s + oscSample(wave, phase2)) * 0.55;
    }
    if (harmonic2 > 0) {
      s += oscSample('sine', phase1 * 2) * harmonic2;
    }
    if (harmonic3 > 0) {
      s += oscSample('sine', phase1 * 3) * harmonic3;
    }

    const env = envelope(t, durationSec, attackSec, releaseSec);
    buf[i] += s * gain * env;
  }
}

function addFilteredNoise(buf, opts) {
  const {
    startSec = 0,
    durationSec = 0.2,
    gain = 0.2,
    cutoffStartHz = 1200,
    cutoffEndHz = cutoffStartHz,
    attackSec = 0.015,
    releaseSec = 0.07,
    seed = 42,
  } = opts;

  const rng = createRng(seed);
  const startIdx = Math.max(0, Math.floor(startSec * SAMPLE_RATE));
  const endIdx = Math.min(buf.length, Math.ceil((startSec + durationSec) * SAMPLE_RATE));
  let lp = 0;

  for (let i = startIdx; i < endIdx; i += 1) {
    const t = i / SAMPLE_RATE - startSec;
    const progress = Math.min(1, Math.max(0, t / durationSec));
    const cutoff = cutoffStartHz + (cutoffEndHz - cutoffStartHz) * progress;
    const rc = 1 / (2 * Math.PI * Math.max(60, cutoff));
    const dt = 1 / SAMPLE_RATE;
    const alpha = dt / (rc + dt);
    lp = lp + alpha * (rng() - lp);
    const env = envelope(t, durationSec, attackSec, releaseSec);
    buf[i] += lp * gain * env;
  }
}

function applyLowPass(buf, cutoffHz) {
  const rc = 1 / (2 * Math.PI * Math.max(100, cutoffHz));
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);
  let prev = 0;
  for (let i = 0; i < buf.length; i += 1) {
    prev = prev + alpha * (buf[i] - prev);
    buf[i] = prev;
  }
}

function normalizeAndEncode(buf, targetPeak = 0.7) {
  let maxAbs = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const a = Math.abs(buf[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 0.0001) {
    const scale = targetPeak / maxAbs;
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] *= scale;
    }
  }
  return encodePcm16MonoWav(buf);
}

// ============================================================================
// THEME 1: SOFTWARE-HOUSE (Clean 16-bit/32-bit Tech Studio)
// ============================================================================
function buildSoftwareHouseAudio() {
  return {
    'intro/startup-intro.wav': () => {
      const b = createBuffer(1.32);
      // C5 - E5 - G5 - B5 - C6 bright tech studio arpeggio + gentle bell shimmer
      const notes = [
        [0.0, 523.25, 0.22],
        [0.11, 659.25, 0.22],
        [0.22, 783.99, 0.24],
        [0.34, 987.77, 0.26],
        [0.48, 1046.5, 0.75],
      ];
      for (const [t, f, d] of notes) {
        addTone(b, { startSec: t, durationSec: d, freqStart: f, wave: 'triangle', gain: 0.34, harmonic2: 0.22, releaseSec: d * 0.7 });
      }
      // Warm pad chord underneath final bell
      addTone(b, { startSec: 0.48, durationSec: 0.75, freqStart: 523.25, wave: 'sine', gain: 0.2, releaseSec: 0.55 });
      addTone(b, { startSec: 0.48, durationSec: 0.75, freqStart: 659.25, wave: 'sine', gain: 0.16, releaseSec: 0.55 });
      applyLowPass(b, 5200);
      return normalizeAndEncode(b, 0.7);
    },
    'agents/agent-working.wav': () => {
      const b = createBuffer(0.18);
      addTone(b, { startSec: 0.0, durationSec: 0.055, freqStart: 640, freqEnd: 720, wave: 'triangle', gain: 0.28 });
      addTone(b, { startSec: 0.065, durationSec: 0.08, freqStart: 840, freqEnd: 880, wave: 'sine', gain: 0.24 });
      return normalizeAndEncode(b, 0.58);
    },
    'agents/handoff-send.wav': () => {
      // Rising whoosh-chirp (distinct "sending out" motion)
      const b = createBuffer(0.25);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.18, cutoffStartHz: 600, cutoffEndHz: 2600, gain: 0.18, seed: 101 });
      addTone(b, { startSec: 0.02, durationSec: 0.18, freqStart: 420, freqEnd: 880, wave: 'triangle', gain: 0.38, attackSec: 0.01, releaseSec: 0.1 });
      return normalizeAndEncode(b, 0.68);
    },
    'agents/handoff-receive.wav': () => {
      // Warm clear two-note pop-ding (distinct "packet arrived!" confirmation)
      const b = createBuffer(0.28);
      addTone(b, { startSec: 0.0, durationSec: 0.08, freqStart: 659.25, freqEnd: 698.46, wave: 'sine', gain: 0.36, harmonic2: 0.15 });
      addTone(b, { startSec: 0.075, durationSec: 0.19, freqStart: 987.77, wave: 'triangle', gain: 0.38, harmonic2: 0.2, releaseSec: 0.14 });
      return normalizeAndEncode(b, 0.68);
    },
    'agents/agent-alert.wav': () => {
      const b = createBuffer(0.42);
      addTone(b, { startSec: 0.0, durationSec: 0.14, freqStart: 587.33, freqEnd: 523.25, wave: 'triangle', gain: 0.36, harmonic2: 0.25 });
      addTone(b, { startSec: 0.18, durationSec: 0.2, freqStart: 466.16, freqEnd: 415.3, wave: 'triangle', gain: 0.4, harmonic2: 0.25 });
      applyLowPass(b, 2600);
      return normalizeAndEncode(b, 0.7);
    },
    'tasks/task-queued.wav': () => {
      const b = createBuffer(0.24);
      addTone(b, { startSec: 0.0, durationSec: 0.09, freqStart: 440, wave: 'triangle', gain: 0.32 });
      addTone(b, { startSec: 0.08, durationSec: 0.14, freqStart: 659.25, wave: 'triangle', gain: 0.36, harmonic2: 0.18 });
      return normalizeAndEncode(b, 0.66);
    },
    'tasks/task-done.wav': () => {
      const b = createBuffer(0.88);
      addTone(b, { startSec: 0.0, durationSec: 0.14, freqStart: 523.25, wave: 'triangle', gain: 0.32 });
      addTone(b, { startSec: 0.11, durationSec: 0.14, freqStart: 659.25, wave: 'triangle', gain: 0.34 });
      addTone(b, { startSec: 0.22, durationSec: 0.16, freqStart: 783.99, wave: 'triangle', gain: 0.36 });
      addTone(b, { startSec: 0.34, durationSec: 0.5, freqStart: 1046.5, wave: 'triangle', gain: 0.4, harmonic2: 0.25, releaseSec: 0.38 });
      addTone(b, { startSec: 0.34, durationSec: 0.5, freqStart: 783.99, wave: 'sine', gain: 0.24, releaseSec: 0.38 });
      return normalizeAndEncode(b, 0.72);
    },
    'tasks/task-failed.wav': () => {
      const b = createBuffer(0.62);
      addTone(b, { startSec: 0.0, durationSec: 0.18, freqStart: 392.0, freqEnd: 369.99, wave: 'triangle', gain: 0.36, harmonic2: 0.2 });
      addTone(b, { startSec: 0.18, durationSec: 0.18, freqStart: 349.23, freqEnd: 329.63, wave: 'triangle', gain: 0.36, harmonic2: 0.2 });
      addTone(b, { startSec: 0.36, durationSec: 0.24, freqStart: 293.66, freqEnd: 246.94, wave: 'triangle', gain: 0.38, releaseSec: 0.18 });
      applyLowPass(b, 2200);
      return normalizeAndEncode(b, 0.7);
    },
    'tasks/task-stopped.wav': () => {
      const b = createBuffer(0.32);
      addTone(b, { startSec: 0.0, durationSec: 0.28, freqStart: 520, freqEnd: 220, wave: 'sine', gain: 0.38, harmonic2: 0.12, releaseSec: 0.16 });
      return normalizeAndEncode(b, 0.64);
    },
    'environment/door-open.wav': () => {
      const b = createBuffer(0.24);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.22, cutoffStartHz: 900, cutoffEndHz: 2400, gain: 0.32, seed: 201 });
      addTone(b, { startSec: 0.01, durationSec: 0.14, freqStart: 300, freqEnd: 480, wave: 'sine', gain: 0.16 });
      return normalizeAndEncode(b, 0.55);
    },
    'environment/door-close.wav': () => {
      const b = createBuffer(0.22);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.18, cutoffStartHz: 2000, cutoffEndHz: 700, gain: 0.3, seed: 202 });
      addTone(b, { startSec: 0.12, durationSec: 0.08, freqStart: 260, freqEnd: 170, wave: 'sine', gain: 0.24 });
      return normalizeAndEncode(b, 0.55);
    },
    'environment/theme-switch.wav': () => {
      const b = createBuffer(0.36);
      addTone(b, { startSec: 0.0, durationSec: 0.22, freqStart: 440, freqEnd: 880, wave: 'sine', gain: 0.28, harmonic2: 0.2 });
      addTone(b, { startSec: 0.08, durationSec: 0.26, freqStart: 659.25, freqEnd: 1318.5, wave: 'triangle', gain: 0.26, releaseSec: 0.2 });
      return normalizeAndEncode(b, 0.65);
    },
  };
}

// ============================================================================
// THEME 2: CYBERPUNK-LAB (Synthwave Neon Sci-Fi)
// ============================================================================
function buildCyberpunkAudio() {
  return {
    'intro/startup-intro.wav': () => {
      const b = createBuffer(1.38);
      // Synthwave D-minor/Cyan rising arpeggio + sub bass
      const notes = [
        [0.0, 293.66, 0.2],
        [0.12, 440.0, 0.2],
        [0.24, 523.25, 0.2],
        [0.36, 659.25, 0.22],
        [0.5, 880.0, 0.8],
      ];
      for (const [t, f, d] of notes) {
        addTone(b, { startSec: t, durationSec: d, freqStart: f, wave: 'saw', gain: 0.26, detuneRatio: 0.008, releaseSec: d * 0.65 });
      }
      addTone(b, { startSec: 0.0, durationSec: 1.25, freqStart: 146.83, wave: 'saw', gain: 0.22, detuneRatio: 0.005, releaseSec: 0.6 });
      applyLowPass(b, 2600);
      return normalizeAndEncode(b, 0.72);
    },
    'agents/agent-working.wav': () => {
      const b = createBuffer(0.18);
      addTone(b, { startSec: 0.0, durationSec: 0.05, freqStart: 780, freqEnd: 920, wave: 'square', gain: 0.22 });
      addTone(b, { startSec: 0.06, durationSec: 0.07, freqStart: 1040, freqEnd: 980, wave: 'saw', gain: 0.2 });
      applyLowPass(b, 2800);
      return normalizeAndEncode(b, 0.58);
    },
    'agents/handoff-send.wav': () => {
      // Data packet beam-out ping
      const b = createBuffer(0.25);
      addTone(b, { startSec: 0.0, durationSec: 0.19, freqStart: 360, freqEnd: 1240, wave: 'saw', gain: 0.3, detuneRatio: 0.01 });
      addFilteredNoise(b, { startSec: 0.02, durationSec: 0.16, cutoffStartHz: 1400, cutoffEndHz: 3600, gain: 0.15, seed: 301 });
      applyLowPass(b, 3200);
      return normalizeAndEncode(b, 0.68);
    },
    'agents/handoff-receive.wav': () => {
      // Crisp cyber data lock-in double ping
      const b = createBuffer(0.27);
      addTone(b, { startSec: 0.0, durationSec: 0.07, freqStart: 880, wave: 'square', gain: 0.24 });
      addTone(b, { startSec: 0.08, durationSec: 0.17, freqStart: 1174.66, wave: 'saw', gain: 0.28, detuneRatio: 0.009, releaseSec: 0.12 });
      applyLowPass(b, 3000);
      return normalizeAndEncode(b, 0.68);
    },
    'agents/agent-alert.wav': () => {
      // Digital glitch alert pulse
      const b = createBuffer(0.42);
      addTone(b, { startSec: 0.0, durationSec: 0.11, freqStart: 622.25, freqEnd: 587.33, wave: 'saw', gain: 0.34, detuneRatio: 0.015 });
      addTone(b, { startSec: 0.14, durationSec: 0.07, freqStart: 415.3, wave: 'square', gain: 0.28 });
      addTone(b, { startSec: 0.24, durationSec: 0.15, freqStart: 311.13, freqEnd: 277.18, wave: 'saw', gain: 0.34 });
      applyLowPass(b, 2200);
      return normalizeAndEncode(b, 0.7);
    },
    'tasks/task-queued.wav': () => {
      const b = createBuffer(0.24);
      addTone(b, { startSec: 0.0, durationSec: 0.08, freqStart: 523.25, wave: 'square', gain: 0.24 });
      addTone(b, { startSec: 0.09, durationSec: 0.13, freqStart: 783.99, wave: 'saw', gain: 0.28, detuneRatio: 0.01 });
      applyLowPass(b, 2800);
      return normalizeAndEncode(b, 0.66);
    },
    'tasks/task-done.wav': () => {
      const b = createBuffer(0.9);
      addTone(b, { startSec: 0.0, durationSec: 0.13, freqStart: 440, wave: 'saw', gain: 0.26, detuneRatio: 0.008 });
      addTone(b, { startSec: 0.11, durationSec: 0.13, freqStart: 587.33, wave: 'saw', gain: 0.28, detuneRatio: 0.008 });
      addTone(b, { startSec: 0.22, durationSec: 0.15, freqStart: 880, wave: 'saw', gain: 0.3, detuneRatio: 0.008 });
      addTone(b, { startSec: 0.35, durationSec: 0.52, freqStart: 1174.66, wave: 'saw', gain: 0.32, detuneRatio: 0.01, releaseSec: 0.4 });
      addTone(b, { startSec: 0.35, durationSec: 0.52, freqStart: 587.33, wave: 'triangle', gain: 0.26, releaseSec: 0.4 });
      applyLowPass(b, 3200);
      return normalizeAndEncode(b, 0.72);
    },
    'tasks/task-failed.wav': () => {
      const b = createBuffer(0.62);
      addTone(b, { startSec: 0.0, durationSec: 0.2, freqStart: 440, freqEnd: 293.66, wave: 'saw', gain: 0.32, detuneRatio: 0.014 });
      addTone(b, { startSec: 0.22, durationSec: 0.36, freqStart: 277.18, freqEnd: 138.59, wave: 'saw', gain: 0.34, detuneRatio: 0.016, releaseSec: 0.24 });
      applyLowPass(b, 1900);
      return normalizeAndEncode(b, 0.7);
    },
    'tasks/task-stopped.wav': () => {
      const b = createBuffer(0.34);
      addTone(b, { startSec: 0.0, durationSec: 0.3, freqStart: 640, freqEnd: 140, wave: 'saw', gain: 0.3, releaseSec: 0.18 });
      applyLowPass(b, 1800);
      return normalizeAndEncode(b, 0.65);
    },
    'environment/door-open.wav': () => {
      // Pneumatic sci-fi airlock hiss
      const b = createBuffer(0.24);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.22, cutoffStartHz: 1800, cutoffEndHz: 4200, gain: 0.34, seed: 303 });
      addTone(b, { startSec: 0.0, durationSec: 0.16, freqStart: 220, freqEnd: 540, wave: 'saw', gain: 0.16 });
      applyLowPass(b, 3600);
      return normalizeAndEncode(b, 0.58);
    },
    'environment/door-close.wav': () => {
      const b = createBuffer(0.22);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.18, cutoffStartHz: 3400, cutoffEndHz: 900, gain: 0.32, seed: 304 });
      addTone(b, { startSec: 0.1, durationSec: 0.1, freqStart: 320, freqEnd: 130, wave: 'square', gain: 0.2 });
      applyLowPass(b, 2600);
      return normalizeAndEncode(b, 0.58);
    },
    'environment/theme-switch.wav': () => {
      const b = createBuffer(0.38);
      addTone(b, { startSec: 0.0, durationSec: 0.32, freqStart: 293.66, freqEnd: 1174.66, wave: 'saw', gain: 0.26, detuneRatio: 0.012, releaseSec: 0.22 });
      addTone(b, { startSec: 0.1, durationSec: 0.26, freqStart: 587.33, freqEnd: 880, wave: 'triangle', gain: 0.24, releaseSec: 0.2 });
      applyLowPass(b, 3400);
      return normalizeAndEncode(b, 0.66);
    },
  };
}

// ============================================================================
// THEME 3: COZY-LOFT (Warm Lo-Fi Rhodes / Marimba)
// ============================================================================
function buildCozyLoftAudio() {
  return {
    'intro/startup-intro.wav': () => {
      const b = createBuffer(1.36);
      // Warm Fmaj7 electric piano arpeggio (F4 - A4 - C5 - E5 - G5)
      const notes = [
        [0.0, 349.23, 0.65],
        [0.14, 440.0, 0.65],
        [0.28, 523.25, 0.68],
        [0.42, 659.25, 0.72],
        [0.56, 783.99, 0.76],
      ];
      for (const [t, f, d] of notes) {
        addTone(b, { startSec: t, durationSec: d, freqStart: f, wave: 'sine', gain: 0.3, harmonic2: 0.18, harmonic3: 0.06, attackSec: 0.015, releaseSec: d * 0.75 });
      }
      applyLowPass(b, 3200);
      return normalizeAndEncode(b, 0.7);
    },
    'agents/agent-working.wav': () => {
      const b = createBuffer(0.18);
      addTone(b, { startSec: 0.0, durationSec: 0.06, freqStart: 440, wave: 'sine', gain: 0.3, harmonic2: 0.12 });
      addTone(b, { startSec: 0.07, durationSec: 0.08, freqStart: 523.25, wave: 'sine', gain: 0.26 });
      return normalizeAndEncode(b, 0.56);
    },
    'agents/handoff-send.wav': () => {
      // Soft wooden marimba upward double-tap
      const b = createBuffer(0.24);
      addTone(b, { startSec: 0.0, durationSec: 0.09, freqStart: 392.0, freqEnd: 415.3, wave: 'sine', gain: 0.36, harmonic3: 0.12, releaseSec: 0.07 });
      addTone(b, { startSec: 0.07, durationSec: 0.15, freqStart: 587.33, wave: 'sine', gain: 0.34, harmonic2: 0.14, releaseSec: 0.12 });
      return normalizeAndEncode(b, 0.66);
    },
    'agents/handoff-receive.wav': () => {
      // Warm gentle desk bell chime
      const b = createBuffer(0.29);
      addTone(b, { startSec: 0.0, durationSec: 0.09, freqStart: 523.25, wave: 'sine', gain: 0.32, harmonic2: 0.15 });
      addTone(b, { startSec: 0.075, durationSec: 0.2, freqStart: 783.99, wave: 'sine', gain: 0.36, harmonic2: 0.22, harmonic3: 0.08, releaseSec: 0.16 });
      return normalizeAndEncode(b, 0.68);
    },
    'agents/agent-alert.wav': () => {
      const b = createBuffer(0.42);
      addTone(b, { startSec: 0.0, durationSec: 0.16, freqStart: 440, freqEnd: 415.3, wave: 'triangle', gain: 0.34, releaseSec: 0.11 });
      addTone(b, { startSec: 0.18, durationSec: 0.22, freqStart: 349.23, freqEnd: 329.63, wave: 'triangle', gain: 0.36, releaseSec: 0.15 });
      applyLowPass(b, 2000);
      return normalizeAndEncode(b, 0.68);
    },
    'tasks/task-queued.wav': () => {
      const b = createBuffer(0.24);
      addTone(b, { startSec: 0.0, durationSec: 0.1, freqStart: 392.0, wave: 'sine', gain: 0.32, harmonic2: 0.14 });
      addTone(b, { startSec: 0.08, durationSec: 0.14, freqStart: 523.25, wave: 'sine', gain: 0.34, harmonic2: 0.16 });
      return normalizeAndEncode(b, 0.65);
    },
    'tasks/task-done.wav': () => {
      const b = createBuffer(0.92);
      // Warm Rhodes resolution chord
      addTone(b, { startSec: 0.0, durationSec: 0.2, freqStart: 349.23, wave: 'sine', gain: 0.3, harmonic2: 0.15 });
      addTone(b, { startSec: 0.12, durationSec: 0.22, freqStart: 440.0, wave: 'sine', gain: 0.32, harmonic2: 0.15 });
      addTone(b, { startSec: 0.24, durationSec: 0.24, freqStart: 523.25, wave: 'sine', gain: 0.34, harmonic2: 0.16 });
      addTone(b, { startSec: 0.36, durationSec: 0.54, freqStart: 698.46, wave: 'sine', gain: 0.36, harmonic2: 0.2, releaseSec: 0.42 });
      addTone(b, { startSec: 0.36, durationSec: 0.54, freqStart: 523.25, wave: 'sine', gain: 0.24, releaseSec: 0.42 });
      applyLowPass(b, 3000);
      return normalizeAndEncode(b, 0.7);
    },
    'tasks/task-failed.wav': () => {
      const b = createBuffer(0.62);
      addTone(b, { startSec: 0.0, durationSec: 0.2, freqStart: 349.23, wave: 'sine', gain: 0.34, harmonic2: 0.12 });
      addTone(b, { startSec: 0.2, durationSec: 0.2, freqStart: 311.13, wave: 'sine', gain: 0.34, harmonic2: 0.12 });
      addTone(b, { startSec: 0.4, durationSec: 0.2, freqStart: 261.63, wave: 'sine', gain: 0.36, releaseSec: 0.15 });
      applyLowPass(b, 1800);
      return normalizeAndEncode(b, 0.68);
    },
    'tasks/task-stopped.wav': () => {
      const b = createBuffer(0.32);
      addTone(b, { startSec: 0.0, durationSec: 0.28, freqStart: 392.0, freqEnd: 220.0, wave: 'sine', gain: 0.36, releaseSec: 0.18 });
      return normalizeAndEncode(b, 0.64);
    },
    'environment/door-open.wav': () => {
      // Soft wooden loft door click & gentle glide
      const b = createBuffer(0.22);
      addTone(b, { startSec: 0.0, durationSec: 0.04, freqStart: 280, freqEnd: 180, wave: 'triangle', gain: 0.32 });
      addFilteredNoise(b, { startSec: 0.02, durationSec: 0.18, cutoffStartHz: 600, cutoffEndHz: 1400, gain: 0.24, seed: 401 });
      return normalizeAndEncode(b, 0.54);
    },
    'environment/door-close.wav': () => {
      const b = createBuffer(0.2);
      addFilteredNoise(b, { startSec: 0.0, durationSec: 0.14, cutoffStartHz: 1200, cutoffEndHz: 500, gain: 0.22, seed: 402 });
      addTone(b, { startSec: 0.11, durationSec: 0.07, freqStart: 210, freqEnd: 130, wave: 'triangle', gain: 0.34 });
      return normalizeAndEncode(b, 0.56);
    },
    'environment/theme-switch.wav': () => {
      const b = createBuffer(0.38);
      addTone(b, { startSec: 0.0, durationSec: 0.24, freqStart: 349.23, wave: 'sine', gain: 0.28, harmonic2: 0.16 });
      addTone(b, { startSec: 0.08, durationSec: 0.28, freqStart: 523.25, wave: 'sine', gain: 0.3, harmonic2: 0.2, releaseSec: 0.22 });
      addTone(b, { startSec: 0.15, durationSec: 0.22, freqStart: 659.25, wave: 'sine', gain: 0.26, releaseSec: 0.18 });
      return normalizeAndEncode(b, 0.65);
    },
  };
}

// ============================================================================
// GLOBAL UI SOUNDS (Shared Across Themes)
// ============================================================================
function buildGlobalUiAudio() {
  return {
    'ui/button-click.wav': () => {
      const b = createBuffer(0.055);
      addTone(b, { startSec: 0.0, durationSec: 0.045, freqStart: 980, freqEnd: 620, wave: 'sine', gain: 0.32, attackSec: 0.003, releaseSec: 0.03 });
      return normalizeAndEncode(b, 0.5);
    },
    'ui/toggle-sound.wav': () => {
      const b = createBuffer(0.13);
      addTone(b, { startSec: 0.0, durationSec: 0.055, freqStart: 587.33, wave: 'sine', gain: 0.3 });
      addTone(b, { startSec: 0.05, durationSec: 0.075, freqStart: 880, wave: 'triangle', gain: 0.32 });
      return normalizeAndEncode(b, 0.56);
    },
  };
}

const SHARED_CUES_MANIFEST = {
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
};

const AUDIO_THEMES = [
  { id: 'software-house', name: 'Software House Studio', style: 'Clean 16-bit/32-bit Tech Studio', build: buildSoftwareHouseAudio },
  { id: 'cyberpunk-lab', name: 'Cyberpunk Neon Lab', style: 'Synthwave Neon Sci-Fi', build: buildCyberpunkAudio },
  { id: 'cozy-loft', name: 'Cozy Warm Loft', style: 'Warm Lo-Fi Rhodes & Marimba', build: buildCozyLoftAudio },
];

function writeAudioFile(relativePath, buffer) {
  const fullPath = path.join(OUTPUT_ROOT, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);
}

function buildAudioReadmeMarkdown() {
  return `# Poh-company Multi-Theme Pixel Audio Assets

โฟลเดอร์นี้เก็บไฟล์เสียง **16-bit Mono PCM \`.wav\` (22050 Hz)** ที่สังเคราะห์ภายในโปรเจกต์ทั้งหมดด้วย Pure Node.js โดยจัดโครงสร้างแยกตามธีมฐานเหมือนฝั่งรูปภาพ (\`public/assets/office/\`) เพื่อให้หาง่าย, เปลี่ยนไฟล์ทับเองได้ทันที และรองรับการเพิ่มธีมเสียงใหม่ในอนาคต

---

## โครงสร้างโฟลเดอร์

\`\`\`text
apps/web/public/assets/audio/
├── README.md
├── themes/
│   ├── software-house/        # โทน Clean Tech Studio (ค่าเริ่มต้น)
│   ├── cyberpunk-lab/         # โทน Synthwave Neon Sci-Fi
│   └── cozy-loft/             # โทน Warm Lo-Fi Rhodes / Marimba
│       ├── audio.manifest.json
│       ├── intro/
│       │   └── startup-intro.wav
│       ├── agents/
│       │   ├── agent-working.wav
│       │   ├── handoff-send.wav
│       │   ├── handoff-receive.wav
│       │   └── agent-alert.wav
│       ├── tasks/
│       │   ├── task-queued.wav
│       │   ├── task-done.wav
│       │   ├── task-failed.wav
│       │   └── task-stopped.wav
│       └── environment/
│           ├── door-open.wav
│           ├── door-close.wav
│           └── theme-switch.wav
└── ui/
    ├── button-click.wav
    └── toggle-sound.wav
\`\`\`

---

## รายการ Sound Cue ทั้งหมด

| Cue Key | Relative Path | จังหวะที่เล่น |
| --- | --- | --- |
| \`intro\` | \`intro/startup-intro.wav\` | เปิดเว็บเข้าครั้งแรกต่อเซสชัน (เปิด/ปิดแยกได้ใน Settings) |
| \`agent:working\` | \`agents/agent-working.wav\` | พนักงานเริ่มทำงาน / พิมพ์งาน |
| \`handoff:send\` | \`agents/handoff-send.wav\` | พนักงานเริ่มเดินส่งซองงานออก (\`agent:handoff\`) |
| \`handoff:receive\` | \`agents/handoff-receive.wav\` | พนักงานเดินถือซองถึงโต๊ะปลายทางส่งมอบงาน |
| \`agent:alert\` | \`agents/agent-alert.wav\` | พนักงานแจ้งเตือน / ชนเพดานลูป |
| \`task:queued\` | \`tasks/task-queued.wav\` | สั่งสร้างโปรเจกต์ใหม่ หรือส่ง Revision เข้าคิว |
| \`task:done\` | \`tasks/task-done.wav\` | โปรเจกต์เสร็จสมบูรณ์ครบวงจร |
| \`task:failed\` | \`tasks/task-failed.wav\` | โปรเจกต์ล้มเหลว (\`status = failed\`) |
| \`task:stopped\` | \`tasks/task-stopped.wav\` | กด Pause หรือโปรเจกต์หยุดพัก (\`status = paused\`) |
| \`door:open\` | \`environment/door-open.wav\` | ประตูห้องกระจก CEO เลื่อนเปิดอัตโนมัติ |
| \`door:close\` | \`environment/door-close.wav\` | ประตูห้องกระจก CEO เลื่อนปิดอัตโนมัติ |
| \`theme:switch\` | \`environment/theme-switch.wav\` | กดสลับธีมฐานบนฉาก PixiJS |
| \`ui:click\` | \`ui/button-click.wav\` | เสียงคลิก UI สั้นๆ |
| \`ui:toggle\` | \`ui/toggle-sound.wav\` | เสียงสลับปุ่มเปิด/ปิดเสียง |

---

## วิธีเปลี่ยนไฟล์เสียงเอง & เพิ่มธีมเสียงใหม่
1. **เปลี่ยนเสียงเอง (Drop-in):** นำไฟล์ \`.wav\` (แนะนำ 16-bit PCM, 22050 Hz หรือ 44100 Hz) มาวางทับชื่อไฟล์เดิมได้เลย เช่น เปลี่ยนเสียงอินโทรของธีมหลักที่ \`themes/software-house/intro/startup-intro.wav\` แล้วรีเฟรชหน้าเว็บ
2. **รีเจนชุดเสียงมาตรฐานกลับมา:** รัน \`pnpm --filter @poh-company/web assets:audio\`
3. **เพิ่มธีมเสียงใหม่ในอนาคต:** คัดลอกโฟลเดอร์ \`themes/software-house/\` เป็น \`themes/<new-theme-id>/\` ให้ชื่อตรงกับ \`OfficeThemeId\` ใน \`office-theme-registry.ts\` ระบบจะโหลดเสียงของธีมใหม่อัตโนมัติทันที
`;
}

function main() {
  let wavCount = 0;

  for (const theme of AUDIO_THEMES) {
    const builders = theme.build();
    for (const [relPath, buildFn] of Object.entries(builders)) {
      writeAudioFile(`themes/${theme.id}/${relPath}`, buildFn());
      wavCount += 1;
    }

    const manifest = {
      id: theme.id,
      name: theme.name,
      style: theme.style,
      sampleRate: SAMPLE_RATE,
      cues: SHARED_CUES_MANIFEST,
    };
    writeAudioFile(
      `themes/${theme.id}/audio.manifest.json`,
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
    );
  }

  const uiBuilders = buildGlobalUiAudio();
  for (const [relPath, buildFn] of Object.entries(uiBuilders)) {
    writeAudioFile(relPath, buildFn());
    wavCount += 1;
  }

  writeAudioFile('README.md', Buffer.from(buildAudioReadmeMarkdown(), 'utf8'));

  console.log(
    `[assets:audio] Generated ${wavCount} PCM WAV files across ${AUDIO_THEMES.length} themes + ui/ + manifests + README.md in ${OUTPUT_ROOT}`,
  );
}

main();
