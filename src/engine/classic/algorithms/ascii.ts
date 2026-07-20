/*
 * ASCII Mosaic concept derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: Canvas text rendering replaced with a pure 5x7 bitmap renderer.
 */

import type { ClassicAlgorithmContext, RGB } from "../types";
import { clamp, hashNoise, luminance, paletteByLuminance, sourceRgb, writeRgb } from "../utils";

export const DEFAULT_ASCII_RAMP = "@%#*+=-:. ";

const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00110", "00110"],
  ":": ["00000", "00110", "00110", "00000", "00110", "00110", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "*": ["00000", "10101", "01110", "11111", "01110", "10101", "00000"],
  "#": ["01010", "11111", "01010", "01010", "11111", "01010", "01010"],
  "%": ["11001", "11010", "00100", "01000", "10110", "00110", "00000"],
  "@": ["01110", "10001", "10111", "10101", "10111", "10000", "01110"],
};

const fallbackGlyphBit = (character: string, x: number, y: number): boolean => {
  const codePoint = character.codePointAt(0) ?? 0;
  const density = 0.2 + ((codePoint >>> 2) & 7) / 14;
  return hashNoise(x + codePoint, y, codePoint ^ 0x41534349) < density;
};

const glyphBit = (character: string, x: number, y: number): boolean => {
  const glyph = GLYPHS[character];
  return glyph ? glyph[y]?.[x] === "1" : fallbackGlyphBit(character, x, y);
};

/**
 * Pure-data ASCII approximation. It intentionally uses an embedded bitmap font so the same
 * pixels are produced in the main thread, Web Workers, Node tests and Tauri WebViews.
 */
export const runAsciiMosaic = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const cellSize = options.asciiCellSize;
  const ramp = Array.from(options.asciiRamp.length >= 2 ? options.asciiRamp : DEFAULT_ASCII_RAMP);
  const orderedPalette = options.palette?.length ? paletteByLuminance(options.palette) : null;
  const ink: RGB = orderedPalette?.[0] ?? [0, 0, 0];
  const paper: RGB = orderedPalette?.[orderedPalette.length - 1] ?? [255, 255, 255];
  const thresholdBias = options.threshold - 128;

  for (let cellY = 0; cellY < height; cellY += cellSize) {
    for (let cellX = 0; cellX < width; cellX += cellSize) {
      let total = 0;
      let count = 0;
      for (let dy = 0; dy < cellSize && cellY + dy < height; dy++) {
        for (let dx = 0; dx < cellSize && cellX + dx < width; dx++) {
          const offset = ((cellY + dy) * width + cellX + dx) * 4;
          const [red, green, blue] = sourceRgb(source, offset, options.invert);
          total += luminance(red, green, blue);
          count++;
        }
      }
      const value = clamp(total / Math.max(1, count) + thresholdBias, 0, 255);
      const rampIndex = Math.round((value / 255) * (ramp.length - 1));
      const character = ramp[rampIndex] ?? " ";
      for (let dy = 0; dy < cellSize && cellY + dy < height; dy++) {
        const glyphY = Math.min(6, Math.floor((dy / cellSize) * 7));
        for (let dx = 0; dx < cellSize && cellX + dx < width; dx++) {
          const glyphX = Math.min(4, Math.floor((dx / cellSize) * 5));
          const offset = ((cellY + dy) * width + cellX + dx) * 4;
          writeRgb(output, offset, glyphBit(character, glyphX, glyphY) ? ink : paper);
        }
      }
    }
  }
  return output;
};
