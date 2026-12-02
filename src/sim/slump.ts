import type { ActiveRegion } from "./active";
import { cohesion } from "./erosion";
import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

/** Depth of a face whose clay decides how steep it stands (m). */
const CLAY_FACE = 0.3;

const G = GRAIN_CLASSES;
// 8-neighbour offsets and distances (cells): axis neighbours, then diagonals. Comparing all
// eight against the repose slope over the true distance keeps banks isotropic; axis-only
// slumping lets diagonal banks collapse as grid-aligned staircases.
const DX = [-1, 1, 0, 0, -1, 1, -1, 1];
const DY = [0, 0, -1, 1, -1, -1, 1, 1];
const DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
const N8 = 8;
/** Cells beyond the active region that still slump: banks collapsing back from undercut toes. */
const REGION_MARGIN = 8;

/**
 * Mass wasting ("thermal erosion"): material steeper than its angle of repose slides downhill.
 * Soil slumps on the soil surface (rock rides down with it, which is how structures get undercut);
 * loose rock slumps on the full ground surface. Wet soil has a lower repose angle, so banks
 * collapse once undercut by flow.
 */
export class SlumpSolver {
  private readonly heights: Float32Array;
  /** Height excess tolerated before material moves, per cell (m). */
  private readonly talus: Float32Array;
  /** Material available to move, per cell (m). */
  private readonly available: Float32Array;
  private readonly moveOut: Float32Array;
  /** Share of moveOut going to each of 8 neighbours, index i * 8 + dir. */
  private readonly shares: Float32Array;
  private readonly removed = new Float64Array(G);
  /** Called for every cell whose soil or rock a pass changes (keeps GPU copies in sync). */
  touched: ((i: number) => void) | null = null;
  /** Per-row x-ranges this step works on, and the same grown by one cell (neighbour heights). */
  private readonly rowLo: Int32Array;
  private readonly rowHi: Int32Array;
  private readonly prepLo: Int32Array;
  private readonly prepHi: Int32Array;

  constructor(private readonly world: World) {
    const n = world.cells;
    this.heights = new Float32Array(n);
    this.talus = new Float32Array(n);
    this.available = new Float32Array(n);
    this.moveOut = new Float32Array(n);
    this.shares = new Float32Array(n * N8);
    this.rowLo = new Int32Array(world.height);
    this.rowHi = new Int32Array(world.height);
    this.prepLo = new Int32Array(world.height);
    this.prepHi = new Int32Array(world.height);
  }

  /**
   * One mass-wasting pass: around the active region (where flow undercuts banks) when given
   * one, else over the whole map (for slopes left steep by edits away from water).
   */
  step(epoch: number, region: ActiveRegion | null = null): void {
    this.setRows(region);
    this.slumpSoil(epoch);
    this.slumpRock();
  }

  private setRows(region: ActiveRegion | null): void {
    const W = this.world.width;
    const H = this.world.height;
    const { rowLo, rowHi, prepLo, prepHi } = this;
    for (let y = 0; y < H; y++) {
      if (!region) {
        rowLo[y] = 0;
        rowHi[y] = W - 1;
        continue;
      }
      let lo = W;
      let hi = -1;
      for (let r = Math.max(0, y - REGION_MARGIN); r <= Math.min(H - 1, y + REGION_MARGIN); r++) {
        if (region.hi[r] < region.lo[r]) continue;
        if (region.lo[r] < lo) lo = region.lo[r];
        if (region.hi[r] > hi) hi = region.hi[r];
      }
      rowLo[y] = hi < 0 ? W : Math.max(0, lo - REGION_MARGIN);
      rowHi[y] = hi < 0 ? -1 : Math.min(W - 1, hi + REGION_MARGIN);
    }
    for (let y = 0; y < H; y++) {
      let lo = W;
      let hi = -1;
      for (let r = Math.max(0, y - 1); r <= Math.min(H - 1, y + 1); r++) {
        if (rowHi[r] < rowLo[r]) continue;
        if (rowLo[r] < lo) lo = rowLo[r];
        if (rowHi[r] > hi) hi = rowHi[r];
      }
      prepLo[y] = hi < 0 ? W : Math.max(0, lo - 1);
      prepHi[y] = hi < 0 ? -1 : Math.min(W - 1, hi + 1);
    }
  }

  private slumpSoil(epoch: number): void {
    const w = this.world;
    const p = w.params;
    const talusDry = p.soilReposeDry * p.dx;
    const talusWet = p.soilReposeWet * p.dx;
    const talusClay = p.clayRepose * p.dx;
    const W = w.width;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * W + this.prepLo[y], end = y * W + this.prepHi[y]; i <= end; i++) {
        this.heights[i] = w.soilTop(i);
        this.talus[i] = w.water[i] > p.dryDepth ? talusWet : talusDry;
        // Old stiff clay stands near vertical, wet or dry, until it's cut away.
        const bound = cohesion(w.soil.consolidatedClay(i, CLAY_FACE));
        if (bound > 0) this.talus[i] += (talusClay - this.talus[i]) * bound;
        this.available[i] = w.soil.total[i];
      }
    }
    if (!this.plan()) return;

    const removed = this.removed;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * W + this.rowLo[y], end = y * W + this.rowHi[y]; i <= end; i++) {
      const m = this.moveOut[i];
      if (m <= 0) continue;
      removed.fill(0);
      const got = w.soil.remove(i, m, removed);
      if (got <= 0) continue;
      w.bedChange[i] -= got;
      this.touched?.(i);
      for (let d = 0; d < N8; d++) {
        const s = this.shares[i * N8 + d];
        if (s <= 0) continue;
        const j = i + DX[d] + DY[d] * W;
        w.soil.deposit(j, removed, epoch, s);
        w.bedChange[j] += got * s;
        this.touched?.(j);
      }
      }
    }
  }

  private slumpRock(): void {
    const w = this.world;
    const p = w.params;
    const W = w.width;
    let any = false;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * W + this.prepLo[y], end = y * W + this.prepHi[y]; i <= end; i++) {
        this.heights[i] = w.ground(i);
        // Woody debris stands steeper than loose stone.
        this.talus[i] = (p.rockRepose + (p.woodRepose - p.rockRepose) * w.woodShare[i]) * p.dx;
        this.available[i] = w.rock[i];
        if (w.rock[i] > 0) any = true;
      }
    }
    if (!any || !this.plan()) return;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * W + this.rowLo[y], end = y * W + this.rowHi[y]; i <= end; i++) {
        const m = this.moveOut[i];
        if (m <= 0) continue;
        // Sediment in the voids and the wood/stone mix travel with the material.
        const part = m / w.rock[i];
        const share = w.woodShare[i];
        w.rock[i] -= m;
        for (let d = 0; d < N8; d++) {
          const s = this.shares[i * N8 + d];
          if (s <= 0) continue;
          const j = i + DX[d] + DY[d] * W;
          const moved = m * s;
          w.woodShare[j] = (w.woodShare[j] * w.rock[j] + share * moved) / (w.rock[j] + moved);
          w.rock[j] += moved;
          this.touched?.(j);
          for (let k = 0; k < G; k++) w.rockFill[j * G + k] += w.rockFill[i * G + k] * part * s;
        }
        for (let k = 0; k < G; k++) w.rockFill[i * G + k] *= 1 - part;
        this.touched?.(i);
      }
    }
  }

  /**
   * Fill moveOut/shares from heights/talus/available: each cell sheds part of its steepest
   * excess (height drop beyond the repose slope over the distance to the neighbour), split
   * among lower neighbours in proportion to their excess, limited by what it has. Returns
   * whether anything moves.
   */
  private plan(): boolean {
    const w = this.world;
    const rate = w.params.slumpRate * 0.5;
    const W = w.width;
    const H = w.height;
    const h = this.heights;
    const moveOut = this.moveOut;
    const shares = this.shares;
    const excess = new Float64Array(N8);
    let moving = false;

    for (let y = 0; y < H; y++) {
      const interiorRow = y > 0 && y < H - 1;
      for (let x = this.rowLo[y]; x <= this.rowHi[y]; x++) {
        const i = y * W + x;
        moveOut[i] = 0;
        const avail = this.available[i];
        if (avail <= 0) continue;
        // Fast reject (almost every cell): no neighbour lies below the repose slope.
        if (interiorRow && x > 0 && x < W - 1) {
          const ta = h[i] - this.talus[i];
          const td = h[i] - this.talus[i] * Math.SQRT2;
          if (
            h[i - 1] >= ta &&
            h[i + 1] >= ta &&
            h[i - W] >= ta &&
            h[i + W] >= ta &&
            h[i - W - 1] >= td &&
            h[i - W + 1] >= td &&
            h[i + W - 1] >= td &&
            h[i + W + 1] >= td
          ) {
            continue;
          }
        }
        let sum = 0;
        let max = 0;
        for (let d = 0; d < N8; d++) {
          const nx = x + DX[d];
          const ny = y + DY[d];
          let e = 0;
          if (nx >= 0 && ny >= 0 && nx < W && ny < H) e = h[i] - h[i + DX[d] + DY[d] * W] - this.talus[i] * DIST[d];
          if (e < 0) e = 0;
          excess[d] = e;
          sum += e;
          if (e > max) max = e;
        }
        if (sum === 0) continue;
        moveOut[i] = Math.min(avail, rate * max);
        moving = true;
        const o = i * N8;
        for (let d = 0; d < N8; d++) shares[o + d] = excess[d] / sum;
      }
    }
    return moving;
  }
}
