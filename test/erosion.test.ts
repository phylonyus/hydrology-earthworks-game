import { describe, expect, it } from "vitest";
import { makeRng } from "../src/sim/noise";
import { CLAY, GRAIN_CLASSES, SAND } from "../src/sim/params";
import { Simulation } from "../src/sim/simulation";
import type { World } from "../src/sim/world";
import { makeWorld, relErr } from "./helpers";

/** Column-centre ground profile along y. */
function profile(w: World, x: number): number[] {
  return Array.from({ length: w.height }, (_, y) => w.ground(w.index(x, y)));
}

/** Amount-weighted mean y of material of class k deposited after the initial terrain. */
function depositCentroid(w: World, k: number): number {
  const L = w.soil.maxLayers;
  let sum = 0;
  let wsum = 0;
  for (let i = 0; i < w.cells; i++) {
    for (let l = 0; l < w.soil.count[i]; l++) {
      const s = i * L + l;
      if (w.soil.epoch[s] === 0) continue;
      const a = w.soil.thick[s] * w.soil.frac[s * GRAIN_CLASSES + k];
      sum += a * Math.floor(i / w.width);
      wsum += a;
    }
  }
  return sum / wsum;
}

describe("erosion and deposition", () => {
  it("cuts channels down the fall line, not along the grid axes", () => {
    // Erodible plane tilted 30° off the grid, fed by one source near the top.
    const N = 72;
    const th = Math.PI / 6;
    const rng = makeRng(5);
    const w = makeWorld(N, N, (x, y) => 0.06 * (N * 1.5 - (x * Math.sin(th) + y * Math.cos(th))) + 0.01 * rng(), {}, [0.5, 0.35, 0.15, 0], 4);
    w.openEdges = { north: false, west: false, south: true, east: true };
    w.sources = [{ x: 12, y: 3, rate: 0.3 }];
    const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    new Simulation(w).advance(1200);
    // Bed-change gradient energy by orientation: the channel's cross-section lies at 120°;
    // grid-locked channels would put their energy within ±11.25° of the axes.
    const dz = (x: number, y: number) => w.ground(w.index(x, y)) - z0[w.index(x, y)];
    let axis = 0;
    let total = 0;
    for (let y = 12; y < N - 4; y++) {
      for (let x = 4; x < N - 4; x++) {
        const gx = (dz(x + 1, y) - dz(x - 1, y)) / 2;
        const gy = (dz(x, y + 1) - dz(x, y - 1)) / 2;
        const e = gx * gx + gy * gy;
        const a = (((Math.atan2(gy, gx) * 180) / Math.PI) % 90 + 90) % 90;
        if (a < 11.25 || a > 78.75) axis += e;
        total += e;
      }
    }
    expect(total).toBeGreaterThan(0);
    expect(axis / total).toBeLessThan(0.2);
  });

  it("conserves solid mass in a closed domain", () => {
    const w = makeWorld(24, 60, (x, y) => 0.06 * (60 - y) + 0.1 * Math.sin(x));
    w.sources = [{ x: 12, y: 1, rate: 0.3 }];
    const sim = new Simulation(w);
    const before = w.totalSediment();
    sim.advance(300);
    expect(relErr(w.totalSediment(), before)).toBeLessThan(1e-4);
  });

  it("sorts grains: sand settles nearer the inflow than clay", () => {
    // Steep erodible ramp feeding a flat basin.
    const w = makeWorld(12, 100, (_x, y) => (y < 30 ? 0.08 * (30 - y) : 0));
    w.sources = Array.from({ length: 4 }, (_, j) => ({ x: 4 + j, y: 0, rate: 0.06 }));
    const sim = new Simulation(w);
    sim.advance(600);
    const sand = depositCentroid(w, SAND);
    const clay = depositCentroid(w, CLAY);
    expect(sand).toBeGreaterThan(25);
    expect(clay - sand).toBeGreaterThan(5);
  });

  it("a porous rock dam ponds water upstream and still leaks", () => {
    const run = (dam: boolean) => {
      const w = makeWorld(10, 100, (_x, y) => 0.01 * (100 - y));
      w.openEdges.south = true;
      w.sources = Array.from({ length: 10 }, (_, x) => ({ x, y: 0, rate: 0.01 }));
      if (dam) for (let x = 0; x < 10; x++) w.rock[w.index(x, 60)] = 0.8;
      const sim = new Simulation(w);
      sim.erosionEnabled = false;
      sim.advance(1500);
      return { up: w.surfaceDepth(w.index(5, 58)), down: w.surfaceDepth(w.index(5, 64)) };
    };
    const free = run(false);
    const dammed = run(true);
    expect(dammed.up).toBeGreaterThan(3 * free.up);
    expect(dammed.down).toBeGreaterThan(0.2 * free.down); // leaks through
    expect(dammed.down).toBeLessThan(dammed.up * 0.5);
  });

  describe("headcuts", () => {
    const STEP = 50;
    const makeHeadcut = () => {
      const w = makeWorld(12, 100, (x, y) => {
        const channel = Math.abs(x - 6) < 3 ? -0.2 : 0;
        return 0.01 * (100 - y) + (y < STEP ? 1.2 : 0) + channel;
      });
      w.openEdges.south = true;
      w.sources = [4, 5, 6, 7].map((x) => ({ x, y: 0, rate: 0.08 }));
      return w;
    };
    /** Row of the steepest drop along the channel centre, and its size. */
    const lipOf = (w: World) => {
      const p = profile(w, 6);
      let best = 0;
      let bestDrop = 0;
      for (let y = 1; y < p.length - 1; y++) {
        const drop = p[y - 1] - p[y + 1];
        if (drop > bestDrop) {
          bestDrop = drop;
          best = y;
        }
      }
      return { y: best, drop: bestDrop };
    };
    /** How far upstream the channel has incised: first row where the bed dropped by 0.3 m. */
    const incisionFront = (w: World, initial: number[]) => {
      const p = profile(w, 6);
      for (let y = 0; y < p.length; y++) if (initial[y] - p[y] > 0.3) return y;
      return p.length;
    };

    it("migrates upstream instead of smearing out", () => {
      const w = makeHeadcut();
      const start = lipOf(w);
      new Simulation(w).advance(1800);
      const end = lipOf(w);
      expect(end.y).toBeLessThan(start.y - 2);
      expect(end.drop).toBeGreaterThan(0.4); // still a distinct step
    });

    it("is stopped by armoring the lip and plunge pool with rock (a Zuni bowl)", { timeout: 30000 }, () => {
      const free = makeHeadcut();
      const armored = makeHeadcut();
      const initial = profile(free, 6);
      for (let y = STEP - 3; y <= STEP + 3; y++) for (let x = 0; x < 12; x++) armored.rock[armored.index(x, y)] = 0.3;
      new Simulation(free).advance(1800);
      new Simulation(armored).advance(1800);
      const freeFront = incisionFront(free, initial);
      const armoredFront = incisionFront(armored, initial);
      expect(freeFront).toBeLessThan(STEP - 3);
      expect(armoredFront).toBeGreaterThanOrEqual(STEP - 3);
    });
  });
});
