import type { World } from "./world";

const MM_PER_HOUR = 1 / 3.6e6; // m/s

/** Rain intensity for each player-selectable level (m/s). */
export const RAIN_LEVELS = [0, 8 * MM_PER_HOUR, 35 * MM_PER_HOUR] as const;
export type RainLevel = 0 | 1 | 2;

const STORM_RAIN = 110 * MM_PER_HOUR;
const STORM_SECONDS = 600;
/** Peak multiplier on spring/creek discharge during a storm flood. */
const STORM_FLOOD = 4;

/**
 * Player-driven weather: a steady rain level plus optional storms (a cloudburst with a
 * flood pulse on the creek) that ramp up, peak, and taper off.
 */
export class Weather {
  rainLevel: RainLevel = 0;
  private stormLeft = 0;

  constructor(private readonly world: World) {}

  get storming(): boolean {
    return this.stormLeft > 0;
  }

  /** Fraction of peak storm intensity right now (0..1), a smooth bump over the storm. */
  get stormIntensity(): number {
    if (this.stormLeft <= 0) return 0;
    const t = 1 - this.stormLeft / STORM_SECONDS;
    return Math.sin(Math.PI * t) ** 0.6;
  }

  startStorm(): void {
    this.stormLeft = STORM_SECONDS;
  }

  /** Advance by simulated seconds and apply rain and inflow scaling to the world. */
  update(dt: number): void {
    if (this.stormLeft > 0) this.stormLeft = Math.max(0, this.stormLeft - dt);
    const s = this.stormIntensity;
    this.world.rainRate = Math.max(RAIN_LEVELS[this.rainLevel], STORM_RAIN * s);
    this.world.inflowScale = 1 + (STORM_FLOOD - 1) * s;
  }

  /** Rain intensity relative to a heavy storm, for visuals (0..1). */
  get visualIntensity(): number {
    return Math.min(1, this.world.rainRate / STORM_RAIN);
  }
}
