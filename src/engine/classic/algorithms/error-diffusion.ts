/*
 * Error-diffusion algorithms derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: DOM-free, consistent RGB/luminance and alpha semantics.
 */

import type { ClassicAlgorithmContext, RGB } from "../types";
import { clamp, luminance, nearestPaletteColor, nextPowerOfTwo, sourceRgb, writeRgb } from "../utils";

interface DiffusionTap {
  readonly dx: number;
  readonly dy: number;
  readonly weight: number;
}

interface DiffusionKernel {
  readonly taps: readonly DiffusionTap[];
  readonly divisor: number;
}

const FLOYD_STEINBERG: DiffusionKernel = {
  divisor: 16,
  taps: [
    { dx: 1, dy: 0, weight: 7 },
    { dx: -1, dy: 1, weight: 3 },
    { dx: 0, dy: 1, weight: 5 },
    { dx: 1, dy: 1, weight: 1 },
  ],
};

const FALSE_FLOYD_STEINBERG: DiffusionKernel = {
  divisor: 8,
  taps: [
    { dx: 1, dy: 0, weight: 3 },
    { dx: 0, dy: 1, weight: 3 },
    { dx: 1, dy: 1, weight: 2 },
  ],
};

const ATKINSON: DiffusionKernel = {
  divisor: 8,
  taps: [
    { dx: 1, dy: 0, weight: 1 },
    { dx: 2, dy: 0, weight: 1 },
    { dx: -1, dy: 1, weight: 1 },
    { dx: 0, dy: 1, weight: 1 },
    { dx: 1, dy: 1, weight: 1 },
    { dx: 0, dy: 2, weight: 1 },
  ],
};

const SIERRA_LITE: DiffusionKernel = {
  divisor: 4,
  taps: [
    { dx: 1, dy: 0, weight: 2 },
    { dx: -1, dy: 1, weight: 1 },
    { dx: 0, dy: 1, weight: 1 },
  ],
};

const BURKES: DiffusionKernel = {
  divisor: 32,
  taps: [
    { dx: 1, dy: 0, weight: 8 }, { dx: 2, dy: 0, weight: 4 },
    { dx: -2, dy: 1, weight: 2 }, { dx: -1, dy: 1, weight: 4 },
    { dx: 0, dy: 1, weight: 8 }, { dx: 1, dy: 1, weight: 4 },
    { dx: 2, dy: 1, weight: 2 },
  ],
};

const STUCKI: DiffusionKernel = {
  divisor: 42,
  taps: [
    { dx: 1, dy: 0, weight: 8 }, { dx: 2, dy: 0, weight: 4 },
    { dx: -2, dy: 1, weight: 2 }, { dx: -1, dy: 1, weight: 4 },
    { dx: 0, dy: 1, weight: 8 }, { dx: 1, dy: 1, weight: 4 }, { dx: 2, dy: 1, weight: 2 },
    { dx: -2, dy: 2, weight: 1 }, { dx: -1, dy: 2, weight: 2 },
    { dx: 0, dy: 2, weight: 4 }, { dx: 1, dy: 2, weight: 2 }, { dx: 2, dy: 2, weight: 1 },
  ],
};

const SIERRA: DiffusionKernel = {
  divisor: 32,
  taps: [
    { dx: 1, dy: 0, weight: 5 }, { dx: 2, dy: 0, weight: 3 },
    { dx: -2, dy: 1, weight: 2 }, { dx: -1, dy: 1, weight: 4 },
    { dx: 0, dy: 1, weight: 5 }, { dx: 1, dy: 1, weight: 4 }, { dx: 2, dy: 1, weight: 2 },
    { dx: -1, dy: 2, weight: 2 }, { dx: 0, dy: 2, weight: 3 }, { dx: 1, dy: 2, weight: 2 },
  ],
};

const JARVIS_JUDICE_NINKE: DiffusionKernel = {
  divisor: 48,
  taps: [
    { dx: 1, dy: 0, weight: 7 }, { dx: 2, dy: 0, weight: 5 },
    { dx: -2, dy: 1, weight: 3 }, { dx: -1, dy: 1, weight: 5 },
    { dx: 0, dy: 1, weight: 7 }, { dx: 1, dy: 1, weight: 5 }, { dx: 2, dy: 1, weight: 3 },
    { dx: -2, dy: 2, weight: 1 }, { dx: -1, dy: 2, weight: 3 },
    { dx: 0, dy: 2, weight: 5 }, { dx: 1, dy: 2, weight: 3 }, { dx: 2, dy: 2, weight: 1 },
  ],
};

const TWO_ROW_SIERRA: DiffusionKernel = {
  divisor: 16,
  taps: [
    { dx: 1, dy: 0, weight: 4 }, { dx: 2, dy: 0, weight: 3 },
    { dx: -2, dy: 1, weight: 1 }, { dx: -1, dy: 1, weight: 2 },
    { dx: 0, dy: 1, weight: 3 }, { dx: 1, dy: 1, weight: 2 }, { dx: 2, dy: 1, weight: 1 },
  ],
};

const STEVENSON_ARCE: DiffusionKernel = {
  divisor: 200,
  taps: [
    { dx: 2, dy: 0, weight: 32 },
    { dx: -3, dy: 1, weight: 12 }, { dx: -1, dy: 1, weight: 26 },
    { dx: 1, dy: 1, weight: 30 }, { dx: 3, dy: 1, weight: 16 },
    { dx: -2, dy: 2, weight: 12 }, { dx: 0, dy: 2, weight: 26 }, { dx: 2, dy: 2, weight: 12 },
    { dx: -3, dy: 3, weight: 5 }, { dx: -1, dy: 3, weight: 12 },
    { dx: 1, dy: 3, weight: 12 }, { dx: 3, dy: 3, weight: 5 },
  ],
};

const SIERRA_2_4A = SIERRA_LITE;

const createWorkBuffer = (context: ClassicAlgorithmContext): Float32Array => {
  const work = new Float32Array(context.width * context.height * 3);
  for (let pixel = 0, sourceOffset = 0, workOffset = 0; pixel < context.width * context.height; pixel++, sourceOffset += 4, workOffset += 3) {
    const [red, green, blue] = sourceRgb(context.source, sourceOffset, context.options.invert);
    work[workOffset] = red;
    work[workOffset + 1] = green;
    work[workOffset + 2] = blue;
  }
  return work;
};

const quantizePixel = (
  red: number,
  green: number,
  blue: number,
  threshold: number,
  palette: readonly RGB[] | null,
): RGB => {
  if (palette?.length) {
    const bias = (threshold - 128) * 0.5;
    return nearestPaletteColor(
      clamp(red + bias, 0, 255),
      clamp(green + bias, 0, 255),
      clamp(blue + bias, 0, 255),
      palette,
    );
  }
  const value = luminance(red, green, blue) < threshold ? 0 : 255;
  return [value, value, value];
};

const diffuseKernel = (
  context: ClassicAlgorithmContext,
  kernel: DiffusionKernel,
  localThresholds?: Float32Array,
): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const work = createWorkBuffer(context);
  const strength = clamp(options.errorDiffusionStrength / 100, 0, 2);

  for (let y = 0; y < height; y++) {
    const rightToLeft = options.serpentine && (y & 1) === 1;
    for (let step = 0; step < width; step++) {
      const x = rightToLeft ? width - 1 - step : step;
      const pixel = y * width + x;
      const workOffset = pixel * 3;
      const outputOffset = pixel * 4;
      const red = work[workOffset];
      const green = work[workOffset + 1];
      const blue = work[workOffset + 2];
      const threshold = localThresholds?.[pixel] ?? options.threshold;
      const quantized = quantizePixel(red, green, blue, threshold, options.palette);
      writeRgb(output, outputOffset, quantized);

      const errorRed = (red - quantized[0]) * strength;
      const errorGreen = (green - quantized[1]) * strength;
      const errorBlue = (blue - quantized[2]) * strength;

      for (const tap of kernel.taps) {
        const targetX = x + (rightToLeft ? -tap.dx : tap.dx);
        const targetY = y + tap.dy;
        if (targetX < 0 || targetX >= width || targetY < 0 || targetY >= height) continue;
        const targetOffset = (targetY * width + targetX) * 3;
        const factor = tap.weight / kernel.divisor;
        work[targetOffset] += errorRed * factor;
        work[targetOffset + 1] += errorGreen * factor;
        work[targetOffset + 2] += errorBlue * factor;
      }
    }
  }
  return output;
};

const meanThresholdMap = (context: ClassicAlgorithmContext, radius: number): Float32Array => {
  const { width, height, source, options } = context;
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      rowSum += luminance(red, green, blue);
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
    }
  }

  const result = new Float32Array(width * height);
  const bias = options.threshold - 128;
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius);
      const right = Math.min(width - 1, x + radius);
      const sum = integral[(bottom + 1) * stride + right + 1]
        - integral[top * stride + right + 1]
        - integral[(bottom + 1) * stride + left]
        + integral[top * stride + left];
      result[y * width + x] = clamp(sum / ((right - left + 1) * (bottom - top + 1)) + bias, 0, 255);
    }
  }
  return result;
};

export const runFloydSteinberg = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, FLOYD_STEINBERG);

export const runFalseFloydSteinberg = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, FALSE_FLOYD_STEINBERG);

export const runAtkinson = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, ATKINSON);

export const runSierraLite = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, SIERRA_LITE);

export const runBurkes = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, BURKES);

export const runStucki = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, STUCKI);

export const runSierra = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, SIERRA);

export const runJarvisJudiceNinke = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, JARVIS_JUDICE_NINKE);

export const runTwoRowSierra = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, TWO_ROW_SIERRA);

export const runStevensonArce = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, STEVENSON_ARCE);

export const runSierra24A = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, SIERRA_2_4A);

export const runAdaptiveFs3x3 = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, FLOYD_STEINBERG, meanThresholdMap(context, 1));

export const runAdaptiveFs7x7 = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, FLOYD_STEINBERG, meanThresholdMap(context, 3));

export const runOstromoukhov = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const work = createWorkBuffer(context);
  const strength = clamp(options.errorDiffusionStrength / 100, 0, 2);
  const kernels = [
    [7, 3, 5, 1],
    [5, 3, 3, 1],
    [4, 3, 2, 1],
    [3, 2, 2, 1],
    [2, 2, 1, 1],
  ] as const;

  for (let y = 0; y < height; y++) {
    const rightToLeft = options.serpentine && (y & 1) === 1;
    for (let step = 0; step < width; step++) {
      const x = rightToLeft ? width - 1 - step : step;
      const pixel = y * width + x;
      const workOffset = pixel * 3;
      const red = work[workOffset];
      const green = work[workOffset + 1];
      const blue = work[workOffset + 2];
      const quantized = quantizePixel(red, green, blue, options.threshold, options.palette);
      writeRgb(output, pixel * 4, quantized);
      const lum = luminance(red, green, blue);
      const weights = kernels[Math.min(4, Math.max(0, Math.floor(lum / 51)))];
      const divisor = weights[0] + weights[1] + weights[2] + weights[3];
      const direction = rightToLeft ? -1 : 1;
      const targets = [
        [x + direction, y],
        [x + direction * 2, y],
        [x, y + 1],
        [x + direction, y + 1],
      ] as const;
      for (let index = 0; index < targets.length; index++) {
        const [targetX, targetY] = targets[index];
        if (targetX < 0 || targetX >= width || targetY >= height) continue;
        const targetOffset = (targetY * width + targetX) * 3;
        const factor = (weights[index] / divisor) * strength;
        work[targetOffset] += (red - quantized[0]) * factor;
        work[targetOffset + 1] += (green - quantized[1]) * factor;
        work[targetOffset + 2] += (blue - quantized[2]) * factor;
      }
    }
  }
  return output;
};

const customKernelFromOptions = (context: ClassicAlgorithmContext): DiffusionKernel => {
  const matrix = context.options.customKernel;
  const divisor = context.options.customKernelDivisor;
  if (!matrix?.length || !Number.isFinite(divisor) || divisor === 0) return FLOYD_STEINBERG;
  const taps: DiffusionTap[] = [];
  for (let row = 0; row < matrix.length; row++) {
    const values = matrix[row];
    const center = Math.floor(values.length / 2);
    for (let column = 0; column < values.length; column++) {
      const weight = Number(values[column]);
      const dx = column - center;
      if (!Number.isFinite(weight) || weight === 0 || (row === 0 && dx <= 0)) continue;
      taps.push({ dx, dy: row, weight });
    }
  }
  return taps.length > 0 ? { taps, divisor: Math.abs(divisor) } : FLOYD_STEINBERG;
};

export const runCustomKernel = (context: ClassicAlgorithmContext): Uint8ClampedArray =>
  diffuseKernel(context, customKernelFromOptions(context));

const rotateHilbert = (
  size: number,
  x: number,
  y: number,
  rx: number,
  ry: number,
): [number, number] => {
  if (ry !== 0) return [x, y];
  let nextX = x;
  let nextY = y;
  if (rx === 1) {
    nextX = size - 1 - nextX;
    nextY = size - 1 - nextY;
  }
  return [nextY, nextX];
};

const hilbertPoint = (size: number, distance: number): [number, number] => {
  let x = 0;
  let y = 0;
  let remaining = distance;
  for (let scale = 1; scale < size; scale *= 2) {
    const rx = 1 & Math.floor(remaining / 2);
    const ry = 1 & (remaining ^ rx);
    [x, y] = rotateHilbert(scale, x, y, rx, ry);
    x += scale * rx;
    y += scale * ry;
    remaining = Math.floor(remaining / 4);
  }
  return [x, y];
};

export const runRiemersma = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const curveSize = nextPowerOfTwo(Math.max(width, height));
  const bufferSize = 16;
  const weights = [1 / 16, 1 / 8, 1 / 4, 1 / 2] as const;
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const errorRed = new Float32Array(bufferSize);
  const errorGreen = new Float32Array(bufferSize);
  const errorBlue = new Float32Array(bufferSize);
  let bufferPosition = 0;

  for (let distance = 0; distance < curveSize * curveSize; distance++) {
    const [x, y] = hilbertPoint(curveSize, distance);
    if (x >= width || y >= height) continue;
    const offset = (y * width + x) * 4;
    let [red, green, blue] = sourceRgb(source, offset, options.invert);
    for (let index = 0; index < weights.length; index++) {
      const errorIndex = (bufferPosition - index - 1 + bufferSize) % bufferSize;
      const factor = weights[index] / totalWeight;
      red += errorRed[errorIndex] * factor;
      green += errorGreen[errorIndex] * factor;
      blue += errorBlue[errorIndex] * factor;
    }
    const quantized = quantizePixel(red, green, blue, options.threshold, options.palette);
    writeRgb(output, offset, quantized);
    errorRed[bufferPosition] = red - quantized[0];
    errorGreen[bufferPosition] = green - quantized[1];
    errorBlue[bufferPosition] = blue - quantized[2];
    bufferPosition = (bufferPosition + 1) % bufferSize;
  }
  return output;
};

// Exported for targeted tests and future GPU validation fixtures.
export const ERROR_DIFFUSION_KERNELS = {
  floydSteinberg: FLOYD_STEINBERG,
  falseFloydSteinberg: FALSE_FLOYD_STEINBERG,
  atkinson: ATKINSON,
  sierraLite: SIERRA_LITE,
  burkes: BURKES,
  stucki: STUCKI,
  sierra: SIERRA,
  jarvisJudiceNinke: JARVIS_JUDICE_NINKE,
  twoRowSierra: TWO_ROW_SIERRA,
  stevensonArce: STEVENSON_ARCE,
} as const;
