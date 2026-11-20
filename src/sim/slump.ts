import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

const G = GRAIN_CLASSES;
// 4-neighbour offsets: west, east, north, south.
const DX = [-1, 1, 0, 0];
const DY = [0, 0, -1, 1];

/**
 * Mass wasting ("thermal erosion"): material steeper than its angle of repose slides downhill.
 * Soil slumps on the soil surface (rock rides down with it, which is how structures get undercut);
 * loose rock slumps on the full ground surface. Wet soil has a lower repose angle, so banks
 * collapse once undercut by flow.
 */
export class SlumpSolver {
  private readonly heights: Float32Array;
  private readonly moveOut: Float32Array;
  /** Share of moveOut going to each of 4 neighbours, index i * 4 + dir. */
  private readonly shares: Float32Array;
  private readonly removed = new Float64Array(G);

  constructor(private readonly world: World) {
    const n = world.cells;
    this.heights = new Float32Array(n);
    this.moveOut = new Float32Array(n);
    this.shares = new Float32Array(n * 4);
  }

  step(epoch: number): void {
    this.slumpSoil(epoch);
    this.slumpRock();
  }

  private slumpSoil(epoch: number): void {
    const w = this.world;
    const p = w.params;
    for (let i = 0; i < w.cells; i++) this.heights[i] = w.soilTop(i);
    this.plan(
      (i) => (w.water[i] > p.dryDepth ? p.soilReposeWet : p.soilReposeDry),
      (i) => w.soil.total[i],
    );

    const W = w.width;
    const removed = this.removed;
    for (let i = 0; i < w.cells; i++) {
      const m = this.moveOut[i];
      if (m <= 0) continue;
      removed[0] = removed[1] = removed[2] = 0;
      const got = w.soil.remove(i, m, removed);
      if (got <= 0) continue;
      w.bedChange[i] -= got;
      for (let d = 0; d < 4; d++) {
        const s = this.shares[i * 4 + d];
        if (s <= 0) continue;
        const j = i + DX[d] + DY[d] * W;
        w.soil.deposit(j, removed[0] * s, removed[1] * s, removed[2] * s, epoch);
        w.bedChange[j] += got * s;
      }
    }
  }

  private slumpRock(): void {
    const w = this.world;
    const p = w.params;
    for (let i = 0; i < w.cells; i++) this.heights[i] = w.ground(i);
    this.plan(
      () => p.rockRepose,
      (i) => w.rock[i],
    );
    const W = w.width;
    for (let i = 0; i < w.cells; i++) {
      const m = this.moveOut[i];
      if (m <= 0) continue;
      w.rock[i] -= m;
      for (let d = 0; d < 4; d++) {
        const s = this.shares[i * 4 + d];
        if (s > 0) w.rock[i + DX[d] + DY[d] * W] += m * s;
      }
    }
  }

  /**
   * Fill moveOut/shares from `heights`: each cell sheds part of its steepest excess slope,
   * split among lower neighbours in proportion to their excess, limited by what it has.
   */
  private plan(repose: (i: number) => number, available: (i: number) => number): void {
    const w = this.world;
    const p = w.params;
    const W = w.width;
    const H = w.height;
    const h = this.heights;
    const ex = [0, 0, 0, 0];
    this.moveOut.fill(0);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const avail = available(i);
        if (avail <= 0) continue;
        const talus = repose(i) * p.dx;
        let sum = 0;
        let max = 0;
        for (let d = 0; d < 4; d++) {
          const nx = x + DX[d];
          const ny = y + DY[d];
          ex[d] = 0;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const e = h[i] - h[ny * W + nx] - talus;
          if (e > 0) {
            ex[d] = e;
            sum += e;
            if (e > max) max = e;
          }
        }
        if (sum <= 0) continue;
        const move = Math.min(avail, p.slumpRate * max * 0.5);
        this.moveOut[i] = move;
        for (let d = 0; d < 4; d++) this.shares[i * 4 + d] = ex[d] / sum;
      }
    }
  }
}
