import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildScenario, type Scenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { GRASS, SHRUB, TREE } from "../src/sim/vegetation";

/**
 * Long-run gameplay check of the desert map: does restoration work pay off? Slow (minutes), so
 * opt-in: `SCENARIO=1 npx vitest run test/scenario.test.ts`. Set DAYS to change the horizon and
 * LOG to a file path for progress lines. Two scenarios run concurrently is fine (WHICH=none|works).
 */

const DAYS = Number(process.env.DAYS ?? 365);

function log(line: string): void {
  if (process.env.LOG) appendFileSync(process.env.LOG, line + "\n");
}

/** Rock check dams across the sandy wash at the given rows. */
function buildCheckDams(sc: Scenario, rows: number[], height: number): void {
  const w = sc.world;
  const W = w.width;
  for (const y of rows) {
    let lo = W;
    let hi = -1;
    for (let x = 0; x < W; x++) {
      if (w.soil.topFrac(y * W + x, 0) > 0.8) {
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    for (let x = lo - 3; x <= hi + 3; x++) for (let dy = 0; dy < 2; dy++) w.rock[(y + dy) * W + x] += height;
  }
}

/** Trees on the map (stems, any size). */
function treeCount(sc: Scenario): number {
  const n = sc.sim.vegetation.stems[TREE];
  let s = 0;
  for (let i = 0; i < n.length; i++) s += n[i];
  return s * sc.world.params.dx * sc.world.params.dx;
}

function run(label: string, build: (sc: Scenario) => void): { metrics: Metrics; trees: number } {
  const sc = buildScenario("desert", 1);
  build(sc);
  const metrics = new Metrics(sc.sim);
  const { timeline: t, sim } = sc;
  let next = 60;
  while (t.day < DAYS) {
    t.advance(120, 5);
    if (t.day > next) {
      next += 60;
      metrics.update();
      const v = sim.vegetation;
      // Where the trees are: share of tree biomass on the sandy channel bed.
      let inBed = 0;
      let all = 0;
      for (let i = 0; i < sc.world.cells; i++) {
        const b = v.biomass[TREE][i];
        all += b;
        if (sc.world.soil.topFrac(i, 0) > 0.8) inBed += b;
      }
      log(
        `${label} trees in bed ${((100 * inBed) / Math.max(1e-9, all)).toFixed(0)}%`,
      );
      log(
        `${label} day ${t.day.toFixed(0)} woody ${(metrics.biomassChange * 100).toFixed(1)}% ` +
          `grass ${v.total(GRASS).toFixed(0)} shrub ${v.total(SHRUB).toFixed(0)} tree ${v.total(TREE).toFixed(1)} (${treeCount(sc).toFixed(0)} stems) ` +
          `table ${metrics.waterTableChange.toFixed(3)} recharge ${metrics.recharge.toFixed(0)} soilLost ${metrics.soilLost.toFixed(0)} ` +
          `humus ${(metrics.humus * 100).toFixed(3)}% (start ${(metrics.humusStart * 100).toFixed(3)}%)`,
      );
    }
  }
  metrics.update();
  return { metrics, trees: treeCount(sc) };
}

describe.runIf(process.env.SCENARIO)("desert restoration", () => {
  it("check dams beat an untouched desert", { timeout: 3_600_000 }, () => {
    const { metrics: none, trees: treesNone } = run("none ", () => {});
    const { metrics: works, trees: treesWorks } = run("works", (sc) => buildCheckDams(sc, [40, 70, 100, 160, 190, 220], 0.5));
    expect(works.recharge).toBeGreaterThan(none.recharge * 2);
    // soilLost is net export. Silt-laden floods leave the untouched wash about even; the
    // dams trap hundreds of cubic metres more (last run: +56 vs +376 m³ trapped).
    expect(works.soilLost).toBeLessThan(none.soilLost - 200);
    // In a year young trees are still small, so count them rather than weigh them.
    log(`trees: none ${treesNone.toFixed(0)}, works ${treesWorks.toFixed(0)}; woody t: ${none.biomass.toFixed(0)} vs ${works.biomass.toFixed(0)}`);
    expect(treesWorks).toBeGreaterThan(treesNone * 1.3);
  });
});
