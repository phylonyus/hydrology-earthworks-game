import { CLAY, COBBLE, GRAIN_CLASSES, ORGANIC, SILT } from "./params";
import { LATE_TREE, PLANT_TYPES, TREE, type Vegetation, WILLOW } from "./vegetation";
import type { World } from "./world";

/**
 * What a salmon creek offers the fish, read off the water as it stands (at base flow: the
 * goals don't count a flood). Thresholds are adult chinook and steelhead's, from fish-passage
 * design guidance, rounded.
 */

/** Water at least this deep (m) for adults to swim up... */
export const PASS_DEPTH = 0.24;
/** ...though they will skitter over a short run of this much (m), up to SHALLOW_RUN cells. */
export const SKITTER_DEPTH = 0.12;
export const SHALLOW_RUN = 2;
/** Faster than this (m/s) they can't make headway. */
export const MAX_SPEED = 2.5;
/** A rise in the water surface up to this (m) they swim; up to MAX_LEAP they must leap... */
export const SWIM_RISE = 0.15;
export const MAX_LEAP = 0.45;
/** ...from a pool at least this deep, and LEAP_POOL times the height of the leap. */
export const TAKEOFF_DEPTH = 0.3;
export const LEAP_POOL = 1.25;
/** Spawning: water this deep (m) and this fast (m/s)... (Chinook and steelhead redds want at least
 *  about a quarter metre; there's no ceiling short of a pool, where it's too slow to wash the gravel.) */
export const SPAWN_DEPTH: readonly [number, number] = [0.15, 1.0];
export const SPAWN_SPEED: readonly [number, number] = [0.3, 1.2];
/** ...over a bed whose top SPAWN_BED m is at least this much gravel, at most this much fines. */
export const SPAWN_BED = 0.1;
export const SPAWN_GRAVEL = 0.5;
export const SPAWN_FINES = 0.15;
/** A pool: water at least this deep (m), where adult chinook hold and rest. */
export const POOL_DEPTH = 1.0;
/** Water shallower than this isn't marked as a near miss at spawning (a film over the tailings). */
const NEAR_MISS_DEPTH = 0.05;
/** Channel counts as shaded with this much canopy (0..1) within SHADE_REACH cells of it. */
export const SHADE_CLOSURE = 0.5;
export const SHADE_REACH = 2;
/**
 * Fish come in a few rows up from the map's open south edge (the water draws down over the
 * edge itself, as if over a fall).
 */
const ENTRY_ROWS: readonly [number, number] = [4, 8];

/**
 * What a cell offers for spawning (SalmonSurvey.habitat). Beside the bed and the pool, the near
 * misses name the one thing wrong, so the player knows which way to push: gravel under water too
 * shallow, too slow or too fast; or the right water over a bed of sand and silt, or boulders.
 */
export const HABITAT = {
  NONE: 0,
  SPAWN: 1,
  POOL: 2,
  SHALLOW: 3,
  SLOW: 4,
  FAST: 5,
  FINE: 6,
  BOULDERS: 7,
} as const;

export interface SalmonSurvey {
  /** Cells fish can reach from the creek's mouth (1), and water beside them they can't (2). */
  path: Uint8Array;
  /** Per cell, a {@link HABITAT} code. */
  habitat: Uint8Array;
  /** How far up the map fish get (m above the mouth's row). */
  upstream: number;
  /** Spawning bed in the area (m²). */
  spawning: number;
  /** Pools in the area the fish can reach. */
  pools: number;
  /** Share of the reachable channel in the area that's shaded (0..1). */
  shade: number;
}

const N8: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/** Survey the creek. `area` (1 per cell) is where spawning, pools and shade are counted; fish enter along the open south edge. */
export function surveySalmon(world: World, vegetation: Vegetation, area: Uint8Array | null): SalmonSurvey {
  const W = world.width;
  const H = world.height;
  const n = world.cells;
  const inArea = (i: number) => !area || area[i] === 1;
  const depth = world.water;
  // The solver's speeds: the survey only reads water the hydraulic solver has run (Metrics).
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i++) speed[i] = Math.hypot(world.vx[i], world.vy[i]);
  const path = new Uint8Array(n);

  // Fish move up from the mouth, cell by cell. `run` is the shortest stretch of shallow water
  // just behind them on the best way to each cell.
  const run = new Uint8Array(n).fill(255);
  const queue: number[] = [];
  const entry = (i: number) => depth[i] >= PASS_DEPTH && speed[i] <= MAX_SPEED;
  for (let y = H - ENTRY_ROWS[1]; y < H - ENTRY_ROWS[0]; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (entry(i)) {
        run[i] = 0;
        queue.push(i);
      }
    }
  }
  let head = 0;
  let topRow = H;
  while (head < queue.length) {
    const a = queue[head++];
    const ax = a % W;
    const ay = (a - ax) / W;
    if (ay < topRow) topRow = ay;
    const la = world.waterLevel(a);
    for (const [dx, dy] of N8) {
      const bx = ax + dx;
      const by = ay + dy;
      if (bx < 0 || by < 0 || bx >= W || by >= H) continue;
      const b = by * W + bx;
      const h = depth[b];
      if (h < SKITTER_DEPTH) continue;
      const rise = world.waterLevel(b) - la;
      if (rise > MAX_LEAP) continue;
      if (rise > SWIM_RISE) {
        if (depth[a] < Math.max(TAKEOFF_DEPTH, LEAP_POOL * rise)) continue;
      } else if (speed[b] > MAX_SPEED) continue;
      const r = h >= PASS_DEPTH ? 0 : run[a] + 1;
      if (r > SHALLOW_RUN || r >= run[b]) continue;
      run[b] = r;
      queue.push(b);
    }
  }
  for (let i = 0; i < n; i++) if (run[i] !== 255) path[i] = 1;
  // Water beside the path deep enough to try, that the fish couldn't get into: where they're
  // stopped (not the film along every bank).
  for (let i = 0; i < n; i++) {
    if (path[i] !== 1) continue;
    const x = i % W;
    const y = (i - x) / W;
    for (const [dx, dy] of N8) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (path[j] === 0 && depth[j] >= SKITTER_DEPTH) path[j] = 2;
    }
  }

  // Spawning beds and pools.
  const habitat = new Uint8Array(n);
  const fr = new Float64Array(GRAIN_CLASSES);
  let spawning = 0;
  for (let i = 0; i < n; i++) {
    if (!inArea(i)) continue;
    const h = depth[i];
    if (h >= POOL_DEPTH) {
      habitat[i] = HABITAT.POOL;
      continue;
    }
    if (h < NEAR_MISS_DEPTH) continue;
    const u = speed[i];
    // What's wrong with the water, if anything: depth first (it's what sets the speed).
    const water = h < SPAWN_DEPTH[0] ? HABITAT.SHALLOW : u < SPAWN_SPEED[0] ? HABITAT.SLOW : u > SPAWN_SPEED[1] ? HABITAT.FAST : HABITAT.SPAWN;
    world.soil.surfaceFracs(i, SPAWN_BED, fr);
    // ...and with the bed: boulders aren't gravel.
    const boulders = world.rock[i] > 0.05;
    const gravel = fr[COBBLE] >= SPAWN_GRAVEL && fr[SILT] + fr[CLAY] + fr[ORGANIC] <= SPAWN_FINES;
    const bed = boulders ? HABITAT.BOULDERS : gravel ? HABITAT.SPAWN : HABITAT.FINE;
    // A near miss is one thing wrong; with both wrong, it isn't near.
    if (water !== HABITAT.SPAWN || bed !== HABITAT.SPAWN) {
      if (bed === HABITAT.SPAWN) habitat[i] = water;
      else if (water === HABITAT.SPAWN) habitat[i] = bed;
      continue;
    }
    habitat[i] = HABITAT.SPAWN;
    spawning += world.params.dx * world.params.dx;
  }
  // Pools: patches of deep water the fish can get into.
  let pools = 0;
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (habitat[s] !== HABITAT.POOL || seen[s]) continue;
    let reached = false;
    const stack = [s];
    seen[s] = 1;
    while (stack.length > 0) {
      const i = stack.pop()!;
      if (path[i] === 1) reached = true;
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of N8.slice(0, 4)) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (habitat[j] === HABITAT.POOL && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    if (reached) pools++;
  }

  // Shade over the reachable channel.
  const closure = new Float32Array(n);
  for (const k of [WILLOW, TREE, LATE_TREE]) {
    const t = PLANT_TYPES[k];
    const b = vegetation.biomass[k];
    for (let i = 0; i < n; i++) closure[i] += (b[i] / t.maxBiomass) * t.canopyClosure;
  }
  let channel = 0;
  let shaded = 0;
  for (let i = 0; i < n; i++) {
    if (path[i] !== 1 || !inArea(i)) continue;
    channel++;
    const x = i % W;
    const y = (i - x) / W;
    let best = 0;
    for (let dy = -SHADE_REACH; dy <= SHADE_REACH; dy++) {
      for (let dx = -SHADE_REACH; dx <= SHADE_REACH; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        best = Math.max(best, closure[ny * W + nx]);
      }
    }
    if (best >= SHADE_CLOSURE) shaded++;
  }

  return {
    path,
    habitat,
    upstream: topRow < H ? (H - 1 - topRow) * world.params.dx : 0,
    spawning,
    pools,
    shade: channel > 0 ? shaded / channel : 0,
  };
}
