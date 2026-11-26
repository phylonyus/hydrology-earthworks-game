import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { makeWorld, relErr } from "./helpers";

describe("Groundwater", () => {
  const setup = (depth = 3) => {
    const w = makeWorld(32, 32, () => 10, {}, [0.8, 0.15, 0.05, 0, 0], 8);
    const gw = new Groundwater(w);
    gw.throughflow = false;
    gw.initialise((_bx, _by, low) => low - depth);
    return { w, gw };
  };

  it("turns recharge into a mound that spreads out and conserves water", () => {
    const { w, gw } = setup();
    const before = gw.storage();
    for (let y = 14; y < 18; y++) for (let x = 14; x < 18; x++) w.recharge[w.index(x, y)] = 1;
    gw.step(1);
    const centre = w.index(16, 16);
    const edge = w.index(2, 2);
    const peak = gw.headAt(centre) - gw.headAt(edge);
    expect(peak).toBeGreaterThan(0.5);
    expect(relErr(gw.storage(), before + 16)).toBeLessThan(1e-3);
    for (let d = 0; d < 60; d++) gw.step(86400);
    expect(gw.headAt(centre) - gw.headAt(edge)).toBeLessThan(peak * 0.3);
    expect(relErr(gw.storage(), before + 16)).toBeLessThan(1e-3);
  });

  it("seeps out where the water table rises above the ground, until the water stands as high as the table", () => {
    const { w, gw } = setup(0.2);
    for (let i = 0; i < w.cells; i++) w.recharge[i] = 0.3;
    for (let d = 0; d < 5; d++) gw.step(86400);
    expect(w.totalWater()).toBeGreaterThan(0);
    expect(gw.budget.seepage).toBeGreaterThan(0);
    // The table meets the standing water's surface: no higher (it would go on seeping), and
    // no lower (seeping on, it would have pumped the aquifer out).
    const i = w.index(16, 16);
    expect(Math.abs(gw.headAt(i) - w.ground(i) - w.water[i])).toBeLessThan(0.1);
  });

  it("a ditch cut into the aquifer fills to the water table and stops drawing it down", () => {
    const { w, gw } = setup(0.2);
    // A trench 0.6 m deep down the middle, its water held in (as behind dams).
    for (let y = 0; y < w.height; y++) w.soil.remove(w.index(16, y), 0.6, null);
    for (let i = 0; i < w.cells; i++) w.recharge[i] = 0.25;
    gw.step(86400);
    const i = w.index(16, 16);
    const table = () => gw.headAt(w.index(8, 16));
    for (let d = 0; d < 10; d++) gw.step(86400);
    const settled = table();
    for (let d = 0; d < 30; d++) gw.step(86400);
    // Once the trench is full to the table, nothing more seeps into it: the table holds (seeping on,
    // it fell 0.27 m in this month and the trench stood 2.5 m above it).
    expect(table()).toBeGreaterThan(settled - 0.05);
    expect(Math.abs(w.ground(i) + w.water[i] - gw.headAt(i))).toBeLessThan(0.05);
  });

  it("deep roots draw the table down", () => {
    const { w, gw } = setup();
    const i = w.index(16, 16);
    const h0 = gw.headAt(i);
    for (let d = 0; d < 10; d++) {
      for (let k = 0; k < w.cells; k++) w.gwUptake[k] = 0.005;
      gw.step(86400);
    }
    expect(gw.headAt(i)).toBeLessThan(h0 - 0.1);
  });
});
