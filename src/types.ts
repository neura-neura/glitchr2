export type DeckId = "a" | "b";
export type MediaKind = "video" | "image" | "camera" | "screen";
export type AudioBand = "low" | "mid" | "high";
export type PlaybackMode = "loop" | "one-shot";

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
  enabled: boolean;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  negative: boolean;
  singleColor: boolean;
  tolerance: number;
  audioMotion: number;
}

export interface AudioSettings {
  enabled: boolean;
  band: AudioBand;
  sensitivity: number;
  autoCut: boolean;
  cutOnPeak: boolean;
  deviceId: string | null;
}

export interface OutputSettings {
  width: number;
  height: number;
  fps: 30 | 60;
  showHud: boolean;
  safeArea: boolean;
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface AudioMeter {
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
    deckA: DeckState;
    deckB: DeckState;
    output: OutputSettings;
    audio: AudioSettings;
    customPresets: PerformancePreset[];
  };
}

export interface RealtimeBroadcastState {
  type: "realtime-state";
  payload: Partial<{
    crossfader: number;
    visual: VisualSettings;
    overlay: OverlaySettings;
    audioMeter: AudioMeter;
  }>;
}

export type SyncMessage = StructuralBroadcastState | RealtimeBroadcastState | { type: "request-state" };
