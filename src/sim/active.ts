import type { World } from "./world";

/** Cells around water that still need updating (water can spread this far in one step). */
const MARGIN = 2;

/**
 * The part of the map where surface water is, as an x-range per row, padded by a margin so
 * wetting fronts can advance. Surface solvers loop only over it: a flash flood down a wash
 * touches a small fraction of the map, so this is most of the hydraulic cost saved.
 *
 * When a cell leaves the region its discharges and velocities are zeroed, so no stale flow
 * survives outside it.
 */
export class ActiveRegion {
  /** Inclusive x range per row; lo > hi means the row is inactive. */
  readonly lo: Int32Array;
  readonly hi: Int32Array;
  private readonly prevLo: Int32Array;
  private readonly prevHi: Int32Array;
  private readonly wetLo: Int32Array;
  private readonly wetHi: Int32Array;
  /** Number of cells in the region. */
  size = 0;

  constructor(private readonly world: World) {
    const H = world.height;
    this.lo = new Int32Array(H).fill(0);
    this.hi = new Int32Array(H).fill(world.width - 1);
    this.prevLo = new Int32Array(H);
    this.prevHi = new Int32Array(H);
    this.wetLo = new Int32Array(H);
    this.wetHi = new Int32Array(H);
    this.size = world.cells;
  }

  update(): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    this.prevLo.set(this.lo);
    this.prevHi.set(this.hi);

    // Wet extent of each row.
    for (let y = 0; y < H; y++) {
      let lo = W;
      let hi = -1;
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (w.water[row + x] > 0) {
          if (x < lo) lo = x;
          hi = x;
        }
      }
      this.wetLo[y] = lo;
      this.wetHi[y] = hi;
    }
    // Dilate by the margin across neighbouring rows and along the row.
    this.size = 0;
    for (let y = 0; y < H; y++) {
      let lo = W;
      let hi = -1;
      for (let r = Math.max(0, y - MARGIN); r <= Math.min(H - 1, y + MARGIN); r++) {
        if (this.wetLo[r] < lo) lo = this.wetLo[r];
        if (this.wetHi[r] > hi) hi = this.wetHi[r];
      }
      if (hi >= lo) {
        lo = Math.max(0, lo - MARGIN);
        hi = Math.min(W - 1, hi + MARGIN);
        this.size += hi - lo + 1;
      }
      this.lo[y] = lo;
      this.hi[y] = hi;
    }
    this.clearDropped();
  }

  /** Zero flow on cells that were active and no longer are. */
  private clearDropped(): void {
    const w = this.world;
    const W = w.width;
    for (let y = 0; y < w.height; y++) {
      for (let x = this.prevLo[y]; x <= this.prevHi[y]; x++) {
        if (x >= this.lo[y] && x <= this.hi[y]) continue;
        const i = y * W + x;
        w.vx[i] = 0;
        w.vy[i] = 0;
        w.qx[y * (W + 1) + x] = 0;
        w.qx[y * (W + 1) + x + 1] = 0;
        w.qy[i] = 0;
        w.qy[i + W] = 0;
        w.qse[i] = 0;
        w.qsw[i] = 0;
        if (y > 0 && x > 0) w.qse[i - W - 1] = 0;
        if (y > 0 && x < W - 1) w.qsw[i - W + 1] = 0;
      }
    }
  }
}
