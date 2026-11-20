import type { Simulation } from "./simulation";

/**
 * Restoration scoreboard, in the spirit of the design doc: how much is alive compared with
 * the start (biomass), whether the water table is rising, how much water soaked in to
 * recharge it, and how much soil has been carried away.
 */
export class Metrics {
  /** Living biomass now (kg). */
  biomass = 0;
  /** Living biomass at the start (kg). */
  biomassStart = 0;
  /** Mean water-table rise since the start (m). */
  waterTableChange = 0;
  /** Water that has percolated toward the water table since the start (m³). */
  recharge = 0;
  /** Sediment carried out of the map since the start (m³). */
  soilLost = 0;
  /** Discharge leaving the map right now (m³/s). */
  outflow = 0;
  /** Mean vegetation cover (0..1). */
  cover = 0;
  private headStart = 0;
  private rechargeStart = 0;
  private soilLostStart = 0;

  constructor(private readonly sim: Simulation) {
    this.reset();
  }

  /** Make the current state the baseline (e.g. once the map has settled after warm-up). */
  reset(): void {
    const { hydrology, flow, vegetation } = this.sim;
    this.biomassStart = vegetation.total();
    this.headStart = this.meanHead();
    this.rechargeStart = hydrology.budget.recharge;
    this.soilLostStart = flow.outflow.sediment.reduce((a, b) => a + b, 0);
    this.update();
  }

  update(): void {
    const { world, hydrology, flow, vegetation } = this.sim;
    this.biomass = vegetation.total();
    this.waterTableChange = this.meanHead() - this.headStart;
    this.recharge = hydrology.budget.recharge - this.rechargeStart;
    this.soilLost = flow.outflow.sediment.reduce((a, b) => a + b, 0) - this.soilLostStart;
    this.outflow = this.instantOutflow();
    let cover = 0;
    for (let i = 0; i < world.cells; i++) cover += world.cover[i];
    this.cover = cover / world.cells;
  }

  /** Biomass change since the start, as a fraction of the starting biomass. */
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
