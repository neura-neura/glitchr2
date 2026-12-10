import type { AudioMeter, AudioSettings, SpectralAudio } from "@/types";
import { clamp } from "./utils";

const SIZE = 4096;
const BANDS = { low: [30, 250], mid: [250, 3500], high: [3500, 16000] } as const;

/** Analyze decoded samples at the same fixed clock used to render the clip. */
export function analyzeSong(song: AudioBuffer, fps: number, settings: AudioSettings, signal: AbortSignal) {
  const real = new Float32Array(SIZE);
  const imaginary = new Float32Array(SIZE);
  const window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
  const order = Uint16Array.from({ length: SIZE }, (_, i) => {
    let reversed = 0;
    for (let bit = SIZE; bit > 1; bit >>= 1) { reversed = (reversed << 1) | (i & 1); i >>= 1; }
    return reversed;
  });
  const cosine = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / SIZE));
  const sine = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / SIZE));
  const left = song.getChannelData(0);
  const right = song.getChannelData(Math.min(1, song.numberOfChannels - 1));
  const previous = { low: 0, mid: 0, high: 0 };
  const priorPitch = { low: 0, mid: 0, high: 0 };
  let lastPeak = -Infinity;

  return (frame: number): AudioMeter => {
    signal.throwIfAborted();
    if (!settings.enabled) return { level: 0, rms: 0, low: 0, mid: 0, high: 0, peak: false };
    const start = Math.round(frame * song.sampleRate / fps) - SIZE / 2;
    let power = 0;
    for (let i = 0; i < SIZE; i++) {
      const a = left[start + i] ?? 0;
      const b = right[start + i] ?? 0;
      const mid = (a + b) * 0.5;
      // The louder channel preserves analysis for out-of-phase stereo.
      const sample = Math.abs(mid) < Math.max(Math.abs(a), Math.abs(b)) * 0.1 ? a : mid;
      real[order[i]] = sample * window[i];
      imaginary[i] = 0;
      power += (a * a + b * b) * 0.5;
    }
    for (let span = 2; span <= SIZE; span *= 2) {
      const half = span / 2;
      for (let j = 0; j < half; j++) {
        const twiddle = j * (SIZE / span);
        const cos = cosine[twiddle];
        const sin = sine[twiddle];
        for (let i = j; i < SIZE; i += span) {
          const other = i + half;
          const x = real[other] * cos - imaginary[other] * sin;
          const y = real[other] * sin + imaginary[other] * cos;
          real[other] = real[i] - x; imaginary[other] = imaginary[i] - y;
          real[i] += x; imaginary[i] += y;
        }
      }
    }
    const spectral = {} as SpectralAudio;
    for (const band of ["low", "mid", "high"] as const) {
      const [min, max] = BANDS[band];
      let total = 0, strongest = 0, pitchHz = 0;
      for (let bin = Math.ceil(min * SIZE / song.sampleRate); bin <= Math.floor(max * SIZE / song.sampleRate); bin++) {
        const magnitude = real[bin] ** 2 + imaginary[bin] ** 2;
        total += magnitude;
        if (magnitude > strongest) { strongest = magnitude; pitchHz = bin * song.sampleRate / SIZE; }
      }
      const energy = clamp(Math.sqrt(total) / (SIZE * 0.22) * settings.sensitivity * 3);
      const confidence = total > 0 ? clamp(strongest / total * 1.7) : 0;
      const pitch = pitchHz > 0 ? clamp(Math.log(pitchHz / min) / Math.log(max / min)) : 0;
      const change = clamp(Math.max(0, energy - previous[band]) * 5 + Math.abs(pitch - priorPitch[band]) * confidence);
      spectral[band] = { energy, pitchHz, confidence, pitch, change };
      priorPitch[band] = pitch;
    }
    const selected = spectral[settings.band];
    const intensity = clamp(selected.energy + Math.max(0, selected.energy - previous[settings.band]) * 1.5);
    const peak = intensity >= settings.peakThreshold && frame / fps - lastPeak >= settings.peakCooldownMs / 1000;
    if (peak) lastPeak = frame / fps;
    for (const band of ["low", "mid", "high"] as const) previous[band] = spectral[band].energy;
    return {
      spectral, level: selected.energy, rms: Math.sqrt(power / SIZE),
      low: spectral.low.energy, mid: spectral.mid.energy, high: spectral.high.energy,
      motionLevel: selected.energy, peakIntensity: peak ? intensity : selected.energy * 0.25, peak,
    };
  };
}
