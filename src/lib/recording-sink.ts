import { BaseDirectory, copyFile, mkdir, open, readDir, remove, stat, readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { finalizeWebmDuration } from "@/lib/webm-duration";
import type { RecordingSound } from "./recording-mux";

const CACHE_DIRECTORY = "glitchr-recordings";
const MAX_PENDING_NATIVE_BYTES = 16 * 1024 * 1024;
const nativeActiveRecordings = new Set<string>();

export interface RecordingRecovery {
  id: string;
  suggestedName: string;
  sizeBytes: number;
  savedAt: number;
}

export interface RecordingFinishResult {
  saved: boolean;
  recovery: RecordingRecovery | null;
}

export interface RecordingSink {
  readonly id: string;
  append(chunk: Blob): Promise<void>;
  finish(suggestedName: string, durationMs?: number): Promise<RecordingFinishResult>;
  preserve(suggestedName: string): Promise<RecordingRecovery | null>;
  discard(): Promise<void>;
  independentAudio?: boolean;
  setSound?: (sound: RecordingSound) => void;
}

interface BrowserRecovery extends RecordingRecovery {
  blob: Blob;
}

const browserRecoveries = new Map<string, BrowserRecovery>();

const timestampForFilename = (date = new Date()) => date.toISOString().replace(/[:.]/g, "-");
const makeRecordingId = () => `recording-${Date.now()}-${crypto.randomUUID()}`;
const recordingPath = (id: string) => `${CACHE_DIRECTORY}/${id}.webm`;
const metadataPath = (id: string) => `${CACHE_DIRECTORY}/${id}.json`;
const isRecordingId = (id: string) => /^recording-[\w-]+$/.test(id);

function suggestedRecoveryName(id: string) {
  const timestamp = id.match(/^recording-(\d+)-/)?.[1];
  const suffix = timestamp ? new Date(Number(timestamp)).toISOString().replace(/[:.]/g, "-") : timestampForFilename();
  return `glitchr-recovered-${suffix}.webm`;
}

function downloadBlob(blob: Blob, suggestedName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = suggestedName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function createBrowserSink(id: string): RecordingSink {
  let chunks: Blob[] = [];
  let finalized: BrowserRecovery | null = null;

  const materialize = (suggestedName: string) => {
    if (finalized) return finalized;
    if (!chunks.length) return null;
    const blob = new Blob(chunks, { type: "video/webm" });
    chunks = [];
    finalized = {
      id,
      suggestedName,
      sizeBytes: blob.size,
      savedAt: Date.now(),
      blob,
    };
    return finalized;
  };

  return {
    id,
    async append(chunk) {
      if (finalized) throw new Error("La sesión de grabación ya se cerró");
      if (chunk.size) chunks.push(chunk);
    },
    async finish(suggestedName, durationMs) {
      const recovery = materialize(suggestedName);
      if (!recovery) return { saved: false, recovery: null };
      downloadBlob(await finalizeWebmDuration(recovery.blob,durationMs ?? 0), suggestedName);
      finalized = null;
      return { saved: true, recovery: null };
    },
    async preserve(suggestedName) {
      const recovery = materialize(suggestedName);
      if (!recovery) return null;
      browserRecoveries.set(id, recovery);
      return {
        id: recovery.id,
        suggestedName: recovery.suggestedName,
        sizeBytes: recovery.sizeBytes,
        savedAt: recovery.savedAt,
      };
    },
    async discard() {
      chunks = [];
      finalized = null;
    },
  };
}

function createNativeSink(id: string, initialFile: Awaited<ReturnType<typeof open>>): RecordingSink {
  const path = recordingPath(id);
  let file: Awaited<ReturnType<typeof open>> | null = initialFile;
  let writeQueue: Promise<void> = Promise.resolve();
  let pendingBytes = 0;
  let writtenBytes = 0;
  let writeError: Error | null = null;
  let overflowError: Error | null = null;
  let closed = false;
  let sound: RecordingSound | undefined;
  let savedDuration: number | undefined;
  const removeWav = () => remove(`${CACHE_DIRECTORY}/${id}.wav`, { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
  const rememberSound = async () => {
    if (sound && writtenBytes) {
      await writeTextFile(metadataPath(id), JSON.stringify({ sound, durationMs: savedDuration }), { baseDir: BaseDirectory.AppCache });
    }
  };

  const closeFile = async () => {
    if (closed) return;
    await writeQueue;
    closed = true;
    const current = file;
    file = null;
    await current?.close();
  };

  const recoveryRecord = (suggestedName: string): RecordingRecovery => ({
    id,
    suggestedName: suggestedName || suggestedRecoveryName(id),
    sizeBytes: writtenBytes,
    savedAt: Date.now(),
  });

  return {
    id,
    independentAudio: true,
    setSound(value) { sound = value; },
    async append(chunk) {
      if (!chunk.size) return;
      if (closed || !file) throw new Error("La sesión de grabación ya se cerró");
      if (writeError) throw writeError;
      if (overflowError) throw overflowError;
      if (pendingBytes + chunk.size > MAX_PENDING_NATIVE_BYTES) {
        overflowError = new Error("El almacenamiento de la grabación no alcanza el ritmo de captura");
        throw overflowError;
      }

      pendingBytes += chunk.size;
      const currentFile = file;
      const task = writeQueue.then(async () => {
        if (writeError) throw writeError;
        const bytes = new Uint8Array(await chunk.arrayBuffer());
        let offset = 0;
        while (offset < bytes.byteLength) {
          const count = await currentFile.write(bytes.subarray(offset));
          if (count <= 0) throw new Error("El archivo de grabación dejó de aceptar datos");
          offset += count;
          writtenBytes += count;
        }
      }).catch((cause: unknown) => {
        writeError ??= cause instanceof Error ? cause : new Error(String(cause));
        throw writeError;
      }).finally(() => {
        pendingBytes -= chunk.size;
      });
      writeQueue = task.catch(() => undefined);
      return task;
    },
    async finish(suggestedName, durationMs) {
      await closeFile();
      savedDuration = durationMs;
      await rememberSound();
      if (writeError || overflowError) throw writeError ?? overflowError;
      if (!writtenBytes) {
        nativeActiveRecordings.delete(id);
        await removeWav();
        await remove(path, { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
        return { saved: false, recovery: null };
      }

      const destination = await save({
        defaultPath: suggestedName,
        filters: [{ name: "Grabación Glitchr", extensions: ["webm"] }],
      });
      if (!destination) {
        nativeActiveRecordings.delete(id);
        return { saved: false, recovery: recoveryRecord(suggestedName) };
      }

      if (sound && durationMs) {
        const { muxRecordedAudio } = await import("./recording-mux");
        await muxRecordedAudio(id, destination, durationMs / 1000, sound);
        await removeWav();
        await remove(metadataPath(id), { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
      } else {
        await invoke("finalize_recording", { id, durationMs: Math.max(0, Math.round(durationMs ?? 0)) });
        await copyFile(path, destination, { fromPathBaseDir: BaseDirectory.AppCache });
      }
      await remove(path, { baseDir: BaseDirectory.AppCache });
      nativeActiveRecordings.delete(id);
      return { saved: true, recovery: null };
    },
    async preserve(suggestedName) {
      await closeFile();
      await rememberSound();
      nativeActiveRecordings.delete(id);
      if (!writtenBytes) {
        await remove(path, { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
        return null;
      }
      return recoveryRecord(suggestedName);
    },
    async discard() {
      await closeFile();
      nativeActiveRecordings.delete(id);
      if (writtenBytes) return;
      await removeWav();
      await remove(path, { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
    },
  };
}

export async function createRecordingSink(): Promise<RecordingSink> {
  const id = makeRecordingId();
  if (!isTauri()) return createBrowserSink(id);

  nativeActiveRecordings.add(id);
  try {
    await mkdir(CACHE_DIRECTORY, { baseDir: BaseDirectory.AppCache, recursive: true });
    const file = await open(recordingPath(id), {
      write: true,
      create: true,
      truncate: true,
      baseDir: BaseDirectory.AppCache,
    });
    return createNativeSink(id, file);
  } catch (error) {
    nativeActiveRecordings.delete(id);
    throw error;
  }
}

export async function listRecordingRecoveries(): Promise<RecordingRecovery[]> {
  if (!isTauri()) {
    return Array.from(browserRecoveries.values(), ({ blob: _blob, ...recovery }) => recovery)
      .sort((left, right) => right.savedAt - left.savedAt);
  }

  try {
    const entries = await readDir(CACHE_DIRECTORY, { baseDir: BaseDirectory.AppCache });
    const recordings = await Promise.all(entries.filter((entry) => entry.isFile && entry.name.endsWith(".webm")).map(async (entry) => {
      const id = entry.name.slice(0, -".webm".length);
      if (!isRecordingId(id) || nativeActiveRecordings.has(id)) return null;
      const info = await stat(`${CACHE_DIRECTORY}/${entry.name}`, { baseDir: BaseDirectory.AppCache });
      return {
        id,
        suggestedName: suggestedRecoveryName(id),
        sizeBytes: info.size,
        savedAt: info.mtime?.getTime() ?? Date.now(),
      } satisfies RecordingRecovery;
    }));
    return recordings.filter((entry): entry is RecordingRecovery => entry !== null)
      .sort((left, right) => right.savedAt - left.savedAt);
  } catch {
    return [];
  }
}

export async function exportRecordingRecovery(id: string): Promise<boolean> {
  if (!isRecordingId(id)) return false;
  if (!isTauri()) {
    const recovery = browserRecoveries.get(id);
    if (!recovery) return false;
    downloadBlob(recovery.blob, recovery.suggestedName);
    browserRecoveries.delete(id);
    return true;
  }

  const path = recordingPath(id);
  const destination = await save({
    defaultPath: suggestedRecoveryName(id),
    filters: [{ name: "Grabación Glitchr", extensions: ["webm"] }],
  });
  if (!destination) return false;
  const metadata = await readTextFile(metadataPath(id), { baseDir: BaseDirectory.AppCache }).catch(() => null);
  if (metadata) {
    const { sound, durationMs } = JSON.parse(metadata) as { sound: RecordingSound; durationMs?: number };
    const { muxRecordedAudio } = await import("./recording-mux");
    await muxRecordedAudio(id, destination, (durationMs ?? 0) / 1000, sound);
    await remove(`${CACHE_DIRECTORY}/${id}.wav`, { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
    await remove(metadataPath(id), { baseDir: BaseDirectory.AppCache }).catch(() => undefined);
  } else {
    await copyFile(path, destination, { fromPathBaseDir: BaseDirectory.AppCache });
  }
  await remove(path, { baseDir: BaseDirectory.AppCache });
  return true;
}
