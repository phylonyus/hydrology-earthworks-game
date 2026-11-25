import type { MapKind } from "./sim/maps";
import type { Metrics } from "./sim/metrics";
import type { Simulation } from "./sim/simulation";
import { CATTAIL, CONIFER, MOSS, SEDGE, WILLOW } from "./sim/vegetation";

/**
 * Each map's restoration project: the story of what went wrong with the land, and objectives
 * that say what healthy looks like. See "Restoration Scenarios Design.md". The targets are
 * first guesses, to tune by playing; the measures are map-wide stand-ins for the zone-scoped,
 * season-averaged ones the design calls for.
 */
export interface Objective {
  label: string;
  /** Why it matters / how to get there (a tooltip). */
  hint: string;
  /** Progress toward the target: 1 or more is met. */
  progress(sim: Simulation, metrics: Metrics): number;
  /** The measure now against its target, e.g. "+0.12 / +0.50 m". */
  reading(sim: Simulation, metrics: Metrics): string;
}

export interface Brief {
  /** The project's name. */
  name: string;
  /** What happened to this land, and what the player is here to do. */
  story: string;
  /** Empty for the free-build sandbox. */
  objectives: Objective[];
}

/** An objective must hold this long (sim seconds) to count: one storm can't fake it. */
export const HOLD = 30 * 86400;

const signed = (v: number, digits: number) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(digits);
const kgOf = (m: Metrics, ...types: number[]) => types.reduce((a, k) => a + m.byType[k], 0);
const kgStart = (m: Metrics, ...types: number[]) => types.reduce((a, k) => a + m.byTypeStart[k], 0);
/** Growth of these plant types to `factor` × their starting biomass. */
function growth(label: string, hint: string, factor: number, ...types: number[]): Objective {
  const ratio = (m: Metrics) => kgOf(m, ...types) / Math.max(1, kgStart(m, ...types));
  return { label, hint, progress: (_s, m) => (ratio(m) - 1) / (factor - 1), reading: (_s, m) => `${ratio(m).toFixed(2)}× / ${factor}×` };
}
function waterTable(rise: number, hint: string): Objective {
  return {
    label: "Raise the water table",
    hint,
    progress: (_s, m) => m.waterTableChange / rise,
    reading: (_s, m) => `${signed(m.waterTableChange, 2)} / +${rise.toFixed(2)} m`,
  };
}
function soilTrapped(volume: number, hint: string): Objective {
  return {
    label: "Keep the soil on the land",
    hint,
    progress: (_s, m) => -m.soilLost / volume,
    reading: (_s, m) => `${signed(-m.soilLost, 0)} / +${volume} m³`,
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
      },
      soilTrapped(50, "Silt settling behind check dams instead of washing off the map builds new soil."),
      {
        label: "Grow shrubs and trees",
        hint: "Woody plants are the lasting sign: grass booms after every storm and cures in drought.",
        progress: (_s, m) => m.biomassChange / 1,
        reading: (_s, m) => `${signed(m.biomassChange * 100, 0)}% / +100%`,
      },
    ],
  },
  beaver: {
    name: "Beavers back to the valley",
    story:
      "Trappers took the last beavers from this valley over a century ago. With no dams to hold it back, the " +
      "creek has been cutting down into its bed, the water table has sunk, and the wet meadows are drying " +
      "out. Raise the creek back up onto its meadows, bring back the willows, and the beavers will come " +
      "home and take over the work.",
    objectives: [
      waterTable(0.3, "Leaky dams of wood and rock across the creek raise its bed and push water back out into the meadows."),
      growth("Bring back the willows", "Willow cuttings take on wet ground; beavers eat willow and build with it.", 1.5, WILLOW),
      {
        label: "Beavers settle and stay a year",
        hint: "Beavers move in where water lasts all year and willow or aspen grows nearby, and stay while their dam holds.",
        progress: (s) => Math.max(0, ...s.beavers.colonies.map((c) => c.age)) / 365,
        reading: (s) => {
          const days = Math.max(0, ...s.beavers.colonies.map((c) => c.age));
          return s.beavers.colonies.length === 0 ? "none yet" : `${days.toFixed(0)} / 365 days`;
        },
      },
    ],
  },
  marsh: {
    name: "Let the river back in",
    story:
      "The river was straightened into a deep trench and walled in with spoil levees to drain the floodplain " +
      "for hay. Floods no longer spill out, the water table has dropped, and pasture grass has taken over the " +
      "old wet meadows. Only an oxbow lake and a backswamp hang on. Breach the levees and slow the river so " +
      "its floods spread out again, and the marsh will come back.",
    objectives: [
      waterTable(0.3, "Floods spreading over the floodplain soak in and lift the water table under the meadows."),
      growth("Grow back the marsh", "Cattails and sedges take over ground that stays wet through the growing season.", 2, CATTAIL, SEDGE),
      soilTrapped(50, "Floods spreading out drop their silt on the floodplain, building the ground back up."),
    ],
  },
  peatland: {
    name: "Re-wet the bog",
    story:
      "Decades ago a ditch was cut across this raised bog to drain it for timber. Beside the ditch the peat " +
      "has dried and is rotting away, the sphagnum moss has died back, and spruce has moved in. A bog lives " +
      "on rain alone: you can't bring water in, only stop it draining out. Dam the ditch and the moss will " +
      "come back.",
    objectives: [
      waterTable(0.2, "Dams across the ditch, a series of them down its length, hold the rain in the peat."),
      growth("Bring back the moss", "Sphagnum needs the water table within a hand's width of the surface.", 1.5, MOSS),
      {
        label: "Drown out the spruce",
        hint: "Spruce on drained peat dies back once the bog stays wet.",
        progress: (_s, m) => (1 - kgOf(m, CONIFER) / Math.max(1, kgStart(m, CONIFER))) / 0.3,
        reading: (_s, m) => `${(kgOf(m, CONIFER) / Math.max(1, kgStart(m, CONIFER))).toFixed(2)}× / 0.7×`,
      },
      {
        label: "Stop the peat rotting away",
        hint: "Drained peat rots and the ground sinks; re-wetted, it grows again, a millimetre or so a year.",
        progress: (_s, m) => (m.peat >= m.peatStart ? 1 : 0),
        reading: (_s, m) => `${signed(m.peat - m.peatStart, 0)} m³`,
      },
    ],
  },
  creek: {
    name: "Free build",
    story: "A creek valley to play in: no project, no targets. Every tool is here, springs included.",
    objectives: [],
  },
};

export interface ObjectiveView {
  label: string;
  hint: string;
  reading: string;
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
  private restored = false;

  constructor(
    readonly brief: Brief,
    private readonly sim: Simulation,
    private readonly metrics: Metrics,
  ) {
    this.since = brief.objectives.map(() => NaN);
    this.met = brief.objectives.map(() => false);
  }

  /** Re-evaluate; returns messages for objectives newly met or lost, and for the land restored. */
  check(): string[] {
    const out: string[] = [];
    const now = this.sim.time;
    this.brief.objectives.forEach((o, k) => {
      const reached = o.progress(this.sim, this.metrics) >= 1;
      if (!reached) {
        this.since[k] = NaN;
        if (this.met[k]) out.push(`⚠️ Slipping back: ${o.label.toLowerCase()}.`);
        this.met[k] = false;
        return;
      }
      if (Number.isNaN(this.since[k])) this.since[k] = now;
      if (!this.met[k] && now - this.since[k] >= HOLD) {
        this.met[k] = true;
        out.push(`✅ ${o.label}: done.`);
      }
    });
    const all = this.met.length > 0 && this.met.every(Boolean);
    if (all && !this.restored) out.push(`🏞️ ${this.brief.name}: restored! The land carries on from here.`);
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
      progress: Math.min(1, Math.max(0, o.progress(this.sim, this.metrics))),
      holding: Number.isNaN(this.since[k]) || this.met[k] ? 0 : now - this.since[k],
      met: this.met[k],
    }));
  }
}
