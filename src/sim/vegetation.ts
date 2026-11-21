import { addLoose } from "./edits";
import type { Groundwater } from "./groundwater";
import { GRAIN_CLASSES, ORGANIC } from "./params";
import type { World } from "./world";

const DAY = 86400;

/** Traits of a plant functional type. Rates are per day. */
export interface PlantType {
  name: string;
  /** Biomass at full occupancy of a cell (kg/m²). */
  maxBiomass: number;
  /** Relative growth rate with ample water. */
  growth: number;
  /**
   * New plants per day under full seed pressure: herbs as a fraction of maxBiomass, woody plants
   * as seedlings per m² (each seedlingMass).
   */
  establishment: number;
  /** Relative die-back rate under full water stress. */
  dieback: number;
  /** Rooting depth (m): groundwater within reach supplies water. */
  rootDepth: number;
  /** Root-zone moisture (fraction of capacity) where water stress starts easing / is gone. */
  moistureRange: [number, number];
  /** Seedlings also need this much root-zone moisture (fraction of capacity) to establish. */
  establishMoisture: number;
  /** How much of its water can come from groundwater (0 = soil only, 1 = phreatophyte). */
  groundwaterUse: number;
  /** Contribution to ground cover per kg/m². */
  coverPerKg: number;
  /** Seed dispersal radius (cells). */
  seedRadius: number;
  /** Seeds arriving from outside the map (wind, birds, floods), as seed pressure. */
  seedRain: number;
  /** Multiple of the base scour shear the plants withstand. */
  scourTolerance: number;
  /** Fraction of PET transpired at full occupancy without stress. */
  transpiration: number;
  /** Manning's n added to flow at full occupancy: stems, trunks and the debris they catch. */
  roughness: number;
  /**
   * Woody plants only (0 for herbs): biomass of one stem in a full, mature stand (kg). Sets the
   * self-thinning line, so a dense thicket of saplings thins to this many big plants.
   */
  stemMass: number;
  /** Biomass of a new seedling (kg). */
  seedlingMass: number;
  /**
   * Years a seedling takes to reach stemMass with ample water in soil without humus (sets how
   * fast each plant can grow; humus speeds it).
   */
  maturity: number;
  /** Days of waterlogged roots (standing water or a water table at the surface) before plants suffer. */
  floodTolerance: number;
  /** Relative die-off per day once well past that. */
  floodKill: number;
}

/**
 * Plant functional types, from fast and shallow to slow and deep. Order matters: later
 * (taller) types overtop earlier ones, so they compete only with types at or after them.
 */
export const PLANT_TYPES: readonly PlantType[] = [
  {
    name: "grass",
    maxBiomass: 0.4,
    growth: 0.25,
    establishment: 0.05,
    dieback: 0.03,
    rootDepth: 0.5,
    moistureRange: [0.12, 0.6],
    establishMoisture: 0.3,
    groundwaterUse: 0,
    coverPerKg: 4,
    seedRadius: 8,
    seedRain: 0.03, // a persistent soil seed bank: annuals germinate after good rains
    scourTolerance: 1,
    transpiration: 0.8,
    roughness: 0.03,
    stemMass: 0,
    seedlingMass: 0,
    maturity: 0,
    floodTolerance: 20,
    floodKill: 0.05,
  },
  {
    name: "shrub",
    maxBiomass: 2.5,
    growth: 0.004,
    establishment: 0.0008,
    dieback: 0.0005, // creosote and saltbush sit out droughts
    rootDepth: 3.5,
    moistureRange: [0.04, 0.35],
    establishMoisture: 0.35,
    groundwaterUse: 0.5,
    coverPerKg: 0.7,
    seedRadius: 4,
    seedRain: 0.003,
    scourTolerance: 2.5,
    transpiration: 0.5,
    roughness: 0.08,
    stemMass: 12,
    seedlingMass: 0.02,
    maturity: 10,
    floodTolerance: 15,
    floodKill: 0.05,
  },
  {
    name: "tree",
    maxBiomass: 20,
    growth: 0.008,
    establishment: 0.03,
    dieback: 0.006,
    rootDepth: 4.5,
    moistureRange: [0.5, 1],
    establishMoisture: 0.45, // moist bars for the week after a flood, longer by ponds
    groundwaterUse: 1,
    coverPerKg: 0.15,
    seedRadius: 5,
    seedRain: 0.02, // cottonwood/willow fluff arrives on wind and floods
    scourTolerance: 4,
    transpiration: 1,
    roughness: 0.2, // a riparian thicket: water slows right down and goes around
    stemMass: 1200, // a ~13 m cottonwood: ~170 trees/ha in a full stand
    seedlingMass: 0.05,
    maturity: 40, // on bare sand; ~25 years in humus-rich soil
    floodTolerance: 60, // a season of flooded roots; a permanent pond kills them
    floodKill: 0.02,
  },
];

/** Plants can root in a rock pile once sediment fills this much of its voids. */
const ROOTABLE_FILL = 0.6;

/** How often surface litter rots and topsoil humus decomposes (s). */
const ORGANIC_INTERVAL = 4 * DAY;

/** Occupancy at which a stand is fully rooted and reaches its full scour tolerance. */
const ESTABLISHED = 0.25;

/** The self-thinning line (Yoda's -3/2 law): stems/m² ≤ (K / biomass)², with K set by stemMass. */
const THINNING = PLANT_TYPES.map((t) => (t.stemMass > 0 ? t.stemMass * Math.pow(t.maxBiomass / t.stemMass, 1.5) : 0));
/**
 * How fast one plant can grow: dm/dt = rate·m^¾ (kg/day), the metabolic scaling of growth with
 * size, calibrated so a seedling reaches stemMass in `maturity` years.
 */
const STEM_GROWTH = PLANT_TYPES.map((t) =>
  t.stemMass > 0 ? (4 * (Math.pow(t.stemMass, 0.25) - Math.pow(t.seedlingMass, 0.25))) / (t.maturity * 365) : 0,
);
/** No plant grows past this multiple of its type's stemMass. */
const MAX_STEM = 2;
/** Mass of a thinned-out stem, as a share of the mean: competition kills plants of every size. */
const SUPPRESSED = 1;
/** Dead trees with stems at least this big stand as snags (kg). */
const SNAG_MIN = 30;
/** Snags fall at this rate (per year); half of a fallen snag lies as logs, half rots as litter. */
const SNAG_FALL = 0.2;
const YEAR_DAYS = 365;
/** Bulk of fallen logs (kg of wood per m³ of debris, voids included). */
export const LOG_BULK = 500 * (1 - 0.6);

/**
 * Stems for a stand of `biomass` (kg/m²) of a woody type with no history: mature, scattered
 * plants when sparse, closing to the thinning line when dense.
 */
export function initialStems(k: number, biomass: number): number {
  const t = PLANT_TYPES[k];
  if (t.stemMass <= 0 || biomass <= 0) return 0;
  return Math.min((THINNING[k] / biomass) ** 2, biomass / (0.3 * t.stemMass));
}

export const GRASS = 0;
export const SHRUB = 1;
export const TREE = 2;

const smoothstep = (lo: number, hi: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/**
 * Vegetation as biomass density fields, one per functional type. Plants grow where water is
 * available (root-zone moisture, or groundwater within rooting depth), spread by seed from
 * neighbours, die back under drought, and are scoured, drowned, or buried by floods. They
 * transpire, drawing down soil moisture and the water table, and feed back into the physics
 * through ground cover (roughness, root cohesion, infiltration).
 */
export class Vegetation {
  /** Biomass per type (kg/m²). */
  readonly biomass: Float32Array[];
  /** Stem density per type (stems/m²; woody types only): biomass / stems is the mean plant size. */
  readonly stems: Float32Array[];
  /** Standing dead trees: biomass (kg/m²) and stems (stems/m²). They fall as logs over years. */
  readonly snags: Float32Array;
  readonly snagStems: Float32Array;
  /** Days the roots have been waterlogged (falls again as the ground drains). */
  readonly waterlogged: Float32Array;
  /** Water status of the herbaceous layer (0..1): how green it looks. */
  readonly vigor: Float32Array;
  /**
   * Dead plant matter on the surface (kg/m²): cured grass and fallen leaves. It rots into the
   * topsoil over months, and floods sweep it up into their organic load.
   */
  readonly litter: Float32Array;
  /** Per-step caches: topsoil organic fraction and root-zone water capacity (m). */
  private readonly humus: Float32Array;
  private readonly capacity: Float32Array;
  /** Time since litter and humus were last updated (s). */
  private organicClock = 0;
  /** Bed level at the last update, to detect burial and digging. */
  private readonly lastBed: Float32Array;
  private readonly seeds: Float32Array;
  private readonly scratch: Float32Array;

  /** Organic matter flows (m³ of humus): rotted into topsoil, swept away by floods, decomposed. */
  readonly organicBudget = { litter: 0, washedAway: 0, decomposed: 0 };
  /** Wood from fallen snags laid on the ground as logs (kg). */
  fallenLogs = 0;

  constructor(
    private readonly world: World,
    private readonly groundwater: Groundwater,
  ) {
    const n = world.cells;
    this.biomass = PLANT_TYPES.map(() => new Float32Array(n));
    this.stems = PLANT_TYPES.map(() => new Float32Array(n));
    this.snags = new Float32Array(n);
    this.snagStems = new Float32Array(n);
    this.waterlogged = new Float32Array(n);
    this.vigor = new Float32Array(n);
    this.litter = new Float32Array(n);
    this.humus = new Float32Array(n);
    this.capacity = new Float32Array(n);
    this.lastBed = new Float32Array(n);
    this.seeds = new Float32Array(n);
    this.scratch = new Float32Array(n);
    this.rememberBed();
  }

  /** Set initial biomass per type and cell (kg/m²). */
  initialise(biomassAt: (type: number, i: number) => number): void {
    for (let k = 0; k < PLANT_TYPES.length; k++) {
      const b = this.biomass[k];
      const st = this.stems[k];
      for (let i = 0; i < b.length; i++) {
        b[i] = Math.max(0, biomassAt(k, i));
        st[i] = initialStems(k, b[i]);
      }
    }
    this.rememberBed();
    this.updateCover();
  }

  /** Total living biomass (kg). */
  total(type?: number): number {
    const area = this.world.params.dx * this.world.params.dx;
    let s = 0;
    for (let k = 0; k < PLANT_TYPES.length; k++) {
      if (type !== undefined && k !== type) continue;
      const b = this.biomass[k];
      for (let i = 0; i < b.length; i++) s += b[i];
    }
    return s * area;
  }

  /** Advance by `dt` simulated seconds. */
  step(dt: number): void {
    const days = dt / DAY;
    this.disturb();
    this.readSoil();
    this.soak(days);
    for (let k = PLANT_TYPES.length - 1; k >= 0; k--) this.grow(k, days, dt);
    this.fellSnags(days);
    // Litter and humus change over months: update them every few days.
    this.organicClock += dt;
    if (this.organicClock >= ORGANIC_INTERVAL) {
      this.rotLitter(this.organicClock / DAY);
      this.decompose(this.organicClock);
      this.organicClock = 0;
    }
    this.updateCover();
    this.rememberBed();
  }

  /** Cache each cell's topsoil humus and root-zone capacity for this step (they change slowly). */
  private readSoil(): void {
    const w = this.world;
    const p = w.params;
    for (let i = 0; i < w.cells; i++) {
      const humus = w.soil.topsoilFrac(i, ORGANIC);
      this.humus[i] = humus;
      this.capacity[i] = p.moistureCapacity * (1 + p.organicWaterHolding * humus);
    }
  }

  /** Floods scour and drown plants, deposits bury them, digging uproots them. */
  private disturb(): void {
    const w = this.world;
    const p = w.params;
    for (let i = 0; i < w.cells; i++) {
      const tau = w.peakShear[i];
      w.peakShear[i] = 0;
      const bedChange = w.soilTop(i) - this.lastBed[i];
      this.disturbLitter(i, tau, bedChange);
      for (let k = 0; k < PLANT_TYPES.length; k++) {
        const b = this.biomass[k];
        if (b[i] <= 0) continue;
        const t = PLANT_TYPES[k];
        let keep = 1;
        // Seedlings wash out as easily as grass; roots anchor plants as they grow, so the
        // active channel stays clear and woody plants recruit along its quieter margins.
        const grown = Math.min(1, b[i] / t.maxBiomass / ESTABLISHED);
        const threshold = p.vegScourShear * (1 + (t.scourTolerance - 1) * grown);
        if (tau > threshold) keep *= Math.exp(-0.7 * (tau / threshold - 1));
        // Burial smothers small plants; trees shrug off anything short of a metre.
        const smother = k === TREE ? 1 : p.vegBurialDepth * (1 + 3 * k);
        if (bedChange > 0) keep *= Math.max(0, 1 - bedChange / smother);
        if (bedChange < -0.05) keep *= 0.2;
        if (keep < 1) this.returnToSoil(i, b[i] * (1 - keep));
        b[i] *= keep;
        this.stems[k][i] *= keep;
      }
    }
  }

  private grow(k: number, days: number, dt: number): void {
    const w = this.world;
    const t = PLANT_TYPES[k];
    const b = this.biomass[k];
    const p = w.params;
    const [lo, hi] = t.moistureRange;
    this.computeSeedPressure(k);
    const seeds = this.seeds;
    const transpire = w.pet * dt * t.transpiration;
    const stems = this.stems[k];
    const woody = t.stemMass > 0;

    for (let i = 0; i < w.cells; i++) {
      if ((w.rock[i] > 0.05 && w.rockFillFraction(i) < ROOTABLE_FILL) || w.soil.count[i] === 0) {
        if (b[i] > 0) this.returnToSoil(i, b[i]);
        b[i] = 0;
        stems[i] = 0;
        continue;
      }
      const occ = b[i] / t.maxBiomass;
      // Space left: this type competes with itself and anything taller.
      let used = 0;
      for (let j = k; j < PLANT_TYPES.length; j++) used += this.biomass[j][i] / PLANT_TYPES[j].maxBiomass;
      const space = Math.max(0, 1 - used);

      const moist = w.moisture[i] / this.capacity[i];
      const soilWater = smoothstep(lo, hi, moist);
      // Groundwater counts fully once the table is a metre inside rooting depth. Phreatophytes
      // lean on it, so dry soil alone only half-sustains them.
      const gwWater = t.groundwaterUse > 0 ? Math.min(1, Math.max(0, t.rootDepth - this.groundwater.depthToWater(i))) : 0;
      const water = Math.max(soilWater * (1 - 0.5 * t.groundwaterUse), gwWater);
      if (k === GRASS) this.vigor[i] = water;

      // Roots drown after weeks to months under water, depending on the type.
      const lw = this.waterlogged[i];
      const flooded = lw > t.floodTolerance ? t.floodKill * smoothstep(t.floodTolerance, 2 * t.floodTolerance, lw) : 0;
      const canEstablish = moist >= t.establishMoisture ? 1 : 0;
      // Humus feeds growth.
      const fertility = 1 + p.organicFertility * this.humus[i];
      // Plants with no stem count yet (planted, restored) are taken as an even-aged stand.
      if (woody && stems[i] <= 0 && b[i] > 0) stems[i] = initialStems(k, b[i]);
      let growth = t.growth * water * occ * space * fertility * t.maxBiomass * days;
      // Woody stands can grow no faster than their plants can.
      if (woody && stems[i] > 0) growth = Math.min(growth, stems[i] * STEM_GROWTH[k] * Math.pow(b[i] / stems[i], 0.75) * water * fertility * days);
      // Seedlings: woody ones only where the stand has room for more stems.
      const seedlings = t.establishment * canEstablish * water * seeds[i] * space * fertility * days;
      let newStems = 0;
      let recruits = seedlings * t.maxBiomass;
      if (woody) {
        const room = b[i] > 0 ? (THINNING[k] / b[i]) ** 2 - stems[i] : Infinity;
        newStems = Math.max(0, Math.min(seedlings, room));
        recruits = newStems * t.seedlingMass;
      }
      const loss = (t.dieback * (1 - water) + flooded) * occ;
      const grown = b[i] + growth + recruits;
      const died = Math.min(grown, loss * t.maxBiomass * days);
      b[i] = grown - died;
      if (woody) {
        const n = stems[i] + newStems;
        stems[i] = grown > 0 ? n * (b[i] / grown) : 0;
        // Big dead trees stand as snags; small ones fall as litter.
        if (died > 0 && k === TREE && grown / n >= SNAG_MIN) {
          this.snags[i] += died;
          this.snagStems[i] += (died / grown) * n;
        } else if (died > 0) this.litter[i] += died;
        this.thin(k, i);
      } else if (died > 0) this.litter[i] += died; // what dies back stays standing or lies as litter

      // Transpiration: soil water first, the rest from the water table if roots reach it.
      const demand = transpire * occ * water;
      if (demand > 0) {
        const soilShare = gwWater > 0 ? 1 - t.groundwaterUse : 1;
        const fromSoil = Math.min(w.moisture[i], demand * soilShare);
        w.moisture[i] -= fromSoil;
        if (gwWater > 0) this.groundwater.drawRootWater(i, demand - fromSoil);
      }
    }
  }

  /**
   * Self-thinning: as plants grow, the stand holds fewer of them; the suppressed (small) ones
   * die and fall as litter. No plant grows past MAX_STEM times its type's stemMass.
   */
  private thin(k: number, i: number): void {
    const t = PLANT_TYPES[k];
    const b = this.biomass[k];
    const stems = this.stems[k];
    if (b[i] <= 1e-6) {
      b[i] = 0;
      stems[i] = 0;
      return;
    }
    const most = (THINNING[k] / b[i]) ** 2;
    if (stems[i] > most) {
      const lost = (stems[i] - most) * (b[i] / stems[i]) * SUPPRESSED;
      b[i] -= lost;
      this.litter[i] += lost;
      stems[i] = most;
    }
    const cap = stems[i] * t.stemMass * MAX_STEM;
    if (b[i] > cap) b[i] = cap;
  }

  /** Count days of waterlogged roots: standing water, or a water table at the surface. */
  private soak(days: number): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) {
      const wet = w.surfaceDepth(i) > 0.05 || this.groundwater.depthToWater(i) < 0.05;
      this.waterlogged[i] = wet ? this.waterlogged[i] + days : Math.max(0, this.waterlogged[i] - 2 * days);
    }
  }

  /** Snags fall over the years: half lies as logs on the ground, half rots into the litter. */
  private fellSnags(days: number): void {
    const w = this.world;
    const f = Math.min(1, (SNAG_FALL / YEAR_DAYS) * days);
    for (let i = 0; i < w.cells; i++) {
      const s = this.snags[i];
      if (s <= 0) continue;
      const fallen = s < 1e-3 ? s : s * f;
      this.snags[i] = s - fallen;
      this.snagStems[i] = this.snags[i] > 0 ? this.snagStems[i] * (1 - fallen / s) : 0;
      this.litter[i] += fallen / 2;
      this.fallenLogs += (fallen / 2) * w.params.dx * w.params.dx;
      addLoose(w, i, fallen / 2 / LOG_BULK, true);
    }
  }

  /**
   * Fell the tree standing at cell i: the plants within its share of the stand (a disc of one
   * stem's ground area) are cut. Returns the biomass cut (kg).
   */
  fellTree(i0: number): number {
    const w = this.world;
    const W = w.width;
    const b = this.biomass[TREE];
    const n = this.stems[TREE];
    const area = w.params.dx * w.params.dx;
    if (n[i0] <= 0) return 0;
    const r = Math.sqrt(1 / (Math.PI * n[i0])) / w.params.dx;
    const R = Math.ceil(r);
    const x0 = i0 % W;
    const y0 = (i0 - x0) / W;
    let cut = 0;
    for (let y = Math.max(0, y0 - R); y <= Math.min(w.height - 1, y0 + R); y++) {
      for (let x = Math.max(0, x0 - R); x <= Math.min(W - 1, x0 + R); x++) {
        if ((x - x0) ** 2 + (y - y0) ** 2 > r * r && !(x === x0 && y === y0)) continue;
        const i = y * W + x;
        cut += b[i] * area;
        b[i] = 0;
        n[i] = 0;
      }
    }
    return cut;
  }

  /**
   * Dead plant matter (kg/m²) becomes organic matter: carried off as suspended load when a flood
   * takes it (and `wash` is set), otherwise litter worked into the topsoil.
   */
  private returnToSoil(i: number, kg: number, wash = true): void {
    const w = this.world;
    const humus = kg / w.params.humusDensity;
    if (humus <= 0) return;
    if (wash && w.water[i] > w.params.dryDepth) {
      w.sediment[i * GRAIN_CLASSES + ORGANIC] += humus;
      this.organicBudget.washedAway += humus * w.params.dx * w.params.dx;
    } else if (w.soil.mixIntoTopsoil(i, ORGANIC, humus)) {
      this.organicBudget.litter += humus * w.params.dx * w.params.dx;
    }
  }

  /**
   * Surface litter: a flood sweeps it up well before it can tear out living plants; a deposit
   * buries it into the soil; scour or digging takes it with the soil.
   */
  private disturbLitter(i: number, tau: number, bedChange: number): void {
    const w = this.world;
    const l = this.litter[i];
    if (l <= 0) return;
    if ((w.rock[i] > 0.05 && w.rockFillFraction(i) < ROOTABLE_FILL) || bedChange > 0.02) {
      this.litter[i] = 0;
      this.returnToSoil(i, l, false);
      return;
    }
    let keep = bedChange < -0.05 ? 0 : 1;
    const th = w.params.litterScourShear;
    if (tau > th) keep *= Math.exp(-0.7 * (tau / th - 1));
    if (keep >= 1) return;
    this.litter[i] = l * keep;
    this.returnToSoil(i, l * (1 - keep));
  }

  /** Surface litter rots into topsoil humus, slowly when dry. */
  private rotLitter(days: number): void {
    const w = this.world;
    const p = w.params;
    for (let i = 0; i < w.cells; i++) {
      const l = this.litter[i];
      if (l <= 0) continue;
      const wet = Math.min(1, w.moisture[i] / this.capacity[i]);
      const rotted = l * Math.min(1, (p.litterRotDry + (p.litterRotWet - p.litterRotDry) * wet) * days);
      this.litter[i] = l - rotted;
      this.returnToSoil(i, rotted, false);
    }
  }

  /** Topsoil humus decomposes, faster in moist soil. */
  private decompose(dt: number): void {
    const w = this.world;
    const p = w.params;
    let total = 0;
    for (let i = 0; i < w.cells; i++) {
      const have = w.soil.topsoilAmount(i, ORGANIC);
      if (have <= 0) continue;
      const wet = Math.min(1, w.moisture[i] / this.capacity[i]);
      total += w.soil.removeFromTopsoil(i, ORGANIC, have * Math.min(1, p.organicDecay * dt * (0.2 + 0.8 * wet)));
    }
    this.organicBudget.decomposed += total * p.dx * p.dx;
  }

  /** Seed pressure for type k: neighbourhood occupancy (box-blurred) plus seed rain from outside. */
  private computeSeedPressure(k: number): void {
    const t = PLANT_TYPES[k];
    const b = this.biomass[k];
    const s = this.seeds;
    for (let i = 0; i < s.length; i++) s[i] = Math.min(1, b[i] / t.maxBiomass);
    boxBlur(s, this.scratch, this.world.width, this.world.height, t.seedRadius);
    for (let i = 0; i < s.length; i++) s[i] = Math.min(1, s[i] * 4 + t.seedRain);
  }

  /** Recompute ground cover and plant flow resistance from biomass (after direct edits too). */
  updateCover(): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) {
      let c = 0;
      let n = 0;
      for (let k = 0; k < PLANT_TYPES.length; k++) {
        const t = PLANT_TYPES[k];
        const b = this.biomass[k][i];
        c += b * t.coverPerKg;
        n += t.roughness * Math.min(1, b / t.maxBiomass);
      }
      w.cover[i] = 1 - Math.exp(-c);
      w.plantRoughness[i] = n;
    }
  }

  private rememberBed(): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) this.lastBed[i] = w.soilTop(i);
  }
}

/** In-place separable box blur of radius r (cells) using running sums; `tmp` is scratch. */
export function boxBlur(a: Float32Array, tmp: Float32Array, W: number, H: number, r: number): void {
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += a[row + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = sum * norm;
      sum += a[row + Math.min(W - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
    for (let y = 0; y < H; y++) {
      a[y * W + x] = sum * norm;
      sum += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
}
