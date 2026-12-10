export const GLITCHR_SEEK_RANDOM_EVENT = "glitchr:seek-random";

const randomUnit = (random: () => number) => {
  const sample = random();
  return Number.isFinite(sample) ? Math.min(1 - Number.EPSILON, Math.max(0, sample)) : 0;
};

export function randomBetween(min: number, max: number, random: () => number = Math.random): number {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  const lower = Math.min(min, max);
  return lower + randomUnit(random) * (Math.max(min, max) - lower);
}

/** Return an unbiased index for the supplied unit-random function. */
export function randomIndex(length: number, random: () => number = Math.random): number {
  if (!Number.isSafeInteger(length) || length <= 0) return -1;
  return Math.floor(randomUnit(random) * length);
}

export function pickRandomItem<T>(items: readonly T[], random: () => number = Math.random): T | null {
  const index = randomIndex(items.length, random);
  return index < 0 ? null : items[index];
}

/** Pick any video/image other than the one currently on air when possible. */
export function pickRandomPlayableMedia<T extends { id: string; kind: string }>(
  items: readonly T[],
  onAirMediaId: string | null,
  random: () => number = Math.random,
): T | null {
  const playable = items.filter((item) => item.kind === "video" || item.kind === "image");
  const alternatives = playable.filter((item) => item.id !== onAirMediaId);
  return pickRandomItem(alternatives.length > 0 ? alternatives : playable, random);
}

/**
 * Choose a uniformly distributed starting point in a finite video, leaving a
 * small safety margin so the initial frame is not selected at the end edge.
 */
export function randomSeekTime(duration: number, random: () => number = Math.random): number | null {
  if (!Number.isFinite(duration) || duration <= 3) return null;
  const endPadding = Math.min(2, Math.max(0.25, duration * 0.03));
  return randomUnit(random) * (duration - endPadding);
}
