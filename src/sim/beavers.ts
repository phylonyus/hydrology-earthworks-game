import { addLoose } from "./edits";
import { GRAIN_CLASSES } from "./params";
import { occupant, spotOfCell, TREE_SALT, treeHeight } from "./stands";
import { boxBlur, LOG_BULK, PLANT_TYPES, TREES, type Vegetation } from "./vegetation";
import type { World } from "./world";

const DAY = 86400;
const G = GRAIN_CLASSES;

/** Water at least this deep counts toward a pond being permanent (m). */
const POND_DEPTH = 0.3;
/** A lodge needs water this deep... (m) */
const LODGE_DEPTH = 0.5;
/** ...that has lasted this long (s): beavers only settle on water that stays. */
const PERMANENT = 30 * DAY;
/** How far beavers go from the pond for food and building wood (cells). */
const FORAGE_RADIUS = 40;
/** Woody food (kg, trees counting double) within forage range a site needs. */
const FOOD_TO_SETTLE = 400;
/** Chance per day that beavers find a suitable site, while one exists. */
const ARRIVAL_PER_DAY = 0.03;
/** Colonies keep at least this far apart (cells). */
const TERRITORY = 50;
/** Most colonies a map holds unless it sets its own `maxColonies`. */
const MAX_COLONIES = 4;
/** Beavers don't settle or build within this many cells of where the map's river flows in. */
export const INLET_KEEPOUT = 30;
/** ...nor within this many cells of the map's edge (they'd be shoring up the player's edge works). */
export const EDGE_MARGIN = 3;
/**
 * ...nor within this many cells of an edge the water leaves by: a dam there would spread the
 * creek over the floor below it, too thin for fish coming in from off the map to swim up.
 */
export const OUTLET_KEEPOUT = 15;
/** Woody biomass a beaver cuts per day (kg): bark and twigs to eat, branches to build with. */
const CUT_PER_BEAVER = 6;
/** Shares of what is cut: eaten, built into the dam, left lying as litter. */
const EATEN = 0.3;
const BUILT = 0.45;
/** Bulk density of a pile of cut branches (kg per m³ of pile, voids included). */
const BRANCH_BULK = 200;
/** Dam volume a beaver can place per day (m³), branches and mud together. */
const BUILD_PER_BEAVER = 0.25;
/** Beavers keep their dam crest this far above the pond (m) and stop at this height above the bed below. */
const FREEBOARD = 0.15;
const MAX_DAM = 1.5;
/** How much more level ground (m) a bend in the dam must offer before beavers take it over straight on. */
const BEND_COST = 0.02;
/** How far from the dam (cells) they plug a spill its ends couldn't reach. */
const PLUG_REACH = 6;
/** A spill the dam's ends can't reach is plugged only in a pond of at least this many cells. */
const PLUG_POND = 9;
/** Fresh work shows for this long (days): wet mud and freshly peeled sticks. */
const FRESH_DAYS = 6;
/** When beavers come out to build (s after midnight): 9 pm. */
const DUSK = 21 * 3600;
/** The 8 directions around a cell, in turn. */
const DIRS: Array<[number, number]> = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
/** How far from the lodge (cells) the family's home water can be. */
const LODGE_REACH = 6;
/** Days of hunger or a dry pond before a family gives up and moves on. */
const HARDSHIP_LIMIT = 60;
/** Height of the lodge's dome of branches above the water (m). */
const LODGE_HEIGHT = 0.9;
/** Most cells a pond flood fill visits. */
const MAX_POND = 4000;
/** Trees with stems at least this big (kg) are felled whole; smaller ones are stripped like shrubs. */
const FELL_MIN = 25;
/** Share of a felled tree left lying as a trunk; the rest is branches and bark the family uses. */
const TRUNK = 0.5;
/** Stumps stay visible this long (days). */
const STUMP_DAYS = 3 * 365;

/** Plant types beavers eat, favourites first. */
const FOODS = PLANT_TYPES.map((_, k) => k)
  .filter((k) => PLANT_TYPES[k].beaverFood > 0)
  .sort((a, b) => PLANT_TYPES[b].beaverFood - PLANT_TYPES[a].beaverFood);

/** A tree a beaver felled: its type, where it stood (cells), its size (kg) and the way it fell (radians). */
export interface Felling {
  type: number;
  /** The spot's lattice block (see stands.ts). */
  sx: number;
  sy: number;
  x: number;
  y: number;
  kg: number;
  angle: number;
}

/** A stump left by a felled tree, and the trunk lying beside it (cells along `angle`). */
export interface Stump {
  type: number;
  sx: number;
  sy: number;
  x: number;
  y: number;
  kg: number;
  angle: number;
  /** Cells the trunk lies across, or [] if it fell off the map. */
  trunk: number[];
  age: number;
}

/** A beaver family: its lodge in the pond, its size, and how it is faring. */
export interface Colony {
  /** Open water the family lives on (the pond is found from here). */
  pond: number;
  /** Cell of the lodge mound, beside it. */
  lodge: number;
  size: number;
  /** Days of hunger or a dried-up pond. */
  hardship: number;
  /** Days since arrival. */
  age: number;
  /** Building wood cut but not yet placed (m³ of pile). */
  wood: number;
  /** Branches and bark from felled trees not yet eaten or built with (kg). */
  stock: number;
  /**
   * The dam: a line of cells, end to end, from where the creek ran out of the pond. Empty until
   * the family starts building.
   */
  dam: number[];
  /** Ground at each dam cell before building began (m): the dam rises at most MAX_DAM above it. */
  damBase: number[];
  /** Unit steps across the flow (the way the dam runs) and downstream, where the pond runs out. */
  damAxis: [number, number];
  damFlow: [number, number];
  /** Whether the dam still needs work (so they cut extra wood). */
  leaking: boolean;
  /** Days of building saved up since their last night's work (they build in one session a night). */
  night: number;
}

/**
 * Beavers. A family moves in where water deep enough for a lodge has lasted a month with
 * willows, cottonwoods or shrubs within reach. It cuts woody plants nearest the pond first,
 * eats some, and builds the rest into a dam at the pond's lowest spill points, sealing it with
 * mud dug from the pond floor, so the pond rises and spreads and the dam extends along the rim.
 * When food runs out or the water goes, the family leaves and its dam slowly rots.
 */
export class Beavers {
  readonly colonies: Colony[] = [];
  /** Most colonies at once: real densities are about one per kilometre of stream, so a short reach holds one. */
  maxColonies = MAX_COLONIES;
  /** Where a map lets beavers settle and build (1), if it limits them; null: anywhere. */
  range: Uint8Array | null = null;
  readonly stumps: Stump[] = [];
  /** Trees felled since the last call to `takeFellings`. */
  private fellings: Felling[] = [];
  /** Messages for the player since the last call to `takeEvents`. */
  private events: string[] = [];
  /** How long each cell has stayed under POND_DEPTH of water (s). */
  private readonly wetTime: Float32Array;
  private readonly food: Float32Array;
  private readonly scratch: Float32Array;
  /** Cell offsets within forage range, nearest first. */
  private readonly ring: Array<[number, number]>;
  private readonly inPond: Uint8Array;
  /** Marks the dam being built on, so water over its crest counts as leaving the pond. */
  private readonly isDam: Uint8Array;
  private searchClock = 0;
  /** Which day's dusk the clock last passed. */
  private lastDusk = NaN;
  /** The simulation clock (s), as of the last step. */
  private now = 0;
  /** When each cell was last built on (simulation clock, s): -Infinity if never. */
  readonly builtAt: Float64Array;

  constructor(
    private readonly world: World,
    private readonly vegetation: Vegetation,
    private readonly rand: () => number = Math.random,
  ) {
    const n = world.cells;
    this.wetTime = new Float32Array(n);
    this.food = new Float32Array(n);
    this.scratch = new Float32Array(n);
    this.inPond = new Uint8Array(n);
    this.isDam = new Uint8Array(n);
    this.builtAt = new Float64Array(n).fill(-Infinity);
    const ring: Array<[number, number]> = [];
    for (let dy = -FORAGE_RADIUS; dy <= FORAGE_RADIUS; dy++) {
      for (let dx = -FORAGE_RADIUS; dx <= FORAGE_RADIUS; dx++) if (dx * dx + dy * dy <= FORAGE_RADIUS ** 2) ring.push([dx, dy]);
    }
    ring.sort((a, b) => a[0] ** 2 + a[1] ** 2 - (b[0] ** 2 + b[1] ** 2));
    this.ring = ring;
  }

  /** Messages about arrivals and departures since the last call. */
  takeEvents(): string[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** Trees felled since the last call (for the view to topple). */
  takeFellings(): Felling[] {
    const f = this.fellings;
    this.fellings = [];
    return f;
  }

  /** How fresh the beavers' work on cell i is at time `now` (s): 1 for the first day, fading to 0. */
  freshness(i: number, now: number): number {
    const age = (now - this.builtAt[i]) / DAY;
    return age < 1 ? 1 : Math.max(0, 1 - (age - 1) / (FRESH_DAYS - 1));
  }

  /** Total beavers on the map. */
  get population(): number {
    return this.colonies.reduce((a, c) => a + c.size, 0);
  }

  /**
   * Advance `dt` seconds. `now` is the simulation clock (s from midnight on day 0): the families'
   * night's building happens as it passes dusk. Without it, every step is taken as a whole night.
   */
  step(dt: number, epoch: number, now?: number): void {
    const w = this.world;
    const dusk = now === undefined ? NaN : Math.floor((now - DUSK) / DAY);
    const atDusk = now === undefined || dusk !== this.lastDusk;
    this.lastDusk = dusk;
    this.now = now ?? this.now + dt;
    for (let i = 0; i < w.cells; i++) this.wetTime[i] = w.surfaceDepth(i) >= POND_DEPTH ? this.wetTime[i] + dt : 0;
    const days = dt / DAY;
    for (let k = this.stumps.length - 1; k >= 0; k--) {
      this.stumps[k].age += days;
      if (this.stumps[k].age > STUMP_DAYS) this.stumps.splice(k, 1);
    }
    for (let k = this.colonies.length - 1; k >= 0; k--) {
      const c = this.colonies[k];
      this.live(c, days, epoch, atDusk);
      if (c.hardship > HARDSHIP_LIMIT) {
        this.colonies.splice(k, 1);
        this.events.push("🦫 The beavers have moved on. Their dam will slowly rot unless you tend it.");
      }
    }
    this.searchClock += dt;
    if (this.searchClock >= DAY) {
      const searched = this.searchClock / DAY;
      this.searchClock = 0;
      if (this.colonies.length < this.maxColonies && this.rand() < 1 - (1 - ARRIVAL_PER_DAY) ** searched) this.settle();
    }
  }

  /** Woody food per cell (weighted by how much beavers like it), summed over forage range. */
  private mapFood(): void {
    const w = this.world;
    const veg = this.vegetation;
    const area = w.params.dx * w.params.dx;
    this.food.fill(0);
    for (const k of FOODS) {
      const like = 2 * PLANT_TYPES[k].beaverFood;
      const b = veg.biomass[k];
      for (let i = 0; i < w.cells; i++) this.food[i] += like * b[i] * area;
    }
    // A box of side 2r+1 holds roughly 1.27× the disc of radius r; close enough for a threshold.
    boxBlur(this.food, this.scratch, w.width, w.height, FORAGE_RADIUS);
    const box = (2 * FORAGE_RADIUS + 1) ** 2;
    for (let i = 0; i < w.cells; i++) this.food[i] *= box / 1.27;
  }

  /** Look for permanent water deep enough for a lodge, with food, away from other families. */
  private settle(): void {
    const w = this.world;
    let best = -1;
    let bestScore = 0;
    let mapped = false;
    for (let i = 0; i < w.cells; i++) {
      if (this.wetTime[i] < PERMANENT || w.surfaceDepth(i) < LODGE_DEPTH || !this.buildable(i)) continue;
      if (!mapped) {
        this.mapFood();
        mapped = true;
      }
      if (this.food[i] < FOOD_TO_SETTLE) continue;
      const x = i % w.width;
      const y = (i - x) / w.width;
      if (this.colonies.some((c) => Math.hypot((c.pond % w.width) - x, Math.floor(c.pond / w.width) - y) < TERRITORY)) continue;
      // Beavers spread up a valley from below, so the ponds nearest the outlet fill first.
      const score = this.food[i] * w.surfaceDepth(i) * this.downstream(x, y);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) return;
    const { lodge, pond } = this.buildLodge(best);
    this.colonies.push({ pond, lodge, size: 2 + Math.floor(this.rand() * 3), hardship: 0, age: 0, wood: 0, stock: 0, dam: [], damBase: [], damAxis: [1, 0], damFlow: [0, 1], leaking: true, night: 0 });
    this.events.push("🦫 A family of beavers has moved into your pond! They'll cut willows and build their own dam.");
  }

  /**
   * Beavers may build on cell i: within the map's range for them, away from the map's edge and
   * from where its river flows in.
   */
  private buildable(i: number): boolean {
    const w = this.world;
    const W = w.width;
    const x = i % W;
    const y = (i - x) / W;
    if (this.range && !this.range[i]) return false;
    if (x < EDGE_MARGIN || y < EDGE_MARGIN || x >= W - EDGE_MARGIN || y >= w.height - EDGE_MARGIN) return false;
    const o = w.openEdges;
    const k = OUTLET_KEEPOUT;
    if ((o.north && y < k) || (o.south && y >= w.height - k) || (o.west && x < k) || (o.east && x >= W - k)) return false;
    for (const s of w.sources) if (s.inlet && (s.x - x) ** 2 + (s.y - y) ** 2 < INLET_KEEPOUT * INLET_KEEPOUT) return false;
    return true;
  }

  /**
   * How far down the valley cell (x, y) lies, as a weight on a site: from about 0.06 by the inlet
   * to 1 at the outlet (1 on a map without both).
   */
  private downstream(x: number, y: number): number {
    const w = this.world;
    const o = w.openEdges;
    let out = Infinity;
    if (o.north) out = Math.min(out, y);
    if (o.south) out = Math.min(out, w.height - 1 - y);
    if (o.west) out = Math.min(out, x);
    if (o.east) out = Math.min(out, w.width - 1 - x);
    let into = Infinity;
    for (const s of w.sources) if (s.inlet) into = Math.min(into, Math.hypot(s.x - x, s.y - y));
    if (!Number.isFinite(out) || !Number.isFinite(into)) return 1;
    return (0.25 + (0.75 * into) / Math.max(1e-9, into + out)) ** 2;
  }

  /**
   * The lodge: a dome of branches a few metres across, standing well clear of the water, beside
   * the open water at `pond`. Returns its centre cell, and the deepest open water left beside it.
   */
  private buildLodge(pond: number): { lodge: number; pond: number } {
    const w = this.world;
    const W = w.width;
    const x = pond % W;
    const y = (pond - x) / W;
    const level = w.waterLevel(pond);
    const water = this.pondAround(pond, level);
    let displaced = 0;
    // On the bank, its near side in the water: the nearest dry cell beside the pond (a lodge in
    // mid-channel would dam a creek by itself).
    let centre = pond;
    let nearest = Infinity;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const cx = x + dx;
        const cy = y + dy;
        if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= w.height - 1) continue;
        const c = cy * W + cx;
        if (!this.buildable(c)) continue;
        // A bank: ground above the water (not the channel running out of the pond), and the whole
        // mound on it: it may reach into the pond, but not over the low ground the water runs out by.
        if (this.inPond[c] || w.ground(c) <= level || this.pondNext(c) < 0) continue;
        let outlet = false;
        for (let ky = -1; ky <= 1; ky++) for (let kx = -1; kx <= 1; kx++) if (!this.inPond[c + ky * W + kx] && w.ground(c + ky * W + kx) < level + 0.05) outlet = true;
        if (outlet) continue;
        if (dx * dx + dy * dy < nearest) {
          nearest = dx * dx + dy * dy;
          centre = c;
        }
      }
    }
    for (const i of water) this.inPond[i] = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const i = centre + dy * W + dx;
        const top = level + (dx === 0 && dy === 0 ? LODGE_HEIGHT : LODGE_HEIGHT / 2);
        const add = top - w.ground(i);
        if (add <= 0) continue;
        addLoose(w, i, add, true);
        // Water the mound displaces (more than its voids hold) spreads over the open pond.
        const excess = w.water[i] - w.rock[i] * w.porosity(i);
        if (excess > 0) {
          w.water[i] -= excess;
          displaced += excess;
        }
      }
    }
    const open = water.filter((i) => w.rock[i] === 0);
    for (const i of open) w.water[i] += displaced / open.length;
    let deepest = pond;
    for (const i of open) if (w.surfaceDepth(i) > w.surfaceDepth(deepest) || w.rock[deepest] > 0) deepest = i;
    return { lodge: centre, pond: deepest };
  }

  private live(c: Colony, days: number, epoch: number, atDusk: boolean): void {
    const w = this.world;
    c.age += days;
    if (c.age > 365 && c.size < 8 && c.hardship === 0 && this.rand() < days / 365) c.size++; // kits
    const food = c.size * CUT_PER_BEAVER * days;
    const cut = this.forage(c, food);
    const hungry = cut < food * 0.5;
    // Floods silt the pond up and the family digs it out: home is wherever its water is deepest now.
    c.pond = this.deepestNear(c);
    const dry = w.surfaceDepth(c.pond) < 0.15;
    c.hardship = hungry || dry ? c.hardship + days : Math.max(0, c.hardship - days);
    c.wood += (cut * BUILT) / BRANCH_BULK;
    // They build at night, a night's work at a time (from dusk), so the dam grows in steps you can
    // see. While the dam is unfinished, they cut extra branches for it: half of the night's work.
    c.night += days;
    const shortfall = (c.size * BUILD_PER_BEAVER * Math.min(1, c.night)) / 2 - c.wood;
    if (shortfall > 0 && c.leaking) c.wood += this.forage(c, shortfall * BRANCH_BULK) / BRANCH_BULK;
    if (!atDusk) return;
    if (!dry) this.build(c, Math.min(c.wood * 2, c.size * BUILD_PER_BEAVER * c.night), epoch);
    c.night = 0;
  }

  /**
   * Get `need` kg of woody plants, nearest the lodge first and favourites first: from the stock
   * of felled trees, then by stripping willows, shrubs and saplings, or felling a tree (whose
   * branches last a while). Returns what was got.
   */
  private forage(c: Colony, need: number): number {
    const w = this.world;
    const veg = this.vegetation;
    const area = w.params.dx * w.params.dx;
    const x0 = c.pond % w.width;
    const y0 = (c.pond - x0) / w.width;
    let cut = Math.min(c.stock, need);
    c.stock -= cut;
    for (const [dx, dy] of this.ring) {
      if (cut >= need) break;
      const x = x0 + dx;
      const y = y0 + dy;
      if (x < 0 || y < 0 || x >= w.width || y >= w.height) continue;
      const i = y * w.width + x;
      for (const k of FOODS) {
        const b = veg.biomass[k];
        const have = b[i] * area;
        if (have < 0.5) continue;
        const stems = veg.stems[k];
        if (TREES.includes(k) && b[i] / stems[i] >= FELL_MIN) {
          cut += this.fell(c, i, k);
        } else {
          // Strip about half of what stands, as much as is still wanted.
          const take = Math.min(have * 0.5, need - cut);
          stems[i] *= 1 - take / have;
          b[i] -= take / area;
          veg.litter[i] += ((1 - EATEN - BUILT) * take) / area;
          cut += take;
        }
        if (cut >= need) break;
      }
    }
    if (cut > need) {
      c.stock += cut - need;
      cut = need;
    }
    return cut;
  }

  /**
   * Fell the tree of type k standing at cell i, if one stands there (see stands.ts): it topples
   * toward the pond, its trunk left lying where it fell. Returns the branches and bark the family
   * gets (kg).
   */
  private fell(c: Colony, i: number, k: number): number {
    const w = this.world;
    const veg = this.vegetation;
    const spot = spotOfCell(w, i, TREE_SALT);
    if (!spot || TREES[occupant(w, spot.rank, TREES.map((t) => veg.stems[t][i]))] !== k) return 0;
    const size = veg.biomass[k][i] / veg.stems[k][i];
    const kg = veg.fellTree(i, k);
    if (kg <= 0) return 0;
    const px = c.pond % w.width;
    const py = (c.pond - px) / w.width;
    const angle = Math.atan2(py - spot.y, px - spot.x);
    this.fellings.push({ type: k, sx: spot.sx, sy: spot.sy, x: spot.x, y: spot.y, kg: size, angle });
    // The trunk lies along the line it fell, reaching into the water if the pond is close.
    const length = Math.max(1, Math.round(treeHeight(size) / w.params.dx));
    const cells: number[] = [];
    for (let s = 1; s <= length; s++) {
      const x = Math.round(spot.x + Math.cos(angle) * s);
      const y = Math.round(spot.y + Math.sin(angle) * s);
      if (x < 0 || y < 0 || x >= w.width || y >= w.height) break;
      const j = y * w.width + x;
      if (cells[cells.length - 1] !== j) cells.push(j);
    }
    this.stumps.push({ type: k, sx: spot.sx, sy: spot.sy, x: spot.x, y: spot.y, kg: size, angle, trunk: cells, age: 0 });
    const area = w.params.dx * w.params.dx;
    for (const j of cells) addLoose(w, j, (kg * TRUNK) / LOG_BULK / cells.length / area, true);
    if (cells.length === 0) veg.litter[i] += (kg * TRUNK) / area;
    return kg * (1 - TRUNK);
  }

  /**
   * Build where the water gets away. The dam starts in the creek bed where the pond runs out, and
   * each day's work goes on its lowest stretch first — the one the water is going over — so the
   * creek bed is raised before the banks. Only when the pond spills round the dam's ends do they
   * carry it on, a cell a day at each end, along whichever way keeps closest to the level of the
   * ground they're on, so the dam bends with the contours instead of running dead straight.
   * Branches come from the family's cut wood, mud from the pond floor.
   */
  private build(c: Colony, volume: number, epoch: number): void {
    const w = this.world;
    const level = w.waterLevel(c.pond);
    // The dam is not part of the pond (water over its crest is leaving it, and mud isn't dug there).
    for (const j of c.dam) this.isDam[j] = 1;
    const pond = this.pondAround(c.pond, level);
    for (const j of c.dam) this.isDam[j] = 0;
    const crest = level + FREEBOARD;
    if (c.dam.length === 0) this.siteDam(c, pond, level);
    if (c.dam.length === 0) return this.unmark(pond);
    // One crest for the whole dam: a little above the water, at most MAX_DAM above its lowest footing.
    const top = Math.min(crest, Math.min(...c.damBase) + MAX_DAM);
    // Water escaping past the dam is getting round it: they carry on the end nearer each escape,
    // or, where that end can't go on (tied into a bank short of the escape), plug the gap itself.
    // (Over a spill the water beyond is barely lower: ponds fill right to their spill height.)
    const onDam = new Set(c.dam);
    const escapes = this.rim(pond, top).filter((j) => !onDam.has(j) && w.ground(j) <= level + 0.005 && this.lowestOutside(j) < level - 0.002);
    const W = w.width;
    const dist = (a: number, b: number) => Math.hypot((a % W) - (b % W), Math.floor(a / W) - Math.floor(b / W));
    const first = c.dam[0];
    const last = c.dam[c.dam.length - 1];
    const sides = new Set(escapes.map((j) => (dist(j, first) <= dist(j, last) ? -1 : 1) as -1 | 1));
    for (const side of sides) this.extendDam(c, side, top);
    const round = escapes.length > 0;
    let work = c.dam.filter((j) => w.ground(j) < top - 0.01);
    // Once the dam stands at its crest, the pond still spills (or will, when it next fills) over
    // the lowest point of its bank below that crest, somewhere the dam's ends couldn't reach: a
    // lip in the bank, or a gap where the pond wraps round behind one. They build it up, one a
    // night, so the pond rises and the dam's crest with it. (Only near the dam: they don't work
    // on the far shore of a big pond.) (Not while the dam is short of a flood's crest, nor in a pond
    // that's only a puddle of level water mid-flood: the water round it isn't a spill.)
    if (work.length === 0 && pond.length >= PLUG_POND) {
      const near = (j: number) => c.dam.some((d) => dist(d, j) <= PLUG_REACH);
      const spills = this.rim(pond, top).filter((j) => !onDam.has(j) && near(j) && this.buildable(j) && this.lowestOutside(j) < w.ground(j) - 0.01);
      const plug = spills.reduce((a, j) => (a < 0 || w.ground(j) < w.ground(a) ? j : a), -1);
      if (plug >= 0) work = [plug];
    }
    c.leaking = work.length > 0 || round;
    if (volume > 0 && work.length > 0) {
      // Lowest first: find the height `h` that this much work brings the low stretch up to.
      const need = (h: number) => work.reduce((a, j) => a + Math.max(0, h - w.ground(j)), 0);
      let lo = Math.min(...work.map((j) => w.ground(j)));
      let hi = top;
      if (need(hi) <= volume) lo = hi;
      for (let k = 0; k < 30 && hi - lo > 1e-4; k++) {
        const mid = (lo + hi) / 2;
        if (need(mid) > volume) hi = mid;
        else lo = mid;
      }
      for (const j of work) {
        const add = Math.max(0, lo - w.ground(j));
        if (add <= 0) continue;
        this.builtAt[j] = this.now;
        // The water standing here is pushed back into the pond (the dry clock spreads it there).
        const into = this.pondNext(j);
        const standing = w.surfaceDepth(j);
        if (into >= 0 && standing > 0) {
          w.water[j] -= standing;
          w.water[into] += standing;
        }
        // Half branches (woven into the dam), half mud packed into them.
        const branches = Math.min(add / 2, c.wood);
        c.wood -= branches;
        if (branches > 0) addLoose(w, j, branches, true);
        this.mud(pond, j, add - branches, epoch);
      }
    }
    this.unmark(pond);
  }

  /**
   * Start the dam where the pond runs out: the lowest rim cell its water escapes over (or, for a
   * still pond, the lowest point of its rim, where it will spill first). It will run across the
   * direction the water leaves in. Marks must be set.
   */
  private siteDam(c: Colony, pond: number[], level: number): void {
    const w = this.world;
    const rim = this.rim(pond, level + FREEBOARD).filter((j) => this.buildable(j));
    const lowest = (cells: number[]) => cells.reduce((a, j) => (a < 0 || w.ground(j) < w.ground(a) ? j : a), -1);
    const out = lowest(rim.filter((j) => this.lowestOutside(j) < level - 0.01));
    const start = out >= 0 ? out : lowest(rim);
    if (start < 0) return;
    // The way the water runs: from the pond cells beside the outlet (their middle) toward the
    // lower water beside it outside the pond (their middle, weighted by how far each drops).
    const W = w.width;
    const banks = this.around(start).filter((k) => this.inPond[k] === 1);
    if (banks.length === 0) return;
    const px = banks.reduce((a, k) => a + (k % W), 0) / banks.length;
    const py = banks.reduce((a, k) => a + Math.floor(k / W), 0) / banks.length;
    let tx = 0;
    let ty = 0;
    let weight = 0;
    for (const k of this.around(start)) {
      const drop = this.inPond[k] ? 0 : w.waterLevel(start) - w.waterLevel(k);
      if (drop <= 0) continue;
      tx += (k % W) * drop;
      ty += Math.floor(k / W) * drop;
      weight += drop;
    }
    // Nothing lower yet (a still pond): away from the pond, through the outlet.
    const dx = weight > 0 ? tx / weight - px : (start % W) - px;
    const dy = weight > 0 ? ty / weight - py : Math.floor(start / W) - py;
    // To the nearest of the 8 directions (a dam runs square across it, diagonally if need be).
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const fx = Math.round(Math.cos(angle));
    const fy = Math.round(Math.sin(angle));
    c.damFlow = [fx, fy];
    c.damAxis = [-fy, fx];
    c.dam = [start];
    c.damBase = [w.ground(start)];
  }

  /**
   * Carry the dam on at one end (side -1: its first cell, +1: its last): straight on across the
   * flow, or a step up- or downstream, whichever ground is nearest the end's own footing (straight
   * on when it's close), so the dam bends with the ground. Where the pond wraps round the end it
   * goes on out into the water, but never up into the pond. A
   * diagonal step takes the cell between too: water gets through a dam's diagonal gaps. An end
   * stops once the ground straight on is as high as the crest. Marks must be set.
   */
  private extendDam(c: Colony, side: -1 | 1, top: number): boolean {
    const w = this.world;
    const W = w.width;
    const k = side < 0 ? 0 : c.dam.length - 1;
    const end = c.dam[k];
    const base = c.damBase[k];
    // Never far below the highest footing near this end: an end climbs the valley side, and doesn't
    // wander off down the valley.
    const recent = side < 0 ? c.damBase.slice(0, 10) : c.damBase.slice(-10);
    const floor = Math.max(...recent) - 0.1;
    const ex = end % W;
    const ey = Math.floor(end / W);
    const ax = c.damAxis[0] * side;
    const ay = c.damAxis[1] * side;
    const [fx, fy] = c.damFlow;
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= w.height ? -1 : y * W + x);
    // Out into the pond straight across or a step downstream (where it wraps round the end), never
    // up into it; on dry ground, never far downhill.
    const open = (j: number, s: number) => {
      if (j < 0 || c.dam.includes(j) || w.ground(j) >= top || !this.buildable(j)) return false;
      return this.inPond[j] ? s >= 0 : w.ground(j) >= floor;
    };
    // Ground as high as the crest straight on: this end is tied into the bank, done.
    const ahead = at(ex + ax, ey + ay);
    if (ahead < 0 || w.ground(ahead) >= top || !this.buildable(ahead)) return false;
    let best = -1;
    let bestScore = Infinity;
    // Straight on, and the two directions 45 degrees either side (s = 1: the downstream one).
    const k8 = DIRS.findIndex(([x, y]) => x === ax && y === ay);
    const turn = (d: number) => DIRS[(k8 + d + 8) % 8];
    const down = turn(1)[0] * fx + turn(1)[1] * fy > 0 ? 1 : -1;
    for (const s of [0, 1, -1]) {
      const [dx, dy] = turn(s * down);
      const j = at(ex + dx, ey + dy);
      if (!open(j, s)) continue;
      const score = Math.abs(w.ground(j) - base) + BEND_COST * Math.abs(s);
      if (score < bestScore) {
        best = j;
        bestScore = score;
      }
    }
    if (best < 0) return false;
    const add = (j: number) => {
      if (side < 0) {
        c.dam.unshift(j);
        c.damBase.unshift(w.ground(j));
      } else {
        c.dam.push(j);
        c.damBase.push(w.ground(j));
      }
    };
    // A diagonal step takes the cell between too (either corner; the one that can be built on).
    const bx = (best % W) - ex;
    const by = Math.floor(best / W) - ey;
    if (bx !== 0 && by !== 0) {
      const a = at(ex + bx, ey);
      const b = at(ex, ey + by);
      const between = open(a, 0) ? a : b;
      if (between >= 0 && !c.dam.includes(between)) add(between);
    }
    add(best);
    return true;
  }

  /** The deepest open water (not the dam or a rock pile) within LODGE_REACH cells of the lodge. */
  private deepestNear(c: Colony): number {
    const w = this.world;
    const W = w.width;
    const lx = c.lodge % W;
    const ly = Math.floor(c.lodge / W);
    let best = c.pond;
    let bestDepth = w.rock[best] > 0 || c.dam.includes(best) ? -1 : w.surfaceDepth(best);
    for (let y = Math.max(0, ly - LODGE_REACH); y <= Math.min(w.height - 1, ly + LODGE_REACH); y++) {
      for (let x = Math.max(0, lx - LODGE_REACH); x <= Math.min(W - 1, lx + LODGE_REACH); x++) {
        const i = y * W + x;
        if (w.rock[i] > 0 || w.surfaceDepth(i) <= bestDepth || c.dam.includes(i)) continue;
        best = i;
        bestDepth = w.surfaceDepth(i);
      }
    }
    return best;
  }

  /** Cells around the pond (8-way) with ground below `top`. Marks must be set. */
  private rim(pond: number[], top: number): number[] {
    const w = this.world;
    const out: number[] = [];
    for (const i of pond) {
      for (const j of this.around(i)) {
        if (this.inPond[j] || w.ground(j) >= top) continue;
        this.inPond[j] = 2;
        out.push(j);
      }
    }
    for (const j of out) this.inPond[j] = 0;
    return out;
  }

  /** The 8 cells around cell i (fewer at the map's edge); water runs diagonally too. */
  private around(i: number): number[] {
    const w = this.world;
    const W = w.width;
    const x = i % W;
    const y = (i - x) / W;
    const out: number[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < w.height) out.push(ny * W + nx);
      }
    }
    return out;
  }

  /** The lowest water surface around cell j outside the marked pond (Infinity if none). */
  private lowestOutside(j: number): number {
    let low = Infinity;
    for (const k of this.around(j)) if (!this.inPond[k]) low = Math.min(low, this.world.waterLevel(k));
    return low;
  }

  private unmark(pond: number[]): void {
    for (const i of pond) this.inPond[i] = 0;
  }

  /** A marked pond cell beside cell j, or -1. */
  private pondNext(j: number): number {
    const w = this.world;
    const W = w.width;
    const x = j % W;
    if (x > 0 && this.inPond[j - 1] === 1) return j - 1;
    if (x < W - 1 && this.inPond[j + 1] === 1) return j + 1;
    if (j >= W && this.inPond[j - W] === 1) return j - W;
    if (j + W < w.cells && this.inPond[j + W] === 1) return j + W;
    return -1;
  }

  /**
   * Dig `amount` (m) of mud from the pond floor beside dam cell j (or, once that's a metre deep,
   * the pond's shallowest part) and pack it into the dam (voids first). This deepens the pond.
   */
  private mud(pond: number[], j: number, amount: number, epoch: number): void {
    const w = this.world;
    if (amount <= 0 || pond.length === 0) return;
    const depth = (i: number) => w.waterLevel(i) - w.ground(i);
    let from = this.pondNext(j);
    if (from < 0 || depth(from) > 1) from = pond.reduce((a, i) => (depth(i) < depth(a) ? i : a));
    const dug = new Float64Array(G);
    const got = w.soil.remove(from, amount, dug);
    if (got <= 0) return;
    const room = w.rock[j] * w.porosity(j) - w.rockFillTotal(j);
    const into = Math.min(1, Math.max(0, room) / got);
    for (let k = 0; k < G; k++) w.rockFill[j * G + k] += dug[k] * into;
    if (into < 1) w.soil.deposit(j, dug, epoch, 1 - into);
  }

  /** Cells of the pond holding the lodge: connected water at the same level. */
  private pondAround(start: number, level: number): number[] {
    const w = this.world;
    const W = w.width;
    const out: number[] = [];
    const stack = [start];
    this.inPond[start] = 1;
    while (stack.length > 0 && out.length < MAX_POND) {
      const i = stack.pop()!;
      out.push(i);
      const x = i % W;
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (j < 0 || j >= w.cells || this.inPond[j]) continue;
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === W - 1)) continue;
        if (this.isDam[j] || w.surfaceDepth(j) < 0.02 || Math.abs(w.waterLevel(j) - level) > 0.05) continue;
        this.inPond[j] = 1;
        stack.push(j);
      }
    }
    // Clear marks on anything queued but not visited.
    for (const i of stack) this.inPond[i] = 0;
    for (const i of out) this.inPond[i] = 1;
    return out;
  }
}
