import { ActiveRegion } from "./active";
import { Beavers } from "./beavers";
import { ErosionSolver } from "./erosion";
import { FlowSolver } from "./flow";
import { Groundwater } from "./groundwater";
import { HydrologySolver } from "./hydrology";
import { SlumpSolver } from "./slump";
import { SteadyRouter } from "./steadyFlow";
import { ageWoodyDebris } from "./structures";
import { Vegetation } from "./vegetation";
import type { World } from "./world";

/** Erosion and deposition run once per this many flow substeps, over their combined time. */
const EROSION_STRIDE = 2;
/** Every this many slump passes, one covers the whole map instead of just around the water. */
const FULL_SLUMP_EVERY = 10;

/**
 * Advances a World through time on several clocks. While water flows, surface processes
 * subcycle at the flow solver's stable timestep, mass wasting runs every `slumpInterval`,
 * and groundwater and vegetation every `slowInterval`. When the land is dry, `dryStep`
 * advances only the slow processes, a whole day at a time if wanted.
 */
export class Simulation {
  /** Where surface water is; surface solvers work only there. */
  readonly region: ActiveRegion;
  readonly flow: FlowSolver;
  readonly erosion: ErosionSolver;
  readonly slump: SlumpSolver;
  readonly hydrology: HydrologySolver;
  readonly groundwater: Groundwater;
  readonly vegetation: Vegetation;
  readonly beavers: Beavers;
  /** Routes steady inflow (springs, base flow) downhill on the dry clock. */
  readonly steady: SteadyRouter;

  /** Simulated seconds elapsed. */
  time = 0;
  erosionEnabled = true;
  private slumpClock = 0;
  private slumpPasses = 0;
  private erosionClock = 0;
  private erosionSteps = 0;
  private slowClock = 0;

  constructor(readonly world: World) {
    this.region = new ActiveRegion(world);
    this.flow = new FlowSolver(world, this.region);
    this.erosion = new ErosionSolver(world, this.region);
    this.slump = new SlumpSolver(world);
    this.hydrology = new HydrologySolver(world);
    this.groundwater = new Groundwater(world);
    // Until a map sets one, the aquifer starts empty (water table on bedrock).
    this.groundwater.initialise(() => -Infinity);
    this.vegetation = new Vegetation(world, this.groundwater);
    this.beavers = new Beavers(world, this.vegetation);
    this.steady = new SteadyRouter(world);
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
      this.region.update();
      const dt = Math.min(this.flow.stableDt(), seconds - done);
      this.substep(dt);
      done += dt;
      steps++;
    }
    return done;
  }

  private substep(dt: number): void {
    this.hydrology.step(dt, this.region);
    this.flow.step(dt);
    if (this.erosionEnabled) {
      // The bed changes far more slowly than the water moves: erode over every few flow steps.
      this.erosionClock += dt;
      if (++this.erosionSteps >= EROSION_STRIDE) {
        this.erosion.step(this.erosionClock, this.epoch, this.erosionSteps);
        this.erosionClock = 0;
        this.erosionSteps = 0;
      }
      this.slumpClock += dt;
      if (this.slumpClock >= this.world.params.slumpInterval) {
        this.slumpClock = 0;
        // Mostly where water is working the banks; now and then everywhere.
        this.slumpPasses++;
        this.slump.step(this.epoch, this.slumpPasses % FULL_SLUMP_EVERY === 0 ? null : this.region);
      }
    }
    this.slowClock += dt;
    if (this.slowClock >= this.world.params.slowInterval) this.stepSlow();
    this.time += dt;
  }

  /**
   * Advance on the dry clock, typically a day at a time: no hydraulics. Standing water soaks in
   * and evaporates, the slow processes run, and steady inflow (springs, base flow) is routed
   * downhill to top up the ponds and channels it feeds.
   */
  dryStep(dt: number): void {
    this.hydrology.step(dt, null, false);
    this.hydrology.soilStep();
    this.slowClock += dt;
    this.stepSlow();
    this.steady.route(dt);
    this.time += dt;
  }

  private stepSlow(): void {
    this.hydrology.soilStep();
    this.groundwater.step(this.slowClock);
    this.groundwater.capillaryRise(this.slowClock);
    // Before vegetation, which clears the flood's peak-shear record.
    ageWoodyDebris(this.world, this.slowClock, this.epoch);
    this.vegetation.step(this.slowClock);
    this.beavers.step(this.slowClock, this.epoch);
    this.slowClock = 0;
  }
}
