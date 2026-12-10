import { create } from "zustand";
import { GLITCHR_SEEK_RANDOM_EVENT, randomIndex } from "@/lib/media-random";
import { DEFAULT_CHAOS } from "@/lib/chaos";
import { BYPASS_VISUAL, DEFAULT_VISUAL, FACTORY_PRESETS } from "@/lib/constants";
import type {
  AudioDevice,
  AudioMeter,
  AudioSettings,
  ChaosEffect,
  ChaosScene,
  ChaosSettings,
  DeckId,
  DeckState,
  EngineStats,
  MediaItem,
  OverlaySettings,
  OutputSettings,
  PerformancePreset,
  SubtitleClock,
  SubtitleCue,
  SubtitleSettings,
  TrackBlendSettings,
  TrackState,
  VisualSettings,
} from "@/types";
import {
  DEFAULT_SUBTITLE_SETTINGS,
  MAX_SUBTITLE_DURATION,
  MIN_SUBTITLE_DURATION,
  normalizeSubtitleCue,
  normalizeSubtitleSettings,
  subtitleTimeAt,
} from "@/lib/subtitle-timeline";

const defaultDeck: DeckState = {
  mediaId: null,
  playing: true,
  speed: 1,
  muted: true,
  playbackMode: "loop",
};

const defaultOverlay: OverlaySettings = {
  mediaPath: null,
  playing: true, speed: 1, blendMode: "normal", brightness: 0, contrast: 1, saturation: 1, invert: false, pixelSize: 1, rgbSplit: 0,
  enabled: false,
  opacity: 1,
  scale: 0.28,
  x: 0.5,
  y: 0.5,
  negative: true,
  singleColor: false,
  tolerance: 0.11,
  audioMotion: 0.35,
  tremorRate: 4,
  tremorDistance: 0.16,
};

const defaultAudio: AudioSettings = {
  enabled: true,
  band: "low",
  sensitivity: 1,
  autoCut: true,
  cutOnPeak: true,
  peakThreshold: 0.55,
  peakCooldownMs: 80,
  cutMinSeconds: 1,
  cutMaxSeconds: 5,
  deviceId: null,
};

const defaultTrackBlend: TrackBlendSettings = {
  blendMode: "normal",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  invert: false,
  pixelSize: 1,
  rgbSplit: 0,
  enabled: true,
  scale: 1,
  x: 0.5,
  y: 0.5,
  negative: false,
  singleColor: false,
  tolerance: 0.11,
  audioMotion: 0,
  tremorRate: 4,
  tremorDistance: 0.16,
  allowDeformation: false,
};

const defaultOutput: OutputSettings = {
  trackMixMode: "layers",
  width: 1920,
  height: 1080,
  fps: 60,
  showHud: false,
  safeArea: false,
  previewScale: 0, recordingQuality: "standard", recordSystemAudio: true, recordVideoAudio: false,
};

const silentMeter: AudioMeter = {
  level: 0,
  rms: 0,
  low: 0,
  mid: 0,
  high: 0,
  peak: false,
};

const initialStats: EngineStats = {
  fps: 0,
  droppedFrames: 0,
  width: 0,
  height: 0,
  renderer: "Inicializando GPU",
};

const initialSubtitleClock: SubtitleClock = { time: 0, playing: false, updatedAtMs: Date.now() };

const chaosEffects: ChaosEffect[] = ["feedback", "kaleidoscope", "distortion", "color", "temporal", "collision"];
const chaosScenes: ChaosScene[] = ["psychedelic", "broken-signal", "tunnel", "melt", "explosion"];

const makeSubtitleId = () => `subtitle-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const clampSubtitleTime = (time: number, duration: number) =>
  Math.min(Math.max(0, Number.isFinite(time) ? time : 0), duration);

const revokeTransientMedia = (items: MediaItem[]) => {
  if (typeof URL === "undefined") return;
  for (const item of items) {
    if (item.path.startsWith("blob:")) URL.revokeObjectURL(item.path);
  }
};

type TrackPatch = Partial<Omit<TrackState, "id" | "deck" | "visual" | "blend">> & {
  blend?: Partial<TrackBlendSettings>;
};

interface AppState {
  media: MediaItem[];
  tracks: TrackState[];
  activeDeck: DeckId;
  deckA: DeckState;
  deckB: DeckState;
  crossfader: number;
  visual: VisualSettings;
  overlay: OverlaySettings;
  audio: AudioSettings;
  chaos: ChaosSettings;
  output: OutputSettings;
  subtitleSettings: SubtitleSettings;
  subtitleClock: SubtitleClock;
  selectedSubtitleId: string | null;
  audioMeter: AudioMeter;
  audioDevices: AudioDevice[];
  engineStats: EngineStats;
  customPresets: PerformancePreset[];
  recording: boolean;
  statusMessage: string;
  addTrack: () => string;
  removeTrack: (id: DeckId) => void;
  patchTrack: (id: DeckId, patch: TrackPatch) => void;
  addMedia: (items: MediaItem[], targetDeck?: DeckId) => void;
  replaceMedia: (items: MediaItem[], targetDeck?: DeckId) => void;
  removeMedia: (id: string, targetDeck?: DeckId) => void;
  clearMedia: (targetDeck?: DeckId) => void;
  setActiveDeck: (deck: DeckId) => void;
  assignMedia: (deck: DeckId, mediaId: string | null) => void;
  patchDeck: (deck: DeckId, patch: Partial<DeckState>) => void;
  nextMedia: (deck: DeckId, random?: boolean) => string | null;
  setCrossfader: (value: number) => void;
  patchVisual: (patch: Partial<VisualSettings>) => void;
  resetVisual: () => void;
  panicBypass: () => void;
  patchOverlay: (patch: Partial<OverlaySettings>) => void;
  patchAudio: (patch: Partial<AudioSettings>) => void;
  patchChaos: (patch: Partial<ChaosSettings>) => void;
  mutateChaos: () => void;
  restoreChaos: () => void;
  patchOutput: (patch: Partial<OutputSettings>) => void;
  patchSubtitleSettings: (patch: Partial<SubtitleSettings>) => void;
  addSubtitleCue: (cue?: Partial<SubtitleCue>) => string;
  updateSubtitleCue: (id: string, patch: Partial<SubtitleCue>) => void;
  removeSubtitleCue: (id: string) => void;
  selectSubtitleCue: (id: string | null) => void;
  seekSubtitle: (time: number) => void;
  setSubtitlePlaying: (playing: boolean) => void;
  setAudioMeter: (meter: AudioMeter) => void;
  setAudioDevices: (devices: AudioDevice[]) => void;
  setEngineStats: (stats: EngineStats) => void;
  setRecording: (recording: boolean) => void;
  applyPreset: (preset: PerformancePreset) => void;
  savePreset: (name: string) => void;
  deletePreset: (id: string) => void;
  setStatus: (message: string) => void;
}

type PersistedProject = Pick<
  AppState,
  "media" | "tracks" | "activeDeck" | "deckA" | "deckB" | "crossfader" | "visual" | "overlay" | "audio" | "chaos" | "output" | "customPresets" | "subtitleSettings"
>;

interface PersistedProjectEnvelope {
  state: Partial<PersistedProject>;
  version: number;
}

const PROJECT_STORAGE_KEY = "glitchr-live-project-v1";
const PROJECT_STORAGE_VERSION = 3;

const persistentMedia = (media: MediaItem[]) =>
  media.filter((item) => item.kind !== "camera" && item.kind !== "screen" && !item.path.startsWith("blob:"));

const trackLabel = (id: DeckId) => id === "a" ? "Pista A" : id === "b" ? "Pista B" : id;

const makeTrack = (
  id: DeckId,
  name = trackLabel(id),
  mediaIds: string[] = [],
  deck: DeckState = defaultDeck,
  visual: VisualSettings = DEFAULT_VISUAL,
  opacity = 1,
  blend: Partial<TrackBlendSettings> = {},
  blendFallback: Pick<OverlaySettings, "tremorRate" | "tremorDistance"> = defaultTrackBlend,
): TrackState => ({
  id,
  name,
  mediaIds: [...mediaIds],
  deck: { ...defaultDeck, ...deck, muted: true },
  visual: { ...DEFAULT_VISUAL, ...visual },
  opacity: Math.min(1, Math.max(0, Number.isFinite(opacity) ? opacity : 1)),
  blend: normalizeTrackBlend(blend, blendFallback),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeTrackBlend = (
  value: unknown,
  fallback: Pick<OverlaySettings, "tremorRate" | "tremorDistance"> = defaultTrackBlend,
): TrackBlendSettings => {
  const source = isRecord(value) ? value : {};
  const bounded = (raw: unknown, defaultValue: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof raw === "number" && Number.isFinite(raw) ? raw : defaultValue));
  return {
    ...defaultTrackBlend,
    ...source,
    tremorRate: bounded(source.tremorRate, fallback.tremorRate, 0.5, 30),
    tremorDistance: bounded(source.tremorDistance, fallback.tremorDistance, 0, 0.5),
    allowDeformation: typeof source.allowDeformation === "boolean"
      ? source.allowDeformation
      : defaultTrackBlend.allowDeformation,
  } as TrackBlendSettings;
};

const normalizeOverlaySettings = (
  value: unknown,
  fallback: Pick<OverlaySettings, "tremorRate" | "tremorDistance"> = defaultOverlay,
): OverlaySettings => {
  const source = isRecord(value) ? value : {};
  const bounded = (raw: unknown, defaultValue: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof raw === "number" && Number.isFinite(raw) ? raw : defaultValue));
  return {
    ...defaultOverlay,
    ...source,
    tremorRate: bounded(source.tremorRate, fallback.tremorRate, 0.5, 30),
    tremorDistance: bounded(source.tremorDistance, fallback.tremorDistance, 0, 0.5),
  } as OverlaySettings;
};

const normalizeAudioSettings = (value: unknown): AudioSettings => {
  const source = isRecord(value) ? value : {};
  const merged = { ...defaultAudio, ...source } as AudioSettings;
  const bounded = (raw: number, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(raw) ? raw : fallback));
  const peakThreshold = bounded(merged.peakThreshold, defaultAudio.peakThreshold, 0, 1);
  const peakCooldownMs = Math.round(bounded(merged.peakCooldownMs, defaultAudio.peakCooldownMs, 10, 2_000));
  let cutMinSeconds = bounded(merged.cutMinSeconds, defaultAudio.cutMinSeconds, 0.05, 30);
  let cutMaxSeconds = bounded(merged.cutMaxSeconds, defaultAudio.cutMaxSeconds, 0.05, 30);
  if (cutMinSeconds > cutMaxSeconds) cutMaxSeconds = cutMinSeconds;
  return { ...merged, peakThreshold, peakCooldownMs, cutMinSeconds, cutMaxSeconds };
};

const normalizeChaosSettings = (value: unknown): ChaosSettings => {
  const source = isRecord(value) ? value : {};
  const bounded = (raw: unknown, fallback: number) =>
    Math.min(1, Math.max(0, typeof raw === "number" && Number.isFinite(raw) ? raw : fallback));
  const boundedBetween = (raw: unknown, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof raw === "number" && Number.isFinite(raw) ? raw : fallback));
  const boolean = (raw: unknown, fallback: boolean) => typeof raw === "boolean" ? raw : fallback;
  const rawLocks = Array.isArray(source.locks) ? source.locks : DEFAULT_CHAOS.locks;
  const locks = [...new Set(rawLocks.filter((effect): effect is ChaosEffect =>
    typeof effect === "string" && chaosEffects.includes(effect as ChaosEffect)))];
  const rawSeed = source.seed;
  const seed = typeof rawSeed === "number" && Number.isFinite(rawSeed)
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(rawSeed)))
    : DEFAULT_CHAOS.seed;

  return {
    enabled: boolean(source.enabled, DEFAULT_CHAOS.enabled),
    amount: bounded(source.amount, DEFAULT_CHAOS.amount),
    motion: bounded(source.motion, DEFAULT_CHAOS.motion),
    audioReaction: bounded(source.audioReaction, DEFAULT_CHAOS.audioReaction),
    tremor: bounded(source.tremor, DEFAULT_CHAOS.tremor),
    tremorRate: boundedBetween(source.tremorRate, DEFAULT_CHAOS.tremorRate, 0.5, 30),
    tremorDistance: boundedBetween(source.tremorDistance, DEFAULT_CHAOS.tremorDistance, 0, 0.5),
    scene: typeof source.scene === "string" && chaosScenes.includes(source.scene as ChaosScene)
      ? source.scene as ChaosScene
      : DEFAULT_CHAOS.scene,
    autoMutate: boolean(source.autoMutate, DEFAULT_CHAOS.autoMutate),
    mutateOnPeak: boolean(source.mutateOnPeak, DEFAULT_CHAOS.mutateOnPeak),
    strobe: boolean(source.strobe, DEFAULT_CHAOS.strobe),
    seed,
    locks,
  };
};

const nextChaosSeed = (seed: number) => seed >= Number.MAX_SAFE_INTEGER ? 1 : seed + 1;

export const migratePersistedProjectState = (savedState: unknown, version: number): Partial<PersistedProject> => {
  if (!isRecord(savedState) || (version !== 1 && version !== 2 && version !== PROJECT_STORAGE_VERSION)) return {};
  const state = savedState as Partial<PersistedProject>;
  const legacyChaos = normalizeChaosSettings(state.chaos);
  const media = Array.isArray(state.media) ? persistentMedia(state.media) : [];
  const mediaIds = new Set(media.map((item) => item.id));
  const legacyVisual = { ...DEFAULT_VISUAL, ...(isRecord(state.visual) ? state.visual : {}) } as VisualSettings;
  const legacyDeckA = { ...defaultDeck, ...(isRecord(state.deckA) ? state.deckA : {}), muted: true } as DeckState;
  const legacyDeckB = { ...defaultDeck, ...(isRecord(state.deckB) ? state.deckB : {}), muted: true } as DeckState;

  let tracks: TrackState[];
  if (Array.isArray(state.tracks)) {
    const seen = new Set<string>();
    tracks = state.tracks.flatMap((value) => {
      if (!isRecord(value) || typeof value.id !== "string" || !value.id || seen.has(value.id)) return [];
      seen.add(value.id);
      const id = value.id;
      const collection = Array.isArray(value.mediaIds)
        ? [...new Set(value.mediaIds.filter((mediaId): mediaId is string => typeof mediaId === "string" && mediaIds.has(mediaId)))]
        : [];
      const rawDeck: Record<string, unknown> = isRecord(value.deck) ? value.deck : {};
      const requestedMediaId = typeof rawDeck.mediaId === "string" && collection.includes(rawDeck.mediaId)
        ? rawDeck.mediaId
        : collection[0] ?? null;
      const deck = { ...defaultDeck, ...rawDeck, mediaId: requestedMediaId, muted: true } as DeckState;
      const visual = { ...DEFAULT_VISUAL, ...(isRecord(value.visual) ? value.visual : legacyVisual) } as VisualSettings;
      const blend = isRecord(value.blend) ? value.blend as Partial<TrackBlendSettings> : {};
      return [makeTrack(
        id,
        typeof value.name === "string" && value.name.trim() ? value.name : trackLabel(id),
        collection,
        deck,
        visual,
        typeof value.opacity === "number" ? value.opacity : 1,
        blend,
        legacyChaos,
      )];
    });
    if (tracks.length === 0) {
      tracks = [
        makeTrack("a", "Pista A", [], defaultDeck, DEFAULT_VISUAL, 1, {}, legacyChaos),
        makeTrack("b", "Pista B", [], defaultDeck, DEFAULT_VISUAL, 1, {}, legacyChaos),
      ];
    }
  } else {
    // Version 1 stored one shared library and one visual pipeline. Give both
    // original tracks a copy so existing projects behave the same after upgrade.
    const collection = media.map((item) => item.id);
    tracks = [
      makeTrack("a", "Pista A", collection, legacyDeckA, legacyVisual, 1, {}, legacyChaos),
      makeTrack("b", "Pista B", collection, legacyDeckB, legacyVisual, 1, {}, legacyChaos),
    ];
  }

  const activeDeck = typeof state.activeDeck === "string" && tracks.some((track) => track.id === state.activeDeck)
    ? state.activeDeck
    : tracks[0].id;
  const trackA = tracks.find((track) => track.id === "a");
  const trackB = tracks.find((track) => track.id === "b");
  const activeTrack = tracks.find((track) => track.id === activeDeck)!;

  return {
    ...state,
    media,
    tracks,
    activeDeck,
    deckA: trackA?.deck ?? legacyDeckA,
    deckB: trackB?.deck ?? legacyDeckB,
    visual: activeTrack.visual,
    audio: normalizeAudioSettings(state.audio),
    chaos: legacyChaos,
    overlay: normalizeOverlaySettings(state.overlay, legacyChaos),
    output: { ...defaultOutput, ...(isRecord(state.output) ? state.output : {}), recordVideoAudio: false } as OutputSettings,
  };
};

const syncTrackAliases = (state: AppState, tracks: TrackState[], activeDeck = state.activeDeck) => ({
  tracks,
  activeDeck,
  deckA: tracks.find((track) => track.id === "a")?.deck ?? { ...defaultDeck },
  deckB: tracks.find((track) => track.id === "b")?.deck ?? { ...defaultDeck },
  visual: tracks.find((track) => track.id === activeDeck)?.visual ?? { ...DEFAULT_VISUAL },
});

const projectSnapshot = (state: AppState): PersistedProject => {
  const media = persistentMedia(state.media);
  const persistentMediaIds = new Set(media.map((item) => item.id));
  return {
    media,
    tracks: state.tracks.map((track) => {
      const mediaIds = track.mediaIds.filter((id) => persistentMediaIds.has(id));
      const mediaId = track.deck.mediaId && mediaIds.includes(track.deck.mediaId) ? track.deck.mediaId : mediaIds[0] ?? null;
      return { ...track, mediaIds, deck: { ...track.deck, mediaId } };
    }),
    activeDeck: state.activeDeck,
    deckA: state.deckA,
    deckB: state.deckB,
    crossfader: state.crossfader,
    visual: state.visual,
    overlay: state.overlay.mediaPath?.startsWith("blob:") ? { ...state.overlay, mediaPath: null, enabled: false } : state.overlay,
    audio: state.audio,
    chaos: state.chaos,
    output: state.output,
    subtitleSettings: state.subtitleSettings,
    customPresets: state.customPresets,
  };
};

const loadPersistedProject = (): Partial<PersistedProject> => {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(PROJECT_STORAGE_KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw) as Partial<PersistedProjectEnvelope>;
    if ((saved.version !== 1 && saved.version !== 2 && saved.version !== PROJECT_STORAGE_VERSION) || !saved.state || typeof saved.state !== "object") return {};
    return migratePersistedProjectState(saved.state, saved.version);
  } catch {
    return {};
  }
};

const persistedProject = loadPersistedProject();
const persistedMedia = Array.isArray(persistedProject.media) ? persistentMedia(persistedProject.media) : [];
const persistedTracks = Array.isArray(persistedProject.tracks) ? persistedProject.tracks : [makeTrack("a"), makeTrack("b")];
const initialActiveDeck = persistedTracks.some((track) => track.id === persistedProject.activeDeck)
  ? persistedProject.activeDeck!
  : persistedTracks[0]?.id ?? "a";
const initialTrackA = persistedTracks.find((track) => track.id === "a");
const initialTrackB = persistedTracks.find((track) => track.id === "b");
const initialActiveTrack = persistedTracks.find((track) => track.id === initialActiveDeck);

const persistentStateChanged = (state: AppState, previous: AppState) =>
  state.media !== previous.media ||
  state.tracks !== previous.tracks ||
  state.activeDeck !== previous.activeDeck ||
  state.deckA !== previous.deckA ||
  state.deckB !== previous.deckB ||
  state.crossfader !== previous.crossfader ||
  state.visual !== previous.visual ||
  state.overlay !== previous.overlay ||
  state.audio !== previous.audio ||
  state.chaos !== previous.chaos ||
  state.output !== previous.output ||
  state.subtitleSettings !== previous.subtitleSettings ||
  state.customPresets !== previous.customPresets;

const chooseNext = (media: MediaItem[], currentId: string | null, random: boolean) => {
  if (!media.length) return null;
  if (media.length === 1) return media[0].id;
  const currentIndex = Math.max(0, media.findIndex((item) => item.id === currentId));
  if (!random) return media[(currentIndex + 1) % media.length].id;
  const offset = randomIndex(media.length - 1);
  const nextIndex = offset >= currentIndex ? offset + 1 : offset;
  return media[nextIndex].id;
};

export const useAppStore = create<AppState>()(
    (set, get) => ({
      media: persistedMedia,
      tracks: persistedTracks,
      activeDeck: initialActiveDeck,
      deckA: initialTrackA?.deck ?? { ...defaultDeck, ...persistedProject.deckA },
      deckB: initialTrackB?.deck ?? { ...defaultDeck, ...persistedProject.deckB },
      crossfader: typeof persistedProject.crossfader === "number" ? Math.min(1, Math.max(0, persistedProject.crossfader)) : 0,
      visual: initialActiveTrack?.visual ?? { ...DEFAULT_VISUAL, ...persistedProject.visual },
      overlay: normalizeOverlaySettings(persistedProject.overlay, persistedProject.chaos ?? DEFAULT_CHAOS),
      audio: { ...defaultAudio, ...persistedProject.audio },
      chaos: normalizeChaosSettings(persistedProject.chaos),
      output: { ...defaultOutput, ...persistedProject.output, recordVideoAudio: false },
      subtitleSettings: normalizeSubtitleSettings(persistedProject.subtitleSettings ?? DEFAULT_SUBTITLE_SETTINGS),
      subtitleClock: { ...initialSubtitleClock },
      selectedSubtitleId: null,
      audioMeter: { ...silentMeter },
      audioDevices: [],
      engineStats: { ...initialStats },
      customPresets: Array.isArray(persistedProject.customPresets) ? persistedProject.customPresets : [],
      recording: false,
      statusMessage: "Motor listo",

      addTrack: () => {
        const state = get();
        const used = new Set(state.tracks.map((track) => track.id));
        let suffix = 1;
        while (used.has(`track-${suffix}`)) suffix += 1;
        const id = `track-${suffix}`;
        set({ tracks: [...state.tracks, makeTrack(id, `Pista ${state.tracks.length + 1}`)] });
        return id;
      },
      removeTrack: (id) => {
        const state = get();
        if (!state.tracks.some((track) => track.id === id) || state.tracks.length <= 1) return;
        const tracks = state.tracks.filter((track) => track.id !== id);
        const mediaIds = new Set(tracks.flatMap((track) => track.mediaIds));
        revokeTransientMedia(state.media.filter((item) => !mediaIds.has(item.id)));
        const media = state.media.filter((item) => mediaIds.has(item.id));
        const activeDeck = state.activeDeck === id ? tracks[0].id : state.activeDeck;
        set({ media, ...syncTrackAliases(state, tracks, activeDeck) });
      },
      patchTrack: (id, patch) => set((state) => {
        const track = state.tracks.find((candidate) => candidate.id === id);
        if (!track) return {};
        const mediaIds = patch.mediaIds === undefined
          ? track.mediaIds
          : [...new Set(patch.mediaIds.filter((mediaId) => state.media.some((item) => item.id === mediaId)))];
        const nextTrack = {
          ...track,
          ...patch,
          id: track.id,
          mediaIds,
          name: typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : track.name,
          opacity: patch.opacity === undefined
            ? track.opacity
            : Math.min(1, Math.max(0, Number.isFinite(patch.opacity) ? patch.opacity : track.opacity)),
          blend: patch.blend === undefined
            ? normalizeTrackBlend(track.blend, state.chaos)
            : normalizeTrackBlend({ ...track.blend, ...patch.blend }, state.chaos),
          deck: track.deck.mediaId && mediaIds.includes(track.deck.mediaId)
            ? track.deck
            : { ...track.deck, mediaId: mediaIds[0] ?? null },
        };
        const tracks = state.tracks.map((candidate) => candidate.id === id ? nextTrack : candidate);
        return syncTrackAliases(state, tracks);
      }),
      addMedia: (items, targetDeck) => set((state) => {
        const deckId = targetDeck ?? state.activeDeck;
        const track = state.tracks.find((candidate) => candidate.id === deckId);
        if (!track || items.length === 0) return {};
        const byPath = new Map(state.media.map((item) => [item.path, item]));
        const addedIds: string[] = [];
        for (const item of items) {
          const existing = byPath.get(item.path);
          const canonical = existing ? { ...existing, ...item, id: existing.id } : item;
          byPath.set(item.path, canonical);
          addedIds.push(canonical.id);
        }
        const media = [...byPath.values()];
        const mediaIds = [...new Set([...track.mediaIds, ...addedIds])];
        const deck = track.deck.mediaId && mediaIds.includes(track.deck.mediaId)
          ? track.deck
          : { ...track.deck, mediaId: mediaIds[0] ?? null };
        const tracks = state.tracks.map((candidate) => candidate.id === deckId
          ? { ...candidate, mediaIds, deck }
          : candidate);
        return { media, ...syncTrackAliases(state, tracks) };
      }),
      replaceMedia: (items, targetDeck) => set((state) => {
        const deckId = targetDeck ?? state.activeDeck;
        const track = state.tracks.find((candidate) => candidate.id === deckId);
        if (!track) return {};
        const byPath = new Map(state.media.map((item) => [item.path, item]));
        const mediaIds: string[] = [];
        for (const item of items) {
          const existing = byPath.get(item.path);
          const canonical = existing ? { ...existing, ...item, id: existing.id } : item;
          byPath.set(item.path, canonical);
          mediaIds.push(canonical.id);
        }
        const uniqueMediaIds = [...new Set(mediaIds)];
        const tracks = state.tracks.map((candidate) => candidate.id === deckId
          ? { ...candidate, mediaIds: uniqueMediaIds, deck: { ...candidate.deck, mediaId: uniqueMediaIds[0] ?? null } }
          : candidate);
        const retainedMediaIds = new Set(tracks.flatMap((candidate) => candidate.mediaIds));
        const media = [...byPath.values()].filter((item) => retainedMediaIds.has(item.id));
        const removed = state.media.filter((item) => !retainedMediaIds.has(item.id));
        revokeTransientMedia(removed);
        return { media, ...syncTrackAliases(state, tracks) };
      }),
      removeMedia: (id, targetDeck) => set((state) => {
        const deckId = targetDeck ?? state.activeDeck;
        const track = state.tracks.find((candidate) => candidate.id === deckId);
        if (!track?.mediaIds.includes(id)) return {};
        const mediaIds = track.mediaIds.filter((mediaId) => mediaId !== id);
        const tracks = state.tracks.map((candidate) => candidate.id === deckId
          ? { ...candidate, mediaIds, deck: candidate.deck.mediaId === id ? { ...candidate.deck, mediaId: mediaIds[0] ?? null } : candidate.deck }
          : candidate);
        const retainedMediaIds = new Set(tracks.flatMap((candidate) => candidate.mediaIds));
        const removed = state.media.filter((item) => item.id === id && !retainedMediaIds.has(item.id));
        revokeTransientMedia(removed);
        return {
          media: state.media.filter((item) => retainedMediaIds.has(item.id)),
          ...syncTrackAliases(state, tracks),
        };
      }),
      clearMedia: (targetDeck) => set((state) => {
        const deckId = targetDeck ?? state.activeDeck;
        const track = state.tracks.find((candidate) => candidate.id === deckId);
        if (!track) return {};
        const tracks = state.tracks.map((candidate) => candidate.id === deckId
          ? { ...candidate, mediaIds: [], deck: { ...defaultDeck } }
          : candidate);
        const retainedMediaIds = new Set(tracks.flatMap((candidate) => candidate.mediaIds));
        const removed = state.media.filter((item) => !retainedMediaIds.has(item.id));
        revokeTransientMedia(removed);
        return {
          media: state.media.filter((item) => retainedMediaIds.has(item.id)),
          ...syncTrackAliases(state, tracks),
        };
      }),
      setActiveDeck: (activeDeck) => set((state) => state.tracks.some((track) => track.id === activeDeck)
        ? syncTrackAliases(state, state.tracks, activeDeck)
        : {}),
      assignMedia: (deck, mediaId) => set((state) => {
        const track = state.tracks.find((candidate) => candidate.id === deck);
        if (!track || (mediaId !== null && !track.mediaIds.includes(mediaId))) return {};
        const tracks = state.tracks.map((candidate) => candidate.id === deck
          ? { ...candidate, deck: { ...candidate.deck, mediaId } }
          : candidate);
        return syncTrackAliases(state, tracks);
      }),
      patchDeck: (deck, patch) => set((state) => {
        const track = state.tracks.find((candidate) => candidate.id === deck);
        if (!track) return {};
        const nextDeck = { ...track.deck, ...patch, muted: true };
        if (nextDeck.mediaId !== null && !track.mediaIds.includes(nextDeck.mediaId)) return {};
        const tracks = state.tracks.map((candidate) => candidate.id === deck
          ? { ...candidate, deck: nextDeck }
          : candidate);
        return syncTrackAliases(state, tracks);
      }),
      nextMedia: (deck, random = false) => {
        const state = get();
        const track = state.tracks.find((candidate) => candidate.id === deck);
        if (!track) return null;
        const mediaById = new Map(state.media.map((item) => [item.id, item]));
        const trackMedia = track.mediaIds.flatMap((id) => {
          const item = mediaById.get(id);
          return item ? [item] : [];
        });
        const current = track.deck.mediaId;
        const next = chooseNext(trackMedia, current, random);
        if (next === current && next && random) {
          const item = state.media.find((candidate) => candidate.id === next);
          if (item?.kind === "video" && typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent(GLITCHR_SEEK_RANDOM_EVENT, { detail: { deck, mediaId: next } }));
          }
        } else {
          state.assignMedia(deck, next);
        }
        return next;
      },
      setCrossfader: (crossfader) => set({ crossfader: Math.min(1, Math.max(0, crossfader)) }),
      patchVisual: (patch) => set((state) => {
        const tracks = state.tracks.map((track) => track.id === state.activeDeck
          ? { ...track, visual: { ...track.visual, ...patch } }
          : track);
        return syncTrackAliases(state, tracks);
      }),
      resetVisual: () => set((state) => {
        const tracks = state.tracks.map((track) => track.id === state.activeDeck
          ? { ...track, visual: { ...DEFAULT_VISUAL } }
          : track);
        return syncTrackAliases(state, tracks);
      }),
      panicBypass: () => set((state) => {
        const tracks = state.tracks.map((track) => track.id === state.activeDeck
          ? { ...track, visual: { ...BYPASS_VISUAL } }
          : track);
        return { ...syncTrackAliases(state, tracks), overlay: { ...state.overlay, enabled: false } };
      }),
      patchOverlay: (patch) => set((state) => ({ overlay: normalizeOverlaySettings({ ...state.overlay, ...patch }, state.chaos) })),
      patchAudio: (patch) => set((state) => ({ audio: normalizeAudioSettings({ ...state.audio, ...patch }) })),
      patchChaos: (patch) => set((state) => ({ chaos: normalizeChaosSettings({ ...state.chaos, ...patch }) })),
      mutateChaos: () => set((state) => ({ chaos: { ...state.chaos, seed: nextChaosSeed(state.chaos.seed) } })),
      restoreChaos: () => set((state) => ({ chaos: {
        ...state.chaos,
        enabled: false,
        strobe: false,
        seed: nextChaosSeed(state.chaos.seed),
      } })),
      patchOutput: (patch) => set((state) => {
        if (state.recording && (patch.width !== undefined || patch.height !== undefined || patch.fps !== undefined)) {
          return { statusMessage: "Detén la grabación antes de cambiar resolución o FPS" };
        }
        return { output: { ...state.output, ...patch, recordVideoAudio: false } };
      }),
      patchSubtitleSettings: (patch) => set((state) => {
        const duration = patch.duration === undefined
          ? state.subtitleSettings.duration
          : Math.min(MAX_SUBTITLE_DURATION, Math.max(MIN_SUBTITLE_DURATION, Number.isFinite(patch.duration) ? patch.duration : state.subtitleSettings.duration));
        const subtitleSettings = normalizeSubtitleSettings({ ...state.subtitleSettings, ...patch, duration });
        const now = Date.now();
        const subtitleClock = {
          ...state.subtitleClock,
          time: clampSubtitleTime(subtitleTimeAt(state.subtitleClock, now, state.subtitleSettings.duration), duration),
          updatedAtMs: now,
        };
        const selectedSubtitleId = subtitleSettings.cues.some((cue) => cue.id === state.selectedSubtitleId)
          ? state.selectedSubtitleId
          : null;
        return { subtitleSettings, subtitleClock, selectedSubtitleId };
      }),
      addSubtitleCue: (cue = {}) => {
        const id = cue.id || makeSubtitleId();
        set((state) => {
          const duration = state.subtitleSettings.duration;
          const currentTime = subtitleTimeAt(state.subtitleClock, Date.now(), duration);
          const start = Math.min(currentTime, Math.max(0, duration - 0.05));
          const normalized = normalizeSubtitleCue({
            text: "Nuevo subtítulo",
            start,
            end: Math.min(duration, start + 3),
            ...cue,
            id,
          }, duration, id);
          return {
            subtitleSettings: { ...state.subtitleSettings, enabled: true, cues: [...state.subtitleSettings.cues, normalized] },
            selectedSubtitleId: id,
          };
        });
        return id;
      },
      updateSubtitleCue: (id, patch) => set((state) => ({
        subtitleSettings: {
          ...state.subtitleSettings,
          cues: state.subtitleSettings.cues.map((cue) => cue.id === id
            ? normalizeSubtitleCue({ ...cue, ...patch, id: cue.id }, state.subtitleSettings.duration, cue.id)
            : cue),
        },
      })),
      removeSubtitleCue: (id) => set((state) => ({
        subtitleSettings: { ...state.subtitleSettings, cues: state.subtitleSettings.cues.filter((cue) => cue.id !== id) },
        selectedSubtitleId: state.selectedSubtitleId === id ? null : state.selectedSubtitleId,
      })),
      selectSubtitleCue: (selectedSubtitleId) => set({ selectedSubtitleId }),
      seekSubtitle: (time) => set((state) => ({
        subtitleClock: {
          ...state.subtitleClock,
          time: clampSubtitleTime(time, state.subtitleSettings.duration),
          updatedAtMs: Date.now(),
        },
      })),
      setSubtitlePlaying: (playing) => set((state) => {
        const now = Date.now();
        const duration = state.subtitleSettings.duration;
        const currentTime = subtitleTimeAt(state.subtitleClock, now, duration);
        const time = playing && currentTime >= duration ? 0 : currentTime;
        return { subtitleClock: { time, playing, updatedAtMs: now } };
      }),
      setAudioMeter: (audioMeter) => set({ audioMeter }),
      setAudioDevices: (audioDevices) => set({ audioDevices }),
      setEngineStats: (engineStats) => set({ engineStats }),
      setRecording: (recording) => set({ recording }),
      applyPreset: (preset) => set((state) => {
        const tracks = state.tracks.map((track) => track.id === state.activeDeck
          ? { ...track, visual: { ...track.visual, ...preset.visual } }
          : track);
        return { ...syncTrackAliases(state, tracks), overlay: { ...state.overlay, ...preset.overlay } };
      }),
      savePreset: (name) => {
        const state = get();
        const cleanName = name.trim() || `Preset ${state.customPresets.length + 1}`;
        const item: PerformancePreset = {
          id: `user-${Date.now()}`,
          name: cleanName,
          visual: { ...state.visual },
          overlay: { ...state.overlay },
        };
        set({ customPresets: [...state.customPresets, item], statusMessage: `Preset “${cleanName}” guardado` });
      },
      deletePreset: (id) => set((state) => ({ customPresets: state.customPresets.filter((preset) => preset.id !== id) })),
      setStatus: (statusMessage) => set({ statusMessage }),
    }),
);

// Keep callers that still write the legacy fields through setState compatible
// while actions move their source of truth into tracks.
useAppStore.subscribe((state, previous) => {
  const normalizedOutput = state.output.recordVideoAudio ? { ...state.output, recordVideoAudio: false } : state.output;
  const outputNeedsSync = normalizedOutput !== state.output;
  if (state.tracks !== previous.tracks) {
    const hasUnmutedTrack = state.tracks.some((track) => !track.deck.muted);
    const tracks = hasUnmutedTrack
      ? state.tracks.map((track) => track.deck.muted ? track : { ...track, deck: { ...track.deck, muted: true } })
      : state.tracks;
    const activeDeck = tracks.some((track) => track.id === state.activeDeck) ? state.activeDeck : tracks[0]?.id ?? state.activeDeck;
    const aliases = syncTrackAliases(state, tracks, activeDeck);
    const trackA = tracks.find((track) => track.id === "a");
    const trackB = tracks.find((track) => track.id === "b");
    const needsSync = tracks !== state.tracks
      || activeDeck !== state.activeDeck
      || (trackA && state.deckA !== trackA.deck)
      || (trackB && state.deckB !== trackB.deck)
      || (!trackA && !state.deckA.muted)
      || (!trackB && !state.deckB.muted)
      || (tracks.some((track) => track.id === activeDeck) && state.visual !== tracks.find((track) => track.id === activeDeck)?.visual);
    if (needsSync || outputNeedsSync) {
      useAppStore.setState({ ...aliases, ...(outputNeedsSync ? { output: normalizedOutput } : {}) });
    }
    return;
  }
  const visualChanged = state.visual !== previous.visual;
  let tracks = state.tracks;
  const trackA = tracks.find((track) => track.id === "a");
  const trackB = tracks.find((track) => track.id === "b");
  if (state.deckA !== previous.deckA && trackA && trackA.deck !== state.deckA) {
    tracks = tracks.map((track) => track.id === "a" ? { ...track, deck: { ...state.deckA, muted: true } } : track);
  }
  if (state.deckB !== previous.deckB && trackB && trackB.deck !== state.deckB) {
    tracks = tracks.map((track) => track.id === "b" ? { ...track, deck: { ...state.deckB, muted: true } } : track);
  }
  const activeTrack = tracks.find((track) => track.id === state.activeDeck);
  if (visualChanged && activeTrack && activeTrack.visual !== state.visual) {
    tracks = tracks.map((track) => track.id === state.activeDeck ? { ...track, visual: state.visual } : track);
  }
  const trackChanged = tracks !== state.tracks;
  const activeDeck = activeTrack ? state.activeDeck : tracks[0]?.id ?? state.activeDeck;
  const aliases = syncTrackAliases(state, tracks, activeDeck);
  const aliasChanged = aliases.activeDeck !== state.activeDeck
    || aliases.visual !== state.visual
    || (tracks.some((track) => track.id === "a") && aliases.deckA !== state.deckA)
    || (tracks.some((track) => track.id === "b") && aliases.deckB !== state.deckB)
    || (!tracks.some((track) => track.id === "a") && !state.deckA.muted)
    || (!tracks.some((track) => track.id === "b") && !state.deckB.muted);
  if (!trackChanged && !aliasChanged && !outputNeedsSync) return;
  useAppStore.setState({ ...aliases, ...(outputNeedsSync ? { output: normalizedOutput } : {}) });
});

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistDirty = false;

const flushPersistedProject = () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!persistDirty) return;
  try {
    if (typeof window === "undefined") return;
    const envelope: PersistedProjectEnvelope = {
      state: projectSnapshot(useAppStore.getState()),
      version: PROJECT_STORAGE_VERSION,
    };
    window.localStorage.setItem(PROJECT_STORAGE_KEY, JSON.stringify(envelope));
    persistDirty = false;
  } catch {
    // Persistence is best-effort; live rendering must never block on storage.
  }
};

useAppStore.subscribe((state, previous) => {
  if (!persistentStateChanged(state, previous)) return;
  persistDirty = true;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushPersistedProject, 220);
});

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPersistedProject);
}

export const allPresets = () => [...FACTORY_PRESETS, ...useAppStore.getState().customPresets];
