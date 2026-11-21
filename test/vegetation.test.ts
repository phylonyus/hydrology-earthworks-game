import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { GRAIN_CLASSES, ORGANIC } from "../src/sim/params";
import { GRASS, SHRUB, TREE, Vegetation } from "../src/sim/vegetation";
import type { World } from "../src/sim/world";
import { makeWorld } from "./helpers";

const DAY = 86400;

function setup(tableDepth: number): { w: World; gw: Groundwater; veg: Vegetation } {
  const w = makeWorld(40, 40, () => 10, {}, [0.7, 0.2, 0.1, 0, 0], 8);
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

describe("Soil organic matter", () => {
  /** World with a 20 cm topsoil over deep subsoil, so litter mixes into a realistic layer. */
  function withTopsoil(): { w: World; veg: Vegetation } {
    const { w, veg } = setup(8);
    for (let i = 0; i < w.cells; i++) w.soil.pushLayer(i, 0.2, [0.7, 0.2, 0.1, 0, 0], 0);
    return { w, veg };
  }

  it("grass dying back stands as litter, which rots into humus that holds more water", () => {
    const { w, veg } = withTopsoil();
    const i = w.index(20, 20);
    const capBefore = w.moistureCapacityAt(i);
    veg.initialise((k) => (k === GRASS ? 0.4 : 0));
    for (let d = 0; d < 60; d++) {
      w.moisture.fill(0);
      veg.step(DAY);
    }
    // Drought: the grass has cured into straw on the surface, barely rotted yet.
    expect(veg.biomass[GRASS][i]).toBeLessThan(0.1);
    expect(veg.litter[i]).toBeGreaterThan(0.25);
    expect(w.soil.topsoilFrac(i, ORGANIC)).toBeLessThan(0.002);
    const straw = veg.litter[i];
    // Slightly damp months (too dry for regrowth): the litter rots into the topsoil.
    for (let d = 0; d < 200; d++) {
      w.moisture.fill(0.1 * w.moistureCapacityAt(i));
      veg.step(DAY);
    }
    expect(veg.litter[i]).toBeLessThan(straw * 0.6);
    expect(w.soil.topsoilFrac(i, ORGANIC)).toBeGreaterThan(0.003);
    expect(w.moistureCapacityAt(i)).toBeGreaterThan(capBefore * 1.02);
    expect(veg.organicBudget.litter).toBeGreaterThan(0);
  });

  it("a flood sweeps up litter long before it can tear out living plants", () => {
    const { w, veg } = withTopsoil();
    veg.initialise((k) => (k === SHRUB ? 1 : 0));
    const i = w.index(20, 20);
    veg.litter[i] = 0.3;
    w.water[i] = 0.1;
    w.peakShear[i] = 8; // four times the litter threshold, well below what grown shrubs withstand
    veg.step(600);
    expect(veg.litter[i]).toBeLessThan(0.05);
    expect(veg.biomass[SHRUB][i]).toBeGreaterThan(0.95);
    expect(w.sediment[i * GRAIN_CLASSES + ORGANIC]).toBeGreaterThan(0.25 / w.params.humusDensity);
  });

  it("plants a flood tears out become organic suspended load", () => {
    const { w, veg } = withTopsoil();
    veg.initialise((k) => (k === GRASS ? 0.4 : 0));
    const i = w.index(20, 20);
    w.water[i] = 0.3;
    w.peakShear[i] = 40; // well past what grass withstands
    veg.step(600);
    expect(veg.biomass[GRASS][i]).toBeLessThan(0.1);
    expect(w.sediment[i * GRAIN_CLASSES + ORGANIC]).toBeGreaterThan(0.2 / w.params.humusDensity);
    expect(veg.organicBudget.washedAway).toBeGreaterThan(0);
  });

  it("humus decomposes, faster in moist soil", () => {
    const decay = (moist: boolean) => {
      const { w, veg } = withTopsoil();
      for (let i = 0; i < w.cells; i++) w.soil.mixIntoTopsoil(i, ORGANIC, 0.01);
      const i = w.index(20, 20);
      const before = w.soil.topsoilAmount(i, ORGANIC);
      for (let d = 0; d < 365; d++) {
        // Damp but below what seedlings need, so no new plants add litter.
        w.moisture.fill(moist ? 0.25 * w.moistureCapacityAt(i) : 0);
        veg.step(DAY);
      }
      return 1 - w.soil.topsoilAmount(i, ORGANIC) / before;
    };
    const wet = decay(true);
    const dry = decay(false);
    expect(wet).toBeGreaterThan(0.05);
    expect(wet).toBeLessThan(0.2);
    expect(dry).toBeLessThan(wet * 0.6);
  });

  it("humus speeds plant growth", () => {
    const grow = (humus: number) => {
      const { w, veg } = withTopsoil();
      for (let i = 0; i < w.cells; i++) w.soil.mixIntoTopsoil(i, ORGANIC, humus);
      veg.initialise((k) => (k === SHRUB ? 0.2 : 0));
      for (let d = 0; d < 2 * 365; d += 5) {
        w.moisture.fill(w.moistureCapacityAt(0) * 0.8);
        veg.step(5 * DAY);
      }
      return veg.total(SHRUB);
    };
    expect(grow(0.01)).toBeGreaterThan(grow(0) * 1.05);
  });

  /** A cottonwood grove grown from seed on a moist bar with groundwater in reach. */
  function grove(years: number) {
    const { w, veg } = setup(1.5);
    veg.initialise((k) => (k === TREE ? 0.01 : 0));
    const i = w.index(20, 20);
    const at: Array<{ perHa: number; kg: number }> = [];
    for (let y = 0; y < years; y++) {
      for (let d = 0; d < 365; d += 5) {
        w.moisture.fill(w.params.moistureCapacity * 0.5);
        veg.step(5 * DAY);
      }
      at.push({ perHa: veg.stems[TREE][i] * 1e4, kg: veg.biomass[TREE][i] / veg.stems[TREE][i] });
    }
    return { w, veg, at };
  }

  it("a grove thins from a sapling thicket to a few hundred big trees per hectare over decades", { timeout: 60_000 }, () => {
    const { at } = grove(30);
    expect(at[2].perHa).toBeGreaterThan(2000); // a thicket of saplings
    expect(at[2].kg).toBeLessThan(5);
    expect(at[9].kg).toBeLessThan(300); // still poles at ten years
    expect(at[29].perHa).toBeGreaterThan(120); // mature: ~170 cottonwoods per hectare
    expect(at[29].perHa).toBeLessThan(250);
    expect(at[29].kg).toBeGreaterThan(900);
  });

  it("a permanent pond drowns trees: they stand as snags, then fall as logs", { timeout: 60_000 }, () => {
    const { w, veg } = grove(30);
    const i = w.index(20, 20);
    const before = veg.biomass[TREE][i];
    const flood = (days: number) => {
      for (let d = 0; d < days; d += 5) {
        w.water.fill(0.6);
        veg.step(5 * DAY);
      }
    };
    flood(45);
    expect(veg.biomass[TREE][i]).toBeGreaterThan(before * 0.95); // a few weeks' flood is fine
    flood(365);
    expect(veg.biomass[TREE][i]).toBeLessThan(before * 0.05);
    expect(veg.snags[i]).toBeGreaterThan(before * 0.6);
    const snags = veg.snags[i];
    flood(3 * 365);
    expect(veg.snags[i]).toBeLessThan(snags * 0.65);
    expect(w.rock[i] * w.woodShare[i]).toBeGreaterThan(0.01); // fallen logs
  });
});
