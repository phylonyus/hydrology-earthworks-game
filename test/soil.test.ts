import { describe, expect, it } from "vitest";
import { COBBLE, GRAIN_CLASSES, ORGANIC, SAND } from "../src/sim/params";
import { SoilLayers, TOPSOIL_DEPTH } from "../src/sim/soil";

describe("SoilLayers", () => {
  it("merges deposits within an epoch and starts new layers across epochs", () => {
    const s = new SoilLayers(1, 4);
    s.deposit(0, [0.1, 0, 0, 0, 0], 1);
    s.deposit(0, [0, 0.1, 0, 0, 0], 1);
    expect(s.count[0]).toBe(1);
    expect(s.topFrac(0, 0)).toBeCloseTo(0.5);
    s.deposit(0, [0, 0, 0.2, 0, 0], 2);
    expect(s.count[0]).toBe(2);
    expect(s.total[0]).toBeCloseTo(0.4);
  });

  it("removes across layers and reports removed composition", () => {
    const s = new SoilLayers(1, 4);
    s.pushLayer(0, 0.5, [1, 0, 0, 0, 0], 0);
    s.pushLayer(0, 0.2, [0, 0, 1, 0, 0], 0);
    const out = new Float64Array(GRAIN_CLASSES);
    const got = s.remove(0, 0.3, out);
    expect(got).toBeCloseTo(0.3);
    expect(out[2]).toBeCloseTo(0.2);
    expect(out[0]).toBeCloseTo(0.1);
    expect(s.count[0]).toBe(1);
    expect(s.total[0]).toBeCloseTo(0.4);
  });

  it("winnows: washes the fines out and leaves the stones behind as a lag on top", () => {
    const s = new SoilLayers(1, 6);
    s.pushLayer(0, 1, [0.4, 0.3, 0.1, 0, 0.2], 0);
    const out = new Float64Array(GRAIN_CLASSES);
    // 0.4 m of fines goes from the top 0.5 m, whose 0.1 m of stones stay.
    expect(s.winnow(0, 0.4, COBBLE, out, 1)).toBeCloseTo(0.4);
    expect(out[COBBLE]).toBe(0);
    expect(out[SAND] + out[1] + out[2]).toBeCloseTo(0.4);
    expect(s.total[0]).toBeCloseTo(0.6);
    expect(s.count[0]).toBe(2);
    expect(s.topFrac(0, COBBLE)).toBe(1);
    expect(s.thick[1]).toBeCloseTo(0.1);
    // More washing works under the lag, which stays one layer on top and thickens.
    s.winnow(0, 0.2, COBBLE, out, 2);
    expect(s.count[0]).toBe(2);
    expect(s.thick[1]).toBeCloseTo(0.15);
    expect(s.total[0]).toBeCloseTo(0.4);
    // The surface the flow works on is mostly stones now.
    const f = new Float64Array(GRAIN_CLASSES);
    expect(s.surfaceFracs(0, 0.2, f)).toBeCloseTo(0.2);
    expect(f[COBBLE]).toBeCloseTo((0.15 + 0.05 * 0.2) / 0.2);
  });

  it("never removes more than exists", () => {
    const s = new SoilLayers(1, 4);
    s.pushLayer(0, 0.1, [1, 1, 1, 0, 0], 0);
    expect(s.remove(0, 5, null)).toBeCloseTo(0.1);
    expect(s.count[0]).toBe(0);
    expect(s.total[0]).toBe(0);
  });

  it("merges the thinnest adjacent pair when full, conserving thickness", () => {
    const s = new SoilLayers(1, 3);
    s.pushLayer(0, 1, [1, 0, 0, 0, 0], 0);
    s.pushLayer(0, 0.1, [0, 1, 0, 0, 0], 0);
    s.pushLayer(0, 0.1, [0, 0, 1, 0, 0], 0);
    s.deposit(0, [0.5, 0, 0, 0, 0], 9);
    expect(s.count[0]).toBe(3);
    expect(s.total[0]).toBeCloseTo(1.7);
    s.recomputeTotal(0);
    expect(s.total[0]).toBeCloseTo(1.7);
  });

  it("splits a thick top layer so litter builds a distinct 10 cm topsoil", () => {
    const s = new SoilLayers(1, 4);
    s.pushLayer(0, 0.5, [1, 0, 0, 0, 0], 0);
    expect(s.mixIntoTopsoil(0, ORGANIC, 0.01)).toBe(true);
    expect(s.count[0]).toBe(2);
    expect(s.thick[1]).toBeCloseTo(TOPSOIL_DEPTH + 0.01);
    expect(s.topFrac(0, ORGANIC)).toBeCloseTo(0.01 / (TOPSOIL_DEPTH + 0.01));
    expect(s.total[0]).toBeCloseTo(0.51);
    // Decomposition takes humus back out of the topsoil, never more than is there.
    expect(s.removeFromTopsoil(0, ORGANIC, 0.004)).toBeCloseTo(0.004);
    expect(s.thick[1] * s.frac[1 * GRAIN_CLASSES + ORGANIC]).toBeCloseTo(0.006);
    const rest = s.topsoilAmount(0, ORGANIC);
    expect(s.removeFromTopsoil(0, ORGANIC, 1)).toBeCloseTo(rest);
    expect(s.topsoilFrac(0, ORGANIC)).toBeLessThan(0.005); // the thinned layer brings a little more into the window
  });

  it("shares litter among thin layers in the topsoil instead of swamping a fresh deposit", () => {
    const s = new SoilLayers(1, 4);
    s.pushLayer(0, 0.1, [1, 0, 0, 0, 0], 0);
    s.pushLayer(0, 0.02, [0, 1, 0, 0, 0], 5); // a 2 cm flood deposit
    s.mixIntoTopsoil(0, ORGANIC, 0.01);
    expect(s.count[0]).toBe(2);
    expect(s.total[0]).toBeCloseTo(0.13);
    // The deposit holds a fifth of the topsoil, so it gets about a fifth of the litter.
    expect(s.thick[1] * s.frac[1 * GRAIN_CLASSES + ORGANIC]).toBeCloseTo(0.002, 4);
    // The 10 cm window now spans the 2.2 cm deposit and 7.8 cm of the thickened layer below.
    expect(s.topsoilFrac(0, ORGANIC)).toBeCloseTo(0.002 / 0.1 + (0.078 * 0.008) / 0.108 / 0.1, 4);
  });
});
