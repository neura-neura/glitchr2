/*
 * Derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: pure pixel and palette utilities.
 */

import type { ClassicImageData, RGB } from "./types";

export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

export const clampByte = (value: number): number => Math.round(clamp(value, 0, 255));

export const luminance = (red: number, green: number, blue: number): number =>
  0.2126 * red + 0.7152 * green + 0.0722 * blue;

export const sourceRgb = (
  data: Uint8ClampedArray,
  offset: number,
  invert: boolean,
): [number, number, number] => {
  if (!invert) return [data[offset], data[offset + 1], data[offset + 2]];
  return [255 - data[offset], 255 - data[offset + 1], 255 - data[offset + 2]];
};

export const normalizedPalette = (palette: readonly RGB[] | null | undefined): readonly RGB[] | null => {
  if (!palette?.length) return null;
  return palette.map(
    ([red, green, blue]) => [clampByte(red), clampByte(green), clampByte(blue)] as const,
  );
};

export const nearestPaletteColor = (
  red: number,
  green: number,
  blue: number,
  palette: readonly RGB[],
): RGB => {
  let best = palette[0] ?? ([0, 0, 0] as const);
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const color of palette) {
    const dr = red - color[0];
    const dg = green - color[1];
    const db = blue - color[2];
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = color;
    }
  }
  return best;
};

const orderedPaletteCache = new WeakMap<readonly RGB[], readonly RGB[]>();

export const paletteByLuminance = (palette: readonly RGB[]): readonly RGB[] => {
  const cached = orderedPaletteCache.get(palette);
  if (cached) return cached;
  const ordered = [...palette].sort((left, right) => luminance(...left) - luminance(...right));
  orderedPaletteCache.set(palette, ordered);
  return ordered;
};

export const paletteColorForLevel = (
  value: number,
  palette: readonly RGB[],
  ditherOffset = 0,
): RGB => {
  if (palette.length === 0) return value < 128 ? ([0, 0, 0] as const) : ([255, 255, 255] as const);
  if (palette.length === 1) return palette[0];
  const sorted = paletteByLuminance(palette);
  const normalized = clamp(value / 255 + ditherOffset / sorted.length, 0, 1);
  return sorted[Math.round(normalized * (sorted.length - 1))];
};

export const writeRgb = (
  output: Uint8ClampedArray,
  offset: number,
  color: RGB,
): void => {
  output[offset] = color[0];
  output[offset + 1] = color[1];
  output[offset + 2] = color[2];
};

export const writeGray = (
  output: Uint8ClampedArray,
  offset: number,
  value: number,
): void => {
  const byte = clampByte(value);
  output[offset] = byte;
  output[offset + 1] = byte;
  output[offset + 2] = byte;
};

/** Re-applies source alpha centrally so every algorithm has identical compositing semantics. */
export const copyAlpha = (source: Uint8ClampedArray, output: Uint8ClampedArray): void => {
  for (let offset = 3; offset < output.length; offset += 4) output[offset] = source[offset];
};

export const assertImageData = (image: ClassicImageData): void => {
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0) {
    throw new RangeError("Image width and height must be positive integers.");
  }
  const expected = image.width * image.height * 4;
  if (image.data.length !== expected) {
    throw new RangeError(`Expected ${expected} RGBA bytes, received ${image.data.length}.`);
  }
};

export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export const hashNoise = (x: number, y: number, seed: number): number => {
  let value = Math.imul(x ^ seed, 0x45d9f3b) ^ Math.imul(y + seed, 0x119de1f3);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
};

export const nextPowerOfTwo = (value: number): number => {
  let result = 1;
  while (result < value) result *= 2;
  return result;
};
