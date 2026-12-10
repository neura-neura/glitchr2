import { describe, expect, it, vi } from "vitest";
import type { SubtitleCue, SubtitleSettings } from "@/types";
import {
  DEFAULT_SUBTITLE_SETTINGS,
  MAX_SUBTITLE_DURATION,
  drawSubtitleFrame,
  exportSrt,
  getSubtitleFrameSignature,
  normalizeSubtitleSettings,
  parseSrt,
  subtitleTimeAt,
} from "./subtitle-timeline";

const cue = (patch: Partial<SubtitleCue> = {}): SubtitleCue => ({
  id: "cue-1",
  text: "A subtitle",
  start: 1,
  end: 5,
  fontFamily: "Arial",
  fontSize: 5,
  color: "#ffffff",
  x: 0.5,
  y: 0.82,
  transition: "none",
  ...patch,
});

const settings = (patch: Partial<SubtitleSettings> = {}): SubtitleSettings => ({
  ...DEFAULT_SUBTITLE_SETTINGS,
  enabled: true,
  cues: [cue()],
  ...patch,
});

describe("subtitle timeline", () => {
  it("derives live time from a clock anchor without storing every frame", () => {
    const clock = { time: 10, playing: true, updatedAtMs: 1_000 };
    expect(subtitleTimeAt(clock, 3_500, 7_200)).toBe(12.5);
    expect(subtitleTimeAt({ ...clock, playing: false }, 3_500, 7_200)).toBe(10);
    expect(subtitleTimeAt(clock, 500, 7_200)).toBe(10);
    expect(subtitleTimeAt(clock, 99_000_000, 7_200)).toBe(7_200);
  });

  it("supports long timelines and normalizes cue values to the timeline", () => {
    const normalized = normalizeSubtitleSettings({
      enabled: true,
      duration: MAX_SUBTITLE_DURATION + 1,
      cues: [cue({ start: 7_201, end: 7_205, x: -1, y: 2, fontSize: 90 })],
    });

    expect(normalized.duration).toBe(7_200);
    expect(normalized.cues[0]).toMatchObject({ start: 7_199.95, end: 7_200, x: 0, y: 1, fontSize: 30 });
  });

  it("imports and exports multi-line SubRip captions with precise millisecond timing", () => {
    const imported = parseSrt("\uFEFF1\r\n00:00:01,125 --> 00:00:02,750\r\nA line\r\nsecond line\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,250\r\nLater");
    expect(imported).toHaveLength(2);
    expect(imported[0]).toMatchObject({ start: 1.125, end: 2.75, text: "A line\nsecond line" });
    expect(imported[1]).toMatchObject({ start: 60, end: 62.25, text: "Later" });
    expect(exportSrt(imported)).toBe("1\n00:00:01,125 --> 00:00:02,750\nA line\nsecond line\n\n2\n00:01:00,000 --> 00:01:02,250\nLater");
  });

  it("keeps signatures stable for static cues and changes them at cue boundaries", () => {
    const timeline = settings();
    const signature = getSubtitleFrameSignature(timeline, 1.2, 1_920, 1_080);

    expect(getSubtitleFrameSignature(timeline, 4.9, 1_920, 1_080)).toBe(signature);
    expect(getSubtitleFrameSignature(timeline, 5, 1_920, 1_080)).not.toBe(signature);
    expect(getSubtitleFrameSignature(settings({ cues: [cue({ color: "#ff0000" })] }), 1.2, 1_920, 1_080)).not.toBe(signature);
  });

  it("includes transition progress and typewriter text in the signature", () => {
    const fading = settings({ cues: [cue({ transition: "fade" })] });
    expect(getSubtitleFrameSignature(fading, 1.05, 1_920, 1_080)).not.toBe(
      getSubtitleFrameSignature(fading, 1.1, 1_920, 1_080),
    );

    const typing = settings({ cues: [cue({ text: "Hello", transition: "typewriter" })] });
    expect(getSubtitleFrameSignature(typing, 1.01, 1_920, 1_080)).not.toBe(
      getSubtitleFrameSignature(typing, 1.2, 1_920, 1_080),
    );
  });

  it("skips canvas redraws while the rendered frame is unchanged", () => {
    const context = {
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 10 })),
      strokeText: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const timeline = settings();

    const first = drawSubtitleFrame(context, timeline, 1.2, 1_920, 1_080);
    const same = drawSubtitleFrame(context, timeline, 4.9, 1_920, 1_080);
    expect(same).toBe(first);
    expect(context.clearRect).toHaveBeenCalledTimes(1);
    expect(context.fillText).toHaveBeenCalledTimes(1);

    drawSubtitleFrame(context, timeline, 5, 1_920, 1_080);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(context.fillText).toHaveBeenCalledTimes(1);
  });
});
