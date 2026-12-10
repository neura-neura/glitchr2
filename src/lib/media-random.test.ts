import { describe, expect, it } from "vitest";
import { pickRandomPlayableMedia, randomBetween, randomIndex, randomSeekTime } from "./media-random";

describe("media randomness", () => {
  it("maps the full random interval across every library item with equal weight", () => {
    const media = Array.from({ length: 5 }, (_, index) => ({ id: `clip-${index}`, kind: "video" }));
    const counts = new Map(media.map(({ id }) => [id, 0]));
    const sampleCount = 20_000;

    for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex += 1) {
      const sample = (sampleIndex + 0.5) / sampleCount;
      const selected = pickRandomPlayableMedia(media, null, () => sample);
      if (selected) counts.set(selected.id, (counts.get(selected.id) ?? 0) + 1);
    }

    expect([...counts.values()]).toEqual([4_000, 4_000, 4_000, 4_000, 4_000]);
  });

  it("keeps the on-air clip out of the pool when other clips exist and recycles a one-clip library", () => {
    const media = [
      { id: "video", kind: "video" },
      { id: "still", kind: "image" },
      { id: "camera", kind: "camera" },
    ];

    expect(pickRandomPlayableMedia(media, "video", () => 0.5)?.id).toBe("still");
    expect(pickRandomPlayableMedia([media[0]], "video", () => 0.5)?.id).toBe("video");
    expect(pickRandomPlayableMedia([], null)).toBeNull();
  });

  it("handles random-source boundaries without producing an invalid index", () => {
    expect(randomIndex(4, () => 0)).toBe(0);
    expect(randomIndex(4, () => 1)).toBe(3);
    expect(randomIndex(4, () => Number.NaN)).toBe(0);
    expect(randomIndex(0, () => 0.5)).toBe(-1);
  });

  it("spreads seek points across long clips and keeps them inside the timeline", () => {
    expect(randomSeekTime(1_800, () => 0)).toBe(0);
    expect(randomSeekTime(1_800, () => 0.5)).toBe(899);
    expect(randomSeekTime(1_800, () => 1)).toBeLessThan(1_798);
    expect(randomSeekTime(3)).toBeNull();
    expect(randomSeekTime(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("chooses any configured interval, including fixed and reversed bounds", () => {
    expect(randomBetween(1, 5, () => 0)).toBe(1);
    expect(randomBetween(1, 5, () => 0.5)).toBe(3);
    expect(randomBetween(1, 5, () => 1)).toBeLessThan(5);
    expect(randomBetween(4, 4, () => 0.9)).toBe(4);
    expect(randomBetween(5, 1, () => 0.5)).toBe(3);
  });
});
