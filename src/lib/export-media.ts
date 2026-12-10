import { convertFileSrc } from "@tauri-apps/api/core";
import { BaseDirectory, copyFile, mkdir, open, remove, SeekMode, stat } from "@tauri-apps/plugin-fs";
import { AudioBufferSource, BufferTarget, CustomSource, Output, StreamTarget, UrlSource, WebMOutputFormat } from "mediabunny";
import { isTauri } from "./utils";

export const EXPORT_CACHE = "glitchr-recordings";

export function localMediaUrl(path: string) {
  return /^(blob:|data:|https?:|asset:|tauri:)/i.test(path) || !isTauri() ? path : convertFileSrc(path);
}

export const mediaUrlSource = (path: string) => new UrlSource(localMediaUrl(path), {
  maxCacheSize: 8 * 1024 * 1024,
  getRetryDelay: () => null,
});

export async function openCachedSource(path: string) {
  const baseDir = BaseDirectory.AppCache;
  const { size } = await stat(path, { baseDir });
  const file = await open(path, { read: true, baseDir });
  let closed = false;
  let queue = Promise.resolve();
  const close = async () => {
    if (closed) return;
    closed = true;
    await queue;
    await file.close();
  };
  const source = new CustomSource({
    getSize: () => size,
    read: (start, end) => {
      const task = queue.then(async () => {
        await file.seek(start, SeekMode.Start);
        const data = new Uint8Array(end - start);
        let offset = 0;
        while (offset < data.length) {
          const count = await file.read(data.subarray(offset));
          if (!count) throw new Error("El archivo temporal de grabación está incompleto");
          offset += count;
        }
        return data;
      });
      queue = task.then(() => undefined, () => undefined);
      return task;
    },
    dispose: () => { void close().catch(() => undefined); },
  });
  return { source, close };
}

export async function createWebmOutput(destination: string | null) {
  const path = destination ? `${EXPORT_CACHE}/export-${crypto.randomUUID()}.webm` : null;
  const baseDir = BaseDirectory.AppCache;
  if (path) await mkdir(EXPORT_CACHE, { baseDir, recursive: true });
  const file = path ? await open(path, { write: true, createNew: true, baseDir }) : null;
  const buffer = file ? null : new BufferTarget();
  let position = 0;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await file?.close();
  };
  const target = buffer ?? new StreamTarget(new WritableStream({
    async write({ data, position: offset }) {
      if (offset !== position) await file!.seek(offset, SeekMode.Start);
      position = offset;
      let written = 0;
      while (written < data.length) {
        const bytes = await file!.write(data.subarray(written));
        if (!bytes) throw new Error("El disco dejó de aceptar datos de la exportación");
        written += bytes;
        position += bytes;
      }
    },
  }), { chunked: true, chunkSize: 1024 * 1024 });
  const output = new Output({ format: new WebMOutputFormat(), target });
  return {
    output,
    async save(name: string) {
      await output.finalize();
      await close();
      if (path && destination) {
        await copyFile(path, destination, { fromPathBaseDir: baseDir });
      } else if (buffer?.buffer) {
        const url = URL.createObjectURL(new Blob([buffer.buffer], { type: "video/webm" }));
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    },
    async dispose() {
      try {
        if (output.state !== "finalized") await output.cancel().catch(() => undefined);
      } finally {
        try { await close(); }
        finally { if (path) await remove(path, { baseDir }).catch(() => undefined); }
      }
    },
  };
}

export async function decodeSong(path: string, signal?: AbortSignal) {
  const response = await fetch(localMediaUrl(path), { signal });
  if (!response.ok) throw new Error("No se pudo leer la canción");
  const context = new OfflineAudioContext(2, 1, 48_000);
  return context.decodeAudioData(await response.arrayBuffer());
}

export function createExportAudio() {
  return new AudioBufferSource({ codec: "opus", bitrate: 192_000 });
}

/** Copy just the requested samples. Loop or pad with silence as selected. */
export function audioSlice(source: AudioBuffer, start: number, length: number, loop = false) {
  const channels = Math.min(2, source.numberOfChannels);
  const result = new AudioBuffer({ length, sampleRate: source.sampleRate, numberOfChannels: channels });
  for (let channel = 0; channel < channels; channel++) {
    const input = source.getChannelData(channel);
    const output = result.getChannelData(channel);
    let written = 0;
    let read = start;
    while (written < length && (loop || read < input.length)) {
      const index = read % input.length;
      const size = Math.min(length - written, input.length - index);
      output.set(input.subarray(index, index + size), written);
      written += size;
      read += size;
    }
  }
  return result;
}
