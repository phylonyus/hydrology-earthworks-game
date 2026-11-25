import { describe, expect, it } from "vitest";
import { BRIEFS } from "../src/goals";
import { addLoose } from "../src/sim/edits";
import { buildScenario, type MapKind, type Scenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { CATTAIL, CONIFER, GRASS, MOSS, SEDGE, SHRUB, WILLOW } from "../src/sim/vegetation";

/**
 * Restoration rehearsals (opt-in, slow: an hour or more per run). Each map gets its standard fix
 * applied in code, and the project area is checked to be turning back toward its natural
 * habitat, against the same map left alone:
 *   RESTORE=beaver ARM=treated DAYS=365 npx vitest run test/restoration.test.ts
 * ARM=control runs the untouched map; run the two side by side.
 */
const MAP = process.env.RESTORE as MapKind | undefined;
const ARM = process.env.ARM ?? "treated";
const DAYS = Number(process.env.DAYS ?? 365);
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
};

/** What each map's project area should be turning into, and the measure of it. */
const SIGNS: Partial<Record<MapKind, Array<[string, number[]]>>> = {
  beaver: [
    ["sedge", [SEDGE]],
    ["willow", [WILLOW]],
    ["sagebrush", [SHRUB]],
    ["grass", [GRASS]],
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
    if (ARM === "treated") {
      TREATMENTS[kind]?.(sc);
      sim.hydrology.soilChanged();
    }
    const m = new Metrics(sim, sc.focus);
    const signs = SIGNS[kind] ?? [];
    const cover = (types: number[]) => types.reduce((a, k) => a + m.focusCover[k], 0);
    const kg = (types: number[]) => types.reduce((a, k) => a + m.focusKg[k], 0) / Math.max(1, types.reduce((a, k) => a + m.focusKgStart[k], 0));
    const report = () => {
      m.update();
      const goals = BRIEFS[kind].objectives.map((o) => `${o.label}: ${o.reading(sim, m)}`).join("; ");
      out(
        `${kind} ${ARM} day ${t.day.toFixed(0)} | table ${m.focusDepth.toFixed(2)} m down | ` +
          signs.map(([name, types]) => `${name} ${(cover(types) * 100).toFixed(0)}% (${kg(types).toFixed(2)}x)`).join(" ") +
          ` | colonies ${sim.beavers.colonies.length} | ${goals}`,
      );
    };
    report();
    const start = { depth: m.focusDepth, cover: signs.map(([, types]) => cover(types)) };
    let next = 30;
    while (t.day < DAYS) {
      t.advance(120, 5);
      if (t.day >= next) {
        next += 30;
        report();
      }
    }
    report();
    if (ARM !== "treated") return;
    // The water table came up, and the wetland plants are taking over from the dry-land ones.
    expect(m.focusDepth).toBeLessThan(start.depth - 0.3);
    if (kind === "beaver") {
      expect(cover([SEDGE])).toBeGreaterThan(start.cover[0] + 0.05);
      expect(kg([SHRUB])).toBeLessThan(0.9);
    }
  });
});
