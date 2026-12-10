import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/store/use-app-store";
import { usePerformanceSync } from "./use-performance-sync";

const messages: unknown[] = [];
let latestChannel: FakeBroadcastChannel;

class FakeBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) { latestChannel = this; }

  postMessage(message: unknown) {
    messages.push(message);
  }

  close() {}
}

describe("performance window sync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    messages.length = 0;
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("broadcasts an audio frame without cloning the media library", () => {
    const { unmount } = renderHook(() => usePerformanceSync(false));
    messages.length = 0;

    act(() => {
      useAppStore.getState().setAudioMeter({ level: 0.5, rms: 0.2, low: 0.5, mid: 0, high: 0, peak: false });
      vi.advanceTimersByTime(17);
    });

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: "realtime-state", payload: { audioMeter: { level: 0.5 } } });
    expect((messages[0] as { payload: Record<string, unknown> }).payload).not.toHaveProperty("media");
    expect(Object.keys((messages[0] as { payload: Record<string, unknown> }).payload)).toEqual(["audioMeter"]);
    unmount();
  });

  it("broadcasts subtitle edits structurally and its clock as realtime state", () => {
    const originalSettings = useAppStore.getState().subtitleSettings;
    const originalClock = useAppStore.getState().subtitleClock;
    const { unmount } = renderHook(() => usePerformanceSync(false));
    messages.length = 0;

    act(() => {
      useAppStore.getState().patchSubtitleSettings({ enabled: true, duration: 240 });
      useAppStore.getState().addSubtitleCue({ id: "sync-cue", text: "On air" });
      vi.advanceTimersByTime(17);
    });

    expect(messages).toContainEqual(expect.objectContaining({
      type: "structural-state",
      payload: expect.objectContaining({
        subtitleSettings: expect.objectContaining({
          enabled: true,
          duration: 240,
          cues: expect.arrayContaining([expect.objectContaining({ id: "sync-cue", text: "On air" })]),
        }),
      }),
    }));

    messages.length = 0;
    act(() => {
      useAppStore.getState().setSubtitlePlaying(true);
      vi.advanceTimersByTime(17);
    });
    expect(messages).toContainEqual(expect.objectContaining({
      type: "realtime-state",
      payload: expect.objectContaining({ subtitleClock: expect.objectContaining({ playing: true }) }),
    }));

    unmount();
    useAppStore.setState({ subtitleSettings: originalSettings, subtitleClock: originalClock, selectedSubtitleId: null });
    vi.advanceTimersByTime(220);
  });

  it("syncs independent track effects without recopying the media library", () => {
    const original = useAppStore.getState();
    const { unmount } = renderHook(() => usePerformanceSync(false));
    messages.length = 0;
    act(() => {
      useAppStore.getState().patchVisual({ contrast: 1.7 });
      vi.advanceTimersByTime(17);
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: "realtime-state", payload: {
      tracks: expect.arrayContaining([expect.objectContaining({ id: original.activeDeck, visual: expect.objectContaining({ contrast: 1.7 }) })]),
    } });
    expect((messages[0] as {payload: Record<string, unknown>}).payload).not.toHaveProperty("media");
    unmount();
    useAppStore.setState({ tracks: original.tracks, visual: original.visual });
  });

  it("broadcasts chaos controls as realtime state and applies them in the output window", () => {
    const original = useAppStore.getState().chaos;
    const { unmount } = renderHook(() => usePerformanceSync(false));
    expect(messages).toContainEqual(expect.objectContaining({
      type: "structural-state",
      payload: expect.objectContaining({ chaos: original }),
    }));
    messages.length = 0;
    act(() => {
      useAppStore.getState().patchChaos({ enabled: true, amount: 0.84, scene: "melt" });
      vi.advanceTimersByTime(17);
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      type: "realtime-state",
      payload: { chaos: { enabled: true, amount: 0.84, scene: "melt" } },
    });
    unmount();

    const output = renderHook(() => usePerformanceSync(true));
    act(() => {
      latestChannel.onmessage?.({
        data: { type: "realtime-state", payload: { chaos: { ...original, enabled: true, seed: original.seed + 4 } } },
      } as MessageEvent);
    });
    expect(useAppStore.getState().chaos).toMatchObject({ enabled: true, seed: original.seed + 4 });
    output.unmount();
    useAppStore.setState({ chaos: original });
    vi.advanceTimersByTime(220);
  });

  it("updates playback aliases when the output receives track controls", () => {
    const original = useAppStore.getState();
    const tracks = original.tracks.map((track) => track.id === "a"
      ? { ...track, deck: { ...track.deck, playing: false, speed: 0.5 } } : track);
    const { unmount } = renderHook(() => usePerformanceSync(true));
    act(() => {
      latestChannel.onmessage?.({ data: { type: "realtime-state", payload: { tracks } } } as MessageEvent);
    });
    expect(useAppStore.getState().deckA).toEqual(tracks.find((track) => track.id === "a")?.deck);
    unmount();
    useAppStore.setState({ tracks: original.tracks, deckA: original.deckA });
  });
});
