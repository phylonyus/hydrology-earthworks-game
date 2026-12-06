import type { GpuFlow } from "../gpu/gpuFlow";
import { ActiveRegion } from "./active";
import { GRAIN_CLASSES } from "./params";
import { Beavers } from "./beavers";
import { makeRng } from "./noise";
import { erodeEdgeSills, ErosionSolver } from "./erosion";
import { FlowSolver } from "./flow";
import { Groundwater } from "./groundwater";
import { HydrologySolver } from "./hydrology";
import { SlumpSolver } from "./slump";
import { SteadyRouter } from "./steadyFlow";
import { ageWoodyDebris } from "./structures";
import { Vegetation } from "./vegetation";
import type { World } from "./world";

/** Most substeps in one GPU batch. */
const MAX_GPU_BATCH = 400;
/** Erosion and deposition run once per this many flow substeps, over their combined time. */
const EROSION_STRIDE = 2;
/** Every this many slump passes, one covers the whole map instead of just around the water. */
const FULL_SLUMP_EVERY = 10;
/** Plants are updated this often (s): they change over days, and a full update is costly. */
const VEG_INTERVAL = 2 * 86400;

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
  /** WebGPU solver for the wet clock's hydraulics and erosion, when the browser has one. */
  gpu: GpuFlow | null = null;
  /** The GPU's copy needs a full upload before the next batch (new spell, slow processes ran). */
  private gpuStale = true;
  /** The slow processes ran since the last batch: the GPU needs what they changed. */
  private gpuSlowRan = false;
  /** Cells whose soil changed on the CPU since the last batch (sent to the GPU then). */
  private readonly soilTouched: Uint8Array;
  /** Dry-step scratch: surface water at the start of the step, and what emerged since (m). */
  private readonly waterBefore: Float32Array;
  private readonly loose: Float32Array;
  /** Surface water before the groundwater ran, to tell what seeped up (m). */
  private readonly preSeep: Float32Array;
  private readonly preSolute: Float32Array;
  private touchedCells: number[] = [];
  /** Recent GPU substep length, for sizing batches (s). */
  private gpuDt = 0.1;

  /** Simulated seconds elapsed. */
  time = 0;
  erosionEnabled = true;
  private slumpClock = 0;
  private slumpPasses = 0;
  private erosionClock = 0;
  private erosionSteps = 0;
  private slowClock = 0;
  /** Time since vegetation was last updated (s). */
  private vegClock = 0;

  constructor(readonly world: World) {
    this.region = new ActiveRegion(world);
    this.flow = new FlowSolver(world, this.region);
    this.erosion = new ErosionSolver(world, this.region);
    this.slump = new SlumpSolver(world);
    this.hydrology = new HydrologySolver(world);
    this.groundwater = new Groundwater(world);
    // Until a map sets one, the aquifer starts empty (water table on bedrock).
    this.groundwater.initialise(() => -Infinity);
    this.hydrology.tableDepth = (i) => this.groundwater.depthToWater(i);
    this.vegetation = new Vegetation(world, this.groundwater);
    // Seeded, so a saved game carries on as it would have.
    this.beavers = new Beavers(world, this.vegetation, makeRng(4099));
    this.steady = new SteadyRouter(world);
    this.soilTouched = new Uint8Array(world.cells);
    this.waterBefore = new Float32Array(world.cells);
    this.loose = new Float32Array(world.cells);
    this.preSeep = new Float32Array(world.cells);
    this.preSolute = new Float32Array(world.cells);
    this.slump.touched = (i) => this.touchSoil(i);
  }

  /** Note that cell i's soil, rock or plants changed on the CPU (the GPU copy must follow). */
  touchSoil(i: number): void {
    if (this.soilTouched[i]) return;
    this.soilTouched[i] = 1;
    this.touchedCells.push(i);
  }

  /** Make the GPU take a full copy of the world before its next batch. */
  invalidateGpu(): void {
    this.gpuStale = true;
  }

  /**
   * How long (s) the hydraulic solver has run the water since the dry clock last stepped (on the
   * CPU or the GPU). The dry clock's steady routing fills the channels to a rough normal depth
   * reach by reach: right in volume, too rough for a fish's eye view, until the solver has had
   * time to run it smooth.
   */
  solvedFor = 0;

  /**
   * Advance about `seconds` of the wet clock on the GPU: one batch of substeps, then the CPU's
   * share (applying erosion to the soil layers, slumping, the slow processes on their clock).
   * Returns the simulated time actually advanced.
   */
  async advanceGpu(seconds: number): Promise<number> {
    const gpu = this.gpu;
    if (!gpu) return 0;
    if (this.gpuStale) {
      gpu.upload(this.hydrology);
      this.gpuStale = false;
      this.gpuSlowRan = false;
      this.clearTouched();
    } else {
      if (this.gpuSlowRan) gpu.refreshAfterSlow(this.hydrology);
      this.gpuSlowRan = false;
      if (this.touchedCells.length > 0) gpu.refreshSoil(this.hydrology, this.touchedCells);
      this.clearTouched();
    }
    gpu.erosion = this.erosionEnabled;
    const substeps = Math.max(1, Math.min(MAX_GPU_BATCH, Math.round(seconds / this.gpuDt)));
    gpu.run(substeps);
    const r = await gpu.download(this.hydrology, this.epoch, (i) => this.touchSoil(i));
    if (r.substeps > 0) this.gpuDt = r.seconds / r.substeps;
    this.solvedFor += r.seconds;
    this.tallyGpuBudgets(r.seconds, r.outWater, r.outSediment);
    if (this.erosionEnabled && r.seconds > 0) {
      // The lips beyond the open edges wear on the CPU, from the outflow at the batch's end.
      erodeEdgeSills(this.world, r.seconds, this.world.params.maxBedChangePerStep * Math.max(1, r.substeps));
      gpu.writeEdgeSills();
    }

    if (this.erosionEnabled) {
      this.slumpClock += r.seconds;
      if (this.slumpClock >= this.world.params.slumpInterval) {
        this.slumpClock = 0;
        this.slumpPasses++;
        this.region.update();
        this.slump.step(this.epoch, this.slumpPasses % FULL_SLUMP_EVERY === 0 ? null : this.region);
      }
    }
    this.slowClock += r.seconds;
    if (this.slowClock >= this.world.params.slowInterval) {
      this.stepSlow(this.time + r.seconds, true);
      this.gpuSlowRan = true; // plants, moisture, seepage, beaver work changed
    }
    this.time += r.seconds;
    return r.seconds;
  }

  private clearTouched(): void {
    for (const i of this.touchedCells) this.soilTouched[i] = 0;
    this.touchedCells = [];
  }

  /** Budgets the CPU solvers keep themselves, for a GPU batch: inflow, rain, outflow. */
  private tallyGpuBudgets(seconds: number, outWater: number, outSediment: number[]): void {
    const w = this.world;
    const p = w.params;
    const area = p.dx * p.dx;
    const b = this.hydrology.budget;
    for (const s of w.sources) {
      const surge = s.inlet ? w.surge * (s.share ?? 1) * seconds : 0;
      b.sources += s.rate * seconds + surge;
      for (let k = 0; k < GRAIN_CLASSES; k++) b.sedimentIn += surge * w.surgeLoad(k);
    }
    b.rain += w.rainRate * seconds * w.cells * area;
    this.flow.outflow.water += outWater;
    for (let k = 0; k < GRAIN_CLASSES; k++) this.flow.outflow.sediment[k] += outSediment[k];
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
    this.solvedFor += dt;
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
    if (this.slowClock >= this.world.params.slowInterval) this.stepSlow(this.time + dt, true);
    this.time += dt;
  }

  /**
   * Advance on the dry clock, typically a day at a time: no hydraulics. Standing water soaks in
   * and evaporates, the slow processes run, and steady inflow (springs, base flow) is routed
   * downhill to top up the ponds and channels it feeds.
   */
  dryStep(dt: number, drizzle = 0): void {
    this.solvedFor = 0;
    const w = this.world;
    const before = this.waterBefore;
    const loose = this.loose;
    // Drizzle that can't soak in stands on the surface: it will run off.
    before.set(w.water);
    // Seepage still to come up from the wet clock comes up now, and runs off with the rest.
    this.releaseSeepage();
    if (drizzle > 0) this.soakIn(drizzle);
    for (let i = 0; i < w.cells; i++) loose[i] = Math.max(0, w.water[i] - before[i]);
    this.hydrology.step(dt, null, false);
    this.hydrology.soilStep();
    // Springs and base flow keep their ponds and channels full while the slow processes look on.
    this.steady.route(dt);
    before.set(w.water);
    this.slowClock += dt;
    this.stepSlow(this.time + dt);
    // Water that came up out of the ground today runs off with the drizzle to where it would go.
    for (let i = 0; i < w.cells; i++) loose[i] = Math.min(w.water[i], loose[i] + Math.max(0, w.water[i] - before[i]));
    this.steady.drain(loose, dt);
    this.time += dt;
  }

  /** Light rain (m) soaks into the soil up to its capacity; the rest stands on the surface. */
  private soakIn(rain: number): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) {
      const room = Math.max(0, w.moistureCapacityAt(i) - w.moisture[i]);
      const into = w.water[i] > w.params.dryDepth ? 0 : Math.min(room, rain);
      w.soakSoil(i, into, 0);
      w.water[i] += rain - into;
    }
    this.hydrology.budget.rain += rain * w.cells * w.params.dx * w.params.dx;
  }

  /**
   * Seepage the groundwater just let out is held back and comes up steadily over the next slow
   * interval (HydrologySolver.step lets it out): added at once, it would hit the flow as a
   * map-wide pulse every ten minutes.
   */
  private holdSeepage(): void {
    const w = this.world;
    const before = this.preSeep;
    const interval = w.params.slowInterval;
    for (let i = 0; i < w.cells; i++) {
      const up = w.water[i] - before[i];
      if (up > 0) {
        // Its mineral water comes up with it, later.
        const mineral = Math.max(0, w.solute[i] - this.preSolute[i]);
        w.seepShare[i] = (w.seepShare[i] * w.seepLeft[i] + mineral) / (w.seepLeft[i] + up);
        w.water[i] = before[i];
        w.solute[i] = this.preSolute[i];
        w.seepLeft[i] += up;
      }
      w.seepRate[i] = w.seepLeft[i] > 0 ? w.seepLeft[i] / interval : 0;
    }
    this.hydrology.seepChanged();
  }

  /** All the held-back seepage comes up now. */
  private releaseSeepage(): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) if (w.seepLeft[i] > 0) w.addWater(i, w.seepLeft[i], w.seepShare[i]);
    w.seepLeft.fill(0);
    w.seepRate.fill(0);
    this.hydrology.seepChanged();
  }

  /**
   * Groundwater, plants and beavers, caught up to `now` (the clock at the end of this step, s).
   * `gradual`: on the wet clock, hold the seepage back to come up over the next interval.
   */
  private stepSlow(now: number, gradual = false): void {
    this.world.tidySolute();
    this.hydrology.soilStep();
    if (gradual) {
      this.preSeep.set(this.world.water);
      this.preSolute.set(this.world.solute);
    }
    this.groundwater.step(this.slowClock);
    if (gradual) this.holdSeepage();
    this.groundwater.capillaryRise(this.slowClock);
    // Before vegetation, which clears the flood's peak-shear record.
    ageWoodyDebris(this.world, this.slowClock, this.epoch);
    // Plants change over days: update them every VEG_INTERVAL (floods' scour waits in peakShear).
    this.vegClock += this.slowClock;
    if (this.vegClock >= VEG_INTERVAL) {
      this.vegetation.step(this.vegClock);
      this.vegClock = 0;
    }
    this.beavers.step(this.slowClock, this.epoch, now);
    this.slowClock = 0;
  }
}
