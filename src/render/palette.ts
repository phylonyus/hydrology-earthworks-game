/** Shared material colours (linear-ish RGB in 0..1) used by terrain, walls, and cross-sections. */

export type RGB = [number, number, number];

export const SAND_COLOR: RGB = [0.86, 0.74, 0.5];
export const SILT_COLOR: RGB = [0.58, 0.5, 0.4];
export const CLAY_COLOR: RGB = [0.62, 0.43, 0.33];
export const ROCK_COLOR: RGB = [0.48, 0.47, 0.45];
export const BEDROCK_COLOR: RGB = [0.36, 0.34, 0.36];
/** Shrub foliage: dry-season and well-watered ends. */
export const VEG_DRY: RGB = [0.47, 0.5, 0.26];
export const VEG_LUSH: RGB = [0.24, 0.42, 0.16];
/** Grass layer: cured straw when dormant, green when growing. */
export const GRASS_STRAW: RGB = [0.86, 0.79, 0.56];
export const GRASS_GREEN: RGB = [0.45, 0.6, 0.22];
/** Cured grass lying on the ground: brighter and more golden than desert soil. */
export const CURED_GRASS: RGB = [0.92, 0.8, 0.42];
/** Leaf litter and shade under trees. */
export const LITTER: RGB = [0.35, 0.36, 0.22];
/** Tree canopy foliage. */
export const CANOPY: RGB = [0.27, 0.45, 0.17];
/** Weathered grey wood of standing dead trees. */
export const SNAG: RGB = [0.52, 0.49, 0.45];

/** Bark and broken branches matting the ground under woody debris. */
export const WOOD_DEBRIS_COLOR: RGB = [0.33, 0.25, 0.17];
/** Cobbles of a buried rock pile, as they show in a cut bank or once re-exposed. */
export const COBBLE_COLOR: RGB = [0.5, 0.49, 0.46];
/** Humus: dark brown. A few percent organic matter visibly darkens a soil. */
export const HUMUS_COLOR: RGB = [0.24, 0.17, 0.11];
/** How strongly organic matter darkens: fraction of the way to humus per unit organic fraction. */
const HUMUS_STRENGTH = 7;

/**
 * Colour of soil whose class fractions (sand, silt, clay, organic, cobble) start at frac[o], written
 * into out. Minerals mix by fraction; organic matter darkens far beyond its share.
 */
export function soilColor(frac: ArrayLike<number>, o: number, out: RGB): RGB {
  const f0 = frac[o];
  const f1 = frac[o + 1];
  const f2 = frac[o + 2];
  const f4 = frac[o + 4];
  const mineral = f0 + f1 + f2 + f4 || 1;
  const t = Math.min(0.75, frac[o + 3] * HUMUS_STRENGTH);
  for (let c = 0; c < 3; c++) {
    const m = (f0 * SAND_COLOR[c] + f1 * SILT_COLOR[c] + f2 * CLAY_COLOR[c] + f4 * COBBLE_COLOR[c]) / mineral;
    out[c] = m + (HUMUS_COLOR[c] - m) * t;
  }
  return out;
}

export function cssColor(c: RGB): string {
  return `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
}

/** Diverging red (erosion) / blue (deposition) ramp for v in [-1, 1]. */
export function divergingColor(v: number, out: RGB): RGB {
  const t = Math.max(-1, Math.min(1, v));
  if (t < 0) {
    const a = -t;
    out[0] = 0.95 - 0.1 * a;
    out[1] = 0.95 - 0.7 * a;
    out[2] = 0.92 - 0.72 * a;
  } else {
    out[0] = 0.95 - 0.8 * t;
    out[1] = 0.95 - 0.5 * t;
    out[2] = 0.92 - 0.1 * t;
  }
  return out;
}

/** Sequential light-to-dark blue ramp for v in [0, 1]. */
export function sequentialColor(v: number, out: RGB): RGB {
  const t = Math.max(0, Math.min(1, v));
  out[0] = 0.93 - 0.85 * t;
  out[1] = 0.95 - 0.6 * t;
  out[2] = 0.97 - 0.35 * t;
  return out;
}
