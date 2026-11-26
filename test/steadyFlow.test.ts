import { describe, expect, it } from "vitest";
import { SteadyRouter } from "../src/sim/steadyFlow";
import { addLoose } from "../src/sim/edits";
import { makeWorld, relErr } from "./helpers";

const DAY = 86400;
const inHollow = (x: number, y: number) => x >= 5 && x < 15 && y >= 30 && y < 35;

/** A 20×60 valley sloping south (2%), with a 0.5 m deep hollow across its floor; a spring up top. */
function valley(rate: number) {
  const w = makeWorld(20, 60, (x, y) => 0.02 * (60 - y) + 0.03 * Math.abs(x - 9.5) - (inHollow(x, y) ? 0.5 : 0));
  w.openEdges.south = true;
  w.sources = [{ x: 10, y: 2, rate }];
  return { w, router: new SteadyRouter(w) };
}

describe("Steady routing on the dry clock", () => {
  it("fills the hollow it meets to the spill point and runs on off the map, conserving water", () => {
    const { w, router } = valley(0.01);
    router.route(DAY);
    // The hollow is a level pond, full to where it spills.
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = 30; y < 35; y++) {
      for (let x = 5; x < 15; x++) {
        const l = w.waterLevel(w.index(x, y));
        lo = Math.min(lo, l);
        hi = Math.max(hi, l);
      }
    }
    expect(hi - lo).toBeLessThan(0.02);
    expect(w.surfaceDepth(w.index(10, 32))).toBeGreaterThan(0.4);
    // Below it the run continues, and the rest left across the open edge.
    expect(w.surfaceDepth(w.index(10, 45))).toBeGreaterThan(0);
    expect(router.budget.outflow).toBeGreaterThan(0);
    expect(relErr(w.totalWater() + router.budget.outflow, router.budget.routed)).toBeLessThan(1e-6);
  });

  it("a small spring only partly fills the hollow, leaving a level pond and nothing downstream", () => {
    const { w, router } = valley(0.0001);
    router.route(DAY);
    expect(router.budget.outflow).toBe(0);
    expect(w.surfaceDepth(w.index(10, 32))).toBeGreaterThan(0);
    expect(w.surfaceDepth(w.index(10, 45))).toBe(0);
    expect(relErr(w.totalWater(), router.budget.routed)).toBeLessThan(1e-6);
  });

  it("drains seepage from a field of pits into the pond below, filling it once, conserving water", () => {
    // Pits dotted over the slope above the hollow (those on the valley floor hold water); seepage comes up everywhere.
    const pit = (x: number, y: number) => y >= 6 && y < 26 && x % 3 === 1 && y % 3 === 1;
    const w = makeWorld(20, 60, (x, y) => 0.02 * (60 - y) + 0.03 * Math.abs(x - 9.5) - (inHollow(x, y) ? 0.5 : 0) - (pit(x, y) ? 0.05 : 0));
    w.openEdges.south = true;
    const router = new SteadyRouter(w);
    const loose = new Float32Array(w.cells).fill(0.01);
    for (let i = 0; i < w.cells; i++) w.water[i] += loose[i];
    const before = w.totalWater();
    const r = router as unknown as { fillAndSpill: (a: number, b: number) => { left: number; outlet: number } };
    const fill = r.fillAndSpill.bind(router);
    let fills = 0;
    let pondFills = 0;
    r.fillAndSpill = (a, b) => {
      fills++;
      if (inHollow(a % 20, Math.floor(a / 20))) pondFills++;
      return fill(a, b);
    };
    router.drain(loose, DAY);
    expect(relErr(w.totalWater() + router.budget.outflow, before)).toBeLessThan(1e-6);
    // The pits on the valley floor hold water, and the pond below took the rest in one fill: level.
    expect(w.surfaceDepth(w.index(10, 7))).toBeGreaterThan(0.025);
    expect(w.surfaceDepth(w.index(10, 32))).toBeGreaterThan(0.1);
    expect(Math.abs(w.waterLevel(w.index(6, 31)) - w.waterLevel(w.index(13, 34)))).toBeLessThan(1e-3);
    // Not once per pit spilling into it (its two lowest cells tie, so each starts one).
    expect(pondFills).toBeLessThanOrEqual(2);
    expect(fills).toBeLessThan(60);
  });
  /**
   * A 40×40 basin whose floor rises 2 cm a cell to the north, pitted every few cells like a
   * ploughed bog, closed in by a porous rock berm with a notch to the open south edge.
   */
  function pittedBasin() {
    const inside = (x: number, y: number) => x >= 4 && x < 36 && y >= 4 && y < 36;
    const pit = (x: number, y: number) => x % 4 === 1 && y % 3 === 1;
    const w = makeWorld(40, 40, (x, y) => (inside(x, y) ? 0.02 * (36 - y) - (pit(x, y) ? 0.1 : 0) : y > 36 ? -1 : 0));
    w.openEdges.south = true;
    for (let y = 2; y < 38; y++) {
      for (let x = 2; x < 38; x++) {
        if (inside(x, y) || x < 2 || y < 2) continue;
        if (x < 4 || x >= 36 || y < 4 || y >= 36) addLoose(w, w.index(x, y), y >= 36 && x >= 19 && x <= 20 ? 0.5 : 0.8, false);
      }
    }
    const router = new SteadyRouter(w);
    const r = router as unknown as { fillAndSpill: (a: number, b: number) => unknown };
    const fill = r.fillAndSpill.bind(router);
    const count = { fills: 0 };
    r.fillAndSpill = (a, b) => {
      count.fills++;
      return fill(a, b);
    };
    return { w, router, count };
  }

  it("a pond rising over a pitted floor takes the pits in as it goes, not refilling itself for each", () => {
    const { w, router, count } = pittedBasin();
    w.sources = [{ x: 20, y: 34, rate: 1 }];
    router.route(DAY);
    // Full to the notch's crest and over it, level across the pits it rose over.
    expect(router.budget.outflow).toBeGreaterThan(0);
    expect(Math.abs(w.waterLevel(w.index(9, 10)) - w.waterLevel(w.index(30, 30)))).toBeLessThan(1e-3);
    expect(relErr(w.totalWater() + router.budget.outflow, router.budget.routed)).toBeLessThan(1e-6);
    expect(count.fills).toBeLessThan(10);
  });

  it("seepage into a full pond and its porous berm runs out over the spill, leaving the pond as it was", () => {
    const { w, router } = pittedBasin();
    w.sources = [{ x: 20, y: 34, rate: 1 }];
    router.route(DAY);
    w.sources = [];
    const level = w.waterLevel(w.index(20, 20));
    // Seepage comes up in every berm cell and every pond cell.
    const loose = new Float32Array(w.cells);
    for (let i = 0; i < w.cells; i++) if (w.rock[i] > 0 || w.surfaceDepth(i) > 0) loose[i] = 0.01;
    for (let i = 0; i < w.cells; i++) w.water[i] += loose[i];
    const before = w.totalWater();
    const out = router.budget.outflow;
    router.drain(loose, DAY);
    expect(relErr(w.totalWater() + router.budget.outflow - out, before)).toBeLessThan(1e-6);
    expect(Math.abs(w.waterLevel(w.index(20, 20)) - level)).toBeLessThan(1e-3);
  });
  it("a drain pass caught in a loop still ends, leaving the water where it stands", () => {
    const w = makeWorld(10, 10, () => 0);
    const router = new SteadyRouter(w);
    // Two cells passing their water to each other: a bug, but never a hung page.
    const [a, b] = [w.index(3, 3), w.index(4, 3)];
    (router as unknown as { spillTarget: (i: number) => number }).spillTarget = (i) => (i === a ? b : i === b ? a : -1);
    const loose = new Float32Array(w.cells);
    loose[a] = 0.1;
    w.water[a] += 0.1;
    router.drain(loose, DAY);
    expect(router.budget.cutShort).toBe(1);
    expect(w.totalWater()).toBeCloseTo(0.1, 6);
  });
});
