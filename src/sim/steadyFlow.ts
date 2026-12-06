import type { World } from "./world";

/** Level differences below this count as flat (m). */
const EPS = 1e-4;
/** Longest path one source's water is followed for (cells). */
const MAX_STEPS = 20000;
/** Largest pond one fill grows (cells). */
const MAX_POND = 20000;
/** Widest a reach's cross-section is searched on each side (cells), and its deepest flow (m). */
const MAX_HALF_WIDTH = 40;
const MAX_NORMAL_DEPTH = 2;
/** Most cells the drain handles in one pass, per cell of the map (each is usually one or two). */
const MAX_DRAIN_POPS = 50;
/** Flattest slope a reach is given credit for (a flat bed still drains its own head). */
const MIN_SLOPE = 1e-3;
/** Standing water within this of a hollow's level counts as the same pond (m). */
const POND_FLAT = 1e-3;
const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/** Totals for steady routing (m³), cumulative. */
export interface SteadyBudget {
  /** Volume poured in by steady sources (springs, base flow at inlets). */
  routed: number;
  /** Volume that ran off an open edge. */
  outflow: number;
  /** Drain passes stopped at their work limit (a bug if ever above zero). */
  cutShort: number;
}

/**
 * Steady flow for the dry clock, where the hydraulic solver doesn't run. Each step, every
 * steady source's volume is poured downhill: down a reach it wets the channel to the normal
 * depth of its discharge; where it can't go lower it fills the hollow up to its lowest spill
 * point (a priority flood) and carries on from there, or runs off an open edge. Day to day the
 * hydrology soaks and evaporates what stands, and the next pour tops it back up: a spring keeps
 * its pond and its run, a creek keeps flowing, without simulating every second of it.
 */
export class SteadyRouter {
  readonly budget: SteadyBudget = { routed: 0, outflow: 0, cutShort: 0 };
  private readonly mark: Uint8Array;
  private readonly heap = new LevelHeap();
  private readonly drainHeap = new LevelHeap();
  /** Cells waiting in the drain's queue (separate from `mark`: pours inside the drain use that). */
  private readonly queued: Uint8Array;
  private readonly section: number[] = [];
  private readonly sectionLeft: number[] = [];
  /** Scratch marks for gathering a pond's cells (`mark` and `queued` are in use then). */
  private readonly inPond: Uint8Array;
  /** Mineral share of the water being poured now (see World.solute). */
  private share = 1;
  /** In the drain: the mineral water travelling with each cell's `loose` water (m). */
  private looseSolute: Float32Array;
  /** In the drain: where water reaching a pond already filled to its spill point runs on (-1: none). */
  private readonly spillTo: Int32Array;

  constructor(private readonly world: World) {
    this.mark = new Uint8Array(world.cells);
    this.queued = new Uint8Array(world.cells);
    this.inPond = new Uint8Array(world.cells);
    this.spillTo = new Int32Array(world.cells).fill(-1);
    this.looseSolute = new Float32Array(world.cells);
  }

  /** Pour `dt` seconds' worth of every steady source. */
  route(dt: number): void {
    const w = this.world;
    const area = w.params.dx * w.params.dx;
    for (const s of w.sources) {
      if (s.rate <= 0 || s.x < 0 || s.y < 0 || s.x >= w.width || s.y >= w.height) continue;
      const volume = s.rate * dt;
      this.budget.routed += volume;
      this.share = 1; // creek and spring water
      this.pour(w.index(s.x, s.y), volume / area, s.rate);
    }
  }

  /**
   * Drain water that emerged in place over `dt` seconds (seepage, drizzle on soaked ground,
   * `loose`: m per cell, taken back off the surface) down to where it would run: cell by cell
   * from the highest water level down, each passing its share to its lowest neighbour. A hollow
   * fills, and what spills over carries on from its outlet in the same pass; what reaches an
   * open edge runs off the map. Going from the top down, a pond is filled once, with everything
   * that drains into it (seepage comes up all over a bog: filling a pond for every pit that
   * spills into it would flood it thousands of times a day).
   */
  drain(loose: Float32Array, _dt: number): void {
    const w = this.world;
    const area = w.params.dx * w.params.dx;
    const heap = this.drainHeap;
    const queued = this.queued;
    const spillTo = this.spillTo;
    const spilled: number[] = [];
    const sol = this.looseSolute;
    heap.clear();
    const send = (j: number, f: number, s: number) => {
      loose[j] += f;
      sol[j] += s;
      if (!queued[j]) {
        queued[j] = 1;
        heap.push(j, -w.waterLevel(j));
      }
    };
    for (let i = 0; i < w.cells; i++) {
      if (loose[i] <= 0) continue;
      // It runs off carrying the mineral water mixed into it.
      sol[i] = loose[i] * w.mineralShare(i);
      w.solute[i] = Math.max(0, w.solute[i] - sol[i]);
      w.water[i] -= loose[i];
      queued[i] = 1;
      heap.push(i, -w.waterLevel(i));
    }
    // However tangled the ponds, the pass ends: past this much work the water left waiting
    // stays where it stands, and the next day's pass carries on with it.
    let pops = 0;
    while (heap.size > 0) {
      const i = heap.pop();
      queued[i] = 0;
      if (++pops > MAX_DRAIN_POPS * w.cells) {
        for (const j of [i, ...heap.items()]) {
          w.addWater(j, loose[j], 0);
          w.solute[j] += sol[j];
          loose[j] = 0;
          sol[j] = 0;
          queued[j] = 0;
        }
        heap.clear();
        this.budget.cutShort++;
        break;
      }
      let f = loose[i];
      let s = sol[i];
      loose[i] = 0;
      sol[i] = 0;
      if (f <= 0) continue;
      if (this.offEdge(i)) {
        this.budget.outflow += f * area;
        continue;
      }
      // A pond this pass already filled to its spill point passes it straight on. (Seepage over
      // a big pond broken up by islands arrives patch by patch: each would flood it afresh.)
      const on = this.spillTarget(i);
      if (on >= 0) {
        send(on, f, s);
        continue;
      }
      const { next } = this.downhill(i);
      if (next >= 0) {
        send(next, f, s);
        continue;
      }
      // A hollow. In standing water, everything that reached the pond fills it together.
      if (w.surfaceDepth(i) > w.params.dryDepth) {
        const got = this.gatherPond(i, loose);
        f += got.water;
        s += got.solute;
      }
      this.share = Math.min(1, s / f);
      const out = this.fillAndSpill(i, f);
      if (out.outlet < 0) continue;
      this.markSpill(out.pond, out.outlet, spilled);
      if (out.left > 0) send(out.outlet, out.left, out.left * this.share);
    }
    for (const c of spilled) spillTo[c] = -1;
  }

  /**
   * A pond just filled to its spill point sends what reaches it on to `outlet`: its cells, and
   * the level ground and water beyond them it reached (the fill stops at the first outlet, often
   * before it has spread over all of a big flat pond).
   */
  private markSpill(pond: readonly number[], outlet: number, spilled: number[]): void {
    const w = this.world;
    const W = w.width;
    const spillTo = this.spillTo;
    const level = w.waterLevel(pond[0]);
    // Where the outlet itself passes water on: pointing those back here would loop.
    const onward = [outlet];
    // (An outlet into a full pond passes water on along its spill, not downhill.)
    const floor = this.spillTarget(outlet) >= 0 ? -Infinity : this.barrier(outlet) + EPS;
    for (let k = this.spillTarget(outlet); k >= 0 && onward.length < 64; k = this.spillTarget(k)) onward.push(k);
    const set = (c: number) => {
      if (spillTo[c] < 0) spilled.push(c);
      spillTo[c] = outlet;
    };
    const stack: number[] = [];
    for (const c of pond) {
      if (spillTo[c] === outlet || this.spillTarget(c) >= 0 || onward.includes(c)) continue;
      set(c);
      stack.push(c);
    }
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
        const j = ny * W + nx;
        // Above the outlet, too: water running down from the outlet could reach a cell lower
        // than it, and be sent straight back up.
        const b = this.barrier(j);
        if (spillTo[j] === outlet || this.spillTarget(j) >= 0 || onward.includes(j)) continue;
        if (b > level + POND_FLAT || b < Math.max(level - POND_FLAT, floor)) continue;
        set(j);
        stack.push(j);
      }
    }
  }

  /**
   * Take up the drain's water waiting anywhere in the level standing water around cell i
   * (taken off those cells): it fills the pond together with i's.
   */
  private gatherPond(start: number, loose: Float32Array): { water: number; solute: number } {
    const w = this.world;
    const W = w.width;
    const seen = this.inPond;
    const level = w.waterLevel(start);
    const stack = [start];
    const visited = [start];
    seen[start] = 1;
    let total = 0;
    let solute = 0;
    while (stack.length > 0) {
      const i = stack.pop()!;
      if (i !== start) {
        total += loose[i];
        solute += this.looseSolute[i];
        loose[i] = 0;
        this.looseSolute[i] = 0;
      }
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
        const j = ny * W + nx;
        if (seen[j] || w.surfaceDepth(j) <= w.params.dryDepth || Math.abs(w.waterLevel(j) - level) > POND_FLAT) continue;
        seen[j] = 1;
        visited.push(j);
        stack.push(j);
      }
    }
    for (const i of visited) seen[i] = 0;
    return { water: total, solute };
  }

  /** Follow `depth` (m of water over one cell) downhill from `start`, carrying discharge `q` (m³/s). */
  private pour(start: number, depth: number, q: number): void {
    const w = this.world;
    let cur = start;
    let left = depth;
    // The pond just spilled from: once the reach out of it is wet, it stands at that reach's level.
    let spilled: readonly number[] | null = null;
    for (let step = 0; step < MAX_STEPS && left > 1e-9; step++) {
      if (this.offEdge(cur)) {
        this.budget.outflow += left * w.params.dx * w.params.dx;
        return;
      }
      const { next, slope } = this.downhill(cur);
      if (next >= 0) {
        left = this.wetReach(cur, next, left, q, slope);
        // A pond passing a flow on stands above its lip by the depth that flow takes to run over
        // it, as the hydraulics will have it; filled only to the lip, a chain of ponds would be
        // handed to them short by that much over all its area, and the creek below them would
        // run dry while they topped it up.
        if (spilled) left = this.fill(spilled as number[], w.waterLevel(cur), left);
        spilled = null;
        cur = next;
        continue;
      }
      spilled = null;
      const out = this.fillAndSpill(cur, left);
      left = out.left;
      if (out.outlet < 0) return;
      spilled = out.pond;
      cur = out.outlet;
    }
  }

  /** The lowest neighbour by water level and the slope to it, or -1 if none is lower. */
  private downhill(i: number): { next: number; slope: number } {
    const w = this.world;
    const W = w.width;
    const x = i % W;
    const y = (i - x) / W;
    const here = w.waterLevel(i);
    let next = -1;
    let best = 0;
    for (const [dx, dy, dist] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
      const j = ny * W + nx;
      const s = (here - this.barrier(j)) / (dist * w.params.dx);
      if (s > EPS && s > best) {
        best = s;
        next = j;
      }
    }
    return { next, slope: best };
  }

  /**
   * Water a reach at cell i to the normal depth of discharge q on this slope: the level at which
   * the channel's cross-section (across the direction of flow, toward `next`) carries q by
   * Manning's law, 1 m strip by strip. A wide channel runs shallow; a narrow one deep.
   */
  private wetReach(i: number, next: number, left: number, q: number, slope: number): number {
    const w = this.world;
    const W = w.width;
    const x = i % W;
    const y = (i - x) / W;
    const nx = next % W;
    // Across the flow: perpendicular to the step toward `next`.
    const ax = -((next - nx) / W - y);
    const ay = nx - x;
    // The cross-section, outward from the thalweg on each side: [i, right..., left...].
    const right = this.section;
    const leftSide = this.sectionLeft;
    right.length = 0;
    leftSide.length = 0;
    const bed = w.ground(i);
    for (const [side, list] of [[1, right], [-1, leftSide]] as const) {
      for (let k = 1; k <= MAX_HALF_WIDTH; k++) {
        const sx = x + side * ax * k;
        const sy = y + side * ay * k;
        if (sx < 0 || sy < 0 || sx >= W || sy >= w.height) break;
        const j = sy * W + sx;
        // A bank rises from the bed; ground below it belongs to another reach (the flow gets there).
        const g = w.ground(j);
        if (g > bed + MAX_NORMAL_DEPTH || g < bed - EPS) break;
        list.push(j);
      }
    }
    // The bed's slope, not the water's: the water surface flattens where earlier pours pooled,
    // and a flat surface would call for ever deeper water.
    const run = Math.hypot(nx - x, (next - nx) / W - y) * w.params.dx;
    const bedSlope = (bed - w.ground(next)) / run;
    const root = Math.sqrt(Math.max(bedSlope, slope, MIN_SLOPE));
    const strip = (j: number, level: number) => {
      const d = level - w.ground(j);
      return (d ** (5 / 3) * root) / (w.params.manningSoil + w.plantRoughness[j]);
    };
    // Flow carried at `level`, out to the first bank on each side that stands above it.
    const carried = (level: number) => {
      let flow = level > bed ? strip(i, level) : 0;
      for (const list of [right, leftSide]) {
        for (const j of list) {
          if (w.ground(j) >= level) break;
          flow += strip(j, level);
        }
      }
      return flow;
    };
    let lo = bed;
    let hi = bed + MAX_NORMAL_DEPTH;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (carried(mid) > q) hi = mid;
      else lo = mid;
    }
    const level = hi;
    left = this.raiseTo(i, level, left);
    for (const list of [right, leftSide]) {
      for (const j of list) {
        if (left <= 0 || w.ground(j) >= level) break;
        left = this.raiseTo(j, level, left);
      }
    }
    return left;
  }

  /** Raise cell i's water toward `level`, spending at most `left`; returns what is left. */
  private raiseTo(i: number, level: number, left: number): number {
    const w = this.world;
    const add = Math.min(left, this.waterAt(i, level) - w.water[i]);
    if (add <= 0) return left;
    w.addWater(i, add, this.share);
    return left - add;
  }

  /** Water (m) cell i holds when its surface stands at `level` (rock voids fill first). */
  private waterAt(i: number, level: number): number {
    return waterAt(this.world, i, level);
  }

  /**
   * Fill the hollow around `start` with `left` (m over one cell): grow a pond from the lowest
   * cell outward (priority flood) until the water runs out or it reaches a spill point, where
   * water can run lower again. Returns what is left, that outlet cell (-1 if it all stays) and
   * the pond's cells.
   */
  private fillAndSpill(start: number, left: number): { left: number; outlet: number; pond: readonly number[] } {
    const w = this.world;
    const W = w.width;
    const mark = this.mark;
    const heap = this.heap;
    heap.clear();
    const pond = new Pond(w);
    pond.add(start);
    const cells = pond.cells;
    mark[start] = 1;
    let level = w.waterLevel(start);
    const queue = (i: number) => {
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
        const j = ny * W + nx;
        if (mark[j]) continue;
        mark[j] = 2;
        heap.push(j, this.barrier(j));
      }
    };
    queue(start);
    let outlet = -1;
    // Off once the pond takes in a spilling pond whose outlet runs back into this one.
    let shortcut = true;
    while (heap.size > 0 && cells.length < MAX_POND) {
      // Rim cells a pit took into the pond are stale.
      if (mark[heap.peek()] === 1) {
        heap.pop();
        continue;
      }
      const nextLevel = heap.peekLevel();
      if (nextLevel < level - EPS) {
        const j = heap.pop();
        if (this.spillsInto(j)) {
          // Lower, but what reaches it this pass runs straight back here: part of this pond.
          mark[j] = 1;
          pond.add(j);
          queue(j);
          continue;
        }
        // A pit just over the rim (a furrow, a ditch) fills to the pond's level and joins it:
        // treated as an outlet, its overflow would come straight back and flood the pond again
        // from scratch, once for every pit the water rises to.
        const pit = this.pitBelow(j, level, Math.max(16, cells.length));
        if (pit && pond.volumeTo(level) + pit.volume < left) {
          for (const k of pit.cells) {
            mark[k] = 1;
            pond.add(k);
          }
          for (const k of pit.cells) queue(k);
          continue;
        }
        outlet = j;
        break;
      }
      // Raising the pond to the next rim cell's level: enough water?
      const need = pond.volumeTo(nextLevel);
      if (need >= left) break;
      const j = heap.pop();
      if (shortcut && this.spillTarget(j) >= 0 && !this.spillsInto(j)) {
        // Risen into a pond the drain has already filled to its spill point: on through that.
        left = this.fill(cells, nextLevel, left);
        outlet = j;
        level = nextLevel;
        break;
      }
      if (this.spillTarget(j) >= 0) shortcut = false;
      mark[j] = 1;
      pond.add(j);
      if (this.offEdge(j)) {
        left = this.fill(cells, nextLevel, left);
        outlet = j;
        level = nextLevel;
        break;
      }
      level = nextLevel;
      queue(j);
    }
    if (outlet < 0 || this.offEdge(outlet)) {
      // Spend what there is on the pond, finding the level it reaches.
      if (outlet < 0) left = this.fillWith(pond, level, left);
    } else {
      left = this.fill(cells, level, left);
    }
    for (const i of cells) mark[i] = 0;
    for (const i of heap.items()) mark[i] = 0;
    if (outlet >= 0) mark[outlet] = 0;
    return { left, outlet, pond: cells };
  }

  /**
   * The cells below `level` that water spilling into cell j would fill (all of them closed in
   * by ground or water at `level` or higher, or the pond itself), and the water that takes; null
   * where the water runs on, off the map or further than `cap` cells (a real outlet).
   */
  private pitBelow(j: number, level: number, cap: number): { cells: number[]; volume: number } | null {
    const w = this.world;
    const W = w.width;
    const mark = this.mark;
    const seen = this.inPond;
    const cells = [j];
    seen[j] = 1;
    let volume = 0;
    let closed = true;
    for (let n = 0; n < cells.length; n++) {
      const i = cells[n];
      if (this.offEdge(i) || cells.length > cap) {
        closed = false;
        break;
      }
      volume += Math.max(0, this.waterAt(i, level) - w.water[i]);
      const x = i % W;
      const y = (i - x) / W;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
        const k = ny * W + nx;
        if (seen[k] || mark[k] === 1 || this.barrier(k) >= level - EPS) continue;
        seen[k] = 1;
        cells.push(k);
      }
    }
    for (const i of cells) seen[i] = 0;
    return closed ? { cells, volume } : null;
  }

  /**
   * Where water reaching cell i is passed straight on to (-1: route it as usual): the outlet of a
   * full pond the drain marked it part of. Only downhill, as water runs: the outlet lower than
   * the cell, or level with it where it is itself part of a full pond spilling lower still.
   * Ponds fill as the pass goes on, and a mark left pointing uphill could send water round in a
   * circle.
   */
  private spillTarget(i: number): number {
    const o = this.spillTo[i];
    if (o < 0) return -1;
    const here = this.barrier(i);
    const there = this.barrier(o);
    if (there < here - EPS) return o;
    const next = this.spillTo[o];
    return there <= here + EPS && next >= 0 && this.barrier(next) < there - EPS ? o : -1;
  }

  /**
   * Whether the spill chain from cell j (a full pond's cells point to its outlet, and that on to
   * where it spilled) leads back into the pond being filled: then the two are one pond.
   */
  private spillsInto(j: number): boolean {
    for (let hop = 0, k = this.spillTarget(j); k >= 0; hop++, k = this.spillTarget(k)) {
      if (this.mark[k] === 1 || hop > 64) return true;
    }
    return false;
  }

  /** Bring every pond cell up to `level`; returns `left` less what that took. */
  private fill(pond: number[], level: number, left: number): number {
    for (const i of pond) left = this.raiseTo(i, level, left);
    return left;
  }

  /** Spend all of `left` raising the pond evenly from `floor`, finding the level by bisection. */
  private fillWith(pond: Pond, floor: number, left: number): number {
    let lo = floor;
    let hi = floor + left + 1;
    while (pond.volumeTo(hi) < left) hi += left + 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (pond.volumeTo(mid) > left) hi = mid;
      else lo = mid;
    }
    return this.fill(pond.cells, lo, left);
  }

  /**
   * The level water must reach to flow into cell i: its water surface, or for a pile of rock or
   * a beaver dam, its crest. Day to day, what seeps through a dam is small next to what it holds
   * back (the hydraulics model the seepage when they run).
   */
  private barrier(i: number): number {
    const w = this.world;
    return w.rock[i] > 0 ? Math.max(w.waterLevel(i), w.ground(i)) : w.waterLevel(i);
  }

  /** Whether water at cell i runs off the map through an open edge. */
  private offEdge(i: number): boolean {
    const w = this.world;
    const x = i % w.width;
    const y = (i - x) / w.width;
    const open = w.openEdges;
    return (open.west && x === 0) || (open.east && x === w.width - 1) || (open.north && y === 0) || (open.south && y === w.height - 1);
  }
}

/**
 * A pond growing outward, keeping what it takes to raise it to a level cheap to find: over open
 * ground that is the level less each cell's water surface, summed as the cells join (a pond's
 * cells all stand at or below the level it is raised to). Rock voids fill unevenly: those cells
 * are summed one by one.
 */
class Pond {
  readonly cells: number[] = [];
  private readonly rocky: number[] = [];
  private open = 0;
  private openLevels = 0;

  constructor(private readonly world: World) {}

  add(i: number): void {
    this.cells.push(i);
    if (this.world.rock[i] > 0) this.rocky.push(i);
    else {
      this.open++;
      this.openLevels += this.world.waterLevel(i);
    }
  }

  /** Extra water (m, summed over cells) to bring every cell up to `level`. */
  volumeTo(level: number): number {
    const w = this.world;
    let v = Math.max(0, this.open * level - this.openLevels);
    for (const i of this.rocky) v += Math.max(0, waterAt(w, i, level) - w.water[i]);
    return v;
  }
}

/** Water (m) cell i holds when its surface stands at `level` (rock voids fill first). */
function waterAt(w: World, i: number, level: number): number {
  const base = w.soilTop(i);
  if (level <= base) return 0;
  const r = w.rock[i];
  if (r <= 0) return level - base;
  const phi = w.porosity(i);
  if (level <= base + r) return (level - base) * phi;
  return r * phi + (level - base - r);
}

/** Min-heap of cells keyed by water level. */
class LevelHeap {
  private cells: number[] = [];
  private levels: number[] = [];

  get size(): number {
    return this.cells.length;
  }

  clear(): void {
    this.cells.length = 0;
    this.levels.length = 0;
  }

  items(): readonly number[] {
    return this.cells;
  }

  peek(): number {
    return this.cells[0];
  }

  peekLevel(): number {
    return this.levels[0];
  }

  push(cell: number, level: number): void {
    const c = this.cells;
    const l = this.levels;
    let k = c.length;
    c.push(cell);
    l.push(level);
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (l[p] <= level) break;
      c[k] = c[p];
      l[k] = l[p];
      k = p;
    }
    c[k] = cell;
    l[k] = level;
  }

  pop(): number {
    const c = this.cells;
    const l = this.levels;
    const top = c[0];
    const lastC = c.pop()!;
    const lastL = l.pop()!;
    if (c.length > 0) {
      let k = 0;
      const n = c.length;
      for (;;) {
        const a = 2 * k + 1;
        if (a >= n) break;
        const b = a + 1;
        const m = b < n && l[b] < l[a] ? b : a;
        if (l[m] >= lastL) break;
        c[k] = c[m];
        l[k] = l[m];
        k = m;
      }
      c[k] = lastC;
      l[k] = lastL;
    }
    return top;
  }
}
