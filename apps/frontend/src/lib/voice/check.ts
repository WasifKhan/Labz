import type { VoiceCheckFeatures } from "@labz/contracts";

import { api } from "../api";

import { getVoiceAgent } from "./agent";

/**
 * Canonical first-attempt refusal copy. Used as the fallback when
 * the server doesn't return one (network failure, mic permission
 * error, etc.). The server is the authority on the *escalation*
 * sequence — see `services/voice.ts:escalateVoiceDenialMessage`.
 */
export const VOICE_DENIAL_MESSAGE = "Sorry, I only talk to Labeeb";

export type VoiceGateResult =
  | {
      passed: true;
      score: number;
      /**
       * One-shot "someone tried to impersonate you" prepend emitted
       * by the server when this is the first successful verify after
       * a run of failed unauthorized attempts. The header surface
       * displays it once and then drops it.
       */
      welcomeBack?: string;
    }
  | {
      passed: false;
      /**
       * Refusal copy. The first failed attempt is the canonical
       * `VOICE_DENIAL_MESSAGE`; subsequent failures escalate to
       * sharper / funnier copy served by the backend.
       */
      message: string;
      score?: number;
      /**
       * Server-reported count of consecutive failed unauthorized
       * attempts INCLUDING this one. Useful for telemetry / tests.
       */
      failedAttempts?: number;
    };

const DEFAULT_CAPTURE_MS = 1_300;
let verifierOverride: (() => Promise<VoiceGateResult>) | null = null;
let wakeSessionId = newWakeSessionId();

export async function verifyVoiceBeforeCommand(
  captureMs = DEFAULT_CAPTURE_MS,
): Promise<VoiceGateResult> {
  if (verifierOverride) return verifierOverride();
  try {
    const features = await captureVoiceCheckFeatures(captureMs);
    const result = await api.voice.verify({
      features,
      profileId: getVoiceAgent().getProfile().id,
      wakeSessionId,
    });
    if (!result.passed) {
      return {
        passed: false,
        message: result.message ?? VOICE_DENIAL_MESSAGE,
        score: result.score,
        failedAttempts: result.failedAttempts,
      };
    }
    return {
      passed: true,
      score: result.score,
      welcomeBack: result.welcomeBack,
    };
  } catch {
    return { passed: false, message: VOICE_DENIAL_MESSAGE };
  }
}

export function __setVoiceCheckVerifierForTests(
  verifier: (() => Promise<VoiceGateResult>) | null,
): void {
  verifierOverride = verifier;
}

export function resetVoiceWakeSession(): void {
  wakeSessionId = newWakeSessionId();
}

function newWakeSessionId(): string {
  const cryptoApi = typeof crypto === "undefined" ? null : crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `wake-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function captureVoiceCheckFeatures(captureMs: number): Promise<VoiceCheckFeatures> {
  const mediaDevices = typeof navigator === "undefined" ? null : navigator.mediaDevices;
  const AudioContextCtor = resolveAudioContext();
  if (!mediaDevices?.getUserMedia || !AudioContextCtor) {
    throw new Error("voice capture unavailable");
  }

  const stream = await mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
  const context = new AudioContextCtor();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(2048, 1, 1);
  const sink = context.createGain();
  sink.gain.value = 0;
  const chunks: Float32Array[] = [];
  let total = 0;

  processor.onaudioprocess = (event) => {
    const channel = event.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(channel));
    total += channel.length;
  };

  source.connect(processor);
  processor.connect(sink);
  sink.connect(context.destination);

  try {
    await delay(Math.max(500, captureMs));
  } finally {
    try {
      processor.disconnect();
      source.disconnect();
      sink.disconnect();
    } catch {
      /* noop */
    }
    for (const track of stream.getTracks()) track.stop();
    await context.close().catch(() => undefined);
  }

  const samples = mergeChunks(chunks, total);
  return extractVoiceCheckFeaturesFromSamples(samples, context.sampleRate);
}

export function extractVoiceCheckFeaturesFromSamples(
  samples: Float32Array,
  sampleRate: number,
): VoiceCheckFeatures {
  const durationMs = samples.length > 0 ? (samples.length / sampleRate) * 1_000 : 0;
  const rms = rootMeanSquare(samples);
  const pitches = estimatePitchSeries(samples, sampleRate);
  const spectrum = estimateSpectrumFeatures(samples, sampleRate);
  return {
    durationMs: Math.round(durationMs),
    sampleRate: Math.round(sampleRate),
    voicedRatio: round(pitches.voicedRatio, 3),
    meanPitchHz: round(mean(pitches.values), 1),
    pitchStdHz: round(stddev(pitches.values), 1),
    spectralCentroidHz: round(spectrum.centroidHz, 1),
    spectralRolloffHz: round(spectrum.rolloffHz, 1),
    rmsDb: round(20 * Math.log10(Math.max(rms, 1e-8)), 1),
    zeroCrossingRate: round(zeroCrossingRate(samples), 4),
  };
}

function resolveAudioContext(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

function mergeChunks(chunks: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function rootMeanSquare(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function zeroCrossingRate(samples: Float32Array): number {
  if (samples.length < 2) return 0;
  let crossings = 0;
  let prev = samples[0] ?? 0;
  for (let i = 1; i < samples.length; i += 1) {
    const next = samples[i] ?? 0;
    if ((prev < 0 && next >= 0) || (prev >= 0 && next < 0)) crossings += 1;
    prev = next;
  }
  return crossings / (samples.length - 1);
}

function estimatePitchSeries(
  samples: Float32Array,
  sampleRate: number,
): { values: number[]; voicedRatio: number } {
  const frameSize = Math.max(256, Math.floor(sampleRate * 0.04));
  const hop = Math.max(128, Math.floor(sampleRate * 0.02));
  // Pitch search band widened — tired Labeeb can dip below the
  // previous 60 Hz floor, and the backend pre-gate rejects clearly
  // non-masculine pitches downstream, so capturing a wider range
  // here just gives the verifier more honest data.
  const minLag = Math.floor(sampleRate / 260);
  const maxLag = Math.floor(sampleRate / 50);
  const values: number[] = [];
  let frames = 0;

  for (let start = 0; start + frameSize < samples.length; start += hop) {
    frames += 1;
    const frame = samples.subarray(start, start + frameSize);
    // Per-frame RMS gate lowered — tired / quiet Labeeb speech
    // should still register as voiced (ADR-0032 generosity bias).
    if (rootMeanSquare(frame) < 0.004) continue;
    let bestLag = 0;
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let corr = 0;
      let energyA = 0;
      let energyB = 0;
      for (let i = 0; i < frame.length - lag; i += 1) {
        const a = frame[i] ?? 0;
        const b = frame[i + lag] ?? 0;
        corr += a * b;
        energyA += a * a;
        energyB += b * b;
      }
      const normalized = corr / Math.sqrt(Math.max(energyA * energyB, 1e-12));
      if (normalized > best) {
        best = normalized;
        bestLag = lag;
      }
    }
    // Autocorrelation acceptance lowered from 0.42 — breathy /
    // fatigued speech has a softer harmonic peak but is still
    // legitimately voiced.
    if (best >= 0.32 && bestLag > 0) values.push(sampleRate / bestLag);
  }

  return {
    values,
    voicedRatio: frames > 0 ? values.length / frames : 0,
  };
}

function estimateSpectrumFeatures(
  samples: Float32Array,
  sampleRate: number,
): { centroidHz: number; rolloffHz: number } {
  const size = 1024;
  if (samples.length < size) return { centroidHz: 0, rolloffHz: 0 };
  const frames = Math.min(12, Math.floor(samples.length / size));
  const step = Math.max(size, Math.floor((samples.length - size) / Math.max(frames - 1, 1)));
  const centroids: number[] = [];
  const rolloffs: number[] = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const start = Math.min(frame * step, samples.length - size);
    const mags = dftMagnitudes(samples.subarray(start, start + size));
    let weighted = 0;
    let total = 0;
    for (let i = 1; i < mags.length; i += 1) {
      const mag = mags[i] ?? 0;
      const freq = (i * sampleRate) / size;
      weighted += freq * mag;
      total += mag;
    }
    if (total <= 0) continue;
    centroids.push(weighted / total);
    const target = total * 0.85;
    let cumulative = 0;
    for (let i = 1; i < mags.length; i += 1) {
      cumulative += mags[i] ?? 0;
      if (cumulative >= target) {
        rolloffs.push((i * sampleRate) / size);
        break;
      }
    }
  }
  return { centroidHz: mean(centroids), rolloffHz: mean(rolloffs) };
}

function dftMagnitudes(frame: Float32Array): Float32Array {
  const bins = frame.length / 2;
  const mags = new Float32Array(bins);
  for (let k = 0; k < bins; k += 1) {
    let real = 0;
    let imag = 0;
    for (let n = 0; n < frame.length; n += 1) {
      const windowed = (frame[n] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (frame.length - 1)));
      const angle = (2 * Math.PI * k * n) / frame.length;
      real += windowed * Math.cos(angle);
      imag -= windowed * Math.sin(angle);
    }
    mags[k] = Math.sqrt(real * real + imag * imag);
  }
  return mags;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - m) ** 2)));
}

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
