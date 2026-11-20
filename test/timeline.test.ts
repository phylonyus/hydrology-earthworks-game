import { describe, expect, it } from "vitest";
import { Climate, type ClimateRegime } from "../src/sim/climate";
import { Simulation } from "../src/sim/simulation";
import { Timeline } from "../src/sim/timeline";
import { Weather } from "../src/sim/weather";
import { makeWorld } from "./helpers";

/** A storm every ~10 days: short surges, modest PET. */
const TEST_CLIMATE: ClimateRegime = {
  name: "test",
  eventRate: () => 0.1,
  sampleEvent: () => ({ rainPeak: 0, surgePeak: 0.5, duration: 600 }),
  petMmPerDay: () => 5,
  bigStorm: { rainPeak: 0, surgePeak: 1, duration: 600 },
};

function setup() {
  const w = makeWorld(16, 64, (x, y) => 0.02 * (64 - y) + 0.05 * Math.abs(x - 8), { infiltration: [4e-5, 1e-5, 2e-6, 6e-5, 1e-4] }, [0.8, 0.15, 0.05, 0, 0], 6);
  w.openEdges.south = true;
  w.sources = [{ x: 8, y: 1, rate: 0, inlet: true }];
  const sim = new Simulation(w);
  sim.groundwater.initialise((_bx, _by, low) => low - 4);
  const weather = new Weather(w);
  const timeline = new Timeline(sim, weather, new Climate(TEST_CLIMATE, 3, 100));
  return { w, sim, timeline };
}

describe("Timeline", () => {
  it("cycles dry spells and floods, and floods recharge the aquifer", () => {
    const { w, sim, timeline } = setup();
    expect(timeline.mode).toBe("dry");
    let floods = 0;
    let dries = 0;
    while (timeline.day < 60) {
      const r = timeline.advance(60, 2);
      if (r.floodStarted) floods++;
      if (r.floodEnded) dries++;
    }
    expect(floods).toBeGreaterThanOrEqual(2);
    expect(dries).toBeGreaterThanOrEqual(floods - 1);
    expect(sim.hydrology.budget.recharge).toBeGreaterThan(0);
    expect(sim.groundwater.budget.recharge).toBeGreaterThan(0);
    // Dry spells don't leave water moving.
    if (timeline.mode === "dry") expect(w.qx.every((q) => q === 0)).toBe(true);
  });

  it("stays in flood mode while something feeds water continuously", () => {
    const { w, timeline } = setup();
    w.sources.push({ x: 8, y: 2, rate: 0.05 });
    timeline.advance(60, 2);
    expect(timeline.mode).toBe("flood");
  });

  it("skipping runs straight to the next storm", () => {
    const { timeline } = setup();
    const before = timeline.daysToStorm;
    timeline.skipping = true;
    const r = timeline.advance(0, 0);
    expect(r.floodStarted).toBe(true);
    expect(timeline.daysToStorm).toBeGreaterThan(0);
    expect(timeline.day).toBeGreaterThanOrEqual(before - 1e-6);
  });
});
