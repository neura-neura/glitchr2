/*
 * Palette collection derived from Dithering Studio by Oslo418 and contributors.
 * Copyright 2025 Oslo418. Licensed under Apache-2.0.
 * Modified by Glitchr contributors in 2026: reduced, typed essential palette set.
 */

import type { ClassicPalette } from "./types";

export const CLASSIC_PALETTES = [
  { id: "mono", name: "Monochrome", colors: [[0, 0, 0], [255, 255, 255]] },
  { id: "gray4", name: "Grayscale 4", colors: [[0, 0, 0], [85, 85, 85], [170, 170, 170], [255, 255, 255]] },
  { id: "gray8", name: "Grayscale 8", colors: [[0, 0, 0], [36, 36, 36], [73, 73, 73], [109, 109, 109], [146, 146, 146], [182, 182, 182], [219, 219, 219], [255, 255, 255]] },
  { id: "game-boy", name: "Game Boy", colors: [[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]] },
  { id: "pico-8", name: "PICO-8", colors: [[0, 0, 0], [29, 43, 83], [126, 37, 83], [0, 135, 81], [171, 82, 54], [95, 87, 79], [194, 195, 199], [255, 241, 232], [255, 0, 77], [255, 163, 0], [255, 236, 39], [0, 228, 54], [41, 173, 255], [131, 118, 156], [255, 119, 168], [255, 204, 170]] },
  { id: "cga", name: "CGA", colors: [[0, 0, 0], [0, 0, 170], [0, 170, 0], [0, 170, 170], [170, 0, 0], [170, 0, 170], [170, 85, 0], [170, 170, 170], [85, 85, 85], [85, 85, 255], [85, 255, 85], [85, 255, 255], [255, 85, 85], [255, 85, 255], [255, 255, 85], [255, 255, 255]] },
  { id: "db16", name: "DawnBringer 16", colors: [[20, 12, 28], [68, 36, 52], [48, 52, 109], [78, 74, 78], [133, 76, 48], [52, 101, 36], [208, 70, 72], [117, 113, 97], [89, 125, 206], [210, 125, 44], [133, 149, 161], [109, 170, 44], [210, 170, 153], [109, 194, 202], [218, 212, 94], [222, 238, 214]] },
  { id: "c64", name: "Commodore 64", colors: [[0, 0, 0], [255, 255, 255], [136, 0, 0], [170, 255, 238], [204, 68, 204], [0, 204, 85], [0, 0, 170], [238, 238, 119], [221, 136, 85], [102, 68, 0], [255, 119, 119], [51, 51, 51], [119, 119, 119], [170, 255, 102], [0, 136, 255], [187, 187, 187]] },
  { id: "synthwave", name: "Synthwave", colors: [[15, 5, 32], [45, 26, 61], [138, 9, 93], [255, 0, 128], [0, 212, 255], [42, 252, 255], [255, 255, 255]] },
  { id: "vaporwave", name: "Vaporwave", colors: [[25, 20, 50], [82, 45, 128], [255, 113, 206], [185, 103, 255], [1, 205, 254], [5, 255, 161], [255, 251, 150], [255, 255, 255]] },
] as const satisfies readonly ClassicPalette[];

export const findClassicPalette = (id: string | null | undefined): ClassicPalette | null =>
  CLASSIC_PALETTES.find((palette) => palette.id === id) ?? null;
