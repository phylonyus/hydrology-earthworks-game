import { describe, expect, it } from "vitest";
import { buildScenario, type MapKind } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { DREDGED_FOOT } from "../src/sim/dredged";
import { BOG_SHRUB, CATTAIL, CONIFER, GRASS, MOSS, SEDGE, SHRUB, TREE, WILLOW } from "../src/sim/vegetation";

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

  it("marsh: sunken, drained fields of reed canarygrass below the levees and the oxbow's rim", { timeout: 60_000 }, () => {
    const sc = buildScenario("marsh", 1);
    const { world: w, sim, layout: L } = sc;
    const m = new Metrics(sim, sc.focus);
    expect(m.focusDepth).toBeGreaterThan(0.8);
    expect(m.focusCover[GRASS]).toBeGreaterThan(0.6);
    expect(m.focusCover[CATTAIL] + m.focusCover[SEDGE]).toBeLessThan(0.12);
    // Drains run across the fields, and the fields lie below the levee crests beside them.
    let ditches = 0;
    let lower = 0;
    let rows = 0;
    const W = w.width;
    for (let y = 0; y < w.height; y++) {
      let crest = -Infinity;
      let field = Infinity;
      for (let x = 0; x < W; x++) {
        const z = L!.zoneOf(y * W + x);
        if (z === "ditch") ditches++;
        if (z === "levee") crest = Math.max(crest, w.ground(y * W + x));
        if (z === "meadow" && x > W * 0.15 && x < W * 0.35) field = Math.min(field, w.ground(y * W + x));
      }
      if (crest > -Infinity && field < Infinity) {
        rows++;
        if (crest - field > 1) lower++;
      }
    }
    expect(ditches).toBeGreaterThan(1000);
    expect(lower).toBeGreaterThan(0.9 * rows);
  });

  it("salmon creek: at base flow the fish get up the lower creek and stop at the drop below the dredged reach", { timeout: 1_200_000 }, () => {
    const sc = buildScenario("salmon", 1);
    const { world: w, sim, layout: L } = sc;
    const m = new Metrics(sim, sc.focus, true);
    // No survey until the hydraulic solver has run the creek.
    expect(m.salmon).toBeNull();
    // A quarter kilometre of creek has room for one beaver family.
    expect(sim.beavers.maxColonies).toBe(1);
    // ...above the drop: the creek below it, the salmon's way in, stays free of dams.
    const foot = Math.round(DREDGED_FOOT * w.height);
    const range = sim.beavers.range!;
    expect(range[(foot - 1) * w.width + 60]).toBe(1);
    expect(range.subarray(foot * w.width).every((v) => v === 0)).toBe(true);
    // The creek off the map holds the level the water leaves at: the mouth's lip can't wear down.
    const sills = w.edgeSills();
    for (let x = 0; x < w.width; x++) {
      const i = (w.height - 1) * w.width + x;
      if (sills[i] > -1e9 && w.edgeGrades()[i] > 0) expect(w.edgeSillFloor(i)).toBe(sills[i]);
    }
    // Six hours for the creek to fill its course down to the mouth.
    sim.advance(21600);
    m.update();
    // ...nor before a storm's high water has come and gone.
    expect(m.salmon).toBeNull();
    const surge = w.surge;
    w.surge = 1;
    m.update();
    w.surge = surge;
    m.update();
    const f = m.salmon!;
    // Up the lower creek to the foot of the workings, and no further.
    const toFoot = (1 - DREDGED_FOOT) * w.height;
    expect(f.upstream).toBeGreaterThan(toFoot - 12);
    expect(f.upstream).toBeLessThan(toFoot + 6); // the pool at the foot of the sill
    let ditchReached = 0;
    let ponds = 0;
    for (let i = 0; i < w.cells; i++) {
      // Fish reach the plunge pool the fall has scoured into the lip, and no higher.
      if (L!.zoneOf(i) === "ditch" && f.path[i] === 1 && Math.floor(i / w.width) < DREDGED_FOOT * w.height - 3) ditchReached++;
      if (L!.zoneOf(i) === "dredgepond") ponds++;
    }
    expect(ditchReached).toBe(0);
    // The ditch's clay floor is no spawning bed, and the only pool the fish can reach is the one
    // under the fall, where they wait.
    expect(f.spawning).toBeLessThan(20);
    expect(f.pools).toBeLessThanOrEqual(1);
    // Old dredge ponds lie between the ridges; the tailings are nearly bare.
    expect(ponds).toBeGreaterThan(300);
    expect(m.focusCover[WILLOW] + m.focusCover[TREE]).toBeLessThan(0.1);
  });

  it.each([1, 2, 3, 4])("bog (seed %i): a raised dome drained for forestry: planted spruce and shrub, the moss bleached", { timeout: 60_000 }, (seed) => {
    const sc = buildScenario("peatland", seed);
    const { world: w, sim, layout: L } = sc;
    const m = new Metrics(sim, sc.focus);
    expect(m.focusDepth).toBeGreaterThan(0.4);
    expect(m.focusCover[MOSS]).toBeLessThan(0.2);
    expect(m.focusCover[BOG_SHRUB]).toBeGreaterThan(0.5);
    expect(m.focusCover[CONIFER]).toBeGreaterThan(0.05); // planted rows: one cell in twelve
    const W = w.width;
    const H = w.height;
    // The whole dome is the project, and it stands clear of the land all round it: its crown well
    // above the ground just beyond its foot on every side.
    let crown = -Infinity;
    for (let i = 0; i < w.cells; i++) if (L!.zoneOf(i) === "drained") crown = Math.max(crown, w.ground(i));
    const bx = W * 0.66;
    const by = H * 0.42;
    for (let a = 0; a < 2 * Math.PI; a += 0.2) {
      const x = Math.round(bx + W * 0.2 * 1.15 * Math.cos(a));
      const y = Math.round(by + H * 0.28 * 1.15 * Math.sin(a));
      if (x < 0 || x >= W || y < 0 || y >= H) continue;
      expect(crown - w.ground(y * W + x)).toBeGreaterThan(0.8);
    }
    // Every ditch drains to the stream: walking up the network from where it opens onto the
    // stream bed, the bed never drops, and that reaches every ditch cell. (No dead-end trough
    // below the stream for it to back up into.)
    const isDitch = (i: number) => L!.zoneOf(i) === "ditch";
    const seen = new Uint8Array(w.cells);
    const queue: number[] = [];
    let ditches = 0;
    for (let i = 0; i < w.cells; i++) {
      if (!isDitch(i)) continue;
      ditches++;
      let stream = Infinity;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < w.cells && L!.zoneOf(j) === "stream") stream = Math.min(stream, w.ground(j));
      // A mouth: it opens onto the stream bed at its own level.
      if (stream > w.ground(i) + 0.02) continue;
      queue.push(i);
      seen[i] = 1;
    }
    expect(queue.length).toBeGreaterThan(0);
    while (queue.length > 0) {
      const i = queue.pop()!;
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (j < 0 || j >= w.cells || seen[j] || !isDitch(j) || w.ground(j) < w.ground(i) - 1e-4) continue;
        seen[j] = 1;
        queue.push(j);
      }
    }
    let reached = 0;
    for (let i = 0; i < w.cells; i++) if (isDitch(i) && seen[i]) reached++;
    expect(ditches).toBeGreaterThan(500);
    expect(reached).toBe(ditches);
  });
});

describe("Each map's floods carry their own load", () => {
  it("desert floods run thick with sand, the marsh river with silt and clay, the bog stream nearly clear and organic", { timeout: 120_000 }, () => {
    const kinds = ["desert", "marsh", "creek", "beaver", "peatland"] as MapKind[];
    const loads = Object.fromEntries(
      kinds.map((kind) => {
        const w = buildScenario(kind, 1).world;
        w.surge = w.params.surgeRef;
        const mix = [0, 1, 2, 3].map((k) => w.surgeLoad(k));
        return [kind, { total: mix.reduce((a, b) => a + b, 0), mix, big: (() => ((w.surge *= 4), w.surgeLoad(1)))() / mix[1] }];
      }),
    );
    expect(loads.desert.total).toBeGreaterThan(3 * loads.marsh.total);
    expect(loads.marsh.total).toBeGreaterThan(loads.creek.total);
    expect(loads.creek.total).toBeGreaterThan(loads.beaver.total);
    expect(loads.beaver.total).toBeGreaterThan(5 * loads.peatland.total);
    // The desert's is mostly sand; the marsh river's silt and clay; the bog's organic.
    expect(loads.desert.mix[0]).toBeGreaterThan(loads.desert.total / 2);
    expect(loads.marsh.mix[1] + loads.marsh.mix[2]).toBeGreaterThan(0.75 * loads.marsh.total);
    expect(loads.peatland.mix[3]).toBeGreaterThan(loads.peatland.total / 2);
    // A flood four times the usual carries twice as thick a load.
    for (const kind of kinds) expect(loads[kind].big).toBeCloseTo(2, 5);
  });
});
