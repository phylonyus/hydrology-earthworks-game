import { describe, expect, it } from "vitest";
import { Simulation } from "../src/sim/simulation";
import { driftInlet, INLET_SWITCH, inletAcross } from "../src/sim/terrain";
import type { World } from "../src/sim/world";
import { makeWorld } from "./helpers";

/** A sandy slope down to an open south edge, with a surging inlet across row 1. */
function inletSlope(): World {
  const w = makeWorld(40, 40, (x, y) => 0.01 * (40 - y) + 0.01 * Math.abs(x - 20), {}, [0.6, 0.3, 0.1, 0, 0], 4);
  w.openEdges = { north: false, south: true, west: false, east: false };
  w.sources = inletAcross(w, 20, 5, 0);
  w.surge = 10;
  return w;
}

describe("the map's inlet", () => {
  it("never scours a pit for itself below the ground it pours onto", { timeout: 120_000 }, () => {
    const w = inletSlope();
    const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    new Simulation(w).advance(3600);
    const W = w.width;
    // Deepest scour where it pours in (its cells and a margin, from the edge to 3 rows below)...
    const xs = w.sources.map((s) => s.x);
    const scour = (x: number, y: number) => z0[y * W + x] - w.ground(y * W + x);
    let entry = 0;
    for (let x = Math.min(...xs) - 2; x <= Math.max(...xs) + 2; x++) for (let y = 0; y < 4; y++) entry = Math.max(entry, scour(x, y));
    // ...against the channel's just past it.
    let below = 0;
    for (let x = 0; x < W; x++) below = Math.max(below, scour(x, 4));
    process.stderr.write(`entry scoured ${entry.toFixed(3)} m, channel below ${below.toFixed(3)} m\n`);
    expect(below).toBeGreaterThan(0.05); // the flood is scouring
    expect(entry).toBeLessThan(below + 0.03);
  });

  it("doesn't choke on its own sand: it builds up only with the fan below it", { timeout: 120_000 }, () => {
    // A thick, sandy flood onto gentle ground, then the water drains away.
    const w = makeWorld(40, 40, (x, y) => 0.003 * (40 - y) + 0.01 * Math.abs(x - 20), {}, [0.6, 0.3, 0.1, 0, 0], 4);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = inletAcross(w, 20, 5, 0);
    w.params.surgeSediment = [0.03, 0.01, 0, 0, 0];
    w.params.surgeRef = 3;
    w.surge = 3;
    const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    const sim = new Simulation(w);
    sim.advance(3600);
    w.surge = 0;
    sim.advance(1800);
    const W = w.width;
    const xs = w.sources.map((s) => s.x);
    let spike = 0;
    for (let x = Math.min(...xs) - 2; x <= Math.max(...xs) + 2; x++) {
      const past = (w.ground(4 * W + x - 1) + w.ground(4 * W + x) + w.ground(4 * W + x + 1)) / 3;
      for (let y = 0; y < 4; y++) spike = Math.max(spike, w.ground(y * W + x) - past);
    }
    let fan = 0;
    for (let x = 0; x < W; x++) fan = Math.max(fan, w.ground(6 * W + x) - z0[6 * W + x]);
    process.stderr.write(`entry stands up to ${spike.toFixed(3)} m above the ground past it; fan built ${fan.toFixed(3)} m
`);
    expect(fan).toBeGreaterThan(0.05); // the flood is building a fan
    expect(spike).toBeLessThan(0.2);
  });

  it("drifts to lower ground once its own deposits have built up", () => {
    const w = inletSlope();
    w.inletDrift = { lo: 8, hi: 32, halfWidth: 5 };
    const centre = () => w.sources.reduce((a, s) => a + s.x * (s.share ?? 1), 0);
    // Ground that's only a little lower elsewhere doesn't pull it out of its channel...
    expect(driftInlet(w)).toBe(false);
    // ...but a fan built up where it pours in sends the next flood round it.
    const W = w.width;
    for (let y = 0; y < 6; y++) for (let x = 13; x <= 27; x++) w.soil.deposit(y * W + x, [0.6, 0.3, 0.1, 0, 0], 1, 0.5);
    expect(driftInlet(w)).toBe(true);
    expect(Math.abs(centre() - 20)).toBeGreaterThan(5);
    expect(w.sources.reduce((a, s) => a + (s.share ?? 0), 0)).toBeCloseTo(1, 6);
    expect(INLET_SWITCH).toBeGreaterThan(0);
  });
});
