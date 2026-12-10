import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaSourceController } from "./media-source";
import type { DeckState, MediaItem } from "@/types";

describe("MediaSourceController random seeking", () => {
  afterEach(() => vi.restoreAllMocks());

  it("exposes its stable video element and marks a reused clip unready until the seek completes", async () => {
    const originalCreateElement = document.createElement.bind(document);
    let video: HTMLVideoElement | null = null;
    let currentTime = 0;
    let seeking = false;
    let paused = true;
    const advanceTime = (value: number) => {
      currentTime = value;
      video?.dispatchEvent(new Event("timeupdate"));
    };
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      if (tagName !== "video") return originalCreateElement(tagName, options);
      video = originalCreateElement("video") as HTMLVideoElement;
      Object.defineProperties(video, {
        duration: { configurable: true, get: () => 100 },
        readyState: { configurable: true, get: () => HTMLMediaElement.HAVE_CURRENT_DATA },
        seeking: { configurable: true, get: () => seeking },
        paused: { configurable: true, get: () => paused },
        currentTime: {
          configurable: true,
          get: () => currentTime,
          set: (value: number) => {
            currentTime = value;
            seeking = true;
            video?.dispatchEvent(new Event("seeking"));
            queueMicrotask(() => {
              seeking = false;
              video?.dispatchEvent(new Event("seeked"));
            });
          },
        },
      });
      video.load = vi.fn(() => queueMicrotask(() => video?.dispatchEvent(new Event("loadeddata"))));
      video.play = vi.fn(() => { paused = false; return Promise.resolve(); });
      video.pause = vi.fn(() => { paused = true; });
      return video;
    }) as typeof document.createElement);

    const onReady = vi.fn();
    const onUnavailable = vi.fn();
    const controller = new MediaSourceController({ onReady, onUnavailable, randomizeInitialPosition: false });
    const item: MediaItem = { id: "long-video", name: "Long video", path: "long.mp4", kind: "video" };
    const deck: DeckState = { mediaId: item.id, playing: true, speed: 1, muted: true, playbackMode: "loop" };
    await controller.setMedia(item, deck);
    const attachedVideo = controller.videoElement();
    if (!attachedVideo) throw new Error("Expected the source to attach a video element");

    expect(controller.videoElement()).toBe(attachedVideo);
    expect(attachedVideo.muted).toBe(true);
    expect(controller.playbackState().ready).toBe(true);
    expect(onReady).not.toHaveBeenCalled();

    const decodedFrameVersion = controller.frame()?.frameVersion;
    attachedVideo.dispatchEvent(new Event("timeupdate"));
    expect(controller.frame()?.frameVersion).toBe(decodedFrameVersion);
    expect(onReady).not.toHaveBeenCalled();

    advanceTime(0.1);
    expect(controller.frame()?.frameVersion).toBeGreaterThan(0);
    expect(onReady).toHaveBeenCalledTimes(1);

    controller.parkPreparedFrame();
    expect(attachedVideo.paused).toBe(true);
    expect(controller.playbackState().ready).toBe(true);
    expect(controller.frame()).not.toBeNull();
    expect(onUnavailable).not.toHaveBeenCalled();
    controller.updatePlayback(deck);
    expect(attachedVideo.paused).toBe(false);
    expect(controller.playbackState().ready).toBe(true);

    for (const [eventName, nextTime, expectedReadyCount] of [
      ["waiting", 0.2, 2],
      ["stalled", 0.4, 3],
    ] as const) {
      attachedVideo.dispatchEvent(new Event(eventName));
      expect(controller.playbackState().ready).toBe(false);
      expect(controller.frame()).toBeNull();
      expect(onUnavailable).toHaveBeenCalledTimes(eventName === "waiting" ? 1 : 2);

      // A repeated timestamp after a stall can re-establish a renderable still
      // frame, but it must not qualify the deck for an automatic cut.
      attachedVideo.dispatchEvent(new Event("timeupdate"));
      expect(controller.playbackState().ready).toBe(true);
      expect(onReady).toHaveBeenCalledTimes(expectedReadyCount - 1);

      advanceTime(nextTime);
      expect(onReady).toHaveBeenCalledTimes(expectedReadyCount);
    }

    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await expect(controller.seekRandom()).resolves.toBe(true);

    expect(currentTime).toBe(49);
    expect(controller.playbackState().ready).toBe(true);
    expect(onUnavailable).toHaveBeenCalledTimes(3);
    expect(onReady).toHaveBeenCalledTimes(3);

    advanceTime(49.1);
    expect(onReady).toHaveBeenCalledTimes(4);

    controller.destroy();
    expect(controller.videoElement()).toBeNull();
  });

  it("seeks from metadata and attaches before the target frame is decoded", async () => {
    const originalCreateElement = document.createElement.bind(document);
    let video: HTMLVideoElement | null = null;
    let readyState: number = HTMLMediaElement.HAVE_NOTHING;
    let currentTime = 0;
    let seeking = false;
    let paused = true;
    let delaySeeked = false;
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
      if (tagName !== "video") return originalCreateElement(tagName, options);
      video = originalCreateElement("video") as HTMLVideoElement;
      let source = "";
      Object.defineProperties(video, {
        src: {
          configurable: true,
          get: () => source,
          set: (value: string) => {
            source = value;
            if (value) queueMicrotask(() => {
              readyState = HTMLMediaElement.HAVE_METADATA;
              video?.dispatchEvent(new Event("loadedmetadata"));
            });
          },
        },
        duration: { configurable: true, get: () => 100 },
        readyState: { configurable: true, get: () => readyState },
        seeking: { configurable: true, get: () => seeking },
        paused: { configurable: true, get: () => paused },
        currentTime: {
          configurable: true,
          get: () => currentTime,
          set: (value: number) => {
            currentTime = value;
            seeking = true;
            video?.dispatchEvent(new Event("seeking"));
            queueMicrotask(() => {
              if (delaySeeked) return;
              seeking = false;
              video?.dispatchEvent(new Event("seeked"));
            });
          },
        },
      });
      video.load = vi.fn();
      video.play = vi.fn(() => { paused = false; return Promise.resolve(); });
      video.pause = vi.fn(() => { paused = true; });
      return video;
    }) as typeof document.createElement);

    vi.spyOn(Math, "random").mockReturnValue(0.5);
    delaySeeked = true;
    const controller = new MediaSourceController();
    const item: MediaItem = { id: "metadata-only", name: "Metadata only", path: "metadata.mp4", kind: "video" };
    const deck: DeckState = { mediaId: item.id, playing: true, speed: 1, muted: true, playbackMode: "loop" };
    await controller.setMedia(item, deck);

    const attachedVideo = controller.videoElement();
    if (!attachedVideo) throw new Error("Expected the source to attach a video element");
    expect(attachedVideo).toBe(video);
    expect(currentTime).toBe(49);
    expect(attachedVideo.load).not.toHaveBeenCalled();
    expect(controller.playbackState().ready).toBe(false);
    expect(controller.frame()).toBeNull();
    expect(attachedVideo.paused).toBe(false);

    readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
    seeking = false;
    delaySeeked = false;
    attachedVideo.dispatchEvent(new Event("seeked"));
    expect(controller.playbackState().ready).toBe(true);
    expect(controller.frame()).not.toBeNull();
    controller.destroy();
  });
});
