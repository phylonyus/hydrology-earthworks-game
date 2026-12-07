import type { MapKind } from "./sim/maps";
import type { Metrics } from "./sim/metrics";
import { DREDGED_TOP } from "./sim/dredged";
import type { SalmonSurvey } from "./sim/salmon";
import type { Simulation } from "./sim/simulation";
import { CATTAIL, CONIFER, GRASS, MOSS, SEDGE, WILLOW } from "./sim/vegetation";

/**
 * Each map's restoration project: the story of what went wrong with the land, and objectives
 * that say what healthy looks like. See "Restoration Scenarios Design.md". The targets are
 * first guesses, to tune by playing. Wetland maps measure over their project area (the meadow,
 * floodplain or drained bog: Scenario.focus); the desert's measures are map-wide.
 */
export interface Objective {
  label: string;
  /** Why it matters / how to get there (a tooltip). */
  hint: string;
  /** Progress toward the target: 1 or more is met. */
  progress(sim: Simulation, metrics: Metrics): number;
  /** The measure now against its target, e.g. "+0.12 / +0.50 m". */
  reading(sim: Simulation, metrics: Metrics): string;
  /** The measure at the start, now and its target, for the gauge. */
  gauge(sim: Simulation, metrics: Metrics): Gauge;
}

/**
 * A goal's measure on a gauge: where it started (NaN if it has no start), where it is now (NaN
 * while there's nothing to show yet), and the target. `better` is the direction that's closer
 * to healthy: +1 for more, -1 for less. The goal is met with `now` at or past `target` that way.
 */
export interface Gauge {
  start: number;
  now: number;
  target: number;
  better: 1 | -1;
}

export interface Brief {
  /** The project's name. */
  name: string;
  /** What happened to this land, and what the player is here to do. */
  story: string;
  objectives: Objective[];
  /** The banner once every objective is met (default: the land restored). */
  done?: string;
}

/** An objective must hold this long (sim seconds) to count: one storm can't fake it. */
export const HOLD = 30 * 86400;

/** The bog's peat counts as no longer rotting at under this loss over 90 days (m³). */
const PEAT_LOSS = 2;
const signed = (v: number, digits: number) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(digits);
/** The water table under the project area up to within `depth` (m) of the surface, on average. */
function tableWithin(where: string, depth: number, hint: string): Objective {
  return {
    label: `Raise the water table ${where}`,
    hint,
    progress: (_s, m) => {
      const span = m.focusDepthStart - depth;
      if (span <= 0) return m.focusDepth <= depth ? 1 : 0;
      return (m.focusDepthStart - m.focusDepth) / span;
    },
    reading: (_s, m) => `${m.focusDepth.toFixed(2)} / ${depth.toFixed(2)} m down`,
    gauge: (_s, m) => ({ start: m.focusDepthStart, now: m.focusDepth, target: depth, better: -1 }),
  };
}
/** These plant types together cover at least `share` of the project area. */
function coverAtLeast(label: string, hint: string, share: number, ...types: number[]): Objective {
  const cover = (m: Metrics) => types.reduce((a, k) => a + m.focusCover[k], 0);
  return {
    label,
    hint,
    progress: (_s, m) => cover(m) / share,
    reading: (_s, m) => `${(cover(m) * 100).toFixed(0)}% / ${(share * 100).toFixed(0)}%`,
    gauge: (_s, m) => ({ start: types.reduce((a, k) => a + m.focusCoverStart[k], 0), now: cover(m), target: share, better: 1 }),
  };
}
const focusRatio = (m: Metrics, types: number[]) =>
  types.reduce((a, k) => a + m.focusKg[k], 0) / Math.max(1, types.reduce((a, k) => a + m.focusKgStart[k], 0));
/** These plant types fall to `factor` × their start in the project area. */
function declineTo(label: string, hint: string, factor: number, ...types: number[]): Objective {
  return {
    label,
    hint,
    progress: (_s, m) => (1 - focusRatio(m, types)) / (1 - factor),
    reading: (_s, m) => `${focusRatio(m, types).toFixed(2)}× / ${factor}×`,
    gauge: (_s, m) => ({ start: 1, now: focusRatio(m, types), target: factor, better: -1 }),
  };
}
function waterTable(rise: number, hint: string): Objective {
  return {
    label: "Raise the water table",
    hint,
    progress: (_s, m) => m.waterTableChange / rise,
    reading: (_s, m) => `${signed(m.waterTableChange, 2)} / +${rise.toFixed(2)} m`,
    gauge: (_s, m) => ({ start: 0, now: m.waterTableChange, target: rise, better: 1 }),
  };
}
function soilTrapped(volume: number, hint: string): Objective {
  return {
    label: "Keep the soil on the land",
    hint,
    progress: (_s, m) => -m.soilLost / volume,
    reading: (_s, m) => `${signed(-m.soilLost, 0)} / +${volume} m³`,
    gauge: (_s, m) => ({ start: 0, now: -m.soilLost, target: volume, better: 1 }),
  };
}

/** A plant type counts as one of the valley's communities with stands of its own (Metrics.focusStands) on this share of it. */
export const COMMUNITY_SHARE = 0.02;
const communities = (m: Metrics) => m.focusStands.filter((s) => s >= COMMUNITY_SHARE).length;
/** Keep at least `count` plant communities (types with stands on COMMUNITY_SHARE of the land or more). */
function keepCommunities(count: number, hint: string): Objective {
  return {
    label: "Keep the plant communities",
    hint,
    progress: (_s, m) => communities(m) / count,
    reading: (_s, m) => `${communities(m)} / ${count}`,
    gauge: (_s, m) => ({ start: NaN, now: communities(m), target: count, better: 1 }),
  };
}
/** Lose no more than `allowance` m³ of soil over the last year (or since the start, in the first). */
function soilAllowance(allowance: number, hint: string): Objective {
  const lost = (m: Metrics) => m.soilLostOver(365);
  return {
    label: "Keep the soil on the land",
    hint,
    progress: (_s, m) => (lost(m) <= allowance ? 1 : allowance / lost(m)),
    reading: (_s, m) => `${signed(-lost(m), 0)} / −${allowance} m³ a year`,
    gauge: (_s, m) => ({ start: 0, now: -lost(m), target: -allowance, better: 1 }),
  };
}
/** The creek valley's yearly soil loss allowance (m³): about half what the valley left alone loses. */
const SOIL_ALLOWANCE = 400;
/** Look after the land for `days`: met as that time runs out, with the other goals holding. */
function tendFor(days: number): Objective {
  const elapsed = (s: Simulation) => s.time / 86400;
  return {
    label: `Look after it for ${days / 365} years`,
    hint: "Keep the valley as it is, through wet years and dry ones.",
    // Reaching 1 a hold before the end, so it is met (held for HOLD) on the last day.
    progress: (s) => (elapsed(s) * 86400 + HOLD) / (days * 86400),
    reading: (s) => `day ${elapsed(s).toFixed(0)} / ${days}`,
    gauge: (s) => ({ start: 0, now: elapsed(s), target: days, better: 1 }),
  };
}

/**
 * A measure of the salmon survey (Metrics.salmon) up to `target`. The creek is surveyed as each
 * storm's high water falls back to base flow, so readings change after storms, not between.
 */
function forFish(label: string, hint: string, target: number | ((s: Simulation) => number), read: (f: SalmonSurvey) => number, show: (v: number) => string, unit: string): Objective {
  const goal = typeof target === "number" ? () => target : target;
  const now = (m: Metrics) => (m.salmon ? read(m.salmon) : 0);
  return {
    label,
    hint,
    progress: (s, m) => now(m) / goal(s),
    reading: (s, m) => (m.salmon ? `${show(now(m))} / ${show(goal(s))}${unit}` : "surveyed after high water"),
    gauge: (s, m) => ({ start: m.salmonStart ? read(m.salmonStart) : NaN, now: now(m), target: goal(s), better: 1 }),
  };
}

export const BRIEFS: Record<MapKind, Brief> = {
  desert: {
    name: "Bring back the wash",
    story:
      "Overgrazing stripped this valley's grass, and a headcut has been eating its way upstream ever since, " +
      "cutting the wash deeper with every flash flood. Now storm water rushes straight off the map, the water " +
      "table has dropped out of reach of roots, and only scattered creosote survives. Slow the floods, sink " +
      "the water into the ground, and build back a living soil.",
    objectives: [
      waterTable(0.5, "Ponds behind check dams soak in and recharge the aquifer. Cottonwoods need shallow groundwater."),
      {
        label: "Soak the floods into the ground",
        hint: "Water that soaks deep, past the roots, recharges the aquifer instead of running off.",
        progress: (_s, m) => m.recharge / 20000,
        reading: (_s, m) => `${(m.recharge / 1000).toFixed(1)}k / 20k m³`,
        gauge: (_s, m) => ({ start: 0, now: m.recharge, target: 20000, better: 1 }),
      },
      soilTrapped(50, "Silt settling behind check dams instead of washing off the map builds new soil."),
      {
        label: "Grow shrubs and trees",
        hint: "Woody plants are the lasting sign: grass booms after every storm and cures in drought.",
        progress: (_s, m) => m.biomassChange / 1,
        reading: (_s, m) => `${signed(m.biomassChange * 100, 0)}% / +100%`,
        gauge: (_s, m) => ({ start: 0, now: m.biomassChange, target: 1, better: 1 }),
      },
    ],
  },
  beaver: {
    name: "Beavers back to the valley",
    story:
      "Trappers took the last beavers from this valley over a century ago. With no dams to hold it back, the " +
      "creek straightened and cut a trench two metres deep. The water table dropped with it, and the wet " +
      "meadows of sedge and willow dried out to grass and sagebrush; you can still trace the creek's old " +
      "winding course across them. Raise the creek back up onto its meadows, bring back the willows, and " +
      "the beavers will come home and take over the work.",
    objectives: [
      tableWithin("in the meadows", 0.6, "Leaky dams of wood and rock across the trench raise the creek and push water back out into the meadows."),
      coverAtLeast(
        "Turn the meadows back to sedge",
        "Sedges and rushes take over ground that stays wet; sagebrush and dry grass drown out.",
        0.25,
        SEDGE,
      ),
      // Cover, not growth: from a few bushes at the trench lip, doubling is nothing.
      coverAtLeast("Bring back the willows", "Willow cuttings take on wet ground; beavers eat willow and build with it.", 0.1, WILLOW),
      {
        label: "Beavers settle and stay a year",
        hint: "Beavers move in where water lasts all year and willow or aspen grows nearby, and stay while their dam holds.",
        progress: (s) => Math.max(0, ...s.beavers.colonies.map((c) => c.age)) / 365,
        reading: (s) => {
          const days = Math.max(0, ...s.beavers.colonies.map((c) => c.age));
          return s.beavers.colonies.length === 0 ? "none yet" : `${days.toFixed(0)} / 365 days`;
        },
        gauge: (s) => ({ start: 0, now: Math.max(0, ...s.beavers.colonies.map((c) => c.age)), target: 365, better: 1 }),
      },
    ],
  },
  marsh: {
    name: "Let the river back in",
    story:
      "The river was straightened into a deep trench and walled in with spoil levees to drain the floodplain " +
      "for hay, and ditches along the levees and across the fields carry the rest away. Floods no longer " +
      "spill out, the water table has dropped, and the drained fields have sunk as their rich black soil " +
      "rotted, leaving reed canarygrass where the wet meadows were. Only an oxbow lake and a backswamp hang " +
      "on. Plug the drains, breach the levees and slow the river so its floods spread out again, and the " +
      "marsh will come back: deeper than it was, where the ground has sunk.",
    objectives: [
      tableWithin("on the floodplain", 0.3, "Plug the drains, and floods spreading over the floodplain soak in and lift the water table."),
      coverAtLeast("Grow back the marsh", "Cattails and sedges take over ground that stays wet through the growing season.", 0.4, CATTAIL, SEDGE),
      declineTo("Drown out the reed canarygrass", "The invading grass can't stand months of flooded roots.", 0.3, GRASS),
      soilTrapped(50, "Floods spreading out drop their silt on the floodplain, building the ground back up."),
    ],
  },
  peatland: {
    name: "Re-wet the bog",
    story:
      "Decades ago this raised bog was drained for timber: drains cut down both flanks of the dome into a " +
      "ditch round its foot that empties into the stream, the ground between ploughed and planted with rows " +
      "of spruce. The peat has dried, rotted and sunk, the sphagnum moss has died back to bleached patches " +
      "under the shrubs, and the water table has dropped. A bog stands above the land around it and lives " +
      "on rain alone: you can't bring water in, only stop it draining out. Dam the drains, a series down " +
      "each, smooth the plough ridges back into the furrows, and the moss will come back.",
    objectives: [
      tableWithin("in the bog", 0.15, "Dams across the drains, a series of them down each, hold the rain in the peat."),
      coverAtLeast("Bring back the moss", "Sphagnum needs the water table within a hand's width of the surface.", 0.5, MOSS),
      declineTo(
        "Clear the plantation spruce",
        "The spruce stands on the plough ridges, above even a raised water table. Smooth the ridges into the furrows and the trees go with them; any left over wet peat die back.",
        0.5,
        CONIFER,
      ),
      {
        label: "Stop the peat rotting away",
        hint: "Drained peat rots and the ground sinks, about 15 m³ of this bog a season. Re-wetted, the rotting all but stops, and in time the moss builds peat again. The bog's peat, over the last 90 days.",
        progress: (_s, m) => {
          const change = m.peatChange(90);
          return Number.isNaN(change) ? 0 : change >= -PEAT_LOSS ? 1 : PEAT_LOSS / -change;
        },
        reading: (_s, m) => {
          const change = m.peatChange(90);
          return Number.isNaN(change) ? "watching 90 days" : `${signed(change, 1)} / −${PEAT_LOSS} m³ in 90 days`;
        },
        gauge: (_s, m) => ({ start: NaN, now: m.peatChange(90), target: -PEAT_LOSS, better: 1 }),
      },
    ],
  },
  salmon: {
    name: "Bring the salmon home",
    story:
      "A century ago a gold dredge worked its way up this valley, digging the floor down to clay and " +
      "stacking the washed cobble behind it in rows of bare tailings, with the old dredge ponds left " +
      "between. The creek was pushed into a straight ditch along the west wall: wide, shallow and floored " +
      "with clay, it ends in a metre-high drop over a lip of hard old clay. Chinook and steelhead still come up the " +
      "lower creek each spring and turn back there. Get them past the drop, give the creek a channel of " +
      "its own through the tailings, deep enough to swim and with clean gravel to spawn in and pools to " +
      "rest in, and shade it with willow and alder.",
    objectives: [
      forFish(
        "Open the creek to salmon",
        "Adult salmon need about 0.25 m of water, can leap a step of up to about 0.45 m from a pool below it, and can't swim up fast cascades. Dig the clay lip out and grade the ditch's last stretch down into a ramp onto the creek below: rock piled at the foot of the drop tops the lower creek's low banks before it is high enough to help, and the creek spills out over the floodplain. Then narrow the ditch so its water runs deep. The fish route overlay shows where they stop.",
        (s) => Math.round((1 - DREDGED_TOP) * s.world.height),
        (f) => f.upstream,
        (v) => v.toFixed(0),
        " m upstream",
      ),
      forFish(
        "Clean spawning gravel",
        "Salmon spawn on clean gravel under 0.15 to 1 m of water running at a walking pace. The tailings are gravel: smooth them into a narrower, winding channel, and its riffles wash clean. The spawning gravel overlay marks each near miss with the one thing wrong: water too shallow, too slow or too fast over gravel, or the right water over sand, silt or clay. The ditch's clay floor is no spawning bed: the creek must run through the gravel.",
        120,
        (f) => f.spawning,
        (v) => v.toFixed(0),
        " m²",
      ),
      forFish(
        "Resting pools",
        "Pools at least 1 m deep, that fish can get to, let them rest on the way up and shelter the young. Log jams scour pools below them; old dredge ponds joined to the creek count too.",
        5,
        (f) => f.pools,
        (v) => v.toFixed(0),
        "",
      ),
      forFish(
        "Shade the creek",
        "Salmon need cold water. Willow and alder planted along the banks shade it.",
        0.25,
        (f) => f.shade,
        (v) => `${(v * 100).toFixed(0)}%`,
        "",
      ),
    ],
  },
  creek: {
    name: "Keep the valley",
    story:
      "This foothill valley is still in good shape: bunchgrass and sagebrush on its sides, and along the " +
      "creek sedges at the water, sandbar willow on the banks and cottonwoods behind them. But lower down " +
      "the creek has cut a gully, and with every flood its headcut eats further up the valley and washes " +
      "more soil away. Keep the valley as it is: hold the soil on the land and keep its plants. Every " +
      "tool is here, springs included.",
    objectives: [
      soilAllowance(
        SOIL_ALLOWANCE,
        "Floods scour the creek and wash soil off the map; plants build it back slowly. Over the last year (or since you started, in the first), lose no more than this. Check dams of rock and wood across the gully slow floods and catch their silt; plants along the creek hold its banks.",
      ),
      keepCommunities(4, "Bunchgrass, sagebrush, willow, cottonwood and sedge: each counts with stands of its own on 2% of the valley or more. Willows and cottonwoods need the water table within a few metres; a gully that cuts deeper drains it."),
      tendFor(730),
    ],
    done: "🏞️ Keep the valley: two years on, the valley is as healthy as you found it. It carries on from here.",
  },
};

export interface ObjectiveView {
  label: string;
  hint: string;
  reading: string;
  gauge: Gauge;
  /** Progress toward the target, 0..1. */
  progress: number;
  /** Seconds the target has held, while holding (0 when not). */
  holding: number;
  met: boolean;
}

/** Tracks a map's objectives: met once each target has held for HOLD, and slips back if lost. */
export class Goals {
  private readonly since: number[];
  private readonly met: boolean[];
  /** Met as the player found it, and not lost since: nothing to announce when it holds. */
  private readonly given: boolean[];
  private checked = false;
  private restored = false;

  constructor(
    readonly brief: Brief,
    private readonly sim: Simulation,
    private readonly metrics: Metrics,
  ) {
    this.since = brief.objectives.map(() => NaN);
    this.met = brief.objectives.map(() => false);
    this.given = brief.objectives.map(() => false);
  }

  /** Re-evaluate; returns messages for objectives newly met or lost, and for the land restored. */
  check(): string[] {
    const out: string[] = [];
    const now = this.sim.time;
    this.brief.objectives.forEach((o, k) => {
      const reached = o.progress(this.sim, this.metrics) >= 1;
      if (!this.checked) this.given[k] = reached;
      if (!reached) {
        this.given[k] = false;
        this.since[k] = NaN;
        if (this.met[k]) out.push(`⚠️ Slipping back: ${o.label.toLowerCase()}.`);
        this.met[k] = false;
        return;
      }
      if (Number.isNaN(this.since[k])) this.since[k] = now;
      if (!this.met[k] && now - this.since[k] >= HOLD) {
        this.met[k] = true;
        if (!this.given[k]) out.push(`✅ ${o.label}: done.`);
      }
    });
    this.checked = true;
    const all = this.met.length > 0 && this.met.every(Boolean);
    if (all && !this.restored) out.push(this.brief.done ?? `🏞️ ${this.brief.name}: restored! The land carries on from here.`);
    this.restored = all;
    return out;
  }

  get isRestored(): boolean {
    return this.restored;
  }

  view(): ObjectiveView[] {
    const now = this.sim.time;
    return this.brief.objectives.map((o, k) => ({
      label: o.label,
      hint: o.hint,
      reading: o.reading(this.sim, this.metrics),
      gauge: o.gauge(this.sim, this.metrics),
      progress: Math.min(1, Math.max(0, o.progress(this.sim, this.metrics))),
      holding: Number.isNaN(this.since[k]) || this.met[k] ? 0 : now - this.since[k],
      met: this.met[k],
    }));
  }
}
