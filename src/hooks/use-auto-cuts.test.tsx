import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GLITCHR_TRACK_CUT_EVENT, GLITCHR_TRACK_CUT_READY_EVENT, GLITCHR_TRACK_CUT_CANCEL_EVENT } from "@/engine/visual-engine";
import { useAppStore } from "@/store/use-app-store";
import { useAutoCuts, RANDOMIZE_TRACKS_EVENT } from "./use-auto-cuts";

describe("all-track automatic cuts", () => {
  const original = useAppStore.getState();
  let requests: Array<{ deck: string; mediaId: string }>;
  let preloads: Array<{ deck: string; mediaId: string }>;
  let canceled: string[];
  const onRequest = (event: Event) => {
    const signal = (event as CustomEvent).detail;
    (signal.preload ? preloads : requests).push(signal);
  };
  const onCancel = (event: Event) => canceled.push((event as CustomEvent).detail.deck);
  const ready = (deck: string, mediaId: string) => window.dispatchEvent(new CustomEvent(GLITCHR_TRACK_CUT_READY_EVENT, { detail: { deck, mediaId } }));
  const peak = (level = 0.9) => useAppStore.getState().setAudioMeter({ ...original.audioMeter, level });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    requests = []; preloads = []; canceled = [];
    window.addEventListener(GLITCHR_TRACK_CUT_EVENT, onRequest);
    window.addEventListener(GLITCHR_TRACK_CUT_CANCEL_EVENT, onCancel);
    const tracks = ["a", "b", "track-c"].map((id) => ({
      ...original.tracks[0], id, name: id, mediaIds: [`${id}-old`, `${id}-next`],
      deck: { ...original.deckA, mediaId: `${id}-old`, playing: true },
    }));
    useAppStore.setState({
      tracks,
      media: tracks.flatMap((track) => track.mediaIds.map((id) => ({ id, name: id, path: `${id}.mp4`, kind: "video" as const }))),
      deckA: tracks[0].deck, deckB: tracks[1].deck, crossfader: 0.4,
      audio: { ...original.audio, enabled: true, autoCut: false, cutOnPeak: true, peakThreshold: 0.6, peakCooldownMs: 80, cutMinSeconds: 1, cutMaxSeconds: 1 },
      audioMeter: { ...original.audioMeter, level: 0 },
    });
  });
  afterEach(() => {
    cleanup();
    window.removeEventListener(GLITCHR_TRACK_CUT_EVENT, onRequest);
    window.removeEventListener(GLITCHR_TRACK_CUT_CANCEL_EVENT, onCancel);
    useAppStore.setState(original);
    vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks();
  });

  it("cuts every playing track from its own folder on a chosen peak and waits for decoder readiness", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak(0.5));
    expect(requests).toEqual([]);
    act(() => peak());
    expect(requests).toEqual(["a", "b", "track-c"].map((deck) => ({ deck, mediaId: `${deck}-next` })));
    expect(useAppStore.getState().tracks[2].deck.mediaId).toBe("track-c-old");
    act(() => ready("track-c", "track-c-next"));
    expect(useAppStore.getState().tracks[2].deck.mediaId).toBe("track-c-next");
    expect(useAppStore.getState().crossfader).toBe(0.4);
    unmount();
  });

  it("allows new peak cuts after 80ms without the one-second timed minimum", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak());
    act(() => { for (const request of [...requests]) ready(request.deck, request.mediaId); });
    act(() => { vi.advanceTimersByTime(79); peak(); });
    expect(requests).toHaveLength(3);
    act(() => { vi.advanceTimersByTime(1); peak(); });
    expect(requests).toHaveLength(6);
    unmount();
  });

  it("does not cancel a pending decoder on every rapid peak", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak());
    act(() => { vi.advanceTimersByTime(500); peak(); });
    expect(requests).toHaveLength(3);
    expect(canceled).toEqual([]);
    unmount();
  });

  it("retains a peak arriving during decoding and replays it after the committed frame", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak());
    act(() => { vi.advanceTimersByTime(80); peak(); });
    expect(requests.filter((request) => request.deck === "a")).toHaveLength(1);
    act(() => ready("a", "a-next"));
    act(() => vi.advanceTimersByTime(Math.ceil(1000 / useAppStore.getState().output.fps)));
    expect(requests.filter((request) => request.deck === "a")).toHaveLength(2);
    unmount();
  });

  it.each([
    { scene: "broken-signal" as const, amount: 0.05, extraCuts: 1 },
    { scene: "broken-signal" as const, amount: 0.67, extraCuts: 3 },
    { scene: "explosion" as const, amount: 0.34, extraCuts: 2 },
  ])("queues $extraCuts extra file cuts for a $scene peak burst, subject to the existing cooldown", ({ scene, amount, extraCuts }) => {
    useAppStore.getState().patchDeck("b", { playing: false });
    useAppStore.getState().patchDeck("track-c", { playing: false });
    useAppStore.getState().patchChaos({ enabled: true, amount, scene, mutateOnPeak: true });
    const { unmount } = renderHook(() => useAutoCuts());

    act(() => peak());
    expect(requests).toEqual([{ deck: "a", mediaId: "a-next" }]);
    // The same high level inside the cooldown cannot enqueue another burst.
    act(() => peak(0.95));
    expect(requests).toHaveLength(1);

    act(() => ready("a", "a-next"));
    const frameMs = Math.ceil(1000 / useAppStore.getState().output.fps);
    for (let index = 0; index < extraCuts; index += 1) {
      act(() => vi.advanceTimersByTime(frameMs));
      const request = requests.at(-1)!;
      expect(request.deck).toBe("a");
      expect(useAppStore.getState().media.some((item) => item.id === request.mediaId && item.kind === "video")).toBe(true);
      act(() => ready(request.deck, request.mediaId));
    }

    expect(requests.filter((request) => request.deck === "a")).toHaveLength(extraCuts + 1);
    unmount();
  });

  it.each([
    { enabled: false, amount: 1, mutateOnPeak: true, scene: "explosion" as const },
    { enabled: true, amount: 0, mutateOnPeak: true, scene: "explosion" as const },
    { enabled: true, amount: 0.8, mutateOnPeak: false, scene: "explosion" as const },
    { enabled: true, amount: 0.8, mutateOnPeak: true, scene: "psychedelic" as const },
  ])("does not enqueue a Caos burst unless all peak-burst settings are active: $scene/$enabled/$amount/$mutateOnPeak", (chaos) => {
    useAppStore.getState().patchDeck("b", { playing: false });
    useAppStore.getState().patchDeck("track-c", { playing: false });
    useAppStore.getState().patchChaos(chaos);
    const { unmount } = renderHook(() => useAutoCuts());

    act(() => peak());
    expect(requests).toEqual([{ deck: "a", mediaId: "a-next" }]);
    act(() => ready("a", "a-next"));
    act(() => vi.advanceTimersByTime(Math.ceil(1000 / useAppStore.getState().output.fps)));
    expect(requests.filter((request) => request.deck === "a")).toHaveLength(1);
    unmount();
  });

  it("drops queued Caos cuts without firing one when Caos is disabled", () => {
    useAppStore.getState().patchDeck("b", { playing: false });
    useAppStore.getState().patchDeck("track-c", { playing: false });
    useAppStore.getState().patchChaos({ enabled: true, amount: 1, scene: "explosion", mutateOnPeak: true });
    const { unmount } = renderHook(() => useAutoCuts());

    act(() => peak());
    expect(requests).toEqual([{ deck: "a", mediaId: "a-next" }]);
    act(() => ready("a", "a-next"));
    act(() => useAppStore.getState().patchChaos({ enabled: false }));
    act(() => vi.advanceTimersByTime(Math.ceil(1000 / useAppStore.getState().output.fps)));
    expect(requests.filter((request) => request.deck === "a")).toHaveLength(1);
    unmount();
  });

  it("respects audio.cutOnPeak when a Caos burst scene is active", () => {
    useAppStore.getState().patchChaos({ enabled: true, amount: 1, scene: "broken-signal", mutateOnPeak: true });
    useAppStore.getState().patchAudio({ cutOnPeak: false });
    const { unmount } = renderHook(() => useAutoCuts());

    act(() => peak());
    act(() => vi.advanceTimersByTime(1_000));
    expect(requests).toEqual([]);

    unmount();
  });

  it("preserves multiple eligible peaks while a decoder is busy", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak());
    for (let i = 0; i < 3; i++) act(() => { vi.advanceTimersByTime(80); peak(); });
    const frameMs = Math.ceil(1000 / useAppStore.getState().output.fps);
    for (let i = 0; i < 3; i++) {
      const request = requests.filter((candidate) => candidate.deck === "a").at(-1)!;
      act(() => ready(request.deck, request.mediaId));
      act(() => vi.advanceTimersByTime(frameMs));
    }
    expect(requests.filter((request) => request.deck === "a")).toHaveLength(4);
    unmount();
  });

  it("supports sub-second timed cuts with peaks disabled", () => {
    useAppStore.getState().patchAudio({ autoCut: true, cutOnPeak: false, cutMinSeconds: 0.05, cutMaxSeconds: 0.05 });
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => { vi.advanceTimersByTime(80); });
    expect(requests).toHaveLength(3);
    unmount();
  });
  it("prepares before a peak, keeps the visible clip unchanged, and arms the prepared candidate at the peak", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => vi.advanceTimersByTime(16));
    expect(preloads).toHaveLength(6);
    expect(requests).toEqual([]);
    act(() => ready("a", "a-next"));
    expect(useAppStore.getState().deckA.mediaId).toBe("a-old");
    act(() => peak());
    expect(requests).toEqual(["a", "b", "track-c"].map((deck) => ({ deck, mediaId: `${deck}-next` })));
    act(() => ready("a", "a-next"));
    expect(useAppStore.getState().deckA.mediaId).toBe("a-next");
    act(() => vi.advanceTimersByTime(16));
    expect(preloads.filter((signal) => signal.deck === "a")).toHaveLength(4);
    unmount();
  });
  it("randomizes only the selected tracks with automatic cuts off, including paused tracks", () => {
    const state = useAppStore.getState();
    state.patchAudio({ autoCut: false, cutOnPeak: false, enabled: false });
    state.patchDeck("track-c", { playing: false });
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => window.dispatchEvent(new CustomEvent(RANDOMIZE_TRACKS_EVENT, { detail: { trackIds: ["a", "track-c", "track-c", "removed"] } })));
    expect(requests).toEqual([{ deck: "a", mediaId: "a-next" }, { deck: "track-c", mediaId: "track-c-next" }]);
    act(() => { ready("a", "a-next"); ready("track-c", "track-c-next"); });
    expect(useAppStore.getState().tracks.map((track) => track.deck.mediaId)).toEqual(["a-next", "b-old", "track-c-next"]);
    expect(useAppStore.getState().tracks[2].deck.playing).toBe(true);
    unmount();
  });

  it("uses a ready reserve instead of waiting for the first slow decoder", () => {
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => vi.advanceTimersByTime(16));
    act(() => peak());
    expect(requests.find((signal) => signal.deck === "a")?.mediaId).toBe("a-next");
    act(() => window.dispatchEvent(new CustomEvent(GLITCHR_TRACK_CUT_READY_EVENT, { detail: { deck: "a", mediaId: "a-old", preload: true, reserve: true } })));
    expect(requests.at(-1)).toEqual({ deck: "a", mediaId: "a-old", reserve: true, promote: true });
    act(() => ready("a", "a-old"));
    expect(useAppStore.getState().deckA.mediaId).toBe("a-old");
    expect(canceled).toEqual([]);
    unmount();
  });

  it("cancels pending cuts when disabled and leaves paused tracks alone", () => {
    useAppStore.getState().patchDeck("b", { playing: false });
    const { unmount } = renderHook(() => useAutoCuts());
    act(() => peak());
    expect(requests.map((request) => request.deck)).toEqual(["a", "track-c"]);
    act(() => useAppStore.getState().patchAudio({ cutOnPeak: false }));
    expect(canceled).toEqual(["a", "track-c"]);
    act(() => { ready("a", "a-next"); vi.advanceTimersByTime(1_000); peak(); });
    expect(useAppStore.getState().deckA.mediaId).toBe("a-old");
    expect(requests).toHaveLength(2);
    unmount();
  });
});
