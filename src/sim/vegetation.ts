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
  /** New plants per day under full seed pressure, as a fraction of maxBiomass. */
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
  },
  {
    name: "shrub",
    maxBiomass: 2.5,
    growth: 0.004,
    establishment: 0.0008,
    dieback: 0.0009,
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
  },
];

/** Plants can root in a rock pile once sediment fills this much of its voids. */
const ROOTABLE_FILL = 0.6;

/** How often surface litter rots and topsoil humus decomposes (s). */
const ORGANIC_INTERVAL = 4 * DAY;

/** Occupancy at which a stand is fully rooted and reaches its full scour tolerance. */
const ESTABLISHED = 0.25;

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

  constructor(
    private readonly world: World,
    private readonly groundwater: Groundwater,
  ) {
    const n = world.cells;
    this.biomass = PLANT_TYPES.map(() => new Float32Array(n));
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
      for (let i = 0; i < b.length; i++) b[i] = Math.max(0, biomassAt(k, i));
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
    for (let k = PLANT_TYPES.length - 1; k >= 0; k--) this.grow(k, days, dt);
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

    for (let i = 0; i < w.cells; i++) {
      if ((w.rock[i] > 0.05 && w.rockFillFraction(i) < ROOTABLE_FILL) || w.soil.count[i] === 0) {
        if (b[i] > 0) this.returnToSoil(i, b[i]);
        b[i] = 0;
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

      // Standing water drowns all but the trees.
      const flooded = k !== TREE && w.surfaceDepth(i) > 0.3 ? 0.05 : 0;
      const canEstablish = moist >= t.establishMoisture ? 1 : 0;
      // Humus feeds growth.
      const fertility = 1 + p.organicFertility * this.humus[i];
      const gain = (t.growth * water * occ * space + t.establishment * canEstablish * water * seeds[i] * space) * fertility;
      const loss = (t.dieback * (1 - water) + flooded) * occ;
      const grown = b[i] + gain * t.maxBiomass * days;
      const died = Math.min(grown, loss * t.maxBiomass * days);
      b[i] = grown - died;
      // What dies back stays standing or lies on the surface as litter.
      if (died > 0) this.litter[i] += died;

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
