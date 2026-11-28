import { describe, expect, it } from "vitest";
import { Groundwater } from "../src/sim/groundwater";
import { MARSH_FLORA, MOUNTAIN_FLORA } from "../src/sim/flora";
import { CATTAIL, GRASS, LATE_TREE, PLANT_TYPES, SEDGE, SHRUB, TREE, Vegetation, WILLOW } from "../src/sim/vegetation";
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
    expect(occ(SEDGE, 9)).toBeGreaterThan(0.3); // the shallows, under the cattails' shade
    for (const x of [0, 4, 8]) expect(occ(GRASS, x)).toBeLessThan(0.05);
    for (const x of [16, 24]) expect(occ(CATTAIL, x)).toBeLessThan(0.01); // dry banks
    let willow = 0;
    for (let x = 12; x < 30; x++) willow += occ(WILLOW, x);
    expect(willow).toBeGreaterThan(2); // willows on the wet banks
  });

  it("cattails coming into a canarygrass sward shade it out, and the plants map shows what's left", { timeout: 120_000 }, () => {
    // A drained marsh's canarygrass sward, the water table held 0.1 to 0.43 m down (ground rises
    // 3 cm a column), with or without cattails coming in.
    const sward = (cattails: boolean) => {
      const w = makeWorld(12, 4, (x) => 10.1 + x * 0.03, {}, [0.2, 0.55, 0.2, 0.05, 0], 6);
      w.pet = 4e-3 / DAY;
      const gw = new Groundwater(w);
      const veg = new Vegetation(w, gw);
      veg.flora = MARSH_FLORA.map((name, k) => (k === CATTAIL && !cattails ? null : name));
      veg.initialise((k) => (k === GRASS ? 0.33 : k === CATTAIL ? 0.3 : 0));
      veg.nutrients.fill(1);
      for (let d = 0; d < 365; d++) {
        gw.initialise(() => 10);
        for (let i = 0; i < w.cells; i++) w.moisture[i] = w.moistureCapacityAt(i) * Math.max(0.15, Math.min(1, 1 - gw.depthToWater(i) / 1.5));
        veg.step(DAY);
      }
      return { w, veg, occ: (k: number, x: number) => veg.biomass[k][w.index(x, 2)] / PLANT_TYPES[k].maxBiomass };
    };
    const marsh = sward(true);
    const open = sward(false);
    // Where the cattails grow dense (table 0.16-0.22 m down, above where grass drowns), the
    // grass is going; without them it stands: the shade did it, not the water.
    for (let x = 2; x <= 4; x++) {
      expect(marsh.occ(CATTAIL, x)).toBeGreaterThan(0.55);
      expect(marsh.occ(GRASS, x)).toBeLessThan(0.45);
      expect(open.occ(GRASS, x)).toBeGreaterThan(0.9);
    }
    // And the grass that's left mostly shows on the plants map: only the thinning sward under
    // the edge of the cattails (a mixed stand the map paints as cattail) hides.
    const { w, veg } = marsh;
    let grass = 0;
    let hidden = 0;
    for (let i = 0; i < w.cells; i++) {
      grass += veg.biomass[GRASS][i];
      if (veg.seenFromAbove(i) !== GRASS) hidden += veg.biomass[GRASS][i];
    }
    expect(hidden / grass).toBeLessThan(0.25);
  });

  // A restored beaver meadow: sixty ecological years beside a pond that floods each spring.
  const meadow = (grove: boolean) => {
    // Ground from 0.6 m under the pond (x = 0) to 2.35 m above it (x = 59).
    const z = (x: number) => 9.4 + x * 0.05;
    const w = makeWorld(60, 4, (x) => z(x), { ecologySpeed: 10 }, [0.4, 0.4, 0.2, 0, 0], 6);
    w.pet = 4e-3 / DAY;
    const gw = new Groundwater(w);
    const veg = new Vegetation(w, gw);
    veg.flora = MOUNTAIN_FLORA;
    veg.initialise((k) => (k === GRASS ? 0.1 : k === SHRUB ? 0.3 : k === TREE && grove ? 20 : 0));
    for (let d = 0; d < 6 * 365; d++) {
      const doy = d % 365;
      // A month's spring flood, and a storm every 40 days through the summer.
      const level = 10 + (doy >= 120 && doy < 150 ? 0.3 : doy >= 150 && doy < 300 && doy % 40 < 3 ? 0.18 : 0);
      gw.initialise(() => 10);
      for (let i = 0; i < w.cells; i++) {
        w.water[i] = Math.max(0, level - w.soilTop(i));
        w.moisture[i] = w.moistureCapacityAt(i) * Math.max(0.15, Math.min(1, 1 - gw.depthToWater(i) / 1.5));
      }
      veg.step(DAY);
    }
    /** Mean occupancy of type k from `lo` to `hi` m above the pond. */
    return (k: number, lo: number, hi: number) => {
      let s = 0;
      let n = 0;
      for (let x = 0; x < 60; x++) {
        const h = z(x) - 10;
        if (h < lo - 1e-6 || h > hi + 1e-6) continue;
        s += veg.biomass[k][w.index(x, 2)] / PLANT_TYPES[k].maxBiomass;
        n++;
      }
      return s / n;
    };
  };

  it("mountain meadow: willow carr between the sedge edge and the aspen and spruce on drier ground", { timeout: 120_000 }, () => {
    const occ = meadow(false);
    expect(occ(CATTAIL, -0.6, -0.15)).toBeGreaterThan(0.9);
    expect(occ(WILLOW, 0.15, 0.6)).toBeGreaterThan(0.8);
    // Over a table this shallow, aspen and spruce seedlings take but never amount to anything.
    expect(occ(TREE, 0.15, 0.6) + occ(LATE_TREE, 0.15, 0.6)).toBeLessThan(0.1);
    expect(occ(TREE, 0.7, 0.9) + occ(LATE_TREE, 0.7, 0.9)).toBeGreaterThan(0.4);
  });

  it("raise the water table under an aspen grove and it dies back, leaving the wet ground to willow", { timeout: 120_000 }, () => {
    const occ = meadow(true);
    expect(occ(TREE, 0.15, 0.45)).toBeLessThan(0.1);
    expect(occ(WILLOW, 0.15, 0.45)).toBeGreaterThan(0.8);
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
