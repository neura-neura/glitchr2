import { localMediaUrl } from "./export-media";

function waitForVideo(
  video: HTMLVideoElement,
  events: string[],
  ready: () => boolean,
  signal: AbortSignal,
  start: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      clearTimeout(timeout);
      events.forEach(event => video.removeEventListener(event, check));
      video.removeEventListener("error", check);
      signal.removeEventListener("abort", abort);
      if (error === undefined) resolve();
      else reject(error);
    };
    const check = () => {
      if (video.error) finish(new Error(video.error.message || "El reproductor no pudo abrir el video"));
      else if (ready()) finish();
    };
    const abort = () => finish(signal.reason);
    const timeout = setTimeout(() => finish(new Error("El reproductor tardó demasiado en entregar un fotograma")), 15_000);
    events.forEach(event => video.addEventListener(event, check));
    video.addEventListener("error", check);
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      start();
      check();
    } catch (error) {
      finish(error);
    }
  });
}

export function playableVideoEnd(video: Pick<HTMLVideoElement, "duration" | "seekable" | "buffered">) {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
  for (const ranges of [video.seekable, video.buffered]) {
    if (!ranges.length) continue;
    const end = ranges.end(ranges.length - 1);
    if (Number.isFinite(end) && end > 0) return end;
  }
  return 0;
}

/** Uses the same HTML video decoder as the live preview, on the export clock. */
export class ExportVideoFallback {
  readonly video = document.createElement("video");
  duration = 0;
  private lastPosition = Number.NaN;

  constructor(private readonly signal: AbortSignal) {
    this.video.crossOrigin = "anonymous";
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.preload = "auto";
  }

  async load(path: string) {
    const { video } = this;
    await waitForVideo(video, ["loadeddata", "canplay"], () => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
      this.signal, () => { video.src = localMediaUrl(path); });
    if (!video.videoWidth || !video.videoHeight) throw new Error("El archivo no contiene una pista de imagen que se pueda reproducir");
    this.duration = playableVideoEnd(video);
    if (this.duration === 0) {
      // Some local recordings expose Infinity until the decoder seeks to the end.
      await waitForVideo(video, ["durationchange", "seeked", "progress"], () => playableVideoEnd(video) > 0,
        this.signal, () => { video.currentTime = 1e10; });
      this.duration = playableVideoEnd(video);
      await this.seek(0);
    }
  }

  async seek(seconds: number) {
    const { video } = this;
    const position = Math.min(seconds, Math.max(0, this.duration - 0.001));
    if (position === this.lastPosition) return false;
    if (Math.abs(video.currentTime - position) > 0.00001 || video.seeking) {
      await waitForVideo(video, ["seeked", "loadeddata", "canplay"],
        () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        this.signal, () => { video.currentTime = position; });
    }
    this.lastPosition = position;
    return true;
  }

  dispose() {
    this.video.removeAttribute("src");
    this.video.load();
  }
}
