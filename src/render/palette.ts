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
/** Leaf litter and shade under trees. */
export const LITTER: RGB = [0.35, 0.36, 0.22];
/** Tree canopy foliage. */
export const CANOPY: RGB = [0.27, 0.45, 0.17];

/** Colour of soil with grain fractions f0 (sand), f1 (silt), f2 (clay), written into out. */
export function soilColor(f0: number, f1: number, f2: number, out: RGB): RGB {
  out[0] = f0 * SAND_COLOR[0] + f1 * SILT_COLOR[0] + f2 * CLAY_COLOR[0];
  out[1] = f0 * SAND_COLOR[1] + f1 * SILT_COLOR[1] + f2 * CLAY_COLOR[1];
  out[2] = f0 * SAND_COLOR[2] + f1 * SILT_COLOR[2] + f2 * CLAY_COLOR[2];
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
