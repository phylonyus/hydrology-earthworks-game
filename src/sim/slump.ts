import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

const G = GRAIN_CLASSES;
// 8-neighbour offsets and distances (cells): axis neighbours, then diagonals. Comparing all
// eight against the repose slope over the true distance keeps banks isotropic; axis-only
// slumping lets diagonal banks collapse as grid-aligned staircases.
const DX = [-1, 1, 0, 0, -1, 1, -1, 1];
const DY = [0, 0, -1, 1, -1, -1, 1, 1];
const DIST = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
const N8 = 8;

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

  constructor(private readonly world: World) {
    const n = world.cells;
    this.heights = new Float32Array(n);
    this.talus = new Float32Array(n);
    this.available = new Float32Array(n);
    this.moveOut = new Float32Array(n);
    this.shares = new Float32Array(n * N8);
  }

  step(epoch: number): void {
    this.slumpSoil(epoch);
    this.slumpRock();
  }

  private slumpSoil(epoch: number): void {
    const w = this.world;
    const p = w.params;
    const talusDry = p.soilReposeDry * p.dx;
    const talusWet = p.soilReposeWet * p.dx;
    for (let i = 0; i < w.cells; i++) {
      this.heights[i] = w.soilTop(i);
      this.talus[i] = w.water[i] > p.dryDepth ? talusWet : talusDry;
      this.available[i] = w.soil.total[i];
    }
    this.plan();

    const W = w.width;
    const removed = this.removed;
    for (let i = 0; i < w.cells; i++) {
      const m = this.moveOut[i];
      if (m <= 0) continue;
      removed[0] = removed[1] = removed[2] = 0;
      const got = w.soil.remove(i, m, removed);
      if (got <= 0) continue;
      w.bedChange[i] -= got;
      for (let d = 0; d < N8; d++) {
        const s = this.shares[i * N8 + d];
        if (s <= 0) continue;
        const j = i + DX[d] + DY[d] * W;
        w.soil.deposit(j, removed[0] * s, removed[1] * s, removed[2] * s, epoch);
        w.bedChange[j] += got * s;
      }
    }
  }

  private slumpRock(): void {
    const w = this.world;
    const talus = w.params.rockRepose * w.params.dx;
    let any = false;
    for (let i = 0; i < w.cells; i++) {
      this.heights[i] = w.ground(i);
      this.talus[i] = talus;
      this.available[i] = w.rock[i];
      if (w.rock[i] > 0) any = true;
    }
    if (!any) return;
    this.plan();
    const W = w.width;
    for (let i = 0; i < w.cells; i++) {
      const m = this.moveOut[i];
      if (m <= 0) continue;
      w.rock[i] -= m;
      for (let d = 0; d < N8; d++) {
        const s = this.shares[i * N8 + d];
        if (s > 0) w.rock[i + DX[d] + DY[d] * W] += m * s;
      }
    }
  }

  /**
   * Fill moveOut/shares from heights/talus/available: each cell sheds part of its steepest
   * excess (height drop beyond the repose slope over the distance to the neighbour), split
   * among lower neighbours in proportion to their excess, limited by what it has.
   */
  private plan(): void {
    const w = this.world;
    const rate = w.params.slumpRate * 0.5;
    const W = w.width;
    const H = w.height;
    const h = this.heights;
    const moveOut = this.moveOut;
    const shares = this.shares;
    const excess = new Float64Array(N8);
    moveOut.fill(0);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const avail = this.available[i];
        if (avail <= 0) continue;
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
        const o = i * N8;
        for (let d = 0; d < N8; d++) shares[o + d] = excess[d] / sum;
      }
    }
  }
}
