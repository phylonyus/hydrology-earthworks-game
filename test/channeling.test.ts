import { it } from "vitest";
import { makeRng } from "../src/sim/noise";
import { Simulation } from "../src/sim/simulation";
import { makeWorld } from "./helpers";

/**
 * Channeling diagnostic (opt-in): CHANNELING=1 ROCKS=gap|tall|scatter|step|none ANGLE=30
 * [SECS=3600] [DUMP=1] npx vitest run test/channeling.test.ts --silent=false
 *
 * Flow from one source down an erodible plane whose fall line is ANGLE° off the grid's y axis,
 * past a structure: a low rock dam with a gap, a tall dam, a band of scattered rocks, or a 1 m
 * terrace step (a headcut). Prints where the scour goes (direction vs the fall line) and the
 * share of bed-change gradient energy within ±11.25° of a grid axis; DUMP=1 draws the bed
 * change. Last measured at 30° (3600 s): gap 0.03, tall 0.07, scatter 0.14, step 0.13.
 */
it.runIf(process.env.CHANNELING)("channeling around rock structures", { timeout: 600000 }, () => {
  const N = 80;
  const th = (Number(process.env.ANGLE ?? 30) * Math.PI) / 180;
  const fx = Math.sin(th);
  const fy = Math.cos(th);
  const rng = makeRng(3);
  const cx = 30;
  const cy = 24;
  const w = makeWorld(N, N, (x, y) => 0.04 * (N * 1.5 - (x * fx + y * fy)) + 0.01 * rng(), {}, [0.6, 0.3, 0.1, 0, 0], 4);
  w.openEdges = { north: false, west: false, south: true, east: true };
  const mode = process.env.ROCKS ?? "gap";
  const rr = makeRng(11);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const along = (x - cx) * fx + (y - cy) * fy;
      const across = (x - cx) * fy - (y - cy) * fx;
      const i = w.index(x, y);
      if (mode === "step") {
        // A 1 m terrace step across the fall line: the land drops just past it.
        w.bedrock[i] -= 1 / (1 + Math.exp(-(along - 0.5) / 0.3));
      } else if (mode === "gap") {
        // Low dense dam across the fall line with a 2-cell gap.
        if (Math.abs(along) < 0.8 && Math.abs(across) < 16 && Math.abs(across) > 1.2) w.rock[i] = 0.6;
      } else if (mode === "tall") {
        // Tall dam, no gap: ponds deep, leaks through and flanks around its ends.
        if (Math.abs(along) < 1.2 && Math.abs(across) < 12) w.rock[i] = 1.5;
      } else if (mode === "scatter") {
        // A 4 m band of scattered single rocks (35% of cells) across the slope.
        if (Math.abs(along) < 2 && Math.abs(across) < 18 && rr() < 0.35) w.rock[i] = 0.4;
      }
    }
  }
  w.sources = [{ x: Math.round(cx - 10 * fx), y: Math.round(cy - 10 * fy), rate: Number(process.env.RATE ?? 0.4) }];
  const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i) - w.rock[i]);
  new Simulation(w).advance(Number(process.env.SECS ?? 1800));
  const dz = (x: number, y: number) => w.ground(w.index(x, y)) - w.rock[w.index(x, y)] - z0[w.index(x, y)];
  // Downstream region only.
  let axis = 0;
  let total = 0;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let y = 2; y < N - 2; y++) {
    for (let x = 2; x < N - 2; x++) {
      const along = (x - cx) * fx + (y - cy) * fy;
      if (mode !== "step" && along < 3) continue;
      const d = dz(x, y);
      if (d < -0.02) {
        sx += (x - cx) * -d;
        sy += (y - cy) * -d;
        sw += -d;
      }
      const gx = (dz(x + 1, y) - dz(x - 1, y)) / 2;
      const gy = (dz(x, y + 1) - dz(x, y - 1)) / 2;
      const e = gx * gx + gy * gy;
      const a = ((((Math.atan2(gy, gx) * 180) / Math.PI) % 90) + 90) % 90;
      if (a < 11.25 || a > 78.75) axis += e;
      total += e;
    }
  }
  const dir = (Math.atan2(sx / sw, sy / sw) * 180) / Math.PI;
  if (process.env.DUMP) {
    const rows: string[] = [];
    for (let y = 10; y < N; y += 1) {
      let r = "|";
      for (let x = 0; x < N; x++) {
        const i = w.index(x, y);
        const v = dz(x, y) * 100;
        r += w.rock[i] > 0.05 ? "o" : v < -10 ? "#" : v < -3 ? "=" : v < -1 ? "-" : v > 3 ? "+" : v > 1 ? "." : " ";
      }
      rows.push(r);
    }
    console.log(rows.join("\n"));
  }
  console.log(`${mode} angle ${(th * 180 / Math.PI).toFixed(0)} axis ${(axis / total).toFixed(3)} scour direction ${dir.toFixed(0)}° (fall line ${(th * 180 / Math.PI).toFixed(0)}°)`);
});
