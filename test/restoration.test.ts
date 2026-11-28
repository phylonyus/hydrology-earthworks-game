import { describe, expect, it } from "vitest";
import { BRIEFS } from "../src/goals";
import { addLoose, dig, fill } from "../src/sim/edits";
import { buildScenario, type MapKind, type Scenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { CATTAIL, CONIFER, GRASS, LATE_TREE, MOSS, PLANT_TYPES, SEDGE, SHRUB, TREE, WILLOW } from "../src/sim/vegetation";

/**
 * Restoration rehearsals (opt-in, slow: an hour or more per run). Each map gets its standard fix
 * applied in code, and the project area is checked to be turning back toward its natural
 * habitat, against the same map left alone:
 *   RESTORE=beaver ARM=treated DAYS=365 npx vitest run test/restoration.test.ts
 * ARM=control runs the untouched map; run the two side by side. STORMS=0 leaves the storms out
 * (base flow and drizzle only): on the CPU a storm over a valley full of ponds takes hours.
 */
const MAP = process.env.RESTORE as MapKind | undefined;
const ARM = process.env.ARM ?? "treated";
const DAYS = Number(process.env.DAYS ?? 365);
/** Days between progress lines. */
const EVERY = Number(process.env.EVERY ?? 30);
const out = (s: string) => process.stderr.write(s + "\n");

/** The standard fix for each map. */
const TREATMENTS: Partial<Record<MapKind, (sc: Scenario) => void>> = {
  // Beaver dam analogues: leaky plugs of rock and wood across the trench every 25 rows, crests
  // a little above the meadow, so the creek backs up and spills out over it.
  beaver: ({ world: w }) => {
    const W = w.width;
    for (let y = 12; y < w.height - 6; y += 25) {
      let lo = -1;
      for (let x = W / 2 - 12; x < W / 2 + 12; x++) if (lo < 0 || w.ground(y * W + x) < w.ground(y * W + lo)) lo = x;
      const crest = Math.max(w.ground(y * W + lo - 6), w.ground(y * W + lo + 6)) + 0.15;
      for (let dy = 0; dy < 2; dy++) {
        for (let x = lo - 5; x <= lo + 5; x++) {
          const i = (y + dy) * W + x;
          const h = crest - w.ground(i);
          if (h > 0) addLoose(w, i, h, (x + dy) % 2 === 0);
        }
      }
    }
  },
  // Plug every drain back up to the fields beside it, and cut three breaches through each levee
  // down to the sunken meadow, so floods spill out.
  marsh: ({ world: w, layout: L }) => {
    const W = w.width;
    const zone = (x: number, y: number) => L!.zoneOf(y * W + Math.min(W - 1, Math.max(0, x)));
    const fields = (x: number, y: number, r: number) => {
      let sum = 0;
      let n = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const yy = y + dy;
          if (yy < 0 || yy >= w.height || zone(x + dx, yy) !== "meadow") continue;
          sum += w.ground(yy * W + x + dx);
          n++;
        }
      }
      return n > 0 ? sum / n : NaN;
    };
    for (let y = 0; y < w.height; y++) {
      for (let x = 0; x < W; x++) {
        if (zone(x, y) !== "ditch") continue;
        const h = fields(x, y, 3) - w.ground(y * W + x);
        if (h > 0) fill(w, x, y, 0, h, 0);
      }
    }
    breachLevees(w, zone, fields);
  },
  // Peat dams across every drain and the collector, about every 10 cells, up to the bog surface;
  peatland: ({ world: w, layout: L }) => {
    const W = w.width;
    for (let y = 0; y < w.height; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        // Diagonal stripes cross the drains (rows) and the collector (round the foot) alike.
        if (L!.zoneOf(i) !== "ditch" || (x + y) % 10 > 1) continue;
        // The bog surface beside the ditch.
        let top = -Infinity;
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            if (y + dy < 0 || y + dy >= w.height || x + dx < 0 || x + dx >= W) continue;
            const j = (y + dy) * W + x + dx;
            if (L!.zoneOf(j) === "drained") top = Math.max(top, w.ground(j));
          }
        }
        // Dams of peat, dug from beside the ditch, as on real bogs (mineral fill would feed it).
        if (top > w.ground(i)) w.soil.deposit(i, [0.02, 0.05, 0.03, 0.9, 0], 0, top - w.ground(i));
      }
    }
    // And level the plough ridges back into the furrows (as the smooth tool does), so no ridge
    // stands dry above the raised water table: the spruce planted on them goes with them.
    const peat = [0.02, 0.05, 0.03, 0.9, 0];
    for (let y = 0; y < w.height; y++) {
      for (let x0 = 0; x0 + 4 <= W; x0 += 4) {
        const cells = [0, 1, 2, 3].map((k) => y * W + x0 + k);
        if (cells.some((i) => L!.zoneOf(i) !== "drained")) continue;
        const mean = cells.reduce((a, i) => a + w.ground(i), 0) / 4;
        for (const i of cells) if (w.ground(i) > mean) w.soil.remove(i, w.ground(i) - mean, null);
        for (const i of cells) if (w.ground(i) < mean) w.soil.deposit(i, peat, 0, mean - w.ground(i));
      }
    }
  },
};

/**
 * A shortcut that shouldn't work (ARM=diverted, on top of the fix): creek water led onto the bog,
 * here straight onto its upper flank (as a diversion that gets it over the rim, or a spring
 * placed there, would). Creek water brings minerals: where it spreads, a fen, not a bog.
 */
const DIVERSIONS: Partial<Record<MapKind, (sc: Scenario) => void>> = {
  peatland: ({ world: w }) => {
    // The whole creek's base flow.
    w.sources.push({ x: 150, y: 62, rate: 0.15 });
  },
};

/** Cut three breaches through each levee down to the meadow beside it. */
function breachLevees(w: Scenario["world"], zone: (x: number, y: number) => string, fields: (x: number, y: number, r: number) => number): void {
  const W = w.width;
  for (const y0 of [60, 130, 200]) {
    for (let y = y0; y < y0 + 6; y++) {
      for (let x = 0; x < W; x++) {
        if (zone(x, y) !== "levee") continue;
        const h = w.ground(y * W + x) - fields(x, y, 8);
        if (h > 0) dig(w, x, y, 0, h);
      }
    }
    // A rock weir across the river just below the breach raises it to the fields, so even its
    // everyday flow spills out through the gap.
    for (let y = y0 + 6; y < y0 + 9; y++) {
      for (let x = 0; x < W; x++) {
        if (zone(x, y) !== "stream") continue;
        const h = fields(x, y0 + 3, 12) + 0.1 - w.ground(y * W + x);
        if (h > 0) addLoose(w, y * W + x, h, false);
      }
    }
  }
}

/** What each map's project area should be turning into, and the measure of it. */
const SIGNS: Partial<Record<MapKind, Array<[string, number[]]>>> = {
  beaver: [
    ["sedge", [SEDGE]],
    ["willow", [WILLOW]],
    ["sagebrush", [SHRUB]],
    ["grass", [GRASS]],
    ["aspen+spruce", [TREE, LATE_TREE]],
  ],
  marsh: [
    ["marsh", [CATTAIL, SEDGE]],
    ["canarygrass", [GRASS]],
  ],
  peatland: [
    ["moss", [MOSS]],
    ["spruce", [CONIFER]],
  ],
};

describe.runIf(MAP)("Restoration rehearsal", () => {
  it(`${MAP} (${ARM}) turns back toward its natural habitat`, { timeout: 8 * 3_600_000 }, () => {
    const kind = MAP as MapKind;
    const sc = buildScenario(kind, 1);
    const { sim, timeline: t } = sc;
    if (ARM === "treated" || ARM === "diverted") {
      TREATMENTS[kind]?.(sc);
      if (ARM === "diverted") DIVERSIONS[kind]?.(sc);
      sim.hydrology.soilChanged();
    }
    if (process.env.STORMS === "0") {
      const clock = t as unknown as { next: { day: number }; climate: { nextEventAfter: () => unknown } };
      clock.next = { ...clock.next, day: Infinity };
      clock.climate.nextEventAfter = () => clock.next;
    }
    // BEAVERS=0: none move in, to see what the fix does on its own.
    if (process.env.BEAVERS === "0") (sim.beavers as unknown as { settle: () => void }).settle = () => {};
    const m = new Metrics(sim, sc.focus);
    const signs = SIGNS[kind] ?? [];
    const cover = (types: number[]) => types.reduce((a, k) => a + m.focusCover[k], 0);
    const kg = (types: number[]) => types.reduce((a, k) => a + m.focusKg[k], 0) / Math.max(1, types.reduce((a, k) => a + m.focusKgStart[k], 0));
    /** Share of the project area whose roots get fen-level nutrients (enough for cattails). */
    const fenFed = () => {
      let n = 0;
      let fed = 0;
      for (let i = 0; i < sc.world.cells; i++) {
        if (!sc.focus?.[i]) continue;
        n++;
        if (sim.vegetation.nutrients[i] > 0.4) fed++;
      }
      return n > 0 ? fed / n : 0;
    };
    const report = () => {
      m.update();
      const goals = BRIEFS[kind].objectives.map((o) => `${o.label}: ${o.reading(sim, m)}`).join("; ");
      out(
        `${kind} ${ARM} day ${t.day.toFixed(0)} (${t.mode}, ${((performance.now() - began) / 60000).toFixed(0)} min) | table ${m.focusDepth.toFixed(2)} m down | ` +
          signs.map(([name, types]) => `${name} ${(cover(types) * 100).toFixed(0)}% (${kg(types).toFixed(2)}x)`).join(" ") +
          ` | fen-fed ${(fenFed() * 100).toFixed(0)}% | colonies ${sim.beavers.colonies.length} | ${goals}`,
      );
    };
    const began = performance.now();
    report();
    const start = { depth: m.focusDepth, cover: signs.map(([, types]) => cover(types)) };
    let next = EVERY;
    while (t.day < DAYS) {
      t.advance(120, 5);
      if (t.day >= next) {
        next += EVERY;
        report();
      }
    }
    report();
    // Where each plant ended up: the project area by depth to the water table.
    const bands = [-Infinity, 0.01, 0.15, 0.3, 0.6, 1, Infinity];
    const area = sc.focus ? sc.focus.reduce((a, f) => a + (f ? 1 : 0), 0) : 0;
    const shown = [...signs, ["cattail", [CATTAIL]] as [string, number[]]];
    for (let b = 0; b + 1 < bands.length; b++) {
      let n = 0;
      const sum = shown.map(() => 0);
      for (let i = 0; i < sc.world.cells; i++) {
        if (!sc.focus?.[i]) continue;
        const d = sim.world.surfaceDepth(i) > 0.01 ? -1 : sim.groundwater.depthToWater(i);
        if (d < bands[b] || d >= bands[b + 1]) continue;
        n++;
        shown.forEach(([, types], s) => {
          for (const k of types) sum[s] += Math.min(1, sim.vegetation.biomass[k][i] / PLANT_TYPES[k].maxBiomass);
        });
      }
      const label = b === 0 ? "under water" : `table ${bands[b]}-${bands[b + 1]} m`;
      out(`  ${label.padEnd(18)} ${((n / area) * 100).toFixed(0).padStart(3)}% of area | ` + shown.map(([name], s) => `${name} ${n ? ((sum[s] / n) * 100).toFixed(0) : "-"}%`).join(" "));
    }
    // How much of the project area's canarygrass hides under other plants on the plants map.
    let grassKg = 0;
    let hiddenKg = 0;
    const hiddenBy = new Map<string, number>();
    for (let i = 0; i < sc.world.cells; i++) {
      if (!sc.focus?.[i]) continue;
      grassKg += sim.vegetation.biomass[GRASS][i];
      const seen = sim.vegetation.seenFromAbove(i);
      if (seen === GRASS) continue;
      hiddenKg += sim.vegetation.biomass[GRASS][i];
      const name = seen < 0 ? "sparse" : PLANT_TYPES[seen].name;
      hiddenBy.set(name, (hiddenBy.get(name) ?? 0) + sim.vegetation.biomass[GRASS][i]);
    }
    out(
      `  grass hidden on the plants map: ${grassKg > 0 ? ((hiddenKg / grassKg) * 100).toFixed(0) : "-"}% (` +
        [...hiddenBy].map(([name, kg]) => `${name} ${((kg / grassKg) * 100).toFixed(0)}%`).join(", ") +
        ")",
    );
    if (ARM === "diverted") {
      // Wherever the creek water got to, it fed a fen.
      expect(fenFed()).toBeGreaterThan(0.05);
      return;
    }
    if (ARM !== "treated") return;
    // The water table came up, and the wetland plants are taking over from the dry-land ones.
    expect(m.focusDepth).toBeLessThan(start.depth - 0.3);
    if (kind === "beaver") {
      expect(cover([SEDGE])).toBeGreaterThan(start.cover[0] + 0.05);
      expect(kg([SHRUB])).toBeLessThan(0.9);
    }
    if (kind === "peatland") {
      expect(m.focusDepth).toBeLessThan(0.3);
      expect(cover([MOSS])).toBeGreaterThan(start.cover[0] + 0.05);
      expect(kg([CONIFER])).toBeLessThan(0.6);
    }
    if (kind === "marsh") {
      expect(cover([CATTAIL, SEDGE])).toBeGreaterThan(start.cover[0] + 0.05);
      expect(kg([GRASS])).toBeLessThan(0.8);
    }
  });
});
