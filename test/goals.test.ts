import { describe, expect, it } from "vitest";
import { BRIEFS, type Brief, Goals, HOLD } from "../src/goals";
import { buildScenario, type MapKind } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { Simulation } from "../src/sim/simulation";
import { makeWorld } from "./helpers";

const DAY = 86400;

describe("Goals", () => {
  // Two objectives driven by plain numbers, on a real (tiny) simulation for its clock.
  const sim = new Simulation(makeWorld(8, 8, () => 1));
  const metrics = new Metrics(sim);
  const value = [0, 0];
  const brief: Brief = {
    name: "Test project",
    story: "",
    objectives: value.map((_, k) => ({
      label: `Goal ${k}`,
      hint: "",
      progress: () => value[k],
      reading: () => `${value[k]}`,
      gauge: () => ({ start: 0, now: value[k], target: 1, better: 1 as const }),
    })),
  };

  it("count an objective only once it has held for the hold time, and the land restored once all have", () => {
    const goals = new Goals(brief, sim, metrics);
    sim.time = 0;
    value[0] = 1;
    expect(goals.check()).toEqual([]);
    sim.time = HOLD - DAY;
    expect(goals.check()).toEqual([]);
    expect(goals.view()[0].holding).toBe(HOLD - DAY);
    // A dip resets the hold: a single storm can't fake it.
    value[0] = 0.9;
    goals.check();
    value[0] = 1;
    sim.time = HOLD;
    goals.check();
    expect(goals.view()[0].holding).toBe(0);
    sim.time = 2 * HOLD;
    expect(goals.check()).toEqual(["✅ Goal 0: done."]);
    expect(goals.isRestored).toBe(false);
    value[1] = 2;
    goals.check();
    sim.time = 3 * HOLD;
    expect(goals.check()).toEqual(["✅ Goal 1: done.", "🏞️ Test project: restored! The land carries on from here."]);
    expect(goals.isRestored).toBe(true);
    expect(goals.view().map((o) => o.progress)).toEqual([1, 1]); // shown capped
    // Restored isn't final: losing an objective says so, and it has to hold again.
    value[1] = 0.5;
    expect(goals.check()).toEqual(["⚠️ Slipping back: goal 1."]);
    expect(goals.isRestored).toBe(false);
  });

  it("an objective met as the player found it isn't announced as done, unless it's lost and won back", () => {
    const goals = new Goals(brief, sim, metrics);
    sim.time = 0;
    value[0] = 1;
    value[1] = 0;
    goals.check();
    sim.time = 2 * HOLD;
    expect(goals.check()).toEqual([]);
    expect(goals.view()[0].met).toBe(true);
    value[0] = 0.5;
    expect(goals.check()).toEqual(["⚠️ Slipping back: goal 0."]);
    value[0] = 1;
    goals.check();
    sim.time = 3 * HOLD;
    expect(goals.check()).toEqual(["✅ Goal 0: done."]);
  });

  it("every map has a story and objectives that read the metrics", { timeout: 60_000 }, () => {
    for (const [kind, b] of Object.entries(BRIEFS) as [MapKind, Brief][]) {
      expect(b.story.length).toBeGreaterThan(20);
      expect(b.objectives.length).toBeGreaterThan(0);
      const sc = buildScenario(kind, 1);
      const m = new Metrics(sc.sim, sc.focus, kind === "salmon");
      // The wetland maps measure over a project area; the desert and the sandbox map-wide.
      expect(m.hasFocus).toBe(["beaver", "marsh", "peatland", "salmon"].includes(kind));
      for (const o of b.objectives) {
        const progress = o.progress(sc.sim, m);
        expect(Number.isFinite(progress)).toBe(true);
        // Nothing is done before the player starts, but the creek valley's keep-it-as-it-is goals
        // (all but the clock's) start met.
        const keeper = kind === "creek" && !o.label.startsWith("Look after");
        if (keeper) expect(progress).toBeGreaterThanOrEqual(1);
        else expect(progress).toBeLessThan(1);
        expect(o.reading(sc.sim, m)).not.toBe("");
        // The gauge shows where it started and the target, and agrees with progress on whether
        // it's met: at the start, the needle sits on the start mark, short of the target.
        const g = o.gauge(sc.sim, m);
        expect(Number.isFinite(g.target)).toBe(true);
        if (!Number.isNaN(g.now)) {
          expect(g.better * (g.now - g.target) >= 0).toBe(progress >= 1);
          if (!Number.isNaN(g.start)) expect(g.now).toBeCloseTo(g.start, 6);
        }
      }
    }
  });

  it("a water-table goal's gauge and progress agree as the table rises past its target", { timeout: 60_000 }, () => {
    const sc = buildScenario("marsh", 1);
    const m = new Metrics(sc.sim, sc.focus);
    const o = BRIEFS.marsh.objectives[0];
    const target = o.gauge(sc.sim, m).target;
    for (const depth of [m.focusDepthStart, target + 0.01, target, target - 0.05]) {
      m.focusDepth = depth;
      const g = o.gauge(sc.sim, m);
      expect(g.now).toBe(depth);
      expect(g.better * (g.now - g.target) >= 0).toBe(o.progress(sc.sim, m) >= 1 - 1e-9);
    }
  });
});
