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
  private readonly unit = new Float64Array(G);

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
   * Add material: `amounts[k] * scale` of each class (m of thickness). Merges into the top layer
   * when it belongs to the same epoch, otherwise starts a new layer.
   */
  deposit(i: number, amounts: ArrayLike<number>, epoch: number, scale = 1): void {
    let amount = 0;
    for (let k = 0; k < G; k++) amount += amounts[k];
    amount *= scale;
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
      for (let k = 0; k < G; k++) this.frac[s * G + k] = 0;
      this.epoch[s] = epoch;
      this.count[i] = c + 1;
    }
    this.addToSlot(i, s, amounts, scale, amount);
  }

  /**
   * Mix `amount` (m) of class k into the top layer whatever its epoch, as roots and burrowing
   * stir litter into topsoil. Starts a layer on bare bedrock.
   */
  mixIntoTop(i: number, k: number, amount: number, epoch: number): void {
    if (amount <= 0) return;
    const one = this.unit;
    one.fill(0);
    one[k] = 1;
    const s = this.topSlot(i);
    if (s < 0) this.deposit(i, one, epoch, amount);
    else this.addToSlot(i, s, one, amount, amount);
  }

  /** Remove up to `amount` (m) of class k from the top layer only (e.g. decomposing litter). Returns what was removed. */
  removeFromTop(i: number, k: number, amount: number): number {
    const s = this.topSlot(i);
    if (s < 0 || amount <= 0) return 0;
    const t = this.thick[s];
    const have = t * this.frac[s * G + k];
    const take = Math.min(have, amount);
    if (take <= 0) return 0;
    const nt = t - take;
    if (nt <= MIN_LAYER) {
      this.thick[s] = 0;
      this.count[i]--;
      this.total[i] = Math.max(0, this.total[i] - t);
      return take;
    }
    for (let c = 0; c < G; c++) {
      const a = t * this.frac[s * G + c] - (c === k ? take : 0);
      this.frac[s * G + c] = a / nt;
    }
    this.thick[s] = nt;
    this.total[i] -= take;
    return take;
  }

  private addToSlot(i: number, s: number, amounts: ArrayLike<number>, scale: number, amount: number): void {
    const t = this.thick[s];
    const nt = t + amount;
    const f = s * G;
    for (let k = 0; k < G; k++) this.frac[f + k] = (this.frac[f + k] * t + amounts[k] * scale) / nt;
    this.thick[s] = nt;
    this.total[i] += amount;
  }

  /** Always start a new layer (used to build initial stratigraphy). `fractions` are normalised. */
  pushLayer(i: number, thickness: number, fractions: ArrayLike<number>, epoch: number): void {
    if (thickness <= 0) return;
    if (this.count[i] === this.maxLayers) this.mergeThinnestPair(i);
    const s = i * this.maxLayers + this.count[i];
    let sum = 0;
    for (let k = 0; k < G; k++) sum += fractions[k] ?? 0;
    this.thick[s] = thickness;
    for (let k = 0; k < G; k++) this.frac[s * G + k] = (fractions[k] ?? 0) / sum;
    this.epoch[s] = epoch;
    this.count[i]++;
    this.total[i] += thickness;
  }

  /**
   * Remove up to `amount` of thickness from the top, layer by layer.
   * Adds the removed volume per class into out[0..G-1]. Returns the amount removed.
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
      if (out) for (let k = 0; k < G; k++) out[k] += take * this.frac[s * G + k];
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
