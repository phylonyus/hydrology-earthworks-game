import { describe, expect, it } from "vitest";
import { dropRock, pickPourCell, ROCK_PARCEL } from "../src/sim/edits";
import { makeRng } from "../src/sim/noise";
import { makeWorld } from "./helpers";

describe("poured rock", () => {
  it("piles up on flat ground no steeper than loose rock stands, conserving volume", () => {
    const w = makeWorld(41, 41, () => 0);
    const rand = makeRng(7);
    const n = 300;
    for (let k = 0; k < n; k++) dropRock(w, w.index(20, 20), rand);
    const total = w.rock.reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(n * ROCK_PARCEL, 4);
    // A heap, highest in the middle and spread over many cells.
    let covered = 0;
    let maxStep = 0;
    for (let y = 1; y < 40; y++) {
      for (let x = 1; x < 40; x++) {
        const i = w.index(x, y);
        if (w.rock[i] > 0) covered++;
        maxStep = Math.max(maxStep, w.rock[i] - w.rock[i + 1], w.rock[i] - w.rock[i + w.width]);
      }
    }
    expect(w.rock[w.index(20, 20)]).toBe(Math.max(...w.rock));
    expect(covered).toBeGreaterThan(30);
    expect(maxStep).toBeLessThanOrEqual(w.params.rockRepose + 1e-6);
  });

  it("tumbles off a headcut lip into the plunge pool below", () => {
    // Upstream bench at 2 m (y < 10), a vertical drop, and a 0.5 m deep pool at y = 11..13.
    const w = makeWorld(20, 30, (_x, y) => (y < 10 ? 2 : y >= 11 && y <= 13 ? -0.5 : 0));
    const rand = makeRng(3);
    const path = dropRock(w, w.index(10, 9), rand);
    const rest = path[path.length - 1];
    const ry = Math.floor(rest / w.width);
    expect(ry).toBeGreaterThanOrEqual(10);
    expect(w.rock[w.index(10, 9)]).toBe(0); // nothing stays on the lip
    // Keep pouring: the pool fills before rock climbs the face.
    for (let k = 0; k < 40; k++) dropRock(w, w.index(10, 9), rand);
    let inPool = 0;
    for (let y = 11; y <= 13; y++) for (let x = 0; x < 20; x++) inPool += w.rock[w.index(x, y)];
    expect(inPool).toBeGreaterThan(0.5 * 41 * ROCK_PARCEL);
  });

  /** Pour `n` rocks from a brush of `radius` at (cx, cy), each landing before the next. */
  const pour = (w: ReturnType<typeof makeWorld>, cx: number, cy: number, radius: number, n: number, seed: number) => {
    const rand = makeRng(seed);
    for (let k = 0; k < n; k++) dropRock(w, pickPourCell(w, cx, cy, radius, () => 0, rand), rand);
  };

  it("from a wide brush, fills a channel's low spots first: an even course, one rock deep", () => {
    // A V-shaped channel running north-south (x = 20 its middle), sides at 4%.
    const w = makeWorld(41, 30, (x) => 0.04 * Math.abs(x - 20));
    pour(w, 20, 15, 6, 60, 5);
    // 60 rocks over a brush of ~110 cells: scattered at random, some cells would get two or
    // three; poured onto the lowest ground, the low middle fills one rock deep first.
    expect(Math.max(...w.rock)).toBeLessThanOrEqual(ROCK_PARCEL * 1.01);
    let middle = 0;
    for (let y = 10; y <= 20; y++) if (w.rock[w.index(20, y)] > 0 || w.rock[w.index(19, y)] > 0) middle++;
    expect(middle).toBeGreaterThanOrEqual(9);
  });

  it("from a narrow brush, still stacks up into a tall pile", () => {
    const w = makeWorld(41, 41, () => 0);
    pour(w, 20, 20, 0.5, 120, 9);
    expect(w.ground(w.index(20, 20))).toBeGreaterThan(0.5);
  });
});
