import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { defaultParams, type PerClass } from "../src/sim/params";
import { Simulation } from "../src/sim/simulation";
import { TREE, Vegetation } from "../src/sim/vegetation";
import { makeWorld, relErr } from "./helpers";

const SAND: PerClass = [0.85, 0.1, 0.05, 0, 0];
const CLAY: PerClass = [0.12, 0.25, 0.63, 0, 0];
const DAY = 86400;

/**
 * Flat 32×32 sandy ground over 8 m of soil with the regional water table 6 m down; optionally a
 * 0.4 m clay lens 1.0-1.4 m below the surface under the middle of the map (x, y in 8..24).
 */
function setup(lens: boolean) {
  const w = makeWorld(32, 32, () => 10, { infiltration: defaultParams().infiltration }, SAND, 8);
  if (lens) {
    for (let y = 8; y < 24; y++) {
      for (let x = 8; x < 24; x++) {
        // Rebuild the column: sand, a clay lens, sand.
        const i = w.index(x, y);
        w.soil.count[i] = 0;
        w.soil.total[i] = 0;
        w.soil.pushLayer(i, 6.6, SAND, 0);
        w.soil.pushLayer(i, 0.4, CLAY, 0);
        w.soil.pushLayer(i, 1.0, SAND, 0);
      }
    }
  }
  const gw = new Groundwater(w);
  gw.throughflow = false;
  gw.initialise((_bx, _by, low) => low - 6);
  return { w, gw };
}

/** A pond's worth of water soaking below the root zone over a 4×4 patch. */
function soak(w: ReturnType<typeof setup>["w"], amount: number) {
  for (let y = 14; y < 18; y++) for (let x = 14; x < 18; x++) w.recharge[w.index(x, y)] += amount;
}

describe("Perched groundwater", () => {
  it("water soaking in over a clay lens perches within root reach for weeks", () => {
    const { w, gw } = setup(true);
    const i = w.index(15, 15);
    // A pond soaking away over ten days after a flood.
    for (let d = 0; d < 10; d++) {
      soak(w, 0.3);
      gw.step(DAY);
    }
    // Perched on the clay 1 m down, far above the regional table 6 m down.
    expect(gw.depthToWater(i)).toBeLessThan(1.0);
    expect(gw.regionalDepth(i)).toBeGreaterThan(5.5);
    for (let d = 0; d < 40; d++) gw.step(DAY);
    expect(gw.depthToWater(i)).toBeLessThan(4.5); // still within a tree's roots 40 days later
    // It spread sideways along the lens beyond the soaked patch.
    expect(gw.perched.stored[w.index(19, 15)]).toBeGreaterThan(0);
  });

  it("over sand the same water passes straight through to the regional table", () => {
    const { w, gw } = setup(false);
    const before = gw.storage();
    soak(w, 0.3);
    gw.step(DAY);
    expect(gw.perched.storage()).toBe(0);
    expect(gw.depthToWater(w.index(15, 15))).toBeGreaterThan(5);
    expect(gw.storage()).toBeGreaterThan(before + 16 * 0.3 * 0.99);
  });

  it("conserves water: what perches leaks, spills off the lens edge or seeps into the regional aquifer", () => {
    const { w, gw } = setup(true);
    const before = gw.storage();
    soak(w, 0.5);
    for (let d = 0; d < 200; d++) gw.step(DAY);
    const surface = w.totalWater();
    expect(relErr(gw.storage() + gw.perched.storage() + surface, before + 16 * 0.5)).toBeLessThan(1e-3);
    expect(gw.perched.budget.leakage).toBeGreaterThan(0);
  });
});

describe("Ponds and trees", () => {
  /** A 6×6, 0.5 m deep pond refilled by a flood every month; young trees (stems) in the ring around it after 8 months. */
  const pondRing = (lens: boolean) => {
    const { w, gw } = setup(lens);
    const sim = new Simulation(w);
    // Swap in the prepared aquifer (the simulation builds its own).
    (sim as unknown as { groundwater: Groundwater }).groundwater = gw;
    const veg = new Vegetation(w, gw);
    (sim as unknown as { vegetation: Vegetation }).vegetation = veg;
    w.pet = 6e-3 / DAY;
    const inPond = (x: number, y: number) => x >= 13 && x < 19 && y >= 13 && y < 19;
    // A shallow hollow holds it.
    for (let y = 13; y < 19; y++) for (let x = 13; x < 19; x++) w.soil.remove(w.index(x, y), 0.5, null);
    for (let d = 0; d < 240; d++) {
      if (d % 30 === 0) for (let y = 13; y < 19; y++) for (let x = 13; x < 19; x++) w.water[w.index(x, y)] += 0.5;
      sim.dryStep(DAY);
    }
    let ring = 0;
    for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) if (!inPond(x, y)) ring += veg.stems[TREE][w.index(x, y)];
    return ring;
  };

  it("trees grow around a pond over a clay lens, not around one over plain sand", { timeout: 60_000 }, () => {
    const lens = pondRing(true);
    const sand = pondRing(false);
    expect(lens).toBeGreaterThan(1);
    expect(lens).toBeGreaterThan(sand * 5);
  });
});
