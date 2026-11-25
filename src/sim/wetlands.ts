import { fbm, makeNoise2D } from "./noise";
import { type PerClass, withStones } from "./params";
import { inletAcross } from "./terrain";
import type { World } from "./world";

type Texture = Readonly<PerClass>;

/** What a cell is, for planting the starting vegetation. */
export type WetZone = "upland" | "stream" | "fen" | "bog" | "pond" | "ditch" | "meadow" | "levee" | "oxbow" | "backswamp" | "terrace";

export interface WetlandLayout {
  zone: Uint8Array;
  zoneOf(i: number): WetZone;
  /** Regional water-table elevation at row y (m). */
  table(x: number, y: number): number;
  /** Starting water level of ponds (m), or -Infinity where there is none. */
  pondLevel(i: number): number;
}

const ZONES: readonly WetZone[] = ["upland", "stream", "fen", "bog", "pond", "ditch", "meadow", "levee", "oxbow", "backswamp", "terrace"];
const Z = (z: WetZone) => ZONES.indexOf(z);

function layout(world: World, table: (x: number, y: number) => number, pond: Float32Array): WetlandLayout {
  const zone = new Uint8Array(world.cells);
  return {
    zone,
    zoneOf: (i) => ZONES[zone[i]],
    table,
    pondLevel: (i) => pond[i],
  };
}

/** Stack layers from the bedrock up: each entry is [top elevation, texture]. */
function stack(world: World, i: number, bed: number, layers: Array<[number, Texture]>): void {
  world.bedrock[i] = bed;
  let z = bed;
  for (const [top, tex] of layers) {
    if (top - z > 1e-4) {
      world.soil.pushLayer(i, top - z, tex, 0);
      z = top;
    }
  }
}

const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

// --- Boreal peatland ---------------------------------------------------------------------

/** Glacial till: stony silty clay, slow to drain. */
const TILL: Texture = [0.35, 0.4, 0.25, 0, 0];
/** Sand and gravel of an esker ridge. */
const ESKER_SAND: Texture = [0.75, 0.18, 0.07, 0, 0];
/** Boreal forest soil: a thin dark humus over leached sand and silt. */
const FOREST_SOIL: Texture = [0.4, 0.4, 0.14, 0.06, 0];
/** Sedge peat laid down by the fen: decomposed, with silt from floods. */
const FEN_PEAT: Texture = [0.05, 0.15, 0.08, 0.72, 0];
/** Sphagnum peat: almost pure, barely decomposed moss. */
const BOG_PEAT: Texture = [0.02, 0.05, 0.03, 0.9, 0];
const STREAM_SAND: Texture = [0.8, 0.15, 0.05, 0, 0];
/** Pond-floor mud: fine clay and organic ooze that seals the basin. */
const GYTTJA: Texture = [0.02, 0.3, 0.5, 0.18, 0];

/**
 * A boreal peatland: a low till plain draining slowly south, with a slow stream fringed by a
 * groundwater-fed sedge fen, a raised bog dome of sphagnum peat (fen peat at its base, from
 * when it was a fen too) standing above the water table on its own rain-fed mound, a kettle
 * pond, and spruce-clad uplands and an esker to the sides. An old drainage ditch, dug to dry the
 * bog, runs from its crown to the stream: blocking it is how such bogs are restored.
 */
export function generatePeatland(world: World, seed: number): WetlandLayout {
  const W = world.width;
  const H = world.height;
  const noise = makeNoise2D(seed);
  const noise2 = makeNoise2D(seed + 31);
  const stones = stoniness(seed);
  const plain = (x: number, y: number) => 3 * (1 - y / (H - 1)) + 0.5 * fbm(noise2, x / 70, y / 70, 3);
  const axis = (y: number) => W * 0.3 + W * 0.07 * Math.sin((y / H) * Math.PI * 1.6 + 0.4) + W * 0.03 * fbm(noise, y / 40, 4.1, 2);
  const bog = { x: W * 0.68, y: H * 0.45, rx: W * 0.22, ry: H * 0.3 };
  const pondAt = { x: W * 0.47, y: H * 0.8, r: 11 };
  const ditchY = Math.round(bog.y);
  const pond = new Float32Array(world.cells).fill(-Infinity);
  // The bog holds its own rain-fed mound of water just under its crown; elsewhere the table lies
  // a little under the plain.
  const domeAt = (x: number, y: number) => Math.sqrt(Math.max(0, 1 - ((x - bog.x) / bog.rx) ** 2 - ((y - bog.y) / bog.ry) ** 2));
  const L = layout(world, (x, y) => plain(x, y) - 0.4 + 1.25 * domeAt(x, y), pond);
  // Its floor a metre under the plain; filled to just below the lowest (downhill) point of its rim.
  const pondFloor = plain(pondAt.x, pondAt.y) - 1.1;
  const pondSurface = plain(pondAt.x, pondAt.y + pondAt.r) - 0.25;

  for (let y = 0; y < H; y++) {
    const cx = axis(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const base = plain(x, y);
      let ground = base;
      let zone: WetZone = "upland";
      // Uplands and an esker ridge on the flanks.
      const west = smooth((W * 0.1 - x) / (W * 0.1));
      const east = smooth((x - W * 0.9) / (W * 0.1));
      const esker = Math.max(0, 1 - Math.abs(x - W * 0.12 - 0.05 * y) / 6) * smooth((y - H * 0.15) / 20) * smooth((H * 0.7 - y) / 20);
      const upland = Math.max(west, east);
      ground += 4 * upland + 2.5 * esker + 0.08 * fbm(noise, x / 5, y / 5, 2);

      // Peat: a fen along the stream, a raised bog dome, both filling shallow basins in the till.
      const dStream = Math.abs(x - cx);
      const fen = upland < 0.05 && esker < 0.05 ? smooth((34 - dStream) / 14) : 0;
      const r2 = ((x - bog.x) / bog.rx) ** 2 + ((y - bog.y) / bog.ry) ** 2;
      const dome = r2 < 1 ? Math.sqrt(1 - r2) : 0;
      let fenPeat = 0.9 * fen;
      let bogPeat = 0;
      if (dome > 0) {
        // Under the dome the old fen peat lies on the till, the sphagnum peat on top of it.
        fenPeat = Math.max(fenPeat, 0.5 * Math.min(1, dome * 3));
        bogPeat = 1.6 * dome;
        ground = base + 1.1 * dome;
        zone = "bog";
      } else if (fen > 0.3) zone = "fen";
      let tillTop = ground - fenPeat - bogPeat;

      // The kettle pond: a bowl in the till, sealed by the mud (gyttja) settled on its floor.
      const dp = Math.hypot(x - pondAt.x, y - pondAt.y);
      let gyttja = 0;
      if (dp < pondAt.r) {
        ground = Math.min(ground, pondFloor + 1.1 * (1 - smooth((pondAt.r - dp) / 5)));
        tillTop = ground - 0.3;
        gyttja = 0.3;
        fenPeat = bogPeat = 0;
        pond[i] = pondSurface;
        zone = "pond";
      }

      // The stream: a narrow, slow channel through the fen.
      let streamBed = Infinity;
      if (dStream < 2.2) {
        streamBed = base - 0.7 * smooth((2.2 - dStream) / 1.5);
        zone = "stream";
      }
      // The drainage ditch: straight, a metre deep, from the bog's crown to the stream.
      let ditchBed = Infinity;
      if (Math.abs(y - ditchY) <= 1 && x > cx && x < bog.x) {
        ditchBed = ground - 1;
        zone = "ditch";
      }
      const top = Math.min(ground, streamBed, ditchBed);
      const bed = tillTop - 5 - 1.5 * fbm(noise2, x / 40 + 9, y / 40, 2);
      const mineralTop = Math.min(tillTop, top);
      const s = stones(x, y);
      const layers: Array<[number, Texture]> = [[mineralTop, esker > 0.3 ? withStones(ESKER_SAND, 0.1 + 0.5 * s) : withStones(TILL, 0.05 + 0.6 * s)]];
      if (gyttja > 0) {
        layers.push([top, GYTTJA]);
      } else if (mineralTop < top) {
        // Peat over the till, cut through where the stream or ditch runs.
        layers.push([Math.min(top, tillTop + fenPeat), FEN_PEAT]);
        layers.push([top, BOG_PEAT]);
      } else if (zone === "stream") {
        layers[0][0] = top - 0.3;
        layers.push([top, withStones(STREAM_SAND, 0.5 * s)]);
      } else if (zone !== "pond") {
        layers[0][0] = top - 0.25;
        layers.push([top, FOREST_SOIL]);
      }
      stack(world, i, bed, layers);
      L.zone[i] = Z(zone);
    }
  }
  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), 2, 0.15);
  return L;
}

// --- Temperate river marsh ------------------------------------------------------------------

/** Floodplain silt loam over clay: overbank deposits. */
const ALLUVIAL_SILT: Texture = [0.2, 0.55, 0.23, 0.02, 0];
const ALLUVIAL_CLAY: Texture = [0.1, 0.35, 0.55, 0, 0];
/** Meadow topsoil, dark with humus. */
const MEADOW_SOIL: Texture = [0.2, 0.52, 0.22, 0.06, 0];
/** Marsh muck: silt and clay thick with half-rotted plants. */
const MUCK: Texture = [0.08, 0.37, 0.25, 0.3, 0];
const CHANNEL_GRAVEL: Texture = [0.7, 0.15, 0.05, 0, 0.1];
/** Outwash: sand and gravel the glaciers' meltwater spread along the valley floor. */
const OUTWASH: Texture = [0.75, 0.18, 0.07, 0, 0];
/** Patchy stoniness, 0 to about 0.4: where a glacier dumped boulders, an old bar left gravel. */
function stoniness(seed: number): (x: number, y: number) => number {
  const noise = makeNoise2D(seed + 4111);
  return (x, y) => Math.max(0, 0.45 * fbm(noise, x / 10, y / 10, 3));
}
/** Terrace soil: older, sandier alluvium. */
const TERRACE_SOIL: Texture = [0.45, 0.38, 0.13, 0.04, 0];

/**
 * A temperate river floodplain, degraded: the river was straightened into a deep trench and
 * walled with spoil levees, so floods no longer spill out, and the water table has dropped
 * under the meadows. An old oxbow lake and a backswamp marsh hang on in the floodplain's low
 * spots; terraces with bottomland forest rise to either side. Breach the levees, raise the
 * bed, slow the river, and the marshes and wet meadows come back.
 */
export function generateMarsh(world: World, seed: number): WetlandLayout {
  const W = world.width;
  const H = world.height;
  const noise = makeNoise2D(seed);
  const noise2 = makeNoise2D(seed + 77);
  const stones = stoniness(seed);
  const plain = (x: number, y: number) => 2.5 * (1 - y / (H - 1)) + 0.25 * fbm(noise2, x / 40, y / 40, 3);
  // The straightened river: nearly straight, with only the faintest wiggle left.
  const axis = (y: number) => W * 0.4 + 2 * Math.sin(y / 23);
  const halfWidth = 4;
  const incision = 2.2;
  const ox = { x: W * 0.68, y: H * 0.42, r: 32, w: 6 };
  const swamp = { x: W * 0.79, y: H * 0.74, rx: 22, ry: 40 };
  const pond = new Float32Array(world.cells).fill(-Infinity);
  const L = layout(world, (x, y) => plain(x, y) - 1.3, pond);
  // Still water lies level.
  const oxbowLevel = plain(ox.x, ox.y) - 0.6;
  const swampLevel = plain(swamp.x, swamp.y) - 0.35;

  for (let y = 0; y < H; y++) {
    const cx = axis(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const base = plain(x, y);
      let zone: WetZone = "meadow";
      // Terraces stepping up at both sides.
      const terrace = Math.max(smooth((W * 0.1 - x) / 8), smooth((x - W * 0.9) / 8));
      let ground = base + 2.8 * terrace + 0.06 * fbm(noise, x / 4, y / 4, 2);
      // Old meander scars: faint swales winding across the floodplain.
      const scar = Math.abs(x - (W * 0.55 + W * 0.18 * Math.sin(y / 31 + 1)));
      ground -= 0.25 * smooth((5 - scar) / 4) * (1 - terrace);
      if (terrace > 0.5) zone = "terrace";

      // The oxbow: a crescent of open water, cut off from the river long ago.
      const dr = Math.hypot(x - ox.x, y - ox.y);
      const ang = Math.atan2(y - ox.y, x - ox.x);
      const arc = Math.cos(ang - 0.2) > -0.45; // open on the river's side
      let surfaceOrganic = false;
      if (arc && Math.abs(dr - ox.r) < ox.w) {
        const t = 1 - ((dr - ox.r) / ox.w) ** 2;
        ground -= 1.5 * t;
        surfaceOrganic = true;
        zone = "oxbow";
        if (t > 0.35) pond[i] = oxbowLevel;
      }
      // The backswamp: a broad, shallow hollow of marsh muck by the eastern terrace.
      const rs = ((x - swamp.x) / swamp.rx) ** 2 + ((y - swamp.y) / swamp.ry) ** 2;
      if (rs < 1 && terrace < 0.3) {
        ground -= 0.55 * smooth((1 - rs) * 2);
        surfaceOrganic = true;
        zone = "backswamp";
        if (rs < 0.5) pond[i] = swampLevel;
      }

      // The trench and its spoil levees.
      const d = Math.abs(x - cx);
      let top = ground;
      let surface: Texture = surfaceOrganic ? MUCK : terrace > 0.5 ? TERRACE_SOIL : MEADOW_SOIL;
      if (d < halfWidth + 1.5) {
        const bank = smooth((halfWidth + 1.5 - d) / 1.5);
        top = base - incision * bank;
        if (d < halfWidth) {
          surface = withStones(CHANNEL_GRAVEL, 0.1 + 0.5 * stones(x, y));
          zone = "stream";
        }
      } else if (d < halfWidth + 6) {
        top = ground + 0.9 * smooth((halfWidth + 6 - d) / 1.5) * smooth((d - halfWidth - 1.5) / 1.5);
        zone = "levee";
      }
      const bed = top - 7 - 1.2 * fbm(noise2, x / 35 + 4, y / 35, 2);
      const soilTop = top - (zone === "stream" ? 0.4 : surfaceOrganic ? 0.35 : 0.3);
      // Overbank silts with clay bands below.
      const layers: Array<[number, Texture]> = [];
      for (let z = bed + 1.2; z < soilTop; z += 1.2) {
        layers.push([Math.min(soilTop, z), Math.round((z - bed) / 1.2) % 2 === 0 ? ALLUVIAL_CLAY : ALLUVIAL_SILT]);
      }
      layers.push([soilTop, ALLUVIAL_SILT]);
      layers.push([top, surface]);
      stack(world, i, bed, layers);
      L.zone[i] = Z(zone);
    }
  }
  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), halfWidth, 1.2);
  return L;
}

// --- Mountain beaver valley -----------------------------------------------------------------

/** Rows (as fractions of the map) where spurs pinch the valley floor. */
const NARROWS = [0.2, 0.42, 0.64, 0.86];
/** Dried-out meadow topsoil: its humus rotted away once the water table dropped. */
const DRY_MEADOW_SOIL: Texture = [0.24, 0.53, 0.21, 0.02, 0];

/**
 * A mountain valley that lost its beavers: a chain of broad meadow basins, each closed at its
 * foot by a narrows where spurs of the valley walls pinch the floor. With no dams to hold it up,
 * the creek has straightened and cut a trench two metres down through the meadow silts into the
 * gravel beneath; the water table has dropped with it, and the meadows have dried out to grass
 * and sagebrush. The creek's old winding course survives as faint swales across the meadows.
 * Aspen and spruce still stand on the slopes, and springs at the foot of the walls keep a few
 * wet patches going.
 */
export function generateBeaverValley(world: World, seed: number): WetlandLayout {
  const W = world.width;
  const H = world.height;
  const noise = makeNoise2D(seed);
  const noise2 = makeNoise2D(seed + 53);
  const stones = stoniness(seed);
  const pinch = (y: number) => NARROWS.reduce((a, f) => a + Math.exp(-(((y - f * H) / 9) ** 2)), 0);
  // The floor: flat basins, stepping down at each narrows.
  const floor = (y: number) =>
    0.6 * (1 - y / (H - 1)) + NARROWS.reduce((a, f) => a + 0.8 * (1 - smooth((y - f * H) / 16 + 0.5)), 0);
  const halfFloor = (y: number) => W * (0.22 - 0.15 * Math.min(1, pinch(y)));
  const phase = seed * 1.7;
  // Where the creek used to wind across the basins, threading the middle of each narrows.
  const oldAxis = (y: number) => W / 2 + (halfFloor(y) - 6) * 0.6 * Math.sin(y / 19 + phase) + 3 * fbm(noise, y / 30, 2.2, 2);
  // The creek now: nearly straight down the middle, cut down into its trench.
  const axis = (y: number) => W / 2 + 2 * Math.sin(y / 23 + phase);
  const incision = 2;
  const halfWidth = 1.5;
  const bankWidth = 1;
  const pond = new Float32Array(world.cells).fill(-Infinity);
  // The water table has followed the creek down: about level with the trench's bed.
  const L = layout(world, (_x, y) => floor(y) - incision - 0.1, pond);

  for (let y = 0; y < H; y++) {
    const cx = axis(y);
    const ox = oldAxis(y);
    const hf = halfFloor(y);
    const z0 = floor(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const fromMid = Math.abs(x - W / 2) - hf;
      const wall = smooth(fromMid / 40);
      let ground = z0 + 9 * wall * (0.85 + 0.3 * fbm(noise2, x / 40, y / 40, 3)) + 0.08 * fbm(noise, x / 5, y / 5, 2);
      let zone: WetZone = wall > 0.12 ? "upland" : "meadow";
      let surface: Texture = wall > 0.12 ? FOREST_SOIL : DRY_MEADOW_SOIL;
      // The old channel, long since abandoned: a shallow swale.
      ground -= 0.3 * smooth((3 - Math.abs(x - ox)) / 2.5) * (1 - wall);
      // The trench: steep cut banks down to a gravel bed.
      const d = Math.abs(x - cx);
      if (d < halfWidth + bankWidth) {
        const bank = smooth((halfWidth + bankWidth - d) / bankWidth);
        ground = Math.min(ground, z0 - incision * bank);
        zone = "stream";
        if (d < halfWidth) surface = withStones(CHANNEL_GRAVEL, 0.15 + 0.5 * stones(x, y));
      }
      const bed = ground - 6 - fbm(noise2, x / 35 + 7, y / 35, 2);
      const soilTop = ground - 0.3;
      const s = stones(x, y);
      const till = withStones(TILL, 0.1 + 0.6 * s);
      // Under the meadow, silt over a bed of outwash gravel over the till; the trench cuts
      // through the silt into the gravel.
      const layers: Array<[number, Texture]> =
        zone === "upland"
          ? [[soilTop, till]]
          : [
              [Math.min(soilTop, z0 - 2.2), till],
              [Math.min(soilTop, z0 - 1.5), withStones(OUTWASH, 0.25 + 0.5 * s)],
              [soilTop, ALLUVIAL_SILT],
            ];
      layers.push([ground, surface]);
      stack(world, i, bed, layers);
      L.zone[i] = Z(zone);
    }
  }
  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), halfWidth, 0.15);
  // Springs at the foot of the walls, in the two middle basins.
  for (const [f, side] of [
    [0.53, -1],
    [0.75, 1],
  ] as const) {
    const y = Math.round(f * H);
    world.sources.push({ x: Math.round(W / 2 + side * (halfFloor(y) + 4)), y, rate: 0.01 });
  }
  return L;
}
