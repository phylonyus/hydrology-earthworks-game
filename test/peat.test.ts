import { describe, expect, it } from "vitest";
import { BOREAL_FLORA } from "../src/sim/flora";
import { Groundwater } from "../src/sim/groundwater";
import { ORGANIC } from "../src/sim/params";
import { CATTAIL, GRASS, MOSS, PLANT_TYPES, SEDGE, Vegetation } from "../src/sim/vegetation";
import type { World } from "../src/sim/world";
import { makeWorld } from "./helpers";

const DAY = 86400;
const PEAT: [number, number, number, number, number] = [0.02, 0.05, 0.03, 0.9, 0];
const LOAM: [number, number, number, number, number] = [0.4, 0.4, 0.2, 0, 0];

/** Organic matter in a cell's whole soil column (m). */
function organic(w: World, i: number): number {
  const s = w.soil;
  let sum = 0;
  for (let c = 0; c < s.count[i]; c++) {
    const slot = i * s.maxLayers + c;
    sum += s.thick[slot] * s.frac[slot * 5 + ORGANIC];
  }
  return sum;
}

/** A small peatland or mineral plot with its regional water table `table` m under the surface. */
function plot(table: number, peat: boolean) {
  const w = makeWorld(8, 8, () => 10, {}, peat ? PEAT : LOAM, peat ? 1.5 : 3);
  w.pet = 2e-3 / DAY;
  const gw = new Groundwater(w);
  const hold = () => gw.initialise((_bx, _by, low) => low - table);
  hold();
  const veg = new Vegetation(w, gw);
  veg.flora = BOREAL_FLORA;
  return { w, gw, veg, hold };
}

describe("Peat", () => {
  it("waterlogged sedge builds peat; drained, the peat rots and the ground sinks", { timeout: 60_000 }, () => {
    const run = (table: number) => {
      const { w, veg, hold } = plot(table, true);
      veg.initialise((k) => (k === SEDGE ? 0.7 : 0));
      const i = w.index(4, 4);
      const before = organic(w, i);
      const ground = w.soilTop(i);
      for (let d = 0; d < 3 * 365; d++) {
        hold();
        for (let c = 0; c < w.cells; c++) w.moisture[c] = w.moistureCapacityAt(c) * (table < 0.1 ? 1 : 0.5);
        veg.step(DAY);
      }
      return { gained: organic(w, i) - before, sank: ground - w.soilTop(i) };
    };
    const wet = run(0);
    const drained = run(1.2);
    expect(wet.gained).toBeGreaterThan(0); // litter piles up faster than it rots
    expect(drained.gained).toBeLessThan(-0.01); // centimetres of peat lost to the air
    expect(drained.sank).toBeGreaterThan(0.01);
  });

  it("a fen is fed by welling groundwater; a deep, rain-fed bog is starved of nutrients", () => {
    const fen = plot(0, true);
    const bog = plot(1.0, true);
    const mineral = plot(1.0, false);
    for (const p of [fen, bog, mineral]) p.veg.initialise(() => 0);
    const i = fen.w.index(4, 4);
    expect(fen.veg.nutrients[i]).toBeGreaterThan(0.4);
    expect(bog.veg.nutrients[i]).toBeLessThan(0.1);
    expect(mineral.veg.nutrients[i]).toBe(1);
  });

  it("sphagnum wins the bog, sedges win the fen", { timeout: 60_000 }, () => {
    const grow = (table: number) => {
      const { w, veg, hold } = plot(table, true);
      veg.initialise((k) => (k === MOSS ? 0.1 : k === SEDGE ? 0.1 : 0));
      for (let d = 0; d < 2 * 365; d++) {
        hold();
        // Rain keeps the moss lawn soaked either way: the difference is what feeds it.
        for (let c = 0; c < w.cells; c++) w.moisture[c] = w.moistureCapacityAt(c);
        veg.step(DAY);
      }
      const i = w.index(4, 4);
      return { moss: veg.biomass[MOSS][i], sedge: veg.biomass[SEDGE][i] };
    };
    const bog = grow(1.0);
    const fen = grow(0);
    expect(bog.moss).toBeGreaterThan(2 * bog.sedge);
    expect(fen.sedge).toBeGreaterThan(fen.moss);
  });

  /**
   * Who wins a deep-peat plot with the table held `table` m down (negative: a pool that deep),
   * the groundwater `mineral` (1: it came through the till; 0: rain soaked into the peat).
   */
  const contest = (table: number, mineral: number) => {
    const { w, gw, veg, hold } = plot(table, true);
    gw.mineral.fill(mineral);
    veg.initialise((k) => ([GRASS, SEDGE, CATTAIL, MOSS].includes(k) ? 0.05 : 0));
    for (let d = 0; d < 2 * 365; d++) {
      hold();
      // The water table alone wets the moss, by capillary rise through the peat.
      for (let c = 0; c < w.cells; c++) w.water[c] = Math.max(0, -table);
      gw.capillaryRise(DAY);
      veg.step(DAY);
    }
    const i = w.index(4, 4);
    const occ = (k: number) => veg.biomass[k][i] / PLANT_TYPES[k].maxBiomass;
    return { grass: occ(GRASS), sedge: occ(SEDGE), cattail: occ(CATTAIL), moss: occ(MOSS) };
  };

  it("a re-wetted bog stays moss from its pools down to a table 20 cm under: rain brings no nutrients", { timeout: 120_000 }, () => {
    for (const table of [-0.05, 0, 0.1]) {
      const r = contest(table, 0);
      expect(r.moss, `moss, table ${table}`).toBeGreaterThan(0.7);
      expect(Math.max(r.grass, r.sedge, r.cattail), `others, table ${table}`).toBeLessThan(0.1);
    }
    const edge = contest(0.2, 0);
    expect(edge.moss).toBeGreaterThan(edge.grass);
    // Drained further, the moss dries out and the grass takes it.
    const dry = contest(0.3, 0);
    expect(dry.moss).toBeLessThan(0.1);
    expect(dry.grass).toBeGreaterThan(0.3);
  });

  it("the same pool fed by groundwater from the till turns to fen: cattails and sedge", { timeout: 60_000 }, () => {
    const r = contest(-0.05, 1);
    expect(r.cattail).toBeGreaterThan(0.5);
    expect(r.cattail).toBeGreaterThan(r.moss);
  });

  it("groundwater remembers where it soaked in: through deep peat it stays rain, through mineral soil it doesn't", () => {
    const run = (peat: boolean) => {
      const { w, gw, veg } = plot(1, peat);
      veg.initialise(() => 0); // reads the soil: how much the water picks up soaking in
      gw.mineral.fill(0.5);
      for (let d = 0; d < 200; d++) {
        for (let c = 0; c < w.cells; c++) w.recharge[c] = 0.005;
        gw.step(DAY);
      }
      return gw.mineral[0];
    };
    expect(run(true)).toBeLessThan(0.2);
    expect(run(false)).toBeGreaterThan(0.8);
  });
});
