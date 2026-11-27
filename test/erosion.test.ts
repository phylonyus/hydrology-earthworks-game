import { describe, expect, it } from "vitest";
import { makeRng } from "../src/sim/noise";
import { bedCriticalShear } from "../src/sim/erosion";
import { CLAY, COBBLE, defaultParams, GRAIN_CLASSES, type PerClass, SAND, withStones } from "../src/sim/params";
import { Simulation } from "../src/sim/simulation";
import { TREE } from "../src/sim/vegetation";
import type { World } from "../src/sim/world";
import { inletAcross } from "../src/sim/terrain";
import { makeWorld, relErr } from "./helpers";

/** Column-centre ground profile along y. */
function profile(w: World, x: number): number[] {
  return Array.from({ length: w.height }, (_, y) => w.ground(w.index(x, y)));
}

/** Amount-weighted mean y of material of class k deposited after the initial terrain. */
function depositCentroid(w: World, k: number): number {
  const L = w.soil.maxLayers;
  let sum = 0;
  let wsum = 0;
  for (let i = 0; i < w.cells; i++) {
    for (let l = 0; l < w.soil.count[i]; l++) {
      const s = i * L + l;
      if (w.soil.epoch[s] === 0) continue;
      const a = w.soil.thick[s] * w.soil.frac[s * GRAIN_CLASSES + k];
      sum += a * Math.floor(i / w.width);
      wsum += a;
    }
  }
  return sum / wsum;
}

/**
 * Erodible plane whose fall line runs 30° off the grid's y axis, fed by one source upslope of
 * the point (30, 24); `place` can put structures there (along/across the fall line from it).
 * Returns the direction from that point to the centre of the scour below it (degrees from +y
 * toward +x) and the share of bed-change gradient energy within ±11.25° of a grid axis.
 */
function scourOnTiltedPlane(
  seconds: number,
  place: (w: World, along: number, across: number, i: number) => void,
): { direction: number; axisShare: number } {
  const N = 80;
  const th = Math.PI / 6;
  const fx = Math.sin(th);
  const fy = Math.cos(th);
  const [cx, cy] = [30, 24];
  const rng = makeRng(3);
  const w = makeWorld(N, N, (x, y) => 0.04 * (N * 1.5 - (x * fx + y * fy)) + 0.01 * rng(), {}, [0.6, 0.3, 0.1, 0, 0], 4);
  w.openEdges = { north: false, west: false, south: true, east: true };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) place(w, (x - cx) * fx + (y - cy) * fy, (x - cx) * fy - (y - cy) * fx, w.index(x, y));
  }
  w.sources = [{ x: Math.round(cx - 10 * fx), y: Math.round(cy - 10 * fy), rate: 0.4 }];
  const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i) - w.rock[i]);
  new Simulation(w).advance(seconds);
  const dz = (x: number, y: number) => w.ground(w.index(x, y)) - w.rock[w.index(x, y)] - z0[w.index(x, y)];
  let [sw, sx, sy, axis, total] = [0, 0, 0, 0, 0];
  for (let y = 2; y < N - 2; y++) {
    for (let x = 2; x < N - 2; x++) {
      if ((x - cx) * fx + (y - cy) * fy < 3) continue;
      const scour = Math.max(0, -dz(x, y) - 0.02);
      sw += scour;
      sx += scour * (x - cx);
      sy += scour * (y - cy);
      const gx = (dz(x + 1, y) - dz(x - 1, y)) / 2;
      const gy = (dz(x, y + 1) - dz(x, y - 1)) / 2;
      const a = ((((Math.atan2(gy, gx) * 180) / Math.PI) % 90) + 90) % 90;
      if (a < 11.25 || a > 78.75) axis += gx * gx + gy * gy;
      total += gx * gx + gy * gy;
    }
  }
  const direction = (Math.atan2(sx / sw, sy / sw) * 180) / Math.PI;
  return { direction, axisShare: axis / total };
}

describe("erosion and deposition", () => {
  it("cuts a channel down the fall line, not along the grid axes", { timeout: 60_000 }, () => {
    // Old axis-only flow: 54°. With diagonal connections: ~43°.
    const { direction } = scourOnTiltedPlane(1200, () => {});
    expect(Math.abs(direction - 30)).toBeLessThan(16);
  });

  it("flow forced around a tall rock dam still scours down the fall line", { timeout: 60_000 }, () => {
    const { direction, axisShare } = scourOnTiltedPlane(1500, (w, along, across, i) => {
      if (Math.abs(along) < 1.2 && Math.abs(across) < 12) w.rock[i] = 1.5;
    });
    // Old axis-only flow: 64°, axis share 0.25. With diagonal connections: ~26°, 0.13.
    expect(Math.abs(direction - 30)).toBeLessThan(10);
    expect(axisShare).toBeLessThan(0.18);
  });

  it("conserves solid mass in a closed domain", () => {
    const w = makeWorld(24, 60, (x, y) => 0.06 * (60 - y) + 0.1 * Math.sin(x));
    w.sources = [{ x: 12, y: 1, rate: 0.3 }];
    const sim = new Simulation(w);
    const before = w.totalSediment();
    sim.advance(300);
    expect(relErr(w.totalSediment(), before)).toBeLessThan(1e-4);
  });

  it("sorts grains: sand settles nearer the inflow than clay", () => {
    // Steep erodible ramp feeding a flat basin.
    const w = makeWorld(12, 100, (_x, y) => (y < 30 ? 0.08 * (30 - y) : 0));
    w.sources = Array.from({ length: 4 }, (_, j) => ({ x: 4 + j, y: 0, rate: 0.06 }));
    const sim = new Simulation(w);
    sim.advance(600);
    const sand = depositCentroid(w, SAND);
    const clay = depositCentroid(w, CLAY);
    expect(sand).toBeGreaterThan(25);
    expect(clay - sand).toBeGreaterThan(5);
  });

  it("a grove of trees diverts flow around it and traps sediment inside", () => {
    // Silt-laden sheet flow down a gentle 30 m wide plane; trees on the left half of a band.
    const run = (grove: boolean) => {
      const w = makeWorld(30, 60, (_x, y) => 0.01 * (60 - y), {}, [0.4, 0.4, 0.2, 0, 0], 2);
      w.openEdges.south = true;
      w.sources = Array.from({ length: 30 }, (_, x) => ({ x, y: 0, rate: 0, inlet: true }));
      w.surge = 0.01; // per inlet cell, carrying the flood sediment load
      const sim = new Simulation(w);
      if (grove) sim.vegetation.initialise((k, i) => (k === TREE && i % 30 < 15 && i >= 20 * 30 && i < 40 * 30 ? 20 : 0));
      sim.erosionEnabled = true;
      sim.advance(900);
      let left = 0;
      let right = 0;
      for (let x = 0; x < 30; x++) {
        const q = w.qy[30 * 30 + x];
        if (x < 15) left += q;
        else right += q;
      }
      let deposit = 0;
      for (let y = 20; y < 40; y++) for (let x = 0; x < 15; x++) deposit += Math.max(0, w.bedChange[w.index(x, y)]);
      return { left, right, deposit };
    };
    const open = run(false);
    const trees = run(true);
    expect(open.left / open.right).toBeGreaterThan(0.8);
    expect(trees.left / trees.right).toBeLessThan(0.5);
    expect(trees.deposit).toBeGreaterThan(open.deposit * 1.5);
  });

  it("a low rock dam silts up, chokes, and is buried under soil", { timeout: 60_000 }, () => {
    // Silt-laden flood down a 12 m channel onto a 0.4 m rock dam.
    const w = makeWorld(12, 90, (x, y) => 0.01 * (90 - y) + 0.02 * Math.abs(x - 5.5), {}, [0.5, 0.35, 0.15, 0, 0], 3);
    w.openEdges.south = true;
    w.sources = Array.from({ length: 12 }, (_, x) => ({ x, y: 0, rate: 0, inlet: true, share: 1 / 12 }));
    w.surge = 1.5;
    const dam = [0, 1].flatMap((dy) => Array.from({ length: 12 }, (_, x) => w.index(x, 45 + dy)));
    for (const i of dam) w.rock[i] = 0.4;
    const sim = new Simulation(w);
    const before = w.totalSediment();
    const mean = (f: (i: number) => number) => dam.reduce((a, i) => a + f(i), 0) / dam.length;
    sim.advance(1200);
    // Sediment strains into the voids and makes the pile harder to flow through.
    expect(mean((i) => w.rockFillFraction(i))).toBeGreaterThan(0.3);
    sim.advance(1800);
    // Then the dam disappears under soil: its stones are a cobbly layer, buried.
    expect(mean((i) => w.rock[i])).toBeLessThan(0.05);
    const L = w.soil.maxLayers;
    const buried = dam.filter((i) => {
      for (let l = 0; l < w.soil.count[i]; l++) if (w.soil.frac[(i * L + l) * GRAIN_CLASSES + COBBLE] > 0.4) return true;
      return false;
    });
    expect(buried.length).toBeGreaterThan(dam.length * 0.8);
    // Burial conserves sediment: everything that came in is in soil, voids, suspension or gone out.
    const cobbles = 0.4 * (1 - w.params.rockPorosity) * dam.length;
    const sedimentIn = sim.hydrology.budget.sedimentIn;
    const out = sim.flow.outflow.sediment.reduce((a, b) => a + b, 0);
    expect(relErr(w.totalSediment(), before + cobbles + sedimentIn - out)).toBeLessThan(1e-3);
  });

  it("stones scattered through soil don't hold it; a pavement of them does", () => {
    const tc = defaultParams().criticalShear;
    const loam: PerClass = [0.45, 0.35, 0.2, 0, 0];
    const fines = bedCriticalShear(loam, tc);
    expect(bedCriticalShear(withStones(loam, 0.15), tc)).toBeCloseTo(fines);
    expect(bedCriticalShear(withStones(loam, 0.45), tc)).toBeGreaterThan(fines * 5);
    expect(bedCriticalShear(withStones(loam, 0.8), tc)).toBeCloseTo(tc[COBBLE]);
  });

  it("a spill cutting down stops at a gravel bed and spreads along it instead", { timeout: 120_000 }, () => {
    const LOAM: PerClass = [0.45, 0.35, 0.2, 0, 0];
    const run = (gravel: boolean) => {
      const N = 40;
      const rng = makeRng(3);
      const w = makeWorld(N, N, (_x, y) => 0.05 * (N - y) + 0.01 * rng(), {}, LOAM, 1.5);
      if (gravel) {
        // 0.4 m of loam over a 0.3 m bed of gravel, over more loam.
        for (let i = 0; i < w.cells; i++) {
          w.soil.remove(i, 0.7, null);
          w.soil.pushLayer(i, 0.3, withStones(LOAM, 0.4), 0);
          w.soil.pushLayer(i, 0.4, LOAM, 0);
        }
      }
      w.openEdges.south = true;
      w.sources = [{ x: 20, y: 3, rate: 0.5 }];
      const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
      new Simulation(w).advance(3 * 3600);
      let deepest = 0;
      let wide = 0;
      for (let y = 5; y < N - 4; y++) {
        for (let x = 1; x < N - 1; x++) {
          const d = z0[w.index(x, y)] - w.ground(w.index(x, y));
          deepest = Math.max(deepest, d);
          if (d > 0.2) wide++;
        }
      }
      return { deepest, wide };
    };
    const loam = run(false);
    const gravel = run(true);
    // Plain loam: a slot cut on down toward the bedrock (measured: 1.12 m).
    expect(loam.deepest).toBeGreaterThan(0.9);
    // Over gravel the stones left behind armour the bed, so the cut stops near it (0.72 m) and
    // the water works sideways instead: no narrower a cut for all that.
    expect(gravel.deepest).toBeLessThan(0.8);
    expect(gravel.deepest).toBeLessThan(loam.deepest * 0.75);
    expect(gravel.wide).toBeGreaterThanOrEqual(loam.wide);
  });

  it("a porous rock dam ponds water upstream and still leaks", () => {
    const run = (dam: boolean) => {
      const w = makeWorld(10, 100, (_x, y) => 0.01 * (100 - y));
      w.openEdges.south = true;
      w.sources = Array.from({ length: 10 }, (_, x) => ({ x, y: 0, rate: 0.01 }));
      if (dam) for (let x = 0; x < 10; x++) w.rock[w.index(x, 60)] = 0.8;
      const sim = new Simulation(w);
      sim.erosionEnabled = false;
      sim.advance(1500);
      return { up: w.surfaceDepth(w.index(5, 58)), down: w.surfaceDepth(w.index(5, 64)) };
    };
    const free = run(false);
    const dammed = run(true);
    expect(dammed.up).toBeGreaterThan(3 * free.up);
    expect(dammed.down).toBeGreaterThan(0.2 * free.down); // leaks through
    expect(dammed.down).toBeLessThan(dammed.up * 0.5);
  });

  describe("headcuts", () => {
    const STEP = 50;
    const makeHeadcut = () => {
      const w = makeWorld(12, 100, (x, y) => {
        const channel = Math.abs(x - 6) < 3 ? -0.2 : 0;
        return 0.01 * (100 - y) + (y < STEP ? 1.2 : 0) + channel;
      });
      w.openEdges.south = true;
      w.sources = [4, 5, 6, 7].map((x) => ({ x, y: 0, rate: 0.08 }));
      return w;
    };
    /** Row of the steepest drop along the channel centre, and its size. */
    const lipOf = (w: World) => {
      const p = profile(w, 6);
      let best = 0;
      let bestDrop = 0;
      for (let y = 1; y < p.length - 1; y++) {
        const drop = p[y - 1] - p[y + 1];
        if (drop > bestDrop) {
          bestDrop = drop;
          best = y;
        }
      }
      return { y: best, drop: bestDrop };
    };
    /** How far upstream the channel has incised: first row where the bed dropped by 0.3 m. */
    const incisionFront = (w: World, initial: number[]) => {
      const p = profile(w, 6);
      for (let y = 0; y < p.length; y++) if (initial[y] - p[y] > 0.3) return y;
      return p.length;
    };

    it("migrates upstream instead of smearing out", () => {
      const w = makeHeadcut();
      const start = lipOf(w);
      new Simulation(w).advance(1800);
      const end = lipOf(w);
      expect(end.y).toBeLessThan(start.y - 2);
      expect(end.drop).toBeGreaterThan(0.4); // still a distinct step
    });

    it("is stopped by armoring the lip and plunge pool with rock (a Zuni bowl)", { timeout: 30000 }, () => {
      const free = makeHeadcut();
      const armored = makeHeadcut();
      const initial = profile(free, 6);
      for (let y = STEP - 3; y <= STEP + 3; y++) for (let x = 0; x < 12; x++) armored.rock[armored.index(x, y)] = 0.3;
      new Simulation(free).advance(1800);
      new Simulation(armored).advance(1800);
      const freeFront = incisionFront(free, initial);
      const armoredFront = incisionFront(armored, initial);
      expect(freeFront).toBeLessThan(STEP - 3);
      expect(armoredFront).toBeGreaterThanOrEqual(STEP - 3);
    });
  });
});

describe("open map edges", () => {
  // Water leaves at normal depth down the grade of the land beyond, not as a free outfall that
  // drills the edge cell to bedrock.
  it("an outlet channel scours no faster at the map edge than just upstream", { timeout: 120_000 }, () => {
    const W = 20;
    const H = 60;
    const w = makeWorld(W, H, (x, y) => 0.002 * (H - y) + 0.02 * Math.abs(x - 10), {}, [0.6, 0.3, 0.1, 0, 0], 4);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.3 }));
    const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    new Simulation(w).advance(3600);
    const drop = (y: number) => z0[w.index(10, y)] - w.ground(w.index(10, y));
    process.stderr.write(`edge ${drop(H - 1).toFixed(3)} m, 10 rows up ${drop(H - 11).toFixed(3)} m\n`);
    expect(drop(H - 11)).toBeGreaterThan(0.005); // the reach is scouring
    expect(drop(H - 1)).toBeLessThan(1.5 * drop(H - 11));
  });

  it("a hole scoured at the outlet stays a pool behind the lip beyond the edge", { timeout: 120_000 }, () => {
    const W = 20;
    const H = 60;
    const w = makeWorld(W, H, (x, y) => 0.01 * (H - y) + 0.02 * Math.abs(x - 10), {}, [0.6, 0.3, 0.1, 0, 0], 4);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.4 }));
    new Simulation(w); // the land beyond is set as the map was made
    w.edgeGrades();
    // A hole a metre deep in the last rows, as a flood might have left it.
    for (let y = H - 3; y < H; y++) for (let x = 7; x <= 13; x++) w.soil.remove(w.index(x, y), 1, new Float64Array(5));
    const hole = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    new Simulation(w).advance(3600);
    let deeper = 0;
    for (let y = H - 3; y < H; y++) for (let x = 7; x <= 13; x++) deeper = Math.max(deeper, hole[w.index(x, y)] - w.ground(w.index(x, y)));
    process.stderr.write(`hole deepened up to ${deeper.toFixed(3)} m
`);
    expect(deeper).toBeLessThan(0.1);
  });

  it("the lip beyond an outlet wears no faster than the channel running down to it", { timeout: 300_000 }, () => {
    // A gravelly channel at 1% carrying a silty load, scouring.
    const W = 20;
    const H = 60;
    const gravel = [0.4, 0.2, 0.05, 0, 0.35] as const;
    const w = makeWorld(W, H, (x, y) => 0.01 * (H - y) + 0.05 * Math.abs(x - 10), {}, gravel, 4);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = inletAcross(w, 10, 4, 0);
    w.params.surgeSediment = [0.001, 0.005, 0.003, 0.001, 0];
    w.surge = 6;
    const sim = new Simulation(w);
    const lip0 = Float32Array.from(w.edgeSills());
    const z0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
    sim.advance(3 * 3600);
    let lip = 0;
    for (let x = 0; x < W; x++) lip = Math.max(lip, lip0[w.index(x, H - 1)] - w.edgeSills()[w.index(x, H - 1)]);
    let reach = 0;
    for (let y = H - 15; y < H - 5; y++) {
      let deepest = 0;
      for (let x = 0; x < W; x++) deepest = Math.max(deepest, z0[w.index(x, y)] - w.ground(w.index(x, y)));
      reach += deepest / 10;
    }
    process.stderr.write(`lip worn ${lip.toFixed(3)} m, channel above cut ${reach.toFixed(3)} m
`);
    expect(reach).toBeGreaterThan(0.02); // the channel is scouring
    expect(lip).toBeLessThan(reach);
  });

  it("a new outlet spilling over a ridge at the map edge still cuts itself down", { timeout: 120_000 }, () => {
    const W = 20;
    const H = 40;
    // A ridge along the open south edge with a low notch: the water ponds behind it and spills.
    const ridge = (x: number, y: number) => (y < H - 3 ? 0 : Math.abs(x - 10) <= 1 ? 0.1 : 0.3);
    const w = makeWorld(W, H, (x, y) => 0.005 * (H - y) + ridge(x, y), {}, [0.6, 0.3, 0.1, 0, 0], 4);
    w.openEdges = { north: false, south: true, west: false, east: false };
    w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.1 }));
    const notch = w.index(10, H - 1);
    const z0 = w.ground(notch);
    const sim = new Simulation(w);
    const lip0 = w.edgeSills()[notch];
    sim.advance(3600);
    const lip = lip0 - w.edgeSills()[notch];
    process.stderr.write(`notch cut ${(z0 - w.ground(notch)).toFixed(3)} m, the lip beyond it ${lip.toFixed(3)} m\n`);
    expect(z0 - w.ground(notch)).toBeGreaterThan(0.05);
    // The way out deepens too, not just a pool behind it.
    expect(lip).toBeGreaterThan(0.05);
  });
});
