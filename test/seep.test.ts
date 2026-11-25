import { describe, expect, it } from "vitest";
import { Simulation } from "../src/sim/simulation";
import { makeWorld } from "./helpers";

describe("Seepage on the wet clock", () => {
  // A closed, gently sloping basin whose water table is about to rise above the ground.
  const setup = () => {
    const w = makeWorld(32, 32, (x) => 10 + 0.02 * x, {}, [0.8, 0.15, 0.05, 0, 0], 8);
    const sim = new Simulation(w);
    sim.groundwater.throughflow = false;
    sim.groundwater.initialise((_bx, _by, low) => low - 0.2);
    // A soaking raises the table above the ground: it seeps out at the next slow step.
    w.recharge.fill(0.3);
    return { w, sim };
  };

  it("comes up steadily over the next slow interval, not all at once", () => {
    const { w, sim } = setup();
    const interval = w.params.slowInterval;
    const held = () => w.seepLeft.reduce((a, d) => a + d, 0);
    while (sim.time < interval + 1) sim.advance(10, 1);
    const after = held();
    expect(after).toBeGreaterThan(0.1); // a real amount was held back...
    let biggest = 0;
    while (sim.time < 2 * interval - 20) {
      const before = held();
      const t = sim.time;
      sim.advance(10, 1);
      biggest = Math.max(biggest, (before - held()) / (sim.time - t));
    }
    // ...and it comes up at the steady rate that empties it over the interval.
    expect(biggest).toBeLessThan((1.01 * after) / interval);
    expect(held()).toBeLessThan(0.05 * after);
  });

  it("what is still held back comes up at once on the dry clock", () => {
    const { w, sim } = setup();
    while (sim.time < w.params.slowInterval + 1) sim.advance(10, 1);
    const held = w.seepLeft.reduce((a, d) => a + d, 0);
    expect(held).toBeGreaterThan(0);
    sim.dryStep(60);
    expect(w.seepLeft.reduce((a, d) => a + d, 0)).toBe(0);
  });
});
