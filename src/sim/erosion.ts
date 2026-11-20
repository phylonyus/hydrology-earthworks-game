import type { ActiveRegion } from "./active";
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
    const [tc0, tc1, tc2] = p.criticalShear;
    const [ws0, ws1, ws2] = p.settling;
    const maxChange = p.maxBedChangePerStep;
    const removed = this.removed;

    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const o = i * G;
        const s0 = sed[o];
        const s1 = sed[o + 1];
        const s2 = sed[o + 2];
        const water = w.water[i];
        const armored = w.rock[i] > ARMOR_THICKNESS;

        if (water < p.dryDepth) {
          // Water has gone: everything it carried settles out here.
          if (s0 + s1 + s2 > 0) {
            soil.deposit(i, s0, s1, s2, epoch);
            w.bedChange[i] += s0 + s1 + s2;
            sed[o] = sed[o + 1] = sed[o + 2] = 0;
          }
          continue;
        }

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
          const f0 = soil.topFrac(i, 0);
          const f1 = soil.topFrac(i, 1);
          const tauC = f0 * tc0 + f1 * tc1 + (1 - f0 - f1) * tc2 + w.cover[i] * p.vegCohesion;
          let e = (p.erodibility * Math.max(0, tau - tauC) + p.plungeErodibility * plunge) * dt;
          if (e > maxChange) e = maxChange;
          if (e > 0) {
            removed[0] = removed[1] = removed[2] = 0;
            eroded = soil.remove(i, e, removed);
            sed[o] += removed[0];
            sed[o + 1] += removed[1];
            sed[o + 2] += removed[2];
          }
        }

        // --- Deposition (from what was suspended before this step's erosion) ---
        // Turbulence keeps grains suspended: deposition falls off with shear, and stops in active plunge pools.
        if (armored || plunge > 0) {
          w.bedChange[i] -= eroded;
          continue;
        }
        const k = (dt / water) / (1 + tau / p.depositionShear);
        const d0 = Math.min(s0, s0 * ws0 * k);
        const d1 = Math.min(s1, s1 * ws1 * k);
        const d2 = Math.min(s2, s2 * ws2 * k);
        const dep = d0 + d1 + d2;
        if (dep > 0) {
          soil.deposit(i, d0, d1, d2, epoch);
          sed[o] -= d0;
          sed[o + 1] -= d1;
          sed[o + 2] -= d2;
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
    let power = 0;
    // Inflow from west (qx[fw] > 0), east (qx[fw+1] < 0), north (qy[i] > 0), south (qy[i+W] < 0).
    if (x > 0 && w.qx[fw] > 0) power += this.fallPower(i, i - 1, w.qx[fw]);
    if (x < W - 1 && w.qx[fw + 1] < 0) power += this.fallPower(i, i + 1, -w.qx[fw + 1]);
    if (y > 0 && w.qy[i] > 0) power += this.fallPower(i, i - W, w.qy[i]);
    if (y < H - 1 && w.qy[i + W] < 0) power += this.fallPower(i, i + W, -w.qy[i + W]);
    return (rhoG * power) / w.params.dx;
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
