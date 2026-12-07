import { describe, expect, it } from "vitest";
import { BRIEFS, Goals } from "../src/goals";
import { addLoose, dig, fill, plant } from "../src/sim/edits";
import { DREDGED_FOOT, DREDGED_TOP } from "../src/sim/dredged";
import { traceDistance } from "../src/sim/wetlands";
import { valleyForSeed } from "../src/sim/terrain";
import { buildScenario, type MapKind, type Scenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { writePng } from "./png";
import { Filmstrip, standardPanels } from "./film";
import { paramChanges, readSave, type LoadedSave } from "../src/sim/savegame";
import { readFileSync } from "node:fs";
import { whyStopped } from "./fishwhy";
import { CATTAIL, CONIFER, GRASS, LATE_TREE, MOSS, PLANT_TYPES, SEDGE, SHRUB, TREE, WILLOW } from "../src/sim/vegetation";

/**
 * Restoration rehearsals (opt-in, slow: an hour or more per run). Each map gets its standard fix
 * applied in code, and the project area is checked to be turning back toward its natural
 * habitat, against the same map left alone:
 *   RESTORE=beaver ARM=treated DAYS=365 npx vitest run test/restoration.test.ts
 * ARM=control runs the untouched map; run the two side by side. On the salmon creek, ARM=dropdig and
 * ARM=droprock try a fix at the drop alone (DROP_FIXES). STORMS=0 leaves the storms out
 * (base flow and drizzle only): on the CPU a storm over a valley full of ponds takes hours.
 */
const MAP = process.env.RESTORE as MapKind | undefined;
const ARM = process.env.ARM ?? "treated";
const DAYS = Number(process.env.DAYS ?? 365);
/** Days between progress lines. */
const EVERY = Number(process.env.EVERY ?? 30);
const out = (s: string) => process.stderr.write(s + "\n");

/** The standard fix for each map. */
/** The salmon treatment's new channel: its centreline x on each row it runs (for PROFILE). */
const salmonCourse = new Map<number, number>();

export const TREATMENTS: Partial<Record<MapKind, (sc: Scenario) => void>> = {
  // A new creek through the tailings: a winding channel 4 m wide, cut from the creek above the
  // workings to the creek below them on an even grade (no drop), its banks graded down to a
  // floodplain; pools dug every 25 rows behind a log jam on one bank; the ditch blocked at its
  // head; and willow planted along the new banks.
  salmon: ({ world: w, layout: L, sim }) => {
    const W = w.width;
    const H = w.height;
    const centre = (y: number, zone: string) => {
      let sum = 0;
      let n = 0;
      for (let x = 0; x < W; x++) if (L!.zoneOf(y * W + x) === zone) (sum += x), n++;
      return n > 0 ? sum / n : NaN;
    };
    const bedOf = (y: number) => {
      let lo = Infinity;
      for (let x = 0; x < W; x++) if (L!.zoneOf(y * W + x) === "stream") lo = Math.min(lo, w.ground(y * W + x));
      return lo;
    };
    const top = Math.round(DREDGED_TOP * H);
    const foot = Math.round(DREDGED_FOOT * H);
    const y0 = top - 12;
    const y1 = foot + 14;
    const x0 = centre(y0, "stream");
    const x1 = centre(y1, "stream");
    const z0 = bedOf(y0);
    const z1 = bedOf(y1);
    const pts: Array<[number, number]> = [];
    for (let y = y0; y <= y1; y++) {
      const t = (y - y0) / (y1 - y0);
      const ends = Math.sin(Math.PI * t);
      pts.push([x0 + (x1 - x0) * t + ends * (22 + 12 * Math.sin(y / 15)), y]);
      salmonCourse.set(y, pts[pts.length - 1][0]);
    }
    const tailings = [0.22, 0.05, 0.02, 0, 0.71];
    // Cut to the distance from the centreline, so the channel keeps its width through the bends.
    const dist = new Float32Array(w.cells).fill(1e9);
    traceDistance(dist, W, H, pts, 12);
    for (let i = 0; i < w.cells; i++) {
      const y = Math.floor(i / W);
      const d = dist[i];
      if (d > 12 || y < y0 - 3 || y > y1 + 3) continue;
      const bed = z0 + ((z1 - z0) * Math.min(1, Math.max(0, (y - y0) / (y1 - y0))));
      // Channel 4 m wide, banks up to a floodplain 0.7 m above its bed, sloping up beyond.
      const want = d <= 2 ? bed : d <= 7 ? bed + 0.7 : bed + 0.7 + (d - 7) * 0.4;
      // Digging takes the ditch's boulders out with it.
      if (d <= 7) w.rock[i] = 0;
      const h = w.ground(i) - want;
      if (h > 0) w.soil.remove(i, Math.min(h, w.soil.total[i] - 0.05), null);
      // Fill only between the ends: beyond them it would plug the old creek the cut joins.
      else if (d <= 7 && y >= y0 && y <= y1) w.soil.deposit(i, tailings, 0, -h);
    }
    // Pools, each behind a log jam on alternate banks.
    for (let k = 0; k < pts.length; k += 25) {
      const [cx, y] = pts[k];
      for (let dy = 0; dy < 4; dy++) dig(w, Math.round(cx), y + dy, 1.2, 0.7);
      const side = (k / 25) % 2 === 0 ? -1 : 1;
      for (let dy = -2; dy <= 0; dy++) addLoose(w, (y + dy) * W + Math.round(cx + side * 2), 0.6, true);
    }
    // Block the ditch where the new channel leaves it, up to the floodplain.
    for (let y = top - 6; y < top + 10; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (L!.zoneOf(i) !== "ditch") continue;
        const h = z0 + 1.2 - w.ground(i);
        // Cell by cell: the fill brush would spill into the new channel beside it.
        if (h > 0 && dist[i] > 2) w.soil.deposit(i, tailings, 0, h);
      }
    }
    // Willow stakes along both banks.
    for (let k = 0; k < pts.length; k += 2) {
      const [cx, y] = pts[k];
      for (const side of [-1, 1]) plant(w, sim.vegetation, cx + side * 3, y, 1.5, 0.6);
    }
  },
  // Beaver dam analogues: leaky plugs of rock and wood across the trench every 25 rows, crests
  // a little above the meadow, so the creek backs up and spills out over it.
  // Leaky check dams of rock and wood across the gully every 15 m from just above its headcut
  // down to the map's foot, each crested a little under the lower of the gully's rims.
  creek: ({ world: w }) => {
    const W = w.width;
    const head = Math.round(valleyForSeed(1).headcutAt * w.height) - 4;
    for (let y = head; y < w.height - 6; y += 15) {
      let lo = 0;
      for (let x = 0; x < W; x++) if (w.ground(y * W + x) < w.ground(y * W + lo)) lo = x;
      const crest = Math.min(w.ground(y * W + lo - 7), w.ground(y * W + lo + 7)) - 0.2;
      for (let dy = 0; dy < 2; dy++) {
        for (let x = lo - 7; x <= lo + 7; x++) {
          const i = (y + dy) * W + x;
          const h = crest - w.ground(i);
          if (h > 0) addLoose(w, i, h, (x + dy) % 2 === 0);
        }
      }
    }
  },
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

/**
 * A player's fix at the salmon creek's drop alone, leaving the ditch as it is (ARM=dropdig: the
 * ditch's last 30 rows dug down to an even grade onto the creek below; ARM=droprock: a rock ramp
 * built up from the creek below to the ditch's lip over 12 rows).
 */
const DROP_FIXES: Record<string, (sc: Scenario) => void> = {
  dropdig: ({ world: w, layout: L }) => {
    const W = w.width;
    const foot = Math.round(DREDGED_FOOT * w.height);
    const low = (y: number) => {
      let lo = Infinity;
      for (let x = 0; x < W; x++) if (L!.zoneOf(y * W + x) === "stream") lo = Math.min(lo, w.ground(y * W + x));
      return lo;
    };
    const ditchBed = (y: number) => {
      let lo = Infinity;
      for (let x = 0; x < W; x++) if (L!.zoneOf(y * W + x) === "ditch") lo = Math.min(lo, w.ground(y * W + x));
      return lo;
    };
    const y0 = foot - 30;
    const z0 = ditchBed(y0);
    const z1 = low(foot + 3);
    for (let y = y0; y <= foot + 2; y++) {
      const want = z0 + ((z1 - z0) * (y - y0)) / (foot + 3 - y0);
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const z = L!.zoneOf(i);
        if (z !== "ditch" && z !== "stream") continue;
        const h = w.ground(i) - want;
        w.rock[i] = 0;
        if (h > 0) w.soil.remove(i, Math.min(h, w.soil.total[i] - 0.05), null);
      }
    }
  },
  droprock: ({ world: w, layout: L }) => {
    const W = w.width;
    const foot = Math.round(DREDGED_FOOT * w.height);
    let lipBed = Infinity;
    for (let x = 0; x < W; x++) if (L!.zoneOf((foot - 3) * W + x) === "ditch") lipBed = Math.min(lipBed, w.ground((foot - 3) * W + x));
    for (let y = foot + 1; y <= foot + 12; y++) {
      const want = lipBed - (0.9 * (y - foot)) / 12;
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (L!.zoneOf(i) !== "stream") continue;
        const h = want - w.ground(i);
        if (h > 0) addLoose(w, i, h, false);
      }
    }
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

/**
 * LOAD=file.earthworks: carry on a game saved in the browser (ARM=control: as the player left
 * it). DAYS=0 just reads it: the salmon survey as saved, where the fish stop and why, and PROFILE.
 */
const LOAD = process.env.LOAD;

describe.runIf(MAP || LOAD)("Restoration rehearsal", () => {
  it(`${MAP ?? LOAD} (${ARM}) turns back toward its natural habitat`, { timeout: 8 * 3_600_000 }, async () => {
    const save: LoadedSave | null = LOAD ? await readSave(new Uint8Array(readFileSync(LOAD))) : null;
    const kind = save ? save.header.kind : (MAP as MapKind);
    const sc = buildScenario(kind, save ? save.header.seed : 1);
    const { sim, timeline: t } = sc;
    // A loaded game is the player's own: no fix of ours on top of it.
    if (!save && (ARM === "treated" || ARM === "diverted")) {
      TREATMENTS[kind]?.(sc);
      if (ARM === "diverted") DIVERSIONS[kind]?.(sc);
      sim.hydrology.soilChanged();
    }
    if (!save && DROP_FIXES[ARM]) {
      DROP_FIXES[ARM](sc);
      sim.hydrology.soilChanged();
    }
    if (process.env.STORMS === "0") {
      const clock = t as unknown as { next: { day: number }; climate: { nextEventAfter: () => unknown } };
      clock.next = { ...clock.next, day: Infinity };
      clock.climate.nextEventAfter = () => clock.next;
    }
    // BEAVERS=0: none move in, to see what the fix does on its own.
    if (process.env.BEAVERS === "0") (sim.beavers as unknown as { settle: () => void }).settle = () => {};
    // SEDIMENT=x: scale what the creek brings onto the map (0: clear), to see where a bed's sand comes from.
    if (process.env.SEDIMENT) {
      const k = Number(process.env.SEDIMENT);
      sc.world.params.surgeSediment = sc.world.params.surgeSediment.map((v) => v * k) as typeof sc.world.params.surgeSediment;
    }
    const m = new Metrics(sim, sc.focus, kind === "salmon");
    // As the game does on the creek valley: the creek fills its course with erosion off, then the
    // scoreboard starts.
    if (kind === "creek" && !save) {
      sim.erosionEnabled = false;
      t.advance(600, 0);
      sim.erosionEnabled = true;
      sc.world.bedChange.fill(0);
      m.reset();
    }
    if (save) {
      const h = save.header;
      out(`loaded ${LOAD}: ${h.kind} seed ${h.seed}, day ${h.day.toFixed(1)}, saved ${h.savedAt} (${h.solver})`);
      for (const c of paramChanges(h.params, sc.world.params)) out(`  parameter changed since: ${c}`);
      const misfits = save.apply({ world: sc.world, sim, weather: sc.weather, timeline: t, metrics: m });
      // (The browser also saves the goals and milestones, which a rehearsal has no use for.)
      const lost = misfits.filter((p) => !["milestones", "goals", "session"].includes(p));
      if (lost.length) out(`  didn't fit today's game: ${lost.join(", ")}`);
      // As the browser's Load does: the CPU's soil caches go stale while the GPU runs the water.
      sim.hydrology.soilChanged();
      sim.invalidateGpu();
      if (m.salmon) out(whyStopped(sc.world, m.salmon.path));
    }
    // Creek valley diagnostics: sediment in and out since the start, and the riparian strip (within 8 m of the creek's row-lowest cell).
    const sedIn0 = sim.hydrology.budget.sedimentIn;
    const sedOut0 = sim.flow.outflow.sediment.reduce((a, b) => a + b, 0);
    const ob0 = { ...sim.vegetation.organicBudget };
    const riparian: number[] = [];
    if (kind === "creek")
      for (let y = 0; y < sc.world.height; y++) {
        let lo = 0;
        for (let x = 0; x < sc.world.width; x++) if (sc.world.ground(y * sc.world.width + x) < sc.world.ground(y * sc.world.width + lo)) lo = x;
        for (let x = Math.max(0, lo - 8); x <= Math.min(sc.world.width - 1, lo + 8); x++) riparian.push(y * sc.world.width + x);
      }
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
      if (kind === "salmon" && why) out("  " + why);
      if (kind === "creek") {
        const gIn = sim.hydrology.budget.sedimentIn - sedIn0;
        const gOut = sim.flow.outflow.sediment.reduce((a, b) => a + b, 0) - sedOut0;
        let strip = 0;
        for (const i of riparian) strip += Math.max(0, sim.groundwater.depthToWater(i));
        const ob = sim.vegetation.organicBudget;
        out(`  soil ${(-m.soilLost).toFixed(1)} m³ (in ${gIn.toFixed(0)} out ${gOut.toFixed(0)}) | strip table ${(strip / riparian.length).toFixed(2)} m down | organic: litter ${(ob.litter - ob0.litter).toFixed(1)} washed ${(ob.washedAway - ob0.washedAway).toFixed(1)} rotted ${(ob.decomposed - ob0.decomposed).toFixed(1)} m³`);
        out("  stands " + [GRASS, SEDGE, SHRUB, WILLOW, TREE].map((k) => `${PLANT_TYPES[k].name} ${(m.focusStands[k] * 100).toFixed(1)}%`).join(" "));
      }
    };
    /**
     * Why the reachable channel isn't spawning bed, inside the project area and out of it (the
     * intact reaches): the first test each cell fails, and the mean gravel and fines in its top
     * 10 cm.
     */
    const spawnWhy = (path: Uint8Array) => {
      const w = sc.world;
      const fr = new Float64Array(5);
      const tally = (inside: boolean) => {
        const n: Record<string, number> = { shallow: 0, deep: 0, slow: 0, fast: 0, rock: 0, sandy: 0, fines: 0, ok: 0 };
        let gravel = 0;
        let fines = 0;
        let cells = 0;
        for (let i = 0; i < w.cells; i++) {
          if (path[i] !== 1 || !!sc.focus?.[i] !== inside) continue;
          const h = w.water[i];
          const v = Math.hypot(w.vx[i], w.vy[i]);
          w.soil.surfaceFracs(i, 0.1, fr);
          cells++;
          gravel += fr[4];
          fines += fr[1] + fr[2] + fr[3];
          const why =
            h < 0.15 ? "shallow" : h > 0.6 ? "deep" : v < 0.3 ? "slow" : v > 1.2 ? "fast" : w.rock[i] > 0.05 ? "rock" : fr[4] < 0.5 ? "sandy" : fr[1] + fr[2] + fr[3] > 0.15 ? "fines" : "ok";
          n[why]++;
        }
        return `${cells} cells, gravel ${(gravel / Math.max(1, cells)).toFixed(2)} fines ${(fines / Math.max(1, cells)).toFixed(2)}: ` + Object.entries(n).filter(([, c]) => c > 0).map(([k, c]) => `${k} ${c}`).join(" ");
      };
      return `spawn, area: ${tally(true)} | reaches: ${tally(false)}`;
    };
    let why = "";
    // PROFILE=1: the creek's bed down the map (lowest ground of its channel in each row), start and end.
    const bedRow = (y: number) => {
      let lo = Infinity;
      let at = 0;
      const cx = salmonCourse.get(y);
      for (let x = 0; x < sc.world.width; x++) {
        const z = sc.layout?.zoneOf(y * sc.world.width + x);
        const on = cx !== undefined ? Math.abs(x - cx) <= 2 : z === "ditch" || z === "stream";
        if (on && sc.world.ground(y * sc.world.width + x) < lo) (lo = sc.world.ground(y * sc.world.width + x)), (at = x);
      }
      return [lo, at];
    };
    const profileStart = Array.from({ length: sc.world.height }, (_, y) => bedRow(y));
    /** The profile with the water as the last survey saw it. */
    let profileAtSurvey = "";
    const profile = () => {
      const lines: string[] = [];
      // PROFILE=a-b,c-d: every row in those ranges; otherwise every third row.
      const ranges = (process.env.PROFILE ?? "").split(",").map((r) => r.split("-").map(Number)).filter((r) => r.length === 2);
      const rows = ranges.length ? ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)) : Array.from({ length: Math.ceil(sc.world.height / 3) }, (_, k) => 3 * k);
      // Which plants make up the drag: the top two by their share of plant n.
      const drag = (i: number) => {
        const by = PLANT_TYPES.map((t, k) => [t.roughness * Math.min(1, sim.vegetation.biomass[k][i] / t.maxBiomass), k] as const).sort((a, b) => b[0] - a[0]).slice(0, 2).filter(([n]) => n > 0.005);
        return by.length ? " (" + by.map(([n, k]) => `${PLANT_TYPES[k].name} ${n.toFixed(3)}`).join(", ") + ")" : "";
      };
      for (const y of rows) {
        const [z, x] = bedRow(y);
        const i = y * sc.world.width + x;
        const v = Math.hypot(sc.world.vx[i], sc.world.vy[i]);
        // Discharge down through the row (m³/s): the flow across its faces with the row above.
        let q = 0;
        for (let x = 0; x < sc.world.width; x++) q += sc.world.qy[y * sc.world.width + x] * sc.world.params.dx;
        lines.push(`  row ${y} Q ${q.toFixed(2)} x ${x}: bed ${profileStart[y][0].toFixed(2)} -> ${z.toFixed(2)} (${(z - profileStart[y][0]).toFixed(2)}) water ${sc.world.water[i].toFixed(2)} at ${v.toFixed(2)} m/s, level ${(z + sc.world.water[i]).toFixed(2)} rock ${sc.world.rock[i].toFixed(2)} n+ ${sc.world.plantRoughness[i].toFixed(3)} wood ${sc.world.woodShare[i].toFixed(2)} peak ${floodShear[i].toFixed(0)} Pa${drag(i)}`);
      }
      return lines.join("\n");
    };
    // The highest bed shear each cell has seen (Pa), for PROFILE.
    const floodShear = new Float32Array(sc.world.cells);
    if (save && process.env.PROFILE) profileAtSurvey = `  as saved:\n` + profile();
    // FILM=file.png: a filmstrip of the grid every FILM_EVERY days (FILM_BOX=x0,y0,x1,y1,zoom to crop).
    const filmBox = (process.env.FILM_BOX ?? `0,0,${sc.world.width},${sc.world.height},1`).split(",").map(Number);
    const film = process.env.FILM
      ? new Filmstrip(sc.world, standardPanels(sc.world, kind === "salmon" ? () => m.salmon : undefined), [filmBox[0], filmBox[1], filmBox[2], filmBox[3]], filmBox[4])
      : null;
    const FILM_EVERY = Number(process.env.FILM_EVERY ?? EVERY);
    let nextFrame = t.day + FILM_EVERY;
    film?.capture("day 0");
    // The goals as the game tracks them, every step: each met, lost or slipping, as it happens,
    // and the lowest each one's progress fell.
    const goals = new Goals(BRIEFS[kind], sim, m);
    const lowest = BRIEFS[kind].objectives.map(() => Infinity);
    const began = performance.now();
    report();
    const start = { depth: m.focusDepth, cover: signs.map(([, types]) => cover(types)) };
    let next = t.day + EVERY;
    while (t.day < DAYS) {
      t.advance(120, 5);
      if (kind !== "salmon") m.update(); // (the salmon survey below updates it)
      for (const msg of goals.check()) out(`  day ${t.day.toFixed(1)}: ${msg}`);
      BRIEFS[kind].objectives.forEach((o, k) => (lowest[k] = Math.min(lowest[k], o.progress(sim, m))));
      for (let i = 0; i < sc.world.cells; i++) if (sc.world.peakShear[i] > floodShear[i]) floodShear[i] = sc.world.peakShear[i];
      // The salmon survey runs in the tail of each storm (as the game updates every frame).
      if (kind === "salmon") {
        const was = m.salmon;
        m.update();
        // Read the channel as the survey saw it, in the same step.
        if (m.salmon !== was && m.salmon) why = `day ${t.day.toFixed(1)} surge ${sc.world.surge.toFixed(2)}: ` + spawnWhy(m.salmon.path);
        if (m.salmon !== was && process.env.PROFILE) profileAtSurvey = `  survey on day ${t.day.toFixed(1)}:\n` + profile();
      }
      if (t.day >= next) {
        next += EVERY;
        report();
      }
      if (film && t.day >= nextFrame) {
        nextFrame += FILM_EVERY;
        film.capture(`day ${t.day.toFixed(0)}`);
      }
    }
    report();
    if (lowest.length) out("lowest progress: " + BRIEFS[kind].objectives.map((o, k) => `${o.label} ${lowest[k].toFixed(2)}`).join("; "));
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
    if (kind === "salmon" && m.salmon) out(whyStopped(sc.world, m.salmon.path));
    if (process.env.PROFILE) out(profileAtSurvey);
    if (film) {
      film.capture(`day ${t.day.toFixed(0)}`);
      film.write(process.env.FILM!);
      out(`  film ${process.env.FILM}: columns ${film.labels.join(", ")}`);
    }
    // SNAP=file.png: the map as it ends, shaded, with the salmon survey on it on a salmon creek.
    if (process.env.SNAP) {
      const w = sc.world;
      const W = w.width;
      const f = m.salmon;
      // SNAP_BOX=x0,y0,x1,y1,scale: a close-up.
      const [bx0, by0, bx1, by1, zoom] = (process.env.SNAP_BOX ?? `0,0,${W},${w.height},1`).split(",").map(Number);
      writePng(process.env.SNAP, (bx1 - bx0) * zoom, (by1 - by0) * zoom, (px, py) => {
        const x = bx0 + Math.floor(px / zoom);
        const y = by0 + Math.floor(py / zoom);
        const i = y * W + x;
        const z = w.ground(i);
        const slope = z - w.ground(y * W + Math.min(W - 1, x + 1)) + z - w.ground(Math.min(w.height - 1, y + 1) * W + x);
        const light = Math.max(0.25, Math.min(1.2, 0.8 + 2.5 * slope));
        const woody = [WILLOW, TREE, LATE_TREE, CONIFER].some((k) => sim.vegetation.biomass[k][i] > 0.3 * PLANT_TYPES[k].maxBiomass);
        let c: readonly [number, number, number] = woody ? [70, 115, 60] : w.soil.topFrac(i, 4) > 0.5 ? [170, 165, 150] : [160, 160, 115];
        if (w.water[i] > 0.02) c = [60, 120, 190];
        if (f?.path[i] === 1) c = [40, 200, 190];
        if (f?.path[i] === 2) c = [230, 50, 40];
        if (f?.habitat[i] === 1) c = [240, 200, 40];
        if (f?.habitat[i] === 2 && f.path[i] === 1) c = [70, 40, 160];
        return [c[0] * light, c[1] * light, c[2] * light];
      });
    }
    if (!save && ARM === "diverted") {
      // Wherever the creek water got to, it fed a fen.
      expect(fenFed()).toBeGreaterThan(0.05);
      return;
    }
    if (save || ARM !== "treated") return;
    if (kind === "salmon") {
      // The fish get up through the workings, and find gravel and pools there.
      const goals = BRIEFS.salmon.objectives;
      expect(goals[0].progress(sim, m)).toBeGreaterThanOrEqual(1);
      expect(goals[1].progress(sim, m)).toBeGreaterThanOrEqual(1);
      expect(goals[2].progress(sim, m)).toBeGreaterThanOrEqual(1);
      return;
    }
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
