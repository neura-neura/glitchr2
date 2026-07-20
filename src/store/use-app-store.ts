import { create } from "zustand";
import { BYPASS_VISUAL, DEFAULT_VISUAL, FACTORY_PRESETS } from "@/lib/constants";
import type {
  AudioDevice,
  AudioMeter,
  AudioSettings,
  DeckId,
  DeckState,
  EngineStats,
  MediaItem,
  OverlaySettings,
  OutputSettings,
  PerformancePreset,
  VisualSettings,
} from "@/types";

const defaultDeck: DeckState = {
  mediaId: null,
  playing: true,
  speed: 1,
  muted: true,
  playbackMode: "loop",
};

const defaultOverlay: OverlaySettings = {
  mediaPath: null,
  enabled: false,
  opacity: 1,
  scale: 0.28,
  x: 0.5,
  y: 0.5,
  negative: true,
  singleColor: false,
  tolerance: 0.11,
  audioMotion: 0.35,
};

const defaultAudio: AudioSettings = {
  enabled: true,
  band: "low",
  sensitivity: 1,
  autoCut: true,
  cutOnPeak: true,
  deviceId: null,
};

const defaultOutput: OutputSettings = {
  width: 1920,
  height: 1080,
  fps: 60,
  showHud: false,
  safeArea: false,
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

const revokeTransientMedia = (items: MediaItem[]) => {
  if (typeof URL === "undefined") return;
  for (const item of items) {
    if (item.path.startsWith("blob:")) URL.revokeObjectURL(item.path);
  }
};

interface AppState {
  media: MediaItem[];
  activeDeck: DeckId;
  deckA: DeckState;
  deckB: DeckState;
  crossfader: number;
  visual: VisualSettings;
  overlay: OverlaySettings;
  audio: AudioSettings;
  output: OutputSettings;
  audioMeter: AudioMeter;
  audioDevices: AudioDevice[];
  engineStats: EngineStats;
  customPresets: PerformancePreset[];
  recording: boolean;
  statusMessage: string;
  addMedia: (items: MediaItem[]) => void;
  replaceMedia: (items: MediaItem[]) => void;
  removeMedia: (id: string) => void;
  clearMedia: () => void;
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
  patchOutput: (patch: Partial<OutputSettings>) => void;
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
  "media" | "deckA" | "deckB" | "crossfader" | "visual" | "overlay" | "audio" | "output" | "customPresets"
>;

interface PersistedProjectEnvelope {
  state: Partial<PersistedProject>;
  version: number;
}

const PROJECT_STORAGE_KEY = "glitchr-live-project-v1";
const PROJECT_STORAGE_VERSION = 1;

const persistentMedia = (media: MediaItem[]) =>
  media.filter((item) => item.kind !== "camera" && item.kind !== "screen" && !item.path.startsWith("blob:"));

const projectSnapshot = (state: AppState): PersistedProject => ({
  media: persistentMedia(state.media),
  deckA: state.deckA,
  deckB: state.deckB,
  crossfader: state.crossfader,
  visual: state.visual,
  overlay: state.overlay,
  audio: state.audio,
  output: state.output,
  customPresets: state.customPresets,
});

const loadPersistedProject = (): Partial<PersistedProject> => {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(PROJECT_STORAGE_KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw) as Partial<PersistedProjectEnvelope>;
    if (saved.version !== PROJECT_STORAGE_VERSION || !saved.state || typeof saved.state !== "object") return {};
    return saved.state;
  } catch {
    return {};
  }
};

const persistedProject = loadPersistedProject();
const persistedMedia = Array.isArray(persistedProject.media) ? persistentMedia(persistedProject.media) : [];

const persistentStateChanged = (state: AppState, previous: AppState) =>
  state.media !== previous.media ||
  state.deckA !== previous.deckA ||
  state.deckB !== previous.deckB ||
  state.crossfader !== previous.crossfader ||
  state.visual !== previous.visual ||
  state.overlay !== previous.overlay ||
  state.audio !== previous.audio ||
  state.output !== previous.output ||
  state.customPresets !== previous.customPresets;

const chooseNext = (media: MediaItem[], currentId: string | null, random: boolean) => {
  if (!media.length) return null;
  if (media.length === 1) return media[0].id;
  const currentIndex = Math.max(0, media.findIndex((item) => item.id === currentId));
  if (!random) return media[(currentIndex + 1) % media.length].id;
  let nextIndex = currentIndex;
  while (nextIndex === currentIndex) nextIndex = Math.floor(Math.random() * media.length);
  return media[nextIndex].id;
};

export const useAppStore = create<AppState>()(
    (set, get) => ({
      media: persistedMedia,
      activeDeck: "a",
      deckA: { ...defaultDeck, ...persistedProject.deckA },
      deckB: { ...defaultDeck, ...persistedProject.deckB },
      crossfader: typeof persistedProject.crossfader === "number" ? Math.min(1, Math.max(0, persistedProject.crossfader)) : 0,
      visual: { ...DEFAULT_VISUAL, ...persistedProject.visual },
      overlay: { ...defaultOverlay, ...persistedProject.overlay },
      audio: { ...defaultAudio, ...persistedProject.audio },
      output: { ...defaultOutput, ...persistedProject.output },
      audioMeter: { ...silentMeter },
      audioDevices: [],
      engineStats: { ...initialStats },
      customPresets: Array.isArray(persistedProject.customPresets) ? persistedProject.customPresets : [],
      recording: false,
      statusMessage: "Motor listo",

      addMedia: (items) =>
        set((state) => {
          const byPath = new Map(state.media.map((item) => [item.path, item]));
          for (const item of items) byPath.set(item.path, item);
          const media = [...byPath.values()];
          const autoAssignA = state.deckA.mediaId ?? media[0]?.id ?? null;
          const autoAssignB = state.deckB.mediaId ?? media[1]?.id ?? media[0]?.id ?? null;
          return { media, deckA: { ...state.deckA, mediaId: autoAssignA }, deckB: { ...state.deckB, mediaId: autoAssignB } };
        }),
      replaceMedia: (items) => {
        revokeTransientMedia(get().media);
        set((state) => ({
          media: items,
          deckA: { ...state.deckA, mediaId: items[0]?.id ?? null },
          deckB: { ...state.deckB, mediaId: items[1]?.id ?? items[0]?.id ?? null },
        }));
      },
      removeMedia: (id) => {
        const removed = get().media.find((item) => item.id === id);
        if (removed) revokeTransientMedia([removed]);
        set((state) => {
          const media = state.media.filter((item) => item.id !== id);
          return {
            media,
            deckA: state.deckA.mediaId === id ? { ...state.deckA, mediaId: media[0]?.id ?? null } : state.deckA,
            deckB: state.deckB.mediaId === id ? { ...state.deckB, mediaId: media[1]?.id ?? media[0]?.id ?? null } : state.deckB,
          };
        });
      },
      clearMedia: () => {
        revokeTransientMedia(get().media);
        set({ media: [], deckA: { ...defaultDeck }, deckB: { ...defaultDeck } });
      },
      setActiveDeck: (activeDeck) => set({ activeDeck }),
      assignMedia: (deck, mediaId) => set((state) => (deck === "a" ? { deckA: { ...state.deckA, mediaId } } : { deckB: { ...state.deckB, mediaId } })),
      patchDeck: (deck, patch) => set((state) => (deck === "a" ? { deckA: { ...state.deckA, ...patch } } : { deckB: { ...state.deckB, ...patch } })),
      nextMedia: (deck, random = false) => {
        const state = get();
        const current = deck === "a" ? state.deckA.mediaId : state.deckB.mediaId;
        const next = chooseNext(state.media, current, random);
        state.assignMedia(deck, next);
        return next;
      },
      setCrossfader: (crossfader) => set({ crossfader: Math.min(1, Math.max(0, crossfader)) }),
      patchVisual: (patch) => set((state) => ({ visual: { ...state.visual, ...patch } })),
      resetVisual: () => set({ visual: { ...DEFAULT_VISUAL } }),
      panicBypass: () => set((state) => ({
        visual: { ...BYPASS_VISUAL },
        overlay: { ...state.overlay, enabled: false },
      })),
      patchOverlay: (patch) => set((state) => ({ overlay: { ...state.overlay, ...patch } })),
      patchAudio: (patch) => set((state) => ({ audio: { ...state.audio, ...patch } })),
      patchOutput: (patch) => set((state) => ({ output: { ...state.output, ...patch } })),
      setAudioMeter: (audioMeter) => set({ audioMeter }),
      setAudioDevices: (audioDevices) => set({ audioDevices }),
      setEngineStats: (engineStats) => set({ engineStats }),
      setRecording: (recording) => set({ recording }),
      applyPreset: (preset) => set((state) => ({ visual: { ...state.visual, ...preset.visual }, overlay: { ...state.overlay, ...preset.overlay } })),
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
