import type { Simulation } from "./simulation";
import { GRAIN_CLASSES, ORGANIC } from "./params";
import { GRASS, PLANT_TYPES } from "./vegetation";
import { type SalmonSurvey, surveySalmon } from "./salmon";

const DAY = 86400;
/** A plant type has a stand on a cell when it fills this share of the ground there (as the plants overlay's floor). */
export const STAND = 0.12;
/** A storm's surge (m³/s) down to which a salmon creek counts as back at base flow. */
const SURVEY_SURGE = 0.16;
/** Solver time (s) after the dry clock before the water reads true (Simulation.solvedFor). */
const SURVEY_SETTLE = 1800;

/**
 * Restoration scoreboard, in the spirit of the design doc: how much is alive compared with
 * the start, whether the water table is rising, how much water soaked in to recharge it, and
 * how much soil has been carried away.
 *
 * The headline is woody biomass (shrubs and trees): annual grass booms after every storm and
 * cures in drought, so it would swamp the lasting change. Grass is reported on its own.
 */
export class Metrics {
  /** Woody (shrub, willow and tree) biomass now (kg). */
  biomass = 0;
  /** Woody biomass at the start (kg). */
  biomassStart = 0;
  /** Grass biomass now (kg). */
  grass = 0;
  /** Peat on the map (m³), now and at the start. */
  peat = 0;
  peatStart = 0;
  /**
   * Organic matter in the soil of the project area (or the whole map without one), m³ of solid
   * organic: the peat itself, measured so it changes smoothly as peat rots or grows.
   */
  organic = 0;
  /** `organic` once a day since the start (m³), oldest first. */
  private readonly organicDaily: number[] = [];
  /** `soilLost` once a day since the start (m³), oldest first. */
  private readonly soilDaily: number[] = [];
  /** Living biomass per plant type now (kg). */
  readonly byType: number[] = PLANT_TYPES.map(() => 0);
  /** Living biomass per plant type at the start (kg). */
  readonly byTypeStart: number[] = PLANT_TYPES.map(() => 0);
  /** Mean water-table rise since the start (m). */
  waterTableChange = 0;
  /** Water that has percolated toward the water table since the start (m³). */
  recharge = 0;
  /** Net soil lost from the map since the start (m³): sediment carried out minus what floods
   *  brought in, less the humus plants have built into the topsoil (litter and fallen wood
   *  worked in, minus what has rotted). Negative when the land is gaining soil. */
  soilLost = 0;
  /** Discharge leaving the map right now (m³/s). */
  outflow = 0;
  /** Mean vegetation cover (0..1). */
  cover = 0;
  /** Mean organic fraction of the topsoil (0..1): how healthy the soil is. */
  humus = 0;
  /** Topsoil organic fraction at the start. */
  humusStart = 0;
  /**
   * Over the project area (Scenario.focus), or the whole map without one: mean depth to the
   * water table (m, 0 where it stands at or above the ground), and per plant type the mean cover
   * (occupancy, 0..1) and biomass (kg); now and at the start.
   */
  focusDepth = 0;
  focusDepthStart = 0;
  readonly focusCover: number[] = PLANT_TYPES.map(() => 0);
  readonly focusCoverStart: number[] = PLANT_TYPES.map(() => 0);
  readonly focusKg: number[] = PLANT_TYPES.map(() => 0);
  readonly focusKgStart: number[] = PLANT_TYPES.map(() => 0);
  /**
   * Per plant type, the share of the project area (or map) where it has a stand of its own:
   * filling at least STAND of the ground, whether or not taller plants or green grass hide it.
   */
  readonly focusStands: number[] = PLANT_TYPES.map(() => 0);
  /**
   * On a salmon creek, what it offers the fish (salmon.ts), now and at the start. The goals read
   * the creek at base flow, as the hydraulic solver runs it: surveyed every ten simulated minutes
   * of a storm's tail, once its surge has risen above SURVEY_SURGE and fallen back to it (and
   * the solver has run for SURVEY_SETTLE), and held from the last survey
   * through the dry spells between (the dry clock's routed water is too rough to judge by).
   * Null until the first such survey.
   */
  salmon: SalmonSurvey | null = null;
  salmonStart: SalmonSurvey | null = null;
  private salmonAt = -Infinity;
  /** Whether the solver's current run has seen a storm's surge yet (none before it ran the creek in full). */
  private crested = false;
  private solvedWas = 0;
  private readonly focusCells: number[] = [];
  private readonly allCells: number[] = [];
  /** Simulation time at the baseline (s). */
  private startTime = 0;
  private headStart = 0;
  private rechargeStart = 0;
  private soilLostStart = 0;

  constructor(
    private readonly sim: Simulation,
    private readonly focus: Uint8Array | null = null,
    private readonly fish = false,
  ) {
    if (focus) for (let i = 0; i < focus.length; i++) if (focus[i]) this.focusCells.push(i);
    this.reset();
  }

  /** Whether the goals have a project area to measure. */
  get hasFocus(): boolean {
    return this.focusCells.length > 0;
  }

  /** Make the current state the baseline (e.g. once the map has settled after warm-up). */
  reset(): void {
    const { hydrology } = this.sim;
    this.biomassStart = this.woody();
    this.headStart = this.meanHead();
    this.rechargeStart = hydrology.budget.recharge;
    this.soilLostStart = this.netExport();
    this.humusStart = this.meanHumus();
    this.peatStart = this.peatVolume();
    this.startTime = this.sim.time;
    this.organicDaily.length = 0;
    this.soilDaily.length = 0;
    this.update();
    for (let k = 0; k < PLANT_TYPES.length; k++) {
      this.byTypeStart[k] = this.byType[k];
      this.focusCoverStart[k] = this.focusCover[k];
      this.focusKgStart[k] = this.focusKg[k];
    }
    this.focusDepthStart = this.focusDepth;
    // The baseline survey is the first one made of solved water (now, or at the next storm's tail).
    this.salmonStart = this.salmon;
  }

  update(): void {
    const { world, hydrology, vegetation } = this.sim;
    this.biomass = this.woody();
    this.grass = vegetation.total(GRASS);
    for (let k = 0; k < PLANT_TYPES.length; k++) this.byType[k] = vegetation.total(k);
    this.waterTableChange = this.meanHead() - this.headStart;
    this.recharge = hydrology.budget.recharge - this.rechargeStart;
    this.soilLost = this.netExport() - this.soilLostStart;
    this.outflow = this.instantOutflow();
    let cover = 0;
    for (let i = 0; i < world.cells; i++) cover += world.cover[i];
    this.cover = cover / world.cells;
    this.humus = this.meanHumus();
    this.peat = this.peatVolume();
    this.updateFocus();
    this.organic = this.organicVolume();
    if (this.sim.solvedFor < this.solvedWas) this.crested = false;
    this.solvedWas = this.sim.solvedFor;
    if (this.sim.world.surge > SURVEY_SURGE) this.crested = true;
    if (this.fish && this.crested && this.sim.solvedFor >= SURVEY_SETTLE && this.sim.world.surge <= SURVEY_SURGE && this.sim.time - this.salmonAt >= 600) {
      this.salmon = surveySalmon(world, vegetation, this.focus);
      this.salmonAt = this.sim.time;
      this.salmonStart ??= this.salmon;
    }
    // A sample per day (the dry clock steps a day at a time; the wet clock many times a day).
    while (this.organicDaily.length <= (this.sim.time - this.startTime) / DAY) this.organicDaily.push(this.organic);
    while (this.soilDaily.length <= (this.sim.time - this.startTime) / DAY) this.soilDaily.push(this.soilLost);
  }

  /** Soil lost over the last `days` (m³, as `soilLost`), or since the start until there is that much history. */
  soilLostOver(days: number): number {
    const n = this.soilDaily.length;
    return n > days ? this.soilLost - this.soilDaily[n - 1 - days] : this.soilLost;
  }

  /** Change in the project area's organic matter over the last `days` (m³), or NaN until there is that much history. */
  peatChange(days: number): number {
    const n = this.organicDaily.length;
    return n > days ? this.organic - this.organicDaily[n - 1 - days] : NaN;
  }

  private organicVolume(): number {
    const soil = this.sim.world.soil;
    const L = soil.maxLayers;
    let s = 0;
    const add = (i: number) => {
      for (let c = 0, slot = i * L; c < soil.count[i]; c++, slot++) s += soil.thick[slot] * soil.frac[slot * GRAIN_CLASSES + ORGANIC];
    };
    if (this.focusCells.length > 0) for (const i of this.focusCells) add(i);
    else for (let i = 0; i < soil.cells; i++) add(i);
    const dx = this.sim.world.params.dx;
    return s * dx * dx;
  }

  private updateFocus(): void {
    const { world, groundwater, vegetation } = this.sim;
    // Without a project area, the whole map (for the plants' cover; nothing reads the depth).
    if (this.focusCells.length === 0 && this.allCells.length === 0) for (let i = 0; i < world.cells; i++) this.allCells.push(i);
    const cells = this.focusCells.length > 0 ? this.focusCells : this.allCells;
    const area = world.params.dx * world.params.dx;
    let depth = 0;
    for (const i of cells) depth += Math.max(0, groundwater.depthToWater(i));
    this.focusDepth = depth / cells.length;
    for (let k = 0; k < PLANT_TYPES.length; k++) {
      const b = vegetation.biomass[k];
      const full = PLANT_TYPES[k].maxBiomass;
      let cover = 0;
      let kg = 0;
      let stands = 0;
      for (const i of cells) {
        const o = Math.min(1, b[i] / full);
        cover += o;
        kg += b[i];
        if (o >= STAND) stands++;
      }
      this.focusCover[k] = cover / cells.length;
      this.focusStands[k] = stands / cells.length;
      this.focusKg[k] = kg * area;
    }
  }

  /** Peat volume (m³): organic layers at the top of the soil, as vegetation last measured them. */
  private peatVolume(): number {
    const peat = this.sim.vegetation.peat;
    let s = 0;
    for (let i = 0; i < peat.length; i++) s += peat[i];
    const dx = this.sim.world.params.dx;
    return s * dx * dx;
  }

  /** Mean topsoil organic fraction over cells that have soil. */
  private meanHumus(): number {
    const soil = this.sim.world.soil;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < soil.cells; i++) {
      if (soil.count[i] === 0) continue;
      sum += soil.topsoilFrac(i, ORGANIC);
      n++;
    }
    return n > 0 ? sum / n : 0;
  }

  private netExport(): number {
    const { flow, hydrology, vegetation } = this.sim;
    const built = vegetation.organicBudget.litter - vegetation.organicBudget.decomposed;
    return flow.outflow.sediment.reduce((a, b) => a + b, 0) - hydrology.budget.sedimentIn - built;
  }

  private woody(): number {
    const v = this.sim.vegetation;
    let s = 0;
    for (let k = 0; k < PLANT_TYPES.length; k++) if (PLANT_TYPES[k].stemMass > 0) s += v.total(k);
    return s;
  }

  /** Woody biomass change since the start, as a fraction of the starting amount. */
  get biomassChange(): number {
    return this.biomassStart > 0 ? this.biomass / this.biomassStart - 1 : 0;
  }

  private meanHead(): number {
    const h = this.sim.groundwater.head;
    let s = 0;
    for (let b = 0; b < h.length; b++) s += h[b];
    return s / h.length;
  }

  private instantOutflow(): number {
    const { width: W, height: H, qx, qy, params } = this.sim.world;
    let q = 0;
    for (let y = 0; y < H; y++) q += Math.max(0, -qx[y * (W + 1)]) + Math.max(0, qx[y * (W + 1) + W]);
    for (let x = 0; x < W; x++) q += Math.max(0, -qy[x]) + Math.max(0, qy[H * W + x]);
    return q * params.dx;
  }
}
