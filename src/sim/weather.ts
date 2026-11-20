import type { StormEvent } from "./climate";
import type { World } from "./world";

const MM_PER_HOUR = 1 / 3.6e6; // m/s

/** Rain intensity for each player-selectable steady rain level (m/s). */
export const RAIN_LEVELS = [0, 8 * MM_PER_HOUR, 35 * MM_PER_HOUR] as const;
export type RainLevel = 0 | 1 | 2;

/** Rain intensity treated as "full" for visuals. */
const VISUAL_FULL_RAIN = 80 * MM_PER_HOUR;

/** Rain falls through the event, peaking early. */
function rainShape(t: number): number {
  return Math.sin(Math.PI * Math.sqrt(t)) ** 0.6;
}

/**
 * Flood hydrograph at the inlet: arrives after the rain starts (travel time from the
 * catchment), rises steeply to a peak, then recedes.
 */
function surgeShape(t: number): number {
  if (t < 0.1) return 0;
  if (t < 0.22) return (t - 0.1) / 0.12;
  return Math.exp(-4 * ((t - 0.22) / 0.78));
}

/** Applies steady player rain plus the active storm event (rain and inlet surge) to the world. */
export class Weather {
  rainLevel: RainLevel = 0;
  private event: StormEvent | null = null;
  private elapsed = 0;

  constructor(private readonly world: World) {}

  get storming(): boolean {
    return this.event !== null;
  }

  startStorm(event: StormEvent): void {
    this.event = event;
    this.elapsed = 0;
  }

  /** Advance by simulated seconds and set rain and surge on the world. */
  update(dt: number): void {
    let rain = RAIN_LEVELS[this.rainLevel];
    let surge = 0;
    const e = this.event;
    if (e) {
      this.elapsed += dt;
      const t = this.elapsed / e.duration;
      if (t >= 1) this.event = null;
      else {
        rain = Math.max(rain, e.rainPeak * rainShape(t));
        surge = e.surgePeak * surgeShape(t);
      }
    }
    this.world.rainRate = rain;
    this.world.surge = surge;
  }

  /** Rain intensity for visuals (0..1). */
  get visualIntensity(): number {
    return Math.min(1, this.world.rainRate / VISUAL_FULL_RAIN);
  }
}
