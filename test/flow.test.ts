import { describe, expect, it } from "vitest";
import { Simulation } from "../src/sim/simulation";
import { makeWorld, relErr } from "./helpers";

describe("surface flow", () => {
  it("conserves water in a closed basin", () => {
    const w = makeWorld(40, 40, (x, y) => 0.05 * Math.sin(x / 3) + 0.02 * y);
    for (let i = 0; i < w.cells; i++) w.water[i] = (i % 7) * 0.05;
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    const before = w.totalWater();
    sim.advance(60);
    expect(relErr(w.totalWater(), before)).toBeLessThan(1e-4);
  });

  it("keeps a lake at rest over bumpy ground", () => {
    const w = makeWorld(30, 30, (x, y) => 0.3 * Math.sin(x / 2) * Math.cos(y / 3));
    for (let i = 0; i < w.cells; i++) w.water[i] = Math.max(0, 1 - w.ground(i));
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    sim.advance(30);
    let vmax = 0;
    for (let i = 0; i < w.cells; i++) vmax = Math.max(vmax, Math.hypot(w.vx[i], w.vy[i]));
    expect(vmax).toBeLessThan(1e-3);
  });

  it("drains through an open edge and accounts for it", () => {
    const w = makeWorld(20, 40, (_x, y) => 0.05 * (40 - y));
    w.openEdges.south = true;
    for (let i = 0; i < w.cells; i++) w.water[i] = 0.1;
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    const before = w.totalWater();
    sim.advance(120);
    const after = w.totalWater();
    expect(after).toBeLessThan(before * 0.5);
    expect(relErr(after + sim.flow.outflow.water, before)).toBeLessThan(1e-4);
  });

  it("reaches roughly Manning normal-flow speed on a uniform slope", () => {
    const slope = 0.01;
    const w = makeWorld(8, 120, (_x, y) => slope * (120 - y));
    w.openEdges.south = true;
    const q = 0.4; // m³/s per 8 m width
    w.sources = Array.from({ length: 8 }, (_, x) => ({ x, y: 0, rate: q / 8 }));
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    sim.advance(600);
    const i = w.index(4, 80);
    const h = w.water[i];
    const expected = (Math.pow(h, 2 / 3) * Math.sqrt(slope)) / w.params.manningSoil;
    expect(relErr(w.vy[i], expected)).toBeLessThan(0.15);
  });
});
