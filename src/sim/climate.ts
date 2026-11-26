import { makeRng } from "./noise";

const MM = 0.001;
const MM_PER_HOUR = MM / 3600;
const MM_PER_DAY = MM / 86400;

/** One storm: rain over the map and a flood surge arriving at the map's inlet. */
export interface StormEvent {
  /** Peak rainfall intensity over the map (m/s). */
  rainPeak: number;
  /** Peak surge discharge entering at the inlet (m³/s). */
  surgePeak: number;
  /** Length of the event (s). */
  duration: number;
}

/** Seasonal climate: when storms come, how big they are, and how thirsty the air is. */
export interface ClimateRegime {
  name: string;
  /** Mean number of storm events per day at this day of year (0..365). */
  eventRate(doy: number): number;
  /** Draw a storm for this day of year from seeded `gauss` (standard normal) and `uniform` (0..1) draws. */
  sampleEvent(doy: number, gauss: () => number, uniform: () => number): StormEvent;
  /** Potential evapotranspiration (mm/day) at this day of year. */
  petMmPerDay(doy: number): number;
  /**
   * Light rain on dry-clock days (mm/day): drizzle and showers that soak in without running
   * off, so they need no flow simulation. Humid climates get most of their rain this way.
   */
  drizzleMmPerDay?(doy: number): number;
  /** A big storm on demand (the player's storm button). */
  bigStorm: StormEvent;
}

const inMonsoon = (doy: number) => doy >= 182 && doy < 265;
const inWinter = (doy: number) => doy >= 335 || doy < 60;

/**
 * Sonoran-style desert: summer monsoon thunderstorms bring short, violent flash floods down the
 * wash; gentle winter frontal rains; long dry spells in between. About nine events a year.
 */
export const DESERT: ClimateRegime = {
  name: "Desert",
  eventRate: (doy) => (inMonsoon(doy) ? 0.07 : inWinter(doy) ? 0.025 : 0.006),
  sampleEvent(doy, gauss, uniform) {
    if (inWinter(doy)) {
      return {
        rainPeak: 12 * Math.exp(0.4 * gauss()) * MM_PER_HOUR,
        surgePeak: clamp(1.0 * Math.exp(0.6 * gauss()), 0.2, 6),
        duration: 2400 + 1200 * uniform(),
      };
    }
    const scale = inMonsoon(doy) ? 1 : 0.5;
    return {
      rainPeak: 40 * scale * Math.exp(0.5 * gauss()) * MM_PER_HOUR,
      surgePeak: clamp(3.5 * scale * Math.exp(0.8 * gauss()), 0.3, 25),
      duration: 1200 + 1200 * uniform(),
    };
  },
  petMmPerDay: (doy) => 6.5 + 3.5 * Math.sin((2 * Math.PI * (doy - 105)) / 365),
  bigStorm: { rainPeak: 40 * MM_PER_HOUR, surgePeak: 10, duration: 2400 },
};

/** Semi-arid upland with a perennial creek: fewer, gentler storms and milder evaporation. */
export const SEMI_ARID: ClimateRegime = {
  name: "Semi-arid",
  eventRate: (doy) => (inMonsoon(doy) ? 0.04 : inWinter(doy) ? 0.03 : 0.01),
  sampleEvent: (_doy, gauss, uniform) => ({
    rainPeak: 15 * Math.exp(0.5 * gauss()) * MM_PER_HOUR,
    surgePeak: clamp(1.0 * Math.exp(0.6 * gauss()), 0.2, 5),
    duration: 1800 + 1800 * uniform(),
  }),
  petMmPerDay: (doy) => 4 + 2.5 * Math.sin((2 * Math.PI * (doy - 105)) / 365),
  bigStorm: { rainPeak: 110 * MM_PER_HOUR, surgePeak: 1.5, duration: 600 },
};

const inThaw = (doy: number) => doy >= 110 && doy < 140;
const inBorealSummer = (doy: number) => doy >= 150 && doy < 260;
const inSpring = (doy: number) => doy >= 60 && doy < 140;

/**
 * Boreal peatland: snow all winter (no runoff), a snowmelt freshet in spring that floods the
 * fens, then steady summer rains; cool, humid air evaporates little. About a dozen events a year.
 */
export const BOREAL: ClimateRegime = {
  name: "Boreal",
  eventRate: (doy) => (inThaw(doy) ? 0.05 : inBorealSummer(doy) ? 0.06 : 0.004),
  sampleEvent(doy, gauss, uniform) {
    if (inThaw(doy)) {
      // Snowmelt: little rain, a long high flow down the stream.
      return {
        rainPeak: 3 * Math.exp(0.3 * gauss()) * MM_PER_HOUR,
        surgePeak: clamp(2.5 * Math.exp(0.4 * gauss()), 0.8, 8),
        duration: 4800 + 2400 * uniform(),
      };
    }
    return {
      rainPeak: 9 * Math.exp(0.5 * gauss()) * MM_PER_HOUR,
      surgePeak: clamp(0.8 * Math.exp(0.6 * gauss()), 0.2, 4),
      duration: 2400 + 2400 * uniform(),
    };
  },
  // Cool: about 480 mm a year, frozen in winter. Rain and snow outweigh it, as they must for a
  // raised bog to grow, living on what falls on it.
  petMmPerDay: (doy) => Math.max(0.1, 1.2 + 1.8 * Math.sin((2 * Math.PI * (doy - 105)) / 365)),
  // Summer showers and autumn rain. The winter's snow (about 120 mm of water) lies until the thaw
  // and soaks in as it melts.
  drizzleMmPerDay: (doy) => (inThaw(doy) ? 4 : doy >= 140 && doy < 280 ? 2.5 : doy >= 280 && doy < 320 ? 1 : 0),
  bigStorm: { rainPeak: 30 * MM_PER_HOUR, surgePeak: 5, duration: 3600 },
};

/**
 * Temperate river floodplain: rain through the year, and big spring floods that, on a river
 * still joined to its floodplain, spill over the banks into the marshes and meadows.
 */
export const TEMPERATE: ClimateRegime = {
  name: "Temperate",
  eventRate: (doy) => (inSpring(doy) ? 0.07 : 0.035),
  sampleEvent(doy, gauss, uniform) {
    const spring = inSpring(doy) ? 2 : 1;
    return {
      rainPeak: 10 * Math.exp(0.5 * gauss()) * MM_PER_HOUR,
      surgePeak: clamp(2.5 * spring * Math.exp(0.6 * gauss()), 0.4, 20),
      duration: 2400 + 2400 * uniform(),
    };
  },
  petMmPerDay: (doy) => 2.4 + 2 * Math.sin((2 * Math.PI * (doy - 105)) / 365),
  drizzleMmPerDay: () => 1.5,
  bigStorm: { rainPeak: 35 * MM_PER_HOUR, surgePeak: 16, duration: 3600 },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Deterministic stream of storm events for a regime. Days count from the start of the game. */
export class Climate {
  private readonly rng: () => number;

  constructor(
    readonly regime: ClimateRegime,
    seed: number,
    /** Day of year at game day 0. */
    readonly startDoy: number,
  ) {
    this.rng = makeRng(seed * 2654435761);
  }

  dayOfYear(day: number): number {
    return (((this.startDoy + day) % 365) + 365) % 365;
  }

  /** Light rain (m) over one dry-clock day starting at game day `day`. */
  drizzle(day: number): number {
    return (this.regime.drizzleMmPerDay?.(this.dayOfYear(day)) ?? 0) * MM;
  }

  /** Potential evapotranspiration (m/s) on game day `day`. */
  pet(day: number): number {
    return this.regime.petMmPerDay(this.dayOfYear(day)) * MM_PER_DAY;
  }

  /** The next storm strictly after game day `day`. */
  nextEventAfter(day: number): { day: number; event: StormEvent } {
    let d = Math.floor(day) + 1;
    for (let guard = 0; guard < 3650; guard++, d++) {
      if (this.rng() < this.regime.eventRate(this.dayOfYear(d))) {
        // Storms build in the afternoon.
        const when = d + 0.5 + 0.3 * this.rng();
        const event = this.regime.sampleEvent(this.dayOfYear(d), () => this.gauss(), this.rng);
        return { day: when, event };
      }
    }
    return { day: d, event: this.regime.bigStorm };
  }

  private gauss(): number {
    const u = Math.max(1e-9, this.rng());
    const v = this.rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}
