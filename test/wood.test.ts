import { describe, expect, it } from "vitest";
import { ageWoodyDebris } from "../src/sim/structures";
import { GRAIN_CLASSES, ORGANIC } from "../src/sim/params";
import { Simulation } from "../src/sim/simulation";
import { makeWorld } from "./helpers";

const YEAR = 365 * 86400;

/** Silt-laden flood down a 12 m channel onto a 0.4 m dam of stone or woody debris. */
function damRun(wood: boolean, seconds: number) {
  const w = makeWorld(12, 90, (x, y) => 0.01 * (90 - y) + 0.02 * Math.abs(x - 5.5), {}, [0.5, 0.35, 0.15, 0, 0], 3);
  w.openEdges.south = true;
  w.sources = Array.from({ length: 12 }, (_, x) => ({ x, y: 0, rate: 0, inlet: true, share: 1 / 12 }));
  w.surge = 1.5;
  const dam = [0, 1].flatMap((dy) => Array.from({ length: 12 }, (_, x) => w.index(x, 45 + dy)));
  for (const i of dam) {
    w.rock[i] = 0.4;
    w.woodShare[i] = wood ? 1 : 0;
  }
  const sim = new Simulation(w);
  sim.advance(seconds);
  // Sediment the reach kept: what came in with the flood, less what left (net of the dam itself,
  // whose buried stone or wood becomes soil).
  const out = sim.flow.outflow.sediment.reduce((a, b) => a + b, 0);
  const held = sim.hydrology.budget.sedimentIn - out;
  const pond = w.surfaceDepth(w.index(6, 43));
  return { held, pond };
}

describe("Woody debris", () => {
  it("a branch dam ponds more and catches sediment faster than a rock dam", { timeout: 60_000 }, () => {
    const rock = damRun(false, 900);
    const wood = damRun(true, 900);
    expect(wood.pond).toBeGreaterThan(rock.pond);
    expect(wood.held).toBeGreaterThan(rock.held * 1.1); // last run: 41.5 vs 36.1 m³ kept, pond 1.73 vs 1.18 m
  });

  it("rots over the years into humus, and big floods break it up", () => {
    const w = makeWorld(6, 6, () => 10, {}, [0.5, 0.35, 0.15, 0, 0], 2);
    const i = w.index(3, 3);
    const j = w.index(2, 2);
    for (const c of [i, j]) {
      w.rock[c] = 0.5;
      w.woodShare[c] = 1;
    }
    w.moisture.fill(w.params.moistureCapacity * 0.6);
    const humus = w.soil.topsoilAmount(i, ORGANIC);
    // Five damp years.
    for (let k = 0; k < 5 * 12; k++) ageWoodyDebris(w, YEAR / 12, 1);
    expect(w.rock[i]).toBeLessThan(0.4);
    expect(w.rock[i]).toBeGreaterThan(0.1);
    expect(w.soil.topsoilAmount(i, ORGANIC)).toBeGreaterThan(humus);
    // A big flood tears into the other pile.
    const before = w.rock[j];
    w.peakShear[j] = 3 * w.params.woodScourShear;
    ageWoodyDebris(w, 600, 1);
    expect(w.rock[j]).toBeLessThan(before * 0.5);
    expect(w.sediment[j * GRAIN_CLASSES + ORGANIC]).toBeGreaterThan(0);
  });
});
