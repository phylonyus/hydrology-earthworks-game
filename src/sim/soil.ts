import { GRAIN_CLASSES } from "./params";

const G = GRAIN_CLASSES;

export interface SoilColumn {
  count: number;
  thick: Float32Array;
  frac: Float32Array;
  epoch: Uint32Array;
}

/** Layers thinner than this are dropped when exposed at the top. */
const MIN_LAYER = 1e-5;

/**
 * Per-cell stack of soil layers (index 0 = oldest, on bedrock).
 * Each layer has a thickness, grain-class fractions summing to 1, and the epoch it was laid down in.
 * Stored as flat typed arrays so the hot loops stay allocation-free.
 */
export class SoilLayers {
  readonly cells: number;
  readonly maxLayers: number;
  readonly thick: Float32Array;
  readonly frac: Float32Array;
  readonly epoch: Uint32Array;
  readonly count: Uint8Array;
  /** Cached total soil thickness per cell. */
  readonly total: Float32Array;

  constructor(cells: number, maxLayers: number) {
    this.cells = cells;
    this.maxLayers = maxLayers;
    this.thick = new Float32Array(cells * maxLayers);
    this.frac = new Float32Array(cells * maxLayers * G);
    this.epoch = new Uint32Array(cells * maxLayers);
    this.count = new Uint8Array(cells);
    this.total = new Float32Array(cells);
  }

  /** Index of the top layer slot for cell i, or -1 if bare bedrock. */
  topSlot(i: number): number {
    const c = this.count[i];
    return c === 0 ? -1 : i * this.maxLayers + c - 1;
  }

  /** Fraction of grain class k in the top layer (sand if bare). */
  topFrac(i: number, k: number): number {
    const s = this.topSlot(i);
    if (s < 0) return k === 0 ? 1 : 0;
    return this.frac[s * G + k];
  }

  /**
   * Add material. Amounts are thicknesses per grain class (m).
   * Merges into the top layer when it belongs to the same epoch, otherwise starts a new layer.
   */
  deposit(i: number, a0: number, a1: number, a2: number, epoch: number): void {
    const amount = a0 + a1 + a2;
    if (amount <= 0) return;
    const L = this.maxLayers;
    let c = this.count[i];
    let s = c > 0 ? i * L + c - 1 : -1;

    if (s < 0 || this.epoch[s] !== epoch) {
      if (c === L) {
        this.mergeThinnestPair(i);
        c = this.count[i];
      }
      s = i * L + c;
      this.thick[s] = 0;
      this.frac[s * G] = 0;
      this.frac[s * G + 1] = 0;
      this.frac[s * G + 2] = 0;
      this.epoch[s] = epoch;
      this.count[i] = c + 1;
    }

    const t = this.thick[s];
    const nt = t + amount;
    const f = s * G;
    this.frac[f] = (this.frac[f] * t + a0) / nt;
    this.frac[f + 1] = (this.frac[f + 1] * t + a1) / nt;
    this.frac[f + 2] = (this.frac[f + 2] * t + a2) / nt;
    this.thick[s] = nt;
    this.total[i] += amount;
  }

  /** Always start a new layer (used to build initial stratigraphy). */
  pushLayer(i: number, thickness: number, f0: number, f1: number, f2: number, epoch: number): void {
    if (thickness <= 0) return;
    if (this.count[i] === this.maxLayers) this.mergeThinnestPair(i);
    const s = i * this.maxLayers + this.count[i];
    const sum = f0 + f1 + f2;
    this.thick[s] = thickness;
    this.frac[s * G] = f0 / sum;
    this.frac[s * G + 1] = f1 / sum;
    this.frac[s * G + 2] = f2 / sum;
    this.epoch[s] = epoch;
    this.count[i]++;
    this.total[i] += thickness;
  }

  /**
   * Remove up to `amount` of thickness from the top, layer by layer.
   * Writes removed volume per class into out[0..2] (added to existing values). Returns amount removed.
   */
  remove(i: number, amount: number, out: Float64Array | null): number {
    const L = this.maxLayers;
    let left = amount;
    let removed = 0;
    let c = this.count[i];
    while (left > 0 && c > 0) {
      const s = i * L + c - 1;
      const t = this.thick[s];
      // Take the whole layer if what would remain is negligible, so no slivers accumulate.
      const take = t - left <= MIN_LAYER ? t : left;
      if (out) {
        const f = s * G;
        out[0] += take * this.frac[f];
        out[1] += take * this.frac[f + 1];
        out[2] += take * this.frac[f + 2];
      }
      left -= take;
      removed += take;
      if (take === t) c--;
      else this.thick[s] = t - take;
    }
    this.count[i] = c;
    this.total[i] = c === 0 ? 0 : Math.max(0, this.total[i] - removed);
    return removed;
  }

  /** Copy of one cell's layer stack, for undo. */
  saveColumn(i: number): SoilColumn {
    const L = this.maxLayers;
    const c = this.count[i];
    return {
      count: c,
      thick: this.thick.slice(i * L, i * L + c),
      frac: this.frac.slice(i * L * G, (i * L + c) * G),
      epoch: this.epoch.slice(i * L, i * L + c),
    };
  }

  restoreColumn(i: number, col: SoilColumn): void {
    const L = this.maxLayers;
    this.count[i] = col.count;
    this.thick.set(col.thick, i * L);
    this.frac.set(col.frac, i * L * G);
    this.epoch.set(col.epoch, i * L);
    this.recomputeTotal(i);
  }

  /** Recompute the cached total for one cell (after direct edits). */
  recomputeTotal(i: number): void {
    const L = this.maxLayers;
    let sum = 0;
    for (let l = 0; l < this.count[i]; l++) sum += this.thick[i * L + l];
    this.total[i] = sum;
  }

  /** Make room by merging the adjacent pair with the smallest combined thickness. */
  private mergeThinnestPair(i: number): void {
    const L = this.maxLayers;
    const c = this.count[i];
    const base = i * L;
    let best = 0;
    let bestT = Infinity;
    for (let l = 0; l < c - 1; l++) {
      const t = this.thick[base + l] + this.thick[base + l + 1];
      if (t < bestT) {
        bestT = t;
        best = l;
      }
    }
    const a = base + best;
    const b = a + 1;
    const ta = this.thick[a];
    const tb = this.thick[b];
    const tt = ta + tb;
    for (let k = 0; k < G; k++) {
      this.frac[a * G + k] = tt > 0 ? (this.frac[a * G + k] * ta + this.frac[b * G + k] * tb) / tt : 0;
    }
    this.thick[a] = tt;
    this.epoch[a] = Math.max(this.epoch[a], this.epoch[b]);
    for (let l = best + 2; l < c; l++) {
      const src = base + l;
      const dst = src - 1;
      this.thick[dst] = this.thick[src];
      this.epoch[dst] = this.epoch[src];
      for (let k = 0; k < G; k++) this.frac[dst * G + k] = this.frac[src * G + k];
    }
    this.count[i] = c - 1;
  }
}
