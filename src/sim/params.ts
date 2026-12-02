/**
 * Number of sediment classes: 0 = sand, 1 = silt, 2 = clay, 3 = organic matter (plant litter,
 * humus, washed-out vegetation), 4 = cobbles (the stones of a rock pile once sediment has filled
 * it and soil buried it). Soil layers, suspended load and deposits all track each class.
 */
export const GRAIN_CLASSES = 5;
export const SAND = 0;
export const SILT = 1;
export const CLAY = 2;
export const ORGANIC = 3;
export const COBBLE = 4;

/** One value per sediment class (sand, silt, clay, organic, cobble). */
export type PerClass = [number, number, number, number, number];

/** Soil texture `t` with a share `stones` (0..1) of its volume made cobbles, the rest scaled down. */
export function withStones(t: Readonly<PerClass>, stones: number): PerClass {
  const c = Math.min(0.9, Math.max(0, stones));
  const keep = 1 - c;
  return [t[0] * keep, t[1] * keep, t[2] * keep, t[3] * keep, t[4] * keep + c];
}

/**
 * Physical and tuning constants. Units are SI (m, s, Pa) unless noted.
 * Values are physically motivated but tuned so effects show up in minutes of play.
 */
export interface SimParams {
  /** Cell size (m). */
  dx: number;
  gravity: number;
  waterDensity: number;

  // --- Surface flow (local inertial, Bates et al. 2010) ---
  /** Courant number for adaptive timestep. */
  courant: number;
  /** Upper bound on any substep (s). */
  maxDt: number;
  /** Manning's n for bare soil. */
  manningSoil: number;
  /** Manning's n for flow through rock voids (high = leaks slowly). */
  manningRockPores: number;
  /** Void fraction of placed rock. */
  rockPorosity: number;
  /** Below this depth a cell counts as dry for erosion/velocity. */
  dryDepth: number;

  // --- Sediment ---
  /** Settling velocity per grain class (m/s). */
  settling: PerClass;
  /** Critical shear stress per grain class (Pa); bulk soil uses the fraction-weighted mean. */
  criticalShear: PerClass;
  /** Shear (Pa) at which deposition rate is halved by turbulence. */
  depositionShear: number;
  /** Bed erosion rate per unit excess shear (m / (s·Pa)). */
  erodibility: number;
  /** Extra erosion at the foot of a drop, per unit plunge stream power (m / (s·W/m²)). */
  plungeErodibility: number;
  /** Minimum drop height (m) treated as a headcut/waterfall. */
  plungeMinDrop: number;
  /** Cap on bed elevation change per substep (m), keeps erosion stable. */
  maxBedChangePerStep: number;

  // --- Mass wasting ---
  /** Max stable slope (rise/run) of dry soil. */
  soilReposeDry: number;
  /** Max stable slope of saturated / submerged soil. */
  soilReposeWet: number;
  /** Max stable slope of loose rock. */
  rockRepose: number;
  /** Settling speed-up for sediment carried into a rock pile: the voids strain it out. */
  rockStraining: number;

  // --- Woody debris (logs, branches, beaver dams) ---
  /** Void fraction of a pile of logs and branches. */
  woodPorosity: number;
  /** Manning's n for flow through a woody debris jam: branches catch and slow it. */
  manningWoodPores: number;
  /** Steepest slope woody debris stands at (posts and weaving hold it). */
  woodRepose: number;
  /** Settling speed-up inside woody debris: the branch mesh strains out even silt. */
  woodStraining: number;
  /** Fraction of exposed wood rotting away per year (wet-dry cycling roughly doubles it). */
  woodDecay: number;
  /** Bed shear (Pa) above which floods start breaking up and carrying off woody debris. */
  woodScourShear: number;
  /** Fraction of excess moved per slump pass (0..0.5). */
  slumpRate: number;
  /** Sim seconds between slump passes. */
  slumpInterval: number;

  /**
   * Sediment carried in by storm surges at the inlet, per grain class, as a volume fraction of
   * the inflow at a surge of `surgeRef`. Each map's catchment sets its own: flash floods off a
   * desert run thick with sand, a lowland river's floods with silt and clay, a bog stream
   * nearly clear. Bigger floods carry more: the fraction grows as √(surge / surgeRef).
   */
  surgeSediment: PerClass;
  /** The surge (m³/s) at which the inflow carries `surgeSediment`: a typical storm's peak. */
  surgeRef: number;

  // --- Soil organic matter ---
  /** Root-zone water-holding gain per unit topsoil organic fraction (capacity × (1 + this·f)). */
  organicWaterHolding: number;
  /** Plant growth gain per unit topsoil organic fraction (nutrients). */
  organicFertility: number;
  /** Plant matter that leaves 1 m³ of humus once the fresh litter has rotted (kg/m³). */
  humusDensity: number;
  /** Decomposition rate of topsoil organic matter in moist soil (fraction per s). */
  organicDecay: number;
  /** Bed shear (Pa) above which a flood starts sweeping up surface litter and cured grass. */
  litterScourShear: number;
  /** Fraction of surface litter rotting into the topsoil per day: bone dry, and in moist soil. */
  litterRotDry: number;
  litterRotWet: number;

  // --- Hydrology ---
  /** Saturated infiltration rate per grain class (m/s), mixed by top-layer fractions. */
  infiltration: PerClass;
  /** Plant-available water the root zone holds when full (m of water). */
  moistureCapacity: number;
  /** Fraction of capacity above which root-zone water drains downward. */
  fieldCapacity: number;
  /** Drainage rate of root-zone water above field capacity (fraction per s). */
  drainageRate: number;
  /** Bare moist soil evaporation as a fraction of PET. */
  bareSoilEvaporation: number;
  /** Open-water evaporation as a multiple of PET. */
  openWaterEvaporation: number;

  // --- Groundwater ---
  /**
   * Saturated conductivity of each class deep in the soil (m/s), combined geometrically per
   * layer. Unlike the surface infiltration rates these span real-world orders of magnitude, so
   * a clay lens can hold water up for months.
   */
  conductivity: PerClass;
  /** Layers slower than this (m/s) perch percolating water above them. */
  perchingConductivity: number;
  /** Horizontal conductivity of the soil holding perched water (m/s). */
  perchedConductivity: number;
  /** Drainable porosity of the alluvial aquifer. */
  specificYield: number;
  /** Aquifer hydraulic conductivity (m/s). */
  hydraulicConductivity: number;
  /** Seepage rate where the water table is above ground (1/s per m of excess head). */
  seepageRate: number;

  // --- Vegetation ---
  /** Bed shear (Pa) above which flow strips grass; woodier types tolerate multiples of it. */
  vegScourShear: number;
  /** Added critical shear (Pa) at full cover, from root cohesion. */
  vegCohesion: number;
  /**
   * Added critical shear (Pa) of a bed of old, consolidated clay (see erosion's `cohesion`): a
   * dredge's clay false bedrock, a till, a clay lens. Fresh mud gets none.
   */
  clayCohesion: number;
  /** Repose slope (rise/run) of a face of that clay: it stands near vertical. */
  clayRepose: number;
  /** Settling speed-up among plant stems, per unit of plant Manning's n (1 + this·n). */
  vegSedimentTrap: number;
  /** Infiltration multiplier bonus at full cover (macropores, no crust). */
  vegInfiltration: number;
  /** Sim seconds between groundwater and vegetation updates while water is flowing. */
  slowInterval: number;
  /**
   * Ecological time scale: riparian trees and willows grow, recruit, age and fall this many times
   * faster than the calendar, so decades of forest change fit in a session. Their responses to
   * actual water (drought, drowning, transpiration) stay in real time, as do herbs and desert
   * shrubs (see PlantType.ecological).
   */
  ecologySpeed: number;

  // --- Stratigraphy ---
  /** Max soil layers stored per cell. */
  maxLayers: number;
  /** Sim seconds per deposition epoch (new strata band). */
  epochSeconds: number;
}

export function defaultParams(): SimParams {
  return {
    dx: 1,
    gravity: 9.81,
    waterDensity: 1000,

    courant: 0.6,
    maxDt: 0.5,
    manningSoil: 0.035,
    manningRockPores: 5,
    rockPorosity: 0.35,
    dryDepth: 0.002,

    settling: [0.03, 0.004, 0.0004, 0.001, 0.5],
    criticalShear: [0.4, 0.3, 1.2, 0.2, 25],
    depositionShear: 2,
    erodibility: 4e-6,
    plungeErodibility: 8e-6,
    plungeMinDrop: 0.25,
    maxBedChangePerStep: 0.01,

    soilReposeDry: 1.5,
    soilReposeWet: 0.85,
    rockRepose: 1.1,
    rockStraining: 4,
    woodPorosity: 0.6,
    manningWoodPores: 15,
    woodRepose: 2.5,
    woodStraining: 12,
    woodDecay: 0.08,
    woodScourShear: 30,
    slumpRate: 0.3,
    slumpInterval: 0.5,

    surgeSediment: [0.015, 0.018, 0.007, 0.002, 0],
    surgeRef: 1,
    organicWaterHolding: 8,
    organicFertility: 8,
    humusDensity: 600,
    organicDecay: 0.2 / (365 * 86400), // ~20%/yr when moist, a fifth of that bone dry
    litterScourShear: 2,
    litterRotDry: 0.002, // cured desert grass stands for a year or two
    litterRotWet: 0.02,
    infiltration: [4e-5, 1e-5, 2e-6, 6e-5, 1e-4],
    moistureCapacity: 0.05,
    fieldCapacity: 0.6,
    drainageRate: 2e-5,
    bareSoilEvaporation: 0.35,
    openWaterEvaporation: 1.1,

    conductivity: [5e-5, 5e-7, 1e-9, 1e-6, 1e-3], // humified peat drains slowly: bogs hold up their own water
    perchingConductivity: 2e-6,
    perchedConductivity: 2e-5,
    specificYield: 0.2,
    hydraulicConductivity: 5e-6,
    seepageRate: 2e-6,

    vegScourShear: 8,
    vegCohesion: 6,
    clayCohesion: 30,
    clayRepose: 4,
    vegSedimentTrap: 10,
    vegInfiltration: 2,
    slowInterval: 600,
    ecologySpeed: 10,

    maxLayers: 16,
    epochSeconds: 600,
  };
}
