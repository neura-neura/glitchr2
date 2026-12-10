import { useCallback, useEffect, useRef, useState } from "react";
import { startRecorderAudio, type ActiveRecorderAudio } from "@/lib/recorder-audio";
import { recordingAudioSource } from "@/lib/recording-audio-source";
import {
  createRecordingSink,
  exportRecordingRecovery,
  listRecordingRecoveries,
  type RecordingRecovery,
  type RecordingSink,
} from "@/lib/recording-sink";
import { useAppStore } from "@/store/use-app-store";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type RecordingQuality = "draft" | "standard" | "high";

export interface CanvasRecordingOptions {
  quality?: RecordingQuality;
  systemAudio?: boolean;
  videoAudio?: boolean;
}

interface StopWaiter {
  instance: MediaRecorder;
  resolve: () => void;
}

interface RecordingSession {
  recorder: MediaRecorder;
  audio: ActiveRecorderAudio | null;
  sink: RecordingSink;
  suggestedName: string;
  stopFrameScheduler: (() => void) | null;
  failureReason: string | null;
  preserveUnexpected: (reason: string) => Promise<RecordingRecovery | null>;
  failureTimer: number | null;
  preservePromise: Promise<RecordingRecovery | null> | null;
  startedAt: number;
}

const qualityBitsPerPixelFrame: Record<RecordingQuality, number> = {
  draft: 0.055,
  standard: 0.12,
  high: 0.22,
};

export function recordingVideoBitrate(quality: RecordingQuality, width: number, height: number, fps: number) {
  const pixelsPerSecond = Math.max(1, width) * Math.max(1, height) * Math.max(1, fps);
  return Math.round(Math.min(60_000_000, Math.max(2_000_000, pixelsPerSecond * qualityBitsPerPixelFrame[quality])));
}

export async function waitForCanvasResolution(canvas: HTMLCanvasElement, width: number, height: number, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (canvas.width !== width || canvas.height !== height) {
    if (Date.now() >= deadline) {
      throw new Error(`El canvas sigue en ${canvas.width}×${canvas.height}; se esperaba ${width}×${height}`);
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
  }
}

// VP8 has lower encode cost and is a safer default for long-running sessions.
const bestMimeType = () => [
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp9",
].find((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));

const recorderError = (cause: unknown) => cause instanceof Error ? cause : new Error(String(cause));
const recordingFilename = () => `glitchr-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;

export function startCanvasFrameScheduler(track: Pick<CanvasCaptureMediaStreamTrack, "requestFrame">, fps: number) {
  const framePeriodMs = 1_000 / Math.min(240, Math.max(1, fps));
  let stopped = false;
  let nextFrameAt = performance.now();
  let timer: number | null = null;

  const request = () => {
    if (stopped) return;
    const now = performance.now();
    track.requestFrame();
    nextFrameAt += framePeriodMs;
    // Skip missed slots after a delayed callback. Never issue a catch-up burst.
    if (nextFrameAt <= now) nextFrameAt = now + framePeriodMs;
    timer = window.setTimeout(request, Math.max(0, nextFrameAt - performance.now()));
  };

  request();
  return () => {
    stopped = true;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
}

function captureCanvasStream(canvas: HTMLCanvasElement, fps: number) {
  try {
    const manualStream = canvas.captureStream(0);
    const track = manualStream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
    if (track && typeof track.requestFrame === "function") {
      return { stream: manualStream, track };
    }
    manualStream.getTracks().forEach((streamTrack) => streamTrack.stop());
  } catch {
    // Older webviews can reject captureStream(0); use their native frame clock below.
  }
  return { stream: canvas.captureStream(fps), track: null };
}

export function useCanvasRecorder(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  renderedTrack?: React.RefObject<CanvasCaptureMediaStreamTrack | null>,
) {
  const session = useRef<RecordingSession | null>(null);
  const stopWaiter = useRef<StopWaiter | null>(null);
  const mounted = useRef(false);
  const starting = useRef(false);
  const generation = useRef(0);
  const [recoveries, setRecoveries] = useState<RecordingRecovery[]>([]);
  const setRecording = useAppStore((state) => state.setRecording);
  const setStatus = useAppStore((state) => state.setStatus);

  const refreshRecoveries = useCallback(async () => {
    const entries = await listRecordingRecoveries();
    if (mounted.current) setRecoveries(entries);
    return entries;
  }, []);

  const releaseRecorder = useCallback((instance: MediaRecorder) => {
    if (renderedTrack) renderedTrack.current = null;
    instance.ondataavailable = null;
    instance.onerror = null;
    instance.onstop = null;
    instance.stream.getTracks().forEach((track) => track.stop());
    const current = session.current;
    if (current?.recorder === instance) {
      session.current = null;
        current.stopFrameScheduler?.();
        current.stopFrameScheduler = null;
      if (current.failureTimer !== null) window.clearTimeout(current.failureTimer);
      current.failureTimer = null;
      void current.audio?.stop();
      current.audio = null;
    }
    setRecording(false);
  }, [renderedTrack, setRecording]);

  useEffect(() => {
    mounted.current = true;
    void refreshRecoveries();
    return () => {
      mounted.current = false;
      generation.current += 1;
      const current = session.current;
      if (!current) return;

      current.failureReason ??= "La grabación se interrumpió al salir del escenario";
      if (current.failureTimer !== null) window.clearTimeout(current.failureTimer);
      current.failureTimer = null;

      // A manual stop owns the same MediaRecorder until its final dataavailable/onstop events arrive.
      if (stopWaiter.current?.instance === current.recorder) return;
      if (current.recorder.state !== "inactive") {
        try {
          current.recorder.stop();
          current.failureTimer = window.setTimeout(() => {
            void current.preserveUnexpected(current.failureReason ?? "La grabación se detuvo sin completar el cierre");
          }, 3_000);
        } catch {
          void current.preserveUnexpected(current.failureReason);
        }
      } else {
        void current.preserveUnexpected(current.failureReason);
      }
    };
  }, [refreshRecoveries]);

  const start = useCallback(async (overrides: CanvasRecordingOptions = {}) => {
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
      setStatus("MediaRecorder no está disponible en este sistema");
      return false;
    }
    if (starting.current || session.current) {
      setStatus("Ya hay una grabación en curso");
      return false;
    }

    const requestGeneration = ++generation.current;
    const output = useAppStore.getState().output;
    const audio = useAppStore.getState().audio;
    const quality = overrides.quality ?? output.recordingQuality ?? "standard";
    const audioSource = overrides.systemAudio === undefined ? recordingAudioSource(output) : overrides.systemAudio ? "system" : "silence";
    const systemAudio = audioSource === "system";
    const fps = Math.min(240, Math.max(1, output.fps));
    const width = Math.max(2, output.width);
    const height = Math.max(2, output.height);
    starting.current = true;
    setStatus("Preparando grabación de salida");

    let canvasStream: MediaStream | null = null;
    let controlledTrack: CanvasCaptureMediaStreamTrack | null = null;
    let audioSession: ActiveRecorderAudio | null = null;
    let sink: RecordingSink | null = null;
    let instance: MediaRecorder | null = null;
    let loopbackStartedAt: number | undefined;
    try {
      await waitForCanvasResolution(canvas, width, height);
      if (requestGeneration !== generation.current || !mounted.current) return false;

      sink = await createRecordingSink();
      if (requestGeneration !== generation.current || !mounted.current) {
        await sink.discard();
        return false;
      }
      if (sink.independentAudio && audioSource === "system") {
        const unlisten = await listen<{ message: string }>("audio://recording-error", ({ payload }) => {
          if (requestGeneration === generation.current && mounted.current) {
            setStatus(`Falló la captura del audio del sistema: ${payload.message}`);
          }
        });
        try {
          loopbackStartedAt = await invoke<number>("start_audio_recording", { deviceId: audio.deviceId, recordingId: sink.id });
        } catch (error) {
          unlisten();
          throw error;
        }
        audioSession = {
          stream: new MediaStream(),
          async stop() {
            unlisten();
            await invoke("stop_audio_recording");
          },
        };
      } else if (sink.independentAudio && audioSource === "song") {
        if (!output.recordSongPath) throw new Error("Carga una canción en Salida antes de grabar");
        sink.setSound?.({ kind: "song", path: output.recordSongPath, loop: output.recordSongLoop ?? true });
      } else audioSession = await startRecorderAudio({
        systemAudio,
        audioSource,
        songPath: output.recordSongPath,
        songLoop: output.recordSongLoop,
        // The canvas recorder captures no source-video audio; system audio remains optional.
        videoAudio: false,
        deviceId: audio.deviceId,
      }, (message) => {
        if (requestGeneration === generation.current && mounted.current) {
          setStatus(`Audio de la grabación: ${message}`);
        }
      });
      if (requestGeneration !== generation.current || !mounted.current) {
        await audioSession?.stop();
        await sink.discard();
        return false;
      }

      const capturedCanvas = captureCanvasStream(canvas, fps);
      canvasStream = capturedCanvas.stream;
      controlledTrack = capturedCanvas.track;
      const stream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...(audioSession?.stream.getAudioTracks() ?? []),
      ]);
      const mimeType = bestMimeType();
      const options: MediaRecorderOptions = {
        videoBitsPerSecond: recordingVideoBitrate(quality, width, height, fps),
        audioBitsPerSecond: 192_000,
      };
      if (mimeType) options.mimeType = mimeType;
      instance = new MediaRecorder(stream, options);
      const suggestedName = recordingFilename();

      let current: RecordingSession;
      current = {
        recorder: instance,
        audio: audioSession,
        sink,
        suggestedName,
        stopFrameScheduler: null,
        failureReason: null,
        preserveUnexpected: async (reason) => {
          if (current.preservePromise) return current.preservePromise;
          current.failureReason ??= reason;
          current.preservePromise = (async () => {
            if (current.failureTimer !== null) window.clearTimeout(current.failureTimer);
            current.failureTimer = null;
            let recovery: RecordingRecovery | null = null;
            let preserveError: Error | null = null;
            try {
              recovery = await current.sink.preserve(current.suggestedName);
            } catch (cause) {
              preserveError = recorderError(cause);
            }
            await current.audio?.stop().catch((error: unknown) => {
              current.failureReason = `${current.failureReason}. Audio: ${recorderError(error).message}`;
            });
            current.audio = null;
            if (session.current?.recorder === instance) releaseRecorder(instance);
            else {
              instance?.stream.getTracks().forEach((track) => track.stop());
              setRecording(false);
            }
            if (recovery) {
              setRecoveries((entries) => [recovery!, ...entries.filter((entry) => entry.id !== recovery!.id)]);
              if (mounted.current) {
                setStatus(`${current.failureReason}. Clip parcial retenido para recuperar: ${recovery.suggestedName}`);
              }
            } else if (mounted.current) {
              const details = preserveError ? ` (${preserveError.message})` : "";
              setStatus(`${current.failureReason}; no quedaron frames recuperables${details}`);
            }
            return recovery;
          })();
          return current.preservePromise;
        },
        failureTimer: null,
        preservePromise: null,
        startedAt: 0,
      };
      session.current = current;

      const stopUnexpectedly = (reason: string) => {
        if (current.failureReason) return;
        current.failureReason ??= reason;
        if (mounted.current) setStatus(`${reason}; guardando el clip parcial`);
        if (instance?.state !== "inactive") {
          try {
            instance?.stop();
          } catch {
            void current.preserveUnexpected(reason);
          }
          current.failureTimer = window.setTimeout(() => {
            void current.preserveUnexpected(reason);
          }, 3_000);
        } else {
          current.failureTimer = window.setTimeout(() => {
            void current.preserveUnexpected(reason);
          }, 500);
        }
      };

      instance.ondataavailable = (event) => {
        if (!event.data.size) return;
        void current.sink.append(event.data).catch((cause: unknown) => {
          stopUnexpectedly(`Se detuvo la grabación al fallar la escritura: ${recorderError(cause).message}`);
        });
      };
      instance.onerror = () => {
        stopUnexpectedly("La grabación encontró un error del codec");
      };
      instance.onstop = () => {
        const waiter = stopWaiter.current;
        if (waiter?.instance === instance) {
          waiter.resolve();
          return;
        }
        void current.preserveUnexpected(current.failureReason ?? "La grabación se detuvo antes de tiempo");
      };

      instance.start(500);
      current.startedAt = performance.now();
      if (loopbackStartedAt !== undefined) {
        sink.setSound?.({ kind: "system", skipSeconds: Math.max(0, Date.now() - loopbackStartedAt) / 1000 });
      }
      if (controlledTrack && renderedTrack) {
        renderedTrack.current = controlledTrack;
        controlledTrack.requestFrame();
      } else if (controlledTrack) {
        current.stopFrameScheduler = startCanvasFrameScheduler(controlledTrack, fps);
      }
      setRecording(true);
      setStatus(`REC · ${width}×${height} · ${fps} FPS · ${quality}`);
      return true;
    } catch (cause) {
      if (instance) releaseRecorder(instance);
      else {
        canvasStream?.getTracks().forEach((track) => track.stop());
        await audioSession?.stop();
      }
      await sink?.discard();
      setRecording(false);
      setStatus(`No se pudo iniciar la grabación: ${recorderError(cause).message}`);
      return false;
    } finally {
      starting.current = false;
    }
  }, [canvasRef, releaseRecorder, renderedTrack, setRecording, setStatus]);

  const stop = useCallback(async () => {
    const current = session.current;
    const instance = current?.recorder;
    if (!current || !instance || instance.state === "inactive" || stopWaiter.current) return false;

    let timeout = 0;
    try {
      const done = new Promise<void>((resolve) => {
        stopWaiter.current = { instance, resolve };
      });
      const timed = new Promise<void>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error("MediaRecorder no respondió al detenerse")), 5_000);
      });
      const durationMs = performance.now() - current.startedAt;
      instance.stop();
      await Promise.race([done, timed]);
      await current.audio?.stop();
      current.audio = null;

      if (current.failureReason) {
        await current.preserveUnexpected(current.failureReason);
        return false;
      }

      setStatus("Finalizando duración del clip para reproducción");
      const result = await current.sink.finish(current.suggestedName, durationMs);
      if (result.recovery) {
        setRecoveries((entries) => [result.recovery!, ...entries.filter((entry) => entry.id !== result.recovery!.id)]);
      }
      releaseRecorder(instance);
      if (mounted.current) {
        setStatus(result.saved
          ? "Grabación guardada"
          : result.recovery
            ? `Grabación cancelada; clip retenido para recuperar: ${result.recovery.suggestedName}`
            : "La grabación terminó sin frames");
      }
      return result.saved;
    } catch (cause) {
      try { instance.stop(); } catch { /* Preserve whatever reached the sink. */ }
      await current.preserveUnexpected(`No se pudo finalizar la grabación: ${recorderError(cause).message}`);
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
      stopWaiter.current = null;
    }
  }, [releaseRecorder, setStatus]);

  const exportRecovery = useCallback(async (id: string) => {
    try {
      const saved = await exportRecordingRecovery(id);
      await refreshRecoveries();
      if (mounted.current) setStatus(saved ? "Clip recuperado guardado" : "El clip de recuperación se conserva en caché");
      return saved;
    } catch (cause) {
      if (mounted.current) setStatus(`No se pudo exportar el clip recuperado: ${recorderError(cause).message}`);
      return false;
    }
  }, [refreshRecoveries, setStatus]);

  const screenshot = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("El canvas no produjo una imagen");
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `glitchr-frame-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      if (mounted.current) setStatus("Frame PNG guardado");
      return true;
    } catch (cause) {
      if (mounted.current) setStatus(`No se pudo capturar el frame: ${recorderError(cause).message}`);
      return false;
    }
  }, [canvasRef, setStatus]);

  return { start, stop, screenshot, recoveries, exportRecovery };
}
