import type { World } from "./world";

/** Cumulative water budget terms (m³). */
export interface WaterBudget {
  rain: number;
  sources: number;
  infiltrated: number;
  evaporated: number;
}

/**
 * Vertical water exchange: rain, point sources, infiltration into a single-bucket vadose
 * store, soil-moisture loss, and open-water evaporation.
 */
export class HydrologySolver {
  readonly budget: WaterBudget = { rain: 0, sources: 0, infiltrated: 0, evaporated: 0 };

  constructor(private readonly world: World) {}

  step(dt: number): void {
    const w = this.world;
    const p = w.params;
    const area = p.dx * p.dx;
    const [k0, k1, k2] = p.infiltration;
    const cap = p.moistureCapacity;
    const loss = Math.min(1, p.moistureLoss * dt);
    const rain = w.rainRate * dt;
    const evap = p.evaporation * dt;
    let infil = 0;
    let evaporated = 0;

    for (const s of w.sources) {
      if (s.x < 0 || s.y < 0 || s.x >= w.width || s.y >= w.height) continue;
      const volume = s.rate * w.inflowScale * dt;
      w.water[w.index(s.x, s.y)] += volume / area;
      this.budget.sources += volume;
    }

    for (let i = 0; i < w.cells; i++) {
      let water = w.water[i] + rain;
      let m = w.moisture[i] * (1 - loss);

      if (water > 0 && w.soil.count[i] > 0 && m < cap) {
        const f0 = w.soil.topFrac(i, 0);
        const f1 = w.soil.topFrac(i, 1);
        const ks = (f0 * k0 + f1 * k1 + (1 - f0 - f1) * k2) * (1 + p.vegInfiltration * w.cover[i]);
        // Infiltration slows as the bucket fills.
        const amount = Math.min(water, ks * dt * (1 - m / cap), cap - m);
        water -= amount;
        m += amount;
        infil += amount;
      }
      if (water > 0) {
        const e = water < evap ? water : evap;
        water -= e;
        evaporated += e;
      }
      w.water[i] = water;
      w.moisture[i] = m;
    }
    this.budget.rain += rain * w.cells * area;
    this.budget.infiltrated += infil * area;
    this.budget.evaporated += evaporated * area;
  }
}
