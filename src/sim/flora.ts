/**
 * What each plant functional type is called on a map: the same simulated roles, filled by the
 * species of the region. Indexed like PLANT_TYPES; null where the region has no such plant (it
 * never seeds in, and the simulation skips it).
 */
export type Flora = readonly (string | null)[];

/** Sonoran / Chihuahuan desert washes. */
export const DESERT_FLORA: Flora = [
  "grama grass",
  "sedges & rushes",
  "cattail",
  "creosote bush",
  "coyote willow",
  "Fremont cottonwood",
  "velvet ash",
  null,
  null,
  null,
];

/** Semi-arid foothill valleys of the interior West. */
export const VALLEY_FLORA: Flora = [
  "bunchgrass",
  "sedges & rushes",
  "cattail",
  "big sagebrush",
  "sandbar willow",
  "plains cottonwood",
  "box elder",
  null,
  null,
  null,
];

/** Boreal peatland: fens along the streams, raised bogs between, spruce on the uplands. */
export const BOREAL_FLORA: Flora = [
  "bluejoint grass",
  "sedges",
  "cattail",
  null,
  "Bebb willow",
  "trembling aspen",
  "white spruce",
  "sphagnum moss",
  "leatherleaf",
  "black spruce",
];

/** Temperate river floodplain: marsh, wet meadow and bottomland forest. */
export const MARSH_FLORA: Flora = [
  "reed canarygrass",
  "tussock sedge",
  "broadleaf cattail",
  null,
  "sandbar willow",
  "eastern cottonwood",
  "silver maple",
  null,
  null,
  null,
];

/**
 * Mountain beaver meadows: willow carrs along the creek, aspen and spruce on the slopes; dried
 * out, sagebrush and dry grass.
 */
export const MOUNTAIN_FLORA: Flora = [
  "fescue & bluegrass",
  "beaked sedge",
  "cattail",
  "mountain big sagebrush",
  "Geyer willow",
  "quaking aspen",
  "Engelmann spruce",
  null,
  null,
  null,
];

/**
 * Interior Pacific Northwest salmon creeks: alder and willow along the water, Douglas-fir and
 * western redcedar on the valley walls.
 */
export const PNW_FLORA: Flora = [
  "tufted hairgrass",
  "slough sedge",
  "cattail",
  null,
  "Sitka willow",
  "red alder",
  "Douglas-fir & redcedar",
  null,
  null,
  null,
];
