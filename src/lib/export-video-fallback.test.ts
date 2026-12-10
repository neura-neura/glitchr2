import { describe, expect, it } from "vitest";
import { playableVideoEnd } from "./export-video-fallback";

const ranges = (...ends: number[]): TimeRanges => ({
  length: ends.length,
  start: () => 0,
  end: index => ends[index],
});

describe("offline video duration", () => {
  it("uses the seekable range while the media element reports an infinite duration", () => {
    expect(playableVideoEnd({ duration: Infinity, seekable: ranges(2, 12), buffered: ranges(3) })).toBe(12);
  });

  it("uses the buffered end only if declared duration and seeking are unavailable", () => {
    expect(playableVideoEnd({ duration: NaN, seekable: ranges(), buffered: ranges(4) })).toBe(4);
    expect(playableVideoEnd({ duration: 8, seekable: ranges(6), buffered: ranges(4) })).toBe(8);
    expect(playableVideoEnd({ duration: NaN, seekable: ranges(), buffered: ranges() })).toBe(0);
  });
});
