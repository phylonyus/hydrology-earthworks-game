import type { Simulation } from "./sim/simulation";
import { CATTAIL, LATE_TREE, PLANT_TYPES, SEDGE, TREE, type Vegetation, WILLOW } from "./sim/vegetation";
import type { Metrics } from "./sim/metrics";

interface Milestone {
  /** True once the milestone has been reached. */
  reached(sim: Simulation, metrics: Metrics): boolean;
  message: string | ((sim: Simulation) => string);
}

/** Visible tree occupancy that counts as a sapling. */
const SAPLING = 0.04;

/** Cells where type k holds at least `occupancy` of its full stand. */
function cellsWith(v: Vegetation, k: number, occupancy: number): number {
  const b = v.biomass[k];
  const min = occupancy * PLANT_TYPES[k].maxBiomass;
  let n = 0;
  for (let i = 0; i < b.length; i++) if (b[i] >= min) n++;
  return n;
}

/** Capitalised species name of type k on this map. */
const species = (s: Simulation, k: number) => (s.vegetation.flora[k] ?? PLANT_TYPES[k].name).replace(/^./, (c) => c.toUpperCase());

const MILESTONES: Milestone[] = [
  {
    message: "🌱 Water soaked deep: the aquifer is recharging.",
    reached: (_s, m) => m.recharge > 2000,
  },
  {
    message: (s) => `🌳 The first ${s.vegetation.flora[TREE]} sapling has taken root!`,
    reached: (s) => cellsWith(s.vegetation, TREE, SAPLING) > 0,
  },
  {
    message: (s) => `🌿 ${species(s, WILLOW)} is sprouting along the wet banks. Beavers love it.`,
    reached: (s) => cellsWith(s.vegetation, WILLOW, 0.1) >= 5,
  },
  {
    message: "🌾 Sedges and rushes are knitting the wet ground together.",
    reached: (s) => cellsWith(s.vegetation, SEDGE, 0.3) >= 40,
  },
  {
    message: (s) => `🌾 A ${s.vegetation.flora[CATTAIL]} marsh is spreading through the shallows.`,
    reached: (s) => cellsWith(s.vegetation, CATTAIL, 0.3) >= 30,
  },
  {
    message: "🪵 Drowned trees stand as snags in the water: perches for herons and hawks.",
    reached: (s) => {
      let n = 0;
      // Standing in water: trees that died of drought on a slope are another story.
      for (let i = 0; i < s.vegetation.snagStems.length; i++) if (s.world.surfaceDepth(i) > 0.05) n += s.vegetation.snagStems[i];
      return n * s.world.params.dx * s.world.params.dx > 5;
    },
  },
  {
    message: (s) => `🍂 ${species(s, LATE_TREE)} is growing up in the shade of the ${s.vegetation.flora[TREE]}s: the forest is maturing.`,
    reached: (s) => cellsWith(s.vegetation, LATE_TREE, 0.15) >= 10,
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
      out.push(typeof m.message === "string" ? m.message : m.message(this.sim));
    }
    return out;
  }
}
