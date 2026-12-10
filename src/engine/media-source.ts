import { convertFileSrc } from "@tauri-apps/api/core";
import { randomSeekTime } from "@/lib/media-random";
import { isTauri } from "@/lib/utils";
import type { DeckState, MediaItem } from "@/types";

export interface SourceFrame {
  element: CanvasImageSource;
  width: number;
  height: number;
  frameVersion: number;
  ready: boolean;
}

export interface MediaPlaybackState {
  mediaId: string | null;
  kind: MediaItem["kind"] | null;
  ready: boolean;
  currentTime: number;
  duration: number | null;
  playing: boolean;
  playbackRate: number;
  loop: boolean;
}

export interface MediaPlaybackSync {
  state: MediaPlaybackState;
  sentAtMs: number;
}

interface MediaSourceControllerOptions {
  onError?: (message: string) => void;
  onReady?: (item: MediaItem) => void;
  onUnavailable?: (item: MediaItem) => void;
  randomizeInitialPosition?: boolean;
  allowLiveCapture?: boolean;
}

const localUrl = (path: string) => {
  if (/^(blob:|data:|https?:|asset:|tauri:)/i.test(path)) return path;
  return isTauri() ? convertFileSrc(path) : path;
};

export class MediaSourceController {
  private item: MediaItem | null = null;
  private video: HTMLVideoElement | null = null;
  private image: HTMLImageElement | null = null;
  private stream: MediaStream | null = null;
  private ready = false;
  private width = 1;
  private height = 1;
  private frameVersion = 0;
  private lastPresentedMediaTime: number | null = null;
  private advancingFrames = 0;
  private readyNotified = false;
  private parkedWithFrame = false;
  private frameCallbackId: number | null = null;
  private generation = 0;
  private pendingSync: MediaPlaybackSync | null = null;
  private options: MediaSourceControllerOptions;

  constructor(options: MediaSourceControllerOptions = {}) {
    this.options = options;
  }

  async setMedia(item: MediaItem | null, deck: DeckState) {
    if (this.item?.id === item?.id) {
      this.updatePlayback(deck);
      return;
    }
    const generation = ++this.generation;
    this.destroySource();
    this.item = item;
    if (!item) return;

    try {
      if (item.kind === "camera" || item.kind === "screen") {
        if (this.options.allowLiveCapture === false) {
          this.options.onError?.(
            `${item.name}: la ventana Output no puede reutilizar una captura de ${item.kind === "camera" ? "c\u00e1mara" : "pantalla"} de otra WebView. Usa el preview principal o selecciona un clip para la salida separada.`,
          );
          return;
        }
        const stream = item.kind === "camera"
          ? await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }, audio: false })
          : await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 } }, audio: false });
        if (generation !== this.generation) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        this.stream = stream;
        await this.attachVideo(undefined, deck, stream, generation);
      } else if (item.kind === "video") {
        await this.attachVideo(localUrl(item.path), deck, undefined, generation);
      } else {
        await this.attachImage(localUrl(item.path), generation);
      }
    } catch (error) {
      if (generation !== this.generation) return;
      this.destroySource();
      const message = error instanceof Error ? error.message : String(error);
      this.options.onError?.(`No se pudo abrir ${item.name}: ${message}`);
    }
  }

  private async attachVideo(src: string | undefined, deck: DeckState, stream: MediaStream | undefined, generation: number) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    // Tauri's asset protocol is a separate origin from the app WebView. Set
    // CORS mode before assigning src so WebGL can safely upload decoded frames
    // with texImage2D instead of treating the media as tainted.
    if (!stream) video.crossOrigin = "anonymous";
    video.loop = deck.playbackMode === "loop";
    video.preload = "auto";
    video.playbackRate = deck.speed;
    if (stream) video.srcObject = stream;
    else if (src) video.src = src;
    this.video = video;
    this.ready = false;
    this.parkedWithFrame = false;

    // Metadata supplies duration and dimensions. Waiting for loadeddata here
    // decodes the initial frame before a random seek, which is wasted work for
    // long or high-resolution clips. Frame readiness is handled below by the
    // presentation callbacks once the seek target is decoded.
    const hasMetadata = await this.waitForMetadata(video);
    if (!hasMetadata) throw new Error(video.error?.message || "codec no compatible");

    if (generation !== this.generation) {
      video.pause();
      video.srcObject = null;
      video.removeAttribute("src");
      video.load();
      return;
    }

    if (!stream && this.options.randomizeInitialPosition !== false) {
      const initialPosition = randomSeekTime(video.duration);
      if (initialPosition !== null) {
        // Start seeking as soon as duration is known, but do not serialize
        // decoder setup and playback behind seeked. The frame callbacks below
        // only expose the source after the target is actually presented.
        try {
          video.currentTime = initialPosition;
        } catch {
          // Some streams reject seeks before their first frame is available.
        }
      }
    }

    this.video = video;
    this.width = video.videoWidth || 1920;
    this.height = video.videoHeight || 1080;
    this.ready = false;
    this.readyNotified = false;
    this.lastPresentedMediaTime = null;
    this.advancingFrames = 0;
    const markUnavailable = () => {
      if (generation !== this.generation || this.video !== video || !this.item || !this.ready) return;
      this.ready = false;
      this.readyNotified = false;
      this.lastPresentedMediaTime = null;
      this.advancingFrames = 0;
      this.options.onUnavailable?.(this.item);
    };
    for (const type of ["waiting", "stalled", "emptied", "error", "ended"]) video.addEventListener(type, markUnavailable);
    video.addEventListener("seeking", markUnavailable);
    if (typeof video.requestVideoFrameCallback === "function") {
      this.requestPresentedFrame(video, generation);
    } else {
      // Older WebViews do not expose requestVideoFrameCallback. Use media-time
      // changes as a conservative fallback; seek events alone never mark a
      // video ready on this path.
      const checkFallbackFrame = () => this.acceptFallbackFrame(video, generation);
      for (const type of ["loadeddata", "timeupdate", "playing", "seeked"]) {
        video.addEventListener(type, checkFallbackFrame);
      }
    }
    if (deck.playing) await video.play().catch(() => undefined);
    else video.pause();
    this.applyPendingSync();
    if (typeof video.requestVideoFrameCallback !== "function") this.acceptFallbackFrame(video, generation);
  }

  private async attachImage(src: string, generation: number) {
    const image = new Image();
    // Keep local asset-protocol images readable by WebGL/canvas as well.
    image.crossOrigin = "anonymous";
    image.decoding = "async";
    image.src = src;
    await image.decode();
    if (generation !== this.generation) return;
    this.image = image;
    this.width = image.naturalWidth || 1;
    this.height = image.naturalHeight || 1;
    this.ready = true;
    this.frameVersion += 1;
    if (this.item) this.options.onReady?.(this.item);
  }

  updatePlayback(deck: DeckState) {
    if (!this.video) return;
    const loop = deck.playbackMode === "loop";
    const playbackRate = Math.min(4, Math.max(0.1, deck.speed));
    if (this.video.loop !== loop) this.video.loop = loop;
    if (this.video.playbackRate !== playbackRate) this.video.playbackRate = playbackRate;
    if (deck.playing) {
      if (this.video.paused) {
        if (!this.parkedWithFrame) {
          this.readyNotified = false;
          this.lastPresentedMediaTime = null;
          this.advancingFrames = 0;
        }
        this.parkedWithFrame = false;
        void this.video.play().catch(() => undefined);
      }
    } else {
      if (!this.video.paused) {
        this.video.pause();
        if (this.readyNotified && this.item) this.options.onUnavailable?.(this.item);
        this.readyNotified = false;
        this.lastPresentedMediaTime = null;
        this.advancingFrames = 0;
      }
    }
  }

  /** Pause a prepared decoder while retaining its decoded frame for adoption. */
  parkPreparedFrame(): void {
    if (!this.video || !this.ready) return;
    this.video.pause();
    this.parkedWithFrame = true;
  }

  async seekRandom(): Promise<boolean> {
    const video = this.video;
    if (!video) return false;
    const position = randomSeekTime(video.duration);
    if (position === null) return false;

    const item = this.item;
    if (this.ready && item) this.options.onUnavailable?.(item);
    this.ready = false;
    this.readyNotified = false;
    this.lastPresentedMediaTime = null;
    this.advancingFrames = 0;
    const seeked = await this.seekAndWait(video, position);
    if (video !== this.video || !this.item) return false;

    return seeked;
  }

  videoElement(): HTMLVideoElement | null {
    return this.video;
  }

  playbackState(): MediaPlaybackState {
    const video = this.video;
    const duration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
    return {
      mediaId: this.item?.id ?? null,
      kind: this.item?.kind ?? null,
      ready: this.ready,
      currentTime: video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration,
      playing: Boolean(video && !video.paused && !video.ended),
      playbackRate: video && Number.isFinite(video.playbackRate) ? video.playbackRate : 1,
      loop: video?.loop ?? false,
    };
  }

  synchronize(sync: MediaPlaybackSync): void {
    this.pendingSync = sync;
    this.applyPendingSync();
  }

  frame(): SourceFrame | null {
    const element = this.video ?? this.image;
    if (!element || !this.ready) return null;
    if (this.video && this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
    return { element, width: this.width, height: this.height, frameVersion: this.frameVersion, ready: true };
  }

  destroy() {
    this.generation += 1;
    this.destroySource();
    this.item = null;
    this.pendingSync = null;
  }

  private destroySource() {
    this.ready = false;
    this.parkedWithFrame = false;
    if (this.video) {
      if (this.frameCallbackId !== null && typeof this.video.cancelVideoFrameCallback === "function") {
        this.video.cancelVideoFrameCallback(this.frameCallbackId);
      }
      this.video.pause();
      this.video.srcObject = null;
      this.video.removeAttribute("src");
      this.video.load();
    }
    this.stream?.getTracks().forEach((track) => track.stop());
    this.video = null;
    this.image = null;
    this.stream = null;
    this.frameCallbackId = null;
    this.lastPresentedMediaTime = null;
    this.advancingFrames = 0;
    this.readyNotified = false;
  }

  private requestPresentedFrame(video: HTMLVideoElement, generation: number): void {
    this.frameCallbackId = video.requestVideoFrameCallback((_now, metadata) => {
      this.frameCallbackId = null;
      if (generation !== this.generation || this.video !== video) return;
      if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        const mediaTime = Number.isFinite(metadata.mediaTime) ? metadata.mediaTime : video.currentTime;
        this.width = video.videoWidth || this.width;
        this.height = video.videoHeight || this.height;
        if (this.lastPresentedMediaTime !== null && mediaTime > this.lastPresentedMediaTime + 0.001) {
          this.advancingFrames += 1;
        } else if (this.lastPresentedMediaTime === null) {
          this.advancingFrames = 0;
        }
        this.lastPresentedMediaTime = mediaTime;
        this.frameVersion += 1;
        this.ready = true;
        this.applyPendingSync();
        this.notifyReadyIfAdvancing(video);
      }
      this.requestPresentedFrame(video, generation);
    });
  }

  private acceptFallbackFrame(video: HTMLVideoElement, generation: number): void {
    if (
      generation !== this.generation
      || this.video !== video
      || video.seeking
      || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      || !Number.isFinite(video.currentTime)
    ) return;
    if (this.lastPresentedMediaTime !== null && video.currentTime > this.lastPresentedMediaTime + 0.001) {
      this.advancingFrames += 1;
    } else if (this.lastPresentedMediaTime === null) {
      this.advancingFrames = 0;
    } else {
      return;
    }
    this.lastPresentedMediaTime = video.currentTime;
    this.frameVersion += 1;
    this.ready = true;
    this.applyPendingSync();
    this.notifyReadyIfAdvancing(video);
  }

  private notifyReadyIfAdvancing(video: HTMLVideoElement): void {
    if (this.readyNotified || !this.item || !this.ready || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    // Static frames remain renderable while paused, but auto-cuts only receive
    // readiness after the decoder has presented two advancing video frames.
    if (!video.paused && this.advancingFrames > 0) {
      this.readyNotified = true;
      this.options.onReady?.(this.item);
    }
  }

  private applyPendingSync(): void {
    const sync = this.pendingSync;
    const video = this.video;
    if (!sync || !sync.state.ready || !video || !this.ready || sync.state.mediaId !== this.item?.id) return;

    const rate = Math.min(4, Math.max(0.1, sync.state.playbackRate));
    const transportDelay = sync.state.playing
      ? Math.min(1, Math.max(0, (Date.now() - sync.sentAtMs) / 1000)) * rate
      : 0;
    let targetTime = Math.max(0, sync.state.currentTime + transportDelay);
    const duration = Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : sync.state.duration;
    if (duration && sync.state.loop) targetTime %= duration;
    else if (duration) targetTime = Math.min(targetTime, Math.max(0, duration - 0.01));

    const tolerance = sync.state.playing ? 0.18 : 0.025;
    if (Number.isFinite(targetTime) && Math.abs(video.currentTime - targetTime) > tolerance) {
      const item = this.item;
      const wasReady = this.ready;
      this.ready = false;
      this.readyNotified = false;
      this.lastPresentedMediaTime = null;
      this.advancingFrames = 0;
      if (wasReady && item) this.options.onUnavailable?.(item);
      try {
        video.currentTime = targetTime;
      } catch {
        // Metadata can briefly be unavailable while a newly broadcast source is attaching.
        this.ready = wasReady;
        if (wasReady && item) this.options.onReady?.(item);
      }
    }
    video.loop = sync.state.loop;
    video.playbackRate = rate;
    if (sync.state.playing) void video.play().catch(() => undefined);
    else video.pause();
    this.pendingSync = null;
  }

  private seekAndWait(video: HTMLVideoElement, time: number): Promise<boolean> {
    if (!Number.isFinite(time)) return Promise.resolve(false);
    if (Math.abs(video.currentTime - time) < 0.01 && !video.seeking) return Promise.resolve(true);
    return new Promise((resolve) => {
      let timer = 0;
      const isAtPosition = () =>
        !video.seeking
        && Math.abs(video.currentTime - time) < 0.1;
      const cleanup = () => {
        window.clearTimeout(timer);
        video.removeEventListener("seeked", check);
        video.removeEventListener("timeupdate", check);
        video.removeEventListener("error", fail);
        video.removeEventListener("emptied", fail);
      };
      const finish = (success: boolean) => {
        cleanup();
        resolve(success);
      };
      const check = () => {
        if (isAtPosition()) finish(true);
      };
      const fail = () => finish(false);
      // The caller only needs the decoder positioned at the target. Waiting
      // for HAVE_CURRENT_DATA serializes source adoption behind frame decode;
      // actual frame readiness remains gated by requestVideoFrameCallback.
      for (const type of ["seeked", "timeupdate"]) video.addEventListener(type, check);
      video.addEventListener("error", fail, { once: true });
      video.addEventListener("emptied", fail, { once: true });
      timer = window.setTimeout(() => finish(isAtPosition()), 12_000);
      try {
        video.currentTime = time;
        check();
      } catch {
        finish(false);
      }
    });
  }

  private waitForMetadata(video: HTMLVideoElement): Promise<boolean> {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve(true);
    return new Promise((resolve) => {
      const cleanup = () => {
        video.removeEventListener("loadedmetadata", ready);
        video.removeEventListener("error", fail);
        video.removeEventListener("emptied", fail);
      };
      const finish = (result: boolean) => {
        cleanup();
        resolve(result);
      };
      const ready = () => {
        if (video.readyState >= HTMLMediaElement.HAVE_METADATA) finish(true);
      };
      const fail = () => finish(false);
      video.addEventListener("loadedmetadata", ready);
      video.addEventListener("error", fail, { once: true });
      video.addEventListener("emptied", fail, { once: true });
      // Metadata may have arrived between the initial check and listener setup.
      ready();
    });
  }
}

export const createDiagnosticCanvas = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  return canvas;
};

export function drawDiagnosticFrame(canvas: HTMLCanvasElement, time: number) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  context.fillStyle = "#080808";
  context.fillRect(0, 0, width, height);

  const grid = 48;
  context.strokeStyle = "rgba(255,255,255,.055)";
  context.lineWidth = 1;
  for (let x = 0; x <= width; x += grid) {
    context.beginPath(); context.moveTo(x, 0); context.lineTo(x, height); context.stroke();
  }
  for (let y = 0; y <= height; y += grid) {
    context.beginPath(); context.moveTo(0, y); context.lineTo(width, y); context.stroke();
  }

  const sweep = (time * 90) % (height + 120) - 60;
  const gradient = context.createLinearGradient(0, sweep - 90, 0, sweep + 90);
  gradient.addColorStop(0, "rgba(255,255,255,0)");
  gradient.addColorStop(0.5, "rgba(255,255,255,.07)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, sweep - 90, width, 180);

  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = "#efefef";
  context.font = "700 88px Arial, sans-serif";
  context.letterSpacing = "18px";
  context.fillText("GLITCHR", width / 2, height / 2 - 22);
  context.font = "500 15px Arial, sans-serif";
  context.letterSpacing = "8px";
  context.fillStyle = "rgba(255,255,255,.48)";
  context.fillText("LIVE VISUAL ENGINE  /  LOAD SIGNAL", width / 2, height / 2 + 55);

  context.strokeStyle = "rgba(255,255,255,.25)";
  context.strokeRect(74, 58, width - 148, height - 116);
  const corner = 22;
  context.fillStyle = "#f5f5f5";
  for (const [x, y] of [[74, 58], [width - 74, 58], [74, height - 58], [width - 74, height - 58]]) {
    context.fillRect(x - corner / 2, y - 1, corner, 2);
    context.fillRect(x - 1, y - corner / 2, 2, corner);
  }
}
