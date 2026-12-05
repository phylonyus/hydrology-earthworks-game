import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import type { PerClass } from "../src/sim/params";
import { HABITAT, surveySalmon } from "../src/sim/salmon";
import { PLANT_TYPES, Vegetation, WILLOW } from "../src/sim/vegetation";
import { makeWorld } from "./helpers";

const GRAVEL: PerClass = [0.2, 0.03, 0.01, 0, 0.76];
const CLAY: PerClass = [0.1, 0.4, 0.5, 0, 0];

/**
 * A creek running south: its water surface falls `slope` a cell (and steps up `rise(x, y)` m),
 * its bed `depth(x, y)` m below that, running `speed(x, y)` m/s (0.6 by default), as if the
 * solver had run it at base flow: the survey reads the water as it stands. Dry ground is level
 * with the water.
 */
function creek(opts: {
  W?: number;
  H?: number;
  slope?: number;
  rise?: (x: number, y: number) => number;
  depth: (x: number, y: number) => number;
  speed?: (x: number, y: number) => number;
  bed?: PerClass;
}) {
  const W = opts.W ?? 20;
  const H = opts.H ?? 60;
  const slope = opts.slope ?? 0.005;
  const surface = (x: number, y: number) => 10 - slope * y + (opts.rise?.(x, y) ?? 0);
  const w = makeWorld(W, H, (x, y) => surface(x, y) - Math.max(0, opts.depth(x, y)), {}, opts.bed ?? GRAVEL, 2);
  w.openEdges = { north: false, south: true, west: false, east: false };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = w.index(x, y);
      w.water[i] = Math.max(0, opts.depth(x, y));
      if (w.water[i] > 0) w.vy[i] = opts.speed?.(x, y) ?? 0.6;
    }
  }
  const veg = new Vegetation(w, new Groundwater(w));
  return { w, veg, survey: () => surveySalmon(w, veg, null) };
}
/** Water `h` deep in a channel `half` cells either side of x = 10. */
const channel = (h: number, half = 1) => (x: number) => (Math.abs(x - 10) <= half ? h : 0);

describe("Salmon survey", () => {
  it("fish swim up a creek deep enough, not up a wide shallow sheet of the same water", () => {
    expect(creek({ depth: channel(0.3) }).survey().upstream).toBe(59);
    expect(creek({ depth: channel(0.1, 4) }).survey().upstream).toBe(0);
  });

  it("water too fast to swim against stops them", () => {
    const chute = (_x: number, y: number) => (y >= 30 && y < 36 ? 3 : 0.6);
    expect(creek({ depth: channel(0.3), speed: chute }).survey().upstream).toBeLessThan(30);
  });

  it("a short shallow riffle they skitter over; a long one stops them", () => {
    const riffle = (len: number) => (x: number, y: number) => channel(y >= 30 && y < 30 + len ? 0.15 : 0.3)(x);
    expect(creek({ depth: riffle(2) }).survey().upstream).toBe(59);
    expect(creek({ depth: riffle(6) }).survey().upstream).toBeLessThan(30);
  });

  it("a 1 m drop stops them; the same drop in three steps with a pool below each they leap", () => {
    // Ground steps up `rise` at each of the rows in `steps` (going upstream, y decreasing).
    const stepped = (steps: number[], rise: number) => (_x: number, y: number) => steps.filter((s) => y < s).length * rise;
    // A pool dug below each step: water `pool` deep in the two rows below it.
    const pooled = (steps: number[], pool: number) => (x: number, y: number) =>
      channel(steps.some((s) => y >= s && y < s + 2) ? pool : 0.3)(x);
    const drop = creek({ rise: stepped([30], 1), depth: pooled([30], 0.3) }).survey();
    expect(drop.upstream).toBeLessThan(30);
    const steps = [24, 30, 36];
    expect(creek({ rise: stepped(steps, 0.33), depth: pooled(steps, 0.5) }).survey().upstream).toBe(59);
    // A 0.4 m step needs a pool 0.5 m deep to leap from: from 0.3 m of water, they can't.
    expect(creek({ rise: stepped([30], 0.4), depth: pooled([30], 0.3) }).survey().upstream).toBeLessThan(30);
    expect(creek({ rise: stepped([30], 0.4), depth: pooled([30], 0.55) }).survey().upstream).toBe(59);
  });

  it("they spawn on clean gravel under shallow running water, not on clay, not in a pool", () => {
    const riffle = creek({ depth: channel(0.3) }).survey();
    expect(riffle.spawning).toBeGreaterThan(100);
    const clay = creek({ depth: channel(0.3), bed: CLAY }).survey();
    expect(clay.spawning).toBe(0);
    // Too deep, and too still.
    expect(creek({ slope: 0, depth: channel(0.8), speed: () => 0.1 }).survey().spawning).toBe(0);
    const still = creek({ depth: channel(0.3), speed: () => 0.1 }).survey();
    expect(still.spawning).toBe(0);
    // The overlay says which one thing is wrong: the bed on the clay, the water over the gravel,
    // and which way: too still, too fast, too shallow.
    const count = (h: Uint8Array, v: number) => h.reduce((a, x) => a + (x === v ? 1 : 0), 0);
    expect(count(clay.habitat, HABITAT.FINE)).toBeGreaterThan(100);
    expect(count(clay.habitat, HABITAT.SLOW) + count(clay.habitat, HABITAT.FAST)).toBe(0);
    expect(count(still.habitat, HABITAT.SLOW)).toBeGreaterThan(100);
    expect(count(still.habitat, HABITAT.FINE) + count(still.habitat, HABITAT.FAST)).toBe(0);
    const rapid = creek({ depth: channel(0.3), speed: () => 2 }).survey();
    expect(count(rapid.habitat, HABITAT.FAST)).toBeGreaterThan(100);
    expect(count(rapid.habitat, HABITAT.SLOW)).toBe(0);
    const thin = creek({ depth: channel(0.1) }).survey();
    expect(count(thin.habitat, HABITAT.SHALLOW)).toBeGreaterThan(100);
    // Water and bed both wrong is no near miss.
    const stillClay = creek({ depth: channel(0.3), speed: () => 0.1, bed: CLAY }).survey();
    expect(stillClay.habitat.some((v) => v >= HABITAT.SHALLOW)).toBe(false);
  });

  it("counts the pools fish can reach, each patch of deep water once", () => {
    const holes = (x: number, y: number) => channel(Math.abs(y - 20) < 3 || Math.abs(y - 40) < 3 ? 1.2 : 0.3)(x);
    expect(creek({ depth: holes }).survey().pools).toBe(2);
    // A pond off to the side, out of reach, doesn't count.
    const pond = (x: number, y: number) => (x >= 15 && x <= 18 && y >= 25 && y <= 30 ? 1.3 : holes(x, y));
    const { survey } = creek({ depth: pond, rise: (x) => (x >= 13 && x <= 14 ? 1 : 0) });
    expect(survey().pools).toBe(2);
  });

  it("the creek is shaded where willows stand over its banks", () => {
    const { w, veg, survey } = creek({ depth: channel(0.3) });
    expect(survey().shade).toBe(0);
    for (let i = 0; i < w.cells; i++) {
      const x = i % w.width;
      if (x === 8 || x === 12) veg.biomass[WILLOW][i] = PLANT_TYPES[WILLOW].maxBiomass;
    }
    expect(survey().shade).toBeGreaterThan(0.95);
  });
});
