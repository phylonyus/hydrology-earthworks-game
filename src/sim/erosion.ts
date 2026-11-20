import type { ActiveRegion } from "./active";
import { AXIS_WIDTH, DIAG_WIDTH } from "./flow";
import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

const G = GRAIN_CLASSES;
/** Rock thicker than this fully armors the soil below it. */
export const ARMOR_THICKNESS = 0.02;

/**
 * Bed erosion and size-selective deposition.
 *
 * Erosion removes bulk soil when bed shear exceeds the soil's critical shear (Partheniades-style),
 * plus a plunge-pool term at the foot of drops so headcuts migrate instead of smearing out.
 * Deposition is per grain class at its settling velocity, so sand drops quickly near structures
 * while silt and clay settle in slack water further away.
 */
export class ErosionSolver {
  private readonly removed = new Float64Array(G);
  private readonly settled = new Float64Array(G);

  constructor(
    private readonly world: World,
    private readonly region: ActiveRegion,
  ) {}

  step(dt: number, epoch: number): void {
    const w = this.world;
    const p = w.params;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const soil = w.soil;
    const sed = w.sediment;
    const rhoG = p.waterDensity * p.gravity;
    const n2 = p.manningSoil * p.manningSoil;
    const tc = p.criticalShear;
    const ws = p.settling;
    const maxChange = p.maxBedChangePerStep;
    const removed = this.removed;
    const settled = this.settled;

    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const o = i * G;
        const water = w.water[i];
        const armored = w.rock[i] > ARMOR_THICKNESS;

        if (water < p.dryDepth) {
          // Water has gone: everything it carried settles out here.
          let load = 0;
          for (let k = 0; k < G; k++) load += sed[o + k];
          if (load > 0) {
            soil.deposit(i, sed.subarray(o, o + G), epoch);
            w.bedChange[i] += load;
            for (let k = 0; k < G; k++) sed[o + k] = 0;
          }
          continue;
        }
        // Deposition below works from what was suspended before this step's erosion.
        for (let k = 0; k < G; k++) settled[k] = sed[o + k];

        // --- Bed shear and plunge-pool turbulence ---
        const h = w.surfaceDepth(i);
        let tau = 0;
        if (h >= p.dryDepth) {
          const u2 = w.vx[i] * w.vx[i] + w.vy[i] * w.vy[i];
          tau = (rhoG * n2 * u2) / Math.cbrt(h);
        }
        const plunge = this.plungePower(i, x, y, W, W1, H, rhoG);
        if (tau > w.peakShear[i]) w.peakShear[i] = tau;

        // --- Erosion ---
        let eroded = 0;
        if (!armored && soil.count[i] > 0) {
          let tauC = w.cover[i] * p.vegCohesion;
          for (let k = 0; k < G; k++) tauC += soil.topFrac(i, k) * tc[k];
          let e = (p.erodibility * Math.max(0, tau - tauC) + p.plungeErodibility * plunge) * dt;
          if (e > maxChange) e = maxChange;
          if (e > 0) {
            removed.fill(0);
            eroded = soil.remove(i, e, removed);
            for (let k = 0; k < G; k++) sed[o + k] += removed[k];
          }
        }

        // --- Deposition ---
        // Turbulence keeps grains suspended: deposition falls off with shear, and stops in active plunge pools.
        if (armored || plunge > 0) {
          w.bedChange[i] -= eroded;
          continue;
        }
        // Plant stems calm the water near the bed and catch particles.
        const trap = 1 + p.vegSedimentTrap * w.plantRoughness[i];
        const rate = ((dt / water) * trap) / (1 + tau / p.depositionShear);
        let dep = 0;
        for (let k = 0; k < G; k++) {
          const d = Math.min(settled[k], settled[k] * ws[k] * rate);
          settled[k] = d;
          dep += d;
        }
        if (dep > 0) {
          soil.deposit(i, settled, epoch);
          for (let k = 0; k < G; k++) sed[o + k] -= settled[k];
        }
        w.bedChange[i] += dep - eroded;
      }
    }
  }

  /**
   * Stream power (W/m²) of water plunging into cell i over a step from any neighbour.
   * Uses the water-surface fall height, cushioned by the pool depth, so scour reaches an
   * equilibrium pool depth instead of drilling down without limit.
   */
  private plungePower(i: number, x: number, y: number, W: number, W1: number, H: number, rhoG: number): number {
    const w = this.world;
    const fw = y * W1 + x;
    let axis = 0;
    // Inflow from west (qx[fw] > 0), east (qx[fw+1] < 0), north (qy[i] > 0), south (qy[i+W] < 0).
    if (x > 0 && w.qx[fw] > 0) axis += this.fallPower(i, i - 1, w.qx[fw]);
    if (x < W - 1 && w.qx[fw + 1] < 0) axis += this.fallPower(i, i + 1, -w.qx[fw + 1]);
    if (y > 0 && w.qy[i] > 0) axis += this.fallPower(i, i - W, w.qy[i]);
    if (y < H - 1 && w.qy[i + W] < 0) axis += this.fallPower(i, i + W, -w.qy[i + W]);
    // ... and over the corners: from the north-west, north-east, south-west and south-east.
    let diag = 0;
    if (y > 0 && x > 0 && w.qse[i - W - 1] > 0) diag += this.fallPower(i, i - W - 1, w.qse[i - W - 1]);
    if (y > 0 && x < W - 1 && w.qsw[i - W + 1] > 0) diag += this.fallPower(i, i - W + 1, w.qsw[i - W + 1]);
    if (y < H - 1 && x > 0 && w.qsw[i] < 0) diag += this.fallPower(i, i + W - 1, -w.qsw[i]);
    if (y < H - 1 && x < W - 1 && w.qse[i] < 0) diag += this.fallPower(i, i + W + 1, -w.qse[i]);
    return (rhoG * (AXIS_WIDTH * axis + DIAG_WIDTH * diag)) / w.params.dx;
  }

  /** q·fall for unit discharge q entering pool cell i from upstream cell j, 0 if not a step. */
  private fallPower(i: number, j: number, q: number): number {
    const w = this.world;
    if (w.ground(j) - w.ground(i) < w.params.plungeMinDrop) return 0;
    const fall = w.waterLevel(j) - w.waterLevel(i);
    if (fall <= 0) return 0;
    const cushion = 1 / (1 + w.surfaceDepth(i) / fall);
    return q * fall * cushion;
  }
}
