import { describe, expect, it } from "vitest";
import { buildScenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { GRASS, SEDGE, SHRUB, WILLOW } from "../src/sim/vegetation";

/**
 * Each restoration map starts looking like its story's problem: the project area is dry and
 * held by dry-land plants, a long way short of its goals. (test/restoration.test.ts checks that
 * fixing the water brings the wetland back.)
 */
describe("Restoration maps start degraded", () => {
  it("beaver valley: a straight trench, the water table two metres down, sagebrush and dry grass, no beavers", { timeout: 60_000 }, () => {
    const sc = buildScenario("beaver", 1);
    const { world: w, sim } = sc;
    const m = new Metrics(sim, sc.focus);
    expect(m.focusDepth).toBeGreaterThan(1.5);
    expect(m.focusCover[SEDGE]).toBeLessThan(0.03);
    expect(m.focusCover[SHRUB]).toBeGreaterThan(0.08);
    expect(m.focusCover[GRASS]).toBeGreaterThan(0.3);
    expect(m.focusCover[WILLOW]).toBeLessThan(0.02);
    expect(sim.beavers.colonies.length).toBe(0);
    // Down the middle of every row runs the trench, well below the meadow beside it.
    const W = w.width;
    for (let y = 10; y < w.height - 10; y += 20) {
      let lo = Infinity;
      for (let x = W / 2 - 6; x <= W / 2 + 6; x++) lo = Math.min(lo, w.ground(y * W + x));
      const meadow = Math.min(w.ground(y * W + W / 2 - 15), w.ground(y * W + W / 2 + 15));
      expect(meadow - lo).toBeGreaterThan(1.5);
    }
  });
});
