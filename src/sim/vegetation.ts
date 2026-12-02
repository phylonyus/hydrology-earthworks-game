import { addLoose } from "./edits";
import { type Flora, VALLEY_FLORA } from "./flora";
import type { Groundwater } from "./groundwater";
import { COBBLE, GRAIN_CLASSES, ORGANIC } from "./params";
import type { World } from "./world";

const DAY = 86400;

/** Vertical layers: herbs under shrubs under trees. Plants share space with their own layer and are shaded by the ones above. */
export const HERB = 0;
export const SHRUB_LAYER = 1;
export const CANOPY = 2;

/** Traits of a plant functional type. Rates are per day. */
export interface PlantType {
  /** What it is, whatever the map: "pioneer tree", "sedge meadow". */
  name: string;
  layer: typeof HERB | typeof SHRUB_LAYER | typeof CANOPY;
  /** Biomass at full occupancy of a cell (kg/m²). */
  maxBiomass: number;
  /** Relative growth rate with ample water. */
  growth: number;
  /**
   * New plants per day under full seed pressure: herbs as a fraction of maxBiomass, woody plants
   * as seedlings per m² (each seedlingMass).
   */
  establishment: number;
  /**
   * Spread by runners, rhizomes or root suckers into neighbouring cells, per day under full
   * pressure (as for `establishment`). Unlike seedlings these need no bare, moist seedbed.
   */
  clonal: number;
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
  /**
   * Growth and seedlings in deep shade, relative to full sun (0 = needs open sky, 1 = indifferent).
   * Pioneers can't replace themselves under their own canopy; shade-tolerant plants can.
   */
  shadeTolerance: number;
  /** How much a full stand shades the layers below (0..1). */
  canopyClosure: number;
  /** Contribution to ground cover per kg/m². */
  coverPerKg: number;
  /** Seed dispersal radius (cells). */
  seedRadius: number;
  /** Seeds arriving from outside the map (wind, birds, floods), as seed pressure. */
  seedRain: number;
  /** Multiple of the base scour shear the plants withstand. */
  scourTolerance: number;
  /** Fresh sediment (m) that smothers them. */
  burialDepth: number;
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
  /** Woody plants: years full-grown plants live (they die of age at 1/lifespan a year). 0 = no limit. */
  lifespan: number;
  /** Days of waterlogged roots (standing water or a water table at the surface) before plants suffer. */
  floodTolerance: number;
  /**
   * Drained soil (m) the roots need above the water table. Where the table stands higher
   * (nothing below 40% of this), airless soil stunts the plants and they die back: what keeps
   * upland trees, sagebrush and dry grass off wet meadows. 0 for wetland plants.
   */
  aeration: number;
  /** Standing water (m) the plants live in indefinitely: emergents. Deeper drowns them. */
  maxDepth: number;
  /**
   * Share of cobble and gravel in the top 10 cm above which the plants can't root (none if
   * unset): cattails and sedges spread through mud, not across a creek's washed gravel.
   */
  maxGravel?: number;
  /** Relative die-off per day once well past either limit. */
  floodKill: number;
  /** How much beavers want it (0 = not food). */
  beaverFood: number;
  /**
   * Develops on the ecological clock (SimParams.ecologySpeed): the riparian woody plants whose
   * decades of growth and succession the player should see. Desert shrubs live for centuries
   * and herbs already change by the season, so they keep the calendar.
   */
  ecological: boolean;
  /**
   * Nutrients needed to grow at full speed (0..1, on the scale of NUTRIENT: 1 on mineral soil or
   * where groundwater wells up, near 0 on deep rain-fed peat). Bog plants need almost none.
   */
  nutrientNeed: number;
  /** Fraction of the standing biomass shed as litter each year and regrown (leaves, stems, moss). */
  turnover: number;
}

/** Plant functional types. Order matters only within the loop: taller layers grow first. */
export const PLANT_TYPES: readonly PlantType[] = [
  {
    name: "grassland",
    layer: HERB,
    maxBiomass: 0.4,
    growth: 0.25,
    establishment: 0.05,
    clonal: 0,
    dieback: 0.03,
    rootDepth: 0.5,
    moistureRange: [0.12, 0.6],
    establishMoisture: 0.3,
    groundwaterUse: 0,
    shadeTolerance: 0.25,
    canopyClosure: 0,
    coverPerKg: 4,
    seedRadius: 8,
    seedRain: 0.03, // a persistent soil seed bank: annuals germinate after good rains
    scourTolerance: 1,
    burialDepth: 0.12,
    transpiration: 0.8,
    roughness: 0.03,
    stemMass: 0,
    seedlingMass: 0,
    maturity: 0,
    lifespan: 0,
    floodTolerance: 20,
    aeration: 0.3,
    maxDepth: Infinity,
    floodKill: 0.05,
    beaverFood: 0,
    ecological: false,
    nutrientNeed: 0.3,
    turnover: 0,
  },
  {
    // Sedges and rushes: tussocks and dense rhizome mats on saturated ground. Their roots knit
    // wet banks together like nothing else.
    name: "sedge meadow",
    layer: HERB,
    maxBiomass: 0.8,
    growth: 0.06,
    establishment: 0.004,
    clonal: 0.01,
    dieback: 0.02,
    rootDepth: 0.6,
    moistureRange: [0.55, 0.9],
    establishMoisture: 0.75,
    groundwaterUse: 1,
    shadeTolerance: 0.6,
    canopyClosure: 0,
    coverPerKg: 3,
    seedRadius: 4,
    seedRain: 0.01, // seeds ride floods and the feet of birds
    scourTolerance: 3,
    burialDepth: 0.25,
    transpiration: 0.9,
    maxGravel: 0.5, // sedge mats need a silty bank, not a creek's washed gravel bed
    roughness: 0.06,
    stemMass: 0,
    seedlingMass: 0,
    maturity: 0,
    lifespan: 0,
    floodTolerance: Infinity,
    aeration: 0,
    maxDepth: 0.3,
    floodKill: 0.03,
    beaverFood: 0,
    ecological: false,
    nutrientNeed: 0.35,
    turnover: 0.8,
  },
  {
    // Cattails and bulrushes: emergents rooted under standing water, spreading by rhizome.
    name: "emergent marsh",
    layer: SHRUB_LAYER,
    maxBiomass: 2,
    growth: 0.05,
    establishment: 0.003,
    clonal: 0.015,
    dieback: 0.03,
    rootDepth: 0.4,
    moistureRange: [0.8, 1],
    establishMoisture: 0.95,
    groundwaterUse: 1,
    shadeTolerance: 0.1,
    canopyClosure: 0.7, // dense stems and standing litter: little light reaches the ground
    coverPerKg: 1.5,
    seedRadius: 6,
    seedRain: 0.01, // fluffy seed heads blow far
    scourTolerance: 2,
    burialDepth: 0.4,
    transpiration: 1.2,
    roughness: 0.15, // dense stems: water slows and drops its silt
    stemMass: 0,
    seedlingMass: 0,
    maturity: 0,
    lifespan: 0,
    floodTolerance: Infinity,
    aeration: 0,
    maxDepth: 1,
    maxGravel: 0.5,
    floodKill: 0.03,
    beaverFood: 0,
    ecological: false,
    nutrientNeed: 0.6,
    turnover: 1.0,
  },
  {
    name: "desert shrub",
    layer: SHRUB_LAYER,
    maxBiomass: 2.5,
    growth: 0.004,
    establishment: 0.0008,
    clonal: 0,
    dieback: 0.0005, // creosote and saltbush sit out droughts
    rootDepth: 3.5,
    moistureRange: [0.04, 0.35],
    establishMoisture: 0.35,
    groundwaterUse: 0.5,
    shadeTolerance: 0.2,
    canopyClosure: 0.5,
    coverPerKg: 0.7,
    seedRadius: 4,
    seedRain: 0.003,
    scourTolerance: 2.5,
    burialDepth: 0.48,
    transpiration: 0.5,
    roughness: 0.08,
    stemMass: 12,
    seedlingMass: 0.02,
    maturity: 10,
    lifespan: 0,
    floodTolerance: 15,
    aeration: 1,
    maxDepth: Infinity,
    floodKill: 0.05,
    beaverFood: 0.3,
    ecological: false,
    nutrientNeed: 0.1,
    turnover: 0,
  },
  {
    // Willows: thickets of whippy stems on wet banks. Flooding, burial and cutting only make
    // them sprout again; beavers' favourite food.
    name: "willow thicket",
    layer: SHRUB_LAYER,
    maxBiomass: 6,
    growth: 0.01,
    establishment: 0.005,
    clonal: 0.001,
    dieback: 0.004,
    rootDepth: 1.5, // shallow-rooted: they need the water table within a metre or two
    moistureRange: [0.45, 0.9],
    establishMoisture: 0.5,
    groundwaterUse: 1,
    shadeTolerance: 0.1,
    canopyClosure: 0.8,
    coverPerKg: 0.5,
    seedRadius: 5,
    seedRain: 0.02,
    scourTolerance: 5,
    burialDepth: 1.5,
    transpiration: 1,
    roughness: 0.25, // flexible stems lie down and trap everything
    stemMass: 40,
    seedlingMass: 0.03,
    maturity: 8,
    lifespan: 0, // they renew themselves from the root
    floodTolerance: 150,
    aeration: 0,
    maxDepth: Infinity,
    floodKill: 0.015,
    beaverFood: 1,
    ecological: true,
    nutrientNeed: 0.4,
    turnover: 0,
  },
  {
    // Cottonwoods: the pioneer tree of bare, moist bars. Fast-growing and short-lived, and their
    // seedlings can't stand shade, so they never replace themselves under their own canopy.
    name: "pioneer tree",
    layer: CANOPY,
    maxBiomass: 20,
    growth: 0.008,
    establishment: 0.03,
    clonal: 0,
    dieback: 0.006,
    rootDepth: 4.5,
    moistureRange: [0.5, 1],
    establishMoisture: 0.45, // moist bars for the week after a flood, longer by ponds
    groundwaterUse: 1,
    shadeTolerance: 0.05,
    canopyClosure: 0.9,
    coverPerKg: 0.15,
    seedRadius: 5,
    seedRain: 0.02, // cottonwood fluff arrives on wind and floods
    scourTolerance: 4,
    burialDepth: 1,
    transpiration: 1,
    roughness: 0.2, // a riparian thicket: water slows right down and goes around
    stemMass: 1200, // a ~13 m cottonwood: ~170 trees/ha in a full stand
    seedlingMass: 0.05,
    maturity: 40, // on bare sand; ~25 years in humus-rich soil
    lifespan: 90,
    floodTolerance: 60, // a season of flooded roots; a permanent pond kills them
    aeration: 1.3,
    maxDepth: Infinity,
    floodKill: 0.02,
    beaverFood: 0.7,
    ecological: true,
    nutrientNeed: 0.5,
    turnover: 0,
  },
  {
    // Box elder and ash: slower, shade-tolerant trees whose seedlings wait under the pioneers
    // and take over as they die: the mature floodplain forest.
    name: "shade-tolerant tree",
    layer: CANOPY,
    maxBiomass: 22,
    growth: 0.006,
    establishment: 0.006,
    clonal: 0,
    dieback: 0.005,
    rootDepth: 3,
    moistureRange: [0.35, 0.8],
    establishMoisture: 0.3,
    groundwaterUse: 0.7,
    shadeTolerance: 0.75,
    canopyClosure: 0.95,
    coverPerKg: 0.18,
    seedRadius: 6,
    seedRain: 0.004, // winged seeds from upstream
    scourTolerance: 3,
    burialDepth: 0.6,
    transpiration: 0.9,
    roughness: 0.18,
    stemMass: 800,
    seedlingMass: 0.03,
    maturity: 55,
    lifespan: 120,
    floodTolerance: 30,
    aeration: 1.3,
    maxDepth: Infinity,
    floodKill: 0.025,
    beaverFood: 0.5,
    ecological: true,
    nutrientNeed: 0.45,
    turnover: 0,
  },
  {
    // Sphagnum: peat moss. It holds many times its weight in water, acidifies it, and its dead
    // stems barely rot, so it builds the peat it grows on. It needs a water table at the surface
    // and almost no nutrients; on richer, mineral-fed ground sedges outgrow it.
    name: "peat moss",
    layer: HERB,
    maxBiomass: 0.5,
    growth: 0.025,
    establishment: 0.002,
    clonal: 0.01,
    dieback: 0.008, // rides out dry spells, bleached, and greens up again
    rootDepth: 0.3, // no roots: it wicks water up from a table a hand's width or so below
    moistureRange: [0.65, 0.95], // it needs the peat nearly saturated: drained, it bleaches and dies
    establishMoisture: 0.75,
    groundwaterUse: 0.4, // wicks water up from soaked peat as much as from the table
    shadeTolerance: 0.4,
    canopyClosure: 0,
    coverPerKg: 3,
    seedRadius: 3,
    seedRain: 0.005, // spores
    scourTolerance: 1.5,
    burialDepth: 0.05,
    transpiration: 0.6,
    roughness: 0.05,
    stemMass: 0,
    seedlingMass: 0,
    maturity: 0,
    lifespan: 0,
    floodTolerance: Infinity,
    aeration: 0,
    maxDepth: 0.15,
    floodKill: 0.03,
    beaverFood: 0,
    ecological: false,
    nutrientNeed: 0,
    turnover: 0.4, // the moss grows up; what is buried below dies and becomes peat
  },
  {
    // Leatherleaf, Labrador tea, bog laurel: knee-high evergreen shrubs of the bog hummocks.
    name: "bog shrub",
    layer: SHRUB_LAYER,
    maxBiomass: 1.2,
    growth: 0.004,
    establishment: 0.003,
    clonal: 0.003,
    dieback: 0.003,
    rootDepth: 0.5,
    moistureRange: [0.4, 0.9],
    establishMoisture: 0.6,
    groundwaterUse: 0.8,
    shadeTolerance: 0.3,
    canopyClosure: 0.4,
    coverPerKg: 1,
    seedRadius: 4,
    seedRain: 0.003,
    scourTolerance: 2,
    burialDepth: 0.3,
    transpiration: 0.6,
    roughness: 0.08,
    stemMass: 0.6,
    seedlingMass: 0.005,
    maturity: 6,
    lifespan: 0,
    floodTolerance: 200,
    aeration: 0,
    maxDepth: Infinity,
    floodKill: 0.01,
    beaverFood: 0,
    ecological: true,
    nutrientNeed: 0.05,
    turnover: 0.1,
  },
  {
    // Black spruce and tamarack: slow, spindly conifers that root in saturated peat. Stunted on
    // the open bog, taller where the peat drains.
    name: "bog conifer",
    layer: CANOPY,
    maxBiomass: 10,
    growth: 0.004,
    establishment: 0.004,
    clonal: 0,
    dieback: 0.002,
    rootDepth: 1.2, // planted on drained peat, the spruce root down after the falling table
    moistureRange: [0.3, 0.9],
    establishMoisture: 0.5,
    groundwaterUse: 0.9,
    shadeTolerance: 0.5,
    canopyClosure: 0.6,
    coverPerKg: 0.2,
    seedRadius: 6,
    seedRain: 0.005,
    scourTolerance: 3,
    burialDepth: 0.5,
    transpiration: 0.6,
    roughness: 0.12,
    stemMass: 120,
    seedlingMass: 0.01,
    maturity: 50,
    lifespan: 150,
    floodTolerance: Infinity, // lives in waterlogged peat...
    aeration: 0.4, // ...on hummocks and drained ground: a re-wetted bog lawn is no place for it
    maxDepth: 0.15, // ...but not standing water
    floodKill: 0.01,
    beaverFood: 0.15,
    ecological: true,
    nutrientNeed: 0.05,
    turnover: 0,
  },
];

export const GRASS = 0;
export const SEDGE = 1;
export const CATTAIL = 2;
export const SHRUB = 3;
export const WILLOW = 4;
export const TREE = 5;
export const LATE_TREE = 6;
export const MOSS = 7;
export const BOG_SHRUB = 8;
export const CONIFER = 9;
/** The share of the ground an herb can hold under shade `sh` (0..1) from the layers above. */
export function herbRoom(sh: number, shadeTolerance: number): number {
  return Math.max(0, Math.min(1, 1 - HERB_SHADE * sh * (1 - shadeTolerance) ** 2));
}

/** Types in each layer. */
const LAYER_TYPES = [HERB, SHRUB_LAYER, CANOPY].map((layer) => PLANT_TYPES.map((_, k) => k).filter((k) => PLANT_TYPES[k].layer === layer));

/** The woody types beavers fell whole (the rest they strip). */
export const TREES = [TREE, LATE_TREE, CONIFER];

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
/**
 * Peat thicker than this (m) cuts plants off from the mineral soil beneath, and rain becomes
 * their only source of nutrients: the difference between a fen and a bog.
 */
const PEAT_ISOLATION = 0.4;
/** Top layers at least this organic count as peat. */
const PEAT_ORGANIC = 0.4;
/** Tree and shrub seedlings don't take in ground that has stayed waterlogged longer than this (days). */
const SEEDBED_SOAK = 20;
/** Waterlogged this many days, soil runs out of oxygen and litter and humus all but stop rotting. */
const ANOXIC_DAYS = 20;
/** How much slower organic matter rots in anoxic soil, and under acid sphagnum moss. */
const ANOXIC_DECAY = 0.03;
const MOSS_DECAY = 0.4;
/** A water table this close under the surface (m) saturates the root zone (its capillary fringe). */
const WATERLOGGED_TABLE = 0.15;
/** Seedlings join an understory cohort only while its plants are under this many times seedling size. */
const COHORT = 20;
/** A root sucker or runner starts this many times bigger than a seedling: it has its parent's roots. */
const SUCKER = 10;
/** Relative die-off per day in full shade for plants that can't stand any. */
const SHADE_KILL = 0.003;
/**
 * Herbs hold only the ground the plants above leave them light for: a stand above casting
 * shade `s` leaves room for 1 − HERB_SHADE·s·(1 − shadeTolerance)² of a sward beneath, and the
 * rest dies back at SHADE_OUT a day (a season). A dense cattail stand or willow thicket shades
 * out the grass under it; shade-tolerant herbs hang on.
 */
const HERB_SHADE = 3;
const SHADE_OUT = 1 / 30;
/**
 * Die-off per day of upland plants whose roots stand in airless soil over a high water table
 * (see PlantType.aeration), at its worst: a stand dies back over a couple of years, on the
 * calendar's clock like drowning.
 */
const AIRLESS_KILL = 0.0015;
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
  /** What each type is called on this map. */
  flora: Flora = VALLEY_FLORA;
  /** Biomass per type (kg/m²). */
  readonly biomass: Float32Array[];
  /** Stem density per type (stems/m²; woody types only): biomass / stems is the mean plant size. */
  readonly stems: Float32Array[];
  /** Woody understory per type, waiting for room in the stand: biomass (kg/m²) and stems (stems/m²). */
  readonly regenBiomass: Float32Array[];
  readonly regenStems: Float32Array[];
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
  /**
   * Nutrients available to roots (0..1): 1 on mineral soil, where mineral groundwater wells up
   * or floods bring silt; falling toward 0 on deep peat fed only by rain (a bog).
   */
  readonly nutrients: Float32Array;
  /** Peat depth (m): the organic layers at the top of the soil. */
  readonly peat: Float32Array;
  /** Per-step caches: topsoil organic fraction and root-zone water capacity (m). */
  private readonly humus: Float32Array;
  private readonly capacity: Float32Array;
  /** Time since litter and humus were last updated (s). */
  private organicClock = 0;
  /** Bed level at the last update, to detect burial and digging. */
  private readonly lastBed: Float32Array;
  private readonly seeds: Float32Array;
  private readonly clonalPressure: Float32Array;
  /** Per-step caches: standing water (m), depth to the water table (m), and cells where nothing roots. */
  private readonly depth: Float32Array;
  /** Share of cobble and gravel in each cell's top 10 cm. */
  private readonly gravel: Float32Array;
  private readonly fracs = new Float64Array(GRAIN_CLASSES);
  private readonly toTable: Float32Array;
  private readonly noRoots: Uint8Array;
  /** Shade on each layer from those above, for established plants and for seedlings. */
  private readonly shadeAbove: Float32Array[];
  private readonly seedShadeAbove: Float32Array[];
  /** Whether each type grows anywhere on the map (as of its last update). */
  private readonly present: boolean[] = PLANT_TYPES.map(() => true);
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
    this.regenBiomass = PLANT_TYPES.map(() => new Float32Array(n));
    this.regenStems = PLANT_TYPES.map(() => new Float32Array(n));
    this.snags = new Float32Array(n);
    this.snagStems = new Float32Array(n);
    this.waterlogged = new Float32Array(n);
    this.vigor = new Float32Array(n);
    this.litter = new Float32Array(n);
    this.humus = new Float32Array(n);
    this.nutrients = new Float32Array(n).fill(1);
    this.peat = new Float32Array(n);
    this.capacity = new Float32Array(n);
    this.lastBed = new Float32Array(n);
    this.seeds = new Float32Array(n);
    this.clonalPressure = new Float32Array(n);
    this.depth = new Float32Array(n);
    this.gravel = new Float32Array(n);
    this.toTable = new Float32Array(n);
    this.noRoots = new Uint8Array(n);
    this.shadeAbove = [0, 1, 2].map(() => new Float32Array(n));
    this.seedShadeAbove = [0, 1, 2].map(() => new Float32Array(n));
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
    this.readSoil();
    // The soil water starts as rain that has picked up what the soil gives it.
    this.world.soilMineral.set(this.world.soakMineral);
    this.readSoil();
    this.updateCover();
  }

  /** A type's name for the player: the species, and what it is. */
  label(k: number): string {
    return `${this.flora[k] ?? PLANT_TYPES[k].name} (${PLANT_TYPES[k].name})`;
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
    this.shadeLayers();
    for (let k = PLANT_TYPES.length - 1; k >= 0; k--) this.grow(k, days, dt);
    this.fellSnags(days * this.world.params.ecologySpeed);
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
      // Fen or bog: groundwater that came through mineral ground brings minerals up where it
      // wells out at the surface. On thick peat fed only by rain (a raised bog's own mound of
      // water, however high it stands) there's only rain.
      const peat = w.soil.organicDepth(i, PEAT_ORGANIC);
      this.peat[i] = peat;
      const isolated = Math.exp(-peat / PEAT_ISOLATION);
      w.soakMineral[i] = isolated;
      const welling = peat > 0 ? smoothstep(0.1, -0.1, this.groundwater.regionalDepth(i)) * this.groundwater.mineralAt(i) : 1;
      // And creek water that has flooded the peat feeds the roots it soaked down to.
      this.nutrients[i] = Math.max(isolated, welling, w.soilMineral[i]);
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
      // Most cells saw no flood strong enough to scour, no burial and no digging.
      if (tau <= p.vegScourShear && bedChange <= 0 && bedChange >= -0.05) continue;
      for (let k = 0; k < PLANT_TYPES.length; k++) {
        const b = this.biomass[k];
        if (b[i] <= 0 && this.regenBiomass[k][i] <= 0) continue;
        const t = PLANT_TYPES[k];
        let keep = 1;
        // Seedlings wash out as easily as grass; roots anchor plants as they grow, so the
        // active channel stays clear and woody plants recruit along its quieter margins.
        const grown = Math.min(1, b[i] / t.maxBiomass / ESTABLISHED);
        const threshold = p.vegScourShear * (1 + (t.scourTolerance - 1) * grown);
        if (tau > threshold) keep *= Math.exp(-0.7 * (tau / threshold - 1));
        // Burial smothers small plants; trees shrug off anything short of a metre, and willows
        // sprout up through more.
        if (bedChange > 0) keep *= Math.max(0, 1 - bedChange / t.burialDepth);
        if (bedChange < -0.05) keep *= 0.2;
        if (keep < 1) this.returnToSoil(i, (b[i] + this.regenBiomass[k][i]) * (1 - keep));
        b[i] *= keep;
        this.stems[k][i] *= keep;
        this.regenBiomass[k][i] *= keep;
        this.regenStems[k][i] *= keep;
      }
    }
  }

  private grow(k: number, days: number, dt: number): void {
    const w = this.world;
    const t = PLANT_TYPES[k];
    const b = this.biomass[k];
    const p = w.params;
    const [lo, hi] = t.moistureRange;
    // Not found in this region: nothing grows or seeds in.
    if (this.flora[k] === null) {
      if (this.present[k]) this.clear(k);
      return;
    }
    this.computeSeedPressure(k);
    const seeds = this.seeds;
    const clonal = this.clonalPressure;
    const transpire = w.pet * dt * t.transpiration;
    const stems = this.stems[k];
    const woody = t.stemMass > 0;
    const tol = t.shadeTolerance;
    const oldAge = t.lifespan > 0 ? 1 / (t.lifespan * 365) : 0;
    // Days of development: riparian woody plants live on the ecological clock, except where their
    // roots sit in airless, waterlogged soil (fens and swamps change on the calendar's pace).
    const speedup = t.ecological ? p.ecologySpeed - 1 : 0;
    let present = false;

    for (let i = 0; i < w.cells; i++) {
      if (this.noRoots[i]) {
        if (b[i] > 0) this.returnToSoil(i, b[i] + this.regenBiomass[k][i]);
        b[i] = 0;
        stems[i] = 0;
        this.regenBiomass[k][i] = this.regenStems[k][i] = 0;
        continue;
      }
      // Soil under standing water is saturated.
      const depth = this.depth[i];
      const moist = depth > 0.01 ? 1 : w.moisture[i] / this.capacity[i];
      const lw = this.waterlogged[i];
      // Seeds need a moist seedbed above water, not one waterlogged past what the type stands
      // (and tree and shrub seedlings, not one that has stayed waterlogged for weeks).
      const soakLimit = woody && t.floodTolerance < Infinity ? Math.min(t.floodTolerance, SEEDBED_SOAK) : t.floodTolerance;
      const canEstablish = moist >= t.establishMoisture && depth <= 0.05 && lw <= soakLimit ? 1 : 0;
      const soilWater = smoothstep(lo, hi, moist);
      // Groundwater counts fully once the table is well inside rooting depth (or the roots
      // stand in water). Phreatophytes lean on it, so dry soil alone only half-sustains them.
      let gwWater = 0;
      if (t.groundwaterUse > 0) {
        gwWater = depth > 0.02 ? 1 : Math.min(1, Math.max(0, (t.rootDepth - this.toTable[i]) / Math.min(1, t.rootDepth)));
      }
      // Upland roots over a water table shallower than they stand sit in airless soil: the plants
      // are stunted and die back, so a raised table turns a grove to snags and leaves the wet
      // ground to willow and sedge. Their seedlings still take on the moist edge, and live where
      // the table drops away (cottonwood bars). Floods are floodTolerance's: this is the table.
      const airy = t.aeration > 0 ? smoothstep(0.4 * t.aeration, t.aeration, this.toTable[i]) : 1;
      const smothered = AIRLESS_KILL * (1 - airy);
      const water = Math.max(soilWater * (1 - 0.5 * t.groundwaterUse), gwWater);
      if (k === GRASS) this.vigor[i] = water * airy;
      // Nothing here, and nothing can start: skip the rest.
      if (b[i] <= 0 && this.regenBiomass[k][i] <= 0 && !canEstablish && (t.clonal <= 0 || clonal[i] <= 0)) continue;

      const occ = b[i] / t.maxBiomass;
      const size = woody && stems[i] > 0 ? b[i] / stems[i] : 0;
      // Space is shared within the layer; light is cut by the layers above, and by bigger
      // plants of other types in this one. Seedlings start under everything, their own kind too.
      let used = 0;
      let shade = this.shadeAbove[t.layer][i];
      let seedShade = this.seedShadeAbove[t.layer][i];
      for (const j of LAYER_TYPES[t.layer]) {
        const u = PLANT_TYPES[j];
        const o = this.biomass[j][i];
        const r = this.regenBiomass[j][i];
        if (o <= 0 && r <= 0) continue;
        const oj = o / u.maxBiomass;
        seedShade += (oj + r / u.maxBiomass) * u.canopyClosure;
        // In this layer, plants of another kind much taller than these shade them, and much
        // smaller ones grow up beneath them; only their own kind and similar sizes crowd them.
        const sj = woody && j !== k ? o / Math.max(1e-9, this.stems[j][i]) : size;
        if (sj > 2 * size) shade += oj * u.canopyClosure;
        else if (sj * 2 >= size) used += oj;
      }
      // In deep shade even tolerant plants grow slowly, but their seedlings take and they
      // persist; intolerant ones barely grow, rarely take, and die out.
      const sh = Math.min(1, shade);
      const room = woody ? 1 : herbRoom(sh, tol);
      const space = Math.max(0, room - used);
      const ssh = Math.min(1, seedShade);
      const light = 1 - sh + sh * tol * 0.4;
      const seedLight = 1 - ssh + ssh * tol;
      const shadeStress = sh * (1 - tol);
      const dev = days * (1 + speedup * (1 - smoothstep(0, ANOXIC_DAYS, lw)));

      // Roots drown after weeks to months waterlogged, or at once in water deeper than they stand.
      // Drowning roots stop growing, then die.
      const drowning = Math.max(
        lw > t.floodTolerance ? smoothstep(t.floodTolerance, 2 * t.floodTolerance, lw) : 0,
        depth > t.maxDepth ? smoothstep(t.maxDepth, 1.5 * t.maxDepth, depth) : 0,
      );
      // Too stony to root in: they don't spread here and what is here dies back as if drowned.
      const stony = t.maxGravel === undefined ? 0 : smoothstep(t.maxGravel - 0.2, t.maxGravel, this.gravel[i]);
      const flooded = t.floodKill * Math.max(drowning, stony);
      // Humus feeds growth (not peat's: it holds its nutrients locked up).
      const fertility = 1 + p.organicFertility * this.humus[i] * this.nutrients[i];
      // Plants with no stem count yet (planted, restored) are taken as an even-aged stand.
      if (woody && stems[i] <= 0 && b[i] > 0) stems[i] = initialStems(k, b[i]);
      // Nutrients: plants that need more than the ground offers grow and seed slowly, and well
      // short of it hardly at all (grass and cattails on a rain-fed bog).
      const feed = t.nutrientNeed > 0 ? Math.min(1, this.nutrients[i] / t.nutrientNeed) ** 2 : 1;
      const vigour = water * airy * (1 - Math.max(drowning, stony)) * feed;
      let growth = t.growth * vigour * occ * space * light * fertility * t.maxBiomass * dev;
      // Woody stands can grow no faster than their plants can.
      if (woody && stems[i] > 0) growth = Math.min(growth, stems[i] * STEM_GROWTH[k] * Math.pow(size, 0.75) * vigour * light * fertility * dev);
      // Seedlings need a moist seedbed and light; runners and suckers just need room and water.
      // New plants: herbs join the sward; woody seedlings and suckers start in the understory.
      const seedlings = t.establishment * canEstablish * (1 - stony) * water * feed * seeds[i] * seedLight * seedLight * fertility * dev;
      const sprouts = t.clonal * clonal[i] * vigour * space * light * fertility * dev;
      const recruits = woody ? 0 : (seedlings * space + sprouts) * t.maxBiomass;
      // Drought and drowning (in real time); deep shade and, for full-grown woody plants, old age.
      const aging = oldAge > 0 ? oldAge * smoothstep(0.6, 1.2, size / t.stemMass) : 0;
      const shadedOut = occ > room ? SHADE_OUT * (occ - room) * days : 0;
      const loss = ((t.dieback * (1 - water) + flooded + smothered) * days + (SHADE_KILL * shadeStress * shadeStress + aging) * dev) * occ + shadedOut;
      // (Herbs never outgrow a full stand, even over a long step.)
      const grown = woody ? b[i] + growth : Math.min(Math.max(b[i], t.maxBiomass), b[i] + growth + recruits);
      const died = Math.min(grown, loss * t.maxBiomass);
      // Leaves, stems and moss shed each year (and regrown): the litter that builds soil and peat.
      const shed = t.turnover > 0 ? Math.min(grown - died, ((grown - died) * t.turnover * days) / 365) : 0;
      this.litter[i] += shed;
      b[i] = grown - died - shed;
      if (woody) {
        const n = stems[i];
        stems[i] = grown > 0 ? n * (b[i] / grown) : 0;
        // Big dead trees stand as snags; small plants fall as litter.
        if (died > 0 && t.layer === CANOPY && grown / n >= SNAG_MIN) {
          this.snags[i] += died;
          this.snagStems[i] += (died / grown) * n;
        } else if (died > 0) this.litter[i] += died;
        this.thin(k, i);
        this.regenerate(k, i, seedlings, sprouts, water, vigour, flooded + smothered, ssh, fertility, days, dev);
      } else if (died > 0) this.litter[i] += died; // what dies back stays standing or lies as litter

      // Transpiration: soil water first, the rest from the water table if roots reach it.
      const demand = transpire * occ * water;
      if (demand > 0) {
        const soilShare = gwWater > 0 ? 1 - t.groundwaterUse : 1;
        const fromSoil = Math.min(w.moisture[i], demand * soilShare);
        w.moisture[i] -= fromSoil;
        if (gwWater > 0) this.groundwater.drawRootWater(i, demand - fromSoil);
      }
      if (b[i] > 0 || this.regenBiomass[k][i] > 0) present = true;
    }
    this.present[k] = present;
  }

  /**
   * The understory of woody type k at cell i: seedlings and suckers grow up in the shade of
   * whatever stands over them (their own kind included), thin themselves, and join the stand
   * once there is none, they have grown to half its size, or they outweigh it. Kept apart so a stand of big trees
   * doesn't average its seedlings in, and then thin away adults in their place.
   */
  private regenerate(
    k: number,
    i: number,
    seedlings: number,
    sprouts: number,
    water: number,
    vigour: number,
    /** Die-off per day beyond drought's: drowning and airless roots. */
    dying: number,
    shade: number,
    fertility: number,
    days: number,
    dev: number,
  ): void {
    const t = PLANT_TYPES[k];
    const rb = this.regenBiomass[k];
    const rn = this.regenStems[k];
    // One cohort at a time: once the saplings outgrow seedlings, newcomers wait their turn
    // (mixed in, they'd be averaged up and thinned out in the saplings' place).
    if (rn[i] > 0 && rb[i] / rn[i] > COHORT * t.seedlingMass) seedlings = sprouts = 0;
    let n = rn[i] + seedlings + sprouts;
    if (n <= 0) return;
    let bm = rb[i] + (seedlings + sprouts * SUCKER) * t.seedlingMass;
    const tol = t.shadeTolerance;
    const light = 1 - shade + shade * tol * 0.4;
    bm += n * STEM_GROWTH[k] * Math.pow(bm / n, 0.75) * vigour * light * fertility * dev;
    const stress = shade * (1 - tol);
    const loss = Math.min(1, (t.dieback * (1 - water) + dying) * days + SHADE_KILL * stress * stress * dev);
    let dead = bm * loss;
    bm -= dead;
    n *= 1 - loss;
    const most = (THINNING[k] / bm) ** 2;
    if (n > most) {
      const lost = (n - most) * (bm / n);
      bm -= lost;
      dead += lost;
      n = most;
    }
    this.litter[i] += dead;
    if (bm <= 1e-7) {
      rb[i] = rn[i] = 0;
      return;
    }
    const stems = this.stems[k];
    const b = this.biomass[k];
    // They join the stand when there is none, when they have grown up to it, or when they
    // outweigh what is left of it (a few old trees among a thicket of young ones).
    if (stems[i] <= 0 || bm / n >= 0.5 * (b[i] / stems[i]) || bm >= b[i]) {
      b[i] += bm;
      stems[i] += n;
      rb[i] = rn[i] = 0;
      this.thin(k, i);
      return;
    }
    rb[i] = bm;
    rn[i] = n;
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

  /** No roots here: bare bedrock, or a pile of stone whose voids haven't silted up (logs and branches are fine). */
  private unrootable(i: number): boolean {
    const w = this.world;
    return (w.rock[i] * (1 - w.woodShare[i]) > 0.05 && w.rockFillFraction(i) < ROOTABLE_FILL) || w.soil.count[i] === 0;
  }

  /**
   * The plant community you'd see from above: the type showing the most ground through the
   * layers over it (a layer covers as much as its stands fill, up to all of it). -1 for bare
   * ground or less than `min` showing.
   */
  seenFromAbove(i: number, min = 0.12): number {
    let best = -1;
    let bestSeen = min;
    let open = 1; // the share of the ground the layers above leave in view
    for (let layer = CANOPY; layer >= HERB; layer--) {
      let filled = 0;
      for (const k of LAYER_TYPES[layer]) {
        const o = Math.min(1, this.biomass[k][i] / PLANT_TYPES[k].maxBiomass);
        filled += o;
        if (o * open >= bestSeen) {
          best = k;
          bestSeen = o * open;
        }
      }
      open *= 1 - Math.min(1, filled);
    }
    return best;
  }

  /** Wet ground: under water, waterlogged, a shallow water table, or soil near capacity. */
  isWet(i: number): boolean {
    const w = this.world;
    return this.waterlogged[i] > 0 || w.surfaceDepth(i) > 0.02 || this.groundwater.depthToWater(i) < 0.3 || w.moisture[i] > 0.7 * w.moistureCapacityAt(i);
  }

  /**
   * Shade each layer gets from the layers above it, as it stands at the start of the step: on
   * established plants, and on seedlings (which saplings shade too).
   */
  private shadeLayers(): void {
    for (const a of this.shadeAbove) a.fill(0);
    for (const a of this.seedShadeAbove) a.fill(0);
    for (let k = 0; k < PLANT_TYPES.length; k++) {
      const t = PLANT_TYPES[k];
      if (t.canopyClosure <= 0 || !this.present[k]) continue;
      const b = this.biomass[k];
      const r = this.regenBiomass[k];
      const c = t.canopyClosure / t.maxBiomass;
      for (let below = 0; below < t.layer; below++) {
        const shade = this.shadeAbove[below];
        const seed = this.seedShadeAbove[below];
        for (let i = 0; i < b.length; i++) {
          if (b[i] <= 0 && r[i] <= 0) continue;
          shade[i] += b[i] * c;
          seed[i] += (b[i] + r[i]) * c;
        }
      }
    }
  }

  /** Count days of waterlogged roots: standing water, or a water table just under the surface. */
  private soak(days: number): void {
    const w = this.world;
    for (let i = 0; i < w.cells; i++) {
      // Read once per step for every type: standing water, the water table, rooting room.
      this.depth[i] = w.surfaceDepth(i);
      this.toTable[i] = this.groundwater.depthToWater(i);
      this.noRoots[i] = this.unrootable(i) ? 1 : 0;
      w.soil.surfaceFracs(i, 0.1, this.fracs);
      this.gravel[i] = this.fracs[COBBLE];
      const wet = this.depth[i] > 0.02 || this.toTable[i] < WATERLOGGED_TABLE;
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
   * Fell the tree of type k standing at cell i: the plants of that type within its share of the
   * stand (a disc of one stem's ground area) are cut. Returns the biomass cut (kg).
   */
  fellTree(i0: number, k: number): number {
    const w = this.world;
    const W = w.width;
    const b = this.biomass[k];
    const n = this.stems[k];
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
    if ((w.rock[i] * (1 - w.woodShare[i]) > 0.05 && w.rockFillFraction(i) < ROOTABLE_FILL) || bedChange > 0.02) {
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
      const rate = (p.litterRotDry + (p.litterRotWet - p.litterRotDry) * wet) * this.rotting(i);
      const rotted = l * Math.min(1, rate * days);
      this.litter[i] = l - rotted;
      this.returnToSoil(i, rotted, false);
    }
  }

  /**
   * How fast organic matter rots here, relative to moist, airy soil: waterlogged soil runs out of
   * oxygen and sphagnum acidifies it, so litter piles up as peat. Drain it and the peat rots.
   */
  private rotting(i: number): number {
    const anoxia = smoothstep(0, ANOXIC_DAYS, this.waterlogged[i]);
    const moss = Math.min(1, this.biomass[MOSS][i] / PLANT_TYPES[MOSS].maxBiomass);
    return (1 - (1 - ANOXIC_DECAY) * anoxia) * (1 - MOSS_DECAY * moss);
  }

  /** Remove every plant of type k (its species doesn't grow in this region). */
  private clear(k: number): void {
    this.biomass[k].fill(0);
    this.stems[k].fill(0);
    this.regenBiomass[k].fill(0);
    this.regenStems[k].fill(0);
    this.present[k] = false;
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
      const rate = p.organicDecay * (0.2 + 0.8 * wet) * this.rotting(i);
      total += w.soil.removeFromTopsoil(i, ORGANIC, have * Math.min(1, rate * dt));
    }
    this.organicBudget.decomposed += total * p.dx * p.dx;
  }

  /**
   * Seed pressure for type k: neighbourhood occupancy (box-blurred) plus seed rain from outside;
   * and for clonal types, how much of the cells next door it already holds.
   */
  private computeSeedPressure(k: number): void {
    const t = PLANT_TYPES[k];
    const b = this.biomass[k];
    const s = this.seeds;
    const W = this.world.width;
    const H = this.world.height;
    // None on the map yet: only seeds from outside (no need to blur nothing).
    if (!this.present[k]) {
      s.fill(t.seedRain);
      this.clonalPressure.fill(0);
      return;
    }
    for (let i = 0; i < s.length; i++) s[i] = Math.min(1, b[i] / t.maxBiomass);
    if (t.clonal > 0) {
      const c = this.clonalPressure;
      c.set(s);
      boxBlur(c, this.scratch, W, H, 1);
    }
    boxBlur(s, this.scratch, W, H, t.seedRadius);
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
