import { describe, expect, it } from "vitest";
import { ChaosRuntime, DEFAULT_CHAOS, type ChaosModulation } from "./chaos";
import type { ChaosSettings, ChaosScene } from "../types";

const SCENES: ChaosScene[] = ["psychedelic", "broken-signal", "tunnel", "melt", "explosion"];
const FAMILIES = ["feedback", "kaleidoscope", "distortion", "color", "temporal", "collision"] as const;

function settings(overrides: Partial<ChaosSettings> = {}): ChaosSettings {
  return {
    ...DEFAULT_CHAOS,
    enabled: true,
    autoMutate: false,
    mutateOnPeak: false,
    strobe: false,
    ...overrides,
  };
}

function settled(scene: ChaosScene, overrides: Partial<ChaosSettings> = {}): ChaosModulation {
  const runtime = new ChaosRuntime();
  runtime.update(settings({ scene, ...overrides }), 0, 0, false);
  return runtime.update(settings({ scene, ...overrides }), 1, 0, false);
}

describe("ChaosRuntime", () => {
  it("exports a disabled, deterministic starting configuration", () => {
    expect(DEFAULT_CHAOS).toEqual({
      enabled: false,
      amount: 0.65,
      motion: 0.5,
      audioReaction: 0.7,
      tremor: 0.75,
      tremorRate: 4,
      tremorDistance: 0.16,
      scene: "psychedelic",
      autoMutate: true,
      mutateOnPeak: true,
      strobe: false,
      seed: 1,
      locks: [],
    });
  });

  it("gives each scene its own profile with at most three active families", () => {
    const outputs = SCENES.map((scene) => settled(scene, { amount: 1 }));
    for (const output of outputs) {
      const active = FAMILIES.filter((family) => output[family] > 0.05);
      expect(active).toHaveLength(3);
      expect(Object.values(output).every(Number.isFinite)).toBe(true);
      expect(output.zoom).toBeGreaterThanOrEqual(1);
    }

    const signatures = outputs.map((output) => FAMILIES.filter((family) => output[family] > 0.05).join(","));
    expect(new Set(signatures).size).toBeGreaterThan(1);
  });

  it("returns neutral values when disabled and when the amount is zero", () => {
    const runtime = new ChaosRuntime();
    const disabled = runtime.update(settings({ enabled: false }), 0, 1, true);
    expect(disabled).toEqual({
      feedback: 0,
      kaleidoscope: 0,
      distortion: 0,
      color: 0,
      temporal: 0,
      collision: 0,
      rotation: 0,
      zoom: 1,
      rgbSplit: 0,
      invert: 0,
      pixelSize: 0,
      strobe: 0,
    });

    const zero = runtime.update(settings({ amount: 0, strobe: false }), 1, 1, false);
    expect(FAMILIES.every((family) => zero[family] === 0)).toBe(true);
    expect(zero.zoom).toBe(1);
    expect(zero.rgbSplit).toBe(0);
    expect(zero.invert).toBe(0);
    expect(zero.strobe).toBe(0);
  });

  it("scales effects with audio and gates the peak flash behind the strobe setting", () => {
    const quiet = new ChaosRuntime();
    const loud = new ChaosRuntime();
    const baseSettings = settings({ amount: 0.55, audioReaction: 1 });
    const quietResult = quiet.update(baseSettings, 0, 0, false);
    const loudResult = loud.update(baseSettings, 0, 1, false);
    expect(loudResult.feedback).toBeGreaterThan(quietResult.feedback);

    const strobeRuntime = new ChaosRuntime();
    const noStrobeSettings = settings({ strobe: false });
    strobeRuntime.update(noStrobeSettings, 0, 0, false);
    expect(strobeRuntime.update(noStrobeSettings, 0.01, 0, true, 0.8).strobe).toBe(0);

    const flashRuntime = new ChaosRuntime();
    const strobeSettings = settings({ strobe: true });
    flashRuntime.update(strobeSettings, 0, 0, false);
    expect(flashRuntime.update(strobeSettings, 0.01, 0, true, 0.8).strobe).toBeGreaterThan(0);
    expect(flashRuntime.update(strobeSettings, 0.2, 0, true, 0.8).strobe).toBe(0);
  });

  it("scales peak motion and flash with measured intensity instead of the boolean edge", () => {
    const silent = new ChaosRuntime();
    const silentConfig = settings({ amount: 1, audioReaction: 1, strobe: true, mutateOnPeak: false });
    const silentBaseline = silent.update(silentConfig, 0, 0, false, 0);
    const silentPeak = silent.update(silentConfig, 0.05, 0, true, 0);
    expect(silentPeak.feedback).toBe(silentBaseline.feedback);
    expect(silentPeak.strobe).toBe(0);

    const weak = new ChaosRuntime();
    const strong = new ChaosRuntime();
    const config = settings({ amount: 1, audioReaction: 1, strobe: true });
    weak.update(config, 0, 0, false);
    strong.update(config, 0, 0, false);

    const weakHit = weak.update(config, 0.05, 0, true, 0.2);
    const strongHit = strong.update(config, 0.05, 0, true, 0.8);
    expect(strongHit.feedback).toBeGreaterThan(weakHit.feedback);
    expect(strongHit.strobe).toBeGreaterThan(weakHit.strobe);
    expect(strongHit.zoom).toBeGreaterThan(weakHit.zoom);
    expect(strongHit.rotation).not.toBe(weakHit.rotation);

    const weakAfter = weak.update(config, 0.22, 0, true, 0);
    const strongAfter = strong.update(config, 0.22, 0, true, 0);
    expect(strongAfter.feedback).toBeGreaterThan(weakAfter.feedback);
    expect(strongAfter.strobe).toBe(0);
  });

  it("gates moving effect families to audio energy when audio reaction is full", () => {
    const runtime = new ChaosRuntime();
    const config = settings({ amount: 1, audioReaction: 1, strobe: true, mutateOnPeak: false });
    const initial = runtime.update(config, 0, 0, false, 0);
    const silenceAfter = runtime.update(config, 0.3, 0, false, 0);
    expect(silenceAfter.feedback).toBe(0);
    expect(silenceAfter.kaleidoscope).toBe(0);
    expect(silenceAfter.distortion).toBe(0);
    expect(silenceAfter.temporal).toBe(0);
    expect(silenceAfter.collision).toBe(0);
    expect(silenceAfter.color).toBeGreaterThan(0);
    expect(silenceAfter.zoom).toBe(1);
    expect(silenceAfter.rotation).toBe(0);
    expect(silenceAfter.strobe).toBe(0);

    const weak = runtime.update(config, 0.4, 0.2, false, 0.2);
    const strong = runtime.update(config, 0.5, 0.8, false, 0.8);
    expect(weak.feedback).toBeGreaterThan(0);
    expect(strong.feedback).toBeGreaterThan(weak.feedback);
    expect(strong.zoom).toBeGreaterThan(weak.zoom);
    expect(strong.rotation).not.toBe(initial.rotation);
  });

  it("makes peak-triggered scene mutation size proportional to the hit", () => {
    const weak = new ChaosRuntime();
    const strong = new ChaosRuntime();
    const config = settings({ amount: 1, audioReaction: 0, mutateOnPeak: true });
    const beforeWeak = weak.update(config, 0, 0, false);
    const beforeStrong = strong.update(config, 0, 0, false);
    weak.update(config, 0.5, 0, true, 0.15);
    strong.update(config, 0.5, 0, true, 0.9);

    const weakChanged = weak.update(config, 0.65, 0, true, 0);
    const strongChanged = strong.update(config, 0.65, 0, true, 0);
    const distance = (a: ChaosModulation, b: ChaosModulation) =>
      FAMILIES.reduce((sum, family) => sum + Math.abs(a[family] - b[family]), 0)
      + Math.abs(a.rotation - b.rotation)
      + Math.abs(a.zoom - b.zoom)
      + Math.abs(a.invert - b.invert);

    expect(distance(strongChanged, beforeStrong)).toBeGreaterThan(distance(weakChanged, beforeWeak));
  });

  it("mutates only on rising peak edges and preserves a locked family through mutations and scene changes", () => {
    const runtime = new ChaosRuntime();
    const initialSettings = settings({ amount: 1, audioReaction: 0, locks: ["feedback"], scene: "psychedelic" });
    const initial = runtime.update(initialSettings, 0, 0, false);
    const lockedFeedback = initial.feedback;
    const afterFirstPeak = runtime.update(initialSettings, 0.3, 0, true);
    const heldPeak = runtime.update(initialSettings, 0.7, 0, true);
    expect(heldPeak.feedback).toBe(lockedFeedback);
    expect(afterFirstPeak.feedback).toBe(lockedFeedback);

    runtime.update(initialSettings, 0.8, 0, false);
    runtime.update(initialSettings, 0.9, 0, true);
    const changedScene = settings({ amount: 1, audioReaction: 0, locks: ["feedback"], scene: "explosion" });
    const transitioned = runtime.update(changedScene, 1, 0, true);
    expect(transitioned.feedback).toBe(lockedFeedback);
    expect(runtime.update(changedScene, 2, 0, true).feedback).toBe(lockedFeedback);
  });

  it("keeps a locked family's geometry parameters stable through auto mutations", () => {
    const runtime = new ChaosRuntime();
    const config = settings({
      amount: 1,
      audioReaction: 0,
      autoMutate: true,
      motion: 0,
      locks: ["feedback", "kaleidoscope", "color"],
    });
    runtime.update(config, 0, 0, false);
    const beforeMutation = runtime.update(config, 1, 0, false);
    const afterMutation = runtime.update(config, 3.5, 0, false);

    expect(afterMutation.feedback).toBe(beforeMutation.feedback);
    expect(afterMutation.kaleidoscope).toBe(beforeMutation.kaleidoscope);
    expect(afterMutation.color).toBe(beforeMutation.color);
    expect(afterMutation.zoom).toBe(beforeMutation.zoom);
    expect(afterMutation.rotation).toBe(beforeMutation.rotation);
    expect(afterMutation.invert).toBe(beforeMutation.invert);
  });

  it("smooths scene changes in engine seconds", () => {
    const runtime = new ChaosRuntime();
    const firstSettings = settings({ scene: "psychedelic", amount: 1, audioReaction: 0 });
    const first = runtime.update(firstSettings, 0, 0, false);
    const nextSettings = settings({ scene: "broken-signal", amount: 1, audioReaction: 0 });
    const atChange = runtime.update(nextSettings, 1, 0, false);
    const midway = runtime.update(nextSettings, 1.1, 0, false);
    const settledResult = runtime.update(nextSettings, 2, 0, false);

    expect(atChange.feedback).toBeCloseTo(first.feedback, 4);
    expect(midway.distortion).toBeGreaterThan(0);
    expect(midway.distortion).toBeLessThan(settledResult.distortion);
    expect(settledResult.distortion).toBeGreaterThan(0.5);
  });

  it("keeps the same seeded result at equal engine times across update rates", () => {
    const fast = new ChaosRuntime();
    const sparse = new ChaosRuntime();
    const config = settings({ seed: 51, autoMutate: true, motion: 0.7, amount: 0.9 });
    fast.update(config, 0, 0.3, false);
    sparse.update(config, 0, 0.3, false);
    for (let frame = 1; frame <= 300; frame += 1) {
      fast.update(config, frame / 60, 0.3, false);
    }
    const fastAtFive = fast.update(config, 5, 0.3, false);
    const sparseAtFive = sparse.update(config, 5, 0.3, false);
    expect(sparseAtFive).toEqual(fastAtFive);

    const seedOne = new ChaosRuntime().update(settings({ seed: 51, motion: 0, amount: 0.9 }), 0, 0, false);
    const seedTwo = new ChaosRuntime().update(settings({ seed: 52, motion: 0, amount: 0.9 }), 0, 0, false);
    expect(seedOne.rotation).not.toBe(seedTwo.rotation);
  });

  it("decays continuous audio reaction at equal times regardless of update rate", () => {
    const fast = new ChaosRuntime();
    const sparse = new ChaosRuntime();
    const config = settings({ amount: 0.8, audioReaction: 1 });
    fast.update(config, 0, 0, false);
    sparse.update(config, 0, 0, false);
    fast.update(config, 0.1, 0.6, false, 0.6);
    sparse.update(config, 0.1, 0.6, false, 0.6);
    for (let frame = 1; frame <= 24; frame += 1) fast.update(config, 0.1 + frame / 60, 0, false, 0);
    const fastAtEnd = fast.update(config, 0.5, 0, false, 0);
    const sparseAtEnd = sparse.update(config, 0.5, 0, false, 0);
    for (const key of Object.keys(fastAtEnd) as (keyof ChaosModulation)[]) {
      expect(fastAtEnd[key]).toBeCloseTo(sparseAtEnd[key], 12);
    }
  });

  it("restores the initial state after reset", () => {
    const runtime = new ChaosRuntime();
    const config = settings({ amount: 1, seed: 123 });
    const first = runtime.update(config, 0, 0, false);
    runtime.update(settings({ scene: "melt", amount: 1, seed: 123 }), 1, 0, false);
    runtime.reset();
    expect(runtime.update(config, 0, 0, false)).toEqual(first);
  });
});
