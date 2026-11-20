import { ErosionSolver } from "./erosion";
import { FlowSolver } from "./flow";
import { HydrologySolver } from "./hydrology";
import { SlumpSolver } from "./slump";
import { Vegetation } from "./vegetation";
import type { World } from "./world";

/**
 * Advances a World through time. Surface processes subcycle at the flow solver's
 * stable timestep; mass wasting runs on its own slower clock.
 */
export class Simulation {
  readonly flow: FlowSolver;
  readonly erosion: ErosionSolver;
  readonly slump: SlumpSolver;
  readonly hydrology: HydrologySolver;
  readonly vegetation: Vegetation;

  /** Simulated seconds elapsed. */
  time = 0;
  erosionEnabled = true;
  private slumpClock = 0;
  private vegClock = 0;

  constructor(readonly world: World) {
    this.flow = new FlowSolver(world);
    this.erosion = new ErosionSolver(world);
    this.slump = new SlumpSolver(world);
    this.hydrology = new HydrologySolver(world);
    this.vegetation = new Vegetation(world);
  }

  /** Strata epoch for newly deposited material (initial terrain is epoch 0). */
  get epoch(): number {
    return 1 + Math.floor(this.time / this.world.params.epochSeconds);
  }

  /**
   * Advance by `seconds` of simulated time, or stop early after `maxSubsteps`.
   * Returns the simulated time actually advanced.
   */
  advance(seconds: number, maxSubsteps = Infinity): number {
    let done = 0;
    let steps = 0;
    while (done < seconds - 1e-9 && steps < maxSubsteps) {
      const dt = Math.min(this.flow.stableDt(), seconds - done);
      this.substep(dt);
      done += dt;
      steps++;
    }
    return done;
  }

  private substep(dt: number): void {
    this.hydrology.step(dt);
    this.flow.step(dt);
    if (this.erosionEnabled) {
      this.erosion.step(dt, this.epoch);
      this.slumpClock += dt;
      if (this.slumpClock >= this.world.params.slumpInterval) {
        this.slumpClock = 0;
        this.slump.step(this.epoch);
      }
    }
    this.vegClock += dt;
    if (this.vegClock >= this.world.params.vegInterval) {
      this.vegetation.step(this.vegClock);
      this.vegClock = 0;
    }
    this.time += dt;
  }
}
