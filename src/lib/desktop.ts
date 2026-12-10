import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  availableMonitors,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { open, save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from "@/lib/constants";
import {
  fitOutputWindowToMonitor,
  selectInitialOutputMonitor,
  selectNextOutputMonitor,
  toLogicalWindowOptions,
} from "@/lib/output-monitors";
import { basename, isTauri } from "@/lib/utils";
import type { MediaItem } from "@/types";

interface BackendMediaItem {
  id: string;
  path: string;
  name: string;
  kind: "video" | "image";
  sizeBytes: number;
  modifiedAtMs?: number | null;
}

let browserOutputWindow: globalThis.Window | null = null;

const itemFromPath = (path: string): MediaItem => {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return {
    id: path,
    path,
    name: basename(path),
    kind: VIDEO_EXTENSIONS.includes(extension) ? "video" : "image",
  };
};

async function chooseBrowserFiles(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = accept; input.multiple = multiple;
    input.style.display = "none";
    const finish = (files: File[]) => { input.remove(); resolve(files); };
    input.onchange = () => finish(Array.from(input.files ?? []));
    input.addEventListener("cancel", () => finish([]), { once: true });
    document.body.append(input); input.click();
  });
}

export async function chooseMediaFolder(): Promise<MediaItem[]> {
  if (!isTauri()) throw new Error("La selección de carpetas está disponible en la aplicación de escritorio.");
  const path = await open({ directory: true, multiple: false, title: "Seleccionar biblioteca visual" });
  if (!path) return [];
  const items = await invoke<BackendMediaItem[]>("scan_media_folder", { path });
  return items.map((item) => ({
    id: item.id,
    path: item.path,
    name: item.name,
    kind: item.kind,
    sizeBytes: item.sizeBytes,
    modifiedAt: item.modifiedAtMs ?? undefined,
  }));
}

export async function chooseMediaFiles(): Promise<MediaItem[]> {
  if (!isTauri()) {
    const files = await chooseBrowserFiles("video/*,image/*", true);
    return files.map((file) => ({ id: crypto.randomUUID(), path: URL.createObjectURL(file), name: file.name, kind: file.type.startsWith("video/") ? "video" : "image", sizeBytes: file.size }));
  }
  const paths = await open({
    multiple: true,
    directory: false,
    title: "Importar clips e imágenes",
    filters: [
      { name: "Media", extensions: [...VIDEO_EXTENSIONS, ...IMAGE_EXTENSIONS] },
      { name: "Video", extensions: VIDEO_EXTENSIONS },
      { name: "Imagen", extensions: IMAGE_EXTENSIONS },
    ],
  });
  if (!paths) return [];
  return (Array.isArray(paths) ? paths : [paths]).map(itemFromPath);
}

export async function chooseOverlay(): Promise<string | null> {
  if (!isTauri()) {
    const [file] = await chooseBrowserFiles("video/*,image/*", false);
    return file ? `${URL.createObjectURL(file)}#${file.name}` : null;
  }
  const path = await open({
    multiple: false,
    directory: false,
    title: "Seleccionar imagen o video para la capa",
    filters: [{ name: "Imagen o video", extensions: [...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS] }],
  });
  return typeof path === "string" ? path : null;
}

export async function chooseRecordingSong(): Promise<{ path: string; name: string } | null> {
  if (!isTauri()) {
    const [file] = await chooseBrowserFiles("audio/*", false);
    return file ? { path: URL.createObjectURL(file), name: file.name } : null;
  }
  const path = await open({
    multiple: false, directory: false, title: "Seleccionar canción para la grabación",
    filters: [{ name: "Audio", extensions: ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus", "webm"] }],
  });
  return typeof path === "string" ? { path, name: basename(path) } : null;
}

export async function openOutputWindow(focus = true) {
  if (!isTauri()) {
    browserOutputWindow = window.open(
      `${window.location.origin}${window.location.pathname}?output=1`,
      "glitchr-output",
      "popup,width=1280,height=720",
    );
    if (focus) browserOutputWindow?.focus();
    return;
  }
  const existing = await WebviewWindow.getByLabel("output");
  if (existing) {
    await existing.show();
    if (focus) await existing.setFocus();
    return;
  }
  let placement: ReturnType<typeof toLogicalWindowOptions> | null = null;
  try {
    const [monitors, primary] = await Promise.all([availableMonitors(), primaryMonitor()]);
    const target = selectInitialOutputMonitor(monitors, primary);
    if (target) {
      placement = toLogicalWindowOptions(fitOutputWindowToMonitor(target), target.scaleFactor);
    }
  } catch {
    // Keep the output available when display enumeration is unavailable.
  }
  const output = new WebviewWindow("output", {
    url: "index.html?output=1",
    title: "Glitchr — Output",
    ...(placement ?? { width: 1280, height: 720, center: true }),
    minWidth: 640,
    minHeight: 360,
    // Use the operating system's title bar for reliable mouse dragging.
    decorations: true,
    resizable: true,
    visible: true,
    focus,
    backgroundColor: "#000000",
  });
  await new Promise<void>((resolve, reject) => {
    void output.once("tauri://created", () => resolve());
    void output.once("tauri://error", (event) => reject(new Error(String(event.payload))));
  });
  await output.show();
  if (focus) await output.setFocus();
}

export async function focusOutputWindow() {
  await openOutputWindow();
  if (!isTauri()) {
    browserOutputWindow?.focus();
    return;
  }
  const output = await WebviewWindow.getByLabel("output");
  if (!output) throw new Error("No se pudo abrir la ventana Output.");
  await output.show();
  await output.setFocus();
}

export async function toggleOutputFullscreen() {
  if (!isTauri()) {
    await focusOutputWindow();
    return;
  }

  let output = await WebviewWindow.getByLabel("output");
  if (!output) {
    await openOutputWindow(false);
    output = await WebviewWindow.getByLabel("output");
  }
  if (!output) throw new Error("No se pudo abrir la ventana Output.");
  await output.show();
  await output.setFullscreen(!(await output.isFullscreen()));
}

export async function cycleOutputMonitor() {
  if (!isTauri()) {
    await focusOutputWindow();
    return;
  }

  let output = await WebviewWindow.getByLabel("output");
  if (!output) {
    await openOutputWindow(false);
    output = await WebviewWindow.getByLabel("output");
  }
  if (!output) throw new Error("No se pudo abrir la ventana Output.");

  const monitors = await availableMonitors();
  if (monitors.length < 2) {
    await output.show();
    return;
  }

  const [position, size, wasFullscreen] = await Promise.all([
    output.outerPosition(),
    output.outerSize(),
    output.isFullscreen(),
  ]);
  const target = selectNextOutputMonitor(monitors, { position, size });
  if (!target) return;
  const bounds = fitOutputWindowToMonitor(target);

  if (wasFullscreen) await output.setFullscreen(false);
  await output.setPosition(new PhysicalPosition(bounds.position.x, bounds.position.y));
  await output.setSize(new PhysicalSize(bounds.size.width, bounds.size.height));
  if (wasFullscreen) await output.setFullscreen(true);
  await output.show();
}

export async function toggleCurrentFullscreen() {
  if (!isTauri()) {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    return;
  }
  const current = getCurrentWindow();
  await current.setFullscreen(!(await current.isFullscreen()));
}

export async function saveBytes(bytes: Uint8Array, suggestedName: string, extensions: string[]) {
  if (isTauri()) {
    const path = await save({ defaultPath: suggestedName, filters: [{ name: "Glitchr export", extensions }] });
    if (!path) return false;
    await writeFile(path, bytes);
    return true;
  }
  const blob = new Blob([bytes as BlobPart]);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = suggestedName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
  return true;
}
