import type { Simulation } from "./simulation";
import { ORGANIC } from "./params";
import { GRASS, PLANT_TYPES } from "./vegetation";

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
  /** Living biomass per plant type now (kg). */
  readonly byType: number[] = PLANT_TYPES.map(() => 0);
  /** Living biomass per plant type at the start (kg). */
  readonly byTypeStart: number[] = PLANT_TYPES.map(() => 0);
  /** Mean water-table rise since the start (m). */
  waterTableChange = 0;
  /** Water that has percolated toward the water table since the start (m³). */
  recharge = 0;
  /** Net sediment carried out of the map since the start (m³): outflow minus what floods
   *  brought in. Negative when the land is trapping more than it loses. */
  soilLost = 0;
  /** Discharge leaving the map right now (m³/s). */
  outflow = 0;
  /** Mean vegetation cover (0..1). */
  cover = 0;
  /** Mean organic fraction of the topsoil (0..1): how healthy the soil is. */
  humus = 0;
  /** Topsoil organic fraction at the start. */
  humusStart = 0;
  private headStart = 0;
  private rechargeStart = 0;
  private soilLostStart = 0;

  constructor(private readonly sim: Simulation) {
    this.reset();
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
    this.update();
    for (let k = 0; k < PLANT_TYPES.length; k++) this.byTypeStart[k] = this.byType[k];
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
    const { flow, hydrology } = this.sim;
    return flow.outflow.sediment.reduce((a, b) => a + b, 0) - hydrology.budget.sedimentIn;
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
