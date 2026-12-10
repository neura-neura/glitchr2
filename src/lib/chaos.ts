import type { ChaosEffect, ChaosScene, ChaosSettings } from "../types";
import { AudioMotionEnvelope } from "./audio-motion";

export const DEFAULT_CHAOS: ChaosSettings = {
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
};

export interface ChaosModulation {
  feedback: number;
  kaleidoscope: number;
  distortion: number;
  color: number;
  temporal: number;
  collision: number;
  rotation: number;
  zoom: number;
  rgbSplit: number;
  invert: number;
  pixelSize: number;
  strobe: number;
}

const EFFECTS: readonly ChaosEffect[] = [
  "feedback",
  "kaleidoscope",
  "distortion",
  "color",
  "temporal",
  "collision",
];

const PROFILES: Record<ChaosScene, Partial<Record<ChaosEffect, number>>> = {
  psychedelic: { feedback: 0.76, kaleidoscope: 0.88, color: 0.78 },
  "broken-signal": { distortion: 0.9, temporal: 0.78, collision: 0.65 },
  tunnel: { feedback: 0.78, kaleidoscope: 0.82, temporal: 0.61 },
  melt: { feedback: 0.79, distortion: 0.77, color: 0.7 },
  explosion: { collision: 0.92, distortion: 0.73, color: 0.61 },
};

const ZERO_MODULATION: ChaosModulation = {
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
};

type ChaosState = Record<ChaosEffect, number> & {
  rotation: number;
  zoomAmount: number;
  invertAmount: number;
  pixelAmount: number;
};

const PEAK_STROBE_SECONDS = 0.13;
const PEAK_ENVELOPE_SECONDS = 0.2;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function finiteSeconds(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function random01(seed: number, mutation: number, salt: string): number {
  let value = (Math.trunc(seed) >>> 0) ^ Math.imul((mutation + 1) >>> 0, 0x9e3779b1) ^ hashString(salt);
  value ^= value >>> 16;
  value = Math.imul(value, 0x7feb352d);
  value ^= value >>> 15;
  value = Math.imul(value, 0x846ca68b);
  value ^= value >>> 16;
  return (value >>> 0) / 0x1_0000_0000;
}

function emptyState(): ChaosState {
  return {
    feedback: 0,
    kaleidoscope: 0,
    distortion: 0,
    color: 0,
    temporal: 0,
    collision: 0,
    rotation: 0,
    zoomAmount: 0,
    invertAmount: 0,
    pixelAmount: 0,
  };
}

function interpolate(from: ChaosState, to: ChaosState, progress: number): ChaosState {
  const eased = progress * progress * (3 - 2 * progress);
  const result = emptyState();
  for (const key of [...EFFECTS, "rotation", "zoomAmount", "invertAmount", "pixelAmount"] as const) {
    result[key] = from[key] + (to[key] - from[key]) * eased;
  }
  return result;
}

function mixState(from: ChaosState, to: ChaosState, weight: number): ChaosState {
  const amount = clamp01(weight);
  const result = emptyState();
  for (const key of [...EFFECTS, "rotation", "zoomAmount", "invertAmount", "pixelAmount"] as const) {
    result[key] = from[key] + (to[key] - from[key]) * amount;
  }
  return result;
}

function transitionSeconds(seed: number, mutation: number): number {
  return 0.17 + random01(seed, mutation, "transition") * 0.13;
}

function makeTarget(scene: ChaosScene, seed: number, mutation: number): ChaosState {
  const target = emptyState();
  const profile = PROFILES[scene] ?? PROFILES.psychedelic;
  for (const effect of EFFECTS) {
    const base = profile[effect] ?? 0;
    if (base > 0) {
      const variation = mutation === 0 ? 1 : 0.84 + random01(seed, mutation, effect) * 0.32;
      target[effect] = clamp01(base * variation);
    }
  }
  target.rotation = (random01(seed, mutation, "rotation") * 2 - 1) * Math.PI;
  target.zoomAmount = 0.25 + random01(seed, mutation, "zoom") * 0.42;
  target.invertAmount = 0.58 + random01(seed, mutation, "invert") * 0.42;
  target.pixelAmount = 0.62 + random01(seed, mutation, "pixel-size") * 0.38;
  return target;
}

function normalizedLocks(locks: ChaosEffect[]): ChaosEffect[] {
  return [...new Set(locks.filter((effect): effect is ChaosEffect => EFFECTS.includes(effect)))];
}

function lockSignature(locks: ChaosEffect[]): string {
  return [...locks].sort().join(",");
}

function applyLocksAndBudget(
  candidate: ChaosState,
  lockValues: Partial<Record<ChaosEffect, number>>,
  locks: ChaosEffect[],
  lockIntrinsics: ChaosRuntimeLockIntrinsics,
): ChaosState {
  const target = { ...candidate };
  const locked = locks
    .map((effect) => ({ effect, value: clamp01(lockValues[effect] ?? candidate[effect]) }))
    .sort((a, b) => b.value - a.value || EFFECTS.indexOf(a.effect) - EFFECTS.indexOf(b.effect));
  for (const { effect, value } of locked) target[effect] = value;
  if (locks.includes("feedback") && lockIntrinsics.zoomAmount !== undefined) {
    target.zoomAmount = lockIntrinsics.zoomAmount;
  }
  if (locks.includes("kaleidoscope") && lockIntrinsics.rotation !== undefined) {
    target.rotation = lockIntrinsics.rotation;
  }
  if (locks.includes("color") && lockIntrinsics.invertAmount !== undefined) {
    target.invertAmount = lockIntrinsics.invertAmount;
  }
  if ((locks.includes("distortion") || locks.includes("collision")) && lockIntrinsics.pixelAmount !== undefined) {
    target.pixelAmount = lockIntrinsics.pixelAmount;
  }

  // Three active families bound the work each processed frame asks the GPU to do.
  const chosen = new Set<ChaosEffect>(locked.slice(0, 3).map(({ effect }) => effect));
  const ranked = EFFECTS
    .filter((effect) => !chosen.has(effect))
    .sort((a, b) => target[b] - target[a] || EFFECTS.indexOf(a) - EFFECTS.indexOf(b));
  for (const effect of ranked) {
    if (chosen.size === 3) break;
    if (target[effect] > 0) chosen.add(effect);
  }
  for (const effect of EFFECTS) {
    if (!chosen.has(effect)) target[effect] = 0;
  }
  return target;
}

type ChaosRuntimeLockIntrinsics = Partial<Pick<ChaosState, "rotation" | "zoomAmount" | "invertAmount" | "pixelAmount">>;

/** Produces deterministic, smoothed visual modulation from engine time and audio input. */
export class ChaosRuntime {
  private initialized = false;
  private scene: ChaosScene = DEFAULT_CHAOS.scene;
  private seed = DEFAULT_CHAOS.seed;
  private mutation = 0;
  private current: ChaosState = emptyState();
  private from: ChaosState = emptyState();
  private target: ChaosState = emptyState();
  private transitionStarted = 0;
  private transitionDuration = 0;
  private lockValues: Partial<Record<ChaosEffect, number>> = {};
  private locks: ChaosEffect[] = [];
  private autoWasEnabled = false;
  private autoPeriod = 0;
  private nextAutoAt: number | null = null;
  private lastPeak = false;
  private peakStarted: number | null = null;
  private peakAmplitude = 0;
  private audioMotion = new AudioMotionEnvelope();
  private lockIntrinsics: ChaosRuntimeLockIntrinsics = {};

  update(
    settings: ChaosSettings,
    nowSeconds: number,
    audioLevel: number,
    peak: boolean,
    peakIntensity?: number,
  ): ChaosModulation {
    const now = finiteSeconds(nowSeconds);
    const safeAudioLevel = clamp01(audioLevel);
    const safePeakIntensity = peakIntensity === undefined || !Number.isFinite(peakIntensity)
      ? safeAudioLevel
      : clamp01(peakIntensity);
    const normalizedPeak = Boolean(peak);
    const peakEdge = normalizedPeak && !this.lastPeak;
    this.lastPeak = normalizedPeak;
    if (peakEdge) {
      this.peakStarted = now;
      this.peakAmplitude = safePeakIntensity;
    }
    const sampledAudio = this.audioMotion.sample(now, safeAudioLevel, safePeakIntensity);
    const peakAgeAtSample = this.peakStarted === null ? Infinity : Math.max(0, now - this.peakStarted);
    const peakEnvelope = peakAgeAtSample < PEAK_ENVELOPE_SECONDS
      ? this.peakAmplitude * Math.exp(-peakAgeAtSample / PEAK_ENVELOPE_SECONDS)
      : 0;
    const audioEnvelope = Math.max(sampledAudio, peakEnvelope);

    if (!settings.enabled) return { ...ZERO_MODULATION };

    const locks = normalizedLocks(settings.locks);
    const candidateScene = settings.scene in PROFILES ? settings.scene : "psychedelic";
    const candidateSeed = Number.isFinite(settings.seed) ? Math.trunc(settings.seed) : 1;
    const wasInitialized = this.initialized;

    if (!this.initialized) {
      this.initialized = true;
      this.scene = candidateScene;
      this.seed = candidateSeed;
      this.locks = locks;
      this.lockValues = {};
      const base = makeTarget(this.scene, this.seed, this.mutation);
      for (const effect of this.locks) {
        this.lockValues[effect] = base[effect];
        this.captureLockIntrinsics(effect, base);
      }
      this.target = applyLocksAndBudget(base, this.lockValues, this.locks, this.lockIntrinsics);
      this.current = { ...this.target };
      this.from = { ...this.target };
      this.autoWasEnabled = settings.autoMutate;
      this.autoPeriod = this.periodFor(settings.motion);
      this.nextAutoAt = settings.autoMutate ? now + this.autoPeriod : null;
    }

    const visible = wasInitialized ? this.sample(now) : { ...this.current };
    let configurationChanged = false;
    if (candidateScene !== this.scene || candidateSeed !== this.seed) {
      this.scene = candidateScene;
      this.seed = candidateSeed;
      this.mutation = 0;
      configurationChanged = true;
    }

    if (lockSignature(locks) !== lockSignature(this.locks)) {
      for (const effect of locks) {
        if (!this.locks.includes(effect)) {
          this.lockValues[effect] = visible[effect];
          this.captureLockIntrinsics(effect, visible);
        }
      }
      for (const effect of this.locks) {
        if (!locks.includes(effect)) {
          delete this.lockValues[effect];
          this.clearLockIntrinsics(effect, locks);
        }
      }
      this.locks = locks;
      configurationChanged = true;
    }

    if (configurationChanged) {
      const base = makeTarget(this.scene, this.seed, this.mutation);
      this.target = applyLocksAndBudget(base, this.lockValues, this.locks, this.lockIntrinsics);
      this.beginTransition(visible, now, transitionSeconds(this.seed, this.mutation));
    }

    const period = this.periodFor(settings.motion);
    if (!settings.autoMutate) {
      this.autoWasEnabled = false;
      this.nextAutoAt = null;
    } else if (!this.autoWasEnabled || Math.abs(period - this.autoPeriod) > 0.02 || this.nextAutoAt === null) {
      this.autoWasEnabled = true;
      this.autoPeriod = period;
      this.nextAutoAt = now + period;
    }

    let automaticMutations = 0;
    let automaticMutationAt: number | null = null;
    if (settings.autoMutate && this.nextAutoAt !== null && now >= this.nextAutoAt) {
      automaticMutations = Math.floor((now - this.nextAutoAt) / this.autoPeriod) + 1;
      automaticMutationAt = this.nextAutoAt + (automaticMutations - 1) * this.autoPeriod;
      this.nextAutoAt += automaticMutations * this.autoPeriod;
    }
    const peakMutation = settings.mutateOnPeak && peakEdge;
    if (automaticMutations > 0 || peakMutation) {
      const mutationAt = Math.max(
        peakMutation ? now : 0,
        automaticMutationAt ?? 0,
        configurationChanged ? now : 0,
      );
      this.mutation += automaticMutations + (peakMutation ? 1 : 0);
      const transitionFrom = automaticMutations > 0 && !peakMutation && !configurationChanged
        ? applyLocksAndBudget(
          makeTarget(this.scene, this.seed, this.mutation - 1),
          this.lockValues,
          this.locks,
          this.lockIntrinsics,
        )
        : this.sample(mutationAt);
      const base = makeTarget(this.scene, this.seed, this.mutation);
      const mutationTarget = peakMutation && automaticMutations === 0 && !configurationChanged
        ? mixState(transitionFrom, base, this.peakAmplitude * clamp01(settings.amount))
        : base;
      this.target = applyLocksAndBudget(mutationTarget, this.lockValues, this.locks, this.lockIntrinsics);
      this.beginTransition(transitionFrom, mutationAt, transitionSeconds(this.seed, this.mutation));
    }

    const state = this.sample(now);
    const amount = clamp01(settings.amount);
    const motion = clamp01(settings.motion);
    const audioReaction = clamp01(settings.audioReaction);
    const peakAge = this.peakStarted === null ? Infinity : Math.max(0, now - this.peakStarted);
    const strength = amount * (1 + audioReaction * audioEnvelope * 0.65);
    const motionDrive = (1 - audioReaction) + audioReaction * audioEnvelope;
    const weights = {} as Record<ChaosEffect, number>;
    for (const effect of EFFECTS) {
      const movementScale = effect === "color" ? 1 : motionDrive;
      weights[effect] = clamp01(state[effect] * strength * movementScale);
    }

    const oscillation = Math.sin(now * (0.55 + motion * 2.7)) * motion * 0.2;
    const strobe = settings.strobe && peakAge < PEAK_STROBE_SECONDS
      ? amount * this.peakAmplitude * clamp01(1 - peakAge / PEAK_STROBE_SECONDS)
      : 0;

    return {
      ...weights,
      rotation: motionDrive > 0 ? (state.rotation + oscillation) * weights.kaleidoscope : 0,
      zoom: 1 + state.zoomAmount * weights.feedback + 0.12 * weights.collision,
      rgbSplit: clamp01(0.9 * weights.distortion),
      invert: clamp01(state.invertAmount * weights.color),
      pixelSize: 1 + state.pixelAmount * 17 * Math.max(weights.distortion * 0.42, weights.collision * 0.88),
      strobe,
    };
  }

  reset(): void {
    this.initialized = false;
    this.scene = DEFAULT_CHAOS.scene;
    this.seed = DEFAULT_CHAOS.seed;
    this.mutation = 0;
    this.current = emptyState();
    this.from = emptyState();
    this.target = emptyState();
    this.transitionStarted = 0;
    this.transitionDuration = 0;
    this.lockValues = {};
    this.locks = [];
    this.autoWasEnabled = false;
    this.autoPeriod = 0;
    this.nextAutoAt = null;
    this.lastPeak = false;
    this.peakStarted = null;
    this.peakAmplitude = 0;
    this.audioMotion.reset();
    this.lockIntrinsics = {};
  }

  private periodFor(motion: number): number {
    return 2.5 - clamp01(motion) * 1.8;
  }

  private beginTransition(from: ChaosState, now: number, duration: number): void {
    this.from = { ...from };
    this.current = { ...from };
    this.transitionStarted = now;
    this.transitionDuration = duration;
  }

  private sample(now: number): ChaosState {
    if (this.transitionDuration <= 0) return { ...this.target };
    const progress = Math.max(0, Math.min(1, (now - this.transitionStarted) / this.transitionDuration));
    this.current = interpolate(this.from, this.target, progress);
    return { ...this.current };
  }

  private captureLockIntrinsics(effect: ChaosEffect, state: ChaosState): void {
    switch (effect) {
      case "feedback":
        this.lockIntrinsics.zoomAmount = state.zoomAmount;
        break;
      case "kaleidoscope":
        this.lockIntrinsics.rotation = state.rotation;
        break;
      case "color":
        this.lockIntrinsics.invertAmount = state.invertAmount;
        break;
      case "distortion":
      case "collision":
        this.lockIntrinsics.pixelAmount = state.pixelAmount;
        break;
      case "temporal":
        break;
    }
  }

  private clearLockIntrinsics(effect: ChaosEffect, remainingLocks: ChaosEffect[]): void {
    switch (effect) {
      case "feedback":
        delete this.lockIntrinsics.zoomAmount;
        break;
      case "kaleidoscope":
        delete this.lockIntrinsics.rotation;
        break;
      case "color":
        delete this.lockIntrinsics.invertAmount;
        break;
      case "distortion":
      case "collision":
        if (!remainingLocks.includes("distortion") && !remainingLocks.includes("collision")) {
          delete this.lockIntrinsics.pixelAmount;
        }
        break;
      case "temporal":
        break;
    }
  }

}
