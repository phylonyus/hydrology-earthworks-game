import type { Simulation } from "./sim/simulation";
import { PLANT_TYPES, TREE } from "./sim/vegetation";
import type { Metrics } from "./sim/metrics";

interface Milestone {
  /** True once the milestone has been reached. */
  reached(sim: Simulation, metrics: Metrics): boolean;
  message: string;
}

/** Visible tree occupancy that counts as a sapling. */
const SAPLING = 0.04;

const MILESTONES: Milestone[] = [
  {
    message: "🌱 Water soaked deep: the aquifer is recharging.",
    reached: (_s, m) => m.recharge > 2000,
  },
  {
    message: "🌳 The first cottonwood sapling has taken root!",
    reached: (s) => {
      const b = s.vegetation.biomass[TREE];
      const min = SAPLING * PLANT_TYPES[TREE].maxBiomass;
      for (let i = 0; i < b.length; i++) if (b[i] > min) return true;
      return false;
    },
  },
  {
    message: "💧 A spring has emerged where the water table meets the surface!",
    reached: (s) => s.groundwater.budget.seepage > 5,
  },
  {
    message: "📈 The water table has risen 25 cm across the valley.",
    reached: (_s, m) => m.waterTableChange > 0.25,
  },
  {
    message: "🌿 Woody plants are up 25% since you started.",
    reached: (_s, m) => m.biomassChange > 0.25,
  },
];

/** Watches the scenario for restoration milestones and reports each once. */
export class Milestones {
  private readonly done = new Set<Milestone>();

  constructor(
    private readonly sim: Simulation,
    private readonly metrics: Metrics,
  ) {
    // Anything already true at the start isn't an achievement.
    for (const m of MILESTONES) if (m.reached(sim, metrics)) this.done.add(m);
  }

  /** Messages for milestones newly reached since the last call. */
  check(): string[] {
    const out: string[] = [];
    for (const m of MILESTONES) {
      if (this.done.has(m) || !m.reached(this.sim, this.metrics)) continue;
      this.done.add(m);
      out.push(m.message);
    }
    return out;
  }
}
