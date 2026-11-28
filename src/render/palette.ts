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
/** Darker, bluer crowns of shade-tolerant trees (box elder, ash). */
export const LATE_CANOPY: RGB = [0.19, 0.36, 0.17];
/** Silvery yellow-green willow leaves. */
export const WILLOW_LEAF: RGB = [0.5, 0.6, 0.3];
/** Cattail blades and seed heads. */
export const REED: RGB = [0.55, 0.7, 0.3];
export const REED_HEAD: RGB = [0.36, 0.22, 0.12];
/** Sedge meadow: dense, dark olive tussocks. */
export const SEDGE_GREEN: RGB = [0.3, 0.44, 0.2];
/** Swatch per plant type (indexed like PLANT_TYPES) for the plant-community overlay and HUD. */
export const PLANT_COLORS: readonly RGB[] = [
  [0.86, 0.8, 0.45], // grassland: straw gold
  [0.36, 0.62, 0.55], // sedge meadow: blue-green
  [0.2, 0.45, 0.62], // emergent marsh: deep teal
  [0.62, 0.6, 0.4], // desert shrub: sage
  [0.72, 0.82, 0.3], // willow thicket: lime
  [0.22, 0.52, 0.18], // pioneer tree: green
  [0.12, 0.28, 0.12], // shade-tolerant tree: dark green
  [0.78, 0.42, 0.36], // peat moss: sphagnum red
  [0.6, 0.45, 0.25], // bog shrub: leatherleaf bronze
  [0.1, 0.26, 0.24], // bog conifer: blue-black spruce
];

/** Black spruce: blue-black needles. */
export const SPRUCE: RGB = [0.13, 0.27, 0.22];
/** Sagebrush: silvery grey-green. */
export const SAGEBRUSH: RGB = [0.53, 0.6, 0.44];
/** Leatherleaf and Labrador tea: bronze-green evergreen leaves. */
export const BOG_SHRUB_LEAF: RGB = [0.5, 0.45, 0.26];
/** A sphagnum lawn: yellow-green to red. */
export const SPHAGNUM: RGB = [0.66, 0.66, 0.24];
/** Weathered grey wood of standing dead trees. */
export const SNAG: RGB = [0.52, 0.49, 0.45];

/** Bark and broken branches matting the ground under woody debris. */
export const WOOD_DEBRIS_COLOR: RGB = [0.33, 0.25, 0.17];
/** Mud a beaver has just packed into its dam: dark and wet. */
export const FRESH_MUD_COLOR: RGB = [0.2, 0.14, 0.09];
/** A stick a beaver has just peeled of its bark: pale wood. */
export const PEELED_WOOD_COLOR: RGB = [0.86, 0.76, 0.56];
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

/** Stops of the overlays' ramp, low to high: yellow, orange, magenta, purple, indigo (plasma-like). */
const VIVID: readonly RGB[] = [
  [0.94, 0.98, 0.13],
  [0.97, 0.58, 0.25],
  [0.8, 0.28, 0.47],
  [0.49, 0.01, 0.66],
  [0.05, 0.03, 0.53],
];
/** The same stops as a CSS gradient, for the legend. */
export const VIVID_CSS = "linear-gradient(90deg,#f0fa21,#f89440,#cc4778,#7d03a8,#0d0887)";

/**
 * Sequential ramp for overlays, v in [0, 1]: saturated hues nothing in the natural view shares
 * (water is blue, soil and peat brown, plants green), so the overlay reads at a glance.
 */
export function vividColor(v: number, out: RGB): RGB {
  const t = Math.max(0, Math.min(1, v)) * (VIVID.length - 1);
  const k = Math.min(VIVID.length - 2, Math.floor(t));
  const f = t - k;
  for (let c = 0; c < 3; c++) out[c] = VIVID[k][c] + (VIVID[k + 1][c] - VIVID[k][c]) * f;
  return out;
}
