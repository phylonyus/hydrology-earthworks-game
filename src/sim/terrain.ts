import { fbm, makeNoise2D, makeRng } from "./noise";
import type { World } from "./world";

/** Grain fractions (sand, silt, clay). */
type Texture = readonly [number, number, number];

const TOPSOIL: Texture = [0.4, 0.42, 0.18];
/** Geological strata, cycled upward from bedrock. Alternating textures make exposed banks readable. */
const STRATA: readonly Texture[] = [
  [0.75, 0.18, 0.07], // sand lens
  [0.25, 0.55, 0.2], // silt
  [0.2, 0.3, 0.5], // clay-rich
  [0.55, 0.3, 0.15], // sandy loam
  [0.15, 0.6, 0.25], // silt loam
];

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
      let z = bed;
      let band = Math.floor((z + warp) / bandThickness);
      while (z < strataTop - 1e-4) {
        const next = Math.min(strataTop, (band + 1) * bandThickness - warp);
        const tex = STRATA[((band % STRATA.length) + STRATA.length) % STRATA.length];
        world.soil.pushLayer(i, next - z, tex[0], tex[1], tex[2], 0);
        z = next;
        band++;
      }
      world.soil.pushLayer(i, top - Math.max(bed, strataTop), TOPSOIL[0], TOPSOIL[1], TOPSOIL[2], 0);
    }
  }

  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = [{ x: Math.round(axis(1)), y: 1, rate: opts.inflow }];
}
