import type { World } from "./world";

/** Level differences below this count as flat (m). */
const EPS = 1e-4;
/** Longest path one source's water is followed for (cells). */
const MAX_STEPS = 20000;
/** Largest pond one fill grows (cells). */
const MAX_POND = 20000;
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
  readonly budget: SteadyBudget = { routed: 0, outflow: 0 };
  private readonly mark: Uint8Array;
  private readonly heap = new LevelHeap();

  constructor(private readonly world: World) {
    this.mark = new Uint8Array(world.cells);
  }

  /** Pour `dt` seconds' worth of every steady source. */
  route(dt: number): void {
    const w = this.world;
    const area = w.params.dx * w.params.dx;
    for (const s of w.sources) {
      if (s.rate <= 0 || s.x < 0 || s.y < 0 || s.x >= w.width || s.y >= w.height) continue;
      const volume = s.rate * dt;
      this.budget.routed += volume;
      this.pour(w.index(s.x, s.y), volume / area, s.rate);
    }
  }

  /** Follow `depth` (m of water over one cell) downhill from `start`, carrying discharge `q` (m³/s). */
  private pour(start: number, depth: number, q: number): void {
    const w = this.world;
    let cur = start;
    let left = depth;
    for (let step = 0; step < MAX_STEPS && left > 1e-9; step++) {
      if (this.offEdge(cur)) {
        this.budget.outflow += left * w.params.dx * w.params.dx;
        return;
      }
      const { next, slope } = this.downhill(cur);
      if (next >= 0) {
        left = this.wetReach(cur, left, q, slope);
        cur = next;
        continue;
      }
      const out = this.fillAndSpill(cur, left);
      left = out.left;
      if (out.outlet < 0) return;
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
      const s = (here - w.waterLevel(j)) / (dist * w.params.dx);
      if (s > EPS && s > best) {
        best = s;
        next = j;
      }
    }
    return { next, slope: best };
  }

  /**
   * Water a reach at cell i to the normal depth of discharge q on this slope (Manning, a 1 m
   * strip), flooding the channel's cross-section on either side up to that level.
   */
  private wetReach(i: number, left: number, q: number, slope: number): number {
    const w = this.world;
    const n = w.params.manningSoil + w.plantRoughness[i];
    const depth = ((q * n) / Math.sqrt(Math.max(slope, 1e-4))) ** 0.6;
    const level = w.ground(i) + depth;
    left = this.raiseTo(i, level, left);
    const W = w.width;
    const x = i % W;
    for (const [dx, dy] of NEIGHBOURS) {
      if (left <= 0) break;
      const nx = x + dx;
      const ny = (i - x) / W + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= w.height) continue;
      const j = ny * W + nx;
      // Banks at or above this bed, not lower ground downstream (the flow will get there).
      const g = w.ground(j);
      if (g < level && g >= w.ground(i) - EPS) left = this.raiseTo(j, level, left);
    }
    return left;
  }

  /** Raise cell i's water toward `level`, spending at most `left`; returns what is left. */
  private raiseTo(i: number, level: number, left: number): number {
    const w = this.world;
    const add = Math.min(left, this.waterAt(i, level) - w.water[i]);
    if (add <= 0) return left;
    w.water[i] += add;
    return left - add;
  }

  /** Water (m) cell i holds when its surface stands at `level` (rock voids fill first). */
  private waterAt(i: number, level: number): number {
    const w = this.world;
    const base = w.soilTop(i);
    if (level <= base) return 0;
    const r = w.rock[i];
    if (r <= 0) return level - base;
    const phi = w.porosity(i);
    if (level <= base + r) return (level - base) * phi;
    return r * phi + (level - base - r);
  }

  /**
   * Fill the hollow around `start` with `left` (m over one cell): grow a pond from the lowest
   * cell outward (priority flood) until the water runs out or it reaches a spill point, where
   * water can run lower again. Returns what is left and that outlet cell (-1 if it all stays).
   */
  private fillAndSpill(start: number, left: number): { left: number; outlet: number } {
    const w = this.world;
    const W = w.width;
    const mark = this.mark;
    const heap = this.heap;
    heap.clear();
    const pond: number[] = [start];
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
        heap.push(j, w.waterLevel(j));
      }
    };
    queue(start);
    let outlet = -1;
    while (heap.size > 0 && pond.length < MAX_POND) {
      const nextLevel = heap.peekLevel();
      if (nextLevel < level - EPS) {
        outlet = heap.pop();
        break;
      }
      // Raising the pond to the next rim cell's level: enough water?
      const need = this.volumeTo(pond, nextLevel);
      if (need >= left) break;
      const j = heap.pop();
      mark[j] = 1;
      pond.push(j);
      if (this.offEdge(j)) {
        left = this.fill(pond, nextLevel, left);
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
      left = this.fill(pond, level, left);
    }
    for (const i of pond) mark[i] = 0;
    for (const i of heap.items()) mark[i] = 0;
    if (outlet >= 0) mark[outlet] = 0;
    return { left, outlet };
  }

  /** Extra water (m, summed over cells) to bring every pond cell up to `level`. */
  private volumeTo(pond: number[], level: number): number {
    let v = 0;
    for (const i of pond) v += Math.max(0, this.waterAt(i, level) - this.world.water[i]);
    return v;
  }

  /** Bring every pond cell up to `level`; returns `left` less what that took. */
  private fill(pond: number[], level: number, left: number): number {
    for (const i of pond) left = this.raiseTo(i, level, left);
    return left;
  }

  /** Spend all of `left` raising the pond evenly from `floor`, finding the level by bisection. */
  private fillWith(pond: number[], floor: number, left: number): number {
    let lo = floor;
    let hi = floor + left + 1;
    while (this.volumeTo(pond, hi) < left) hi += left + 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (this.volumeTo(pond, mid) > left) hi = mid;
      else lo = mid;
    }
    return this.fill(pond, lo, left);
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
