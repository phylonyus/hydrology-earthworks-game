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

  it("keeps a deep pond's surface smooth while it is fed (no checkerboarding)", () => {
    const w = makeWorld(48, 48, (x, y) => (x < 2 || y < 2 || x > 45 || y > 45 ? 6 : 0));
    for (let i = 0; i < w.cells; i++) w.water[i] = Math.max(0, 2.5 - w.ground(i));
    w.sources = [{ x: 10, y: 10, rate: 2 }];
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    sim.advance(400);
    let worst = 0;
    for (let y = 3; y < 45; y++) {
      for (let x = 3; x < 44; x++) {
        if (Math.abs(x - 10) <= 1 && Math.abs(y - 10) <= 1) continue; // the source cell mounds up
        const i = w.index(x, y);
        worst = Math.max(worst, Math.abs(w.waterLevel(i) - w.waterLevel(i + 1)));
      }
    }
    expect(worst).toBeLessThan(0.05);
  });

  it("closes the full water budget with rain, springs, infiltration and evaporation", () => {
    const w = makeWorld(30, 30, (x, y) => 0.03 * y + 0.1 * Math.sin(x), {
      infiltration: [4e-5, 1e-5, 2e-6, 6e-5, 1e-4],
    });
    w.pet = 1e-6;
    w.openEdges.south = true;
    w.rainRate = 2e-5;
    w.sources = [{ x: 15, y: 2, rate: 0.05 }];
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    const before = w.totalWater();
    sim.advance(300);
    const b = sim.hydrology.budget;
    const expected = before + b.rain + b.sources - b.infiltrated - b.evaporated - sim.flow.outflow.water;
    expect(b.infiltrated).toBeGreaterThan(0);
    expect(relErr(w.totalWater(), expected)).toBeLessThan(1e-3);
  });

  it("keeps a fed pond smooth over a submerged rock sill", () => {
    const w = makeWorld(48, 48, (x, y) => (x < 2 || y < 2 || x > 45 || y > 45 ? 6 : 0));
    for (let x = 2; x < 46; x++) w.rock[w.index(x, 24)] = 0.8;
    for (let i = 0; i < w.cells; i++) w.water[i] = Math.max(0, 2.5 - w.ground(i)) + w.rock[i] * w.params.rockPorosity;
    w.sources = [{ x: 10, y: 10, rate: 2 }];
    const sim = new Simulation(w);
    sim.erosionEnabled = false;
    sim.advance(300);
    let worst = 0;
    for (let y = 3; y < 45; y++) {
      for (let x = 3; x < 44; x++) {
        if (Math.abs(x - 10) <= 1 && Math.abs(y - 10) <= 1) continue;
        const i = w.index(x, y);
        worst = Math.max(worst, Math.abs(w.waterLevel(i) - w.waterLevel(i + 1)));
      }
    }
    expect(worst).toBeLessThan(0.05);
  });
});
