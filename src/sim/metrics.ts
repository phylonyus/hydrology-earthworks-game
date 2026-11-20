import type { Simulation } from "./simulation";

/** Rates are averaged over this much simulated time. */
const WINDOW_S = 600;
/** Minimum simulated time between samples. */
const SAMPLE_S = 10;

interface Sample {
  time: number;
  water: number;
  sediment: number;
}

/**
 * Watershed health readouts, in the spirit of the design doc's scoreboard: discharge and
 * sediment yield leaving the valley (windowed rates), water held on the land, and plant cover.
 */
export class Metrics {
  /** Discharge leaving the domain (m³/s). */
  outflow = 0;
  /** Sediment leaving the domain (m³/h). */
  sedimentYield = 0;
  /** Mean vegetation cover (0..1). */
  cover = 0;
  /** Surface water currently on the map (m³). */
  waterOnLand = 0;
  private readonly samples: Sample[] = [];

  constructor(private readonly sim: Simulation) {
    this.sample();
  }

  /** Start a fresh averaging window from now (e.g. after warm-up). */
  reset(): void {
    this.samples.length = 0;
    this.sample();
  }

  /** Call regularly (e.g. each frame); samples only when enough sim time has passed. */
  update(): void {
    const last = this.samples[this.samples.length - 1];
    if (last && this.sim.time - last.time < SAMPLE_S) return;
    this.sample();
  }

  private instantOutflow(): number {
    const w = this.sim.world;
    const { width: W, height: H, qx, qy, params } = w;
    let q = 0;
    for (let y = 0; y < H; y++) q += Math.max(0, -qx[y * (W + 1)]) + Math.max(0, qx[y * (W + 1) + W]);
    for (let x = 0; x < W; x++) q += Math.max(0, -qy[x]) + Math.max(0, qy[H * W + x]);
    return q * params.dx;
  }

  private sample(): void {
    const { world, flow, time } = this.sim;
    const out = flow.outflow;
    const s: Sample = { time, water: out.water, sediment: out.sediment[0] + out.sediment[1] + out.sediment[2] };
    this.samples.push(s);
    while (this.samples.length > 2 && time - this.samples[1].time >= WINDOW_S) this.samples.shift();

    const first = this.samples[0];
    const span = time - first.time;
    if (span > 0) {
      this.outflow = (s.water - first.water) / span;
      this.sedimentYield = ((s.sediment - first.sediment) / span) * 3600;
    } else {
      // Until a window has accumulated, show the instantaneous outflow rather than nothing.
      this.outflow = this.instantOutflow();
    }
    let cover = 0;
    for (let i = 0; i < world.cells; i++) cover += world.cover[i];
    this.cover = cover / world.cells;
    this.waterOnLand = world.totalWater();
  }
}
