import { describe, expect, it } from "vitest";
import { buildScenario, type MapKind } from "../src/sim/maps";

/** Cells under more than 2 cm of water, and the surface water's volume (m³). */
function wetness(sc: ReturnType<typeof buildScenario>) {
  const w = sc.world;
  let wet = 0;
  for (let i = 0; i < w.cells; i++) if (w.water[i] > 0.02) wet++;
  return { wet, water: w.totalWater() * w.params.dx * w.params.dx };
}

/**
 * The dry clock fakes base flow, springs and seepage without hydraulics. After a dry spell the
 * water should lie about where real flow puts it: not spread over the floodplain, ready to rush
 * off and erode when the next storm starts the hydraulics. Slow (a minute), so opt-in:
 * `DRYCLOCK=1 npx vitest run test/dryClock.test.ts`.
 */
describe.runIf(process.env.DRYCLOCK)("Dry clock water", () => {
  for (const kind of ["creek", "peatland", "marsh"] as MapKind[]) {
    it(`${kind}: a dry spell leaves the water about where flowing water puts it`, { timeout: 600_000 }, () => {
      const sc = buildScenario(kind, 1);
      const t = sc.timeline;
      while (t.mode === "wet") t.advance(120, 1);
      const d0 = t.day;
      while (t.mode === "dry" && t.day - d0 < 30) t.advance(0, 1);
      const dry = wetness(sc);
      sc.sim.advance(3600);
      const flowing = wetness(sc);
      process.stderr.write(`${kind}: after ${(t.day - d0).toFixed(0)} dry days ${dry.wet} wet cells, ${dry.water.toFixed(0)} m³; flowing ${flowing.wet}, ${flowing.water.toFixed(0)} m³\n`);
      expect(dry.wet).toBeLessThan(1.6 * flowing.wet);
      expect(dry.water).toBeLessThan(1.5 * flowing.water);
    });
  }
});
