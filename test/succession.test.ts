import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { CATTAIL, GRASS, LATE_TREE, PLANT_TYPES, SEDGE, TREE, Vegetation, WILLOW } from "../src/sim/vegetation";
import { makeWorld } from "./helpers";

const DAY = 86400;

/** Flat ground with groundwater 1.5 m down, held there (recharge keeps up with the trees). */
function floodplain(size = 10, ecologySpeed = 1) {
  const w = makeWorld(size, size, () => 10, { ecologySpeed }, [0.6, 0.3, 0.1, 0, 0], 8);
  w.pet = 5e-3 / DAY;
  const gw = new Groundwater(w);
  const table = () => gw.initialise((_bx, _by, low) => low - 1.5);
  table();
  const veg = new Vegetation(w, gw);
  const years = (n: number, each?: (year: number) => void) => {
    for (let y = 0; y < n; y++) {
      table();
      for (let d = 0; d < 365; d += 5) {
        for (let c = 0; c < w.cells; c++) w.moisture[c] = w.moistureCapacityAt(c) * 0.5;
        veg.step(5 * DAY);
      }
      each?.(y);
    }
  };
  return { w, veg, years };
}

describe("Succession", () => {
  it("cottonwoods don't replace themselves; shade-tolerant trees grow up beneath them and take over", { timeout: 120_000 }, () => {
    const { w, veg, years } = floodplain();
    veg.initialise((k) => (k === TREE ? 20 : k === GRASS ? 0.2 : 0));
    const i = w.index(5, 5);
    years(60);
    // Under the full canopy: no new cottonwoods, but a bank of shade-tolerant saplings.
    expect(veg.biomass[TREE][i]).toBeGreaterThan(15);
    expect(veg.regenBiomass[LATE_TREE][i] + veg.biomass[LATE_TREE][i]).toBeGreaterThan(0.5);
    expect(veg.regenBiomass[TREE][i]).toBeLessThan(0.2);
    years(140);
    // Two centuries on, the old cottonwoods are mostly gone and the shade-tolerant forest holds.
    expect(veg.biomass[TREE][i]).toBeLessThan(6);
    expect(veg.biomass[LATE_TREE][i]).toBeGreaterThan(2 * veg.biomass[TREE][i]);
    expect(veg.biomass[LATE_TREE][i] / veg.stems[LATE_TREE][i]).toBeGreaterThan(300); // big trees, not saplings
  });

  it("wetland zonation: cattails in shallow water, sedges at the edge, no upland grass in the water", { timeout: 120_000 }, () => {
    // Ground rises from 0.8 m under a pond (x = 0) to 2 m above it (x = 39).
    const z = (x: number) => 9.2 + x * 0.07;
    const w = makeWorld(40, 4, (x) => z(x), {}, [0.5, 0.35, 0.15, 0, 0], 6);
    w.pet = 5e-3 / DAY;
    const gw = new Groundwater(w);
    gw.initialise(() => 10);
    const veg = new Vegetation(w, gw);
    veg.initialise((k) => (k === GRASS ? 0.1 : 0));
    for (let d = 0; d < 8 * 365; d++) {
      for (let i = 0; i < w.cells; i++) {
        w.water[i] = Math.max(0, 10 - w.soilTop(i));
        w.moisture[i] = w.moistureCapacityAt(i) * Math.max(0.15, Math.min(1, 1 - gw.depthToWater(i) / 1.5));
      }
      veg.step(DAY);
    }
    const occ = (k: number, x: number) => veg.biomass[k][w.index(x, 2)] / PLANT_TYPES[k].maxBiomass;
    for (const x of [0, 4, 8]) expect(occ(CATTAIL, x)).toBeGreaterThan(0.6); // 0.8 to 0.25 m deep
    expect(occ(SEDGE, 9)).toBeGreaterThan(0.5); // the shallows
    for (const x of [0, 4, 8]) expect(occ(GRASS, x)).toBeLessThan(0.05);
    for (const x of [16, 24]) expect(occ(CATTAIL, x)).toBeLessThan(0.01); // dry banks
    let willow = 0;
    for (let x = 12; x < 30; x++) willow += occ(WILLOW, x);
    expect(willow).toBeGreaterThan(2); // willows on the wet banks
  });

  it("willows ride out a season's flood that is killing cottonwoods", { timeout: 60_000 }, () => {
    const { w, veg, years } = floodplain(6);
    veg.initialise((k) => (k === TREE ? 10 : k === WILLOW ? 3 : 0));
    years(1);
    const i = w.index(3, 3);
    const tree = veg.biomass[TREE][i];
    const willow = veg.biomass[WILLOW][i];
    for (let d = 0; d < 110; d += 5) {
      w.water.fill(0.4);
      veg.step(5 * DAY);
    }
    expect(veg.biomass[TREE][i]).toBeLessThan(tree * 0.8);
    expect(veg.biomass[WILLOW][i]).toBeGreaterThan(willow * 0.95);
  });

  it("the ecological clock: at 10x a grove grows up in a few calendar years, but floods drown it no faster", { timeout: 60_000 }, () => {
    const { w, veg, years } = floodplain(6, 10);
    veg.initialise((k) => (k === TREE ? 0.01 : 0));
    const i = w.index(3, 3);
    years(4);
    expect(veg.biomass[TREE][i] / veg.stems[TREE][i]).toBeGreaterThan(900); // full-grown cottonwoods
    const before = veg.biomass[TREE][i];
    for (let d = 0; d < 45; d += 5) {
      w.water.fill(0.4);
      veg.step(5 * DAY);
    }
    // A six-week flood is within what cottonwoods stand, whatever the ecological clock.
    expect(veg.biomass[TREE][i]).toBeGreaterThan(before * 0.9);
  });
});
