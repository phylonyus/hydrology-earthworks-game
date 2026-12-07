import { BOREAL, Climate, DESERT, SEMI_ARID, TEMPERATE } from "./climate";
import { fbm, makeNoise2D } from "./noise";
import { defaultParams, type PerClass } from "./params";
import { Simulation } from "./simulation";
import { defaultDesert, generateDesertWash, generateValley, valleyForSeed } from "./terrain";
import { Timeline } from "./timeline";
import { BOREAL_FLORA, DESERT_FLORA, MARSH_FLORA, MOUNTAIN_FLORA, PNW_FLORA } from "./flora";
import { DREDGED_FOOT, generateDredgedCreek } from "./dredged";
import { BOG_SHRUB, CATTAIL, CONIFER, GRASS, LATE_TREE, MOSS, SEDGE, SHRUB, TREE, WILLOW } from "./vegetation";
import { generateBeaverValley, generateMarsh, generatePeatland, type WetlandLayout, type WetZone } from "./wetlands";
import { Weather } from "./weather";
import { World } from "./world";

export type MapKind = "desert" | "creek" | "peatland" | "marsh" | "beaver" | "salmon";

export const MAP_TITLES: Record<MapKind, string> = {
  desert: "Desert wash",
  creek: "Creek valley",
  peatland: "Boreal peatland",
  marsh: "River marsh",
  beaver: "Beaver valley",
  salmon: "Salmon creek",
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
  /** What each cell is, on the wetland maps. */
  layout: WetlandLayout | null;
}

const MAP_SIZE = 256;

/**
 * What each map's inflow carries in a typical storm (volume fraction of the surge, at
 * `surgeRef` m³/s, its climate's usual peak), and its mix of sand, silt, clay and organic
 * matter. Desert flash floods really do run this thick; the others are real loads boosted about
 * tenfold, so that deposits build within a few seasons of play.
 */
const INFLOW_SEDIMENT: Record<MapKind, { total: number; mix: [number, number, number, number]; surgeRef: number }> = {
  desert: { total: 0.04, mix: [0.55, 0.3, 0.12, 0.03], surgeRef: 3.5 }, // sandy flash floods
  beaver: { total: 0.004, mix: [0.5, 0.35, 0.08, 0.07], surgeRef: 2.5 }, // mountain snowmelt: sand and silt, leaf litter
  marsh: { total: 0.012, mix: [0.1, 0.55, 0.28, 0.07], surgeRef: 2.5 }, // a lowland river's silt and clay
  peatland: { total: 0.0005, mix: [0.05, 0.15, 0.1, 0.7], surgeRef: 1.5 }, // nearly clear, humic detritus
  creek: { total: 0.01, mix: [0.35, 0.4, 0.18, 0.07], surgeRef: 1 },
  // Snowmelt freshets off granite: mostly sand. Boosted only about 2.5-fold: at the usual tenfold,
  // sand buries a restored creek's spawning gravel within a season, faster than floods wash it.
  salmon: { total: 0.001, mix: [0.6, 0.25, 0.08, 0.07], surgeRef: 2.5 },
};

export function buildScenario(kind: MapKind, seed: number): Scenario {
  const sc = buildMap(kind, seed);
  // The land beyond the open edges keeps the grade the map was made with, whatever the player
  // digs there later.
  sc.world.edgeGrades();
  return sc;
}

function buildMap(kind: MapKind, seed: number): Scenario {
  const world = new World(MAP_SIZE, MAP_SIZE, defaultParams());
  const load = INFLOW_SEDIMENT[kind];
  world.params.surgeSediment = [...load.mix.map((f) => f * load.total), 0] as PerClass;
  world.params.surgeRef = load.surgeRef;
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
    return { kind, world, sim, weather, timeline, focus: null, layout: null };
  }

  if (kind === "peatland") {
    const L = generatePeatland(world, seed);
    // Deep peat and the till under it barely let water through (about 1e-7 m/s): a bog holds its
    // rain-fed mound through a dry winter, and only the drains (and the plough furrows feeding
    // them) can lower it.
    world.params.hydraulicConductivity = 1e-7;
    settleWetland(sim, L);
    sim.vegetation.flora = BOREAL_FLORA;
    sim.vegetation.initialise((type, i) => {
      const zone = L.zoneOf(i);
      const p = patch(i, 9);
      if (zone === "drained") {
        // The forestry plantation: spruce planted in rows, shrubs thick between them, the moss
        // bleached and patchy.
        const x = i % world.width;
        const y = (i - x) / world.width;
        const planted = x % 4 === 2 && y % 3 === 1; // on the ridges between the furrows
        if (type === MOSS) return 0.12 * p;
        if (type === BOG_SHRUB) return 0.8 + 0.3 * p;
        if (type === CONIFER) return planted ? 7 + 2 * p : Math.max(0, p - 0.7) * 3;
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
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["drained"]), layout: L };
  }

  if (kind === "beaver") {
    const L = generateBeaverValley(world, seed);
    // The meadows lie on outwash gravel, which carries groundwater freely: the trench drains
    // them, and dams across it fill them back up.
    world.params.hydraulicConductivity = 1e-4;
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
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["meadow"]), layout: L };
  }

  if (kind === "salmon") {
    const L = generateDredgedCreek(world, seed);
    // Tailings and outwash are open gravel: groundwater moves through them freely.
    world.params.hydraulicConductivity = 1e-4;
    settleWetland(sim, L);
    // A quarter kilometre of creek: room for one beaver family, not a string of them.
    sim.beavers.maxColonies = 1;
    // ...and it lives above the drop. Below it the creek is the salmon's way in from off the map,
    // outside the project: a dam there (most families pick the deep pools nearest the outlet)
    // would block the run where the player isn't working, and its pond would fill with sand.
    const foot = Math.round(DREDGED_FOOT * world.height);
    // The creek below the map is healthy and outside the project: it holds the level the water
    // leaves at, so the mouth can't wear down and drain the lower creek to a trickle.
    world.edgeWear = 0;
    sim.beavers.range = new Uint8Array(world.cells).fill(1, 0, foot * world.width);
    sim.vegetation.flora = PNW_FLORA;
    const near = zoneDistance(L, world.width, "stream");
    const nearDitch = zoneDistance(L, world.width, "ditch");
    sim.vegetation.initialise((type, i) => {
      const zone = L.zoneOf(i);
      const p = patch(i, 9);
      switch (zone) {
        case "stream":
        case "ditch":
          return 0;
        case "tailings":
          // Bare cobble: a few alders and willows where roots find water, in the troughs.
          if (L.table(0, Math.floor(i / world.width)) > world.soilTop(i) - 1.2) {
            if (type === TREE) return Math.max(0, p - 0.75) * 12;
            if (type === WILLOW) return Math.max(0, p - 0.7) * 4;
          }
          if (type === GRASS) return 0.02 * p;
          return 0;
        case "dredgepond":
          return type === CATTAIL ? Math.max(0, p - 0.5) * 1.5 : type === SEDGE ? 0.1 * p : 0;
        case "floodplain":
          // Along the ditch, a strip of grass; along the old creek, alder and willow.
          if (nearDitch[i] < 4) return type === GRASS ? 0.25 : 0;
          if (type === WILLOW) return near[i] <= 4 ? 2 + 2 * p : Math.max(0, p - 0.6) * 5;
          if (type === TREE) return near[i] <= 10 ? Math.max(0, p - 0.3) * 18 : Math.max(0, p - 0.5) * 14;
          if (type === SEDGE) return near[i] <= 2 ? 0.3 : 0;
          if (type === GRASS) return 0.15;
          return 0;
        default:
          // The walls: Douglas-fir and redcedar, alder low down.
          if (type === LATE_TREE) return Math.max(0, p - 0.25) * 28;
          if (type === TREE) return Math.max(0, 0.5 - p) * 10;
          if (type === GRASS) return 0.1;
          return 0;
      }
    });
    // Snowmelt in spring, summer storms: the same calendar as the beaver valley's mountains.
    const timeline = new Timeline(sim, weather, new Climate(TEMPERATE, seed, 140));
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["tailings", "dredgepond", "ditch"]), layout: L };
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
        case "ditch":
          return type === GRASS ? 0.2 : type === SEDGE ? 0.1 * p : 0;
        default:
          // Drained hayfields gone to reed canarygrass: a dense, even sward, a few sedges hanging
          // on in the wettest spots, the odd willow.
          if (type === GRASS) return 0.36 * (0.85 + 0.15 * p);
          if (type === SEDGE) return Math.max(0, p - 0.8) * 0.8;
          if (type === WILLOW) return Math.max(0, p - 0.88) * 10;
          return 0;
      }
    });
    const timeline = new Timeline(sim, weather, new Climate(TEMPERATE, seed, 120));
    return { kind, world, sim, weather, timeline, focus: zoneMask(L, ["meadow", "oxbow", "backswamp"]), layout: L };
  }

  generateValley(world, valleyForSeed(seed));
  // Shallow water table near the creek, following the land.
  sim.groundwater.initialise((_bx, _by, lowGround) => lowGround - 1.2);
  // The creek's course: the lowest cell of each row.
  const creekX = new Float64Array(world.height);
  for (let y = 0; y < world.height; y++) {
    let lo = Infinity;
    for (let x = 0; x < world.width; x++) {
      const z = world.ground(y * world.width + x);
      if (z < lo) (lo = z), (creekX[y] = x);
    }
  }
  /** Distance from the creek across the valley (cells). */
  const fromCreek = (i: number) => Math.abs((i % world.width) - creekX[(i - (i % world.width)) / world.width]);
  // Bunchgrass and sagebrush on the valley sides; along the creek a strip of sedge at the water,
  // sandbar willow on the banks and cottonwoods behind them.
  sim.vegetation.initialise((type, i) => {
    const d = fromCreek(i);
    const p = patch(i, 6);
    if (type === SEDGE) return d <= 3 ? 0.5 : 0;
    if (type === WILLOW) return d <= 3 ? 2 + 2 * p : d <= 8 ? Math.max(0, p - 0.35) * 6 : 0;
    if (type === TREE) return d >= 4 && d <= 18 ? Math.max(0, p - 0.3) * 18 : 0;
    if (type === GRASS) return patch(i, 14) * 0.3;
    if (type === SHRUB) return d > 12 ? Math.max(0, patch(i, 7) - 0.35) * 1.5 : 0;
    return 0;
  });
  const timeline = new Timeline(sim, weather, new Climate(SEMI_ARID, seed, 120));
  return { kind, world, sim, weather, timeline, focus: null, layout: null };
}

/** Groundwater, ponds and wet peat for a wetland map, before plants go in. */
function settleWetland(sim: Simulation, L: WetlandLayout): void {
  const w = sim.world;
  const F = 4; // groundwater block size (cells)
  sim.groundwater.initialise((bx, by) => L.table(bx * F + F / 2, by * F + F / 2));
  // A raised bog's mound of water is rain that soaked into its peat; everywhere else it has
  // come through the till.
  const gw = sim.groundwater;
  const bogCells = new Float32Array(gw.mineral.length);
  const cells = new Float32Array(gw.mineral.length);
  for (let i = 0; i < w.cells; i++) {
    const b = gw.blockOf(i);
    cells[b]++;
    if (["bog", "drained", "ditch"].includes(L.zoneOf(i))) bogCells[b]++;
  }
  for (let b = 0; b < gw.mineral.length; b++) gw.mineral[b] = cells[b] > 0 ? 1 - bogCells[b] / cells[b] : 1;
  for (let i = 0; i < w.cells; i++) {
    const level = L.pondLevel(i);
    if (level > w.soilTop(i)) w.addWater(i, level - w.soilTop(i), gw.mineralAt(i));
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
