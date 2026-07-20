import { convertFileSrc } from "@tauri-apps/api/core";
import { CLASSIC_ALGORITHMS, createClassicWorkerClient, type ClassicAlgorithmId, type ClassicWorkerClient, type RGB } from "@/engine/classic";
import { DITHER_MODES, PALETTES } from "@/lib/constants";
import { clamp, isTauri } from "@/lib/utils";
import type { AudioMeter, DeckState, EngineStats, MediaItem, OutputSettings, OverlaySettings, VisualSettings } from "@/types";
import {
  createDiagnosticCanvas,
  drawDiagnosticFrame,
  MediaSourceController,
  type MediaPlaybackState,
} from "./media-source";
import { BLIT_FRAGMENT_SHADER, FRAGMENT_SHADER, VERTEX_SHADER } from "./shaders";

export interface EngineSnapshot {
  mediaA: MediaItem | null;
  mediaB: MediaItem | null;
  deckA: DeckState;
  deckB: DeckState;
  crossfader: number;
  visual: VisualSettings;
  overlay: OverlaySettings;
  audio: AudioMeter;
  output: OutputSettings;
}

export const GLITCHR_DECK_READY_EVENT = "glitchr:deck-ready";
export const GLITCHR_DECK_UNREADY_EVENT = "glitchr:deck-unready";
export const GLITCHR_OUTPUT_DECK_READY_EVENT = "glitchr:output-deck-ready";
export const GLITCHR_OUTPUT_DECK_UNREADY_EVENT = "glitchr:output-deck-unready";
export const GLITCHR_OUTPUT_CONNECTION_EVENT = "glitchr:output-connection";

export interface DeckReadySignal {
  deck: "a" | "b";
  mediaId: string;
  kind: MediaItem["kind"];
  readyAtMs: number;
}

export interface EnginePlaybackSnapshot {
  sentAtMs: number;
  deckA: MediaPlaybackState;
  deckB: MediaPlaybackState;
}

export interface VisualEngineOptions {
  qualityScale?: number;
  preserveDrawingBuffer?: boolean;
  playbackRole?: "leader" | "follower" | "standalone";
  onStats?: (stats: EngineStats) => void;
  onError?: (error: string) => void;
  onDeckReady?: (signal: DeckReadySignal) => void;
  onDeckUnavailable?: (signal: DeckReadySignal) => void;
}

const modeIndex = new Map(DITHER_MODES.map((mode, index) => [mode.id, index]));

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

const createProgram = (gl: WebGL2RenderingContext) => {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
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
  private blitProgram: WebGLProgram;
  private textureA: WebGLTexture;
  private textureB: WebGLTexture;
  private overlayTexture: WebGLTexture;
  private classicTexture: WebGLTexture;
  private classicInputTexture: WebGLTexture;
  private classicFramebuffer: WebGLFramebuffer;
  private classicFramebufferSize: [number, number] = [0, 0];
  private geometryBuffer: WebGLBuffer | null = null;
  private classicWorker: ClassicWorkerClient | null = null;
  private sourceA: MediaSourceController;
  private sourceB: MediaSourceController;
  private diagnostic = createDiagnosticCanvas();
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
  private qualityScale: number;
  private options: VisualEngineOptions;
  private locations = new Map<string, WebGLUniformLocation | null>();
  private overlayKey = "";
  private overlaySize: [number, number] = [1, 1];
  private overlayGeneration = 0;
  private classicPending = false;
  private classicResultReady = false;
  private nextClassicAt = 0;
  private classicSignature = "";
  private classicRevision = 0;
  private classicJobSerial = 0;
  private activeClassicJob = 0;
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
      desynchronized: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    if (!gl) throw new Error("Glitchr requiere WebGL 2. Actualiza el controlador de tu GPU o WebView2.");
    this.gl = gl;
    this.program = createProgram(gl);
    this.blitProgram = (() => {
      const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fragment = compileShader(gl, gl.FRAGMENT_SHADER, BLIT_FRAGMENT_SHADER);
      const program = gl.createProgram();
      if (!program) throw new Error("No se pudo crear el blit de salida clásica");
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.bindAttribLocation(program, 0, "a_position");
      gl.linkProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "No se pudo enlazar la salida clásica");
      return program;
    })();
    this.textureA = createTexture(gl);
    this.textureB = createTexture(gl);
    this.overlayTexture = createTexture(gl);
    this.classicTexture = createTexture(gl, gl.NEAREST);
    this.classicInputTexture = createTexture(gl, gl.NEAREST);
    const classicFramebuffer = gl.createFramebuffer();
    if (!classicFramebuffer) throw new Error("No se pudo crear el framebuffer Classic");
    this.classicFramebuffer = classicFramebuffer;
    const follower = options.playbackRole === "follower";
    this.sourceA = new MediaSourceController({
      onError: (message) => this.options.onError?.(`Deck A: ${message}`),
      onReady: (item) => this.handleSourceReady("a", item),
      onUnavailable: (item) => this.handleSourceUnavailable("a", item),
      randomizeInitialPosition: !follower,
      allowLiveCapture: !follower,
    });
    this.sourceB = new MediaSourceController({
      onError: (message) => this.options.onError?.(`Deck B: ${message}`),
      onReady: (item) => this.handleSourceReady("b", item),
      onUnavailable: (item) => this.handleSourceUnavailable("b", item),
      randomizeInitialPosition: !follower,
      allowLiveCapture: !follower,
    });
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
  }

  getPlaybackSnapshot(sentAtMs = Date.now()): EnginePlaybackSnapshot {
    return {
      sentAtMs,
      deckA: this.sourceA.playbackState(),
      deckB: this.sourceB.playbackState(),
    };
  }

  applyPlaybackSnapshot(snapshot: EnginePlaybackSnapshot): void {
    this.sourceA.synchronize({ state: snapshot.deckA, sentAtMs: snapshot.sentAtMs });
    this.sourceB.synchronize({ state: snapshot.deckB, sentAtMs: snapshot.sentAtMs });
  }

  private handleSourceReady(deck: "a" | "b", item: MediaItem): void {
    this.invalidateClassic(true);
    this.options.onDeckReady?.({
      deck,
      mediaId: item.id,
      kind: item.kind,
      readyAtMs: Date.now(),
    });
  }

  private handleSourceUnavailable(deck: "a" | "b", item: MediaItem): void {
    this.invalidateClassic(true);
    this.options.onDeckUnavailable?.({
      deck,
      mediaId: item.id,
      kind: item.kind,
      readyAtMs: Date.now(),
    });
  }

  private invalidateClassic(dropResult: boolean): void {
    this.classicRevision += 1;
    this.activeClassicJob = 0;
    this.classicPending = false;
    this.nextClassicAt = 0;
    if (dropResult) this.classicResultReady = false;
    this.classicWorker?.cancel();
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
    const signature = classicInputSignature(snapshot);
    this.snapshot = snapshot;
    if (prior && prior.output.fps !== snapshot.output.fps) this.nextRenderAt = 0;
    if (snapshot.audio.peak && !prior?.audio.peak) this.peakImpulse = 1;
    void this.sourceA.setMedia(snapshot.mediaA, snapshot.deckA);
    void this.sourceB.setMedia(snapshot.mediaB, snapshot.deckB);
    const overlayKey = `${snapshot.overlay.mediaPath}|${snapshot.overlay.singleColor}|${snapshot.overlay.tolerance}`;
    if (overlayKey !== this.overlayKey) {
      this.overlayKey = overlayKey;
      void this.loadOverlay(snapshot.overlay);
    }
    if (signature !== this.classicSignature) {
      const dropResult = !prior
        || prior.visual.classicAlgorithm !== snapshot.visual.classicAlgorithm
        || prior.visual.classicResolution !== snapshot.visual.classicResolution
        || prior.output.width !== snapshot.output.width
        || prior.output.height !== snapshot.output.height
        || prior.mediaA?.id !== snapshot.mediaA?.id
        || prior.mediaB?.id !== snapshot.mediaB?.id;
      this.classicSignature = signature;
      this.invalidateClassic(dropResult);
      if (!snapshot.visual.classicAlgorithm) {
        this.classicWorker?.dispose();
        this.classicWorker = null;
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

  destroy() {
    this.stop();
    this.sourceA.destroy();
    this.sourceB.destroy();
    this.gl.deleteTexture(this.textureA);
    this.gl.deleteTexture(this.textureB);
    this.gl.deleteTexture(this.overlayTexture);
    this.gl.deleteTexture(this.classicTexture);
    this.gl.deleteTexture(this.classicInputTexture);
    this.gl.deleteFramebuffer(this.classicFramebuffer);
    if (this.geometryBuffer) this.gl.deleteBuffer(this.geometryBuffer);
    this.geometryBuffer = null;
    this.gl.deleteProgram(this.program);
    this.gl.deleteProgram(this.blitProgram);
    this.classicWorker?.dispose();
    this.classicWorker = null;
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

    this.resize(state.output);
    const elapsed = (now - this.startedAt) / 1000;
    const frameA = this.sourceA.frame();
    const frameB = this.sourceB.frame();
    if (!frameA && !frameB) drawDiagnosticFrame(this.diagnostic, elapsed);

    const fallback = { element: this.diagnostic as CanvasImageSource, width: this.diagnostic.width, height: this.diagnostic.height, ready: true };
    const uploadA = frameA ?? (!frameB ? fallback : null);
    const uploadB = frameB ?? (!frameA ? fallback : null);
    if (uploadA) this.uploadTexture(this.textureA, 0, uploadA.element);
    if (uploadB) this.uploadTexture(this.textureB, 1, uploadB.element);
    const renderedFrameA = uploadA ?? frameA;
    const renderedFrameB = uploadB ?? frameB;

    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.program);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.setUniforms(state, elapsed, renderedFrameA, renderedFrameB);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (state.visual.classicAlgorithm) {
      this.scheduleClassicFrame(state, now, elapsed, renderedFrameA, renderedFrameB);
      if (this.classicResultReady) this.drawClassicFrame();
    }
    this.peakImpulse *= 0.84;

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
    this.canvas.style.imageRendering = this.snapshot?.visual.classicAlgorithm ? "pixelated" : "auto";
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private classicWorkSize(state: EngineSnapshot): [number, number] {
    const scale = Math.min(
      1,
      state.visual.classicResolution / Math.max(this.canvas.width, this.canvas.height),
    );
    return [
      Math.max(2, Math.round((this.canvas.width * scale) / 2) * 2),
      Math.max(2, Math.round((this.canvas.height * scale) / 2) * 2),
    ];
  }

  private ensureClassicFramebuffer(width: number, height: number): void {
    if (this.classicFramebufferSize[0] === width && this.classicFramebufferSize[1] === height) return;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE4);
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
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, element as TexImageSource);
    } catch (error) {
      this.options.onError?.(`La GPU rechazó un frame: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private setUniforms(
    state: EngineSnapshot,
    elapsed: number,
    frameA: { width: number; height: number } | null,
    frameB: { width: number; height: number } | null,
    resolution: readonly [number, number] = [this.canvas.width, this.canvas.height],
  ) {
    const { visual, overlay, audio } = state;
    this.uniform2f("u_resolution", resolution[0], resolution[1]);
    this.uniform2f("u_sizeA", frameA?.width ?? 1, frameA?.height ?? 1);
    this.uniform2f("u_sizeB", frameB?.width ?? 1, frameB?.height ?? 1);
    this.uniform2f("u_overlaySize", this.overlaySize[0], this.overlaySize[1]);
    this.uniform1f("u_hasA", frameA ? 1 : 0);
    this.uniform1f("u_hasB", frameB ? 1 : 0);
    this.uniform1f("u_hasOverlay", overlay.mediaPath ? 1 : 0);
    this.uniform1f("u_crossfader", state.crossfader);
    this.uniform1f("u_time", elapsed);
    this.uniform1f("u_audio", clamp(audio.level));
    this.uniform1f("u_low", clamp(audio.low));
    this.uniform1f("u_mid", clamp(audio.mid));
    this.uniform1f("u_high", clamp(audio.high));
    this.uniform1f("u_peak", this.peakImpulse);

    this.uniform1i("u_ditherMode", visual.classicAlgorithm ? 0 : (modeIndex.get(visual.ditherMode) ?? 0));
    this.uniform1f("u_threshold", visual.threshold);
    this.uniform1f("u_pixelSize", visual.pixelSize);
    // Invert stays in the same GPU stage for both paths; the CPU engine receives invert=false.
    this.uniform1f("u_invert", visual.invert ? 1 : 0);
    this.uniform1f("u_monochrome", visual.monochrome ? 1 : 0);
    this.uniform1f("u_zoom", visual.zoom);
    this.uniform1f("u_audioZoom", visual.audioZoom);
    this.uniform1f("u_shake", visual.shake);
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
    const colors = palette.colors.slice(0, 16).map(hexToRgb);
    const flat = new Float32Array(16 * 3);
    colors.forEach((color, index) => flat.set(color, index * 3));
    this.uniform1i("u_paletteCount", colors.length);
    const paletteLocation = this.location("u_palette[0]");
    if (paletteLocation) this.gl.uniform3fv(paletteLocation, flat);

    this.uniform1f("u_overlayEnabled", overlay.enabled ? 1 : 0);
    this.uniform1f("u_overlayOpacity", overlay.opacity);
    this.uniform1f("u_overlayScale", overlay.scale);
    this.uniform2f("u_overlayPosition", overlay.x, 1 - overlay.y);
    this.uniform1f("u_overlayNegative", overlay.negative ? 1 : 0);
    this.uniform1f("u_overlayMotion", overlay.audioMotion);
  }

  private scheduleClassicFrame(
    state: EngineSnapshot,
    now: number,
    elapsed: number,
    frameA: { width: number; height: number } | null,
    frameB: { width: number; height: number } | null,
  ) {
    const requested = state.visual.classicAlgorithm;
    if (!requested || this.classicPending) return;
    const classicInterval = 1000 / Math.min(60, Math.max(2, state.visual.classicFps));
    if (this.nextClassicAt && now + 0.1 < this.nextClassicAt) return;
    const definition = CLASSIC_ALGORITHMS.find((item) => item.id === requested);
    if (!definition) return;
    const worker = this.ensureClassicWorker(now);
    if (!worker) return;

    const { gl } = this;
    const [width, height] = this.classicWorkSize(state);
    const raw = new Uint8Array(width * height * 4);
    try {
      this.ensureClassicFramebuffer(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.classicFramebuffer);
      gl.viewport(0, 0, width, height);
      gl.useProgram(this.program);
      this.setUniforms(state, elapsed, frameA, frameB, [width, height]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    } catch (cause) {
      this.options.onError?.(`Classic dither: ${cause instanceof Error ? cause.message : String(cause)}`);
      return;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    const palette = PALETTES.find((item) => item.id === state.visual.paletteId) ?? PALETTES[0];
    const classicPalette = palette.colors.map((color) => {
      const rgb = hexToRgb(color).map((channel) => Math.round(channel * 255));
      return [rgb[0], rgb[1], rgb[2]] as RGB;
    });
    const algorithm = definition.id as ClassicAlgorithmId;
    const revision = this.classicRevision;
    const signature = this.classicSignature;
    const jobId = ++this.classicJobSerial;
    this.activeClassicJob = jobId;
    this.classicPending = true;
    if (!this.nextClassicAt) this.nextClassicAt = now;
    const missedClassicSlots = Math.floor(Math.max(0, now - this.nextClassicAt) / classicInterval);
    this.nextClassicAt += (missedClassicSlots + 1) * classicInterval;
    void worker.process(
      { data: new Uint8ClampedArray(raw.buffer), width, height },
      {
        algorithm,
        threshold: Math.round(state.visual.threshold * 255),
        invert: false,
        serpentine: state.visual.classicSerpentine,
        palette: classicPalette,
        seed: Math.floor(elapsed * Math.max(2, state.visual.classicFps)),
        errorDiffusionStrength: 100,
        customKernel: algorithm === "custom-kernel" ? GLITCHR_CUSTOM_KERNEL : null,
        customKernelDivisor: 48,
        asciiCellSize: Math.max(4, Math.round(state.visual.pixelSize * 2)),
        halftoneCellSize: Math.max(3, Math.round(state.visual.pixelSize * 2)),
      },
      { transferOwnership: true, sourceOrigin: "bottom-left" },
    ).then((result) => {
      if (
        this.activeClassicJob !== jobId
        || this.classicRevision !== revision
        || this.classicSignature !== signature
        || this.snapshot?.visual.classicAlgorithm !== algorithm
        || result.width !== width
        || result.height !== height
      ) return;
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.classicTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, result.width, result.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, result.data);
      this.classicResultReady = true;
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
        this.classicPending = false;
      }
    });
  }

  private drawClassicFrame() {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.blitProgram);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.classicTexture);
    const location = gl.getUniformLocation(this.blitProgram, "u_blitTexture");
    if (location) gl.uniform1i(location, 3);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private async loadOverlay(settings: OverlaySettings) {
    const generation = ++this.overlayGeneration;
    if (!settings.mediaPath) {
      this.overlaySize = [1, 1];
      return;
    }
    try {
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
      this.overlaySize = [canvas.width, canvas.height];
      this.uploadTexture(this.overlayTexture, 2, canvas);
      if (this.snapshot?.visual.classicAlgorithm) this.invalidateClassic(false);
    } catch (error) {
      this.options.onError?.(`No se pudo cargar la máscara PNG: ${error instanceof Error ? error.message : String(error)}`);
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
