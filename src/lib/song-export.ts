import { ALL_FORMATS, CanvasSink, CanvasSource, Input, type WrappedCanvas } from "mediabunny";
import { isOverlayVideo, VisualEngine, type EngineSnapshot } from "@/engine/visual-engine";
import type { SourceFrame } from "@/engine/media-source";
import { recordingVideoBitrate } from "@/hooks/use-canvas-recorder";
import type { useAppStore } from "@/store/use-app-store";
import type { MediaItem, TrackState } from "@/types";
import { audioSlice, createExportAudio, createWebmOutput, decodeSong, localMediaUrl, mediaUrlSource } from "./export-media";
import { pickRandomPlayableMedia, randomBetween, randomSeekTime } from "./media-random";
import { analyzeSong } from "./song-analysis";
import { ExportVideoFallback } from "./export-video-fallback";

type Project = ReturnType<typeof useAppStore.getState>;

class ExportSource {
  private input?: Input;
  private sink?: CanvasSink;
  private iterator?: AsyncGenerator<WrappedCanvas | null, void, unknown>;
  private pending?: WrappedCanvas;
  private first = 0;
  private duration = 0;
  private previousTime = -Infinity;
  private frame?: SourceFrame;
  private fallback?: ExportVideoFallback;
  private videoItem?: MediaItem;
  private loadedItem: MediaItem | undefined;

  constructor(private readonly signal: AbortSignal, private readonly nextVersion: () => number) {}

  async load(item: MediaItem, limit: number) {
    if (this.loadedItem === item) return;
    this.dispose();
    if (item.kind === "image") {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.src = localMediaUrl(item.path);
      await image.decode();
      this.signal.throwIfAborted();
      this.frame = { element: image, width: image.naturalWidth, height: image.naturalHeight, frameVersion: this.nextVersion(), ready: true };
      this.loadedItem = item;
      return;
    }
    this.videoItem = item;
    try {
      this.input = new Input({ source: mediaUrlSource(item.path), formats: ALL_FORMATS });
      const video = await this.input.getPrimaryVideoTrack();
      if (!video || !await video.canDecode()) throw new Error("El decodificador rápido no acepta este video");
      this.first = await video.getFirstTimestamp();
      this.duration = (await video.getDurationFromMetadata() ?? await video.computeDuration()) - this.first;
      if (!Number.isFinite(this.duration) || this.duration <= 0) throw new Error("Duración inválida");
      const width = await video.getDisplayWidth();
      const height = await video.getDisplayHeight();
      const size = Math.min(1, limit / Math.max(width, height));
      this.sink = new CanvasSink(video, { alpha: true, width: Math.max(1, Math.round(width * size)), poolSize: 3 });
    } catch (error) {
      await this.usePlaybackDecoder(item, error);
    }
    this.signal.throwIfAborted();
    this.loadedItem = item;
  }

  get length() { return this.duration; }

  async at(time: number, loop: boolean) {
    this.signal.throwIfAborted();
    if (this.fallback) return this.readPlaybackFrame(time, loop);
    if (!this.sink) return this.frame;
    try {
      return await this.readDecodedFrame(time, loop);
    } catch (error) {
      if (!this.videoItem) throw error;
      await this.usePlaybackDecoder(this.videoItem, error);
      this.loadedItem = this.videoItem;
      return this.readPlaybackFrame(time, loop);
    }
  }

  private async readDecodedFrame(time: number, loop: boolean) {
    if (!this.sink) return this.frame;
    const position = this.first + (loop ? Math.max(0, time) % this.duration : Math.min(Math.max(0, time), this.duration - 0.000001));
    if (Math.abs(position - this.previousTime) < 0.00001 && this.frame) return this.frame;
    if (!this.iterator || position < this.previousTime || position - this.previousTime > 0.5) {
      await this.iterator?.return();
      this.iterator = this.sink.canvases(position);
      this.pending = undefined;
    }
    this.previousTime = position;
    while (true) {
      this.pending ??= (await this.iterator.next()).value ?? undefined;
      const result = this.pending;
      if (!result || result.timestamp > position + 0.000001) break;
      this.pending = undefined;
      const canvas = result.canvas;
      this.frame = { element: canvas, width: canvas.width, height: canvas.height, frameVersion: this.nextVersion(), ready: true };
    }
    return this.frame;
  }

  private async usePlaybackDecoder(item: MediaItem, decoderError: unknown) {
    this.signal.throwIfAborted();
    this.dispose();
    const fallback = new ExportVideoFallback(this.signal);
    this.fallback = fallback;
    try {
      await fallback.load(item.path);
      this.duration = fallback.duration;
    } catch (error) {
      this.signal.throwIfAborted();
      throw new Error(`No se pudo abrir «${item.name}» en el exportador ni en el reproductor. ${error instanceof Error ? error.message : String(error)}`,
        { cause: decoderError });
    }
  }

  private async readPlaybackFrame(time: number, loop: boolean) {
    const fallback = this.fallback!;
    const position = loop ? Math.max(0, time) % this.duration : Math.max(0, time);
    const changed = await fallback.seek(position);
    const video = fallback.video;
    if (changed || !this.frame) {
      this.frame = { element: video, width: video.videoWidth, height: video.videoHeight, frameVersion: this.nextVersion(), ready: true };
    }
    return this.frame;
  }

  dispose() {
    this.fallback?.dispose();
    this.fallback = undefined;
    this.input?.dispose();
    void this.iterator?.return().catch(() => undefined);
    this.input = undefined;
    this.iterator = undefined;
    this.pending = undefined;
    this.sink = undefined;
    this.frame = undefined;
    this.duration = 0;
    this.first = 0;
    this.previousTime = -Infinity;
    this.loadedItem = undefined;
  }
}

interface ExportTrack {
  track: TrackState;
  items: MediaItem[];
  source: ExportSource;
  spare: ExportSource;
  current: MediaItem;
  startedAt: number;
  offset: number;
  nextCut: number;
  ready: boolean;
}

export async function processSong(
  project: Project, path: string, destination: string | null, filename: string,
  signal: AbortSignal, progress: (value: number) => void,
) {
  const song = await decodeSong(path, signal);
  signal.throwIfAborted();
  const { output, audio, overlay } = project;
  const fps = output.fps;
  const duration = song.duration;
  const total = Math.ceil(duration * fps);
  const cutDelay = () => randomBetween(audio.cutMinSeconds, audio.cutMaxSeconds);
  const mediaById = new Map(project.media.map(item => [item.id, item]));
  const analyzer = analyzeSong(song, fps, audio, signal);
  const sourceLimit = Math.max(output.width, output.height);
  let version = 0;
  const sources: ExportSource[] = [];
  const skipped = new Map<string, { name: string; reason: string }>();
  const skip = (item: MediaItem, error: unknown) => {
    signal.throwIfAborted();
    skipped.set(item.id, { name: item.name, reason: error instanceof Error ? error.message : String(error) });
  };
  const addSource = () => {
    const source = new ExportSource(signal, () => ++version);
    sources.push(source);
    return source;
  };
  const tracks: ExportTrack[] = project.tracks.flatMap(track => {
    const items = track.mediaIds.flatMap(id => mediaById.get(id) ?? []).filter(item => item.kind === "image" || item.kind === "video");
    const current = items.find(item => item.id === track.deck.mediaId) ?? pickRandomPlayableMedia(items, null);
    return current ? [{ track, items, current, source: addSource(), spare: addSource(), startedAt: 0, offset: 0, nextCut: cutDelay(), ready: false }] : [];
  });
  if (!tracks.length && !(overlay.enabled && overlay.mediaPath)) throw new Error("Carga video o imágenes en una pista antes de procesar");

  const canvas = document.createElement("canvas");
  let engine: VisualEngine | undefined;
  let target: Awaited<ReturnType<typeof createWebmOutput>> | undefined;
  const abort = () => { sources.forEach(source => source.dispose()); };
  signal.addEventListener("abort", abort, { once: true });
  const errors: string[] = [];
  const prepareTrack = async (entry: ExportTrack, time: number, preferred?: MediaItem): Promise<SourceFrame | undefined> => {
    const candidates = entry.items.filter(item => !skipped.has(item.id));
    let candidate = preferred && !skipped.has(preferred.id) ? preferred
      : pickRandomPlayableMedia(candidates, entry.current.id);
    while (candidate) {
      try {
        const source = entry.ready && candidate === entry.current ? entry.source : entry.spare;
        await source.load(candidate, sourceLimit);
        const offset = entry.track.deck.playing ? randomSeekTime(source.length) ?? 0 : 0;
        const frame = await source.at(offset, entry.track.deck.playbackMode === "loop");
        if (!frame) throw new Error("El archivo no entregó un fotograma");
        if (source === entry.spare) [entry.source, entry.spare] = [entry.spare, entry.source];
        entry.current = candidate;
        entry.offset = offset;
        entry.startedAt = time;
        entry.ready = true;
        return frame;
      } catch (error) {
        if (entry.ready && candidate === entry.current) {
          entry.source.dispose();
          entry.ready = false;
        } else {
          entry.spare.dispose();
        }
        skip(candidate, error);
        const index = candidates.findIndex(item => item.id === candidate?.id);
        if (index >= 0) candidates.splice(index, 1);
        candidate = pickRandomPlayableMedia(candidates.filter(item => !skipped.has(item.id)), entry.current.id);
      }
    }
  };
  try {
    engine = new VisualEngine(canvas, { preserveDrawingBuffer: true, desynchronized: false, onError: message => errors.push(message) });
    await Promise.all(tracks.map(track => prepareTrack(track, 0, track.current)));
    let front = overlay.enabled && overlay.mediaPath ? addSource() : null;
    const overlayItem: MediaItem | null = overlay.mediaPath ? {
      id: "overlay", name: `Capa global · ${overlay.mediaPath.split(/[\\/]/).pop()}`,
      path: overlay.mediaPath, kind: isOverlayVideo(overlay.mediaPath) ? "video" : "image",
    } : null;
    if (front && overlayItem) {
      try {
        await front.load(overlayItem, sourceLimit);
        if (!await front.at(0, true)) throw new Error("La capa no entregó un fotograma");
      } catch (error) {
        skip(overlayItem, error);
        front.dispose();
        front = null;
      }
    }
    const activeTracks = tracks.filter(track => track.ready);
    const requireMedia = () => {
      if (activeTracks.length || front) return;
      const first = skipped.values().next().value;
      throw new Error(first
        ? `Ningún clip utilizable. «${first.name}»: ${first.reason}`
        : "Carga video o imágenes en una pista antes de procesar");
    };
    requireMedia();
    const snapshot: EngineSnapshot = {
      tracks: [], mediaById, mediaA: null, mediaB: null, deckA: project.deckA, deckB: project.deckB,
      crossfader: project.crossfader, visual: project.visual, overlay, chaos: project.chaos,
      audio: project.audioMeter, output, subtitleSettings: project.subtitleSettings,
      subtitleClock: { playing: false, time: 0, updatedAtMs: 0 },
    };
    target = await createWebmOutput(destination);
    const encodingConfig = {
      codec: "vp8", bitrate: recordingVideoBitrate(output.recordingQuality, output.width, output.height, fps),
      latencyMode: "quality",
    } as const;
    const soundtrack = createExportAudio();
    let picture: CanvasSource | undefined;
    let copyFrame: (() => void) | undefined;
    let audioOffset = 0;
    let lastProgress = 0;
    for (let frame = 0; frame < total; frame++) {
      signal.throwIfAborted();
      const time = frame / fps;
      const meter = analyzer(frame);
      const frames = new Map<string, SourceFrame>();
      await Promise.all(activeTracks.map(async entry => {
        const deck = entry.track.deck;
        const timedCut = time >= entry.nextCut && audio.autoCut;
        const peakCut = meter.peak && audio.cutOnPeak;
        if (deck.playing && audio.enabled && (timedCut || peakCut)) {
          const cutFrame = await prepareTrack(entry, time);
          entry.nextCut = time + cutDelay();
          if (cutFrame) {
            frames.set(entry.track.id, cutFrame);
            return;
          }
        }
        const position = entry.offset + (deck.playing ? (time - entry.startedAt) * deck.speed : 0);
        try {
          const decoded = await entry.source.at(position, deck.playbackMode === "loop");
          if (!decoded) throw new Error("El archivo dejó de entregar fotogramas");
          frames.set(entry.track.id, decoded);
        } catch (error) {
          skip(entry.current, error);
          entry.source.dispose();
          const replacement = await prepareTrack(entry, time);
          if (replacement) frames.set(entry.track.id, replacement);
        }
      }));
      for (let i = activeTracks.length - 1; i >= 0; i--) {
        if (!frames.has(activeTracks[i].track.id)) activeTracks.splice(i, 1);
      }
      snapshot.audio = meter;
      snapshot.tracks = activeTracks.map(entry => ({ ...entry.track, deck: { ...entry.track.deck, mediaId: entry.current.id } }));
      snapshot.subtitleClock.time = time;
      let overlayFrame: SourceFrame | undefined;
      try {
        overlayFrame = await front?.at(overlay.playing ? time * overlay.speed : 0, true);
      } catch (error) {
        if (overlayItem) skip(overlayItem, error);
        front?.dispose();
        front = null;
      }
      requireMedia();
      await engine.renderOfflineFrame(snapshot, time, frames, overlayFrame);
      if (errors.length) throw new Error(errors[0]);
      if (!picture) {
        let encoderCanvas = canvas;
        try {
          // Some WebView/GPU combinations cannot snapshot a WebGL canvas directly.
          new VideoFrame(canvas, { timestamp: 0 }).close();
        } catch {
          encoderCanvas = document.createElement("canvas");
          encoderCanvas.width = canvas.width;
          encoderCanvas.height = canvas.height;
          const context = encoderCanvas.getContext("2d", { alpha: false });
          if (!context) throw new Error("No se pudo preparar el canvas de exportación");
          copyFrame = () => context.drawImage(canvas, 0, 0);
        }
        picture = new CanvasSource(encoderCanvas, encodingConfig);
        target.output.addVideoTrack(picture, { frameRate: fps });
        target.output.addAudioTrack(soundtrack);
        await target.output.start();
      }
      copyFrame?.();
      await picture.add(time, Math.min(1 / fps, duration - time));
      if (audioOffset < song.length && audioOffset / song.sampleRate <= time) {
        const samples = Math.min(song.length - audioOffset, Math.floor(song.sampleRate / 2));
        await soundtrack.add(audioSlice(song, audioOffset, samples));
        audioOffset += samples;
      }
      if (performance.now() - lastProgress >= 100) {
        lastProgress = performance.now();
        progress((frame + 1) / total);
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      }
    }
    picture?.close();
    soundtrack.close();
    signal.throwIfAborted();
    await target.save(filename);
    progress(1);
    return Array.from(skipped.values());
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
    engine?.destroy();
    await target?.dispose();
  }
}
