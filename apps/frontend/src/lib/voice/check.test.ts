import { describe, expect, it } from "vitest";

import { extractVoiceCheckFeaturesFromSamples } from "./check";

describe("voice similarity feature extraction", () => {
  it("extracts a stable low male-range pitch from a short voiced sample", () => {
    const sampleRate = 16_000;
    const seconds = 1.3;
    const samples = new Float32Array(sampleRate * seconds);
    for (let i = 0; i < samples.length; i += 1) {
      const t = i / sampleRate;
      samples[i] =
        0.08 * Math.sin(2 * Math.PI * 125 * t) +
        0.03 * Math.sin(2 * Math.PI * 250 * t) +
        0.015 * Math.sin(2 * Math.PI * 1_500 * t);
    }

    const features = extractVoiceCheckFeaturesFromSamples(samples, sampleRate);

    expect(features.durationMs).toBe(1300);
    expect(features.voicedRatio).toBeGreaterThan(0.7);
    expect(features.meanPitchHz).toBeGreaterThan(118);
    expect(features.meanPitchHz).toBeLessThan(132);
    expect(features.spectralCentroidHz).toBeGreaterThan(100);
    expect(features.spectralRolloffHz).toBeGreaterThan(200);
    expect(features.rmsDb).toBeLessThan(0);
  });
});
