import { fbm, makeNoise2D, makeRng } from "./noise";
import { type PerClass, withStones } from "./params";
import { inletAcross } from "./terrain";
import type { World } from "./world";

export type Texture = Readonly<PerClass>;

/** What a cell is, for planting the starting vegetation. */
export type WetZone =
  | "upland" | "stream" | "fen" | "bog" | "drained" | "pond" | "ditch" | "meadow" | "levee" | "oxbow" | "backswamp" | "terrace"
  | "tailings" | "dredgepond" | "floodplain";

export interface WetlandLayout {
  zone: Uint8Array;
  zoneOf(i: number): WetZone;
  /** Regional water-table elevation at row y (m). */
  table(x: number, y: number): number;
  /** Starting water level of ponds (m), or -Infinity where there is none. */
  pondLevel(i: number): number;
}

const ZONES: readonly WetZone[] = [
  "upland", "stream", "fen", "bog", "drained", "pond", "ditch", "meadow", "levee", "oxbow", "backswamp", "terrace",
  "tailings", "dredgepond", "floodplain",
];
export const Z = (z: WetZone) => ZONES.indexOf(z);

export function layout(world: World, table: (x: number, y: number) => number, pond: Float32Array): WetlandLayout {
  const zone = new Uint8Array(world.cells);
  return {
    zone,
    zoneOf: (i) => ZONES[zone[i]],
    table,
    pondLevel: (i) => pond[i],
  };
}

/** Stack layers from the bedrock up: each entry is [top elevation, texture]. */
export function stack(world: World, i: number, bed: number, layers: Array<[number, Texture]>): void {
  world.bedrock[i] = bed;
  let z = bed;
  for (const [top, tex] of layers) {
    if (top - z > 1e-4) {
      world.soil.pushLayer(i, top - z, tex, 0);
      z = top;
    }
  }
}

export const smooth = (t: number) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

// --- Boreal peatland ---------------------------------------------------------------------

/** Glacial till: stony silty clay, slow to drain. */
export const TILL: Texture = [0.35, 0.4, 0.25, 0, 0];
/** Sand and gravel of an esker ridge. */
const ESKER_SAND: Texture = [0.75, 0.18, 0.07, 0, 0];
/** Boreal forest soil: a thin dark humus over leached sand and silt. */
export const FOREST_SOIL: Texture = [0.4, 0.4, 0.14, 0.06, 0];
/** Sedge peat laid down by the fen: decomposed, with silt from floods. */
const FEN_PEAT: Texture = [0.05, 0.15, 0.08, 0.72, 0];
/** Sphagnum peat: almost pure, barely decomposed moss. */
const BOG_PEAT: Texture = [0.02, 0.05, 0.03, 0.9, 0];
const STREAM_SAND: Texture = [0.8, 0.15, 0.05, 0, 0];
/** Pond-floor mud: fine clay and organic ooze that seals the basin. */
const GYTTJA: Texture = [0.02, 0.3, 0.5, 0.18, 0];

/**
 * A boreal peatland: a low till plain falling gently south and toward a slow stream fringed by a
 * groundwater-fed sedge fen, with a raised bog: a dome of sphagnum peat (fen peat at its base,
 * from when it was a fen too) standing well above everything around it on its own rain-fed mound
 * of water, so it sheds water on every side. A kettle pond, and spruce-clad uplands and an esker
 * to the sides. The bog was drained for forestry decades ago: parallel drains cut down both its
 * flanks into a collector ditch round its foot, which outfalls once into the stream; the ground
 * between was ploughed into furrows and spruce planted on the ridges. The peat has dried, rotted
 * and sunk, most of all beside the drains. Blocking the drains is how such bogs are restored.
 */
export function generatePeatland(world: World, seed: number): WetlandLayout {
  const W = world.width;
  const H = world.height;
  const N = world.cells;
  const noise = makeNoise2D(seed);
  const noise2 = makeNoise2D(seed + 31);
  const stones = stoniness(seed);
  const axis = (y: number) => W * 0.3 + W * 0.07 * Math.sin((y / H) * Math.PI * 1.6 + 0.4) + W * 0.03 * fbm(noise, y / 40, 4.1, 2);
  const bog = { x: W * 0.66, y: H * 0.42, rx: W * 0.2, ry: H * 0.28 };
  /** Elliptical radius of (x, y) from the bog's centre (1 at its edge). */
  const radius = (x: number, y: number) => Math.hypot((x - bog.x) / bog.rx, (y - bog.y) / bog.ry);
  // The till plain falls south and toward the stream; under the bog it lies flatter (the basin
  // the bog grew in), so the dome stands clear of its surroundings on every side.
  const till = (x: number, y: number) => 1.2 * (1 - y / (H - 1)) + 0.004 * Math.abs(x - axis(y)) + 0.4 * fbm(noise2, x / 70, y / 70, 3);
  const basin = till(bog.x, bog.y);
  const plain = (x: number, y: number) => {
    const t = till(x, y);
    return t + (basin - t) * 0.75 * smooth((1.35 - radius(x, y)) / 0.45);
  };
  /** Height of the peat dome over its basin at the crown (m). */
  const DOME = 1.7;
  const pondAt = { x: W * 0.47, y: H * 0.8, r: 11 };
  /** The parallel drains (rows, two cells wide) across both flanks of the dome. */
  const drainYs = [-56, -42, -28, -14, 0, 14, 28, 42, 56].map((o) => Math.round(bog.y) + o);
  /** Rows to the nearest drain. */
  const toDrain = (y: number) => Math.min(...drainYs.map((d) => Math.abs(y - d - 0.5)));
  const domeAt = (x: number, y: number) => Math.sqrt(Math.max(0, 1 - radius(x, y) ** 2));
  const pond = new Float32Array(N).fill(-Infinity);
  // Drained, the bog's mound of water has dropped well under its surface; elsewhere the table
  // lies a little under the plain.
  const L = layout(
    world,
    (x, y) => {
      const d = domeAt(x, y);
      return plain(x, y) - 0.4 + (DOME * d - 0.45) * Math.min(1, 3 * d);
    },
    pond,
  );
  // Its floor a metre under the plain; filled to just below the lowest (downhill) point of its rim.
  const pondFloor = plain(pondAt.x, pondAt.y) - 1.1;
  const pondSurface = plain(pondAt.x, pondAt.y + pondAt.r) - 0.25;

  // First the land: surface, peat and zones.
  const surface = new Float32Array(N);
  const tillTops = new Float32Array(N);
  const fenPeats = new Float32Array(N);
  const streamBeds = new Float32Array(N).fill(Infinity);
  const gyttjas = new Float32Array(N);
  const eskers = new Float32Array(N);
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
      const dome = domeAt(x, y);
      let fenPeat = 0.9 * fen;
      let bogPeat = 0;
      if (dome > 0) {
        // Under the dome the old fen peat lies on the till, the sphagnum peat on top of it.
        // Thick enough that the drains, a metre deep, stay in peat but for the dome's thin margin.
        fenPeat = Math.max(fenPeat, 1.5 * Math.min(1, dome * 3));
        bogPeat = DOME * dome;
        ground = base + DOME * dome;
        zone = "drained";
        // Drained, the peat has dried out, rotted and sunk, most beside the drains.
        const sink = Math.min(bogPeat * 0.5, 0.15 + 0.25 * smooth((8 - toDrain(y)) / 8));
        bogPeat -= sink;
        ground -= sink;
        // Ploughed before planting: furrows every 4 m running into the drains, the spruce on
        // the ridges between.
        if (x % 4 === 0) {
          const furrow = Math.min(bogPeat * 0.5, 0.35 * Math.min(1, 3 * dome));
          bogPeat -= furrow;
          ground -= furrow;
        }
      } else if (fen > 0.3) zone = "fen";
      let tillTop = ground - fenPeat - bogPeat;

      // The kettle pond: a bowl in the till, sealed by the mud (gyttja) settled on its floor.
      const dp = Math.hypot(x - pondAt.x, y - pondAt.y);
      if (dp < pondAt.r) {
        ground = Math.min(ground, pondFloor + 1.1 * (1 - smooth((pondAt.r - dp) / 5)));
        tillTop = ground - 0.3;
        gyttjas[i] = 0.3;
        fenPeat = 0;
        pond[i] = pondSurface;
        zone = "pond";
      }

      // The stream: a narrow, slow channel through the fen.
      if (dStream < 2.2) {
        streamBeds[i] = base - 0.7 * smooth((2.2 - dStream) / 1.5);
        zone = "stream";
      }
      surface[i] = ground;
      tillTops[i] = tillTop;
      fenPeats[i] = fenPeat;
      eskers[i] = esker;
      L.zone[i] = Z(zone);
    }
  }

  // Then the drainage, graded so every ditch falls all the way to the stream: going downstream
  // a bed only ever steps down, whatever the ground does.
  const ditch = new Float32Array(N).fill(Infinity);
  const cut = (x: number, y: number, bed: number) => {
    if (x < 0 || x >= W || y < 0 || y >= H) return;
    const i = y * W + x;
    const z = ZONES[L.zone[i]];
    if (z === "stream" || z === "pond") return;
    ditch[i] = Math.min(ditch[i], bed);
  };
  const DEPTH = 0.9;
  // The drains: from a divide along the crown, down each flank to the dome's foot.
  for (const d of drainYs) {
    for (const dir of [-1, 1]) {
      let bed = Infinity;
      for (let x = Math.round(bog.x) + 2 * dir; x >= 0 && x < W; x += dir) {
        if (radius(x, d) > 1.03 && radius(x, d + 1) > 1.03) break;
        for (const y of [d, d + 1]) bed = Math.min(bed, surface[y * W + x] - DEPTH);
        cut(x, d, bed);
        cut(x, d + 1, bed);
      }
    }
  }
  // The collector round the foot of the dome, from the top drain on either side: down the west
  // side, and round the east and south, to the south-west, where the land falls lowest.
  const OUT = Math.PI / 4;
  const top = Math.asin(Math.max(-1, (drainYs[0] - bog.y) / bog.ry));
  const ends: number[] = [];
  for (const side of [-1, 1]) {
    const to = side < 0 ? OUT : Math.PI - OUT;
    let bed = Infinity;
    const steps = 3000;
    for (let s = 0; s <= steps; s++) {
      const a = top + ((to - top) * s) / steps;
      for (const R of [1.0, 1.015, 1.03, 1.045]) {
        const x = Math.round(bog.x + side * bog.rx * R * Math.cos(a));
        const y = Math.round(bog.y + bog.ry * R * Math.sin(a));
        if (x < 1 || x >= W - 1 || y < 1 || y >= H - 1) continue;
        const i = y * W + x;
        bed = Math.min(bed, surface[i] - DEPTH);
        // Drains run in here: the collector lies no higher than any of them.
        for (const j of [i - 1, i + 1, i - W, i + W]) if (ditch[j] < bed) bed = ditch[j];
        cut(x, y, bed);
      }
    }
    ends.push(bed);
  }
  // The outfall: a cut on down to the stream and through its bank, falling evenly to meet the
  // middle of its bed.
  const path: Array<[number, number]> = [];
  for (let x = Math.round(bog.x - bog.rx * 1.02 * Math.cos(OUT)), y = Math.round(bog.y + bog.ry * 1.02 * Math.sin(OUT)); x > 1 && y < H - 1; x--, y++) {
    path.push([x, y], [x - 1, y]);
    if (Math.abs(x - 1 - axis(y)) < 0.8) break;
  }
  const [mx, my] = path[path.length - 1];
  const mouth = Math.min(streamBeds[my * W + mx], surface[my * W + mx] - 0.5);
  const start = Math.min(...ends);
  path.forEach(([x, y], k) => {
    const bed = start + ((Math.min(start, mouth) - start) * k) / Math.max(1, path.length - 1);
    const i = y * W + x;
    if (Number.isFinite(streamBeds[i])) streamBeds[i] = Math.min(streamBeds[i], bed);
    else cut(x, y, bed);
  });

  // Last, build the columns.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (ditch[i] < Infinity) L.zone[i] = Z("ditch");
      const zone = ZONES[L.zone[i]];
      const tillTop = tillTops[i];
      const top = Math.min(surface[i], streamBeds[i], ditch[i]);
      const bed = tillTop - 5 - 1.5 * fbm(noise2, x / 40 + 9, y / 40, 2);
      const mineralTop = Math.min(tillTop, top);
      const s = stones(x, y);
      const layers: Array<[number, Texture]> = [[mineralTop, eskers[i] > 0.3 ? withStones(ESKER_SAND, 0.1 + 0.5 * s) : withStones(TILL, 0.05 + 0.6 * s)]];
      if (gyttjas[i] > 0) {
        layers.push([top, GYTTJA]);
      } else if (mineralTop < top) {
        // Peat over the till, cut through where the stream or a ditch runs.
        layers.push([Math.min(top, tillTop + fenPeats[i]), FEN_PEAT]);
        layers.push([top, BOG_PEAT]);
      } else if (zone === "stream") {
        layers[0][0] = top - 0.3;
        layers.push([top, withStones(STREAM_SAND, 0.5 * s)]);
      } else if (zone !== "pond") {
        layers[0][0] = top - 0.25;
        layers.push([top, FOREST_SOIL]);
      }
      stack(world, i, bed, layers);
    }
  }
  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, axis(1), 2, 0.15);
  return L;
}

// --- Temperate river marsh ------------------------------------------------------------------

/** Floodplain silt loam over clay: overbank deposits. */
export const ALLUVIAL_SILT: Texture = [0.2, 0.55, 0.23, 0.02, 0];
const ALLUVIAL_CLAY: Texture = [0.1, 0.35, 0.55, 0, 0];
/** Drained meadow topsoil: most of its humus rotted away once the water table dropped. */
const DRAINED_MEADOW_SOIL: Texture = [0.22, 0.54, 0.22, 0.02, 0];
/** Marsh muck: silt and clay thick with half-rotted plants. */
const MUCK: Texture = [0.08, 0.37, 0.25, 0.3, 0];
const CHANNEL_GRAVEL: Texture = [0.7, 0.15, 0.05, 0, 0.1];
/** Outwash: sand and gravel the glaciers' meltwater spread along the valley floor. */
export const OUTWASH: Texture = [0.75, 0.18, 0.07, 0, 0];
/** Patchy stoniness, 0 to about 0.4: where a glacier dumped boulders, an old bar left gravel. */
export function stoniness(seed: number): (x: number, y: number) => number {
  const noise = makeNoise2D(seed + 4111);
  return (x, y) => Math.max(0, 0.45 * fbm(noise, x / 10, y / 10, 3));
}
/** Terrace soil: older, sandier alluvium. */
const TERRACE_SOIL: Texture = [0.45, 0.38, 0.13, 0.04, 0];

/**
 * A meandering river course traced from `start` down (dir 1) or up (dir -1) the map: a
 * sine-generated curve, its heading swinging up to `swing` radians either side of straight
 * downvalley over each `wavelength` cells of channel, the way real meanders bend. A gentle pull
 * keeps its meander belt centred on x = `belt`, and it is steered back within `keep(y)` (x
 * bounds) if it strays. Points one cell apart, until off the map.
 */
function meander(
  start: [number, number],
  dir: 1 | -1,
  wavelength: number,
  swing: number,
  phase: number,
  belt: number,
  keep: (y: number) => [number, number],
  H: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [start];
  let [x, y] = start;
  let angle = phase;
  for (let s = 0; s < 8 * H && y > -8 && y < H + 8; s++) {
    // Bends come irregularly: some tight, some long and lazy, some swinging wider than others.
    const wobble = Math.sin(s / 37 + phase * 3) + 0.6 * Math.sin(s / 13.3 + phase * 7);
    angle += ((2 * Math.PI) / wavelength) * (1 + 0.22 * wobble);
    const amp = swing * (1 + 0.25 * Math.sin(s / 53 + phase * 5));
    let heading = amp * Math.sin(angle) + Math.max(-0.7, Math.min(0.7, 0.015 * (belt - x))) * dir;
    const [lo, hi] = keep(y);
    if (x < lo) heading = Math.max(heading, 0.6 * smooth((lo - x) / 6) * dir);
    if (x > hi) heading = Math.min(heading, -0.6 * smooth((x - hi) / 6) * dir);
    // Heading 0 runs straight down the valley (+y going down the map, -y going up it).
    x += Math.sin(heading) * dir;
    y += Math.cos(heading) * dir;
    pts.push([x, y]);
  }
  return pts;
}

/** Lower `dist` (cells, per cell) to the distance from the polyline `pts`, within `reach` cells of it. */
export function traceDistance(dist: Float32Array, W: number, H: number, pts: Array<[number, number]>, reach: number): void {
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, ay] = pts[k];
    const [bx, by] = pts[k + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-9;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach));
    const x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + reach));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach));
    const y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + reach));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
        const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
        const i = y * W + x;
        if (d < dist[i]) dist[i] = d;
      }
    }
  }
}

/** The oxbow's open side faces this way (radians, y down: π is west)... */
const OX_OPEN = Math.PI + 0.2;
/** ...and its gap reaches this far either side of it. */
const OX_GAP = 1.1;

/**
 * A temperate river floodplain, degraded: the river was straightened into a deep trench and
 * walled with spoil levees, so floods no longer spill out; drains along the levees' toes and
 * across the fields hold the water table down, and the drained fields have sunk as their
 * organic soil rotted. An old oxbow lake and a backswamp marsh hang on in the floodplain's low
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
  // The drains hold the water table down under the sunken fields.
  const L = layout(world, (x, y) => plain(x, y) - 1.6, pond);
  // Still water lies level.
  const oxbowLevel = plain(ox.x, ox.y) - 0.6;
  const swampLevel = plain(swamp.x, swamp.y) - 0.35;
  // The oxbow is a loop of the river's old course, cut off at its neck (open on the west side,
  // centred on OX_OPEN). The old channel came down from the north into the loop's upper end and
  // left from its lower end, and after the cut-off ran straight across the neck; its scar winds
  // on up and down the floodplain from there. An older course still wanders past the backswamp.
  const end = (a: number): [number, number] => [ox.x + ox.r * Math.cos(a), ox.y + ox.r * Math.sin(a)];
  const up = end(OX_OPEN + OX_GAP);
  const low = end(OX_OPEN - OX_GAP);
  const keep = (y: number): [number, number] => [axis(y) + 18, W * 0.9 - 12];
  const scar = new Float32Array(world.cells).fill(Infinity);
  const older = new Float32Array(world.cells).fill(Infinity);
  traceDistance(scar, W, H, [up, low], 6); // the cut-off across the neck
  traceDistance(scar, W, H, meander(up, -1, 120, 1.5, 0.3, W * 0.66, keep, H), 6);
  traceDistance(scar, W, H, meander(low, 1, 120, 1.5, 2.6, W * 0.66, keep, H), 6);
  traceDistance(older, W, H, meander([W * 0.76, -8], 1, 90, 1.4, 4.0, W * 0.76, keep, H), 5);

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
      ground -= Math.max(0.25 * smooth((5 - scar[i]) / 4), 0.15 * smooth((4 - older[i]) / 3.5)) * (1 - terrace);
      if (terrace > 0.5) zone = "terrace";

      // The oxbow: a crescent of open water, cut off from the river long ago.
      const dr = Math.hypot(x - ox.x, y - ox.y);
      const ang = Math.atan2(y - ox.y, x - ox.x);
      // Open on the river's side, the ends silted up: shoaling and narrowing into the old channel's scar.
      const arc = smooth((Math.cos(ang - OX_OPEN - Math.PI) + Math.cos(OX_GAP)) / 0.45);
      const width = ox.w * (0.45 + 0.55 * arc);
      let surfaceOrganic = false;
      if (arc > 0 && Math.abs(dr - ox.r) < width) {
        const t = (1 - ((dr - ox.r) / width) ** 2) * arc;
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

      // Drained, the meadow's organic soil has rotted away and the ground has sunk, the more so
      // the further from the levees. The levees, and the ground that stayed wet (the oxbow and
      // backswamp, and their rims), didn't: they stand above the fields now.
      const d = Math.abs(x - cx);
      const fromLevee = d - halfWidth - 6;
      const oxRim = arc * smooth((ox.w + 5 - Math.abs(dr - ox.r)) / 5);
      const stayedWet = Math.max(oxRim, smooth((1.3 - rs) / 0.3));
      ground -= (0.3 + 0.5 * smooth(fromLevee / 40)) * smooth(fromLevee / 6) * (1 - terrace) * (1 - stayedWet);
      // Drains: a collector ditch along each levee's toe, running out the south edge, and on the
      // west side field drains across the meadow into it.
      let drained = false;
      if (zone === "meadow" && stayedWet < 0.05) {
        if (Math.abs(fromLevee - 2) < 1) {
          ground -= 1.3;
          drained = true;
        } else if (x < cx && fromLevee > 2 && terrace < 0.3 && y % 48 >= 20 && y % 48 < 22) {
          ground -= 1;
          drained = true;
        }
      }
      if (drained) zone = "ditch";

      // The trench and its spoil levees.
      let top = ground;
      let surface: Texture = surfaceOrganic ? MUCK : terrace > 0.5 ? TERRACE_SOIL : DRAINED_MEADOW_SOIL;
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
  const rand = makeRng(seed * 31 + 5);
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand();
  // Each narrows is a spur off each wall, the two a little apart and unalike: one reaching
  // further, one broader. Rows, reach (cells) and half-length (rows), per side.
  const narrows = NARROWS.map((f) => Math.round((f + between(-0.025, 0.025)) * H));
  const spurs = [-1, 1].map(() =>
    narrows.map((row) => ({ row: row + between(4, 12) * (rand() < 0.5 ? -1 : 1), reach: W * between(0.09, 0.16), len: between(9, 17) })),
  );
  // The floor: flat basins, stepping down at each narrows.
  const floor = (y: number) => 0.6 * (1 - y / (H - 1)) + narrows.reduce((a, row) => a + 0.8 * (1 - smooth((y - row) / 16 + 0.5)), 0);
  /** Half-width of the valley floor on one side (0: west, 1: east): wandering walls, pinched by its spurs. */
  const halfFloor = (y: number, side: number) => {
    const wander = W * (0.215 + 0.035 * fbm(noise2, y / 70, side * 9.3 + 1.7, 3));
    const spur = spurs[side].reduce((a, sp) => a + sp.reach * Math.exp(-(((y - sp.row) / sp.len) ** 2)), 0);
    return Math.max(W * 0.05, wander - spur);
  };
  const phase = seed * 1.7;
  // Where the creek used to wind across the basins, threading the middle of each narrows.
  const oldAxis = (y: number) => {
    const west = halfFloor(y, 0);
    const east = halfFloor(y, 1);
    // Bends of uneven length and swing, not a regular wave.
    const bend = Math.sin(y / 19 + phase + 2.5 * fbm(noise, y / 70, 5.5, 2));
    const swing = 0.45 + 0.25 * fbm(noise, y / 45, 8.1, 2);
    return W / 2 + (east - west) / 2 + (Math.min(west, east) - 6) * swing * bend + 3 * fbm(noise, y / 30, 2.2, 2);
  };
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
    const z0 = floor(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      // The walls drawn on warped ground, so their spurs and bays bend and bulge.
      const wx = x + 9 * fbm(noise2, x / 45 + 11, y / 45, 2);
      const wy = y + 12 * fbm(noise2, x / 45, y / 45 + 23, 2);
      const side = wx < W / 2 ? 0 : 1;
      const fromMid = Math.abs(wx - W / 2) - halfFloor(wy, side);
      const wall = smooth(fromMid / (side === 0 ? 34 : 46));
      const height = side === 0 ? 10 : 8;
      let ground = z0 + height * wall * (0.8 + 0.4 * fbm(noise2, x / 40, y / 40, 3)) + 0.08 * fbm(noise, x / 5, y / 5, 2);
      let zone: WetZone = wall > 0.12 ? "upland" : "meadow";
      let surface: Texture = wall > 0.12 ? FOREST_SOIL : DRAINED_MEADOW_SOIL;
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
    world.sources.push({ x: Math.round(W / 2 + side * (halfFloor(y, side < 0 ? 0 : 1) + 4)), y, rate: 0.01 });
  }
  return L;
}
