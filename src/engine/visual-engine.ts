import { convertFileSrc } from "@tauri-apps/api/core";
import { CLASSIC_ALGORITHMS, createClassicWorkerClient, type ClassicAlgorithmId, type ClassicWorkerClient, type RGB } from "@/engine/classic";
import { BYPASS_VISUAL, DITHER_MODES, PALETTES, VIDEO_EXTENSIONS } from "@/lib/constants";
import { registerRecorderVideo, setRecorderTrackGains } from "@/lib/recorder-audio";
import { drawSubtitleFrame, subtitleTimeAt } from "@/lib/subtitle-timeline";
import { clamp, isTauri } from "@/lib/utils";
import { ChaosRuntime, DEFAULT_CHAOS, type ChaosModulation } from "@/lib/chaos";
import { ChaosGpu } from "./chaos-gpu";
import { StutterBuffer } from "./stutter";
import { AudioMotionEnvelope } from "@/lib/audio-motion";
import { TonalMotionTracker } from "@/lib/tonal-motion";
import { MusicTremor } from "@/lib/music-tremor";
import type { ChaosSettings } from "@/types";
import type { AudioMeter, DeckId, DeckState, EngineStats, MediaItem, OutputSettings, OverlaySettings, SubtitleClock, SubtitleSettings, TrackBlendSettings, TrackState, VisualSettings } from "@/types";
import {
  createDiagnosticCanvas,
  drawDiagnosticFrame,
  MediaSourceController,
  type MediaPlaybackState,
  type SourceFrame,
} from "./media-source";
import { COMPOSITE_FRAGMENT_SHADER, FRAGMENT_SHADER, VERTEX_SHADER } from "./shaders";

export interface EngineSnapshot {
  chaos?: ChaosSettings;
  /** Current N-track state. Omitted only by older callers using the A/B fields. */
  tracks?: TrackState[];
  mediaById?: ReadonlyMap<string, MediaItem>;
  mediaA: MediaItem | null;
  mediaB: MediaItem | null;
  deckA: DeckState;
  deckB: DeckState;
  crossfader: number;
  visual: VisualSettings;
  overlay: OverlaySettings;
  audio: AudioMeter;
  output: OutputSettings;
  subtitleSettings: SubtitleSettings;
  subtitleClock: SubtitleClock;
}

export const GLITCHR_DECK_READY_EVENT = "glitchr:deck-ready";
export const GLITCHR_DECK_UNREADY_EVENT = "glitchr:deck-unready";
export const GLITCHR_OUTPUT_DECK_READY_EVENT = "glitchr:output-deck-ready";
export const GLITCHR_OUTPUT_DECK_UNREADY_EVENT = "glitchr:output-deck-unready";
export const GLITCHR_OUTPUT_CONNECTION_EVENT = "glitchr:output-connection";
export const GLITCHR_TRACK_CUT_EVENT = "glitchr:track-cut";
export const GLITCHR_TRACK_CUT_READY_EVENT = "glitchr:track-cut-ready";
export const GLITCHR_TRACK_CUT_CANCEL_EVENT = "glitchr:track-cut-cancel";

export interface DeckReadySignal {
  deck: DeckId;
  mediaId: string;
  kind: MediaItem["kind"];
  readyAtMs: number;
}

export interface TrackCutSignal {
  deck: DeckId;
  mediaId: string;
  /** Decode ahead without changing the visible track until a cut is requested. */
  preload?: boolean;
  reserve?: boolean;
  promote?: boolean;
}

export interface EnginePlaybackSnapshot {
  sentAtMs: number;
  tracks?: Record<string, MediaPlaybackState>;
  /** Source IDs the leader is decoding ahead of a synchronized track cut. */
  pendingTrackCuts?: Record<string, string>;
  deckA: MediaPlaybackState;
  deckB: MediaPlaybackState;
  overlay?: { path: string; time: number; playing: boolean; rate: number };
}

export interface VisualEngineOptions {
  desynchronized?: boolean;
  qualityScale?: number;
  preserveDrawingBuffer?: boolean;
  playbackRole?: "leader" | "follower" | "standalone";
  onStats?: (stats: EngineStats) => void;
  onFrame?: (canvas: HTMLCanvasElement) => void;
  enableStutter?: boolean;
  onError?: (error: string) => void;
  onDeckReady?: (signal: DeckReadySignal) => void;
  onDeckUnavailable?: (signal: DeckReadySignal) => void;
  onTrackCutReady?: (signal: TrackCutSignal) => void;
}

const modeIndex = new Map(DITHER_MODES.map((mode, index) => [mode.id, index]));
const trackMotionSeed = (id: string) => [...id].reduce((seed, letter) => (seed * 31 + letter.charCodeAt(0)) >>> 0, 0) % 4096;
const paletteUniformCache = new Map<string, { count: number; flat: Float32Array }>();
const blendModeIndex = new Map(["normal", "screen", "multiply", "difference", "add"].map((mode, index) => [mode, index]));
const DEFAULT_TRACK_BLEND: TrackBlendSettings = {
  allowDeformation: false,
  enabled: true,
  blendMode: "normal",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  invert: false,
  pixelSize: 1,
  rgbSplit: 0,
  scale: 1,
  x: 0.5,
  y: 0.5,
  negative: false,
  singleColor: false,
  tolerance: 0.11,
  audioMotion: 0,
  tremorRate: 4,
  tremorDistance: .16,
};

const emptyPlaybackState = (): MediaPlaybackState => ({
  mediaId: null,
  kind: null,
  ready: false,
  currentTime: 0,
  duration: null,
  playing: false,
  playbackRate: 1,
  loop: false,
});

const tracksForSnapshot = (snapshot: EngineSnapshot): TrackState[] => snapshot.tracks ?? [
  { id: "a", name: "Track A", mediaIds: snapshot.mediaA ? [snapshot.mediaA.id] : [], deck: snapshot.deckA, visual: snapshot.visual, opacity: 1, blend: DEFAULT_TRACK_BLEND },
  { id: "b", name: "Track B", mediaIds: snapshot.mediaB ? [snapshot.mediaB.id] : [], deck: snapshot.deckB, visual: snapshot.visual, opacity: 1, blend: DEFAULT_TRACK_BLEND },
];

const mediaForTrack = (snapshot: EngineSnapshot, track: TrackState): MediaItem | null => {
  if (!track.deck.mediaId) return null;
  const fromIndex = snapshot.mediaById?.get(track.deck.mediaId);
  if (fromIndex) return fromIndex;
  if (track.id === "a" && snapshot.mediaA?.id === track.deck.mediaId) return snapshot.mediaA;
  if (track.id === "b" && snapshot.mediaB?.id === track.deck.mediaId) return snapshot.mediaB;
  return null;
};

const classicTrackSignature = (track: TrackState, output: OutputSettings) => JSON.stringify([
  track.deck.mediaId,
  track.visual,
  track.blend.allowDeformation,
  track.blend.tremorRate,
  track.blend.tremorDistance,
  output.width,
  output.height,
]);

interface TrackGpuState {
  readonly sourceTexture: WebGLTexture;
  readonly effectTexture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly classicTexture: WebGLTexture;
  targetSize: [number, number];
  uploadedFrameVersion: number;
  uploadedMediaId: string | null;
  classicSignature: string;
  classicRevision: number;
  classicResultReady: boolean;
  nextClassicAt: number;
}

interface RenderedTrack {
  track: TrackState;
  source: MediaSourceController | null;
  frame: SourceFrame;
  gpu: TrackGpuState;
}

interface PendingTrackCut {
  mediaId: string;
  source: MediaSourceController;
  ready: boolean;
  leaderCommitted: boolean;
  startedAtMs: number;
  armed: boolean;
}

/** Raw shader layer opacities, with the legacy A/B curve preserved. */
type WeightedTrack = Pick<TrackState, "id" | "opacity"> & { blend?: Pick<TrackBlendSettings, "enabled"> };

export function trackLayerWeights(tracks: readonly WeightedTrack[], crossfader: number, mode: "layers" | "crossfade" = "layers"): Record<string, number> {
  if (mode === "layers") return Object.fromEntries(tracks.map((track) => [track.id, track.blend?.enabled === false ? 0 : clamp(track.opacity)]));
  const position = clamp(crossfader);
  const crossfade = position * position * (3 - 2 * position);
  const weights: Record<string, number> = {};
  const trackA = tracks.find((track) => track.id === "a");
  const trackB = tracks.find((track) => track.id === "b");
  if (trackA && !trackB) weights.a = trackA.blend?.enabled === false ? 0 : clamp(trackA.opacity);
  else if (trackB && !trackA) weights.b = trackB.blend?.enabled === false ? 0 : clamp(trackB.opacity);
  else {
    if (trackA) weights.a = (trackA.blend?.enabled === false ? 0 : clamp(trackA.opacity)) * (1 - crossfade);
    if (trackB) weights.b = (trackB.blend?.enabled === false ? 0 : clamp(trackB.opacity)) * crossfade;
  }
  for (const track of tracks) {
    if (track.id === "a" || track.id === "b") continue;
    weights[track.id] = track.blend?.enabled === false ? 0 : clamp(track.opacity);
  }
  return weights;
}

/** Effective per-track recorder gains after source-over layers attenuate below them. */
export function trackContributionWeights(tracks: readonly WeightedTrack[], crossfader: number, mode: "layers" | "crossfade" = "layers"): Record<string, number> {
  const layerWeights = trackLayerWeights(tracks, crossfader, mode);
  if (mode === "layers") {
    const weights: Record<string, number> = {};
    for (const track of tracks) {
      for (const id of Object.keys(weights)) weights[id] *= 1 - layerWeights[track.id];
      weights[track.id] = layerWeights[track.id];
    }
    return weights;
  }
  const weights: Record<string, number> = {};
  const priorIds = tracks.filter((track) => track.id === "a" || track.id === "b").map((track) => track.id);
  for (const id of priorIds) weights[id] = layerWeights[id];
  for (const track of tracks) {
    if (track.id === "a" || track.id === "b") continue;
    const opacity = track.blend?.enabled === false ? 0 : clamp(track.opacity);
    for (const id of priorIds) weights[id] *= 1 - opacity;
    weights[track.id] = opacity;
    priorIds.push(track.id);
  }
  return weights;
}

const GLITCHR_CUSTOM_KERNEL = [
  [0, 0, 0, 7, 5],
  [3, 5, 7, 5, 3],
  [1, 3, 5, 3, 1],
] as const;

const classicInputSignature = (state: EngineSnapshot): string => JSON.stringify([
  state.visual.classicAlgorithm,
  state.visual.classicResolution,
  state.visual.classicFps,
  state.visual.classicSerpentine,
  state.visual.threshold,
  state.visual.pixelSize,
  state.visual.paletteId,
  state.visual.invert,
  state.visual.monochrome,
  state.visual.zoom,
  state.visual.audioZoom,
  state.visual.shake,
  state.visual.contrast,
  state.visual.brightness,
  state.visual.saturation,
  state.visual.rgbSplit,
  state.visual.glitch,
  state.visual.scanlines,
  state.visual.noise,
  state.visual.vignette,
  state.visual.feedback,
  state.mediaA?.id ?? null,
  state.mediaB?.id ?? null,
  state.crossfader,
  state.output.width,
  state.output.height,
  state.overlay.mediaPath,
  state.overlay.enabled,
  state.overlay.opacity,
  state.overlay.scale,
  state.overlay.x,
  state.overlay.y,
  state.overlay.negative,
  state.overlay.singleColor,
  state.overlay.tolerance,
  state.overlay.audioMotion,
  state.subtitleSettings,
  state.subtitleClock,
]);

const hexToRgb = (hex: string): [number, number, number] => {
  const value = hex.replace("#", "");
  const expanded = value.length === 3 ? value.split("").map((part) => part + part).join("") : value;
  const number = Number.parseInt(expanded, 16);
  return [((number >> 16) & 255) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255];
};

const mediaUrl = (path: string) => {
  if (/^(blob:|data:|https?:|asset:|tauri:)/i.test(path)) return path;
  return isTauri() ? convertFileSrc(path) : path;
};

export const isOverlayVideo = (path: string | null) => {
  // Browser imports retain the original filename after the blob URL's hash.
  const filename = path?.split("#").pop()?.split("?")[0] ?? "";
  return VIDEO_EXTENSIONS.includes(filename.split(".").pop()?.toLowerCase() ?? "");
};

export const overlaySourceKey = (settings: OverlaySettings) => isOverlayVideo(settings.mediaPath)
  ? settings.mediaPath ?? ""
  : `${settings.mediaPath}|${settings.singleColor}|${settings.tolerance}`;

const compileShader = (gl: WebGL2RenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("No se pudo crear el shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "Error de shader desconocido";
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
};

const createProgram = (gl: WebGL2RenderingContext, fragmentSource = FRAGMENT_SHADER) => {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error("No se pudo crear el programa WebGL");
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, "a_position");
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || "Error de enlace WebGL desconocido";
    gl.deleteProgram(program);
    throw new Error(log);
  }
  return program;
};

const createTexture = (gl: WebGL2RenderingContext, filter: number = gl.LINEAR) => {
  const texture = gl.createTexture();
  if (!texture) throw new Error("No se pudo crear una textura GPU");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([6, 6, 6, 255]));
  return texture;
};

export class VisualEngine {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private compositeProgram: WebGLProgram;
  private chaosRuntime = new ChaosRuntime();
  private chaosGpu: ChaosGpu | null = null;
  private chaosModulation: ChaosModulation | null = null;
  private chaosWasEnabled = false;
  private textureB: WebGLTexture;
  private compositeTextures: [WebGLTexture, WebGLTexture];
  private compositeFramebuffers: [WebGLFramebuffer, WebGLFramebuffer];
  private compositeSize: [number, number] = [0, 0];
  private compositeLocations = new Map<string, WebGLUniformLocation | null>();
  private overlayTexture: WebGLTexture;
  private subtitleTexture: WebGLTexture;
  private subtitleCanvas: HTMLCanvasElement | null = null;
  private subtitleContext: CanvasRenderingContext2D | null = null;
  private subtitleSignature = "";
  private hasSubtitles = false;
  private classicInputTexture: WebGLTexture;
  private classicFramebuffer: WebGLFramebuffer;
  private classicFramebufferSize: [number, number] = [0, 0];
  private geometryBuffer: WebGLBuffer | null = null;
  private classicWorker: ClassicWorkerClient | null = null;
  private sources = new Map<DeckId, MediaSourceController>();
  private pendingTrackCuts = new Map<DeckId, PendingTrackCut>();
  private spareTrackSources = new Map<DeckId, MediaSourceController[]>();
  private reservedTrackCuts = new Map<DeckId, PendingTrackCut>();
  private lastPlaybackSnapshotAt = 0;
  private trackGpu = new Map<DeckId, TrackGpuState>();
  private diagnosticGpu: TrackGpuState | null = null;
  private diagnostic = createDiagnosticCanvas();
  private diagnosticFrameVersion = 0;
  private snapshot: EngineSnapshot | null = null;
  private running = false;
  private raf = 0;
  private startedAt = performance.now();
  private nextRenderAt = 0;
  private renderInterval = 0;
  private lastStatsAt = 0;
  private framesSinceStats = 0;
  private droppedFrames = 0;
  private peakImpulse = 0;
  private audioMotion = new AudioMotionEnvelope();
  private tonalTracker = new TonalMotionTracker();
  private musicTremor = new MusicTremor();
  private tremor = { x: 0, y: 0, rotation: 0, energy: 0 };
  private tonal = { x: 0, y: 0, depth: 0, rotation: 0, detail: 0, change: 0, active: false };
  private chaosMotionTime = 0;
  private priorMotionTime: number | null = null;
  private qualityScale: number;
  private options: VisualEngineOptions;
  private locations = new Map<string, WebGLUniformLocation | null>();
  private overlayKey = "";
  private overlaySize: [number, number] = [1, 1];
  private overlayGeneration = 0;
  private overlayVideo: HTMLVideoElement | null = null;
  private overlayReady = false;
  private overlayUploadedTime = Number.NaN;
  private overlayPlayPending = false;
  private overlayFrameCallback: number | null = null;
  private overlayFrameVersion = 0;
  private overlayUploadedVersion = -1;
  private overlayPresentedTime = Number.NaN;
  private textureSizes = new WeakMap<WebGLTexture, readonly [number, number]>();
  private classicPending = false;
  private classicTask: Promise<void> | undefined;
  private stutter?: StutterBuffer;
  private classicJobSerial = 0;
  private activeClassicJob = 0;
  private activeClassicTrackId: DeckId | null = null;
  private classicCursor = 0;
  private classicWorkerRetryAt = 0;

  constructor(canvas: HTMLCanvasElement, options: VisualEngineOptions = {}) {
    this.canvas = canvas;
    this.options = options;
    this.qualityScale = options.qualityScale ?? 1;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      desynchronized: options.desynchronized ?? true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    if (!gl) throw new Error("Glitchr requiere WebGL 2. Actualiza el controlador de tu GPU o WebView2.");
    this.gl = gl;
    this.program = createProgram(gl);
    this.compositeProgram = createProgram(gl, COMPOSITE_FRAGMENT_SHADER);
    this.textureB = createTexture(gl);
    this.compositeTextures = [createTexture(gl), createTexture(gl)];
    const compositeFramebufferA = gl.createFramebuffer();
    const compositeFramebufferB = gl.createFramebuffer();
    if (!compositeFramebufferA || !compositeFramebufferB) throw new Error("No se pudieron crear los framebuffers de composición");
    this.compositeFramebuffers = [compositeFramebufferA, compositeFramebufferB];
    this.overlayTexture = createTexture(gl);
    this.subtitleTexture = createTexture(gl);
    this.classicInputTexture = createTexture(gl, gl.NEAREST);
    const classicFramebuffer = gl.createFramebuffer();
    if (!classicFramebuffer) throw new Error("No se pudo crear el framebuffer Classic");
    this.classicFramebuffer = classicFramebuffer;
    this.setupGeometry();
  }

  private setupGeometry() {
    const { gl, program } = this;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error("No se pudo crear la geometr\u00eda WebGL");
    this.geometryBuffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    this.uniform1i("u_texA", 0);
    this.uniform1i("u_texB", 1);
    this.uniform1i("u_overlay", 2);
    this.uniform1i("u_subtitles", 4);
    gl.useProgram(this.compositeProgram);
    this.compositeUniform1i("u_compositeBase", 0);
    this.compositeUniform1i("u_compositeLayer", 1);
    gl.useProgram(program);
  }

  async seekRandom(deck: DeckId, mediaId: string) {
    const source = this.sources.get(deck);
    if (!source) return;
    if (source.playbackState().mediaId === mediaId) await source.seekRandom();
  }

  getPlaybackSnapshot(sentAtMs = Date.now()): EnginePlaybackSnapshot {
    return {
      sentAtMs,
      tracks: Object.fromEntries([...this.sources].map(([id, source]) => [id, source.playbackState()])),
      pendingTrackCuts: Object.fromEntries([...this.pendingTrackCuts].map(([id, pending]) => [id, pending.mediaId])),
      deckA: this.sources.get("a")?.playbackState() ?? emptyPlaybackState(),
      deckB: this.sources.get("b")?.playbackState() ?? emptyPlaybackState(),
      overlay: this.overlayVideo && this.snapshot?.overlay.mediaPath ? { path: this.snapshot.overlay.mediaPath, time: this.overlayVideo.currentTime, playing: !this.overlayVideo.paused, rate: this.overlayVideo.playbackRate } : undefined,
    };
  }

  applyPlaybackSnapshot(snapshot: EnginePlaybackSnapshot): void {
    if (snapshot.sentAtMs < this.lastPlaybackSnapshotAt) return;
    this.lastPlaybackSnapshotAt = snapshot.sentAtMs;
    const playbackById = snapshot.tracks ?? { a: snapshot.deckA, b: snapshot.deckB };
    const pendingById = snapshot.pendingTrackCuts ?? {};
    for (const [id, mediaId] of Object.entries(pendingById)) this.prepareTrackCut(id, mediaId);
    for (const [id, pending] of this.pendingTrackCuts) {
      const committedMediaId = playbackById[id]?.mediaId;
      if (snapshot.sentAtMs >= pending.startedAtMs && pendingById[id] !== pending.mediaId) {
        if (committedMediaId === pending.mediaId) {
          pending.leaderCommitted = true;
          pending.source.synchronize({ state: playbackById[id], sentAtMs: snapshot.sentAtMs });
          if (pending.ready) this.adoptPreparedTrack(id, pending.mediaId);
        } else {
          this.cancelTrackCut(id);
        }
      }
    }
    if (snapshot.tracks) {
      for (const [id, playback] of Object.entries(snapshot.tracks)) {
        const pending = this.pendingTrackCuts.get(id);
        if (pending?.mediaId === playback.mediaId) pending.source.synchronize({ state: playback, sentAtMs: snapshot.sentAtMs });
        const active = this.sources.get(id);
        if (active?.playbackState().mediaId === playback.mediaId) active.synchronize({ state: playback, sentAtMs: snapshot.sentAtMs });
      }
    } else {
      this.sources.get("a")?.synchronize({ state: snapshot.deckA, sentAtMs: snapshot.sentAtMs });
      this.sources.get("b")?.synchronize({ state: snapshot.deckB, sentAtMs: snapshot.sentAtMs });
    }
    const overlay = snapshot.overlay;
    const video = this.overlayVideo;
    if (overlay && video && this.overlayReady && overlay.path === this.snapshot?.overlay.mediaPath && Number.isFinite(video.duration) && video.duration > 0) {
      const elapsed = overlay.playing ? Math.max(0, Date.now() - snapshot.sentAtMs) / 1000 * overlay.rate : 0;
      const time = (overlay.time + elapsed) % video.duration;
      if (Math.abs(video.currentTime - time) > 0.25 && !video.seeking) video.currentTime = time;
    }
  }

  /** Prepare a track's next source without interrupting its currently visible decoder. */
  private takeSpareTrackSource(deck: DeckId): MediaSourceController | undefined {
    const pool = this.spareTrackSources.get(deck);
    const source = pool?.pop();
    if (!pool?.length) this.spareTrackSources.delete(deck);
    return source;
  }

  prepareTrackCut(deck: DeckId, mediaId: string, preload = false, reserve = false, promote = false): boolean {
    const track = this.snapshot && tracksForSnapshot(this.snapshot).find((candidate) => candidate.id === deck);
    const item = this.snapshot?.mediaById?.get(mediaId);
    if (!track || !item || !track.mediaIds.includes(mediaId)) return false;
    if (reserve && (!preload || promote)) {
      const queued = this.reservedTrackCuts.get(deck);
      if (!queued || queued.mediaId !== mediaId) return false;
      const previous = this.pendingTrackCuts.get(deck);
      this.reservedTrackCuts.delete(deck);
      if (previous) {
        previous.armed = false;
        this.reservedTrackCuts.set(deck, previous);
        if (previous.ready) previous.source.parkPreparedFrame();
      }
      queued.armed = !preload;
      this.pendingTrackCuts.set(deck, queued);
      if (queued.ready) this.handlePreparedTrackReady(deck, queued.source, item);
      return true;
    }
    if (reserve && preload) {
      if (this.reservedTrackCuts.has(deck)) return this.reservedTrackCuts.get(deck)?.mediaId === mediaId;
      const source = this.takeSpareTrackSource(deck) ?? this.createSourceController(deck);
      this.reservedTrackCuts.set(deck, { mediaId, source, ready: false, armed: false, leaderCommitted: false, startedAtMs: Date.now() });
      if (source.playbackState().mediaId === mediaId && item.kind === "video") {
        void source.seekRandom();
        source.updatePlayback({ ...track.deck, mediaId, playing: true });
      } else if (source.playbackState().mediaId === mediaId && source.frame()) {
        this.handlePreparedTrackReady(deck, source, item);
      } else void source.setMedia(item, { ...track.deck, mediaId, playing: true });
      return true;
    }
    const pending = this.pendingTrackCuts.get(deck);
    if (pending) {
      if (pending.mediaId !== mediaId) return false;
      if (!preload) {
        pending.armed = true;
        if (pending.ready) this.handlePreparedTrackReady(deck, pending.source, item);
      }
      return true;
    }
    let source!: MediaSourceController;
    source = this.takeSpareTrackSource(deck) ?? new MediaSourceController({
      onError: (message) => this.options.onError?.(`Track ${deck}: ${message}`),
      onReady: (readyItem) => {
        if (this.sources.get(deck) === source) this.handleSourceReady(deck, readyItem);
        else this.handlePreparedTrackReady(deck, source, readyItem);
      },
      onUnavailable: (unavailableItem) => {
        const current = this.pendingTrackCuts.get(deck);
        if (current?.source === source) current.ready = false;
        const reserved = this.reservedTrackCuts.get(deck);
        if (reserved?.source === source) reserved.ready = false;
        if (this.sources.get(deck) === source) this.handleSourceUnavailable(deck, unavailableItem);
      },
      // Preview leaders seek candidates to a random point. Output followers
      // start from the same deterministic beginning, then synchronize after
      // the leader commits and publishes the candidate's playback clock.
      randomizeInitialPosition: this.options.playbackRole !== "follower",
      allowLiveCapture: this.options.playbackRole !== "follower",
    });
    this.pendingTrackCuts.set(deck, { mediaId, source, ready: false, leaderCommitted: false, startedAtMs: Date.now(), armed: !preload });
    if (source.playbackState().mediaId === mediaId && item.kind === "video") {
      // Seek the spare decoder, never the source currently being presented.
      void source.seekRandom();
      source.updatePlayback({ ...track.deck, mediaId, playing: true });
    } else if (source.playbackState().mediaId === mediaId && source.frame()) {
      this.handlePreparedTrackReady(deck, source, item);
    } else void source.setMedia(item, { ...track.deck, mediaId, playing: true });
    return true;
  }

  cancelTrackCut(deck: DeckId): boolean {
    const pending = this.pendingTrackCuts.get(deck);
    const reserved = this.reservedTrackCuts.get(deck);
    this.reservedTrackCuts.delete(deck);
    reserved?.source.destroy();
    if (!pending) return Boolean(reserved);
    this.pendingTrackCuts.delete(deck);
    pending.source.destroy();
    return true;
  }

  private handlePreparedTrackReady(deck: DeckId, source: MediaSourceController, item: MediaItem): void {
    const reserved = this.reservedTrackCuts.get(deck);
    if (reserved?.source === source && reserved.mediaId === item.id) {
      reserved.ready = true;
      source.parkPreparedFrame();
      if (this.options.playbackRole !== "follower") this.options.onTrackCutReady?.({ deck, mediaId: item.id, preload: true, reserve: true });
      return;
    }
    const pending = this.pendingTrackCuts.get(deck);
    if (!pending || pending.source !== source || pending.mediaId !== item.id) return;
    pending.ready = true;
    const currentTrack = this.snapshot && tracksForSnapshot(this.snapshot).find((track) => track.id === deck);
    if (this.options.playbackRole === "follower") {
      // A follower waits for a leader playback snapshot to prove that this ID
      // was committed, and to provide the corresponding transport clock.
      if (pending.leaderCommitted && currentTrack?.deck.mediaId === item.id) this.adoptPreparedTrack(deck, item.id);
      return;
    }
    if (!pending.armed) {
      source.parkPreparedFrame();
      this.options.onTrackCutReady?.({ deck, mediaId: item.id, preload: true });
      return;
    }
    this.options.onTrackCutReady?.({ deck, mediaId: item.id });
    // The root listener commits synchronously in the common path. If no
    // listener is installed, retain the prepared decoder until a store update.
    const updatedTrack = this.snapshot && tracksForSnapshot(this.snapshot).find((track) => track.id === deck);
    if (updatedTrack?.deck.mediaId === item.id) this.adoptPreparedTrack(deck, item.id);
  }

  private adoptPreparedTrack(deck: DeckId, mediaId: string): boolean {
    const pending = this.pendingTrackCuts.get(deck);
    if (!pending || pending.mediaId !== mediaId || !pending.ready || !pending.source.frame()) return false;
    const track = this.snapshot && tracksForSnapshot(this.snapshot).find((candidate) => candidate.id === deck);
    if (!track || track.deck.mediaId !== mediaId) return false;
    const previous = this.sources.get(deck);
    this.pendingTrackCuts.delete(deck);
    this.sources.set(deck, pending.source);
    pending.source.updatePlayback(track.deck);
    if (previous) {
      previous.parkPreparedFrame();
      const pool = this.spareTrackSources.get(deck) ?? [];
      pool.push(previous);
      while (pool.length > 2) pool.shift()?.destroy();
      this.spareTrackSources.set(deck, pool);
    }
    const gpu = this.trackGpu.get(deck);
    if (gpu) {
      // A cut can select the same asset after a seek, so invalidate the upload
      // independently of the media ID and decoder-local frame counter.
      gpu.uploadedMediaId = null;
      gpu.uploadedFrameVersion = -1;
    }
    this.invalidateClassicTrack(deck, true);
    return true;
  }

  private createSourceController(id: DeckId): MediaSourceController {
    const follower = this.options.playbackRole === "follower";
    let source!: MediaSourceController;
    source = new MediaSourceController({
      onError: (message) => this.options.onError?.(`Track ${id}: ${message}`),
      onReady: (item) => {
        if (this.pendingTrackCuts.get(id)?.source === source || this.reservedTrackCuts.get(id)?.source === source) this.handlePreparedTrackReady(id, source, item);
        else this.handleSourceReady(id, item);
      },
      onUnavailable: (item) => {
        const pending = this.pendingTrackCuts.get(id);
        const reserved = this.reservedTrackCuts.get(id);
        if (pending?.source === source) pending.ready = false;
        else if (reserved?.source === source) reserved.ready = false;
        else if (this.sources.get(id) === source) this.handleSourceUnavailable(id, item);
      },
      randomizeInitialPosition: !follower,
      allowLiveCapture: !follower,
    });
    return source;
  }

  private handleSourceReady(deck: DeckId, item: MediaItem): void {
    this.invalidateClassicTrack(deck, true);
    this.options.onDeckReady?.({ deck, mediaId: item.id, kind: item.kind, readyAtMs: Date.now() });
  }

  private handleSourceUnavailable(deck: DeckId, item: MediaItem): void {
    this.invalidateClassicTrack(deck, true);
    this.options.onDeckUnavailable?.({ deck, mediaId: item.id, kind: item.kind, readyAtMs: Date.now() });
  }

  private invalidateClassicTrack(id: DeckId, dropResult: boolean): void {
    const gpu = this.trackGpu.get(id);
    if (gpu) {
      gpu.classicRevision += 1;
      gpu.nextClassicAt = 0;
      if (dropResult) gpu.classicResultReady = false;
    }
    if (this.activeClassicTrackId === id) {
      this.activeClassicJob = 0;
      this.activeClassicTrackId = null;
      this.classicPending = false;
      this.classicWorker?.cancel();
    }
  }

  private ensureClassicWorker(now: number): ClassicWorkerClient | null {
    if (this.classicWorker) return this.classicWorker;
    if (now < this.classicWorkerRetryAt) return null;
    try {
      this.classicWorker = createClassicWorkerClient();
      this.classicWorkerRetryAt = 0;
      return this.classicWorker;
    } catch (cause) {
      this.classicWorkerRetryAt = now + 1_000;
      this.options.onError?.(`Classic dither: ${cause instanceof Error ? cause.message : String(cause)}`);
      return null;
    }
  }

  update(snapshot: EngineSnapshot) {
    const prior = this.snapshot;
    const priorTracks = prior ? tracksForSnapshot(prior) : [];
    const priorById = new Map(priorTracks.map((track) => [track.id, track]));
    const currentTracks = tracksForSnapshot(snapshot);
    const currentIds = new Set(currentTracks.map((track) => track.id));
    this.snapshot = snapshot;
    if (prior && prior.output.fps !== snapshot.output.fps) this.nextRenderAt = 0;

    for (const track of currentTracks) {
      const source = this.sources.get(track.id) ?? this.createSourceController(track.id);
      this.sources.set(track.id, source);
      const previousTrack = priorById.get(track.id);
      const media = mediaForTrack(snapshot, track);
      const previousMedia = prior && previousTrack ? mediaForTrack(prior, previousTrack) : null;
      const pending = this.pendingTrackCuts.get(track.id);
      if (pending) {
        const changedToUnrelatedMedia = previousTrack
          && previousMedia?.id !== media?.id
          && media?.id !== pending.mediaId;
        if (changedToUnrelatedMedia) this.cancelTrackCut(track.id);
        else if (media?.id === pending.mediaId && (pending.armed || this.options.playbackRole === "follower")) {
          if ((this.options.playbackRole !== "follower" || pending.leaderCommitted)
            && this.adoptPreparedTrack(track.id, pending.mediaId)) continue;
          // Keep presenting the old decoded source while a follower's standby
          // decoder catches up with the leader's committed cut.
          source.updatePlayback({ ...track.deck, mediaId: source.playbackState().mediaId });
          continue;
        } else {
          // Track controls (pause, speed, loop) still apply to the visible
          // source while the candidate decodes in parallel.
          if (source.playbackState().mediaId === previousMedia?.id) source.updatePlayback(track.deck);
          continue;
        }
      }
      if (!prior || !previousTrack || previousTrack.deck !== track.deck || previousMedia?.id !== media?.id) {
        void source.setMedia(media, track.deck);
      }
    }

    for (const [id, source] of this.sources) {
      if (currentIds.has(id)) continue;
      this.cancelTrackCut(id);
      for (const spare of this.spareTrackSources.get(id) ?? []) spare.destroy();
      this.spareTrackSources.delete(id);
      source.destroy();
      this.sources.delete(id);
      this.disposeTrackGpu(id);
      if (this.options.playbackRole !== "follower") registerRecorderVideo(id, null);
    }

    if (!prior || prior.overlay !== snapshot.overlay) {
      const overlayKey = overlaySourceKey(snapshot.overlay);
      if (overlayKey !== this.overlayKey) {
        this.overlayKey = overlayKey;
        void this.loadOverlay(snapshot.overlay);
      }
    }
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.startedAt = performance.now();
    this.lastStatsAt = this.startedAt;
    this.nextRenderAt = 0;
    this.raf = requestAnimationFrame(this.render);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  setStutter(active: boolean, rate: number) {
    this.stutter?.set(active, rate);
  }

  destroy() {
    this.stop();
    this.stutter?.dispose();
    this.overlayGeneration += 1;
    this.disposeOverlayVideo();
    for (const id of this.pendingTrackCuts.keys()) this.cancelTrackCut(id);
    for (const source of this.reservedTrackCuts.values()) source.source.destroy();
    this.reservedTrackCuts.clear();
    for (const pool of this.spareTrackSources.values()) for (const source of pool) source.destroy();
    this.spareTrackSources.clear();
    if (this.options.playbackRole !== "follower") {
      for (const id of this.sources.keys()) registerRecorderVideo(id, null);
    }
    for (const source of this.sources.values()) source.destroy();
    this.sources.clear();
    for (const id of this.trackGpu.keys()) this.disposeTrackGpu(id);
    if (this.diagnosticGpu) {
      this.deleteTrackGpu(this.diagnosticGpu);
      this.diagnosticGpu = null;
    }
    const { gl } = this;
    gl.deleteTexture(this.textureB);
    for (const texture of this.compositeTextures) gl.deleteTexture(texture);
    for (const framebuffer of this.compositeFramebuffers) gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(this.overlayTexture);
    gl.deleteTexture(this.subtitleTexture);
    if (this.subtitleCanvas) { this.subtitleCanvas.width = 1; this.subtitleCanvas.height = 1; }
    this.subtitleCanvas = null;
    this.subtitleContext = null;
    gl.deleteTexture(this.classicInputTexture);
    gl.deleteFramebuffer(this.classicFramebuffer);
    if (this.geometryBuffer) gl.deleteBuffer(this.geometryBuffer);
    this.geometryBuffer = null;
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.compositeProgram);
    this.chaosGpu?.dispose();
    this.chaosGpu = null;
    this.classicWorker?.dispose();
    this.classicWorker = null;
  }

  private createTrackGpu(): TrackGpuState {
    const { gl } = this;
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) throw new Error("No se pudo crear el framebuffer de una pista");
    return {
      sourceTexture: createTexture(gl),
      effectTexture: createTexture(gl),
      framebuffer,
      classicTexture: createTexture(gl, gl.NEAREST),
      targetSize: [0, 0],
      uploadedFrameVersion: -1,
      uploadedMediaId: null,
      classicSignature: "",
      classicRevision: 0,
      classicResultReady: false,
      nextClassicAt: 0,
    };
  }

  private deleteTrackGpu(gpu: TrackGpuState): void {
    const { gl } = this;
    gl.deleteTexture(gpu.sourceTexture);
    gl.deleteTexture(gpu.effectTexture);
    gl.deleteTexture(gpu.classicTexture);
    gl.deleteFramebuffer(gpu.framebuffer);
  }

  private disposeTrackGpu(id: DeckId): void {
    const gpu = this.trackGpu.get(id);
    if (!gpu) return;
    if (this.activeClassicTrackId === id) this.invalidateClassicTrack(id, true);
    this.deleteTrackGpu(gpu);
    this.trackGpu.delete(id);
  }

  private gpuForTrack(id: DeckId): TrackGpuState {
    let gpu = this.trackGpu.get(id);
    if (!gpu) {
      gpu = this.createTrackGpu();
      this.trackGpu.set(id, gpu);
    }
    return gpu;
  }

  private ensureTrackTarget(gpu: TrackGpuState, width: number, height: number): void {
    if (gpu.targetSize[0] === width && gpu.targetSize[1] === height) return;
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, gpu.effectTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gpu.effectTexture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`Framebuffer de pista incompleto (${status})`);
    gpu.targetSize = [width, height];
    gpu.classicResultReady = false;
  }

  private ensureCompositeTargets(width: number, height: number): void {
    if (this.compositeSize[0] === width && this.compositeSize[1] === height) return;
    const { gl } = this;
    for (let index = 0; index < 2; index += 1) {
      gl.bindTexture(gl.TEXTURE_2D, this.compositeTextures[index]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.compositeFramebuffers[index]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.compositeTextures[index], 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        throw new Error(`Framebuffer de composición incompleto (${status})`);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.compositeSize = [width, height];
  }

  private updateTrackInput(state: EngineSnapshot, rendered: RenderedTrack) {
    const { frame, gpu } = rendered;
    if (gpu.uploadedMediaId !== rendered.track.deck.mediaId || gpu.uploadedFrameVersion !== frame.frameVersion) {
      this.uploadTexture(gpu.sourceTexture, 0, frame.element);
      gpu.uploadedMediaId = rendered.track.deck.mediaId;
      gpu.uploadedFrameVersion = frame.frameVersion;
    }
    if (!rendered.track.visual.classicAlgorithm) {
      gpu.classicResultReady = false;
      return;
    }
    const signature = classicTrackSignature(rendered.track, state.output);
    if (signature !== gpu.classicSignature) {
      this.invalidateClassicTrack(rendered.track.id, true);
      gpu.classicSignature = signature;
    }
  }

  private renderTrackPass(state: EngineSnapshot, elapsed: number, rendered: RenderedTrack): void {
    const { gl } = this;
    const { frame, gpu } = rendered;
    this.ensureTrackTarget(gpu, this.canvas.width, this.canvas.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.framebuffer);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpu.sourceTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.textureB);
    // Captions are part of each track's source before its independent visual
    // treatment and opacity/crossfader composition.
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.subtitleTexture);
    this.setUniforms(state, elapsed, frame, null, [this.canvas.width, this.canvas.height], rendered.track.visual, false, true, 0, rendered.track.blend.allowDeformation, rendered.track.blend);
    this.uniform1f("u_motionSeed", trackMotionSeed(rendered.track.id));
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  }

  private compositeLayer(
    readIndex: number,
    layer: WebGLTexture,
    opacity: number,
    mode: 0 | 1,
    blend: TrackBlendSettings,
    elapsed: number,
    audio: AudioMeter,
    motionSeed = 0,
  ): number {
    if (opacity <= 0) return readIndex;
    const { gl } = this;
    const writeIndex = 1 - readIndex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.compositeFramebuffers[writeIndex]);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.compositeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.compositeTextures[readIndex]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, layer);
    this.compositeUniform1i("u_compositeBase", 0);
    this.compositeUniform1i("u_compositeLayer", 1);
    this.compositeUniform1f("u_compositeOpacity", clamp(opacity));
    this.compositeUniform1i("u_compositeMode", mode);
    this.compositeUniform2f("u_resolution", this.canvas.width, this.canvas.height);
    this.compositeUniform2f("u_blendPosition", blend.x, 1 - blend.y);
    this.compositeUniform1f("u_time", elapsed);
    this.compositeUniform1f("u_motionSeed", motionSeed);
    this.compositeUniform1f("u_tremorRate", blend.tremorRate ?? 4);
    this.compositeUniform1f("u_tremorDistance", blend.tremorDistance ?? .16);
    this.compositeUniform1f("u_audio", this.peakImpulse);
    this.compositeUniform1f("u_peak", this.peakImpulse);
    this.compositeUniform1f("u_tonal", this.tonal.active ? 1 : 0);
    this.compositeUniform2f("u_tonePosition", this.tonal.x, this.tonal.y);
    this.compositeUniform1f("u_toneDepth", this.tonal.depth);
    this.compositeUniform1f("u_toneDetail", this.tonal.detail);
    this.gl.uniform3f(this.compositeLocation("u_musicTremor"), this.tremor.x, this.tremor.y, this.tremor.rotation);
    this.compositeUniform1f("u_collision", this.chaosModulation?.collision ?? 0);
    this.compositeUniform2f("u_chaosDeform", this.chaosModulation?.kaleidoscope ?? 0, this.chaosModulation?.distortion ?? 0);
    this.compositeUniform1f("u_blendEnabled", blend.enabled ? 1 : 0);
    this.compositeUniform1i("u_blendMode", blendModeIndex.get(blend.blendMode) ?? 0);
    this.compositeUniform1f("u_blendScale", blend.scale);
    this.compositeUniform1f("u_blendNegative", blend.negative ? 1 : 0);
    this.compositeUniform1f("u_blendSingleColor", blend.singleColor ? 1 : 0);
    this.compositeUniform1f("u_blendTolerance", clamp(blend.tolerance));
    this.compositeUniform1f("u_blendAudioMotion", clamp(blend.audioMotion));
    this.compositeUniform1f("u_allowDeformation", blend.allowDeformation ? 1 : 0);
    this.compositeUniform1f("u_blendBrightness", blend.brightness);
    this.compositeUniform1f("u_blendContrast", blend.contrast);
    this.compositeUniform1f("u_blendSaturation", blend.saturation);
    this.compositeUniform1f("u_blendInvert", blend.invert ? 1 : 0);
    this.compositeUniform1f("u_blendPixelSize", Math.max(1, blend.pixelSize));
    this.compositeUniform1f("u_blendRgbSplit", clamp(blend.rgbSplit));
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return writeIndex;
  }

  private render = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.render);
    const state = this.snapshot;
    if (!state) return;
    const targetInterval = 1000 / Math.min(240, Math.max(1, state.output.fps));
    if (this.renderInterval !== targetInterval) {
      this.renderInterval = targetInterval;
      this.nextRenderAt = now;
    }
    if (!this.nextRenderAt) this.nextRenderAt = now;
    if (now + 0.1 < this.nextRenderAt) return;
    const lateness = Math.max(0, now - this.nextRenderAt);
    const missed = Math.floor(lateness / targetInterval);
    if (missed > 0) this.droppedFrames += missed;
    this.nextRenderAt += (missed + 1) * targetInterval;
    this.drawFrame(state, now, (now - this.startedAt) / 1000);
  };

  async renderOfflineFrame(state: EngineSnapshot, time: number, frames: ReadonlyMap<DeckId, SourceFrame>, overlay?: SourceFrame) {
    this.snapshot = state;
    this.resize(state.output);
    this.updateSubtitleTexture(state);
    if (overlay) {
      this.overlayReady = true;
      this.overlaySize = [overlay.width, overlay.height];
      if (overlay.frameVersion !== this.overlayUploadedVersion) {
        if (state.overlay.singleColor && overlay.element instanceof HTMLImageElement) {
          const canvas = document.createElement("canvas");
          canvas.width = overlay.width;
          canvas.height = overlay.height;
          const context = canvas.getContext("2d", { willReadFrequently: true })!;
          context.drawImage(overlay.element, 0, 0);
          this.extractSilhouette(context, canvas.width, canvas.height, state.overlay.tolerance);
          this.uploadTexture(this.overlayTexture, 2, canvas);
        } else {
          this.uploadTexture(this.overlayTexture, 2, overlay.element);
        }
        this.overlayUploadedVersion = overlay.frameVersion;
      }
    } else {
      this.overlayReady = false;
    }
    const now = time * 1000;
    for (const track of tracksForSnapshot(state)) {
      const frame = frames.get(track.id);
      if (!frame || !track.visual.classicAlgorithm) continue;
      const item: RenderedTrack = { track, frame, source: null, gpu: this.gpuForTrack(track.id) };
      this.updateTrackInput(state, item);
      if (this.scheduleClassicFrame(state, item, now, time, true)) await this.classicTask;
    }
    this.drawFrame(state, now, time, frames);
  }

  private drawFrame(state: EngineSnapshot, now: number, elapsed: number, offlineFrames?: ReadonlyMap<DeckId, SourceFrame>) {
    this.resize(state.output);
    this.ensureCompositeTargets(this.canvas.width, this.canvas.height);
    this.updateSubtitleTexture(state);
    if (this.overlayVideo && this.overlayReady) {
      this.updateOverlayPlayback(state.overlay);
      const usesFrameCallbacks = typeof this.overlayVideo.requestVideoFrameCallback === "function";
      const hasNewFrame = usesFrameCallbacks
        ? this.overlayFrameVersion !== this.overlayUploadedVersion
        : this.overlayVideo.currentTime !== this.overlayUploadedTime;
      if (this.overlayVideo.readyState >= 2 && !this.overlayVideo.seeking && hasNewFrame) {
        this.uploadTexture(this.overlayTexture, 2, this.overlayVideo);
        this.overlayUploadedVersion = this.overlayFrameVersion;
        this.overlayUploadedTime = usesFrameCallbacks ? this.overlayPresentedTime : this.overlayVideo.currentTime;
      }
    }

    const staleAudio = state.audio.timestamp !== undefined && Date.now() - state.audio.timestamp > 500;
    const motionLevel = staleAudio ? 0 : (state.audio.motionLevel ?? state.audio.level);
    const peakIntensity = staleAudio ? 0 : (state.audio.peakIntensity ?? motionLevel);
    this.peakImpulse = this.audioMotion.sample(elapsed, motionLevel, peakIntensity);
    this.tonal = this.tonalTracker.sample(elapsed, staleAudio ? undefined : state.audio.spectral);
    this.tremor = this.musicTremor.sample(elapsed, staleAudio ? undefined : state.audio.spectral, this.peakImpulse);
    const chaos = state.chaos ?? DEFAULT_CHAOS;
    const motionDt = this.priorMotionTime === null ? 0 : Math.max(0, elapsed - this.priorMotionTime);
    this.priorMotionTime = elapsed;
    this.chaosMotionTime += motionDt * (1 - clamp(chaos.audioReaction) + clamp(chaos.audioReaction) * this.peakImpulse);
    const chaosEnabled = chaos.enabled && chaos.amount > 0;
    if (!chaosEnabled && this.chaosWasEnabled) {
      this.chaosRuntime.reset();
      this.chaosGpu?.dispose();
      this.chaosGpu = null;
    }
    this.chaosWasEnabled = chaosEnabled;
    // Tonal audio steers geometry continuously; a sustained note must not
    // choose another random orientation every time the cut detector fires.
    const musicalChaos = this.tonal.active && chaos.audioReaction > 0
      ? { ...chaos, mutateOnPeak: false, autoMutate: false }
      : chaos;
    this.chaosModulation = chaosEnabled ? this.chaosRuntime.update(musicalChaos, elapsed, motionLevel, !staleAudio && state.audio.peak, peakIntensity) : null;
    if (this.chaosModulation && this.tonal.active) {
      const reaction = clamp(chaos.audioReaction);
      this.chaosModulation.rotation = this.chaosModulation.rotation * (1 - reaction) + this.tonal.rotation * reaction * chaos.amount;
      this.chaosModulation.zoom = 1 + (this.chaosModulation.zoom - 1) * (1 - reaction) + this.tonal.depth * reaction * chaos.amount * .45;
    }
    const tracks = tracksForSnapshot(state);
    const rendered: RenderedTrack[] = [];
    for (const track of tracks) {
      const source = this.sources.get(track.id) ?? null;
      const frame = offlineFrames?.get(track.id) ?? source?.frame() ?? null;
      if (!frame) continue;
      rendered.push({ track, source, frame, gpu: this.gpuForTrack(track.id) });
    }

    if (rendered.length === 0) {
      drawDiagnosticFrame(this.diagnostic, elapsed);
      const diagnosticTrack: TrackState = {
        id: "__glitchr-diagnostic__",
        name: "Diagnostic",
        mediaIds: [],
        deck: { mediaId: null, playing: false, speed: 1, muted: true, playbackMode: "loop" },
        visual: state.visual,
        opacity: 1,
        blend: DEFAULT_TRACK_BLEND,
      };
      const diagnosticFrame = {
        element: this.diagnostic as CanvasImageSource,
        width: this.diagnostic.width,
        height: this.diagnostic.height,
        frameVersion: ++this.diagnosticFrameVersion,
        ready: true,
      };
      const gpu = this.diagnosticGpu ?? (this.diagnosticGpu = this.createTrackGpu());
      const fallback: RenderedTrack = { track: diagnosticTrack, source: null, frame: diagnosticFrame, gpu };
      this.updateTrackInput(state, fallback);
      this.renderTrackPass(state, elapsed, fallback);
      rendered.push(fallback);
    } else {
      for (const item of rendered) {
        if (offlineFrames && item.track.visual.classicAlgorithm) {
          if (item.gpu.classicResultReady) continue;
        } else {
          this.updateTrackInput(state, item);
        }
        this.renderTrackPass(state, elapsed, item);
      }
    }

    if (!offlineFrames && this.options.playbackRole !== "follower") {
      for (const [id, source] of this.sources) registerRecorderVideo(id, source.videoElement());
    }

    const readyTracks = rendered.filter((item) => item.track.id !== "__glitchr-diagnostic__" && item.frame.ready).map(({ track }) => track);
    const mixMode = state.output.trackMixMode === "crossfade" ? "crossfade" : "layers";
    const layerWeights = trackLayerWeights(readyTracks, state.crossfader, mixMode);
    if (!offlineFrames && this.options.playbackRole !== "follower") {
      const weights = trackContributionWeights(readyTracks, state.crossfader, mixMode);
      const recorderWeights = Object.fromEntries(Object.entries(weights).filter(([, weight]) => weight > 0));
      setRecorderTrackGains(recorderWeights);
    }

    let readIndex = 0;
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.compositeFramebuffers[readIndex]);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    const renderedById = new Map(rendered.map((item) => [item.track.id, item]));
    const renderOne = (item: RenderedTrack | undefined, mode: 0 | 1, weight: number) => {
      if (!item || weight <= 0) return;
      const layer = item.gpu.classicResultReady && item.track.visual.classicAlgorithm
        ? item.gpu.classicTexture
        : item.gpu.effectTexture;
      readIndex = this.compositeLayer(readIndex, layer, weight, mode, item.track.blend, elapsed, state.audio, trackMotionSeed(item.track.id));
    };
    const diagnostic = rendered.find((item) => item.track.id === "__glitchr-diagnostic__");
    if (diagnostic) {
      renderOne(diagnostic, 0, 1);
    } else if (mixMode === "layers") {
      for (const track of tracks) renderOne(renderedById.get(track.id), 1, layerWeights[track.id] ?? 0);
    } else {
      renderOne(renderedById.get("a"), 0, layerWeights.a ?? 0);
      renderOne(renderedById.get("b"), 0, layerWeights.b ?? 0);
      for (const track of tracks) {
        if (track.id === "a" || track.id === "b") continue;
        renderOne(renderedById.get(track.id), 1, layerWeights[track.id] ?? 0);
      }
    }

    const classicCandidates = rendered.filter((item) => item.source !== null);
    if (classicCandidates.length > 0) this.scheduleNextClassicFrame(state, classicCandidates, now, elapsed);

    const finalIndex = 1 - readIndex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, chaosEnabled ? this.compositeFramebuffers[finalIndex] : null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.compositeTextures[readIndex]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.textureB);
    // Source/FBO allocation can bind textures on whichever unit was active;
    // restore the persistent global layers before the final draw.
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.overlayTexture);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.subtitleTexture);
    const compositeFrame = { width: this.canvas.width, height: this.canvas.height };
    this.setUniforms(state, elapsed, compositeFrame, null, [this.canvas.width, this.canvas.height], BYPASS_VISUAL, true, false, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (chaosEnabled && this.chaosModulation) {
      this.chaosGpu ??= new ChaosGpu(gl);
      this.chaosGpu.render(this.compositeTextures[finalIndex], this.compositeFramebuffers[finalIndex], this.canvas.width, this.canvas.height, elapsed, this.chaosModulation, chaos.motion, this.chaosMotionTime, this.tonal.active ? this.tonal : undefined, chaos.audioReaction, this.tremor, chaos.tremor * chaos.amount * chaos.audioReaction, chaos.tremorRate, chaos.tremorDistance);
    }
    if (this.options.enableStutter) {
      this.stutter ??= new StutterBuffer(gl);
      this.stutter.draw(this.canvas.width, this.canvas.height, elapsed);
    }
    this.options.onFrame?.(this.canvas);

    this.framesSinceStats += 1;
    if (now - this.lastStatsAt >= 500) {
      const renderer = gl.getParameter(gl.RENDERER) as string;
      this.options.onStats?.({
        fps: (this.framesSinceStats * 1000) / (now - this.lastStatsAt),
        droppedFrames: this.droppedFrames,
        width: this.canvas.width,
        height: this.canvas.height,
        renderer,
      });
      this.framesSinceStats = 0;
      this.lastStatsAt = now;
    }
  };
  private resize(output: OutputSettings) {
    const scale = this.qualityScale;
    const width = Math.max(2, Math.round((output.width * scale) / 2) * 2);
    const height = Math.max(2, Math.round((output.height * scale) / 2) * 2);
    const hasClassicTrack = this.snapshot && tracksForSnapshot(this.snapshot).some((track) => Boolean(track.visual.classicAlgorithm));
    this.canvas.style.imageRendering = hasClassicTrack ? "pixelated" : "auto";
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private updateSubtitleTexture(state: EngineSnapshot) {
    const settings = state.subtitleSettings;
    const time = subtitleTimeAt(state.subtitleClock, Date.now(), settings.duration);
    this.hasSubtitles = settings.enabled && settings.cues.some((cue) => cue.start <= time && time < cue.end);
    if (!this.hasSubtitles) return;
    if (!this.subtitleCanvas) {
      this.subtitleCanvas = document.createElement("canvas");
      this.subtitleContext = this.subtitleCanvas.getContext("2d");
    }
    const canvas = this.subtitleCanvas;
    const context = this.subtitleContext;
    if (!context) { this.hasSubtitles = false; return; }
    if (canvas.width !== this.canvas.width || canvas.height !== this.canvas.height) {
      canvas.width = this.canvas.width;
      canvas.height = this.canvas.height;
      this.subtitleSignature = "";
    }
    const signature = drawSubtitleFrame(context, settings, time, canvas.width, canvas.height);
    if (signature !== this.subtitleSignature) {
      this.uploadTexture(this.subtitleTexture, 4, canvas);
      this.subtitleSignature = signature;
    }
  }

  private classicWorkSize(visual: VisualSettings): [number, number] {
    const scale = Math.min(
      1,
      visual.classicResolution / Math.max(this.canvas.width, this.canvas.height),
    );
    return [
      Math.max(2, Math.round((this.canvas.width * scale) / 2) * 2),
      Math.max(2, Math.round((this.canvas.height * scale) / 2) * 2),
    ];
  }

  private ensureClassicFramebuffer(width: number, height: number): void {
    if (this.classicFramebufferSize[0] === width && this.classicFramebufferSize[1] === height) return;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.classicInputTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.classicFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.classicInputTexture, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Framebuffer Classic incompleto (${status})`);
    }
    this.classicFramebufferSize = [width, height];
  }

  private uploadTexture(texture: WebGLTexture, unit: number, element: CanvasImageSource) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    try {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      const size = this.imageSourceSize(element);
      const previousSize = this.textureSizes.get(texture);
      if (size && previousSize?.[0] === size[0] && previousSize[1] === size[1]) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, element as TexImageSource);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, element as TexImageSource);
        if (size) this.textureSizes.set(texture, size);
      }
    } catch (error) {
      this.options.onError?.(`La GPU rechazó un frame: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private imageSourceSize(element: CanvasImageSource): readonly [number, number] | null {
    if (element instanceof HTMLVideoElement) return [element.videoWidth, element.videoHeight];
    if (element instanceof HTMLImageElement) return [element.naturalWidth, element.naturalHeight];
    if (element instanceof HTMLCanvasElement) return [element.width, element.height];
    if (typeof OffscreenCanvas !== "undefined" && element instanceof OffscreenCanvas) return [element.width, element.height];
    if (element instanceof ImageBitmap) return [element.width, element.height];
    return null;
  }

  private setUniforms(
    state: EngineSnapshot,
    elapsed: number,
    frameA: { width: number; height: number } | null,
    frameB: { width: number; height: number } | null,
    resolution: readonly [number, number] = [this.canvas.width, this.canvas.height],
    visualOverride: VisualSettings = state.visual,
    includeOverlay = true,
    includeSubtitles = true,
    crossfader = state.crossfader,
    allowDeformation = false,
    movement: Pick<TrackBlendSettings, "tremorRate" | "tremorDistance"> = DEFAULT_TRACK_BLEND,
  ) {
    const visual = visualOverride;
    this.uniform1f("u_motionSeed", 0);
    this.uniform1f("u_tremorRate", movement.tremorRate ?? 4);
    this.uniform1f("u_tremorDistance", movement.tremorDistance ?? .16);
    const { overlay, audio } = state;
    // Reassert sampler units for every pass. Per-track, composite, and final
    // draws share one WebGL context but use separate programs and textures.
    this.uniform1i("u_texA", 0);
    this.uniform1i("u_texB", 1);
    this.uniform1i("u_overlay", 2);
    this.uniform1i("u_subtitles", 4);
    this.uniform2f("u_resolution", resolution[0], resolution[1]);
    this.uniform2f("u_sizeA", frameA?.width ?? 1, frameA?.height ?? 1);
    this.uniform2f("u_sizeB", frameB?.width ?? 1, frameB?.height ?? 1);
    this.uniform2f("u_overlaySize", this.overlaySize[0], this.overlaySize[1]);
    this.uniform1f("u_hasA", frameA ? 1 : 0);
    this.uniform1f("u_hasB", frameB ? 1 : 0);
    this.uniform1f("u_hasOverlay", includeOverlay && this.overlayReady ? 1 : 0);
    this.uniform1f("u_crossfader", crossfader);
    this.uniform1f("u_time", elapsed);
    this.uniform1f("u_audio", this.peakImpulse);
    this.uniform1f("u_low", clamp(audio.low));
    this.uniform1f("u_mid", clamp(audio.mid));
    this.uniform1f("u_high", clamp(audio.high));
    this.uniform1f("u_peak", this.peakImpulse);
    this.uniform1f("u_tonal", this.tonal.active ? 1 : 0);
    this.uniform2f("u_tonePosition", this.tonal.x, this.tonal.y);
    this.uniform1f("u_toneDepth", this.tonal.depth);
    this.uniform1f("u_toneDetail", this.tonal.detail);
    this.gl.uniform3f(this.location("u_musicTremor"), this.tremor.x, this.tremor.y, this.tremor.rotation);

    this.uniform1i("u_ditherMode", visual.classicAlgorithm ? 0 : (modeIndex.get(visual.ditherMode) ?? 0));
    this.uniform1f("u_threshold", visual.threshold);
    this.uniform1f("u_pixelSize", visual.pixelSize);
    // Invert stays in the same GPU stage for both paths; the CPU engine receives invert=false.
    this.uniform1f("u_invert", visual.invert ? 1 : 0);
    this.uniform1f("u_monochrome", visual.monochrome ? 1 : 0);
    this.uniform1f("u_zoom", visual.zoom);
    this.uniform1f("u_audioZoom", visual.audioZoom);
    this.uniform1f("u_shake", visual.shake);
    this.uniform1f("u_allowDeformation", allowDeformation ? 1 : 0);
    this.uniform1f("u_contrast", visual.contrast);
    this.uniform1f("u_brightness", visual.brightness);
    this.uniform1f("u_saturation", visual.saturation);
    this.uniform1f("u_rgbSplit", visual.rgbSplit);
    this.uniform1f("u_glitch", visual.glitch);
    this.uniform1f("u_scanlines", visual.scanlines);
    this.uniform1f("u_noise", visual.noise);
    this.uniform1f("u_vignette", visual.vignette);
    this.uniform1f("u_feedback", visual.feedback);

    const palette = PALETTES.find((item) => item.id === visual.paletteId) ?? PALETTES[0];
    let paletteUniforms = paletteUniformCache.get(palette.id);
    if (!paletteUniforms) {
      const colors = palette.colors.slice(0, 16).map(hexToRgb);
      const flat = new Float32Array(16 * 3);
      colors.forEach((color, index) => flat.set(color, index * 3));
      paletteUniforms = { count: colors.length, flat };
      paletteUniformCache.set(palette.id, paletteUniforms);
    }
    this.uniform1i("u_paletteCount", paletteUniforms.count);
    const paletteLocation = this.location("u_palette[0]");
    if (paletteLocation) this.gl.uniform3fv(paletteLocation, paletteUniforms.flat);

    this.uniform1f("u_hasSubtitles", includeSubtitles && this.hasSubtitles ? 1 : 0);
    this.uniform1f("u_overlayEnabled", includeOverlay && overlay.enabled ? 1 : 0);
    this.uniform1f("u_overlayOpacity", overlay.opacity);
    this.uniform1f("u_overlayScale", overlay.scale);
    this.uniform2f("u_overlayPosition", overlay.x, 1 - overlay.y);
    this.uniform1f("u_overlayNegative", overlay.negative ? 1 : 0);
    this.uniform1f("u_overlayMotion", overlay.audioMotion);
    this.uniform1f("u_overlayTremorRate", overlay.tremorRate ?? 4);
    this.uniform1f("u_overlayTremorDistance", overlay.tremorDistance ?? .16);
    this.uniform1i("u_overlayBlend", ["normal", "screen", "multiply", "difference", "add"].indexOf(overlay.blendMode));
    this.uniform1f("u_overlayBrightness", overlay.brightness);
    this.uniform1f("u_overlayContrast", overlay.contrast);
    this.uniform1f("u_overlaySaturation", overlay.saturation);
    this.uniform1f("u_overlayInvert", overlay.invert ? 1 : 0);
    this.uniform1f("u_overlayPixelSize", overlay.pixelSize);
    this.uniform1f("u_overlayRgbSplit", overlay.rgbSplit);
    this.uniform1f("u_overlayKeyVideo", overlay.singleColor && isOverlayVideo(overlay.mediaPath) ? 1 : 0);
    this.uniform1f("u_overlayTolerance", overlay.tolerance);
  }

  private scheduleNextClassicFrame(state: EngineSnapshot, candidates: RenderedTrack[], now: number, elapsed: number): void {
    if (this.classicPending || candidates.length === 0) return;
    const start = this.classicCursor % candidates.length;
    for (let offset = 0; offset < candidates.length; offset += 1) {
      const index = (start + offset) % candidates.length;
      if (!this.scheduleClassicFrame(state, candidates[index], now, elapsed)) continue;
      this.classicCursor = (index + 1) % candidates.length;
      return;
    }
  }

  private scheduleClassicFrame(state: EngineSnapshot, rendered: RenderedTrack, now: number, elapsed: number, offline = false): boolean {
    const { track, frame, gpu } = rendered;
    const visual = track.visual;
    const requested = visual.classicAlgorithm;
    if (!requested || this.classicPending) return false;
    const classicInterval = 1000 / Math.min(60, Math.max(2, visual.classicFps));
    if (gpu.nextClassicAt && now + 0.1 < gpu.nextClassicAt) return false;
    const definition = CLASSIC_ALGORITHMS.find((item) => item.id === requested);
    if (!definition) return false;
    const worker = this.ensureClassicWorker(now);
    if (!worker) return false;

    const { gl } = this;
    const [width, height] = this.classicWorkSize(visual);
    const raw = new Uint8Array(width * height * 4);
    try {
      this.ensureClassicFramebuffer(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.classicFramebuffer);
      gl.viewport(0, 0, width, height);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.sourceTexture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.textureB);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.subtitleTexture);
      this.setUniforms(state, elapsed, frame, null, [width, height], visual, false, true, 0, rendered.track.blend.allowDeformation, rendered.track.blend);
      this.uniform1f("u_motionSeed", trackMotionSeed(rendered.track.id));
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    } catch (cause) {
      this.options.onError?.(`Classic dither: ${cause instanceof Error ? cause.message : String(cause)}`);
      return false;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    const palette = PALETTES.find((item) => item.id === visual.paletteId) ?? PALETTES[0];
    const classicPalette = palette.colors.map((color) => {
      const rgb = hexToRgb(color).map((channel) => Math.round(channel * 255));
      return [rgb[0], rgb[1], rgb[2]] as RGB;
    });
    const algorithm = definition.id as ClassicAlgorithmId;
    const revision = gpu.classicRevision;
    const signature = gpu.classicSignature;
    const jobId = ++this.classicJobSerial;
    const trackId = track.id;
    this.activeClassicJob = jobId;
    this.activeClassicTrackId = trackId;
    this.classicPending = true;
    if (!gpu.nextClassicAt) gpu.nextClassicAt = now;
    const missedClassicSlots = Math.floor(Math.max(0, now - gpu.nextClassicAt) / classicInterval);
    gpu.nextClassicAt += (missedClassicSlots + 1) * classicInterval;

    this.classicTask = worker.process(
      { data: new Uint8ClampedArray(raw.buffer), width, height },
      {
        algorithm,
        threshold: Math.round(visual.threshold * 255),
        invert: false,
        serpentine: visual.classicSerpentine,
        palette: classicPalette,
        seed: Math.floor(elapsed * Math.max(2, visual.classicFps)),
        errorDiffusionStrength: 100,
        customKernel: algorithm === "custom-kernel" ? GLITCHR_CUSTOM_KERNEL : null,
        customKernelDivisor: 48,
        asciiCellSize: Math.max(4, Math.round(visual.pixelSize * 2)),
        halftoneCellSize: Math.max(3, Math.round(visual.pixelSize * 2)),
      },
      { transferOwnership: true, sourceOrigin: "bottom-left" },
    ).then((result) => {
      if (
        this.activeClassicJob !== jobId
        || this.activeClassicTrackId !== trackId
        || this.trackGpu.get(trackId) !== gpu
        || gpu.classicRevision !== revision
        || gpu.classicSignature !== signature
        || (!offline && this.sources.get(trackId)?.playbackState().mediaId !== track.deck.mediaId)
        || result.width !== width
        || result.height !== height
      ) return;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, gpu.classicTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, result.width, result.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, result.data);
      gpu.classicResultReady = true;
    }).catch((error: Error) => {
      if (error.name === "AbortError") return;
      if (this.activeClassicJob === jobId) {
        this.options.onError?.(`Classic dither: ${error.message}`);
        if (this.classicWorker === worker) {
          worker.dispose();
          this.classicWorker = null;
          this.classicWorkerRetryAt = performance.now() + 1_000;
        }
      }
    }).finally(() => {
      if (this.activeClassicJob === jobId) {
        this.activeClassicJob = 0;
        this.activeClassicTrackId = null;
        this.classicPending = false;
      }
    });
    return true;
  }
  private disposeOverlayVideo() {
    this.overlayUploadedTime = Number.NaN;
    this.overlayPlayPending = false;
    this.overlayFrameVersion = 0;
    this.overlayUploadedVersion = -1;
    this.overlayPresentedTime = Number.NaN;
    if (!this.overlayVideo) return;
    if (this.overlayFrameCallback !== null) this.overlayVideo.cancelVideoFrameCallback?.(this.overlayFrameCallback);
    this.overlayFrameCallback = null;
    this.overlayVideo.onloadeddata = null;
    this.overlayVideo.onerror = null;
    this.overlayVideo.pause();
    this.overlayVideo.removeAttribute("src");
    this.overlayVideo.load();
    this.overlayVideo = null;
  }

  private updateOverlayPlayback(settings: OverlaySettings) {
    const video = this.overlayVideo;
    if (!video) return;
    // Setting this every render dispatches ratechange/reconfigures playback even
    // when the rate has not changed. Leave the decoder's clock alone.
    if (video.playbackRate !== settings.speed) video.playbackRate = settings.speed;
    if (!settings.enabled || !settings.playing) {
      if (!video.paused) video.pause();
      return;
    }
    if (!video.paused || this.overlayPlayPending) return;
    this.overlayPlayPending = true;
    void video.play().catch((error: Error) => {
      if (this.overlayVideo !== video || error.name === "AbortError") return;
      this.options.onError?.(`No se pudo reproducir la capa: ${error.message}`);
    }).finally(() => {
      if (this.overlayVideo === video) this.overlayPlayPending = false;
    });
  }

  private watchOverlayFrames(video: HTMLVideoElement, generation: number) {
    if (typeof video.requestVideoFrameCallback !== "function") return;
    this.overlayFrameCallback = video.requestVideoFrameCallback((_now, metadata) => {
      if (this.overlayVideo !== video || generation !== this.overlayGeneration) return;
      this.overlayFrameCallback = null;
      this.overlayPresentedTime = metadata.mediaTime;
      this.overlayFrameVersion += 1;
      this.watchOverlayFrames(video, generation);
    });
  }

  private async loadOverlay(settings: OverlaySettings) {
    const generation = ++this.overlayGeneration;
    this.overlayReady = false;
    this.disposeOverlayVideo();
    if (!settings.mediaPath) {
      this.overlaySize = [1, 1];
      return;
    }
    try {
      if (isOverlayVideo(settings.mediaPath)) {
        const video = document.createElement("video");
        this.overlayVideo = video;
        video.crossOrigin = "anonymous"; video.muted = true; video.playsInline = true; video.loop = true; video.preload = "auto";
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error(video.error?.message ?? "Video no compatible"));
          video.src = mediaUrl(settings.mediaPath!);
          video.load();
        });
        if (generation !== this.overlayGeneration) return;
        this.overlaySize = [video.videoWidth, video.videoHeight];
        this.overlayPresentedTime = video.currentTime;
        this.overlayFrameVersion += 1;
        this.watchOverlayFrames(video, generation);
        this.overlayReady = true;
        this.updateOverlayPlayback(this.snapshot?.overlay ?? settings);
        return;
      }
      const image = new Image();
      // The Tauri asset protocol is cross-origin relative to the app WebView;
      // opt into CORS before assigning src so the overlay remains uploadable.
      image.crossOrigin = "anonymous";
      image.src = mediaUrl(settings.mediaPath);
      await image.decode();
      if (generation !== this.overlayGeneration) return;
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { willReadFrequently: settings.singleColor });
      if (!context) throw new Error("Canvas 2D no disponible");
      context.drawImage(image, 0, 0);
      if (settings.singleColor) this.extractSilhouette(context, canvas.width, canvas.height, settings.tolerance);
      this.overlayReady = true;
      this.overlaySize = [canvas.width, canvas.height];
      this.uploadTexture(this.overlayTexture, 2, canvas);
    } catch (error) {
      this.options.onError?.(`No se pudo cargar la capa: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private extractSilhouette(context: CanvasRenderingContext2D, width: number, height: number, tolerance: number) {
    const image = context.getImageData(0, 0, width, height);
    const data = image.data;
    const samples: Array<[number, number, number]> = [];
    const stride = Math.max(1, Math.floor(Math.max(width, height) / 160));
    for (let x = 0; x < width; x += stride) {
      for (const y of [0, height - 1]) {
        const offset = (y * width + x) * 4;
        samples.push([data[offset], data[offset + 1], data[offset + 2]]);
      }
    }
    for (let y = 0; y < height; y += stride) {
      for (const x of [0, width - 1]) {
        const offset = (y * width + x) * 4;
        samples.push([data[offset], data[offset + 1], data[offset + 2]]);
      }
    }
    const median = (channel: number) => samples.map((sample) => sample[channel]).sort((a, b) => a - b)[Math.floor(samples.length / 2)] ?? 0;
    const background = [median(0), median(1), median(2)];
    const limit = clamp(tolerance) * 441.7;
    let opaque = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      const dr = data[offset] - background[0];
      const dg = data[offset + 1] - background[1];
      const db = data[offset + 2] - background[2];
      const alpha = Math.sqrt(dr * dr + dg * dg + db * db) > limit ? 255 : 0;
      data[offset + 3] = alpha;
      if (alpha) opaque += 1;
    }
    const ratio = opaque / Math.max(1, width * height);
    if (ratio < 0.002 || ratio > 0.998) {
      for (let offset = 3; offset < data.length; offset += 4) data[offset] = 255;
    }
    context.putImageData(image, 0, 0);
  }

  private compositeLocation(name: string) {
    if (!this.compositeLocations.has(name)) this.compositeLocations.set(name, this.gl.getUniformLocation(this.compositeProgram, name));
    return this.compositeLocations.get(name) ?? null;
  }

  private compositeUniform1f(name: string, value: number) {
    const location = this.compositeLocation(name);
    if (location) this.gl.uniform1f(location, value);
  }

  private compositeUniform1i(name: string, value: number) {
    const location = this.compositeLocation(name);
    if (location) this.gl.uniform1i(location, value);
  }

  private compositeUniform2f(name: string, x: number, y: number) {
    const location = this.compositeLocation(name);
    if (location) this.gl.uniform2f(location, x, y);
  }

  private location(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    return this.locations.get(name) ?? null;
  }

  private uniform1f(name: string, value: number) {
    const location = this.location(name);
    if (location) this.gl.uniform1f(location, value);
  }

  private uniform1i(name: string, value: number) {
    const location = this.location(name);
    if (location) this.gl.uniform1i(location, value);
  }

  private uniform2f(name: string, x: number, y: number) {
    const location = this.location(name);
    if (location) this.gl.uniform2f(location, x, y);
  }
}
