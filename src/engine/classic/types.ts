/*
 * Derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: typed, DOM-free CPU engine API.
 */

export type RGB = readonly [red: number, green: number, blue: number];

export const CLASSIC_ALGORITHM_IDS = [
  "floyd-steinberg",
  "false-floyd-steinberg",
  "atkinson",
  "sierra-lite",
  "burkes",
  "stucki",
  "sierra",
  "jarvis-judice-ninke",
  "two-row-sierra",
  "stevenson-arce",
  "ostromoukhov",
  "adaptive-fs-3x3",
  "adaptive-fs-7x7",
  "sierra-2-4a",
  "custom-kernel",
  "riemersma",
  "bayer-2x2",
  "bayer-4x4",
  "bayer-8x8",
  "bayer-16x16",
  "bayer-32x32",
  "blue-noise-64x64",
  "binary-threshold",
  "halftone",
  "random-threshold",
  "dot-diffusion-simple",
  "ascii-mosaic",
  "posterize",
  "woodcut",
  "stipple",
] as const;

export type ClassicAlgorithmId = (typeof CLASSIC_ALGORITHM_IDS)[number];
export type ClassicAlgorithmCategory = "error-diffusion" | "ordered" | "artistic";

/** A DOM-independent structural equivalent of ImageData. */
export interface ClassicImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface ClassicProcessOptions {
  /** Algorithm slug, or its legacy Dithering Studio numeric id. */
  readonly algorithm: ClassicAlgorithmId | number;
  /** Quantization threshold in the inclusive 0..255 range. */
  readonly threshold?: number;
  /** Invert source luminance before quantization. */
  readonly invert?: boolean;
  /** Alternate scan direction on each row for diffusion algorithms. */
  readonly serpentine?: boolean;
  /** RGB palette. Values are clamped to 0..255; at least two are recommended. */
  readonly palette?: readonly RGB[] | null;
  /** Stable seed used by stochastic algorithms. Change it per frame for animated noise. */
  readonly seed?: number;
  /** Diffused error percentage. 100 is canonical; useful range is 0..150. */
  readonly errorDiffusionStrength?: number;
  /** Custom kernel rows. Row zero is centered on the current pixel. */
  readonly customKernel?: readonly (readonly number[])[] | null;
  readonly customKernelDivisor?: number;
  readonly asciiRamp?: string;
  readonly asciiCellSize?: number;
  readonly halftoneCellSize?: number;
}

export interface NormalizedClassicProcessOptions {
  readonly algorithm: ClassicAlgorithmId;
  readonly threshold: number;
  readonly invert: boolean;
  readonly serpentine: boolean;
  readonly palette: readonly RGB[] | null;
  readonly seed: number;
  readonly errorDiffusionStrength: number;
  readonly customKernel: readonly (readonly number[])[] | null;
  readonly customKernelDivisor: number;
  readonly asciiRamp: string;
  readonly asciiCellSize: number;
  readonly halftoneCellSize: number;
}

export interface ClassicAlgorithmContext {
  readonly source: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly options: NormalizedClassicProcessOptions;
}

export type ClassicAlgorithmRunner = (context: ClassicAlgorithmContext) => Uint8ClampedArray;

export interface ClassicAlgorithmDefinition {
  readonly id: ClassicAlgorithmId;
  readonly legacyId: number;
  readonly name: string;
  readonly category: ClassicAlgorithmCategory;
  readonly supportsPalette: boolean;
  readonly supportsSerpentine: boolean;
  readonly deterministic: boolean;
  /** True when the current CPU implementation is suitable for low-resolution live preview. */
  readonly realtimeCpu: boolean;
  readonly run: ClassicAlgorithmRunner;
}

export interface ClassicPalette {
  readonly id: string;
  readonly name: string;
  readonly colors: readonly RGB[];
}

export interface ClassicWorkerProcessRequest {
  readonly type: "process";
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly data: ArrayBuffer;
  readonly options: ClassicProcessOptions;
  /** Row order of the transferred RGBA buffer. WebGL readPixels uses bottom-left. */
  readonly sourceOrigin?: "top-left" | "bottom-left";
}

export interface ClassicWorkerCancelRequest {
  readonly type: "cancel";
  readonly id?: number;
}

export type ClassicWorkerRequest = ClassicWorkerProcessRequest | ClassicWorkerCancelRequest;

export interface ClassicWorkerSuccessResponse {
  readonly type: "result";
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly data: ArrayBuffer;
  readonly durationMs: number;
}

export interface ClassicWorkerErrorResponse {
  readonly type: "error";
  readonly id: number;
  readonly message: string;
}

export type ClassicWorkerResponse = ClassicWorkerSuccessResponse | ClassicWorkerErrorResponse;
