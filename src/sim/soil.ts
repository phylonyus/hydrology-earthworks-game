import { CLAY, GRAIN_CLASSES, ORGANIC } from "./params";

const G = GRAIN_CLASSES;

export interface SoilColumn {
  count: number;
  thick: Float32Array;
  frac: Float32Array;
  epoch: Uint32Array;
}

/** Depth of the biologically active topsoil that litter is mixed through (m). */
export const TOPSOIL_DEPTH = 0.1;

/** Depth of soil that shows at the surface (m): a thinner skin of stones or silt doesn't hide what's under it. */
export const VISIBLE_DEPTH = 0.02;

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
    const t = this.thick[s];
    const nt = t + amount;
    const f = s * G;
    for (let k = 0; k < G; k++) this.frac[f + k] = (this.frac[f + k] * t + amounts[k] * scale) / nt;
    this.thick[s] = nt;
    this.total[i] += amount;
  }

  /**
   * Fraction of class k in the topsoil: the top TOPSOIL_DEPTH, thickness-weighted across the
   * layers it spans (sand if bare). This is what roots and soil life experience, so a
   * millimetre-thin fresh deposit doesn't define the soil.
   */
  topsoilFrac(i: number, k: number): number {
    // Hot (every cell, every plant step): plain loops rather than forTopsoil's callback.
    let left = TOPSOIL_DEPTH;
    let amount = 0;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0 && left > 0; c--, s--) {
      const part = this.thick[s] < left ? this.thick[s] : left;
      left -= part;
      amount += part * this.frac[s * G + k];
    }
    const inside = TOPSOIL_DEPTH - left;
    return inside > 0 ? amount / inside : k === 0 ? 1 : 0;
  }

  /**
   * Thickness of the layers near the top that are at least `minFrac` organic (peat), in m.
   * Thin mineral veneers (a flood's silt) don't hide the peat beneath; a thick one ends it.
   */
  organicDepth(i: number, minFrac: number, veneer = 0.1): number {
    let depth = 0;
    let cover = 0;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0; c--, s--) {
      if (this.thick[s] < 0.01) continue; // a skin of fresh litter or silt
      if (this.frac[s * G + ORGANIC] >= minFrac) depth += this.thick[s];
      else if ((cover += this.thick[s]) > veneer || depth > 0) break;
    }
    return depth;
  }

  /** Thickness of class k within the topsoil (m). */
  topsoilAmount(i: number, k: number): number {
    let left = TOPSOIL_DEPTH;
    let amount = 0;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0 && left > 0; c--, s--) {
      const part = this.thick[s] < left ? this.thick[s] : left;
      left -= part;
      amount += part * this.frac[s * G + k];
    }
    return amount;
  }

  /**
   * Mix `amount` (m) of class k through the topsoil, as roots and burrowing stir litter in,
   * shared among the layers it spans whatever their epoch. Returns false on bare bedrock.
   */
  mixIntoTopsoil(i: number, k: number, amount: number): boolean {
    this.splitTopsoil(i);
    let inside = 0;
    this.forTopsoil(i, (_s, part) => (inside += part));
    if (inside <= 0) return false;
    if (amount <= 0) return true;
    this.forTopsoil(i, (s, part) => this.changeClass(i, s, k, (amount * part) / inside));
    return true;
  }

  /** Remove up to `amount` (m) of class k from the topsoil (decomposition). Returns what was removed. */
  removeFromTopsoil(i: number, k: number, amount: number): number {
    const have = this.topsoilAmount(i, k);
    if (have <= 0 || amount <= 0) return 0;
    const share = Math.min(1, amount / have);
    let removed = 0;
    this.forTopsoil(i, (s, part) => {
      // Keep a sliver so a layer of pure humus never vanishes from the middle of the stack.
      const take = Math.min(part * this.frac[s * G + k] * share, this.thick[s] - MIN_LAYER);
      if (take > 0) {
        this.changeClass(i, s, k, -take);
        removed += take;
      }
    });
    return removed;
  }

  /**
   * Layers are uniform, so litter mixed into a thick top layer would spread through all of it.
   * Split such a layer so its top TOPSOIL_DEPTH becomes a layer of its own (an A horizon).
   */
  private splitTopsoil(i: number): void {
    const L = this.maxLayers;
    if (this.count[i] === 0 || this.thick[i * L + this.count[i] - 1] <= 1.5 * TOPSOIL_DEPTH) return;
    if (this.count[i] === L) this.mergeThinnestPair(i);
    const c = this.count[i];
    const below = i * L + c - 1;
    const top = below + 1;
    this.thick[below] -= TOPSOIL_DEPTH;
    this.thick[top] = TOPSOIL_DEPTH;
    this.epoch[top] = this.epoch[below];
    for (let k = 0; k < G; k++) this.frac[top * G + k] = this.frac[below * G + k];
    this.count[i] = c + 1;
  }

  /** Visit the layers within TOPSOIL_DEPTH of the surface with how much of each lies inside it. */
  private forTopsoil(i: number, fn: (slot: number, part: number) => void): void {
    let left = TOPSOIL_DEPTH;
    for (let c = this.count[i] - 1; c >= 0 && left > 0; c--) {
      const s = i * this.maxLayers + c;
      const part = Math.min(this.thick[s], left);
      left -= part;
      if (part > 0) fn(s, part);
    }
  }

  /** Add (or with a negative amount, remove) class-k material in layer slot s of cell i. */
  private changeClass(i: number, s: number, k: number, amount: number): void {
    const t = this.thick[s];
    const nt = t + amount;
    for (let c = 0; c < G; c++) this.frac[s * G + c] = (this.frac[s * G + c] * t + (c === k ? amount : 0)) / nt;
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

  /**
   * Wash `amount` (m) of everything but class `keep` out of the top of the column, leaving the
   * `keep` grains behind: stones the flow can't move stay put as the finer soil around them goes,
   * gathering into a lag of pure `keep` on top (which water strips beneath when it must). Adds the
   * removed volume per class into out. Returns the amount removed.
   */
  winnow(i: number, amount: number, keep: number, out: Float64Array | null, epoch: number): number {
    const L = this.maxLayers;
    let left = amount;
    let removed = 0;
    let lag = 0;
    let lagEpoch = epoch;
    let c = this.count[i];
    while (left > 0 && c > 0) {
      const s = i * L + c - 1;
      const t = this.thick[s];
      const fk = this.frac[s * G + keep];
      if (fk > 1 - 1e-6) {
        // A lag already: lift it off, to put back on top.
        lag += t;
        lagEpoch = this.epoch[s];
        c--;
        continue;
      }
      let strip = Math.min(t, left / (1 - fk));
      if (t - strip <= MIN_LAYER) strip = t; // no slivers: take the whole layer
      if (out) for (let k = 0; k < G; k++) if (k !== keep) out[k] += strip * this.frac[s * G + k];
      left -= strip * (1 - fk);
      removed += strip * (1 - fk);
      lag += strip * fk;
      if (strip === t) c--;
      else this.thick[s] = t - strip;
    }
    this.count[i] = c;
    this.recomputeTotal(i);
    // The stones left behind are a layer of their own, however thin: it builds up into an armour.
    if (lag > 0) {
      const pure = new Float64Array(G);
      pure[keep] = 1;
      this.pushLayer(i, lag, pure, lagEpoch);
    }
    return removed;
  }

  /** Share of class `keep` in the soil `winnow` would wash out next: the top layer not pure `keep`. */
  stripFrac(i: number, keep: number): number {
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0; c--, s--) {
      const f = this.frac[s * G + keep];
      if (f <= 1 - 1e-6) return f;
    }
    return 0;
  }

  /**
   * Class fractions of the top `depth` of soil (m), thickness-weighted across the layers it spans,
   * into out (sand if bare). Returns the thickness they cover (less than `depth` on thin soil).
   */
  surfaceFracs(i: number, depth: number, out: Float64Array | Float32Array): number {
    for (let k = 0; k < G; k++) out[k] = 0;
    let left = depth;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0 && left > 0; c--, s--) {
      const part = this.thick[s] < left ? this.thick[s] : left;
      left -= part;
      for (let k = 0; k < G; k++) out[k] += part * this.frac[s * G + k];
    }
    const inside = depth - left;
    if (inside > 0) for (let k = 0; k < G; k++) out[k] /= inside;
    else out[0] = 1;
    return inside;
  }

  /**
   * Share of the top `depth` of soil (m) that is clay laid down before the game began (epoch 0):
   * consolidated over centuries, unlike fresh mud. Thickness-weighted, so a skin of new silt over
   * it dilutes it until the flow strips the skin away.
   */
  consolidatedClay(i: number, depth: number): number {
    let left = depth;
    let clay = 0;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0 && left > 0; c--, s--) {
      const part = this.thick[s] < left ? this.thick[s] : left;
      left -= part;
      if (this.epoch[s] === 0) clay += part * this.frac[s * G + CLAY];
    }
    return depth > left ? clay / (depth - left) : 0;
  }

  /**
   * Depth below the surface (m) of the first layer laid down before the game began with at least
   * `clay` clay in it; Infinity if there is none.
   */
  depthToOldClay(i: number, clay: number): number {
    let depth = 0;
    for (let c = this.count[i] - 1, s = i * this.maxLayers + c; c >= 0; c--, s--) {
      if (this.epoch[s] === 0 && this.frac[s * G + CLAY] >= clay) return depth;
      depth += this.thick[s];
    }
    return Infinity;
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
