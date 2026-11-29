import type { Climate, StormEvent } from "./climate";
import type { Simulation } from "./simulation";
import { makeRng } from "./noise";
import { driftInlet } from "./terrain";
import type { Weather } from "./weather";

const DAY = 86400;
/** Surface speed (m/s) below which flood water counts as settled into ponds. */
const SETTLED_SPEED = 0.05;
/** Water counts as settled with this few cells still moving: a count, or a share of wet cells. */
const SETTLED_STRAGGLERS = 10;
const SETTLED_FRACTION = 0.005;
/** Give up waiting for water to settle this long after a storm ends (s). */
const SETTLE_TIMEOUT = 900;

export type Mode = "wet" | "dry";

export interface Advance {
  /** Simulated seconds advanced. */
  seconds: number;
  /** A wet spell (storm, steady rain) started during this advance. */
  wetStarted: boolean;
  /** The water settled and the dry clock took over during this advance. */
  wetEnded: boolean;
}

/**
 * The game calendar and its two clocks. On the wet clock (storms, steady rain) the full
 * hydraulic simulation runs in seconds. Once the storm is over and the water has settled, the
 * dry clock takes over: days pass in single steps of the slow processes (ponds soaking in,
 * groundwater, plants), with springs and base flow routed downhill to keep their ponds and
 * channels wet, until the next storm arrives. Each map's climate decides how often that is.
 */
export class Timeline {
  mode: Mode = "dry";
  /** Game days elapsed since the start. */
  day = 0;
  /**
   * Fast-forward dry spells on the dry clock, a day per step. Off, the hydraulics run through
   * them too: every second simulated, so the calendar crawls (minutes of real time per day).
   */
  fastDry = true;
  /** Run through dry spells as fast as the frame budget allows, until the next storm. */
  skipping = false;
  private next: { day: number; event: StormEvent };
  private sinceStorm = 0;
  /** The inlet moved since this was last cleared (the springs' markers should follow). */
  inletMoved = false;
  /** Dry-spell time owed but not yet simulated: dry mode steps in whole days (s). */
  private dryOwed = 0;

  constructor(
    private readonly sim: Simulation,
    private readonly weather: Weather,
    readonly climate: Climate,
  ) {
    this.next = climate.nextEventAfter(0);
    this.updatePet();
    if (this.wantsFlow()) this.mode = "wet";
  }

  get dayOfYear(): number {
    return this.climate.dayOfYear(this.day);
  }

  get year(): number {
    return 1 + Math.floor((this.climate.startDoy + this.day) / 365);
  }

  /** Days until the next scheduled storm. */
  get daysToStorm(): number {
    return Math.max(0, this.next.day - this.day);
  }

  /** A storm starts: the flood finds its way in (a drifting inlet moves), then the weather turns. */
  private beginStorm(event: StormEvent): void {
    if (driftInlet(this.sim.world, makeRng(7919 + Math.floor(this.day * 24)))) {
      this.inletMoved = true;
      this.sim.invalidateGpu();
    }
    this.weather.startStorm(event);
  }

  /** Start a storm now (the player's storm button), or the given event. */
  startStorm(event: StormEvent = this.climate.regime.bigStorm): void {
    this.beginStorm(event);
    this.mode = "wet";
    this.sinceStorm = 0;
    this.skipping = false;
  }

  /**
   * Advance by up to `wetSeconds` of simulated time in wet mode, or `dryDays` days in dry
   * mode, stopping when `budgetMs` of real time is used or the mode changes.
   */
  advance(wetSeconds: number, dryDays: number, budgetMs = Infinity): Advance {
    const start = performance.now();
    const out: Advance = { seconds: 0, wetStarted: false, wetEnded: false };
    if (this.mode === "dry" && (this.wantsFlow() || !this.fastDry)) {
      this.mode = "wet";
      this.skipping = false;
    }
    if (this.mode === "dry") this.advanceDry(this.skipping ? Infinity : dryDays * DAY, start, budgetMs, out);
    else this.advanceWet(wetSeconds, start, budgetMs, out);
    return out;
  }

  /**
   * Dry spells advance a whole day per step: a step costs the same however short it is, so
   * per-frame slivers of a day would cap the calendar at one step per frame. Time requested
   * in smaller amounts is banked until it adds up to a day (or reaches the next storm).
   */
  private advanceDry(seconds: number, start: number, budgetMs: number, out: Advance): void {
    this.dryOwed = Math.min(this.dryOwed + seconds, Math.max(seconds, DAY));
    while (performance.now() - start < budgetMs) {
      const toStorm = (this.next.day - this.day) * DAY;
      if (toStorm <= 0) {
        this.dryOwed = 0;
        this.startStorm(this.next.event);
        this.next = this.climate.nextEventAfter(this.day);
        out.wetStarted = true;
        return;
      }
      const dt = Math.min(DAY, toStorm);
      if (this.dryOwed < dt) return;
      this.dryOwed -= dt;
      this.weather.update(dt);
      this.sim.dryStep(dt, this.climate.drizzle(this.day) * (dt / DAY));
      this.passTime(dt, out);
    }
  }

  private advanceWet(seconds: number, start: number, budgetMs: number, out: Advance): void {
    while (out.seconds < seconds && performance.now() - start < budgetMs) {
      if (this.next.day <= this.day) {
        // A storm comes due even while water is still flowing (e.g. a perennial creek).
        this.beginStorm(this.next.event);
        this.next = this.climate.nextEventAfter(this.day);
        this.sinceStorm = 0;
        out.wetStarted = true;
      }
      const dt = this.sim.advance(seconds - out.seconds, 1);
      this.weather.update(dt);
      this.passTime(dt, out);
      if (!this.weather.storming) this.sinceStorm += dt;
    }
    if (this.fastDry && this.settled()) {
      this.mode = "dry";
      this.sim.flow.halt();
      // Its speeds are gone with it: nothing reads the water as solved until it runs again.
      this.sim.solvedFor = 0;
      out.wetEnded = true;
    }
  }

  /**
   * One batch of the wet clock on the GPU (see Simulation.advanceGpu): storms come due, the
   * weather moves on, and the clock switches to dry once the water settles.
   */
  async advanceWetGpu(seconds: number): Promise<Advance> {
    const out: Advance = { seconds: 0, wetStarted: false, wetEnded: false };
    if (this.next.day <= this.day) {
      this.beginStorm(this.next.event);
      this.next = this.climate.nextEventAfter(this.day);
      this.sinceStorm = 0;
      out.wetStarted = true;
    }
    const dt = await this.sim.advanceGpu(seconds);
    this.weather.update(dt);
    this.passTime(dt, out);
    if (!this.weather.storming) this.sinceStorm += dt;
    if (this.fastDry && this.settled()) {
      this.mode = "dry";
      this.sim.flow.halt();
      // Its speeds are gone with it: nothing reads the water as solved until it runs again.
      this.sim.solvedFor = 0;
      this.sim.invalidateGpu();
      out.wetEnded = true;
    }
    return out;
  }

  private passTime(dt: number, out: Advance): void {
    this.day += dt / DAY;
    out.seconds += dt;
    this.updatePet();
  }

  private updatePet(): void {
    this.sim.world.pet = this.climate.pet(this.day);
  }

  /**
   * Steady rain keeps the wet clock running. Steady inflow (springs, a creek's base flow) does
   * not: the dry clock routes it downhill.
   */
  private wantsFlow(): boolean {
    return this.weather.rainLevel > 0;
  }

  /** No storm, no rain, no inflow, and the water has stopped moving (or we've waited long enough). */
  private settled(): boolean {
    const w = this.sim.world;
    if (this.weather.storming || w.rainRate > 0 || this.wantsFlow()) return false;
    if (this.sinceStorm > SETTLE_TIMEOUT) return true;
    // A trickle through a leaky dam or off a bank shouldn't hold the whole map in wet mode.
    let wet = 0;
    let moving = 0;
    for (let i = 0; i < w.cells; i++) {
      if (w.water[i] <= w.params.dryDepth) continue;
      wet++;
      if (Math.abs(w.vx[i]) + Math.abs(w.vy[i]) > SETTLED_SPEED) moving++;
    }
    return moving <= Math.max(SETTLED_STRAGGLERS, wet * SETTLED_FRACTION);
  }
}
