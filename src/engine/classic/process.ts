/*
 * Processing API derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: validated, pure, Worker-compatible facade.
 */

import { getClassicAlgorithm, resolveClassicAlgorithmId } from "./registry";
import type {
  ClassicImageData,
  ClassicProcessOptions,
  NormalizedClassicProcessOptions,
} from "./types";
import { assertImageData, clamp, copyAlpha, normalizedPalette } from "./utils";
import { DEFAULT_ASCII_RAMP } from "./algorithms/ascii";

export const normalizeClassicOptions = (
  options: ClassicProcessOptions,
): NormalizedClassicProcessOptions => ({
  algorithm: resolveClassicAlgorithmId(options.algorithm),
  threshold: clamp(Number.isFinite(options.threshold) ? (options.threshold ?? 128) : 128, 0, 255),
  invert: options.invert ?? false,
  serpentine: options.serpentine ?? true,
  palette: normalizedPalette(options.palette),
  seed: Number.isFinite(options.seed) ? (options.seed ?? 0x474c4954) >>> 0 : 0x474c4954,
  errorDiffusionStrength: clamp(
    Number.isFinite(options.errorDiffusionStrength) ? (options.errorDiffusionStrength ?? 100) : 100,
    0,
    200,
  ),
  customKernel: options.customKernel ?? null,
  customKernelDivisor: Number.isFinite(options.customKernelDivisor)
    ? (options.customKernelDivisor ?? 16)
    : 16,
  asciiRamp: options.asciiRamp && Array.from(options.asciiRamp).length >= 2
    ? options.asciiRamp
    : DEFAULT_ASCII_RAMP,
  asciiCellSize: Math.round(clamp(
    Number.isFinite(options.asciiCellSize) ? (options.asciiCellSize ?? 10) : 10,
    5,
    64,
  )),
  halftoneCellSize: Math.round(clamp(
    Number.isFinite(options.halftoneCellSize) ? (options.halftoneCellSize ?? 6) : 6,
    2,
    64,
  )),
});

/**
 * Run one classic effect without mutating its input.
 *
 * The returned object is structurally compatible with `ImageData`; construct a browser
 * `ImageData` only at the presentation boundary if one is needed.
 */
export const processImageData = (
  image: ClassicImageData,
  options: ClassicProcessOptions,
): ClassicImageData => {
  assertImageData(image);
  const normalized = normalizeClassicOptions(options);
  const definition = getClassicAlgorithm(normalized.algorithm);
  if (!definition) throw new RangeError(`Unknown classic algorithm: ${normalized.algorithm}`);
  const output = definition.run({
    source: image.data,
    width: image.width,
    height: image.height,
    options: normalized,
  });
  if (!(output instanceof Uint8ClampedArray) || output.length !== image.data.length) {
    throw new Error(`${definition.name} returned an invalid RGBA buffer.`);
  }
  copyAlpha(image.data, output);
  return { data: output, width: image.width, height: image.height };
};
