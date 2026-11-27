import { PerchedWater } from "./perched";
import type { World } from "./world";

/** Water tables shallower than this wet the root zone from below (m). */
const CAPILLARY_FRINGE = 1.2;
/** Root-zone wetness (fraction of capacity) a water table at the surface keeps up. */
const CAPILLARY_WETNESS = 0.8;
/** Time scale over which capillary rise refills the root zone (s). */
const CAPILLARY_TIME = 2 * 86400;

/** Time scale of the recent-recharge record behind the recharge overlay (s). */
export const RECHARGE_MEMORY = 10 * 86400;

/** Totals exchanged with the aquifer (m³), cumulative. */
export interface AquiferBudget {
  recharge: number;
  uptake: number;
  seepage: number;
  underflow: number;
}

/**
 * Unconfined aquifer on a coarse grid (Dupuit approximation): one hydraulic head per block of
 * FACTOR×FACTOR cells, Darcy flow between blocks with transmissivity K·(saturated thickness),
 * recharge from percolation, uptake by deep roots, and seepage to the surface wherever the
 * water table rises above the ground (springs, gaining reaches). The valley's regional
 * groundwater flows through: it enters across the upstream (north) edge and leaves across the
 * downstream (south) edge, each exchanging with a fixed regional head set from the initial state.
 */
export class Groundwater {
  static readonly FACTOR = 4;
  readonly gw: number;
  readonly gh: number;
  /** Hydraulic head (m, absolute elevation). */
  readonly head: Float32Array;
  /** Aquifer base: lowest bedrock in the block (m). */
  readonly base: Float32Array;
  readonly budget: AquiferBudget = { recharge: 0, uptake: 0, seepage: 0, underflow: 0 };
  /**
   * Water that soaked below the root zone recently at each cell (m), decaying with a
   * RECHARGE_MEMORY time scale: divide by it for a recent rate. Drives the recharge overlay.
   */
  readonly recentRecharge: Float32Array;
  /** Water perched on slow layers above the regional table, under ponds and wet ground. */
  readonly perched: PerchedWater;
  /**
   * Share of each block's water that has soaked in through mineral ground (0..1): the rest is
   * rain that soaked in through deep peat and never touched the till. Only the first brings
   * minerals up where it wells out, making a fen; a raised bog's mound is the second kind.
   */
  readonly mineral: Float32Array;
  /** Whether groundwater exchanges with the regional table across the north and south edges. */
  throughflow = true;
  /** Regional heads beyond the upstream and downstream edges (per column), from the initial state. */
  private readonly inletHead: Float32Array;
  private readonly outletHead: Float32Array;
  private readonly flux: Float32Array;
  private readonly mineralFlux: Float32Array;
  /** Per block: recharge collected this step and its mineral water (m³), and what seeped out since (m³). */
  private readonly rechargeIn: Float64Array;
  private readonly rechargeMineral: Float64Array;
  private readonly seeped: Float64Array;

  constructor(private readonly world: World) {
    const F = Groundwater.FACTOR;
    this.gw = Math.ceil(world.width / F);
    this.gh = Math.ceil(world.height / F);
    const n = this.gw * this.gh;
    this.head = new Float32Array(n);
    this.base = new Float32Array(n);
    this.inletHead = new Float32Array(this.gw);
    this.outletHead = new Float32Array(this.gw);
    this.flux = new Float32Array(n);
    this.mineralFlux = new Float32Array(n);
    this.rechargeIn = new Float64Array(n);
    this.rechargeMineral = new Float64Array(n);
    this.seeped = new Float64Array(n);
    this.mineral = new Float32Array(n).fill(1);
    this.perched = new PerchedWater(world, (i) => this.headAt(i));
    this.recentRecharge = new Float32Array(world.cells);
  }

  private get blockSize(): number {
    return Groundwater.FACTOR * this.world.params.dx;
  }

  /** Coarse block containing cell i. */
  blockOf(i: number): number {
    const F = Groundwater.FACTOR;
    const x = i % this.world.width;
    const y = (i - x) / this.world.width;
    return Math.floor(y / F) * this.gw + Math.floor(x / F);
  }

  /**
   * Set the initial water table per block from `headAt(bx, by, lowestGround)`, clamped between
   * the aquifer base and the lowest ground in the block.
   */
  initialise(headAt: (bx: number, by: number, lowestGround: number) => number): void {
    const w = this.world;
    const F = Groundwater.FACTOR;
    for (let by = 0; by < this.gh; by++) {
      for (let bx = 0; bx < this.gw; bx++) {
        let lowBed = Infinity;
        let lowGround = Infinity;
        for (let y = by * F; y < Math.min(w.height, by * F + F); y++) {
          for (let x = bx * F; x < Math.min(w.width, bx * F + F); x++) {
            const i = y * w.width + x;
            lowBed = Math.min(lowBed, w.bedrock[i]);
            lowGround = Math.min(lowGround, w.ground(i));
          }
        }
        const b = by * this.gw + bx;
        this.base[b] = lowBed;
        this.head[b] = Math.max(lowBed, Math.min(lowGround, headAt(bx, by, lowGround)));
      }
    }
    for (let bx = 0; bx < this.gw; bx++) {
      this.inletHead[bx] = this.head[bx];
      this.outletHead[bx] = this.head[(this.gh - 1) * this.gw + bx];
    }
  }

  /** Water table elevation under cell i, bilinearly interpolated between block centres. */
  headAt(i: number): number {
    return this.sample(this.head, i);
  }

  /** Share of the groundwater under cell i that came in through mineral ground (see `mineral`). */
  mineralAt(i: number): number {
    return this.sample(this.mineral, i);
  }

  /** A block field at cell i, bilinearly interpolated between block centres. */
  private sample(h: Float32Array, i: number): number {
    const F = Groundwater.FACTOR;
    const x = i % this.world.width;
    const y = (i - x) / this.world.width;
    const fx = Math.min(this.gw - 1, Math.max(0, (x + 0.5) / F - 0.5));
    const fy = Math.min(this.gh - 1, Math.max(0, (y + 0.5) / F - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(this.gw - 1, x0 + 1);
    const y1 = Math.min(this.gh - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const a = h[y0 * this.gw + x0] + (h[y0 * this.gw + x1] - h[y0 * this.gw + x0]) * tx;
    const b = h[y1 * this.gw + x0] + (h[y1 * this.gw + x1] - h[y1 * this.gw + x0]) * tx;
    return a + (b - a) * ty;
  }

  /**
   * Depth from the ground surface down to the shallowest water table at cell i, perched or
   * regional (negative = above ground). This is what roots can reach.
   */
  depthToWater(i: number): number {
    return this.world.ground(i) - Math.max(this.headAt(i), this.perched.tableAt(i));
  }

  /** Depth to the regional water table alone at cell i. */
  regionalDepth(i: number): number {
    return this.world.ground(i) - this.headAt(i);
  }

  /**
   * Capillary rise: where a water table (perched or regional) lies within CAPILLARY_FRINGE of the
   * surface it keeps the root zone damp, the more so the shallower it is, drawing on that water.
   * This is why the ground around a spring or over a shallow perched mound stays moist.
   */
  capillaryRise(dt: number): void {
    const w = this.world;
    const rate = Math.min(1, dt / CAPILLARY_TIME);
    for (let i = 0; i < w.cells; i++) {
      const d = this.depthToWater(i);
      if (d >= CAPILLARY_FRINGE || w.soil.count[i] === 0) continue;
      const target = w.moistureCapacityAt(i) * CAPILLARY_WETNESS * Math.min(1, 1 - d / CAPILLARY_FRINGE);
      const add = (target - w.moisture[i]) * rate;
      if (add <= 0) continue;
      // Wicked up through the soil, it takes on what the soil gives it: groundwater's minerals
      // reach the roots only where it wells out at the surface (Vegetation.readSoil).
      w.soakSoil(i, add, 0);
      this.drawRootWater(i, add);
    }
  }

  /** Roots take `amount` (m) of groundwater at cell i: from perched water when it is the shallower. */
  drawRootWater(i: number, amount: number): void {
    let rest = amount;
    if (this.perched.tableAt(i) > this.headAt(i)) rest -= this.perched.draw(i, rest);
    if (rest > 0) this.world.gwUptake[i] += rest;
  }

  /** Water stored in the aquifer (m³). */
  storage(): number {
    const sy = this.world.params.specificYield;
    const area = this.blockSize * this.blockSize;
    let s = 0;
    for (let b = 0; b < this.head.length; b++) s += (this.head[b] - this.base[b]) * sy * area;
    return s;
  }

  step(dt: number): void {
    const w = this.world;
    const keep = Math.exp(-dt / RECHARGE_MEMORY);
    for (let i = 0; i < w.cells; i++) this.recentRecharge[i] = this.recentRecharge[i] * keep + w.recharge[i];
    this.perched.step(dt);
    this.exchangeVertical();
    this.flowLaterally(dt);
    this.seep(dt);
  }

  /** Collect recharge and root uptake from the fine grid into block heads. */
  private exchangeVertical(): void {
    const w = this.world;
    const p = w.params;
    const cellArea = p.dx * p.dx;
    const blockArea = this.blockSize * this.blockSize;
    const sy = p.specificYield;
    const inflow = this.rechargeIn;
    const inMineral = this.rechargeMineral;
    inflow.fill(0);
    inMineral.fill(0);
    for (let i = 0; i < w.cells; i++) {
      const r = w.recharge[i];
      const u = w.gwUptake[i];
      if (r === 0 && u === 0) continue;
      const b = this.blockOf(i);
      if (r > 0) {
        inflow[b] += r * cellArea;
        inMineral[b] += r * cellArea * w.soilMineral[i];
      }
      this.head[b] += ((r - u) * cellArea) / (blockArea * sy);
      this.budget.recharge += r * cellArea;
      this.budget.uptake += u * cellArea;
      w.recharge[i] = 0;
      w.gwUptake[i] = 0;
    }
    // Recharge mixes in with what the block holds: soil water, with what it picked up. Only new
    // water mixes, though: what seeped out into a ditch since last time and soaked straight back
    // in is the block's own water going round (it would otherwise swamp the rain, a hundred to one).
    for (let b = 0; b < this.head.length; b++) {
      const added = Math.max(0, inflow[b] - this.seeped[b]);
      this.seeped[b] = 0;
      if (added <= 0) continue;
      const held = Math.max(1e-3, this.head[b] - this.base[b]) * sy * blockArea;
      this.mineral[b] = (this.mineral[b] * held + (inMineral[b] / inflow[b]) * added) / (held + added);
    }
    // Uptake can't draw the table below the aquifer base.
    for (let b = 0; b < this.head.length; b++) if (this.head[b] < this.base[b]) this.head[b] = this.base[b];
  }

  /** Explicit Darcy flow between blocks, substepped for stability, plus underflow out the south edge. */
  private flowLaterally(dt: number): void {
    const p = this.world.params;
    const { gw, gh, head, base, flux, mineral, mineralFlux } = this;
    const L = this.blockSize;
    const sy = p.specificYield;
    let tMax = 1e-9;
    for (let b = 0; b < head.length; b++) tMax = Math.max(tMax, p.hydraulicConductivity * (head[b] - base[b]));
    const stable = (0.2 * sy * L * L) / tMax;
    const steps = Math.max(1, Math.ceil(dt / stable));
    const h = dt / steps;
    const k = p.hydraulicConductivity;
    const toHead = h / (sy * L * L);

    for (let s = 0; s < steps; s++) {
      flux.fill(0);
      mineralFlux.fill(0);
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const a = y * gw + x;
          if (x < gw - 1) this.exchange(a, a + 1, k, flux);
          if (y < gh - 1) this.exchange(a, a + gw, k, flux);
        }
      }
      // Exchange with the regional water table beyond the north and south edges.
      for (let x = 0; x < gw && this.throughflow; x++) {
        const n = x;
        const qIn = k * Math.max(0, head[n] - base[n]) * (this.inletHead[x] - head[n]);
        flux[n] += qIn;
        mineralFlux[n] += qIn * (qIn > 0 ? 1 : mineral[n]); // regional groundwater is mineral
        const s = (gh - 1) * gw + x;
        const qOut = k * Math.max(0, head[s] - base[s]) * (head[s] - this.outletHead[x]);
        flux[s] -= qOut;
        mineralFlux[s] -= qOut * (qOut > 0 ? mineral[s] : 1);
        this.budget.underflow += (qOut - qIn) * h;
      }
      for (let b = 0; b < head.length; b++) {
        const held = head[b] - base[b];
        head[b] = Math.max(base[b], head[b] + flux[b] * toHead);
        // The water that flowed in mixes with what was there (outflow leaves the mix as it was).
        const now = head[b] - base[b];
        if (now > 1e-3) mineral[b] = Math.min(1, Math.max(0, (mineral[b] * held + mineralFlux[b] * toHead) / now));
      }
    }
  }

  /** Darcy discharge (m³/s) between blocks a and b across one block face, accumulated into `flux`. */
  private exchange(a: number, b: number, k: number, flux: Float32Array): void {
    const ha = this.head[a];
    const hb = this.head[b];
    // Upstream saturated thickness keeps dry cells from passing water they don't have.
    const thick = ha > hb ? ha - this.base[a] : hb - this.base[b];
    if (thick <= 0) return;
    // Face width L and distance L cancel: Q = K·thick·Δh.
    const q = k * thick * (ha - hb);
    flux[a] -= q;
    flux[b] += q;
    const m = q * (q > 0 ? this.mineral[a] : this.mineral[b]);
    this.mineralFlux[a] -= m;
    this.mineralFlux[b] += m;
  }

  /**
   * Where the water table is above the ground, water emerges as surface water, until it stands as
   * high as the table: a ditch or pond fills up to it and no further (it doesn't go on pumping the
   * aquifer out over a dam).
   */
  private seep(dt: number): void {
    const w = this.world;
    const p = w.params;
    const cellArea = p.dx * p.dx;
    const blockArea = this.blockSize * this.blockSize;
    const sy = p.specificYield;
    for (let i = 0; i < w.cells; i++) {
      const b = this.blockOf(i);
      const excess = this.head[b] - w.ground(i) - w.water[i] - w.seepLeft[i];
      if (excess <= 0) continue;
      const amount = Math.min(excess * sy, p.seepageRate * excess * dt);
      w.addWater(i, amount, this.mineral[b]);
      this.seeped[b] += amount * cellArea;
      this.head[b] -= (amount * cellArea) / (blockArea * sy);
      this.budget.seepage += amount * cellArea;
    }
  }
}
