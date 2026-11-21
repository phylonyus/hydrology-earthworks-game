import { Climate, DESERT, SEMI_ARID } from "./climate";
import { fbm, makeNoise2D } from "./noise";
import { defaultParams } from "./params";
import { Simulation } from "./simulation";
import { defaultDesert, generateDesertWash, generateValley, valleyForSeed } from "./terrain";
import { Timeline } from "./timeline";
import { DESERT_FLORA } from "./flora";
import { GRASS, SHRUB } from "./vegetation";
import { Weather } from "./weather";
import { World } from "./world";

export type MapKind = "desert" | "creek";

export const MAP_TITLES: Record<MapKind, string> = {
  desert: "Desert wash",
  creek: "Creek valley",
};

/** Everything that makes up one playable scenario. */
export interface Scenario {
  kind: MapKind;
  world: World;
  sim: Simulation;
  weather: Weather;
  timeline: Timeline;
}

const MAP_SIZE = 256;

export function buildScenario(kind: MapKind, seed: number): Scenario {
  const world = new World(MAP_SIZE, MAP_SIZE, defaultParams());
  const sim = new Simulation(world);
  const weather = new Weather(world);
  const noise = makeNoise2D(seed + 303);
  /** Patchy 0..1 field for scattering plants. */
  const patch = (i: number, scale: number) => {
    const x = i % world.width;
    const y = (i - x) / world.width;
    return Math.min(1, Math.max(0, 0.5 + 0.7 * fbm(noise, x / scale, y / scale, 3)));
  };

  if (kind === "desert") {
    const layout = generateDesertWash(world, { ...defaultDesert, seed });
    // A regional water table sloping with the valley: just out of tree roots' reach under the
    // arroyo below the headcut, well out of reach above it.
    sim.groundwater.initialise((_bx, by) => layout.plain(by * 4 + 2) - defaultDesert.incisionBelow - 4.4);
    sim.vegetation.flora = DESERT_FLORA;
    sim.vegetation.initialise((type, i) => {
      if (world.soil.topFrac(i, 0) > 0.8) return 0; // nothing lives in the scoured sandy bed
      if (type === SHRUB) return Math.max(0, patch(i, 9) - 0.45) * 1.4; // scattered creosote
      if (type === GRASS) return 0.004; // a dormant seed bank
      return 0;
    });
    const timeline = new Timeline(sim, weather, new Climate(DESERT, seed, 170));
    return { kind, world, sim, weather, timeline };
  }

  generateValley(world, valleyForSeed(seed));
  // Shallow water table near the creek, following the land.
  sim.groundwater.initialise((_bx, _by, lowGround) => lowGround - 1.2);
  sim.vegetation.initialise((type, i) => {
    if (type === GRASS) return patch(i, 14) * 0.3;
    if (type === SHRUB) return Math.max(0, patch(i, 7) - 0.35) * 1.5;
    return 0;
  });
  const timeline = new Timeline(sim, weather, new Climate(SEMI_ARID, seed, 120));
  return { kind, world, sim, weather, timeline };
}
