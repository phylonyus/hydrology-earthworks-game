import { defaultParams, type PerClass, type SimParams } from "../src/sim/params";
import { World } from "../src/sim/world";

/**
 * World with uniform soil over bedrock and a ground surface given by `elevation(x, y)`.
 * All edges closed, no infiltration unless overridden, no evaporation (pet stays 0), and plants
 * on the real calendar (ecologySpeed 1).
 */
export function makeWorld(
  w: number,
  h: number,
  elevation: (x: number, y: number) => number,
  overrides: Partial<SimParams> = {},
  texture: Readonly<PerClass> = [0.34, 0.33, 0.33, 0, 0],
  soilDepth = 2,
): World {
  // Plants on the real calendar, so tests read in real years.
  const params: SimParams = { ...defaultParams(), infiltration: [0, 0, 0, 0, 0], ecologySpeed: 1, ...overrides };
  const world = new World(w, h, params);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = world.index(x, y);
      const z = elevation(x, y);
      world.bedrock[i] = z - soilDepth;
      world.soil.pushLayer(i, soilDepth, texture, 0);
    }
  }
  world.openEdges = { north: false, south: false, west: false, east: false };
  return world;
}

export function relErr(a: number, b: number): number {
  return Math.abs(a - b) / Math.max(1e-12, Math.abs(b));
}
