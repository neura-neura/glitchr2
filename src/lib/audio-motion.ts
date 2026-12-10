const normalized = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** Continuous attack/release response in seconds, independent of render FPS. */
export class AudioMotionEnvelope {
  private time: number | null = null;
  private value = 0;
  sample(now: number, level: number, intensity = level): number {
    const target = Math.max(normalized(level), normalized(intensity));
    if (this.time === null || now < this.time) { this.time = now; this.value = target; return target; }
    const dt = Math.max(0, now - this.time);
    this.time = now;
    const duration = target > this.value ? .025 : .16;
    this.value += (target - this.value) * (1 - Math.exp(-dt / duration));
    return this.value;
  }
  reset() { this.time = null; this.value = 0; }
}
