/*
 * Ordered and stochastic algorithms derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: deterministic seeds and DOM-free processing.
 */

import type { ClassicAlgorithmContext, RGB } from "../types";
import { clamp, hashNoise, luminance, mulberry32, paletteColorForLevel, sourceRgb, writeGray, writeRgb } from "../utils";

const BAYER_2 = [0, 2, 3, 1] as const;
const BAYER_4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
] as const;
const BAYER_8 = [
  0, 32, 8, 40, 2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
] as const;

const buildBayer = (size: number): readonly number[] => {
  if (size === 2) return BAYER_2;
  if (size === 4) return BAYER_4;
  if (size === 8) return BAYER_8;
  let matrix: number[] = [0];
  let currentSize = 1;
  while (currentSize < size) {
    const nextSize = currentSize * 2;
    const next = new Array<number>(nextSize * nextSize);
    for (let y = 0; y < currentSize; y++) {
      for (let x = 0; x < currentSize; x++) {
        const value = matrix[y * currentSize + x];
        next[y * nextSize + x] = 4 * value;
        next[y * nextSize + x + currentSize] = 4 * value + 2;
        next[(y + currentSize) * nextSize + x] = 4 * value + 3;
        next[(y + currentSize) * nextSize + x + currentSize] = 4 * value + 1;
      }
    }
    matrix = next;
    currentSize = nextSize;
  }
  return matrix;
};

const binaryColor = (value: number, threshold: number, palette: readonly RGB[] | null): RGB => {
  if (palette?.length) {
    const first = palette[0];
    const last = palette[palette.length - 1];
    return value < threshold ? first : last;
  }
  const byte = value < threshold ? 0 : 255;
  return [byte, byte, byte];
};

const runBayer = (context: ClassicAlgorithmContext, size: number): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const matrix = buildBayer(size);
  const maxCell = size * size - 1;
  const mask = size - 1;
  const thresholdBias = options.threshold - 128;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      const value = luminance(red, green, blue);
      const cell = matrix[(y & mask) * size + (x & mask)] / maxCell;
      if (options.palette?.length) {
        writeRgb(output, offset, paletteColorForLevel(value + thresholdBias, options.palette, cell - 0.5));
      } else {
        const localThreshold = clamp(cell * 255 + thresholdBias, 0, 255);
        writeGray(output, offset, value < localThreshold ? 0 : 255);
      }
    }
  }
  return output;
};

export const runBayer2x2 = (context: ClassicAlgorithmContext): Uint8ClampedArray => runBayer(context, 2);
export const runBayer4x4 = (context: ClassicAlgorithmContext): Uint8ClampedArray => runBayer(context, 4);
export const runBayer8x8 = (context: ClassicAlgorithmContext): Uint8ClampedArray => runBayer(context, 8);
export const runBayer16x16 = (context: ClassicAlgorithmContext): Uint8ClampedArray => runBayer(context, 16);
export const runBayer32x32 = (context: ClassicAlgorithmContext): Uint8ClampedArray => runBayer(context, 32);

const BLUE_NOISE_SIZE = 64;
const BLUE_NOISE_TOTAL = BLUE_NOISE_SIZE * BLUE_NOISE_SIZE;
let blueNoiseRanking: Uint16Array | null = null;

/** Deterministic toroidal best-distance ranking, lazily built once per Worker. */
const getBlueNoiseRanking = (): Uint16Array => {
  if (blueNoiseRanking) return blueNoiseRanking;
  const random = mulberry32(0xb1);
  const chosen = new Uint8Array(BLUE_NOISE_TOTAL);
  const minimumDistance = new Float32Array(BLUE_NOISE_TOTAL);
  minimumDistance.fill(Number.POSITIVE_INFINITY);
  const order = new Uint16Array(BLUE_NOISE_TOTAL);
  let selected = Math.floor(random() * BLUE_NOISE_TOTAL);

  const updateDistances = (selectedIndex: number): void => {
    const selectedX = selectedIndex % BLUE_NOISE_SIZE;
    const selectedY = Math.floor(selectedIndex / BLUE_NOISE_SIZE);
    for (let index = 0; index < BLUE_NOISE_TOTAL; index++) {
      if (chosen[index]) continue;
      const x = index % BLUE_NOISE_SIZE;
      const y = Math.floor(index / BLUE_NOISE_SIZE);
      const rawX = Math.abs(selectedX - x);
      const rawY = Math.abs(selectedY - y);
      const dx = Math.min(rawX, BLUE_NOISE_SIZE - rawX);
      const dy = Math.min(rawY, BLUE_NOISE_SIZE - rawY);
      const distance = dx * dx + dy * dy;
      if (distance < minimumDistance[index]) minimumDistance[index] = distance;
    }
  };

  for (let rank = 0; rank < BLUE_NOISE_TOTAL; rank++) {
    chosen[selected] = 1;
    order[selected] = rank;
    updateDistances(selected);
    if (rank === BLUE_NOISE_TOTAL - 1) break;
    let bestDistance = -1;
    let bestIndex = 0;
    for (let index = 0; index < BLUE_NOISE_TOTAL; index++) {
      if (!chosen[index] && minimumDistance[index] > bestDistance) {
        bestDistance = minimumDistance[index];
        bestIndex = index;
      }
    }
    selected = bestIndex;
  }
  blueNoiseRanking = order;
  return order;
};

export const blueNoiseThreshold = (x: number, y: number): number => {
  const ranking = getBlueNoiseRanking();
  return ranking[(y & 63) * BLUE_NOISE_SIZE + (x & 63)] / (BLUE_NOISE_TOTAL - 1);
};

export const runBlueNoise64x64 = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const thresholdBias = options.threshold - 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      const value = luminance(red, green, blue);
      const cell = blueNoiseThreshold(x, y);
      if (options.palette?.length) {
        writeRgb(output, offset, paletteColorForLevel(value + thresholdBias, options.palette, cell - 0.5));
      } else {
        writeGray(output, offset, value < clamp(cell * 255 + thresholdBias, 0, 255) ? 0 : 255);
      }
    }
  }
  return output;
};

export const runBinaryThreshold = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    const [red, green, blue] = sourceRgb(source, offset, options.invert);
    writeRgb(output, offset, binaryColor(luminance(red, green, blue), options.threshold, options.palette));
  }
  return output;
};

export const runRandomThreshold = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const thresholdBias = options.threshold - 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      const value = luminance(red, green, blue);
      const noise = hashNoise(x, y, options.seed);
      if (options.palette?.length) {
        writeRgb(output, offset, paletteColorForLevel(value + thresholdBias, options.palette, noise - 0.5));
      } else {
        writeGray(output, offset, value < clamp(noise * 255 + thresholdBias, 0, 255) ? 0 : 255);
      }
    }
  }
  return output;
};

export const runDotDiffusionSimple = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      const value = luminance(red, green, blue);
      const localThreshold = ((x & 1) ^ (y & 1)) === 1 ? options.threshold : 255 - options.threshold;
      writeRgb(output, offset, binaryColor(value, localThreshold, options.palette));
    }
  }
  return output;
};

export const runHalftone = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const cellSize = options.halftoneCellSize;
  const dark = options.palette?.[0] ?? ([0, 0, 0] as const);
  const light = options.palette?.[options.palette.length - 1] ?? ([255, 255, 255] as const);

  for (let cellY = 0; cellY < height; cellY += cellSize) {
    for (let cellX = 0; cellX < width; cellX += cellSize) {
      let sum = 0;
      let count = 0;
      for (let dy = 0; dy < cellSize && cellY + dy < height; dy++) {
        for (let dx = 0; dx < cellSize && cellX + dx < width; dx++) {
          const offset = ((cellY + dy) * width + cellX + dx) * 4;
          const [red, green, blue] = sourceRgb(source, offset, options.invert);
          sum += luminance(red, green, blue);
          count++;
        }
      }
      const darkness = 1 - clamp((sum / Math.max(1, count) + (options.threshold - 128)) / 255, 0, 1);
      const radius = Math.sqrt(darkness) * (cellSize * 0.52);
      const center = (cellSize - 1) / 2;
      for (let dy = 0; dy < cellSize && cellY + dy < height; dy++) {
        for (let dx = 0; dx < cellSize && cellX + dx < width; dx++) {
          const distance = Math.hypot(dx - center, dy - center);
          const offset = ((cellY + dy) * width + cellX + dx) * 4;
          writeRgb(output, offset, distance <= radius ? dark : light);
        }
      }
    }
  }
  return output;
};
