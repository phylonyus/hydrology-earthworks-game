import { fbm, makeNoise2D, makeRng } from "./noise";
import { withStones } from "./params";
import { inletAcross } from "./terrain";
import {
  ALLUVIAL_SILT,
  FOREST_SOIL,
  layout,
  OUTWASH,
  smooth,
  stack,
  stoniness,
  type Texture,
  TILL,
  traceDistance,
  type WetlandLayout,
  type WetZone,
  Z,
} from "./wetlands";
import type { World } from "./world";

// --- Dredged salmon creek ------------------------------------------------------------------

/** Dredge tailings: the washed cobble and gravel the dredge stacked behind it, the fines gone. */
const TAILINGS: Texture = [0.22, 0.05, 0.02, 0, 0.71];
/** The fines the dredge washed out, settled to the bottoms of its ponds. */
const POND_FINES: Texture = [0.1, 0.5, 0.35, 0.05, 0];
/** "False bedrock": the compact clay the dredge dug down to, now the floor of the ditch. */
const HARDPAN: Texture = [0.12, 0.38, 0.47, 0.03, 0];
/** A salmon creek's bed: gravel and cobble, washed clean of fines. */
const CREEK_GRAVEL: Texture = [0.24, 0.04, 0.01, 0, 0.71];

/** Base flow of the creek (m³/s). */
export const DREDGED_BASE_FLOW = 0.8;
/** Where the dredged reach begins and ends (fractions of the map, from the inlet). */
export const DREDGED_TOP = 0.18;
export const DREDGED_FOOT = 0.82;
/**
 * How far the ditch's bed stands above the old creek's where it spills back into it (m); its
 * clay sill (SILL) adds to the drop.
 */
export const DROP = 0.8;
/** The lip of unworked clay the ditch spills over at the foot of the workings (m above its bed). */
const SILL = 0.3;
/**
 * Below the workings the creek runs on this much gravel (m) over the same old clay the dredge
 * dug down to: it holds the lower creek's bed through floods, so the drop can't cut back up it,
 * though a digger goes through it like any soil.
 */
const LOWER_ALLUVIUM = 0.5;
/** The creek's own channel: half its width (cells) and how deep it runs below the floodplain (m). */
const CREEK_HALF = 1;
const CREEK_DEPTH = 0.7;
/** Its thalweg: the deepest line down its bed, this much below the rest of it (m). */
const THALWEG = 0.12;
/** Its pools, every POOL_EVERY cells or so of channel, this much deeper than its riffles (m). */
const POOL_EVERY = 17;
const POOL_EXTRA = 0.35;
/** The ditch: half its width (cells). */
const DITCH_HALF = 4.5;
/** How far its spoil bank along the wall stands above its bed (m). */
const DITCH_BANK = 0.6;
/** How wide the berm along its other side is at least (cells). */
const DITCH_BERM = 3;

/**
 * An interior Pacific Northwest valley worked by a bucket-line gold dredge a century ago, the way
 * the Yankee Fork and Sumpter valleys were. The dredge floated in its own pond, dug the valley
 * floor down to clay "false bedrock" and stacked the washed cobble behind it in crescent ridges
 * of bare tailings, bowed downstream where it swung side to side as it worked up the valley, a
 * few passes side by side; the fines settled to the bottoms of its ponds, some of which still
 * hold water between the ridges. The creek was pushed into a straight ditch along the west wall:
 * wide, shallow and floored with clay. At the foot of the workings the ditch spills a metre over
 * a lip of old clay back into its old course, too high for salmon to leap. Above and below the
 * workings the creek still winds over clean gravel, riffle and pool, through a floodplain of
 * alder and willow between steep forested walls.
 */
export function generateDredgedCreek(world: World, seed: number): WetlandLayout {
  const W = world.width;
  const H = world.height;
  const noise = makeNoise2D(seed + 71);
  const noise2 = makeNoise2D(seed + 97);
  const stones = stoniness(seed);
  const rand = makeRng(seed * 17 + 3);
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand();
  const top = Math.round(DREDGED_TOP * H);
  const foot = Math.round(DREDGED_FOOT * H);

  // The valley: about 1.2% down to the south, its floor about 0.6 of the map across.
  const floor = (y: number) => 3.2 * (1 - y / (H - 1));
  const mid = (y: number) => W / 2 + 6 * fbm(noise, y / 90, 3.3, 2);
  const halfFloor = (y: number, side: number) => W * (0.29 + 0.035 * fbm(noise2, y / 60, side * 7.1 + 2.3, 3));
  const westFoot = (y: number) => mid(y) - halfFloor(y, 0);
  const eastFoot = (y: number) => mid(y) + halfFloor(y, 1);
  // The ditch hugs the west wall's foot.
  const ditchX = (y: number) => westFoot(y) + 10 + 1.5 * fbm(noise, y / 40, 9.9, 2);
  // The creek's own course: bends of uneven length and swing down the west half of the floor,
  // drawn over to the ditch across the workings.
  const phase = seed * 2.3;
  const wind = (y: number) => {
    const bend = Math.sin(y / 12 + phase + 2.2 * fbm(noise, y / 60, 4.4, 2));
    return westFoot(y) + 30 + (9 + 5 * fbm(noise, y / 50, 6.6, 2)) * bend;
  };
  const toDitch = (y: number) => smooth((y - (top - 40)) / 40) * (1 - smooth((y - foot) / 40));
  const creekX = (y: number) => wind(y) + (ditchX(y) - wind(y)) * toDitch(y);
  const worked = (y: number) => y >= top && y <= foot;
  // The channel's bed: the old creek's riffles and pools, and across the workings the ditch,
  // flatter than the valley, so that at their foot it stands DROP above the creek it spills into.
  const pools = (y: number) => POOL_EXTRA * smooth(1 - Math.abs(((y + 7 * seed) % POOL_EVERY) - POOL_EVERY / 2) / 3);
  const bedAt = (y: number) =>
    worked(y) ? floor(y) - CREEK_DEPTH + DROP * smooth((y - top) / (foot - top)) : floor(y) - CREEK_DEPTH - pools(y);
  // Distance from each cell to the channel's centreline.
  const toCreek = new Float32Array(world.cells).fill(1e9);
  const line: Array<[number, number]> = [];
  for (let y = -2; y <= H + 2; y++) line.push([creekX(y), y]);
  traceDistance(toCreek, W, H, line, DITCH_HALF + 3);

  // The tailings: the dredge worked up the valley in two or three passes side by side, each
  // leaving its own rows of crescent ridges 9-14 cells apart, every one bowed downstream by its
  // own amount and of its own height.
  const passes = 2 + Math.floor(rand() * 2);
  const lanes = Array.from({ length: passes }, (_, k) => {
    const ridges: Array<{ y: number; bow: number; height: number; tilt: number }> = [];
    for (let y = foot - between(2, 10); y > top + 3; y -= between(9, 14)) {
      ridges.push({ y, bow: between(7, 18) * (rand() < 0.15 ? -0.5 : 1), height: between(2, 3.5), tilt: between(-0.15, 0.15) });
    }
    return { from: k / passes, to: (k + 1) / passes, ridges };
  });
  /** Height of the tailings above the valley floor at (x, y) (m), below it in the troughs. */
  const tailings = (x: number, y: number) => {
    const west = ditchX(y) + DITCH_HALF + 4;
    const east = eastFoot(y);
    // Where the passes meet is not a straight line either.
    const u = (x - west) / Math.max(1, east - west) + 0.06 * fbm(noise2, y / 25, 1.7, 2);
    const lane = lanes.find((l) => u < l.to) ?? lanes[lanes.length - 1];
    const across = (2 * (u - lane.from)) / (lane.to - lane.from) - 1;
    let gap = Infinity;
    let height = 0;
    for (const r of lane.ridges) {
      // A crescent: its middle further downstream than its ends.
      const crest = r.y + r.bow * (1 - across * across) + r.tilt * across * 20 + 1.5 * fbm(noise2, x / 14, r.y, 2);
      const g = Math.abs(y - crest);
      if (g < gap) {
        gap = g;
        height = r.height;
      }
    }
    if (gap === Infinity) return 0;
    const ridge = smooth((5.5 - gap) / 4.5) * height * (0.75 + 0.5 * fbm(noise2, x / 12 + 5, y / 12, 2));
    // The troughs: dug below the old floor, deepest in a few old ponds.
    const trough = 0.2 + 1.1 * Math.max(0, fbm(noise, x / 28 + 8, y / 28, 2) + 0.1);
    return ridge - trough * (1 - smooth(ridge / 0.8));
  };

  const pond = new Float32Array(world.cells).fill(-Infinity);
  // Groundwater about level with the old creek's riffles, the valley over.
  const table = (_x: number, y: number) => floor(y) - CREEK_DEPTH + 0.15;
  const L = layout(world, table, pond);

  for (let y = 0; y < H; y++) {
    const z0 = floor(y);
    const work = worked(y);
    // The workings fade in and out over their first and last rows.
    const edge = smooth((y - top) / 6) * smooth((foot - y) / 6);
    const bed = bedAt(y);
    const dx = ditchX(y);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const side = x < mid(y) ? 0 : 1;
      const fromWall = Math.abs(x - mid(y)) - halfFloor(y, side);
      const wall = smooth(fromWall / (side === 0 ? 26 : 34));
      let ground = z0 + (side === 0 ? 14 : 11) * wall * (0.8 + 0.4 * fbm(noise2, x / 40, y / 40, 3)) + 0.06 * fbm(noise, x / 5, y / 5, 2);
      let zone: WetZone = wall > 0.1 ? "upland" : "floodplain";
      let surface: Texture = wall > 0.1 ? FOREST_SOIL : ALLUVIAL_SILT;
      const s = stones(x, y);
      const till = withStones(TILL, 0.15 + 0.6 * s);
      let layers: Array<[number, Texture]> =
        zone === "upland"
          ? [[ground - 0.3, till]]
          : [
              [z0 - 2.2, till],
              [z0 - 0.6, withStones(OUTWASH, 0.3 + 0.5 * s)],
            ];
      if (work && zone === "floodplain" && x > dx + DITCH_HALF + 1) {
        // Tailings: the floor dug out and piled back as cobble, with a berm along the ditch.
        const pile = tailings(x, y) * edge * smooth((x - dx - DITCH_HALF - 1) / 4);
        ground = z0 + pile * (1 - 4 * wall);
        zone = "tailings";
        surface = TAILINGS;
        if (ground < table(x, y) - 0.05) {
          zone = "dredgepond";
          pond[i] = table(x, y);
          surface = POND_FINES;
        }
        layers = [
          [z0 - 1.6, till],
          [z0 - 1.2, HARDPAN],
          [ground - 0.3, withStones(TAILINGS, 0.1 * s)],
        ];
      }
      // The ditch's banks stand above its bed: between it and the wall, the spoil dug from it;
      // on the other side, the tailings berm. No hollow beside it for the creek to leak into and
      // run down past the drop.
      const d = toCreek[i];
      if (work && zone !== "upland" && (x < dx || d < DITCH_HALF + 1 + DITCH_BERM) && ground < bed + DITCH_BANK) {
        ground = bed + DITCH_BANK;
        if (zone === "dredgepond") {
          zone = "tailings";
          surface = TAILINGS;
          pond[i] = -Infinity;
        }
      }
      // The creek: the ditch across the workings, its own winding channel above and below.
      const half = work ? DITCH_HALF : CREEK_HALF;
      if (d < half + 1) {
        const bank = smooth(half + 1 - d);
        ground = ground + (bed - ground) * bank;
        zone = work ? "ditch" : "stream";
        pond[i] = -Infinity;
        if (d < half) surface = work ? HARDPAN : withStones(CREEK_GRAVEL, 0.1 * s);
        if (!work && d < 1) ground -= THALWEG * (1 - d);
        if (work) layers = [[z0 - 1.6, till], [bed - 0.3, HARDPAN]];
      }
      // The sill: unworked clay at the foot of the workings, keyed into the banks either side so
      // the water can't get round it.
      if (work && foot - y <= 2 && d < DITCH_HALF + 3) {
        ground = Math.max(ground, bed + SILL);
        surface = HARDPAN;
      }
      if (zone !== "upland" && y > foot) layers = [[z0 - 1.6, till], [ground - LOWER_ALLUVIUM, HARDPAN]];
      // Under the surface layer (0.3 m), whatever lies beneath, cut down where the ground is lower.
      layers = layers.map(([z, t]) => [Math.min(z, ground - 0.3), t] as [number, Texture]);
      layers.push([ground, surface]);
      stack(world, i, z0 - 7 - fbm(noise2, x / 35 + 7, y / 35, 2), layers);
      L.zone[i] = Z(zone);
    }
  }
  world.openEdges = { north: false, south: true, west: false, east: false };
  world.sources = inletAcross(world, creekX(1), CREEK_HALF, DREDGED_BASE_FLOW);
  return L;
}
