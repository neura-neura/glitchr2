/*
 * Registry derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: typed stable slugs and Worker-safe runners.
 */

import {
  runAdaptiveFs3x3,
  runAdaptiveFs7x7,
  runAtkinson,
  runBurkes,
  runCustomKernel,
  runFalseFloydSteinberg,
  runFloydSteinberg,
  runJarvisJudiceNinke,
  runOstromoukhov,
  runRiemersma,
  runSierra,
  runSierra24A,
  runSierraLite,
  runStevensonArce,
  runStucki,
  runTwoRowSierra,
} from "./algorithms/error-diffusion";
import {
  runBayer16x16,
  runBayer2x2,
  runBayer32x32,
  runBayer4x4,
  runBayer8x8,
  runBinaryThreshold,
  runBlueNoise64x64,
  runDotDiffusionSimple,
  runHalftone,
  runRandomThreshold,
} from "./algorithms/ordered";
import { runAsciiMosaic } from "./algorithms/ascii";
import { runPosterize, runStipple, runWoodcut } from "./algorithms/artistic";
import type { ClassicAlgorithmDefinition, ClassicAlgorithmId } from "./types";

export const CLASSIC_ALGORITHMS = [
  { id: "floyd-steinberg", legacyId: 1, name: "Floyd–Steinberg", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runFloydSteinberg },
  { id: "false-floyd-steinberg", legacyId: 19, name: "False Floyd–Steinberg", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runFalseFloydSteinberg },
  { id: "atkinson", legacyId: 3, name: "Atkinson", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runAtkinson },
  { id: "sierra-lite", legacyId: 12, name: "Sierra Lite", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runSierraLite },
  { id: "burkes", legacyId: 4, name: "Burkes", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runBurkes },
  { id: "stucki", legacyId: 5, name: "Stucki", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runStucki },
  { id: "sierra", legacyId: 6, name: "Sierra", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runSierra },
  { id: "jarvis-judice-ninke", legacyId: 7, name: "Jarvis–Judice–Ninke", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runJarvisJudiceNinke },
  { id: "two-row-sierra", legacyId: 13, name: "Two-Row Sierra", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runTwoRowSierra },
  { id: "stevenson-arce", legacyId: 14, name: "Stevenson–Arce", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runStevensonArce },
  { id: "ostromoukhov", legacyId: 18, name: "Ostromoukhov", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runOstromoukhov },
  { id: "adaptive-fs-3x3", legacyId: 21, name: "Adaptive FS 3×3", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runAdaptiveFs3x3 },
  { id: "adaptive-fs-7x7", legacyId: 22, name: "Adaptive FS 7×7", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runAdaptiveFs7x7 },
  { id: "sierra-2-4a", legacyId: 23, name: "Sierra 2-4A", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: true, run: runSierra24A },
  { id: "custom-kernel", legacyId: 26, name: "Glitchr Custom 5\u00d73", category: "error-diffusion", supportsPalette: true, supportsSerpentine: true, deterministic: true, realtimeCpu: false, run: runCustomKernel },
  { id: "riemersma", legacyId: 27, name: "Riemersma", category: "error-diffusion", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: false, run: runRiemersma },

  { id: "bayer-2x2", legacyId: 16, name: "Bayer 2×2", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBayer2x2 },
  { id: "bayer-4x4", legacyId: 2, name: "Bayer 4×4", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBayer4x4 },
  { id: "bayer-8x8", legacyId: 8, name: "Bayer 8×8", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBayer8x8 },
  { id: "bayer-16x16", legacyId: 20, name: "Bayer 16×16", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBayer16x16 },
  { id: "bayer-32x32", legacyId: 24, name: "Bayer 32×32", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBayer32x32 },
  { id: "blue-noise-64x64", legacyId: 17, name: "Blue Noise 64×64", category: "ordered", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBlueNoise64x64 },

  { id: "binary-threshold", legacyId: 15, name: "Binary Threshold", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runBinaryThreshold },
  { id: "halftone", legacyId: 9, name: "Halftone", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runHalftone },
  { id: "random-threshold", legacyId: 10, name: "Random Threshold", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runRandomThreshold },
  { id: "dot-diffusion-simple", legacyId: 11, name: "Dot Diffusion (Simple)", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runDotDiffusionSimple },
  { id: "ascii-mosaic", legacyId: 25, name: "ASCII Mosaic", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runAsciiMosaic },
  { id: "posterize", legacyId: 28, name: "Posterize", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runPosterize },
  { id: "woodcut", legacyId: 29, name: "Woodcut", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: false, run: runWoodcut },
  { id: "stipple", legacyId: 30, name: "Stipple", category: "artistic", supportsPalette: true, supportsSerpentine: false, deterministic: true, realtimeCpu: true, run: runStipple },
] as const satisfies readonly ClassicAlgorithmDefinition[];

const definitionsById = new Map<ClassicAlgorithmId, ClassicAlgorithmDefinition>(
  CLASSIC_ALGORITHMS.map((definition) => [definition.id, definition]),
);
const definitionsByLegacyId = new Map<number, ClassicAlgorithmDefinition>(
  CLASSIC_ALGORITHMS.map((definition) => [definition.legacyId, definition]),
);

export const getClassicAlgorithm = (
  id: ClassicAlgorithmId | number,
): ClassicAlgorithmDefinition | undefined =>
  typeof id === "number" ? definitionsByLegacyId.get(id) : definitionsById.get(id);

export const resolveClassicAlgorithmId = (id: ClassicAlgorithmId | number): ClassicAlgorithmId => {
  const definition = getClassicAlgorithm(id);
  if (!definition) throw new RangeError(`Unknown classic algorithm: ${String(id)}`);
  return definition.id;
};
