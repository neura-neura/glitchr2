/*
 * Artistic algorithms derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: deterministic, DOM-free and alpha-safe processing.
 */

import type { ClassicAlgorithmContext, RGB } from "../types";
import { clamp, hashNoise, luminance, nearestPaletteColor, paletteByLuminance, sourceRgb, writeGray, writeRgb } from "../utils";

export const runPosterize = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const levels = Math.max(2, Math.min(16, Math.floor(options.threshold / 16) + 2));
  const step = 255 / (levels - 1);

  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    const [red, green, blue] = sourceRgb(source, offset, options.invert);
    if (options.palette?.length) {
      const quantizedRed = Math.round(red / step) * step;
      const quantizedGreen = Math.round(green / step) * step;
      const quantizedBlue = Math.round(blue / step) * step;
      writeRgb(output, offset, nearestPaletteColor(quantizedRed, quantizedGreen, quantizedBlue, options.palette));
    } else {
      writeGray(output, offset, Math.round(luminance(red, green, blue) / step) * step);
    }
  }
  return output;
};

const luminanceBuffer = (context: ClassicAlgorithmContext): Float32Array => {
  const values = new Float32Array(context.width * context.height);
  for (let pixel = 0; pixel < values.length; pixel++) {
    const offset = pixel * 4;
    const [red, green, blue] = sourceRgb(context.source, offset, context.options.invert);
    values[pixel] = luminance(red, green, blue);
  }
  return values;
};

export const runWoodcut = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const gray = luminanceBuffer(context);
  const edges = new Float32Array(width * height);
  let maximumEdge = 0;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const topLeft = gray[(y - 1) * width + x - 1];
      const top = gray[(y - 1) * width + x];
      const topRight = gray[(y - 1) * width + x + 1];
      const left = gray[y * width + x - 1];
      const right = gray[y * width + x + 1];
      const bottomLeft = gray[(y + 1) * width + x - 1];
      const bottom = gray[(y + 1) * width + x];
      const bottomRight = gray[(y + 1) * width + x + 1];
      const gradientX = -topLeft + topRight - 2 * left + 2 * right - bottomLeft + bottomRight;
      const gradientY = -topLeft - 2 * top - topRight + bottomLeft + 2 * bottom + bottomRight;
      const edge = Math.hypot(gradientX, gradientY);
      edges[y * width + x] = edge;
      if (edge > maximumEdge) maximumEdge = edge;
    }
  }

  const orderedPalette = options.palette?.length ? paletteByLuminance(options.palette) : null;
  const dark: RGB = orderedPalette?.[0] ?? [0, 0, 0];
  const light: RGB = orderedPalette?.[orderedPalette.length - 1] ?? [255, 255, 255];
  const edgeStrength = (options.threshold / 255) * 0.8;
  for (let pixel = 0; pixel < gray.length; pixel++) {
    const normalizedEdge = maximumEdge > 0 ? (edges[pixel] / maximumEdge) * 255 : 0;
    const value = clamp(gray[pixel] - normalizedEdge * edgeStrength, 0, 255);
    writeRgb(output, pixel * 4, value >= options.threshold ? light : dark);
  }
  return output;
};

export const runStipple = (context: ClassicAlgorithmContext): Uint8ClampedArray => {
  const { source, width, height, options } = context;
  const output = new Uint8ClampedArray(source);
  const orderedPalette = options.palette?.length ? paletteByLuminance(options.palette) : null;
  const ink: RGB = orderedPalette?.[0] ?? [0, 0, 0];
  const paper: RGB = orderedPalette?.[orderedPalette.length - 1] ?? [255, 255, 255];
  const density = 1 - (options.threshold / 255) * 0.8;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const [red, green, blue] = sourceRgb(source, offset, options.invert);
      const darkness = 1 - luminance(red, green, blue) / 255;
      writeRgb(output, offset, hashNoise(x, y, options.seed) < darkness * density ? ink : paper);
    }
  }
  return output;
};
