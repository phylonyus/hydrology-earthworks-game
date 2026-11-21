import { describe, expect, it } from "vitest";
import { buildScenario } from "../src/sim/maps";

/**
 * Long-run check of the beaver valley: families move in on their own and their dams flood the
 * basins into ponds. Slow (~100 min for a year), so opt-in: `BEAVER=1 npx vitest run test/beaverValley.test.ts`
 * (DAYS sets the horizon).
 */
const DAYS = Number(process.env.DAYS ?? 365);

describe.runIf(process.env.BEAVER)("Beaver valley", () => {
  it("beavers settle and their dams back the creek up into ponds", { timeout: 4 * 3_600_000 }, () => {
    const sc = buildScenario("beaver", 1);
    const { world: w, sim, timeline: t } = sc;
    const ponded = () => {
      let n = 0;
      for (let i = 0; i < w.cells; i++) if (w.surfaceDepth(i) > 0.3) n++;
      return n;
    };
    // Baseline once the creek has filled its own pools, before any family arrives.
    while (t.day < 30) t.advance(120, 5);
    const start = ponded();
    expect(sim.beavers.colonies.length).toBe(0);
    let next = 30;
    while (t.day < DAYS) {
      t.advance(120, 5);
      if (t.day > next) {
        next += 30;
        const dams = sim.beavers.colonies.map((c) => {
          const built = c.dam.filter((j) => w.rock[j] > 0.05).length;
          const x = c.pond % w.width;
          return `(${x},${(c.pond - x) / w.width}) size ${c.size} dam ${built}/${c.dam.length}`;
        });
        process.stderr.write(`day ${t.day.toFixed(0)} ponded ${ponded()} (start ${start}) colonies ${dams.join("; ")}\n`);
      }
    }
    expect(sim.beavers.colonies.length).toBeGreaterThanOrEqual(2);
    expect(ponded()).toBeGreaterThan(start * 1.5);
  });
});
