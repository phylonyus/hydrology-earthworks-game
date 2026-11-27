import { type PerClass, withStones } from "./params";
import { fbm, makeNoise2D, makeRng } from "./noise";
import type { WaterSource, World } from "./world";

/** Fractions of each sediment class (sand, silt, clay, organic). */
type Texture = Readonly<PerClass>;

/** Semi-arid grassland topsoil: a few percent humus. */
const TOPSOIL: Texture = [0.39, 0.41, 0.17, 0.03, 0];
/** Geological strata, cycled upward from bedrock. Alternating textures make exposed banks readable. */
const STRATA: readonly Texture[] = [
  [0.75, 0.18, 0.07, 0, 0], // sand lens
  [0.25, 0.55, 0.2, 0, 0], // silt
  [0.2, 0.3, 0.5, 0, 0], // clay-rich
  [0.55, 0.3, 0.15, 0, 0], // sandy loam
  [0.15, 0.6, 0.25, 0, 0], // silt loam
];
/** Which strata were laid down by running water, and carry gravel. */
const GRAVELLY = [true, false, false, true, false];

/**
 * The upstream inlet as a line of sources across a channel centred on x = cx (row 1), sharing
 * the base flow `rate` and any storm surge with a parabolic profile, deepest mid-channel. A
 * single-cell inlet would jet straight down the grid and carve its own channel.
 */
export function inletAcross(world: World, cx: number, halfWidth: number, rate: number): WaterSource[] {
  const cells: Array<{ x: number; w: number }> = [];
  for (let x = Math.ceil(cx - halfWidth); x <= Math.floor(cx + halfWidth); x++) {
    if (x < 0 || x >= world.width) continue;
    cells.push({ x, w: Math.max(0.05, 1 - ((x - cx) / halfWidth) ** 2) });
  }
  const total = cells.reduce((a, c) => a + c.w, 0);
  return cells.map(({ x, w }) => ({ x, y: 1, rate: (rate * w) / total, inlet: true, share: w / total }));
}

/** How much lower (m) a new way in must be before the flood leaves its old one. */
export const INLET_SWITCH = 0.1;
/**
 * What happens upstream, off the map (a bar shifting, a bank caving in), as a random spread (m)
 * on how low each way in looks to a given flood.
 */
export const INLET_WANDER = 0.15;

/**
 * Before a storm, move a drifting inlet (World.inletDrift) to where the ground along the map edge
 * is lowest: the flood comes down the wash off the map and takes the lowest way in, so as its own
 * deposits build up at one spot it breaks out somewhere lower. With `rand`, each way in looks a
 * little higher or lower to each flood (INLET_WANDER), so it also wanders among ways in that are
 * nearly as low. Returns true if it moved.
 */
export function driftInlet(world: World, rand?: () => number): boolean {
  const d = world.inletDrift;
  if (!d) return false;
  const inlets = world.sources.filter((s) => s.inlet);
  if (inlets.length === 0) return false;
  const W = world.width;
  // Mean ground across the inlet's width, over the first rows it pours onto.
  const lowness = (cx: number) => {
    let sum = 0;
    let n = 0;
    for (let x = Math.ceil(cx - d.halfWidth); x <= Math.floor(cx + d.halfWidth); x++) {
      if (x < 0 || x >= W) continue;
      for (let y = 1; y <= 3; y++, n++) sum += world.ground(y * W + x);
    }
    return n > 0 ? sum / n : Infinity;
  };
  const weight = (s: WaterSource) => s.share ?? 1;
  const total = inlets.reduce((a, s) => a + weight(s), 0);
  const now = inlets.reduce((a, s) => a + s.x * weight(s), 0) / total;
  let best = now;
  let bestZ = lowness(now) - INLET_SWITCH;
  for (let cx = Math.ceil(d.lo); cx <= Math.floor(d.hi); cx++) {
    const z = lowness(cx) + (rand ? INLET_WANDER * (2 * rand() - 1) : 0);
    if (z < bestZ) {
      best = cx;
      bestZ = z;
    }
  }
  if (best === now) return false;
  const rate = inlets.reduce((a, s) => a + s.rate, 0);
  world.sources = [...world.sources.filter((s) => !s.inlet), ...inletAcross(world, best, d.halfWidth, rate)];
  return true;
}

export interface ValleyOptions {
  seed: number;
  /** Elevation drop from upstream (north) to downstream (south) edge (m). */
  longRelief: number;
  /** Height of the valley walls above the floor (m). */
  wallHeight: number;
  /** Depth of the pre-existing gully below the headcut (m). */
  gullyDepth: number;
  /** Fraction of the way down the valley where the gully's headcut sits. */
  headcutAt: number;
  /** Discharge of the creek entering at the north edge (m³/s). */
  inflow: number;
  /** Meander amplitude as a fraction of map width. */
  meander: number;
  /** Number of meander half-waves along the valley. */
  meanderWaves: number;
}

export const defaultValley: ValleyOptions = {
  seed: 7,
  longRelief: 16,
  wallHeight: 22,
  gullyDepth: 1.6,
  headcutAt: 0.45,
  inflow: 0.5,
  meander: 0.09,
  meanderWaves: 2.2,
};

/** Valley options varied from the defaults by seed, so each "new valley" has its own character. */
export function valleyForSeed(seed: number): ValleyOptions {
  if (seed === defaultValley.seed) return defaultValley;
  const rng = makeRng(seed * 7919);
  const between = (a: number, b: number) => a + (b - a) * rng();
  return {
    seed,
    longRelief: between(10, 24),
    wallHeight: between(12, 28),
    gullyDepth: between(1.0, 2.4),
    headcutAt: between(0.3, 0.6),
    inflow: between(0.3, 0.9),
    meander: between(0.03, 0.14),
    meanderWaves: between(1.2, 3.2),
  };
}

/**
 * A degraded dryland valley: meandering floor, a gully incised into its lower half ending
 * at an active headcut, horizontal sedimentary strata under a topsoil, and a creek inflow.
 */
export function generateValley(world: World, opts: ValleyOptions = defaultValley): void {
  const W = world.width;
  const H = world.height;
  const dx = world.params.dx;
  const noise = makeNoise2D(opts.seed);
  const noise2 = makeNoise2D(opts.seed + 101);
  const noise3 = makeNoise2D(opts.seed + 211);
  const halfWidth = W * 0.34;
  const gullyHalfWidth = 3.5 / dx;
  const headcutY = H * opts.headcutAt;

  const axis = (y: number) =>
    W / 2 + W * opts.meander * Math.sin((y / H) * Math.PI * opts.meanderWaves + 0.6) + W * 0.05 * fbm(noise2, y / 40, 3.3, 3);

  const surface = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const cx = axis(y);
    const t = y / (H - 1);
    const base = opts.longRelief * (1 - t);
    for (let x = 0; x < W; x++) {
      const dist = Math.abs(x - cx);
      const u = Math.min(1, dist / halfWidth);
      let z = base + opts.wallHeight * u * u * (3 - 2 * u) * (0.85 + 0.3 * fbm(noise2, x / 50, y / 50, 3));
      z += 2.2 * fbm(noise, x / 45, y / 45, 4) + 0.12 * fbm(noise, x / 6, y / 6, 2);

      // Gully: incised channel below the headcut, a faint swale above it.
      const g = Math.max(0, 1 - (dist / gullyHalfWidth) ** 2);
      if (y > headcutY) {
        const ramp = Math.min(1, (y - headcutY) / (1.5 / dx)); // near-vertical step
        z -= opts.gullyDepth * ramp * Math.sqrt(g);
      } else {
        z -= 0.35 * g;
      }
      surface[y * W + x] = z;
    }
  }

  const topsoil = 0.35;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const top = surface[i];
      const soilDepth = 3.8 + 1.2 * fbm(noise2, x / 30 + 9, y / 30, 2);
      const bed = top - soilDepth;
      world.bedrock[i] = bed;

      // Strata boundaries are near-horizontal surfaces with a gentle dip and warp.
      const bandThickness = 0.7;
      const warp = 0.4 * fbm(noise, x / 70 + 50, y / 70, 2) + y * 0.015;
      const strataTop = top - topsoil;
      // Stones come and go in patches: old gravel bars in the sandy beds, a few in the fine ones.
      const stones = Math.max(0, 0.45 * fbm(noise3, x / 12, y / 12, 3));
      let z = bed;
      let band = Math.floor((z + warp) / bandThickness);
      while (z < strataTop - 1e-4) {
        const next = Math.min(strataTop, (band + 1) * bandThickness - warp);
        const k = ((band % STRATA.length) + STRATA.length) % STRATA.length;
        world.soil.pushLayer(i, next - z, withStones(STRATA[k], GRAVELLY[k] ? 0.12 + stones : 0.3 * stones), 0);
        z = next;
        band++;
      }
      world.soil.pushLayer(i, top - Math.max(bed, strataTop), TOPSOIL, 0);
    }
  }

  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), gullyHalfWidth, opts.inflow);
}

export interface DesertOptions {
  seed: number;
  /** Drop along the wash from north to south (m). */
  longRelief: number;
  /** Height of the low hills flanking the plain (m). */
  hillHeight: number;
  /** Half-width of the wash bed (m). */
  washHalfWidth: number;
  /** Depth of the arroyo below the terraces upstream / downstream of the headcut (m). */
  incisionAbove: number;
  incisionBelow: number;
  /** Fraction of the way down where the arroyo's headcut sits. */
  headcutAt: number;
  /** Depth of alluvium over bedrock (m). */
  alluviumDepth: number;
}

export const defaultDesert: DesertOptions = {
  seed: 11,
  longRelief: 5,
  hillHeight: 7,
  washHalfWidth: 9,
  incisionAbove: 0.7,
  incisionBelow: 2.2,
  headcutAt: 0.5,
  alluviumDepth: 10,
};

const WASH_SAND: Texture = [0.88, 0.08, 0.04, 0, 0];
/** Dense clay (or caliche) lens: almost impermeable, it holds up perched water. */
const CLAY_LENS: Texture = [0.1, 0.25, 0.65, 0, 0];
/** Desert crust: almost no humus to start with. */
const DESERT_LOAM: Texture = [0.5, 0.355, 0.14, 0.005, 0];
/** Alluvial fill: sandy channel deposits alternating with silty overbank layers. */
const ALLUVIUM: readonly Texture[] = [
  [0.8, 0.14, 0.06, 0, 0],
  [0.35, 0.475, 0.17, 0.005, 0],
  [0.7, 0.2, 0.1, 0, 0],
  [0.25, 0.495, 0.25, 0.005, 0],
];

/** The wash's centreline x (cells) at row y, and its bed elevation. */
export interface DesertLayout {
  axis(y: number): number;
  /** Elevation of the surrounding plain (terrace level) at row y. */
  plain(y: number): number;
}

/**
 * A desert arroyo: a broad sandy wash meandering across a gently sloping alluvial plain between
 * low hills, cut deeper below an active headcut. Deep alluvium, sandy bed, silty terraces with a
 * thin loamy crust. Dry most of the year; storm surges enter at the north inlet.
 */
export function generateDesertWash(world: World, opts: DesertOptions = defaultDesert): DesertLayout {
  const W = world.width;
  const H = world.height;
  const noise = makeNoise2D(opts.seed);
  const noise2 = makeNoise2D(opts.seed + 57);
  const noise3 = makeNoise2D(opts.seed + 911);
  const headcutY = H * opts.headcutAt;

  const axis = (y: number) =>
    W / 2 + W * 0.12 * Math.sin((y / H) * Math.PI * 1.7 + 1.1) + W * 0.06 * fbm(noise2, y / 50, 7.7, 3);
  const plain = (y: number) => opts.longRelief * (1 - y / (H - 1));
  const halfWidth = (y: number) => opts.washHalfWidth * (0.75 + 0.5 * (0.5 + 0.5 * fbm(noise2, y / 30, 2.2, 2)));
  const incision = (y: number) => {
    const t = Math.min(1, Math.max(0, (y - headcutY) / 2)); // a 2 m-long step
    return opts.incisionAbove + (opts.incisionBelow - opts.incisionAbove) * t;
  };

  for (let y = 0; y < H; y++) {
    const cx = axis(y);
    const hw = halfWidth(y);
    const cut = incision(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const dist = Math.abs(x - cx);
      // Plain rising gently into hills at the map sides.
      const side = Math.max(0, dist - W * 0.22) / (W * 0.28);
      let z = plain(y) + opts.hillHeight * side * side + 0.35 * fbm(noise, x / 25, y / 25, 3);
      // Arroyo: flat braided bed between steep banks.
      const bank = Math.min(1, Math.max(0, (dist - hw) / 2.5));
      const inWash = 1 - bank * bank * (3 - 2 * bank);
      z -= cut * inWash;
      // Bars and braids, elongated down the channel: measured across from its centreline so
      // they follow the meanders instead of running due north–south.
      z += inWash * 0.12 * fbm(noise, (x - cx) / 4, y / 9, 2);
      const top = z;
      const bed = top - opts.alluviumDepth - 1.5 * fbm(noise2, x / 40, y / 40, 2);
      world.bedrock[i] = bed;

      // Horizontal alluvial layers, then a surface layer: loose sand in the wash, crusted loam outside.
      const surfaceThickness = inWash > 0.5 ? 1.5 : 0.3;
      const fillTop = top - surfaceThickness;
      // Patchy clay lenses a metre or two under the plain: they perch water soaking down.
      const lensAt = fbm(noise3, x / 22, y / 22, 3);
      const stones = Math.max(0, 0.45 * fbm(noise3, x / 9 + 31, y / 9, 3));
      const lensTop = inWash < 0.5 && lensAt > 0.15 ? top - 0.9 - 0.8 * (0.5 + 0.5 * fbm(noise2, x / 30, y / 30, 2)) : -Infinity;
      const lensBottom = lensTop - 0.35 - 0.25 * Math.min(1, (lensAt - 0.15) * 4);
      const push = (from: number, to: number, tex: Texture) => {
        if (to <= lensBottom || from >= lensTop) {
          world.soil.pushLayer(i, to - from, tex, 0);
          return;
        }
        if (from < lensBottom) world.soil.pushLayer(i, lensBottom - from, tex, 0);
        world.soil.pushLayer(i, Math.min(to, lensTop) - Math.max(from, lensBottom), CLAY_LENS, 0);
        if (to > lensTop) world.soil.pushLayer(i, to - lensTop, tex, 0);
      };
      let zz = bed;
      let band = Math.floor(zz / 0.9);
      while (zz < fillTop - 1e-4) {
        const next = Math.min(fillTop, (band + 1) * 0.9);
        const k = ((band % ALLUVIUM.length) + ALLUVIUM.length) % ALLUVIUM.length;
        push(zz, next, withStones(ALLUVIUM[k], k % 2 === 0 ? 0.1 + stones : 0.2 * stones));
        zz = next;
        band++;
      }
      const surf = inWash > 0.5 ? withStones(WASH_SAND, 0.8 * stones) : withStones(DESERT_LOAM, 0.3 * stones);
      world.soil.pushLayer(i, top - Math.max(bed, fillTop), surf, 0);
    }
  }

  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), 0.8 * halfWidth(1), 0);
  // Upstream, off the map, the flood has the whole wash and its banks to choose from.
  world.inletDrift = { lo: axis(1) - 2 * halfWidth(1), hi: axis(1) + 2 * halfWidth(1), halfWidth: 0.8 * halfWidth(1) };
  return { axis, plain };
}
