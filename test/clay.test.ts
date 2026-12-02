import { describe, expect, it } from "vitest";
import { cohesion } from "../src/sim/erosion";
import { Simulation } from "../src/sim/simulation";
import { SlumpSolver } from "../src/sim/slump";
import type { PerClass } from "../src/sim/params";
import { makeWorld } from "./helpers";

/** A stiff clay like a placer field's false bedrock, and a loam. */
const CLAYPAN: PerClass = [0.12, 0.38, 0.47, 0.03, 0];
const LOAM: PerClass = [0.34, 0.33, 0.33, 0, 0];

describe("Old clay holds together", () => {
  // A 2.5 m step across the middle of the world, one cell from top to foot.
  const step = (texture: PerClass, fresh: boolean) => {
    const w = makeWorld(12, 12, (_x, y) => (y < 6 ? 2.5 : 0), {}, texture, 3);
    if (fresh) w.soil.epoch.fill(5); // laid down in play, not consolidated
    const slump = new SlumpSolver(w);
    for (let k = 0; k < 200; k++) slump.step(6);
    return w.ground(5 * 12 + 6) - w.ground(6 * 12 + 6);
  };

  it("a face of consolidated clay stands; the same clay laid fresh, or a loam, slumps", () => {
    expect(step(CLAYPAN, false)).toBeGreaterThan(2.4);
    expect(step(CLAYPAN, true)).toBeLessThan(2);
    expect(step(LOAM, false)).toBeLessThan(2);
  });

  it("binds stiff clays, not loams or tills; only clay laid down before play counts", () => {
    expect(cohesion(0.47)).toBeGreaterThan(0.8);
    expect(cohesion(0.33)).toBe(0);
    const w = makeWorld(2, 2, () => 0, {}, CLAYPAN, 1);
    expect(w.soil.consolidatedClay(0, 0.1)).toBeCloseTo(0.47, 5);
    // A skin of fresh mud over it dilutes it until the flow strips it away.
    w.soil.deposit(0, [0, 0.025, 0.025, 0, 0], 3);
    expect(w.soil.consolidatedClay(0, 0.1)).toBeCloseTo(0.47 * 0.5, 5);
  });

  // The ridge-and-notch outlet of the erosion tests, built on `under` beneath a skin of sand
  // washed in since: how far (m) the lip beyond the notch wears in 3 hours, and its floor.
  const outlet = (under: PerClass, skin: number) => {
    const W = 20;
    const H = 40;
    const ridge = (x: number, y: number) => (y < H - 3 ? 0 : Math.abs(x - 10) <= 1 ? 0.1 : 0.3);
    const w = makeWorld(W, H, (x, y) => 0.005 * (H - y) + ridge(x, y) - skin, {}, under, 4);
    for (let i = 0; i < w.cells; i++) w.soil.deposit(i, [skin, 0, 0, 0, 0], 1);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.1 }));
    const notch = w.index(10, H - 1);
    const sim = new Simulation(w);
    const lip0 = w.edgeSills()[notch];
    const floor = lip0 - w.edgeSillFloor(notch);
    sim.advance(3 * 3600);
    return { worn: lip0 - w.edgeSills()[notch], floor };
  };

  it("an outlet over old clay cuts through what lies on it and stops on the clay; over loam, it cuts on", { timeout: 300_000 }, () => {
    const SKIN = 0.05;
    const clay = outlet(CLAYPAN, SKIN);
    expect(clay.floor).toBeCloseTo(SKIN, 4);
    expect(clay.worn).toBeGreaterThan(0.02);
    expect(clay.worn).toBeLessThanOrEqual(SKIN + 1e-4);
    const loam = outlet(LOAM, SKIN);
    expect(loam.worn).toBeGreaterThan(SKIN);
  });
});
