import type { DitherMode, Palette, PerformancePreset, VisualSettings } from "@/types";

export const VIDEO_EXTENSIONS = ["mp4", "avi", "mov", "mkv", "flv", "wmv", "webm", "m4v"];
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "bmp", "gif"];


export const DEFAULT_VISUAL: VisualSettings = {
  ditherMode: "none",
  classicAlgorithm: null,
  classicResolution: 512,
  classicFps: 12,
  classicSerpentine: true,
  threshold: 0.5,
  pixelSize: 3,
  paletteId: "mono",
  invert: false,
  monochrome: false,
  zoom: 1,
  audioZoom: 0.18,
  shake: 0.08,
  contrast: 1,
  brightness: 0,
  saturation: 1,
  rgbSplit: 0.12,
  glitch: 0.16,
  scanlines: 0,
  noise: 0.03,
  vignette: 0.18,
  feedback: 0,
};

export const BYPASS_VISUAL: VisualSettings = {
  ...DEFAULT_VISUAL,
  ditherMode: "none",
  classicAlgorithm: null,
  invert: false,
  monochrome: false,
  zoom: 1,
  audioZoom: 0,
  shake: 0,
  contrast: 1,
  brightness: 0,
  saturation: 1,
  rgbSplit: 0,
  glitch: 0,
  scanlines: 0,
  noise: 0,
  vignette: 0,
  feedback: 0,
};

export const DITHER_MODES: Array<{ id: DitherMode; label: string; group: string; realtime: boolean }> = [
  { id: "none", label: "Sin dither", group: "Base", realtime: true },
  { id: "threshold", label: "Umbral binario", group: "Clásico", realtime: true },
  { id: "bayer2", label: "Bayer 2×2", group: "Ordenado", realtime: true },
  { id: "bayer4", label: "Bayer 4×4", group: "Ordenado", realtime: true },
  { id: "bayer8", label: "Bayer 8×8", group: "Ordenado", realtime: true },
  { id: "blue-noise", label: "Blue noise", group: "Estocástico", realtime: true },
  { id: "halftone", label: "Halftone", group: "Experimental", realtime: true },
  { id: "random", label: "Umbral aleatorio", group: "Experimental", realtime: true },
  { id: "posterize", label: "Posterize", group: "Experimental", realtime: true },
  { id: "ascii", label: "ASCII mosaic", group: "Experimental", realtime: true },
  { id: "woodcut", label: "Woodcut", group: "Experimental", realtime: true },
  { id: "stipple", label: "Stipple", group: "Experimental", realtime: true },
];

export const PALETTES: Palette[] = [
  { id: "mono", name: "Mono", colors: ["#050505", "#f5f5f5"] },
  { id: "gray4", name: "Grises 4", colors: ["#000000", "#555555", "#aaaaaa", "#ffffff"] },
  { id: "gameboy", name: "Game Boy", colors: ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"] },
  { id: "pico8", name: "PICO-8", colors: ["#000000", "#1d2b53", "#7e2553", "#008751", "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8", "#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#83769c", "#ff77a8", "#ffccaa"] },
  { id: "cga", name: "CGA", colors: ["#000000", "#00aaaa", "#aa00aa", "#aaaaaa", "#555555", "#55ffff", "#ff55ff", "#ffffff"] },
  { id: "synth", name: "Synthwave", colors: ["#2d1a3d", "#8a095d", "#ff0080", "#00d4ff", "#2afcff", "#ffffff"] },
  { id: "warm", name: "Warm mono", colors: ["#0b0908", "#493429", "#b87d4b", "#f5e2c8"] },
];

const preset = (id: string, name: string, visual: Partial<VisualSettings>): PerformancePreset => ({
  id,
  name,
  visual: { ...DEFAULT_VISUAL, ...visual },
});

export const FACTORY_PRESETS: PerformancePreset[] = [
  preset("clean", "Clean signal", {}),
  preset("hard-bayer", "Hard Bayer", { ditherMode: "bayer4", threshold: 0.48, pixelSize: 3, contrast: 1.16, saturation: 0 }),
  preset("xerox", "Xerox panic", { ditherMode: "threshold", threshold: 0.54, pixelSize: 2, contrast: 1.55, monochrome: true, glitch: 0.35, noise: 0.12 }),
  preset("signal-loss", "Signal loss", { ditherMode: "blue-noise", pixelSize: 4, rgbSplit: 0.8, glitch: 0.72, scanlines: 0.5, noise: 0.18, feedback: 0.25 }),
  preset("ascii", "Terminal body", { ditherMode: "ascii", pixelSize: 8, paletteId: "mono", contrast: 1.2, vignette: 0.35 }),
  preset("synth", "Synthetic memory", { ditherMode: "posterize", pixelSize: 2, paletteId: "synth", rgbSplit: 0.34, saturation: 1.2, scanlines: 0.22 }),
  preset("woodcut", "Woodcut", { ditherMode: "woodcut", threshold: 0.47, pixelSize: 3, monochrome: true, contrast: 1.35, vignette: 0.4 }),
];
