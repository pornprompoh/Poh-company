#!/usr/bin/env node
/**
 * Deterministic Pure Node.js 16-bit PCM WAV Synthesizer (Zero External Dependencies)
 * Generates cohesive multi-theme game SFX & Seamless-Loop BGM in apps/web/public/assets/audio/ for:
 *   - themes/software-house/  (Clean 16-bit/32-bit Tech Studio)
 *   - themes/cyberpunk-lab/   (Synthwave Neon Sci-Fi)
 *   - themes/cozy-loft/       (Warm Lo-Fi Rhodes / Marimba)
 *   - ui/                     (Shared crisp UI sounds)
 *   - bgm/                    (3 Bar-Aligned Seamless-Loop Background Music Tracks)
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

// Shared Footstep & Interaction SFX Builders (Soft, Non-Intrusive)
function buildFootstepWoodWav(baseHz = 220, seed = 501) {
  const b = createBuffer(0.06);
  // Warm hollow wooden knock (low-mid thump + faint brush transient)
  addTone(b, {
    startSec: 0.0,
    durationSec: 0.048,
    freqStart: baseHz * 1.35,
    freqEnd: baseHz * 0.72,
    wave: 'sine',
    gain: 0.42,
    harmonic2: 0.14,
    attackSec: 0.003,
    releaseSec: 0.04,
  });
  addFilteredNoise(b, {
    startSec: 0.0,
    durationSec: 0.03,
    cutoffStartHz: 780,
    cutoffEndHz: 320,
    gain: 0.16,
    attackSec: 0.002,
    releaseSec: 0.024,
    seed,
  });
  applyLowPass(b, 1400);
  return normalizeAndEncode(b, 0.42);
}

function buildFootstepTileWav(cutoffHz = 1150, seed = 502) {
  const b = createBuffer(0.05);
  // Crisp soft studio tile step (short filtered click + light shoe tap)
  addFilteredNoise(b, {
    startSec: 0.0,
    durationSec: 0.036,
    cutoffStartHz: cutoffHz,
    cutoffEndHz: cutoffHz * 0.55,
    gain: 0.34,
    attackSec: 0.002,
    releaseSec: 0.028,
    seed,
  });
  addTone(b, {
    startSec: 0.0,
    durationSec: 0.028,
    freqStart: 520,
    freqEnd: 290,
    wave: 'triangle',
    gain: 0.18,
    attackSec: 0.002,
    releaseSec: 0.022,
  });
  applyLowPass(b, 2200);
  return normalizeAndEncode(b, 0.38);
}

function buildInteractBuffWav(notes, wave = 'triangle') {
  const b = createBuffer(0.22);
  notes.forEach((freq, idx) => {
    addTone(b, {
      startSec: idx * 0.052,
      durationSec: 0.11,
      freqStart: freq,
      wave,
      gain: 0.28 + idx * 0.03,
      harmonic2: 0.18,
      attackSec: 0.006,
      releaseSec: 0.075,
    });
  });
  applyLowPass(b, 3200);
  return normalizeAndEncode(b, 0.58);
}

function buildInteractGreetWav(f1 = 587.33, f2 = 880.0, wave = 'sine') {
  const b = createBuffer(0.17);
  addTone(b, {
    startSec: 0.0,
    durationSec: 0.068,
    freqStart: f1,
    freqEnd: f1 * 1.08,
    wave,
    gain: 0.34,
    harmonic2: 0.14,
    attackSec: 0.005,
    releaseSec: 0.045,
  });
  addTone(b, {
    startSec: 0.058,
    durationSec: 0.1,
    freqStart: f2,
    freqEnd: f2 * 1.04,
    wave,
    gain: 0.36,
    harmonic2: 0.18,
    attackSec: 0.005,
    releaseSec: 0.07,
  });
  applyLowPass(b, 3400);
  return normalizeAndEncode(b, 0.56);
}

function buildWarpInWav(rootHz, wave = 'triangle', sparkleSeed = 601) {
  // ~0.55s pixel teleport arrival shimmer + warm landing chime
  const b = createBuffer(0.56);
  addFilteredNoise(b, {
    startSec: 0.0,
    durationSec: 0.34,
    cutoffStartHz: 500,
    cutoffEndHz: 3600,
    gain: 0.14,
    seed: sparkleSeed,
  });
  addTone(b, {
    startSec: 0.02,
    durationSec: 0.36,
    freqStart: rootHz * 0.5,
    freqEnd: rootHz * 2.0,
    wave,
    gain: 0.28,
    harmonic2: 0.22,
    attackSec: 0.02,
    releaseSec: 0.16,
  });
  // Crisp sparkle notes during beam materialization
  const steps = [1.0, 1.25, 1.5, 2.0];
  steps.forEach((ratio, idx) => {
    addTone(b, {
      startSec: 0.08 + idx * 0.07,
      durationSec: 0.16,
      freqStart: rootHz * ratio,
      wave: 'sine',
      gain: 0.2,
      harmonic2: 0.16,
      attackSec: 0.006,
      releaseSec: 0.12,
    });
  });
  // Soft landing chime
  addTone(b, {
    startSec: 0.34,
    durationSec: 0.2,
    freqStart: rootHz * 2.0,
    wave: 'triangle',
    gain: 0.24,
    harmonic2: 0.18,
    attackSec: 0.008,
    releaseSec: 0.16,
  });
  applyLowPass(b, 4800);
  return normalizeAndEncode(b, 0.64);
}

function buildWarpOutWav(rootHz, wave = 'triangle', sparkleSeed = 611) {
  // ~0.50s brief charge + fast upward beam zip departure
  const b = createBuffer(0.5);
  addTone(b, {
    startSec: 0.0,
    durationSec: 0.14,
    freqStart: rootHz * 1.25,
    freqEnd: rootHz * 0.9,
    wave: 'sine',
    gain: 0.22,
    attackSec: 0.008,
    releaseSec: 0.08,
  });
  addFilteredNoise(b, {
    startSec: 0.1,
    durationSec: 0.34,
    cutoffStartHz: 900,
    cutoffEndHz: 4600,
    gain: 0.16,
    seed: sparkleSeed,
  });
  addTone(b, {
    startSec: 0.1,
    durationSec: 0.36,
    freqStart: rootHz * 0.75,
    freqEnd: rootHz * 3.0,
    wave,
    gain: 0.3,
    harmonic2: 0.24,
    attackSec: 0.015,
    releaseSec: 0.16,
  });
  addTone(b, {
    startSec: 0.24,
    durationSec: 0.22,
    freqStart: rootHz * 1.5,
    freqEnd: rootHz * 3.5,
    wave: 'sine',
    gain: 0.18,
    attackSec: 0.01,
    releaseSec: 0.15,
  });
  applyLowPass(b, 5200);
  return normalizeAndEncode(b, 0.64);
}

function buildMailboxSendWav(baseHz, wave = 'sine') {
  // ~0.24s soft envelope drop + warm confirmation chime
  const b = createBuffer(0.25);
  addTone(b, {
    startSec: 0.0,
    durationSec: 0.065,
    freqStart: baseHz * 0.85,
    freqEnd: baseHz * 0.65,
    wave: 'triangle',
    gain: 0.26,
    attackSec: 0.004,
    releaseSec: 0.045,
  });
  addTone(b, {
    startSec: 0.055,
    durationSec: 0.09,
    freqStart: baseHz * 1.25,
    wave,
    gain: 0.3,
    harmonic2: 0.16,
    attackSec: 0.005,
    releaseSec: 0.06,
  });
  addTone(b, {
    startSec: 0.11,
    durationSec: 0.13,
    freqStart: baseHz * 1.5,
    wave,
    gain: 0.32,
    harmonic2: 0.2,
    attackSec: 0.006,
    releaseSec: 0.1,
  });
  applyLowPass(b, 4200);
  return normalizeAndEncode(b, 0.62);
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
    'environment/footstep-wood.wav': () => buildFootstepWoodWav(220, 501),
    'environment/footstep-tile.wav': () => buildFootstepTileWav(1120, 502),
    'environment/interact-buff.wav': () => buildInteractBuffWav([523.25, 659.25, 987.77], 'triangle'),
    'environment/interact-greet.wav': () => buildInteractGreetWav(587.33, 880.0, 'sine'),
    'environment/warp-in.wav': () => buildWarpInWav(523.25, 'triangle', 601),
    'environment/warp-out.wav': () => buildWarpOutWav(523.25, 'triangle', 611),
    'environment/mailbox-send.wav': () => buildMailboxSendWav(587.33, 'triangle'),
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
    'environment/footstep-wood.wav': () => buildFootstepWoodWav(240, 511),
    'environment/footstep-tile.wav': () => buildFootstepTileWav(1320, 512),
    'environment/interact-buff.wav': () => buildInteractBuffWav([440.0, 659.25, 1174.66], 'saw'),
    'environment/interact-greet.wav': () => buildInteractGreetWav(659.25, 987.77, 'triangle'),
    'environment/warp-in.wav': () => buildWarpInWav(440.0, 'saw', 602),
    'environment/warp-out.wav': () => buildWarpOutWav(440.0, 'saw', 612),
    'environment/mailbox-send.wav': () => buildMailboxSendWav(659.25, 'triangle'),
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
    'environment/footstep-wood.wav': () => buildFootstepWoodWav(195, 521),
    'environment/footstep-tile.wav': () => buildFootstepTileWav(980, 522),
    'environment/interact-buff.wav': () => buildInteractBuffWav([392.0, 523.25, 783.99], 'sine'),
    'environment/interact-greet.wav': () => buildInteractGreetWav(523.25, 698.46, 'sine'),
    'environment/warp-in.wav': () => buildWarpInWav(392.0, 'sine', 603),
    'environment/warp-out.wav': () => buildWarpOutWav(392.0, 'sine', 613),
    'environment/mailbox-send.wav': () => buildMailboxSendWav(523.25, 'sine'),
  };
}

// ============================================================================
// SEAMLESS-LOOP BGM SYNTHESIS (8-Bar Bar-Aligned 16-bit Mono PCM WAV)
// ============================================================================
function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function addWrappedTone(buf, opts) {
  const {
    startSec = 0,
    durationSec = 0.5,
    freqStart = 440,
    freqEnd = freqStart,
    wave = 'sine',
    gain = 0.2,
    attackSec = 0.02,
    releaseSec = Math.min(0.25, durationSec * 0.5),
    detuneRatio = 0,
    harmonic2 = 0,
    harmonic3 = 0,
    tremoloHz = 0,
    tremoloDepth = 0,
  } = opts;

  const len = buf.length;
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const totalSamples = Math.max(1, Math.ceil(durationSec * SAMPLE_RATE));
  let phase1 = 0;
  let phase2 = 0;

  for (let n = 0; n < totalSamples; n += 1) {
    const t = n / SAMPLE_RATE;
    const progress = Math.min(1, t / durationSec);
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

    let env = envelope(t, durationSec, attackSec, releaseSec);
    if (tremoloHz > 0 && tremoloDepth > 0) {
      env *= 1 - tremoloDepth * 0.5 * (1 - Math.cos(2 * Math.PI * tremoloHz * t));
    }

    const wrappedIdx = (((startIdx + n) % len) + len) % len;
    buf[wrappedIdx] += s * gain * env;
  }
}

function addWrappedNoise(buf, opts) {
  const {
    startSec = 0,
    durationSec = 0.05,
    gain = 0.06,
    cutoffHz = 3200,
    attackSec = 0.004,
    releaseSec = 0.035,
    seed = 777,
  } = opts;

  const rng = createRng(seed);
  const len = buf.length;
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const totalSamples = Math.max(1, Math.ceil(durationSec * SAMPLE_RATE));
  const rc = 1 / (2 * Math.PI * Math.max(100, cutoffHz));
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);
  let lp = 0;

  for (let n = 0; n < totalSamples; n += 1) {
    const t = n / SAMPLE_RATE;
    lp = lp + alpha * (rng() - lp);
    const hp = rng() - lp; // Crisp soft brush/hi-hat shimmer
    const env = envelope(t, durationSec, attackSec, releaseSec);
    const wrappedIdx = (((startIdx + n) % len) + len) % len;
    buf[wrappedIdx] += hp * gain * env;
  }
}

function addWrappedSoftKick(buf, startSec, gain = 0.16) {
  addWrappedTone(buf, {
    startSec,
    durationSec: 0.16,
    freqStart: 108,
    freqEnd: 48,
    wave: 'sine',
    gain,
    attackSec: 0.006,
    releaseSec: 0.13,
  });
}

/**
 * Circular 1-pole low-pass filter:
 * Pre-warms filter state on the tail of the loop so sample[0] continues smoothly from sample[N-1]
 * with zero loop-boundary step or click.
 */
function applyCircularLowPass(buf, cutoffHz) {
  const rc = 1 / (2 * Math.PI * Math.max(100, cutoffHz));
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);

  // Pre-warm from the last ~0.5s of the buffer
  const warmCount = Math.min(buf.length, Math.floor(SAMPLE_RATE * 0.5));
  let state = 0;
  for (let i = buf.length - warmCount; i < buf.length; i += 1) {
    state = state + alpha * (buf[i] - state);
  }
  for (let i = 0; i < buf.length; i += 1) {
    state = state + alpha * (buf[i] - state);
    buf[i] = state;
  }
}

function removeDcOffset(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i += 1) {
    sum += buf[i];
  }
  const mean = sum / buf.length;
  for (let i = 0; i < buf.length; i += 1) {
    buf[i] -= mean;
  }
}

function buildStudioFocusBgm() {
  // 96 BPM, 8 bars (32 beats) => exact 20.000s (441,000 samples)
  const bpm = 96;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const totalSamples = Math.round(barSec * 8 * SAMPLE_RATE);
  const b = new Float32Array(totalSamples);

  // Cmaj7 -> Am7 -> Fmaj7 -> G6 -> Cmaj7 -> Em7 -> Dm7 -> G9sus4
  const chords = [
    { bass: 48, notes: [60, 64, 67, 71] },
    { bass: 45, notes: [57, 60, 64, 67] },
    { bass: 41, notes: [53, 57, 60, 64] },
    { bass: 43, notes: [55, 59, 62, 64] },
    { bass: 48, notes: [60, 64, 67, 71] },
    { bass: 40, notes: [52, 55, 59, 62] },
    { bass: 38, notes: [50, 53, 57, 60] },
    { bass: 43, notes: [55, 60, 62, 65] },
  ];

  // Sparse chill 16-bit bell melody [barIndex, beatOffset, midi, durationBeats]
  const melody = [
    [0, 0.5, 76, 1.2],
    [0, 2.0, 74, 0.9],
    [0, 3.0, 72, 1.3],
    [1, 1.0, 71, 1.4],
    [1, 3.0, 67, 1.2],
    [2, 0.5, 69, 1.3],
    [2, 2.0, 72, 1.1],
    [2, 3.5, 74, 0.9],
    [3, 1.0, 71, 1.8],
    [4, 0.5, 76, 1.1],
    [4, 2.0, 79, 1.2],
    [4, 3.5, 76, 0.9],
    [5, 1.0, 74, 1.4],
    [5, 2.5, 71, 1.4],
    [6, 0.5, 72, 1.2],
    [6, 2.0, 69, 1.1],
    [6, 3.25, 72, 1.0],
    [7, 1.0, 74, 2.2],
  ];

  for (let bar = 0; bar < 8; bar += 1) {
    const barStart = bar * barSec;
    const chord = chords[bar];

    // Electric piano warm sustained chord + gentle re-articulation on beat 2.5
    chord.notes.forEach((midi, idx) => {
      addWrappedTone(b, {
        startSec: barStart + idx * 0.028,
        durationSec: barSec * 0.98,
        freqStart: midiToHz(midi),
        wave: 'sine',
        gain: 0.11,
        harmonic2: 0.22,
        harmonic3: 0.05,
        attackSec: 0.035,
        releaseSec: 0.65,
        tremoloHz: 3.2,
        tremoloDepth: 0.12,
      });
    });

    // Smooth sub-bass root + soft fifth anticipation
    addWrappedTone(b, {
      startSec: barStart,
      durationSec: beatSec * 2.8,
      freqStart: midiToHz(chord.bass),
      wave: 'sine',
      gain: 0.22,
      harmonic2: 0.1,
      attackSec: 0.025,
      releaseSec: 0.35,
    });
    addWrappedTone(b, {
      startSec: barStart + beatSec * 3.0,
      durationSec: beatSec * 0.95,
      freqStart: midiToHz(chord.bass + 7),
      wave: 'sine',
      gain: 0.14,
      attackSec: 0.02,
      releaseSec: 0.22,
    });

    // Soft rhythmic pulse: feather kick + light off-beat tech hi-hat
    addWrappedSoftKick(b, barStart, 0.14);
    addWrappedSoftKick(b, barStart + beatSec * 2.5, 0.1);
    for (let step = 0; step < 8; step += 1) {
      if (step % 2 === 1) {
        addWrappedNoise(b, {
          startSec: barStart + step * (beatSec * 0.5),
          durationSec: 0.04,
          gain: step === 3 || step === 7 ? 0.045 : 0.03,
          cutoffHz: 3600,
          seed: 1000 + bar * 16 + step,
        });
      }
    }
  }

  for (const [bar, beatOffset, midi, durBeats] of melody) {
    addWrappedTone(b, {
      startSec: bar * barSec + beatOffset * beatSec,
      durationSec: durBeats * beatSec,
      freqStart: midiToHz(midi),
      wave: 'triangle',
      gain: 0.095,
      harmonic2: 0.18,
      attackSec: 0.014,
      releaseSec: durBeats * beatSec * 0.72,
    });
  }

  applyCircularLowPass(b, 2700);
  removeDcOffset(b);
  return normalizeAndEncode(b, 0.48);
}

function buildNeonNightshiftBgm() {
  // 100 BPM, 8 bars (32 beats) => exact 19.200s (423,360 samples)
  const bpm = 100;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const totalSamples = Math.round(barSec * 8 * SAMPLE_RATE);
  const b = new Float32Array(totalSamples);

  // Dm9 -> Bbmaj7 -> Cadd9 -> Am7 -> Dm9 -> Gm7 -> Bbmaj7 -> A7sus4
  const chords = [
    { bass: 38, pad: [50, 53, 57, 60, 64], arp: [62, 65, 69, 72] },
    { bass: 34, pad: [46, 50, 53, 57], arp: [58, 62, 65, 69] },
    { bass: 36, pad: [48, 52, 55, 62], arp: [60, 64, 67, 74] },
    { bass: 33, pad: [45, 48, 52, 55], arp: [57, 60, 64, 67] },
    { bass: 38, pad: [50, 53, 57, 60, 64], arp: [62, 65, 69, 76] },
    { bass: 43, pad: [55, 58, 62, 65], arp: [67, 70, 74, 77] },
    { bass: 34, pad: [46, 50, 53, 57], arp: [58, 62, 65, 72] },
    { bass: 33, pad: [45, 50, 52, 55], arp: [57, 62, 64, 69] },
  ];

  for (let bar = 0; bar < 8; bar += 1) {
    const barStart = bar * barSec;
    const chord = chords[bar];

    // Warm detuned synthwave pad (heavily filtered later for velvet warmth)
    for (const midi of chord.pad) {
      addWrappedTone(b, {
        startSec: barStart,
        durationSec: barSec * 1.06,
        freqStart: midiToHz(midi),
        wave: 'saw',
        gain: 0.055,
        detuneRatio: 0.0055,
        attackSec: 0.28,
        releaseSec: 0.55,
      });
    }

    // Driving 8th-note smooth synth bass
    for (let step = 0; step < 8; step += 1) {
      const bassNote = step === 6 ? chord.bass + 12 : chord.bass;
      addWrappedTone(b, {
        startSec: barStart + step * (beatSec * 0.5),
        durationSec: beatSec * 0.46,
        freqStart: midiToHz(bassNote),
        wave: 'triangle',
        gain: step % 2 === 0 ? 0.19 : 0.14,
        harmonic2: 0.2,
        attackSec: 0.01,
        releaseSec: 0.12,
      });
    }

    // Dreamy sci-fi synth arpeggio (gentle 8th-note pattern)
    const arpPattern = [0, 1, 2, 3, 2, 1, 3, 2];
    for (let step = 0; step < 8; step += 1) {
      const midi = chord.arp[arpPattern[step]];
      addWrappedTone(b, {
        startSec: barStart + step * (beatSec * 0.5),
        durationSec: beatSec * 0.65,
        freqStart: midiToHz(midi),
        wave: 'saw',
        gain: step % 2 === 0 ? 0.068 : 0.052,
        detuneRatio: 0.004,
        attackSec: 0.012,
        releaseSec: beatSec * 0.45,
      });
    }

    // Subtle neon pulse kick & airy hats
    addWrappedSoftKick(b, barStart, 0.15);
    addWrappedSoftKick(b, barStart + beatSec * 2, 0.13);
    addWrappedNoise(b, {
      startSec: barStart + beatSec,
      durationSec: 0.055,
      gain: 0.036,
      cutoffHz: 2800,
      seed: 2000 + bar * 4,
    });
    addWrappedNoise(b, {
      startSec: barStart + beatSec * 3,
      durationSec: 0.055,
      gain: 0.038,
      cutoffHz: 2800,
      seed: 2001 + bar * 4,
    });
  }

  applyCircularLowPass(b, 2100);
  removeDcOffset(b);
  return normalizeAndEncode(b, 0.49);
}

function buildWarmCoffeeLoftBgm() {
  // 84 BPM, 8 bars (32 beats) => exact 22.857142...s (504,000 exact samples)
  const bpm = 84;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const totalSamples = Math.round(barSec * 8 * SAMPLE_RATE);
  const b = new Float32Array(totalSamples);

  // Fmaj7 -> Dm9 -> Gm7 -> C9 -> Fmaj7 -> Am7 -> Bbmaj7 -> C7sus4
  const chords = [
    { bass: 41, notes: [53, 57, 60, 64] },
    { bass: 38, notes: [50, 53, 57, 60, 64] },
    { bass: 43, notes: [55, 58, 62, 65] },
    { bass: 36, notes: [48, 52, 58, 62] },
    { bass: 41, notes: [53, 57, 60, 64] },
    { bass: 45, notes: [57, 60, 64, 67] },
    { bass: 34, notes: [46, 50, 53, 57] },
    { bass: 36, notes: [48, 53, 55, 58] },
  ];

  // Cozy wooden marimba call-and-response [bar, beatOffset, midi, durationBeats]
  const marimba = [
    [0, 1.0, 69, 0.7],
    [0, 1.75, 72, 0.8],
    [0, 3.0, 74, 0.9],
    [1, 1.5, 72, 0.8],
    [1, 2.5, 69, 1.0],
    [2, 1.0, 70, 0.7],
    [2, 2.0, 74, 0.8],
    [2, 3.25, 72, 0.8],
    [3, 1.0, 67, 1.2],
    [4, 0.75, 69, 0.7],
    [4, 1.75, 72, 0.8],
    [4, 3.0, 76, 1.0],
    [5, 1.5, 74, 0.8],
    [5, 2.5, 72, 0.9],
    [6, 1.0, 70, 0.8],
    [6, 2.25, 69, 0.9],
    [7, 1.0, 67, 0.8],
    [7, 2.5, 70, 1.1],
  ];

  for (let bar = 0; bar < 8; bar += 1) {
    const barStart = bar * barSec;
    const chord = chords[bar];

    // Warm Rhodes chord strum on beat 1 and gentle comp on beat 3
    chord.notes.forEach((midi, idx) => {
      addWrappedTone(b, {
        startSec: barStart + idx * 0.032,
        durationSec: beatSec * 2.75,
        freqStart: midiToHz(midi),
        wave: 'sine',
        gain: 0.115,
        harmonic2: 0.18,
        harmonic3: 0.04,
        attackSec: 0.04,
        releaseSec: 0.65,
        tremoloHz: 2.6,
        tremoloDepth: 0.14,
      });
      addWrappedTone(b, {
        startSec: barStart + beatSec * 2.5 + idx * 0.025,
        durationSec: beatSec * 1.6,
        freqStart: midiToHz(midi),
        wave: 'sine',
        gain: 0.085,
        harmonic2: 0.15,
        attackSec: 0.035,
        releaseSec: 0.5,
      });
    });

    // Warm upright lo-fi bass
    addWrappedTone(b, {
      startSec: barStart,
      durationSec: beatSec * 2.1,
      freqStart: midiToHz(chord.bass),
      wave: 'sine',
      gain: 0.23,
      harmonic2: 0.08,
      attackSec: 0.022,
      releaseSec: 0.4,
    });
    addWrappedTone(b, {
      startSec: barStart + beatSec * 2.5,
      durationSec: beatSec * 1.3,
      freqStart: midiToHz(chord.bass + 7),
      wave: 'sine',
      gain: 0.16,
      attackSec: 0.02,
      releaseSec: 0.32,
    });

    // Soft cafe brush on beats 2 & 4 + warm kick on 1
    addWrappedSoftKick(b, barStart, 0.13);
    addWrappedNoise(b, {
      startSec: barStart + beatSec,
      durationSec: 0.085,
      gain: 0.034,
      cutoffHz: 2100,
      attackSec: 0.012,
      releaseSec: 0.06,
      seed: 3000 + bar * 4,
    });
    addWrappedNoise(b, {
      startSec: barStart + beatSec * 3,
      durationSec: 0.085,
      gain: 0.036,
      cutoffHz: 2100,
      attackSec: 0.012,
      releaseSec: 0.06,
      seed: 3001 + bar * 4,
    });
  }

  for (const [bar, beatOffset, midi, durBeats] of marimba) {
    addWrappedTone(b, {
      startSec: bar * barSec + beatOffset * beatSec,
      durationSec: durBeats * beatSec,
      freqStart: midiToHz(midi),
      wave: 'sine',
      gain: 0.11,
      harmonic3: 0.14,
      attackSec: 0.008,
      releaseSec: durBeats * beatSec * 0.8,
    });
  }

  applyCircularLowPass(b, 2350);
  removeDcOffset(b);
  return normalizeAndEncode(b, 0.48);
}

const BGM_TRACKS = [
  {
    id: 'studio-focus',
    title: 'Studio Focus',
    mood: 'Chill 16-bit Tech Lo-Fi',
    bpm: 96,
    bars: 8,
    durationSec: 20.0,
    file: 'studio-focus.wav',
    build: buildStudioFocusBgm,
  },
  {
    id: 'neon-nightshift',
    title: 'Neon Nightshift',
    mood: 'Smooth Synthwave Night',
    bpm: 100,
    bars: 8,
    durationSec: 19.2,
    file: 'neon-nightshift.wav',
    build: buildNeonNightshiftBgm,
  },
  {
    id: 'warm-coffee-loft',
    title: 'Warm Coffee Loft',
    mood: 'Cozy Warm Lo-Fi',
    bpm: 84,
    bars: 8,
    durationSec: 22.86,
    file: 'warm-coffee-loft.wav',
    build: buildWarmCoffeeLoftBgm,
  },
];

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
  'footstep:wood': 'environment/footstep-wood.wav',
  'footstep:tile': 'environment/footstep-tile.wav',
  'interact:buff': 'environment/interact-buff.wav',
  'interact:greet': 'environment/interact-greet.wav',
  'warp:in': 'environment/warp-in.wav',
  'warp:out': 'environment/warp-out.wav',
  'mailbox:send': 'environment/mailbox-send.wav',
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
  return `# Poh-company Multi-Theme Pixel Audio & BGM Assets

โฟลเดอร์นี้เก็บไฟล์เสียง **16-bit Mono PCM \`.wav\` (22050 Hz)** ที่สังเคราะห์ภายในโปรเจกต์ทั้งหมดด้วย Pure Node.js โดยจัดโครงสร้างแยกชัดเจนระหว่าง **เพลงประกอบ (BGM)**, **SFX แยกตามธีมฐาน** และ **UI SFX** เพื่อให้หาง่าย, เปลี่ยนไฟล์ทับเองได้ทันที และเพิ่มเพลงหรือธีมใหม่ได้ในอนาคต

---

## โครงสร้างโฟลเดอร์

\`\`\`text
apps/web/public/assets/audio/
├── README.md
├── bgm/                             # เพลงประกอบแบบ Bar-Aligned Seamless Loop
│   ├── bgm.manifest.json
│   ├── studio-focus.wav             # Studio Focus — Chill 16-bit Tech Lo-Fi (96 BPM)
│   ├── neon-nightshift.wav          # Neon Nightshift — Smooth Synthwave Night (100 BPM)
│   └── warm-coffee-loft.wav         # Warm Coffee Loft — Cozy Warm Lo-Fi (84 BPM)
├── themes/
│   ├── software-house/              # โทน Clean Tech Studio (ค่าเริ่มต้น)
│   ├── cyberpunk-lab/               # โทน Synthwave Neon Sci-Fi
│   └── cozy-loft/                   # โทน Warm Lo-Fi Rhodes / Marimba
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
│           ├── theme-switch.wav
│           ├── footstep-wood.wav
│           ├── footstep-tile.wav
│           ├── interact-buff.wav
│           ├── interact-greet.wav
│           ├── warp-in.wav
│           ├── warp-out.wav
│           └── mailbox-send.wav
└── ui/
    ├── button-click.wav
    └── toggle-sound.wav
\`\`\`

---

## เพลงประกอบ (Background Music / BGM)

| Track ID | Title | Mood | BPM | Loop Length | File |
| --- | --- | --- | --- | --- | --- |
| \`studio-focus\` | Studio Focus | Chill 16-bit Tech Lo-Fi | 96 | 20.0s (8 bars) | \`bgm/studio-focus.wav\` |
| \`neon-nightshift\` | Neon Nightshift | Smooth Synthwave Night | 100 | 19.2s (8 bars) | \`bgm/neon-nightshift.wav\` |
| \`warm-coffee-loft\` | Warm Coffee Loft | Cozy Warm Lo-Fi | 84 | 22.86s (8 bars) | \`bgm/warm-coffee-loft.wav\` |

- เล่นวนต่อเนื่องแบบ **Gapless Loop** ข้ามทุกหน้า (\`Dashboard\`, \`CompanyRoom\`, \`Settings\`) ผ่าน Web Audio API
- เลือกเปลี่ยนเพลง, เปิด/ปิด BGM และปรับระดับเสียงแยกจาก SFX ได้ที่หน้า \`Settings\` (และปิดเสียงรวมทั้งหมดได้จากปุ่มลำโพงบน Topbar)

---

## รายการ Sound Cue (SFX) ทั้งหมด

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
| \`footstep:wood\` | \`environment/footstep-wood.wav\` | เสียงฝีเท้าพื้นไม้ (ห้อง CEO หรือธีม Cozy Loft) |
| \`footstep:tile\` | \`environment/footstep-tile.wav\` | เสียงฝีเท้าพื้นกระเบื้อง/พื้นเรียบโถงออฟฟิศ |
| \`interact:buff\` | \`environment/interact-buff.wav\` | กด \`[E]\` ดื่มกาแฟ/น้ำ รับบัฟเดินไวชั่วคราว |
| \`interact:greet\` | \`environment/interact-greet.wav\` | กด \`[E]\` หรือเดินชนทักทายเพื่อนร่วมงาน |
| \`warp:in\` | \`environment/warp-in.wav\` | ผู้เข้าชม (\`Visitor\`) วาปเข้ามาในฐานออฟฟิศ |
| \`warp:out\` | \`environment/warp-out.wav\` | ผู้เข้าชม (\`Visitor\`) วาปออกจากฐานออฟฟิศ |
| \`mailbox:send\` | \`environment/mailbox-send.wav\` | ผู้เข้าชมส่งข้อเสนอแนะลงกล่องจดหมาย (\`Mailbox\`) สำเร็จ |
| \`ui:click\` | \`ui/button-click.wav\` | เสียงคลิก UI สั้นๆ |
| \`ui:toggle\` | \`ui/toggle-sound.wav\` | เสียงสลับปุ่มเปิด/ปิดเสียง |

---

## วิธีเปลี่ยนไฟล์เสียง/เพลงเอง & เพิ่มรายการใหม่
1. **เปลี่ยนไฟล์เพลง BGM เอง (Drop-in):** นำไฟล์ \`.wav\` (แนะนำแบบ Seamless Loop 16-bit PCM) มาวางทับไฟล์เดิมใน \`bgm/\` เช่น \`bgm/studio-focus.wav\` แล้วรีเฟรชหน้าเว็บ
2. **เพิ่มเพลง BGM ใหม่:** วางไฟล์ \`.wav\` ใหม่ใน \`bgm/\` แล้วเพิ่มเมทาดาตาใน \`apps/web/src/features/sound-fx/bgm-registry.ts\` (และอัปเดต \`bgm/bgm.manifest.json\`)
3. **เปลี่ยนเสียง SFX เอง (Drop-in):** นำไฟล์ \`.wav\` มาวางทับชื่อไฟล์เดิมใน \`themes/<theme-id>/...\` แล้วรีเฟรชหน้าเว็บ
4. **รีเจนชุดเสียงและเพลงมาตรฐานกลับมา:** รัน \`pnpm --filter @poh-company/web assets:audio\`
5. **เพิ่มธีมเสียง SFX ใหม่ในอนาคต:** คัดลอกโฟลเดอร์ \`themes/software-house/\` เป็น \`themes/<new-theme-id>/\` ให้ชื่อตรงกับ \`OfficeThemeId\` ใน \`office-theme-registry.ts\` ระบบจะโหลดเสียงของธีมใหม่อัตโนมัติทันที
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

  let bgmCount = 0;
  for (const track of BGM_TRACKS) {
    writeAudioFile(`bgm/${track.file}`, track.build());
    bgmCount += 1;
    wavCount += 1;
  }

  const bgmManifest = {
    version: 1,
    sampleRate: SAMPLE_RATE,
    tracks: BGM_TRACKS.map(({ id, title, mood, bpm, bars, durationSec, file }) => ({
      id,
      title,
      mood,
      bpm,
      bars,
      durationSec,
      file,
    })),
  };
  writeAudioFile(
    'bgm/bgm.manifest.json',
    Buffer.from(`${JSON.stringify(bgmManifest, null, 2)}\n`, 'utf8'),
  );

  writeAudioFile('README.md', Buffer.from(buildAudioReadmeMarkdown(), 'utf8'));

  console.log(
    `[assets:audio] Generated ${wavCount} PCM WAV files (${AUDIO_THEMES.length} themes + ui/ + ${bgmCount} BGM loops) + manifests + README.md in ${OUTPUT_ROOT}`,
  );
}

main();
