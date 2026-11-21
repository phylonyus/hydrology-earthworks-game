import { describe, expect, it } from "vitest";
import { Beavers } from "../src/sim/beavers";
import { Simulation } from "../src/sim/simulation";
import { TREE } from "../src/sim/vegetation";
import { makeWorld } from "./helpers";

const DAY = 86400;
const inPit = (x: number, y: number) => x >= 20 && x < 40 && y >= 20 && y < 40;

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
    // They cut trees, nearest the pond first.
    expect(sim.vegetation.total(TREE)).toBeLessThan(trees * 0.97);
    expect(sim.vegetation.biomass[TREE][w.index(30, 42)]).toBeLessThan(sim.vegetation.biomass[TREE][w.index(30, 49)]);
    // ...and raised the pond's rim with branches packed with mud.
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
    expect(mud).toBeGreaterThan(0.1);
  });

  it("need food: no willows or cottonwoods, no beavers", () => {
    const { beavers, days } = pondWorld(false);
    days(60);
    expect(beavers.colonies).toHaveLength(0);
  });
});
