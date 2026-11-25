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
  private readonly drainHeap = new LevelHeap();
  /** Cells waiting in the drain's queue (separate from `mark`: pours inside the drain use that). */
  private readonly queued: Uint8Array;
  private readonly section: number[] = [];
  private readonly sectionLeft: number[] = [];
  /** Water the drain brought to each hollow (m over the cell), and those cells. */
  private readonly hollowWater: Float32Array;
  private readonly hollows: number[] = [];

  constructor(private readonly world: World) {
    this.mark = new Uint8Array(world.cells);
    this.queued = new Uint8Array(world.cells);
    this.hollowWater = new Float32Array(world.cells);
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

  /**
   * Drain water that emerged in place over `dt` seconds (seepage, drizzle on soaked ground,
   * `loose`: m per cell, taken back off the surface) down to where it would run: cell by cell
   * from the highest water level down, each passing its share to its lowest neighbour, until it
   * reaches a hollow, where it fills and spills as a pour, or runs off the map.
   */
  drain(loose: Float32Array, dt: number): void {
    const w = this.world;
    const area = w.params.dx * w.params.dx;
    const heap = this.drainHeap;
    const queued = this.queued;
    heap.clear();
    for (let i = 0; i < w.cells; i++) {
      if (loose[i] <= 0) continue;
      w.water[i] -= loose[i];
      queued[i] = 1;
      heap.push(i, -w.waterLevel(i));
    }
    while (heap.size > 0) {
      const i = heap.pop();
      queued[i] = 0;
      const f = loose[i];
      loose[i] = 0;
      if (this.offEdge(i)) {
        this.budget.outflow += f * area;
        continue;
      }
      const { next } = this.downhill(i);
      if (next < 0) {
        // A hollow: collect what reaches it, to fill once below.
        if (this.hollowWater[i] === 0) this.hollows.push(i);
        this.hollowWater[i] += f;
        continue;
      }
      loose[next] += f;
      if (!queued[next]) {
        queued[next] = 1;
        heap.push(next, -w.waterLevel(next));
      }
    }
    this.fillHollows(dt);
  }

  /**
   * Fill each hollow the drain reached and carry on as a small steady stream. Seepage comes up
   * all over a pond's bed, and every cell of a level pond is a "hollow": the water reaching one
   * pond is pooled and poured once, not cell by cell (each pour would flood the whole pond).
   */
  private fillHollows(dt: number): void {
    const w = this.world;
    const W = w.width;
    const area = w.params.dx * w.params.dx;
    // The drain's queue marks are all clear by now (pours use `mark`).
    const seen = this.queued;
    const visited: number[] = [];
    const stack: number[] = [];
    for (const h of this.hollows) {
      if (seen[h]) continue;
      let total = 0;
      if (w.surfaceDepth(h) <= w.params.dryDepth) {
        total = this.hollowWater[h];
        seen[h] = 1;
        visited.push(h);
      } else {
        // Every cell of the standing water around h at its level.
        const level = w.waterLevel(h);
        seen[h] = 1;
        visited.push(h);
        stack.push(h);
        while (stack.length > 0) {
          const i = stack.pop()!;
          total += this.hollowWater[i];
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
      }
      if (total > 0) this.pour(h, total, (total * area) / dt);
    }
    for (const i of visited) seen[i] = 0;
    for (const h of this.hollows) this.hollowWater[h] = 0;
    this.hollows.length = 0;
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
        left = this.wetReach(cur, next, left, q, slope);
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
        heap.push(j, this.barrier(j));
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
