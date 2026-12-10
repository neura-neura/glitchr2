export type DeckId = string;
export type MediaKind = "video" | "image" | "camera" | "screen";
export type AudioBand = "low" | "mid" | "high";
export type PlaybackMode = "loop" | "one-shot";

export type ChaosEffect = "feedback" | "kaleidoscope" | "distortion" | "color" | "temporal" | "collision";
export type ChaosScene = "psychedelic" | "broken-signal" | "tunnel" | "melt" | "explosion";

export interface ChaosSettings {
  enabled: boolean;
  amount: number;
  motion: number;
  audioReaction: number;
  tremor: number;
  tremorRate: number;
  tremorDistance: number;
  scene: ChaosScene;
  autoMutate: boolean;
  mutateOnPeak: boolean;
  strobe: boolean;
  seed: number;
  locks: ChaosEffect[];
}

export interface MediaItem {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  sizeBytes?: number;
  modifiedAt?: number;
}

export interface DeckState {
  mediaId: string | null;
  playing: boolean;
  speed: number;
  muted: boolean;
  playbackMode: PlaybackMode;
}

export type DitherMode =
  | "none"
  | "threshold"
  | "bayer2"
  | "bayer4"
  | "bayer8"
  | "halftone"
  | "random"
  | "posterize"
  | "ascii"
  | "blue-noise"
  | "woodcut"
  | "stipple";

export interface Palette {
  id: string;
  name: string;
  colors: string[];
}

export interface VisualSettings {
  ditherMode: DitherMode;
  classicAlgorithm: string | null;
  classicResolution: number;
  classicFps: number;
  classicSerpentine: boolean;
  threshold: number;
  pixelSize: number;
  paletteId: string;
  invert: boolean;
  monochrome: boolean;
  zoom: number;
  audioZoom: number;
  shake: number;
  contrast: number;
  brightness: number;
  saturation: number;
  rgbSplit: number;
  glitch: number;
  scanlines: number;
  noise: number;
  vignette: number;
  feedback: number;
}

export interface OverlaySettings {
  mediaPath: string | null;
  playing: boolean;
  speed: number;
  blendMode: "normal" | "screen" | "multiply" | "difference" | "add";
  brightness: number;
  contrast: number;
  saturation: number;
  invert: boolean;
  pixelSize: number;
  rgbSplit: number;
  enabled: boolean;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  negative: boolean;
  singleColor: boolean;
  tolerance: number;
  audioMotion: number;
  tremorRate: number;
  tremorDistance: number;
}

export type TrackBlendSettings = Omit<OverlaySettings, "mediaPath" | "playing" | "speed" | "opacity"> & {
  allowDeformation: boolean;
};

export interface TrackState {
  id: DeckId;
  name: string;
  mediaIds: string[];
  deck: DeckState;
  visual: VisualSettings;
  opacity: number;
  blend: TrackBlendSettings;
}

export interface AudioSettings {
  enabled: boolean;
  band: AudioBand;
  sensitivity: number;
  autoCut: boolean;
  cutOnPeak: boolean;
  peakThreshold: number;
  peakCooldownMs: number;
  cutMinSeconds: number;
  cutMaxSeconds: number;
  deviceId: string | null;
}

export interface OutputSettings {
  recordAudioSource?: "song" | "system" | "silence";
  recordSongPath?: string | null;
  recordSongName?: string | null;
  recordSongLoop?: boolean;
  trackMixMode?: "layers" | "crossfade";
  width: number;
  height: number;
  fps: 30 | 60;
  showHud: boolean;
  safeArea: boolean;
  previewScale: number;
  recordingQuality: "draft" | "standard" | "high";
  recordSystemAudio: boolean;
  /** Kept for project compatibility; the store always forces this to false. */
  recordVideoAudio: boolean;
}

export type SubtitleTransition = "none" | "fade" | "slide" | "typewriter";

/**
 * A timed subtitle positioned by its center in normalized output coordinates.
 * `fontSize` is a percentage of the output height.
 */
export interface SubtitleCue {
  id: string;
  text: string;
  start: number;
  end: number;
  fontFamily: string;
  fontSize: number;
  color: string;
  x: number;
  y: number;
  transition: SubtitleTransition;
}

export interface SubtitleSettings {
  enabled: boolean;
  duration: number;
  cues: SubtitleCue[];
}

/** A wall-clock anchored play state; updated only by play, pause, and seek. */
export interface SubtitleClock {
  time: number;
  playing: boolean;
  updatedAtMs: number;
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface SpectralBand {
  energy: number;
  pitchHz: number;
  pitch: number;
  confidence: number;
  change: number;
}

export interface SpectralAudio {
  low: SpectralBand;
  mid: SpectralBand;
  high: SpectralBand;
}

export interface AudioMeter {
  spectral?: SpectralAudio;
  /** Continuous selected-band amplitude; separate from the cut detector. */
  motionLevel?: number;
  peakIntensity?: number;
  level: number;
  rms: number;
  low: number;
  mid: number;
  high: number;
  peak: boolean;
  deviceName?: string;
  error?: string | null;
  timestamp?: number;
}

export interface EngineStats {
  fps: number;
  droppedFrames: number;
  width: number;
  height: number;
  renderer: string;
}

export interface PerformancePreset {
  id: string;
  name: string;
  visual: VisualSettings;
  overlay?: Partial<OverlaySettings>;
}

export interface StructuralBroadcastState {
  type: "structural-state";
  payload: {
    media: MediaItem[];
    tracks?: TrackState[];
    activeDeck?: DeckId;
    deckA: DeckState;
    deckB: DeckState;
    output: OutputSettings;
    audio: AudioSettings;
    chaos?: ChaosSettings;
    customPresets: PerformancePreset[];
    subtitleSettings: SubtitleSettings;
  };
}

export interface RealtimeBroadcastState {
  type: "realtime-state";
  payload: Partial<{
    crossfader: number;
    tracks: TrackState[];
    activeDeck: DeckId;
    visual: VisualSettings;
    overlay: OverlaySettings;
    audioMeter: AudioMeter;
    subtitleClock: SubtitleClock;
    chaos: ChaosSettings;
  }>;
}

export type SyncMessage = StructuralBroadcastState | RealtimeBroadcastState | { type: "request-state" };
