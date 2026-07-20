/*
 * Classic engine derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026.
 */

export { processImageData, normalizeClassicOptions } from "./process";
export { CLASSIC_ALGORITHMS, getClassicAlgorithm, resolveClassicAlgorithmId } from "./registry";
export { CLASSIC_PALETTES, findClassicPalette } from "./palettes";
export { DEFAULT_ASCII_RAMP } from "./algorithms/ascii";
export { blueNoiseThreshold } from "./algorithms/ordered";
export { ClassicWorkerClient, createClassicWorkerClient } from "./worker-client";
export type { ClassicWorkerLike, ClassicWorkerProcessConfig } from "./worker-client";
export type {
  ClassicAlgorithmCategory,
  ClassicAlgorithmContext,
  ClassicAlgorithmDefinition,
  ClassicAlgorithmId,
  ClassicAlgorithmRunner,
  ClassicImageData,
  ClassicPalette,
  ClassicProcessOptions,
  ClassicWorkerErrorResponse,
  ClassicWorkerProcessRequest,
  ClassicWorkerRequest,
  ClassicWorkerResponse,
  ClassicWorkerSuccessResponse,
  NormalizedClassicProcessOptions,
  RGB,
} from "./types";
