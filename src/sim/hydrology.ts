import { GRAIN_CLASSES } from "./params";
import type { ActiveRegion } from "./active";
import type { World } from "./world";

/** Cumulative water budget terms (m³). */
/** Time for standing water to mix through the soaked root zone under it (s). */
export const POREWATER_MIXING = 10 * 86400;

export interface WaterBudget {
  rain: number;
  sources: number;
  /** Surface water that soaked into the ground (to the root zone or straight past it). */
  infiltrated: number;
  /** Open-water evaporation. */
  evaporated: number;
  /** Evaporation from bare moist soil. */
  soilEvaporation: number;
  /** Water that drained below the root zone toward the water table. */
  recharge: number;
  /** Sediment (solid volume) carried in by inlet surges. */
  sedimentIn: number;
}

/**
 * Vertical water exchange: rain, sources and storm surges, infiltration into a root-zone
 * bucket, percolation past it to the water table, and evaporation driven by the season's PET.
 * Plant transpiration is handled by the vegetation model.
 *
 * Every term is clamped to what's available, so the same steps work for a sub-second
 * flood substep and for a whole dry-season day.
 */
export class HydrologySolver {
  readonly budget: WaterBudget = { rain: 0, sources: 0, infiltrated: 0, evaporated: 0, soilEvaporation: 0, recharge: 0, sedimentIn: 0 };
  /** Simulated time since soil-moisture processes were last applied (s). */
  private soilClock = 0;

  private readonly infiltrationCache: Float32Array;
  private readonly capacityCache: Float32Array;
  private cacheStale = true;
  /** Cells with held-back seepage still to come up (World.seepLeft), found again after `seepChanged`. */
  private seeping: number[] = [];
  private seepStale = true;

  constructor(private readonly world: World) {
    this.infiltrationCache = new Float32Array(world.cells);
    this.capacityCache = new Float32Array(world.cells);
  }

  /**
   * Depth (m) from the ground down to the water table at cell i, perched or regional (negative:
   * the table stands above the ground), when the map has an aquifer to ask (Simulation sets it).
   */
  tableDepth: ((i: number) => number) | null = null;

  /**
   * Saturated infiltration rate at cell i (m/s): soil texture, boosted by roots and burrows. Ground
   * the water table has already reached is full: nothing more soaks in there (water standing in a
   * pond over a high table stays in the pond, rather than draining into the ground and seeping
   * back up somewhere else).
   */
  infiltrationRate(i: number): number {
    const w = this.world;
    if (this.tableDepth && this.tableDepth(i) <= 0) return 0;
    let rate = 0;
    for (let k = 0; k < GRAIN_CLASSES; k++) rate += w.soil.topFrac(i, k) * w.params.infiltration[k];
    return rate * (1 + w.params.vegInfiltration * w.cover[i]);
  }

  /**
   * Soil properties change slowly (erosion, litter, plant cover) but a rainstorm visits every
   * cell every substep, so per-cell infiltration rate and root-zone capacity are cached and
   * refreshed with the slow soil processes, or right away after an edit.
   */
  soilChanged(): void {
    this.cacheStale = true;
  }

  /** Held-back seepage was added or cleared (World.seepLeft). */
  seepChanged(): void {
    this.seepStale = true;
  }

  private refreshCache(): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) {
      this.infiltrationCache[i] = w.soil.count[i] > 0 ? this.infiltrationRate(i) : 0;
      this.capacityCache[i] = w.moistureCapacityAt(i);
    }
    this.cacheStale = false;
  }

  /**
   * Surface exchange for `dt` seconds: sources, rain, infiltration of standing water and
   * open-water evaporation. Without rain only cells in `region` can hold water, so only those
   * are visited; rain wets every cell (excess rain joins the region on the next substep). Root-zone drainage and soil evaporation are slower; they accumulate and are
   * applied by `soilStep`.
   */
  /**
   * `sources` false leaves point sources out: the dry clock routes them downhill instead of
   * dumping a day's flow into one cell.
   */
  step(dt: number, region: ActiveRegion | null = null, sources = true): void {
    if (this.cacheStale) this.refreshCache();
    const w = this.world;
    const p = w.params;
    const area = p.dx * p.dx;
    const rain = w.rainRate * dt;
    const openEvap = w.pet * p.openWaterEvaporation * dt;
    let infiltrated = 0;
    let evaporated = 0;
    let recharged = 0;

    for (const s of sources ? w.sources : []) {
      if (s.x < 0 || s.y < 0 || s.x >= w.width || s.y >= w.height) continue;
      const surge = s.inlet ? w.surge * (s.share ?? 1) * dt : 0;
      const volume = s.rate * dt + surge;
      const i = w.index(s.x, s.y);
      // Creek and spring water has come through mineral ground.
      w.addWater(i, volume / area, 1);
      this.budget.sources += volume;
      if (surge > 0) {
        for (let k = 0; k < GRAIN_CLASSES; k++) {
          const solid = surge * w.surgeLoad(k);
          w.sediment[i * GRAIN_CLASSES + k] += solid / area;
          this.budget.sedimentIn += solid;
        }
      }
    }

    // Held-back seepage comes up at its steady rate.
    if (this.seepStale) {
      this.seeping = [];
      for (let i = 0; i < w.cells; i++) if (w.seepLeft[i] > 0) this.seeping.push(i);
      this.seepStale = false;
    }
    for (const i of this.seeping) {
      const up = Math.min(w.seepLeft[i], w.seepRate[i] * dt);
      w.addWater(i, up, w.seepShare[i]);
      w.seepLeft[i] -= up;
    }

    const W = w.width;
    const everywhere = rain > 0 || region === null;
    for (let y = 0; y < w.height; y++) {
      const x0 = everywhere ? 0 : region.lo[y];
      const x1 = everywhere ? W - 1 : region.hi[y];
      for (let i = y * W + x0, end = y * W + x1; i <= end; i++) {
        let water = w.water[i] + rain;
        if (water <= 0) continue;
        // Rain dilutes the mineral water; soaking in and evaporating leave the share as it is.
        const solute = w.solute[i];
        const share = solute > 0 ? Math.min(1, solute / water) : 0;
        if (w.soil.count[i] > 0) {
          const amount = Math.min(water, this.infiltrationCache[i] * dt);
          const toRoots = Math.max(0, Math.min(amount, this.capacityCache[i] - w.moisture[i]));
          water -= amount;
          w.soakSoil(i, toRoots, share);
          infiltrated += amount;
          const down = amount - toRoots; // root zone full: the rest percolates straight through
          if (down > 0) {
            w.recharge[i] += down;
            recharged += down;
          }
        }
        const e = water < openEvap ? water : openEvap;
        w.water[i] = water - e;
        if (solute > 0) w.solute[i] = share * (water - e);
        // Water on the ground mixes into the soaked soil under it, even where none soaks in.
        if (water > 0) {
          const into = Math.max(share, w.soakMineral[i]);
          w.soilMineral[i] += (into - w.soilMineral[i]) * Math.min(1, dt / POREWATER_MIXING);
        }
        evaporated += e;
      }
    }
    this.budget.rain += rain * w.cells * area;
    this.budget.infiltrated += infiltrated * area;
    this.budget.evaporated += evaporated * area;
    this.budget.recharge += recharged * area;
    this.soilClock += dt;
  }

  /** Apply root-zone drainage (to recharge) and bare-soil evaporation for the time since the last call. */
  soilStep(): void {
    const dt = this.soilClock;
    this.soilClock = 0;
    if (dt <= 0) return;
    // The soil has had time to change (erosion, litter, plant cover): re-read it.
    this.refreshCache();
    const w = this.world;
    const p = w.params;
    const area = p.dx * p.dx;
    const drain = Math.min(1, p.drainageRate * dt);
    const soilEvap = w.pet * p.bareSoilEvaporation * dt;
    let soilEvaporated = 0;
    let recharged = 0;
    for (let i = 0; i < w.cells; i++) {
      let m = w.moisture[i];
      if (m <= 0) continue;
      const cap = this.capacityCache[i];
      const fieldCap = p.fieldCapacity * cap;
      if (m > fieldCap) {
        const d = (m - fieldCap) * drain;
        m -= d;
        w.recharge[i] += d;
        recharged += d;
      }
      const e = Math.min(m, soilEvap * (m / cap) * (1 - w.cover[i]));
      w.moisture[i] = m - e;
      soilEvaporated += e;
    }
    this.budget.soilEvaporation += soilEvaporated * area;
    this.budget.recharge += recharged * area;
  }
}
