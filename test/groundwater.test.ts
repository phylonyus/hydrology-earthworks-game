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

  it("seeps out where the water table rises above the ground", () => {
    const { w, gw } = setup(0.2);
    for (let i = 0; i < w.cells; i++) w.recharge[i] = 0.3;
    for (let d = 0; d < 5; d++) gw.step(86400);
    expect(w.totalWater()).toBeGreaterThan(0);
    expect(gw.budget.seepage).toBeGreaterThan(0);
    expect(gw.depthToWater(w.index(16, 16))).toBeGreaterThan(-0.05);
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
