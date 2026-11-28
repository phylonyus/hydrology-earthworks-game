import { describe, expect, it } from "vitest";
import { Beavers, INLET_KEEPOUT } from "../src/sim/beavers";
import { Simulation } from "../src/sim/simulation";
import { expectedAt, spotAt, TREE_SALT } from "../src/sim/stands";
import { TREE, WILLOW } from "../src/sim/vegetation";
import { makeWorld } from "./helpers";

const DAY = 86400;
const inPit = (x: number, y: number) => x >= 20 && x < 40 && y >= 20 && y < 40;

/** A valley sloping south (1%) with a creek, willows along it, and a pool scoured 0.7 m into its bed at rows 40-46. */
function creekWorld() {
  const inPool = (x: number, y: number) => Math.abs(x - 20) <= 2 && y >= 40 && y < 47;
  const w = makeWorld(41, 100, (x, y) => 0.01 * (100 - y) + 0.04 * Math.abs(x - 20) - (inPool(x, y) ? 0.7 : 0), {}, [0.5, 0.35, 0.15, 0, 0], 3);
  w.openEdges.south = true;
  w.sources = [{ x: 20, y: 1, rate: 0.01 }];
  w.pet = 0;
  const sim = new Simulation(w);
  sim.groundwater.initialise((_bx, _by, low) => low - 0.5);
  sim.vegetation.initialise((k, i) => (k === WILLOW && Math.abs((i % 41) - 20) > 3 && Math.abs((i % 41) - 20) < 12 ? 3 : 0));
  const beavers = new Beavers(w, sim.vegetation, () => 0);
  (sim as unknown as { beavers: Beavers }).beavers = beavers;
  return { w, sim, beavers };
}

/** A 0.8 m deep pit kept topped up as a pond, optionally with a cottonwood grove beside it. */
function pondWorld(grove: boolean) {
  const w = makeWorld(60, 60, (x, y) => (inPit(x, y) ? 9.2 : 10), {}, [0.5, 0.35, 0.15, 0, 0], 3);
  const sim = new Simulation(w);
  w.pet = 0;
  if (grove) sim.vegetation.initialise((k, i) => (k === TREE && Math.floor(i / 60) >= 42 && Math.floor(i / 60) < 50 ? 6 : 0));
  // Deterministic: beavers come as soon as the site qualifies.
  const beavers = new Beavers(w, sim.vegetation, () => 0);
  // Inflow keeps the pond at a steady level (9.9 m, 0.7 m deep over the pit floor).
  const topUp = () => {
    for (let y = 20; y < 40; y++) {
      for (let x = 20; x < 40; x++) {
        const i = w.index(x, y);
        if (w.rock[i] === 0) w.water[i] = Math.max(w.water[i], 9.9 - w.soilTop(i));
      }
    }
  };
  const days = (n: number) => {
    for (let d = 0; d < n; d++) {
      topUp();
      beavers.step(DAY, sim.epoch);
    }
  };
  return { w, sim, beavers, days };
}

describe("Beavers", () => {
  it("move into a lasting pond with trees nearby, cut them and dam the pond's rim", () => {
    const { w, sim, beavers, days } = pondWorld(true);
    const trees = sim.vegetation.total(TREE);
    days(25);
    expect(beavers.colonies).toHaveLength(0); // the water hasn't lasted long enough yet
    days(10);
    expect(beavers.colonies).toHaveLength(1);
    expect(beavers.takeEvents().length).toBe(1);
    const lodge = beavers.colonies[0].lodge;
    expect(w.rock[lodge] * w.woodShare[lodge]).toBeGreaterThan(0.5); // a lodge of branches
    days(60);
    // They fell whole trees, nearest the pond first, leaving stumps.
    expect(sim.vegetation.total(TREE)).toBeLessThan(trees * 0.97);
    const fellings = beavers.takeFellings();
    expect(fellings.length).toBeGreaterThan(0);
    expect(beavers.stumps.length).toBe(fellings.length);
    for (const f of fellings) {
      // The felled tree is gone from the spot the view drew it at.
      const spot = spotAt(w, f.sx, f.sy, TREE_SALT);
      const n = sim.vegetation.stems[TREE][spot.i];
      expect(n === 0 || spot.rank >= expectedAt(w, n)).toBe(true);
      expect(f.y).toBeLessThan(46);
      // It fell toward the pond (north, to smaller y).
      expect(Math.sin(f.angle)).toBeLessThan(0);
    }
    // ...and raised the low point of the pond's rim with branches packed with mud (a still pond
    // never spills round it, so the dam stays short).
    let woodOnRim = 0;
    let mud = 0;
    for (let y = 18; y < 42; y++) {
      for (let x = 18; x < 42; x++) {
        if (inPit(x, y)) continue;
        const i = w.index(x, y);
        woodOnRim += w.rock[i] * w.woodShare[i];
        mud += w.rockFillTotal(i);
      }
    }
    expect(woodOnRim).toBeGreaterThan(0.5);
    expect(mud).toBeGreaterThan(0.01);
  });

  it("need food: no willows or cottonwoods, no beavers", () => {
    const { beavers, days } = pondWorld(false);
    days(60);
    expect(beavers.colonies).toHaveLength(0);
  });

  it.each([
    ["spilling over it", 9.9],
    ["below it, so it spills only when the pond next fills", 9.83],
  ])("plug a second gap in the pond's side that the dam's ends can't reach (the water %s)", (_, fill) => {
    // The pit walled in by a ring of high ground with two notches in its south side: the lower is
    // where the dam starts, its ends tied straight into the wall; the other, 5 cells along, is out
    // of their reach.
    const south = [30, 40];
    const west = [25, 40];
    const ring = (x: number, y: number) => !inPit(x, y) && x >= 19 && x <= 40 && y >= 19 && y <= 40;
    const ground = (x: number, y: number) =>
      x === south[0] && y === south[1] ? 9.8 : x === west[0] && y === west[1] ? 9.85 : inPit(x, y) ? 9.2 : ring(x, y) ? 10.5 : 9;
    const w = makeWorld(60, 60, ground, {}, [0.5, 0.35, 0.15, 0, 0], 3);
    const sim = new Simulation(w);
    w.pet = 0;
    sim.vegetation.initialise((k, i) => (k === TREE && Math.floor(i / 60) >= 42 && Math.floor(i / 60) < 50 ? 6 : 0));
    const beavers = new Beavers(w, sim.vegetation, () => 0);
    for (let d = 0; d < 100; d++) {
      for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) w.water[w.index(x, y)] = Math.max(w.water[w.index(x, y)], fill - w.soilTop(w.index(x, y)));
      beavers.step(DAY, sim.epoch);
    }
    expect(beavers.colonies).toHaveLength(1);
    const c = beavers.colonies[0];
    expect(c.dam).toContain(w.index(south[0], south[1]));
    // Both gaps built up over the water.
    expect(w.ground(w.index(south[0], south[1]))).toBeGreaterThan(fill + 0.05);
    expect(w.ground(w.index(west[0], west[1]))).toBeGreaterThan(fill + 0.05);
  });

  it("dam a creek across its whole channel, bank to bank, and back it up into a pond", { timeout: 120_000 }, () => {
    const { w, sim, beavers } = creekWorld();
    const pool = w.index(20, 41);
    const before = w.waterLevel(pool);
    for (let d = 0; d < 150; d++) sim.dryStep(DAY);
    expect(beavers.colonies).toHaveLength(1);
    const { dam, damBase } = beavers.colonies[0];
    // Started in the creek bed and carried across the valley floor (a dam the water can't get round)...
    expect(dam.some((j) => j % 41 === 20)).toBe(true);
    const built = dam.filter((j, k) => w.ground(j) > damBase[k] + 0.1);
    const cols = new Set(built.map((j) => j % 41));
    expect(cols.has(20)).toBe(true);
    expect(cols.size).toBeGreaterThanOrEqual(7);
    // ...with a level crest, not one tall plug,
    const crest = built.map((j) => w.ground(j));
    expect(Math.max(...crest) - Math.min(...crest)).toBeLessThan(0.2);
    // ...that holds the creek back in a deeper pond.
    expect(w.waterLevel(pool)).toBeGreaterThan(before + 0.3);
  });
  it("build a night's work at a time, at dusk, so the dam grows in visible steps even on a fine clock", { timeout: 120_000 }, () => {
    const { w, sim, beavers } = creekWorld();
    while (beavers.colonies.length === 0 || beavers.colonies[0].dam.length === 0) sim.dryStep(DAY);
    const c = beavers.colonies[0];
    // Ten-minute steps, as in a wet spell: the dam changes at most once a day, by a whole night's work.
    const STEP = 600;
    const snapshot = () => c.dam.map((j) => w.ground(j));
    let changes = 0;
    for (let d = 0; d < 6; d++) {
      for (let k = 0; k < DAY / STEP; k++) {
        const before = snapshot();
        const was = new Map(c.dam.map((j) => [j, w.ground(j)]));
        const length = c.dam.length;
        sim.dryStep(STEP);
        // (Litter worked into the soil every few days lifts the ground a millimetre: not dam work.)
        if (c.dam.length !== length || snapshot().some((g, i) => Math.abs(g - before[i]) > 5e-3)) {
          changes++;
          // At dusk: the step that passed 9 pm.
          const hour = ((sim.time % DAY) / 3600 + 24) % 24;
          expect(hour).toBeGreaterThanOrEqual(21);
          expect(hour).toBeLessThan(21 + (2 * STEP) / 3600);
          // Carried on by at most a cell (and the one between, on a bend) at each end.
          expect(c.dam.length - length).toBeLessThanOrEqual(4);
          // Tonight's work shows as fresh, and has weathered a week on.
          const worked = c.dam.filter((j, k) => w.ground(j) - (was.get(j) ?? c.damBase[k]) > 1e-3);
          expect(worked.length).toBeGreaterThan(0);
          for (const j of worked) {
            expect(beavers.freshness(j, sim.time)).toBe(1);
            expect(beavers.freshness(j, sim.time + 7 * DAY)).toBe(0);
          }
        }
      }
    }
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(6);
  });

  /** Ponds kept topped up in rectangular pits (x0, y0, x1, y1, exclusive), trees in a band beside each. */
  const pits = (
    W: number,
    H: number,
    list: Array<[number, number, number, number]>,
    setup?: (w: ReturnType<typeof makeWorld>) => void,
    rim: (x: number, y: number) => number = () => 10,
  ) => {
    const inAny = (x: number, y: number) => list.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
    const w = makeWorld(W, H, (x, y) => (inAny(x, y) ? 9.2 : rim(x, y)), {}, [0.5, 0.35, 0.15, 0, 0], 3);
    setup?.(w);
    const sim = new Simulation(w);
    w.pet = 0;
    sim.vegetation.initialise((k, i) => {
      const x = i % W;
      const y = Math.floor(i / W);
      return k === TREE && !inAny(x, y) && list.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 - 6 && y < y1 + 6) ? 6 : 0;
    });
    const beavers = new Beavers(w, sim.vegetation, () => 0);
    for (let d = 0; d < 80; d++) {
      for (let i = 0; i < w.cells; i++) if (inAny(i % W, Math.floor(i / W))) w.water[i] = Math.max(w.water[i], 9.9 - w.soilTop(i));
      beavers.step(DAY, sim.epoch);
    }
    return { w, beavers };
  };

  it("keep their dams and lodges off the map's edge", () => {
    // A pond in a pit running right up to the south edge, its rim lowest at the edge: a notch in
    // its side in the last row.
    const { w, beavers } = pits(60, 60, [[20, 30, 40, 60]], undefined, (x, y) => (x === 19 && y === 59 ? 9.95 : 10));
    expect(beavers.colonies).toHaveLength(1);
    const c = beavers.colonies[0];
    expect(c.dam.length).toBeGreaterThan(0);
    for (const j of [...c.dam, c.lodge]) expect(Math.floor(j / w.width)).toBeLessThan(w.height - 3);
  });

  it("don't settle close to where the river flows onto the map", () => {
    // The whole pit lies within the keep-out (its far corner 10 across and 22 down from the inlet).
    const { beavers } = pits(60, 60, [[20, 8, 40, 24]], (w) => {
      w.sources = [{ x: 30, y: 1, rate: 0, inlet: true, share: 1 }];
    });
    expect(Math.hypot(10, 22)).toBeLessThan(INLET_KEEPOUT);
    expect(beavers.colonies).toHaveLength(0);
  });

  it("settle the pond nearest the outlet first, of two alike", () => {
    // Inlet at the north edge, outlet the south edge; two identical ponds up and down the valley.
    const { w, beavers } = pits(60, 160, [[20, 40, 40, 60], [20, 110, 40, 130]], (w) => {
      w.openEdges.south = true;
      w.sources = [{ x: 30, y: 1, rate: 0, inlet: true, share: 1 }];
    });
    expect(beavers.colonies.length).toBeGreaterThan(0);
    expect(Math.floor(beavers.colonies[0].pond / w.width)).toBeGreaterThan(100);
  });
});
