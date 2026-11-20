import { GRASS, PLANT_TYPES, SHRUB, type Vegetation } from "./vegetation";
import type { World } from "./world";

/** Texture of soil the player places with the fill tool (compacted loam). */
const FILL_TEXTURE: readonly [number, number, number] = [0.35, 0.4, 0.25];

/**
 * Visit cells within `radius` (cells) of the fractional cell position (cx, cy) with a smooth
 * falloff weight in (0, 1].
 */
export function forEachInBrush(
  world: World,
  cx: number,
  cy: number,
  radius: number,
  fn: (i: number, weight: number) => void,
): void {
  const r = Math.max(0.5, radius);
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(world.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(world.height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
      if (d2 >= 1) continue;
      const t = 1 - d2;
      fn(y * world.width + x, t * t);
    }
  }
}

/** Remove material: loose rock first, then soil. `depth` is the peak removal (m). */
export function dig(world: World, cx: number, cy: number, radius: number, depth: number): void {
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    let a = depth * wgt;
    const r = Math.min(world.rock[i], a);
    world.rock[i] -= r;
    a -= r;
    if (a > 0) world.soil.remove(i, a, null);
  });
}

/** Add compacted fill soil. */
export function fill(world: World, cx: number, cy: number, radius: number, depth: number, epoch: number): void {
  const [s, si, c] = FILL_TEXTURE;
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    const a = depth * wgt;
    world.soil.deposit(i, a * s, a * si, a * c, epoch);
  });
}

/** Pile loose rock. */
export function placeRock(world: World, cx: number, cy: number, radius: number, depth: number): void {
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    world.rock[i] += depth * wgt;
  });
}

/**
 * Relax ground toward the local mean (moves soil, conserving it), for shaping berms and swales.
 * `strength` in (0, 1] is the fraction of the gap closed at the brush centre.
 */
export function smooth(world: World, cx: number, cy: number, radius: number, strength: number, epoch: number): void {
  const targets: Array<[number, number]> = [];
  let mean = 0;
  let wsum = 0;
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    mean += world.soilTop(i) * wgt;
    wsum += wgt;
    targets.push([i, wgt]);
  });
  if (wsum === 0) return;
  mean /= wsum;
  const removed = new Float64Array(3);
  const sinks: Array<[number, number]> = [];
  let need = 0;
  for (const [i, wgt] of targets) {
    const delta = (mean - world.soilTop(i)) * strength * wgt;
    if (delta < 0) world.soil.remove(i, -delta, removed);
    else if (delta > 0) {
      sinks.push([i, delta]);
      need += delta;
    }
  }
  const have = removed[0] + removed[1] + removed[2];
  if (have <= 0 || need <= 0) return;
  const scale = Math.min(1, have / need);
  for (const [i, delta] of sinks) {
    const k = (delta * scale) / have;
    world.soil.deposit(i, removed[0] * k, removed[1] * k, removed[2] * k, epoch);
  }
}

/**
 * Seed and plant natives (not on rock or under water): mostly grass, plus shrub seedlings.
 * `amount` is the fraction of a full grass stand added at the brush centre. They still need
 * water to survive.
 */
export function plant(world: World, vegetation: Vegetation, cx: number, cy: number, radius: number, amount: number): void {
  const grass = vegetation.biomass[GRASS];
  const shrub = vegetation.biomass[SHRUB];
  const grassMax = PLANT_TYPES[GRASS].maxBiomass;
  const shrubMax = PLANT_TYPES[SHRUB].maxBiomass;
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    if (world.rock[i] > 0.05 || world.surfaceDepth(i) > 0.05) return;
    grass[i] = Math.min(grassMax, grass[i] + amount * wgt * grassMax);
    shrub[i] = Math.min(shrubMax, shrub[i] + amount * wgt * shrubMax * 0.02);
  });
  vegetation.updateCover();
}

/** Add a spring at the cell, or remove the nearest spring within `radius` if one is there. */
export function toggleSource(world: World, x: number, y: number, radius: number, rate: number): void {
  const near = world.sources.findIndex((s) => Math.hypot(s.x - x, s.y - y) <= radius);
  if (near >= 0) world.sources.splice(near, 1);
  else world.sources.push({ x, y, rate });
}
