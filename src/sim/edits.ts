import { GRAIN_CLASSES, type PerClass } from "./params";
import { CATTAIL, GRASS, PLANT_TYPES, SEDGE, SHRUB, type Vegetation, WILLOW } from "./vegetation";
import type { World } from "./world";

/** Texture of soil the player places with the fill tool (compacted loam). */
const FILL_TEXTURE: Readonly<PerClass> = [0.35, 0.4, 0.245, 0.005, 0];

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
  forEachInBrush(world, cx, cy, radius, (i, wgt) => world.soil.deposit(i, FILL_TEXTURE, epoch, depth * wgt));
}

/** Rock-layer thickness one poured rock adds where it comes to rest (m): a boulder plus its voids. */
export const ROCK_PARCEL = 0.25;
/** Poured rock tumbles off anything steeper than this fraction of loose rock's repose slope. */
const ROLL_FRACTION = 0.8;
const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * The cells a rock dropped on cell `start` tumbles through, ending where it comes to rest. It
 * rolls on while resting where it is would leave a slope steeper than poured rock stands,
 * picking among the too-steep neighbours in proportion to how steep. So rock poured on a
 * headcut lip runs down the face into the pool, and piles build at their angle of repose.
 * Doesn't change the world.
 */
export function rockPath(world: World, start: number, rand: () => number = Math.random, wood = false): number[] {
  const W = world.width;
  const p = world.params;
  const maxSlope = ROLL_FRACTION * (wood ? p.woodRepose : p.rockRepose);
  const path = [start];
  let i = start;
  const steep: number[] = [];
  const excess: number[] = [];
  for (let step = 0; step < 4 * (W + world.height); step++) {
    const x = i % W;
    const y = (i - x) / W;
    const top = world.ground(i) + ROCK_PARCEL;
    steep.length = excess.length = 0;
    let total = 0;
    for (const [ox, oy, dist] of NEIGHBOURS) {
      const nx = x + ox;
      const ny = y + oy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= world.height) continue;
      const n = ny * W + nx;
      const e = (top - world.ground(n)) / (dist * world.params.dx) - maxSlope;
      if (e <= 0) continue;
      steep.push(n);
      excess.push(e);
      total += e;
    }
    if (total === 0) break;
    let pick = rand() * total;
    let k = 0;
    while (k < steep.length - 1 && pick >= excess[k]) pick -= excess[k++];
    i = steep[k];
    path.push(i);
  }
  return path;
}

/**
 * Where the next rock poured from a brush at (cx, cy) lands: at random among the lowest cells
 * within `radius`, counting `pending(i)` rocks already on their way to each. A narrow brush
 * still stacks rocks up; a wide one fills its low spots first, so it lays an even, low course.
 */
export function pickPourCell(
  world: World,
  cx: number,
  cy: number,
  radius: number,
  pending: (i: number) => number,
  rand: () => number = Math.random,
): number {
  const cells: number[] = [];
  const height: number[] = [];
  let low = Infinity;
  forEachInBrush(world, cx, cy, radius, (i) => {
    const h = world.ground(i) + pending(i) * ROCK_PARCEL;
    cells.push(i);
    height.push(h);
    low = Math.min(low, h);
  });
  if (cells.length === 0) {
    const x = Math.min(world.width - 1, Math.max(0, Math.round(cx)));
    const y = Math.min(world.height - 1, Math.max(0, Math.round(cy)));
    return y * world.width + x;
  }
  const lowest = cells.filter((_, k) => height[k] <= low + ROCK_PARCEL * 0.5);
  return lowest[Math.min(lowest.length - 1, Math.floor(rand() * lowest.length))];
}

/**
 * Drop one rock on cell `start`: it tumbles downhill (see `rockPath`) and joins the rock layer
 * where it stops. `beforeRest` sees the resting cell before it changes (for undo). Returns the path.
 */
export function dropRock(
  world: World,
  start: number,
  rand: () => number = Math.random,
  beforeRest?: (i: number) => void,
  wood = false,
): number[] {
  const path = rockPath(world, start, rand, wood);
  const rest = path[path.length - 1];
  beforeRest?.(rest);
  addLoose(world, rest, ROCK_PARCEL, wood);
  return path;
}

/** Add `amount` (m) of stone or woody debris to cell i's loose layer, keeping the mix by volume. */
export function addLoose(world: World, i: number, amount: number, wood: boolean): void {
  const r = world.rock[i];
  world.woodShare[i] = (world.woodShare[i] * r + (wood ? amount : 0)) / (r + amount);
  world.rock[i] = r + amount;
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
  const removed = new Float64Array(GRAIN_CLASSES);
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
  const have = removed.reduce((a, b) => a + b, 0);
  if (have <= 0 || need <= 0) return;
  const scale = Math.min(1, have / need);
  for (const [i, delta] of sinks) {
    const k = (delta * scale) / have;
    world.soil.deposit(i, removed, epoch, k);
  }
}

/** Water deeper than this is too deep to plant in (m). */
const PLANTABLE_DEPTH = 0.8;
/** A willow stake (a cut stem pushed into wet ground) starts this many times a seedling's size. */
const STAKE = 20;

/**
 * Plant natives suited to the spot (not on rock): cattail plugs in shallow water; sedge plugs
 * and willow stakes on wet ground; grass seed and shrub seedlings on dry ground. `amount` is
 * the fraction of a full herb stand added at the brush centre. They still need water to survive.
 */
export function plant(world: World, vegetation: Vegetation, cx: number, cy: number, radius: number, amount: number): void {
  const add = (k: number, i: number, share: number) => {
    const t = PLANT_TYPES[k];
    const b = vegetation.biomass[k];
    const kg = Math.min(t.maxBiomass - b[i], share * t.maxBiomass);
    if (kg <= 0) return;
    if (t.stemMass <= 0) {
      b[i] += kg;
      return;
    }
    // Woody plantings start in the understory (they join the stand as they grow).
    vegetation.regenBiomass[k][i] += kg;
    vegetation.regenStems[k][i] += kg / (t.seedlingMass * (k === WILLOW ? STAKE : 1));
  };
  forEachInBrush(world, cx, cy, radius, (i, wgt) => {
    const depth = world.surfaceDepth(i);
    if (world.rock[i] > 0.05 || depth > PLANTABLE_DEPTH) return;
    const a = amount * wgt;
    if (depth > 0.05) add(CATTAIL, i, a * 0.5);
    else if (vegetation.isWet(i)) {
      add(SEDGE, i, a);
      add(WILLOW, i, a * 0.02);
    } else {
      add(GRASS, i, a);
      add(SHRUB, i, a * 0.02);
    }
  });
  vegetation.updateCover();
}

/** Add a spring at the cell, or remove the nearest spring within `radius` if one is there. */
export function toggleSource(world: World, x: number, y: number, radius: number, rate: number): void {
  // The map's inlet isn't a spring the player placed; leave it alone.
  const near = world.sources.findIndex((s) => !s.inlet && Math.hypot(s.x - x, s.y - y) <= radius);
  if (near >= 0) world.sources.splice(near, 1);
  else world.sources.push({ x, y, rate });
}
