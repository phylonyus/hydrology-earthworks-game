import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { GRASS, SHRUB, TREE, Vegetation } from "../src/sim/vegetation";
import type { World } from "../src/sim/world";
import { makeWorld } from "./helpers";

const DAY = 86400;

function setup(tableDepth: number): { w: World; gw: Groundwater; veg: Vegetation } {
  const w = makeWorld(40, 40, () => 10, {}, [0.7, 0.2, 0.1, 0], 8);
  w.pet = 6e-3 / DAY;
  const gw = new Groundwater(w);
  gw.initialise((_bx, _by, low) => low - tableDepth);
  const veg = new Vegetation(w, gw);
  return { w, gw, veg };
}

describe("Vegetation", () => {
  it("grass greens up after rain and dies back in drought", () => {
    const { w, veg } = setup(8);
    veg.initialise((k) => (k === GRASS ? 0.01 : 0));
    w.moisture.fill(w.params.moistureCapacity);
    for (let d = 0; d < 15; d++) veg.step(DAY);
    const flush = veg.total(GRASS);
    expect(flush).toBeGreaterThan(0.01 * w.cells * 3);
    w.moisture.fill(0);
    for (let d = 0; d < 60; d++) {
      w.moisture.fill(0);
      veg.step(DAY);
    }
    expect(veg.total(GRASS)).toBeLessThan(flush * 0.3);
  });

  it("spreads outward from an established patch", () => {
    const grow = (withParent: boolean) => {
      const { w, veg } = setup(8);
      veg.initialise((k, i) => {
        if (k !== SHRUB || !withParent) return 0;
        const x = i % 40;
        const y = Math.floor(i / 40);
        return Math.abs(x - 12) <= 2 && Math.abs(y - 20) <= 2 ? 2.5 : 0;
      });
      for (let d = 0; d < 120; d++) {
        w.moisture.fill(w.params.moistureCapacity * 0.8);
        veg.step(DAY);
      }
      return veg.biomass[SHRUB][w.index(17, 20)];
    };
    expect(grow(true)).toBeGreaterThan(grow(false) * 2);
  });

  it("trees thrive only where groundwater is within reach", () => {
    const grow = (tableDepth: number) => {
      const { w, veg } = setup(tableDepth);
      veg.initialise((k) => (k === TREE ? 2 : 0));
      for (let d = 0; d < 365; d++) {
        w.moisture.fill(w.params.moistureCapacity * 0.2);
        veg.step(DAY);
      }
      return veg.total(TREE);
    };
    expect(grow(2)).toBeGreaterThan(grow(7) * 3);
  });

  it("flood scour strips plants", () => {
    const { w, veg } = setup(8);
    veg.initialise((k) => (k === GRASS ? 0.3 : 0));
    w.peakShear.fill(40);
    veg.step(60);
    expect(veg.total(GRASS)).toBeLessThan(0.3 * w.cells * 0.2);
  });
});
