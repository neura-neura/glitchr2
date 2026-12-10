import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BYPASS_VISUAL, DEFAULT_VISUAL } from "@/lib/constants";
import { migratePersistedProjectState, useAppStore } from "./use-app-store";
import type { ChaosEffect, ChaosSettings, DeckState, MediaItem, OverlaySettings, TrackBlendSettings, TrackState } from "@/types";

const emptyDeck: DeckState = { mediaId: null, playing: true, speed: 1, muted: true, playbackMode: "loop" };

const defaultTrackBlend: TrackBlendSettings = {
  blendMode: "normal", brightness: 0, contrast: 1, saturation: 1, invert: false,
  pixelSize: 1, rgbSplit: 0, enabled: true, scale: 1, x: 0.5, y: 0.5,
  negative: false, singleColor: false, tolerance: 0.11, audioMotion: 0,
  tremorRate: 4, tremorDistance: 0.16, allowDeformation: false,
};

const testTrack = (id: string): TrackState => ({
  id,
  name: `Track ${id}`,
  mediaIds: [],
  deck: { ...emptyDeck },
  visual: { ...DEFAULT_VISUAL },
  opacity: 1,
  blend: { ...defaultTrackBlend },
});

const testMedia = (id: string): MediaItem => ({
  id,
  path: `C:/media/${id}.mp4`,
  name: `${id}.mp4`,
  kind: "video",
});

describe("project persistence", () => {
  let setItem: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    setItem = vi.spyOn(Storage.prototype, "setItem");
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    setItem.mockRestore();
  });

  it("ignores transient meters and debounces durable control changes", () => {
    const originalVisual = useAppStore.getState().visual;
    useAppStore.getState().setAudioMeter({ level: 0.8, rms: 0.4, low: 0.8, mid: 0, high: 0, peak: true });
    useAppStore.getState().setStatus("Transient status");
    vi.advanceTimersByTime(1_000);
    expect(setItem).not.toHaveBeenCalled();

    useAppStore.getState().patchVisual({ glitch: 0.4 });
    useAppStore.getState().patchVisual({ glitch: 0.7 });
    vi.advanceTimersByTime(219);
    expect(setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);

    useAppStore.setState({ visual: originalVisual });
  });

  it("panic produces a neutral visual pipeline and hides the overlay", () => {
    const originalVisual = useAppStore.getState().visual;
    const originalOverlay = useAppStore.getState().overlay;
    useAppStore.setState({
      visual: { ...originalVisual, classicAlgorithm: "floyd-steinberg", glitch: 1, audioZoom: 1 },
      overlay: { ...originalOverlay, enabled: true, mediaPath: "mask.png" },
    });

    useAppStore.getState().panicBypass();
    expect(useAppStore.getState().visual).toEqual(BYPASS_VISUAL);
    expect(useAppStore.getState().overlay.enabled).toBe(false);

    useAppStore.setState({ visual: originalVisual, overlay: originalOverlay });
  });

  it("keeps playhead seeks transient and persists cue edits and duration", () => {
    const original = useAppStore.getState();
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    useAppStore.getState().seekSubtitle(15);
    vi.advanceTimersByTime(1_000);
    expect(setItem).not.toHaveBeenCalled();

    useAppStore.getState().patchSubtitleSettings({ duration: 240 });
    const id = useAppStore.getState().addSubtitleCue({ start: 20, end: 21, text: "Cue" });
    expect(useAppStore.getState().subtitleSettings.enabled).toBe(true);
    expect(useAppStore.getState().selectedSubtitleId).toBe(id);

    useAppStore.getState().updateSubtitleCue(id, { x: 2, y: -1, transition: "fade" });
    expect(useAppStore.getState().subtitleSettings.cues[0]).toMatchObject({ x: 1, y: 0, transition: "fade" });
    useAppStore.getState().removeSubtitleCue(id);
    expect(useAppStore.getState().selectedSubtitleId).toBeNull();

    vi.advanceTimersByTime(220);
    expect(setItem).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(window.localStorage.getItem("glitchr-live-project-v1") ?? "{}") as {
      state?: { subtitleSettings?: { duration?: number; cues?: unknown[] } };
    };
    expect(saved.state?.subtitleSettings).toMatchObject({ duration: 240, cues: [] });

    useAppStore.setState({
      subtitleSettings: original.subtitleSettings,
      subtitleClock: original.subtitleClock,
      selectedSubtitleId: original.selectedSubtitleId,
    });
    vi.advanceTimersByTime(220);
  });

  it("migrates a version 1 shared library and visual state into both original tracks", () => {
    const first = testMedia("legacy-one");
    const second = testMedia("legacy-two");
    const visual = { ...DEFAULT_VISUAL, glitch: 0.73 };
    const migrated = migratePersistedProjectState({
      media: [first, second],
      deckA: { ...emptyDeck, mediaId: first.id, muted: false },
      deckB: { ...emptyDeck, mediaId: second.id, muted: false },
      visual,
      output: { recordSystemAudio: true, recordVideoAudio: true },
    }, 1);

    expect(migrated.tracks).toHaveLength(2);
    expect(migrated.tracks?.map((track) => track.mediaIds)).toEqual([[first.id, second.id], [first.id, second.id]]);
    expect(migrated.tracks?.map((track) => track.visual)).toEqual([visual, visual]);
    expect(migrated.tracks?.map((track) => track.blend)).toEqual([defaultTrackBlend, defaultTrackBlend]);
    expect(migrated.deckA?.mediaId).toBe(first.id);
    expect(migrated.deckB?.mediaId).toBe(second.id);
    expect(migrated.deckA?.muted).toBe(true);
    expect(migrated.deckB?.muted).toBe(true);
    expect(migrated.activeDeck).toBe("a");
    expect(migrated.audio).toMatchObject({ peakThreshold: 0.55, peakCooldownMs: 80, cutMinSeconds: 1, cutMaxSeconds: 5 });
    expect(migrated.output).toMatchObject({ recordSystemAudio: true, recordVideoAudio: false });
  });

  it("preserves per-track media and visual state when loading a version 2 project", () => {
    const first = testMedia("v2-one");
    const second = testMedia("v2-two");
    const trackA = { ...testTrack("a"), mediaIds: [first.id], deck: { ...emptyDeck, mediaId: first.id } };
    const effects = {
      ...testTrack("effects"),
      mediaIds: [second.id],
      deck: { ...emptyDeck, mediaId: second.id },
      visual: { ...DEFAULT_VISUAL, glitch: 0.62 },
      opacity: 0.45,
      blend: undefined,
    };
    const migrated = migratePersistedProjectState({
      media: [first, second], tracks: [trackA, effects], activeDeck: effects.id,
      deckA: trackA.deck, deckB: emptyDeck, visual: DEFAULT_VISUAL,
    }, 2);

    expect(migrated.tracks?.map((track) => track.mediaIds)).toEqual([[first.id], [second.id]]);
    expect(migrated.tracks?.[1]).toMatchObject({ id: "effects", opacity: 0.45, visual: { glitch: 0.62 } });
    expect(migrated.tracks?.[1]?.blend).toEqual(defaultTrackBlend);
    expect(migrated.activeDeck).toBe("effects");
    expect(migrated.visual).toEqual(effects.visual);
  });

  it("inherits old local tremor controls from the saved global settings", () => {
    const legacy = migratePersistedProjectState({
      media: [],
      tracks: [
        { ...testTrack("a"), blend: { enabled: true } as unknown as TrackBlendSettings },
        { ...testTrack("b"), blend: { ...defaultTrackBlend, tremorRate: 8, tremorDistance: 0.31 } },
      ],
      activeDeck: "a",
      chaos: { tremorRate: 12.5, tremorDistance: 0.42 },
      overlay: { enabled: true },
    }, 2);

    expect(legacy.tracks?.[0].blend).toMatchObject({ tremorRate: 12.5, tremorDistance: 0.42 });
    expect(legacy.tracks?.[1].blend).toMatchObject({ tremorRate: 8, tremorDistance: 0.31 });
    expect(legacy.overlay).toMatchObject({ tremorRate: 12.5, tremorDistance: 0.42 });
  });

  it("keeps tremor rate and distance independent for each track, overlay, and final output", () => {
    const original = useAppStore.getState();
    useAppStore.setState({
      tracks: [testTrack("a"), testTrack("b")],
      activeDeck: "a",
      overlay: { ...original.overlay, tremorRate: 4, tremorDistance: 0.16 },
      chaos: { ...original.chaos, tremorRate: 4, tremorDistance: 0.16 },
    });
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    try {
      expect(useAppStore.getState().tracks.map(({ blend }) => [blend.tremorRate, blend.tremorDistance])).toEqual([[4, 0.16], [4, 0.16]]);
      useAppStore.getState().patchTrack("a", { blend: { tremorRate: 8, tremorDistance: 0.2 } });
      useAppStore.getState().patchTrack("b", { blend: { tremorRate: 60, tremorDistance: -0.2 } });
      useAppStore.getState().patchOverlay({ tremorRate: 0.1, tremorDistance: 0.8 });
      useAppStore.getState().patchChaos({ tremorRate: 3.5, tremorDistance: 0.36 });

      const state = useAppStore.getState();
      expect(state.tracks.map(({ blend }) => [blend.tremorRate, blend.tremorDistance])).toEqual([[8, 0.2], [30, 0]]);
      expect(state.overlay).toMatchObject({ tremorRate: 0.5, tremorDistance: 0.5 });
      expect(state.chaos).toMatchObject({ tremorRate: 3.5, tremorDistance: 0.36 });

      vi.advanceTimersByTime(220);
      const saved = JSON.parse(window.localStorage.getItem("glitchr-live-project-v1") ?? "{}") as {
        state?: { tracks?: TrackState[]; overlay?: OverlaySettings; chaos?: ChaosSettings };
      };
      expect(saved.state?.tracks?.map(({ blend }) => [blend.tremorRate, blend.tremorDistance])).toEqual([[8, 0.2], [30, 0]]);
      expect(saved.state?.overlay).toMatchObject({ tremorRate: 0.5, tremorDistance: 0.5 });
      expect(saved.state?.chaos).toMatchObject({ tremorRate: 3.5, tremorDistance: 0.36 });
    } finally {
      useAppStore.setState(original, true);
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });

  it("protects track proportions by default and persists deformation only per track", () => {
    const original = useAppStore.getState();
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    try {
      const legacyTrack = {
        ...testTrack("legacy"),
        blend: { ...defaultTrackBlend, allowDeformation: "yes" } as unknown as TrackBlendSettings,
      };
      const migrated = migratePersistedProjectState({ media: [], tracks: [legacyTrack], activeDeck: "legacy" }, 2);
      expect(migrated.tracks?.[0].blend.allowDeformation).toBe(false);

      expect(useAppStore.getState().tracks.find((track) => track.id === "a")?.blend.allowDeformation).toBe(false);
      useAppStore.getState().patchTrack("a", { blend: { allowDeformation: true } });
      expect(useAppStore.getState().tracks.find((track) => track.id === "a")?.blend.allowDeformation).toBe(true);
      expect(useAppStore.getState().overlay).not.toHaveProperty("allowDeformation");

      vi.advanceTimersByTime(220);
      const saved = JSON.parse(window.localStorage.getItem("glitchr-live-project-v1") ?? "{}") as {
        state?: { tracks?: TrackState[]; overlay?: Record<string, unknown> };
      };
      expect(saved.state?.tracks?.find((track) => track.id === "a")?.blend.allowDeformation).toBe(true);
      expect(saved.state?.overlay).not.toHaveProperty("allowDeformation");
    } finally {
      useAppStore.setState(original, true);
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });

  it("keeps track libraries, deck assignments, and visual effects independent", () => {
    const original = useAppStore.getState();
    const trackA = testTrack("a");
    const trackB = testTrack("b");
    useAppStore.setState({
      media: [], tracks: [trackA, trackB], activeDeck: "a",
      deckA: trackA.deck, deckB: trackB.deck, visual: trackA.visual,
    });
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    try {
      const addedTrackId = useAppStore.getState().addTrack();
      const first = testMedia("track-a-media");
      const second = testMedia("track-c-media");
      useAppStore.getState().addMedia([first]);
      useAppStore.getState().setActiveDeck(addedTrackId);
      useAppStore.getState().addMedia([second]);
      useAppStore.getState().patchTrack(addedTrackId, {
        name: "Effects", opacity: 0.4, blend: { scale: 0.7, x: 0.2 },
      });
      useAppStore.getState().patchTrack(addedTrackId, { blend: { negative: true } });
      useAppStore.getState().patchVisual({ glitch: 0.25 });

      let state = useAppStore.getState();
      expect(state.tracks.find((track) => track.id === "a")?.mediaIds).toEqual([first.id]);
      expect(state.tracks.find((track) => track.id === addedTrackId)).toMatchObject({
        name: "Effects", opacity: 0.4, mediaIds: [second.id],
        deck: { mediaId: second.id }, visual: { glitch: 0.25 },
        blend: { enabled: true, blendMode: "normal", scale: 0.7, x: 0.2, y: 0.5, negative: true },
      });
      expect(state.visual).toBe(state.tracks.find((track) => track.id === addedTrackId)?.visual);
      expect(state.assignMedia(addedTrackId, first.id)).toBeUndefined();
      expect(useAppStore.getState().tracks.find((track) => track.id === addedTrackId)?.deck.mediaId).toBe(second.id);
      expect(useAppStore.getState().nextMedia(addedTrackId)).toBe(second.id);

      useAppStore.getState().setActiveDeck("a");
      useAppStore.getState().patchVisual({ invert: true });
      useAppStore.getState().patchOverlay({ enabled: true });
      useAppStore.getState().applyPreset({ id: "test", name: "Active only", visual: { ...DEFAULT_VISUAL, glitch: 0.8, invert: true } });
      state = useAppStore.getState();
      expect(state.visual).toMatchObject({ invert: true, glitch: 0.8 });
      expect(state.tracks.find((track) => track.id === addedTrackId)?.visual.glitch).toBe(0.25);

      useAppStore.getState().setActiveDeck(addedTrackId);
      useAppStore.getState().panicBypass();
      state = useAppStore.getState();
      expect(state.tracks.find((track) => track.id === addedTrackId)?.visual).toEqual(BYPASS_VISUAL);
      expect(state.tracks.find((track) => track.id === "a")?.visual.glitch).toBe(0.8);
      expect(state.overlay.enabled).toBe(false);

      useAppStore.getState().removeTrack(addedTrackId);
      expect(useAppStore.getState().tracks.some((track) => track.id === addedTrackId)).toBe(false);
      expect(useAppStore.getState().activeDeck).toBe("a");
      useAppStore.getState().removeTrack("a");
      useAppStore.getState().removeTrack("b");
      expect(useAppStore.getState().tracks.map((track) => track.id)).toEqual(["b"]);
      expect(useAppStore.getState().deckA).toEqual(emptyDeck);
    } finally {
      useAppStore.setState(original, true);
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });

  it("bounds fast peak-cut controls and supports disabling them", () => {
    const originalAudio = useAppStore.getState().audio;
    try {
      useAppStore.getState().patchAudio({
        autoCut: false,
        cutOnPeak: false,
        peakThreshold: 1.4,
        peakCooldownMs: 5,
        cutMinSeconds: 0.01,
        cutMaxSeconds: 45,
      });
      expect(useAppStore.getState().audio).toMatchObject({
        autoCut: false, cutOnPeak: false, peakThreshold: 1, peakCooldownMs: 10,
        cutMinSeconds: 0.05, cutMaxSeconds: 30,
      });

      useAppStore.getState().patchAudio({ peakThreshold: 0.35, peakCooldownMs: 2_500, cutMinSeconds: 12 });
      expect(useAppStore.getState().audio).toMatchObject({
        peakThreshold: 0.35, peakCooldownMs: 2_000, cutMinSeconds: 12, cutMaxSeconds: 30,
      });
      useAppStore.getState().patchAudio({ cutMaxSeconds: 0.05 });
      expect(useAppStore.getState().audio).toMatchObject({ cutMinSeconds: 12, cutMaxSeconds: 12 });
    } finally {
      useAppStore.setState({ audio: originalAudio });
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });

  it("normalizes, persists, mutates, and restores chaos without changing the visual mix", () => {
    const original = useAppStore.getState();
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    try {
      const legacy = migratePersistedProjectState({ media: [], tracks: [], activeDeck: "a" }, 2);
      expect(legacy.chaos).toEqual({
        enabled: false,
        amount: 0.65,
        motion: 0.5,
        audioReaction: 0.7,
        tremor: 0.75,
        tremorRate: 4,
        tremorDistance: 0.16,
        scene: "psychedelic",
        autoMutate: true,
        mutateOnPeak: true,
        strobe: false,
        seed: 1,
        locks: [],
      });

      useAppStore.getState().patchChaos({
        enabled: true,
        amount: 1.5,
        motion: -0.2,
        audioReaction: 0.42,
        tremor: 1.2,
        tremorRate: 60,
        tremorDistance: -0.2,
        scene: "tunnel",
        autoMutate: false,
        mutateOnPeak: false,
        strobe: true,
        seed: 4.8,
        locks: ["feedback", "feedback", "collision", "unknown"] as ChaosEffect[],
      } as Partial<ChaosSettings>);
      expect(useAppStore.getState().chaos).toMatchObject({
        enabled: true,
        amount: 1,
        motion: 0,
        audioReaction: 0.42,
        tremor: 1,
        tremorRate: 30,
        tremorDistance: 0,
        scene: "tunnel",
        autoMutate: false,
        mutateOnPeak: false,
        strobe: true,
        seed: 4,
        locks: ["feedback", "collision"],
      });

      useAppStore.getState().patchChaos({ tremorRate: 18.5, tremorDistance: 0.32 });

      const visual = useAppStore.getState().visual;
      const tracks = useAppStore.getState().tracks;
      useAppStore.getState().mutateChaos();
      expect(useAppStore.getState().chaos.seed).toBe(5);

      useAppStore.getState().restoreChaos();
      expect(useAppStore.getState().chaos).toMatchObject({ enabled: false, strobe: false, seed: 6, scene: "tunnel", tremor: 1, tremorRate: 18.5, tremorDistance: 0.32 });
      expect(useAppStore.getState().visual).toBe(visual);
      expect(useAppStore.getState().tracks).toBe(tracks);

      vi.advanceTimersByTime(220);
      expect(setItem).toHaveBeenCalledTimes(1);
      const saved = JSON.parse(window.localStorage.getItem("glitchr-live-project-v1") ?? "{}") as {
        version?: number;
        state?: { chaos?: ChaosSettings };
      };
      expect(saved.version).toBe(3);
      expect(saved.state?.chaos).toMatchObject({ enabled: false, strobe: false, seed: 6, locks: ["feedback", "collision"], tremor: 1, tremorRate: 18.5, tremorDistance: 0.32 });
    } finally {
      useAppStore.setState(original, true);
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });

  it("keeps video audio muted through persisted state and store updates", () => {
    const original = useAppStore.getState();
    const first = testTrack("a");
    const second = testTrack("b");
    useAppStore.setState({
      tracks: [first, second], activeDeck: "a", deckA: first.deck, deckB: second.deck,
      visual: first.visual,
    });
    vi.advanceTimersByTime(220);
    setItem.mockClear();
    window.localStorage.clear();

    try {
      useAppStore.getState().patchDeck("a", { muted: false });
      useAppStore.getState().patchDeck("b", { muted: false });
      useAppStore.getState().patchOutput({ recordVideoAudio: true, recordSystemAudio: false });

      const state = useAppStore.getState();
      expect(state.tracks.map((track) => track.deck.muted)).toEqual([true, true]);
      expect(state.deckA.muted).toBe(true);
      expect(state.deckB.muted).toBe(true);
      expect(state.output.recordVideoAudio).toBe(false);
      expect(state.output.recordSystemAudio).toBe(false);

      useAppStore.setState({
        tracks: state.tracks.map((track) => ({ ...track, deck: { ...track.deck, muted: false } })),
        deckA: { ...state.deckA, muted: false },
        deckB: { ...state.deckB, muted: false },
        output: { ...state.output, recordVideoAudio: true },
      });
      expect(useAppStore.getState().tracks.map((track) => track.deck.muted)).toEqual([true, true]);
      expect(useAppStore.getState().deckA.muted).toBe(true);
      expect(useAppStore.getState().deckB.muted).toBe(true);
      expect(useAppStore.getState().output.recordVideoAudio).toBe(false);

      const migrated = migratePersistedProjectState({
        media: [],
        tracks: state.tracks.map((track) => ({ ...track, deck: { ...track.deck, muted: false } })),
        activeDeck: "a",
        output: { ...state.output, recordVideoAudio: true },
      }, 2);
      expect(migrated.tracks?.map((track) => track.deck.muted)).toEqual([true, true]);
      expect(migrated.output?.recordVideoAudio).toBe(false);
    } finally {
      useAppStore.setState(original, true);
      vi.advanceTimersByTime(220);
      setItem.mockClear();
      window.localStorage.clear();
    }
  });
});
