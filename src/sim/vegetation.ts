import { fbm, makeNoise2D } from "./noise";
import type { World } from "./world";

/**
 * Ground cover as a density field (0 = bare, 1 = full cover). Deliberately a single
 * functional type for now: it grows where the soil holds moisture, is scoured by fast flow,
 * and is smothered by burial. Cover feeds back into the physics via the World arrays it
 * owns: root cohesion (critical shear), roughness, and infiltration.
 */
export class Vegetation {
  /** Bed level at the last update, to detect burial. */
  private readonly lastBed: Float32Array;

  constructor(private readonly world: World) {
    this.lastBed = new Float32Array(world.cells);
    for (let i = 0; i < world.cells; i++) this.lastBed[i] = world.soilTop(i);
  }

  /** Patchy initial cover: denser on gentle ground, sparse in channels and on steep slopes. */
  seed(seed: number): void {
    const w = this.world;
    const noise = makeNoise2D(seed + 303);
    const W = w.width;
    for (let y = 0; y < w.height; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const xl = Math.max(0, x - 1);
        const xr = Math.min(W - 1, x + 1);
        const yu = Math.max(0, y - 1);
        const yd = Math.min(w.height - 1, y + 1);
        const sx = (w.ground(y * W + xr) - w.ground(y * W + xl)) / ((xr - xl) * w.params.dx);
        const sy = (w.ground(yd * W + x) - w.ground(yu * W + x)) / ((yd - yu) * w.params.dx);
        const slope = Math.hypot(sx, sy);
        const patch = 0.5 + 0.5 * fbm(noise, x / 14, y / 14, 3) + 0.25 * fbm(noise, x / 3, y / 3, 1);
        const c = patch * (1 - Math.min(1, slope / 1.2)) - 0.1;
        w.cover[i] = Math.max(0, Math.min(1, c * 1.6));
        this.lastBed[i] = w.soilTop(i);
      }
    }
  }

  /** Advance by `dt` simulated seconds (call on a slow clock). */
  step(dt: number): void {
    const w = this.world;
    const p = w.params;
    const rhoG = p.waterDensity * p.gravity;
    const n2 = p.manningSoil * p.manningSoil;
    const cap = p.moistureCapacity;
    for (let i = 0; i < w.cells; i++) {
      let c = w.cover[i];
      const bed = w.soilTop(i);
      const buried = bed - this.lastBed[i];
      this.lastBed[i] = bed;

      // Growth is logistic, limited by soil moisture; a little seed rain lets bare ground recolonise.
      const wet = Math.min(1, w.moisture[i] / (cap * 0.5));
      if (w.rock[i] < 0.05 && w.soil.count[i] > 0) {
        c += dt * p.vegGrowth * wet * (c + 0.02) * (1 - c);
      }

      // Scour by fast flow and smothering by fresh deposits.
      const h = w.surfaceDepth(i);
      if (h > p.dryDepth) {
        const u2 = w.vx[i] * w.vx[i] + w.vy[i] * w.vy[i];
        const tau = (rhoG * n2 * u2) / Math.cbrt(h);
        if (tau > p.vegScourShear) c -= dt * p.vegScourRate * (tau / p.vegScourShear - 1) * c;
        // Long inundation drowns dryland plants.
        if (h > 0.3) c -= dt * p.vegDrownRate * c;
      }
      if (buried > 0) c -= Math.min(1, buried / p.vegBurialDepth) * c;
      // Digging removes plants too.
      if (buried < -0.02) c *= 0.2;

      w.cover[i] = c < 0 ? 0 : c > 1 ? 1 : c;
    }
  }
}
