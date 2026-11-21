import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

const G = GRAIN_CLASSES;
/** Stored water below this (m) counts as none. */
const MIN_STORED = 1e-4;
/** Soil within this depth of the surface is the root zone, handled by the moisture bucket (m). */
const ROOT_ZONE = 0.3;
/** Each step re-reads the subsurface of this fraction of rows (soil changes slowly). */
const REFRESH_STRIPES = 8;
/** Largest share of a head difference that moves between two cells per step (keeps spreading stable). */
const MAX_SPREAD = 0.1;

/** Totals exchanged by the perched zone (m³), cumulative. */
export interface PerchedBudget {
  percolation: number;
  leakage: number;
  seepage: number;
  uptake: number;
}

/**
 * Perched groundwater: water that soaks below the root zone collects above the least
 * permeable layer between there and the regional water table (a clay lens, a silty band),
 * leaks through it to the regional aquifer at that layer's conductivity, and spreads sideways
 * toward lower perched levels. Over sand it passes straight through; over clay it holds up a
 * local water table for months under and around a pond, within reach of tree roots. Where
 * it reaches the surface it seeps out.
 *
 * Works in place on `world.recharge`: percolation goes in, and what leaks through to the
 * regional aquifer this step comes out in its place.
 */
export class PerchedWater {
  /** Water held above the perching layer (m of water). */
  readonly stored: Float32Array;
  /** Top of the perching layer (m, absolute); -Infinity where nothing perches. */
  readonly floor: Float32Array;
  /** Vertical conductivity of the perching layer (m/s): how fast perched water leaks through. */
  readonly leakRate: Float32Array;
  readonly budget: PerchedBudget = { percolation: 0, leakage: 0, seepage: 0, uptake: 0 };
  private readonly flux: Float32Array;
  /** Log conductivity per class, for geometric-mean layer conductivity. */
  private readonly lnK: Float64Array;
  private stripe = 0;
  private initialised = false;

  constructor(
    private readonly world: World,
    /** Regional water table elevation under cell i. */
    private readonly regionalHead: (i: number) => number,
  ) {
    const n = world.cells;
    this.stored = new Float32Array(n);
    this.floor = new Float32Array(n).fill(-Infinity);
    this.leakRate = new Float32Array(n).fill(Infinity);
    this.flux = new Float32Array(n);
    this.lnK = Float64Array.from(world.params.conductivity, Math.log);
  }

  /** Perched water table elevation at cell i, or -Infinity if none. */
  tableAt(i: number): number {
    const s = this.stored[i];
    return s > MIN_STORED ? this.floor[i] + s / this.world.params.specificYield : -Infinity;
  }

  /** Water held in the perched zone (m³). */
  storage(): number {
    let s = 0;
    for (let i = 0; i < this.stored.length; i++) s += this.stored[i];
    return s * this.world.params.dx * this.world.params.dx;
  }

  /** Take up to `amount` (m) for roots at cell i; returns what was taken. */
  draw(i: number, amount: number): number {
    const take = Math.min(amount, this.stored[i]);
    this.stored[i] -= take;
    this.budget.uptake += take * this.world.params.dx * this.world.params.dx;
    return take;
  }

  step(dt: number): void {
    const w = this.world;
    const area = w.params.dx * w.params.dx;
    this.refreshLayers();

    // Percolation joins the perched store; where nothing perches it passes straight on.
    let percolation = 0;
    for (let i = 0; i < w.cells; i++) {
      const r = w.recharge[i];
      if (r <= 0 || this.floor[i] === -Infinity) continue;
      this.stored[i] += r;
      percolation += r;
      w.recharge[i] = 0;
    }
    this.budget.percolation += percolation * area;

    this.spread(dt);

    // Leak through the perching layer, merge where the regional table has risen to meet it,
    // and seep out where the perched table stands above the ground.
    let leaked = 0;
    let seeped = 0;
    const sy = w.params.specificYield;
    for (let i = 0; i < w.cells; i++) {
      const s = this.stored[i];
      if (s <= 0) continue;
      let out = this.regionalHead(i) >= this.floor[i] ? s : Math.min(s, this.leakRate[i] * dt);
      const excess = this.floor[i] + (s - out) / sy - w.ground(i);
      let up = 0;
      if (excess > 0) up = Math.min(s - out, excess * sy);
      if (s - out - up < MIN_STORED) out = s - up;
      this.stored[i] = s - out - up;
      w.recharge[i] += out;
      w.water[i] += up;
      leaked += out;
      seeped += up;
    }
    this.budget.leakage += leaked * area;
    this.budget.seepage += seeped * area;
  }

  /** Perched water flows sideways toward lower perched levels (never up onto a higher floor). */
  private spread(dt: number): void {
    const w = this.world;
    const p = w.params;
    const W = w.width;
    const H = w.height;
    const sy = p.specificYield;
    const flux = this.flux;
    flux.fill(0);
    const k = (p.perchedConductivity * dt) / (sy * p.dx * p.dx);
    const stored = this.stored;
    const floor = this.floor;
    const exchange = (a: number, b: number) => {
      const sa = stored[a];
      const sb = stored[b];
      if (sa <= MIN_STORED && sb <= MIN_STORED) return;
      const ha = floor[a] + sa / sy;
      const hb = floor[b] + sb / sy;
      if (ha === hb) return;
      // Off the edge of a perching layer: water runs onto ground that lets it drain down.
      if (!Number.isFinite(ha) || !Number.isFinite(hb)) {
        const from = Number.isFinite(ha) ? a : b;
        const to = from === a ? b : a;
        const move = Math.min(stored[from] * 0.25, Math.min(MAX_SPREAD, k * (stored[from] / sy)) * stored[from]);
        if (move <= 0) return;
        flux[from] -= move;
        w.recharge[to] += move;
        this.budget.leakage += move * p.dx * p.dx;
        return;
      }
      const from = ha > hb ? a : b;
      const to = ha > hb ? b : a;
      // Water above the receiving side's level (or its own floor) can move; transmissivity is
      // that of the saturated layer on the high side, capped so the update stays stable.
      const drop = Math.abs(ha - hb);
      const head = Math.min(drop, stored[from] / sy);
      const share = Math.min(MAX_SPREAD, k * (stored[from] / sy));
      const move = Math.min(stored[from] * 0.25, share * head * sy);
      if (move <= 0) return;
      flux[from] -= move;
      flux[to] += move;
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (x < W - 1) exchange(i, i + 1);
        if (y < H - 1) exchange(i, i + W);
      }
    }
    for (let i = 0; i < w.cells; i++) if (flux[i] !== 0) this.stored[i] = Math.max(0, this.stored[i] + flux[i]);
  }

  /**
   * Find each cell's perching layer: the least conductive layer between the root zone and the
   * regional water table. Rows are refreshed a stripe at a time (all at once the first time).
   */
  private refreshLayers(): void {
    const w = this.world;
    const W = w.width;
    const soil = w.soil;
    const L = soil.maxLayers;
    const start = this.initialised ? this.stripe : 0;
    const step = this.initialised ? REFRESH_STRIPES : 1;
    this.stripe = (this.stripe + 1) % REFRESH_STRIPES;
    this.initialised = true;
    for (let y = start; y < w.height; y += step) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const below = w.ground(i) - ROOT_ZONE;
        const table = this.regionalHead(i);
        let top = w.soilTop(i);
        let bestK = Infinity;
        let bestTop = -Infinity;
        for (let c = soil.count[i] - 1; c >= 0; c--) {
          const s = i * L + c;
          const bottom = top - soil.thick[s];
          if (bottom < below && top > table) {
            let lnk = 0;
            for (let k = 0; k < G; k++) lnk += soil.frac[s * G + k] * this.lnK[k];
            const kv = Math.exp(lnk);
            if (kv < bestK) {
              bestK = kv;
              bestTop = Math.min(top, below);
            }
          }
          top = bottom;
          if (top <= table) break;
        }
        // A layer that drains faster than water could ever arrive perches nothing worth keeping.
        if (bestK > w.params.perchingConductivity) {
          if (this.stored[i] > 0) w.recharge[i] += this.stored[i];
          this.stored[i] = 0;
          this.floor[i] = -Infinity;
          this.leakRate[i] = Infinity;
        } else {
          this.floor[i] = bestTop;
          this.leakRate[i] = bestK;
        }
      }
    }
  }
}
