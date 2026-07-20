import { useCallback, useEffect, useRef } from "react";
import { saveBytes } from "@/lib/desktop";
import { useAppStore } from "@/store/use-app-store";

const bestMimeType = () => [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
].find((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));

interface StopWaiter {
  instance: MediaRecorder;
  resolve: () => void;
  reject: (error: Error) => void;
}

const recorderError = (cause: unknown) => cause instanceof Error ? cause : new Error(String(cause));

export function useCanvasRecorder(canvasRef: React.RefObject<HTMLCanvasElement | null>) {
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stopWaiter = useRef<StopWaiter | null>(null);
  const mounted = useRef(false);
  const setRecording = useAppStore((state) => state.setRecording);
  const setStatus = useAppStore((state) => state.setStatus);
  const fps = useAppStore((state) => state.output.fps);

  const releaseRecorder = useCallback((instance: MediaRecorder) => {
    instance.ondataavailable = null;
    instance.onerror = null;
    instance.onstop = null;
    instance.stream.getTracks().forEach((track) => track.stop());
    if (recorder.current === instance) recorder.current = null;
    setRecording(false);
  }, [setRecording]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const instance = recorder.current;
      const waiter = stopWaiter.current;
      stopWaiter.current = null;
      waiter?.reject(new Error("La grabación se canceló al cerrar el escenario"));
      if (!instance) return;
      if (instance.state !== "inactive") {
        try { instance.stop(); } catch { /* Tracks are still released below. */ }
      }
      releaseRecorder(instance);
      chunks.current = [];
    };
  }, [releaseRecorder]);

  const start = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
      setStatus("MediaRecorder no está disponible en este sistema");
      return false;
    }
    if (recorder.current && recorder.current.state !== "inactive") {
      setStatus("Ya hay una grabación en curso");
      return false;
    }

    let stream: MediaStream | null = null;
    let instance: MediaRecorder | null = null;
    try {
      stream = canvas.captureStream(fps);
      const mimeType = bestMimeType();
      const options: MediaRecorderOptions = { videoBitsPerSecond: 18_000_000 };
      if (mimeType) options.mimeType = mimeType;
      instance = new MediaRecorder(stream, options);
      recorder.current = instance;
      chunks.current = [];

      instance.ondataavailable = (event) => {
        if (event.data.size) chunks.current.push(event.data);
      };
      instance.onerror = () => {
        const error = new Error("La grabación encontró un error de codec");
        const waiter = stopWaiter.current;
        if (waiter?.instance === instance) waiter.reject(error);
        if (instance?.state !== "inactive") {
          try { instance?.stop(); } catch { /* Releasing tracks is sufficient. */ }
        }
        if (instance) releaseRecorder(instance);
        chunks.current = [];
        if (mounted.current) setStatus(error.message);
      };
      instance.onstop = () => {
        const waiter = stopWaiter.current;
        if (waiter?.instance === instance) {
          waiter.resolve();
          return;
        }
        if (instance) releaseRecorder(instance);
        chunks.current = [];
        if (mounted.current) setStatus("La grabación se detuvo antes de tiempo");
      };

      instance.start(500);
      setRecording(true);
      setStatus("REC · grabando salida en tiempo real");
      return true;
    } catch (cause) {
      if (instance) releaseRecorder(instance);
      else stream?.getTracks().forEach((track) => track.stop());
      recorder.current = null;
      chunks.current = [];
      setRecording(false);
      setStatus(`No se pudo iniciar la grabación: ${recorderError(cause).message}`);
      return false;
    }
  }, [canvasRef, fps, releaseRecorder, setRecording, setStatus]);

  const stop = useCallback(async () => {
    const instance = recorder.current;
    if (!instance || instance.state === "inactive" || stopWaiter.current) return false;

    let timeout = 0;
    try {
      const done = new Promise<void>((resolve, reject) => {
        stopWaiter.current = { instance, resolve, reject };
      });
      const timed = new Promise<void>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error("MediaRecorder no respondió al detenerse")), 5_000);
      });
      instance.stop();
      await Promise.race([done, timed]);

      const recordedChunks = chunks.current;
      chunks.current = [];
      releaseRecorder(instance);
      if (!recordedChunks.length) {
        if (mounted.current) setStatus("La grabación terminó sin frames");
        return false;
      }

      const blob = new Blob(recordedChunks, { type: instance.mimeType || "video/webm" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const saved = await saveBytes(bytes, `glitchr-${timestamp}.webm`, ["webm"]);
      if (mounted.current) setStatus(saved ? "Grabación guardada" : "Grabación cancelada");
      return saved;
    } catch (cause) {
      releaseRecorder(instance);
      chunks.current = [];
      if (mounted.current) setStatus(`No se pudo finalizar la grabación: ${recorderError(cause).message}`);
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
      stopWaiter.current = null;
    }
  }, [releaseRecorder, setStatus]);

  const screenshot = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("El canvas no produjo una imagen");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const saved = await saveBytes(bytes, `glitchr-frame-${timestamp}.png`, ["png"]);
      if (mounted.current) setStatus(saved ? "Frame PNG guardado" : "Captura cancelada");
      return saved;
    } catch (cause) {
      if (mounted.current) setStatus(`No se pudo capturar el frame: ${recorderError(cause).message}`);
      return false;
    }
  }, [canvasRef, setStatus]);

  return { start, stop, screenshot };
}
