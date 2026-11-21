import { hash2 } from "./noise";
import type { World } from "./world";

/**
 * Where individual woody plants stand. Biomass and stem density are fields, but the player sees
 * (and beavers fell) individual plants, so both the renderer and the simulation place them the
 * same deterministic way: one candidate spot per SLOT×SLOT block of cells, at a fixed jittered
 * cell, holding a plant when the block's expected stem count beats the spot's hash. Thinning a
 * stand removes the spots with the highest hashes first, so the same plants persist as a stand
 * matures, and a tree that dies turns into the snag drawn at its spot.
 */
export const SLOT = 2;

export interface Spot {
  /** Lattice block. */
  sx: number;
  sy: number;
  /** Cell whose fields the spot reads. */
  i: number;
  /** Position in cells (within cell i). */
  x: number;
  y: number;
  /** Presence threshold in [0, 1): the spot holds a plant when the expected count exceeds it. */
  rank: number;
}

/** The candidate spot of block (sx, sy) for a plant layer (`salt` separates shrubs from trees). */
export function spotAt(world: World, sx: number, sy: number, salt: number): Spot {
  const W = world.width;
  // Anywhere in the block (cell centres are at integers, so cells span ±0.5 around them).
  const x = Math.min(W - 1, sx * SLOT - 0.5 + hash2(sx, sy, 1 + salt) * SLOT);
  const y = Math.min(world.height - 1, sy * SLOT - 0.5 + hash2(sx, sy, 2 + salt) * SLOT);
  const cx = Math.min(W - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(world.height - 1, Math.max(0, Math.round(y)));
  return { sx, sy, i: cy * W + cx, x, y, rank: hash2(sx, sy, 3 + salt) };
}

/** The spot that reads cell i, or null if no spot does. */
export function spotOfCell(world: World, i: number, salt: number): Spot | null {
  const x = i % world.width;
  const y = (i - x) / world.width;
  const s = spotAt(world, Math.floor(x / SLOT), Math.floor(y / SLOT), salt);
  return s.i === i ? s : null;
}

/** Expected plants at a spot for a stem density (stems/m²). */
export function expectedAt(world: World, stemsPerM2: number): number {
  const side = SLOT * world.params.dx;
  return stemsPerM2 * side * side;
}

/** Salts for the plant layers. */
export const SHRUB_SALT = 31;
export const TREE_SALT = 62;

/** Tree height (m) and crown width (m) for a stem's above-ground biomass (kg). */
export function treeHeight(kg: number): number {
  return Math.min(18, 13 * Math.cbrt(kg / 1200));
}
export function crownWidth(kg: number): number {
  return Math.min(11, 7.5 * Math.pow(kg / 1200, 0.4));
}

/** Shrub height (m) and width (m) for a plant's biomass (kg). */
export function shrubHeight(kg: number): number {
  return Math.min(3, 1.6 * Math.cbrt(kg / 12));
}
export function shrubWidth(kg: number): number {
  return Math.min(4, 2 * Math.pow(kg / 12, 0.4));
}
