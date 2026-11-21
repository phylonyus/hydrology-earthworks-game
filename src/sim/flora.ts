/**
 * What each plant functional type is called on a map: the same simulated roles, filled by the
 * species of the region. Indexed like PLANT_TYPES.
 */
export type Flora = readonly string[];

/** Sonoran / Chihuahuan desert washes. */
export const DESERT_FLORA: Flora = [
  "grama grass",
  "sedges & rushes",
  "cattail",
  "creosote bush",
  "coyote willow",
  "Fremont cottonwood",
  "velvet ash",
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
];
