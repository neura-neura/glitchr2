import { afterEach, describe, expect, it, vi } from "vitest";
import { isOverlayVideo, overlaySourceKey, VisualEngine, trackContributionWeights, trackLayerWeights } from "./visual-engine";
import { useAppStore } from "@/store/use-app-store";
import type { OverlaySettings } from "@/types";

describe("global video layer playback", () => {
  afterEach(() => vi.restoreAllMocks());

  it("recognizes imported blob filenames and media URLs with query parameters", () => {
    expect(isOverlayVideo("blob:local/id#Animacion.MP4")).toBe(true);
    expect(isOverlayVideo("https://localhost/clip.webm?version=2")).toBe(true);
    expect(isOverlayVideo("C:/clips/animation.mov")).toBe(true);
    expect(isOverlayVideo("blob:local/id#logo.png")).toBe(false);
  });

  it("keeps a video's decoder when changing silhouette effects", () => {
    const settings = { ...useAppStore.getState().overlay, mediaPath: "clip.mp4" };
    expect(overlaySourceKey(settings)).toBe(overlaySourceKey({ ...settings, singleColor: true, tolerance: 0.5 }));
    expect(overlaySourceKey({ ...settings, mediaPath: "logo.png" })).not.toBe(
      overlaySourceKey({ ...settings, mediaPath: "logo.png", singleColor: !settings.singleColor }),
    );
  });

  it("does not keep assigning playbackRate while the video is playing", () => {
    const assignRate = vi.fn();
    const video = { paused: false, get playbackRate() { return 1; }, set playbackRate(rate: number) { assignRate(rate); } };
    const engine = Object.assign(Object.create(VisualEngine.prototype), { overlayVideo: video }) as {
      updateOverlayPlayback: (settings: OverlaySettings) => void;
    };
    const settings = { ...useAppStore.getState().overlay, playing: true, enabled: true, speed: 1 };
    for (let frame = 0; frame < 120; frame++) engine.updateOverlayPlayback(settings);
    expect(assignRate).not.toHaveBeenCalled();
    engine.updateOverlayPlayback({ ...settings, speed: 2 });
    expect(assignRate).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("tracks decoded frames and cancels their callback when a video is replaced", () => {
    const callbacks: VideoFrameRequestCallback[] = [];
    const video = {
      requestVideoFrameCallback: vi.fn((callback: VideoFrameRequestCallback) => { callbacks.push(callback); return callbacks.length; }),
      cancelVideoFrameCallback: vi.fn(), pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn(),
    };
    const engine = Object.assign(Object.create(VisualEngine.prototype), {
      overlayVideo: video, overlayGeneration: 1, overlayFrameVersion: 0,
    }) as {
      watchOverlayFrames: (video: unknown, generation: number) => void;
      disposeOverlayVideo: () => void;
      overlayFrameVersion: number; overlayPresentedTime: number;
    };
    engine.watchOverlayFrames(video, 1);
    callbacks[0](0, { mediaTime: 0.033 } as VideoFrameCallbackMetadata);
    expect(engine.overlayFrameVersion).toBe(1);
    expect(engine.overlayPresentedTime).toBe(0.033);
    engine.disposeOverlayVideo();
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(2);
    callbacks[1](0, { mediaTime: 0.066 } as VideoFrameCallbackMetadata);
    expect(engine.overlayFrameVersion).toBe(0);
  });

  it("starts the muted looping video on load and resets its frame upload marker", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLVideoElement) {
      if (this.getAttribute("src")) queueMicrotask(() => this.dispatchEvent(new Event("loadeddata")));
    });
    // Test the loading lifecycle without allocating WebGL resources.
    const engine = Object.assign(Object.create(VisualEngine.prototype), {
      overlayGeneration: 0, overlayVideo: null, overlayUploadedTime: 0,
      overlayPlayPending: false, options: { onError: vi.fn() },
    }) as {
      loadOverlay: (settings: OverlaySettings) => Promise<void>;
      disposeOverlayVideo: () => void;
      overlayVideo: HTMLVideoElement;
      overlayUploadedTime: number;
    };
    await engine.loadOverlay({ ...useAppStore.getState().overlay, mediaPath: "clip.mp4", enabled: true, playing: true });
    expect(play).toHaveBeenCalledOnce();
    expect(engine.overlayVideo.muted).toBe(true);
    expect(engine.overlayVideo.loop).toBe(true);
    expect(engine.overlayUploadedTime).toBeNaN();
    engine.disposeOverlayVideo();
  });
});

describe("N-track compositor gains", () => {
  it("retains the legacy eased A/B crossfader curve and layers arbitrary tracks by opacity", () => {
    const weights = trackContributionWeights([
      { id: "c", opacity: 0.5 },
      { id: "a", opacity: 1 },
      { id: "d", opacity: 0.25 },
      { id: "b", opacity: 1 },
    ], 0.25, "crossfade");

    // smoothstep(0, 1, .25) = .15625; C then D sit over the A/B base.
    expect(weights).toEqual({
      a: 0.31640625,
      b: 0.05859375,
      c: 0.375,
      d: 0.25,
    });
    expect(trackLayerWeights([
      { id: "c", opacity: 0.5 },
      { id: "a", opacity: 1 },
      { id: "d", opacity: 0.25 },
      { id: "b", opacity: 1 },
    ], 0.25, "crossfade")).toEqual({ a: 0.84375, b: 0.15625, c: 0.5, d: 0.25 });
    expect(Object.values(weights).reduce((total, gain) => total + gain, 0)).toBeCloseTo(1);
  });

  it("uses every string track ID without requiring A or B", () => {
    expect(trackContributionWeights([
      { id: "camera-layer", opacity: 0.4 },
      { id: "texture-layer", opacity: 0.25 },
    ], 0.7)).toEqual({
      "camera-layer": 0.30000000000000004,
      "texture-layer": 0.25,
    });
  });

  it("gives the only ready A/B deck full solo gain regardless of crossfader", () => {
    expect(trackContributionWeights([{ id: "b", opacity: 0.7 }], 0)).toEqual({ b: 0.7 });
    expect(trackContributionWeights([{ id: "a", opacity: 0.65 }], 1)).toEqual({ a: 0.65 });
  });

  it("hides disabled tracks and does not let them attenuate visible layers", () => {
    const tracks = [
      { id: "a", opacity: 1 },
      { id: "b", opacity: 1 },
      { id: "hidden-overlay", opacity: 0.9, blend: { enabled: false } },
      { id: "visible-overlay", opacity: 0.25 },
    ];
    expect(trackLayerWeights(tracks, 0.5, "crossfade")).toEqual({
      a: 0.5,
      b: 0.5,
      "hidden-overlay": 0,
      "visible-overlay": 0.25,
    });
    expect(trackContributionWeights(tracks, 0.5, "crossfade")).toEqual({
      a: 0.375,
      b: 0.375,
      "hidden-overlay": 0,
      "visible-overlay": 0.25,
    });
  });
  it("places B above A regardless of the previous crossfader position", () => {
    for (const crossfader of [0, 0.5, 1]) {
      expect(trackLayerWeights([{ id: "a", opacity: 0.2 }, { id: "b", opacity: 1 }], crossfader)).toEqual({ a: 0.2, b: 1 });
      expect(trackContributionWeights([{ id: "a", opacity: 0.2 }, { id: "b", opacity: 1 }], crossfader)).toEqual({ a: 0, b: 1 });
    }
  });
  it("composites any number of tracks in their displayed order, including transparent upper layers", () => {
    expect(trackContributionWeights([{ id: "a", opacity: 1 }, { id: "b", opacity: 0.5 }, { id: "third", opacity: 0.5 }], 0)).toEqual({ a: 0.25, b: 0.25, third: 0.5 });
    expect(trackContributionWeights([{ id: "b", opacity: 1 }, { id: "a", opacity: 1 }], 0)).toEqual({ b: 0, a: 1 });
  });
});
