import { BOREAL, Climate, DESERT, SEMI_ARID, TEMPERATE } from "./climate";
import { fbm, makeNoise2D } from "./noise";
import { defaultParams } from "./params";
import { Simulation } from "./simulation";
import { defaultDesert, generateDesertWash, generateValley, valleyForSeed } from "./terrain";
import { Timeline } from "./timeline";
import { BOREAL_FLORA, DESERT_FLORA, MARSH_FLORA, MOUNTAIN_FLORA } from "./flora";
import { BOG_SHRUB, CATTAIL, CONIFER, GRASS, LATE_TREE, MOSS, SEDGE, SHRUB, TREE, WILLOW } from "./vegetation";
import { generateBeaverValley, generateMarsh, generatePeatland, type WetlandLayout, type WetZone } from "./wetlands";
import { Weather } from "./weather";
import { World } from "./world";

export type MapKind = "desert" | "creek" | "peatland" | "marsh" | "beaver";

export const MAP_TITLES: Record<MapKind, string> = {
  desert: "Desert wash",
  creek: "Creek valley",
  peatland: "Boreal peatland",
  marsh: "River marsh",
  beaver: "Beaver valley",
};

/** Everything that makes up one playable scenario. */
export interface Scenario {
  kind: MapKind;
  world: World;
  sim: Simulation;
  weather: Weather;
  timeline: Timeline;
  /**
   * The project area (1 per cell): the meadow, floodplain or bog the restoration is about, where
   * the goals are measured. Null where the goals are map-wide.
   */
  focus: Uint8Array | null;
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
    return { kind, world, sim, weather, timeline, focus: null };
  }

  if (kind === "peatland") {
    const L = generatePeatland(world, seed);
    settleWetland(sim, L);
    sim.vegetation.flora = BOREAL_FLORA;
    const near = ditchDistance(L, world.width);
    sim.vegetation.initialise((type, i) => {
      const zone = L.zoneOf(i);
      const p = patch(i, 9);
      if (zone === "bog") {
        // Drained beside the ditch: the moss dies back and spruce and shrubs move in.
        const dry = Math.max(0, 1 - near[i] / 25);
        if (type === MOSS) return 0.45 * (0.6 + 0.4 * p) * (1 - 0.8 * dry);
        if (type === BOG_SHRUB) return 0.5 * (0.5 + 0.5 * p) + 0.4 * dry;
        if (type === CONIFER) return Math.max(0, p - 0.55) * 4 + 5 * dry;
        return 0;
      }
      if (zone === "fen") {
        if (type === SEDGE) return 0.65 * (0.7 + 0.3 * p);
        if (type === WILLOW) return Math.max(0, p - 0.6) * 8;
        if (type === GRASS) return 0.08;
        return 0;
      }
      if (zone === "stream" || zone === "ditch") return type === WILLOW && zone === "stream" ? 1.5 * p : 0;
      if (zone === "pond") return type === CATTAIL ? 1.2 * p : 0;
      // Uplands: aspen and white spruce over a grassy floor.
      if (type === TREE) return Math.max(0, p - 0.45) * 18;
      if (type === LATE_TREE) return Math.max(0, 0.6 - p) * 25;
      if (type === GRASS) return 0.15;
      return 0;
    });
    const timeline = new Timeline(sim, weather, new Climate(BOREAL, seed, 150));
    // The drained bog beside the ditch.
    const focus = zoneMask(L, ["bog"]);
    for (let i = 0; i < focus.length; i++) if (near[i] >= 25) focus[i] = 0;
    return { kind, world, sim, weather, timeline, focus };
  }

  if (kind === "beaver") {
    const L = generateBeaverValley(world, seed);
    settleWetland(sim, L);
    sim.vegetation.flora = MOUNTAIN_FLORA;
    const near = zoneDistance(L, world.width, "stream");
    const springs = world.sources.filter((s) => !s.inlet);
    /** Closeness to a spring, 1 at it to 0 beyond 7 cells. */
    const seep = (i: number) => {
      const x = i % world.width;
      const y = (i - x) / world.width;
      return Math.max(0, ...springs.map((s) => 1 - Math.hypot(x - s.x, y - s.y) / 7));
    };
    sim.vegetation.initialise((type, i) => {
      const zone = L.zoneOf(i);
      const p = patch(i, 8);
      if (zone === "stream") return 0;
      if (zone === "meadow") {
        // Dry meadow: grass and sagebrush. Willows cling on only at the trench's lip, sedges
        // only round the springs.
        const wet = seep(i);
        if (type === GRASS) return 0.25 * (0.7 + 0.3 * p);
        if (type === SHRUB) return Math.max(0, p - 0.4) * 2.5 * (1 - wet);
        if (type === WILLOW) return near[i] <= 2 ? Math.max(0, p - 0.35) * 3 : wet * Math.max(0, p - 0.5) * 4;
        if (type === SEDGE) return 0.5 * wet;
        return 0;
      }
      // Slopes: aspen groves low down, spruce higher up.
      const rise = Math.min(1, near[i] / 60);
      if (type === TREE) return Math.max(0, p - 0.35) * 18 * (1 - rise);
      if (type === LATE_TREE) return Math.max(0, 0.65 - p) * 25 * rise;
      if (type === GRASS) return 0.15;
      return 0;
    });
    const timeline = new Timeline(sim, weather, new Climate(TEMPERATE, seed, 140));
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["meadow"]) };
  }

  if (kind === "marsh") {
    const L = generateMarsh(world, seed);
    settleWetland(sim, L);
    sim.vegetation.flora = MARSH_FLORA;
    sim.vegetation.initialise((type, i) => {
      const zone = L.zoneOf(i);
      const p = patch(i, 11);
      switch (zone) {
        case "oxbow":
        case "backswamp": {
          const wet = L.pondLevel(i) > -Infinity;
          if (type === CATTAIL) return wet ? 1.6 * (0.6 + 0.4 * p) : 0.3 * p;
          if (type === SEDGE) return wet ? 0 : 0.6;
          if (type === WILLOW) return wet ? 0 : Math.max(0, p - 0.6) * 10;
          return 0;
        }
        case "levee":
          if (type === TREE) return Math.max(0, p - 0.3) * 15;
          if (type === GRASS) return 0.25;
          return 0;
        case "terrace":
          if (type === LATE_TREE) return Math.max(0, p - 0.35) * 25;
          if (type === TREE) return Math.max(0, 0.45 - p) * 12;
          if (type === GRASS) return 0.2;
          return 0;
        case "stream":
          return 0;
        default:
          // The drying meadow: grasses, a few sedges in the old scars, scattered willows.
          if (type === GRASS) return 0.3 * (0.6 + 0.4 * p);
          if (type === SEDGE) return Math.max(0, p - 0.65) * 1.5;
          if (type === WILLOW) return Math.max(0, p - 0.8) * 10;
          return 0;
      }
    });
    const timeline = new Timeline(sim, weather, new Climate(TEMPERATE, seed, 120));
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["meadow", "oxbow", "backswamp"]) };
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
  return { kind, world, sim, weather, timeline, focus: null };
}

/** Groundwater, ponds and wet peat for a wetland map, before plants go in. */
function settleWetland(sim: Simulation, L: WetlandLayout): void {
  const w = sim.world;
  const F = 4; // groundwater block size (cells)
  sim.groundwater.initialise((bx, by) => L.table(bx * F + F / 2, by * F + F / 2));
  for (let i = 0; i < w.cells; i++) {
    const level = L.pondLevel(i);
    if (level > w.soilTop(i)) w.water[i] = level - w.soilTop(i);
    // Peat starts moist (not brim-full: the excess would all drain down and flood the lowlands).
    if (w.soil.topFrac(i, 3) > 0.4) w.moisture[i] = 0.7 * w.moistureCapacityAt(i);
  }
}

/** 1 on cells of the given zones. */
function zoneMask(L: WetlandLayout, zones: WetZone[]): Uint8Array {
  const m = new Uint8Array(L.zone.length);
  for (let i = 0; i < m.length; i++) if (zones.includes(L.zoneOf(i))) m[i] = 1;
  return m;
}

function ditchDistance(L: WetlandLayout, W: number): Float32Array {
  return zoneDistance(L, W, "ditch");
}

/** Distance (cells) from each cell to the nearest cell of a zone, along rows and columns (city-block). */
function zoneDistance(L: WetlandLayout, W: number, zone: WetZone): Float32Array {
  const n = L.zone.length;
  const H = n / W;
  const d = new Float32Array(n).fill(1e9);
  for (let i = 0; i < n; i++) if (L.zoneOf(i) === zone) d[i] = 0;
  // Two-pass chamfer distance.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1);
    if (y > 0) d[i] = Math.min(d[i], d[i - W] + 1);
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x;
    if (x < W - 1) d[i] = Math.min(d[i], d[i + 1] + 1);
    if (y < H - 1) d[i] = Math.min(d[i], d[i + W] + 1);
  }
  return d;
}
