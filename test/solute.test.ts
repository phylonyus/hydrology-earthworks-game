import { describe, expect, it } from "vitest";
import { BOREAL_FLORA } from "../src/sim/flora";
import { Simulation } from "../src/sim/simulation";
import type { World } from "../src/sim/world";
import { makeWorld } from "./helpers";

const DAY = 86400;
const PEAT: [number, number, number, number, number] = [0.02, 0.05, 0.03, 0.9, 0];

/** No cell holds more mineral water than water. */
function bounded(w: World): boolean {
  for (let i = 0; i < w.cells; i++) if (w.solute[i] > w.water[i] * 1.0001 + 1e-9) return false;
  return true;
}

/** Mean mineral share over cells under more than `depth` of water. */
function wetShare(w: World, depth = 0.005): number {
  let s = 0;
  let n = 0;
  for (let i = 0; i < w.cells; i++) {
    if (w.water[i] <= depth) continue;
    s += w.mineralShare(i);
    n++;
  }
  return n > 0 ? s / n : NaN;
}

/** A gentle channel falling south, a creek coming in at the top, off the map at the bottom. */
function channel(soil: [number, number, number, number, number] = [0.4, 0.4, 0.2, 0, 0]) {
  const w = makeWorld(12, 40, (x, y) => 10 - 0.01 * y + 0.05 * Math.abs(x - 6), {}, soil, 2);
  w.openEdges.south = true;
  w.sources = [{ x: 6, y: 1, rate: 0.002 }];
  const sim = new Simulation(w);
  sim.groundwater.initialise((_bx, _by, low) => low - 1);
  sim.vegetation.initialise(() => 0);
  return { w, sim };
}

describe("Mineral water", () => {
  it("creek water carries its minerals down the channel on the wet clock; rain dilutes it", { timeout: 60_000 }, () => {
    const { w, sim } = channel();
    sim.advance(1800);
    expect(bounded(w)).toBe(true);
    expect(wetShare(w)).toBeGreaterThan(0.95);
    w.rainRate = 20 / 1000 / 3600; // 20 mm/h
    sim.advance(600);
    expect(bounded(w)).toBe(true);
    expect(wetShare(w)).toBeLessThan(0.9);
  });

  it("the dry clock routes the creek's minerals with its water", { timeout: 60_000 }, () => {
    const { w, sim } = channel();
    for (let d = 0; d < 5; d++) sim.dryStep(DAY);
    expect(bounded(w)).toBe(true);
    expect(wetShare(w)).toBeGreaterThan(0.95);
  });

  it("creek water spread over a bog feeds its peat; rain flushes it out again", { timeout: 120_000 }, () => {
    // A gently sloping peat lawn draining off its south edge, the water table near the surface,
    // its groundwater the bog's own rain.
    const w = makeWorld(16, 16, (_x, y) => 10 - 0.002 * y, {}, PEAT, 1.5);
    w.openEdges.south = true;
    w.pet = 1e-3 / DAY;
    const sim = new Simulation(w);
    sim.vegetation.flora = BOREAL_FLORA;
    sim.groundwater.initialise((_bx, _by, low) => low - 0.05);
    sim.groundwater.throughflow = false; // nothing from beyond the bog
    sim.groundwater.mineral.fill(0);
    sim.vegetation.initialise(() => 0);
    const i = w.index(8, 8);
    expect(sim.vegetation.nutrients[i]).toBeLessThan(0.1);
    // Rain pooled on the bog: still nothing for the cattails.
    for (let d = 0; d < 60; d++) sim.dryStep(DAY, 0.004);
    expect(sim.vegetation.nutrients[i]).toBeLessThan(0.1);
    // The creek let in.
    w.sources = [{ x: 8, y: 1, rate: 0.0005 }];
    for (let d = 0; d < 60; d++) sim.dryStep(DAY);
    expect(bounded(w)).toBe(true);
    expect(sim.vegetation.nutrients[i]).toBeGreaterThan(0.5);
    // Cut off again, the rain washes the minerals down and away over the months.
    w.sources = [];
    const fed = w.soilMineral[i];
    for (let d = 0; d < 180; d++) sim.dryStep(DAY, 0.004);
    expect(w.soilMineral[i]).toBeLessThan(fed - 0.2);
  });
});
