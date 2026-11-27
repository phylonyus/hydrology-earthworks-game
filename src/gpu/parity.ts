import { ActiveRegion } from "../sim/active";
import { erodeEdgeSills, ErosionSolver } from "../sim/erosion";
import { FlowSolver } from "../sim/flow";
import { HydrologySolver } from "../sim/hydrology";
import { buildScenario } from "../sim/maps";
import { defaultParams, type PerClass } from "../sim/params";
import { World } from "../sim/world";
import { GpuFlow } from "./gpuFlow";

/**
 * GPU-vs-CPU parity checks and a benchmark, run in a browser by tools/gpu-check.mjs (WebGPU
 * isn't available to the Node test runner). Each case builds the same world twice, runs the
 * CPU solvers and the GPU solver for the same number of substeps, and compares the results.
 */

interface Case {
  name: string;
  build: () => World;
  substeps: number;
  /** Largest allowed water depth difference anywhere (m) and relative total-water difference. */
  tolerance: { maxDiff: number; totalRel: number };
  /** Run erosion and deposition too; compare soil thickness (m) and total solids. */
  erosion?: { maxSoilDiff: number };
  /** Allowed relative difference in suspended sediment (default 2%). */
  sedimentRel?: number;
}

function makeWorld(w: number, h: number, elevation: (x: number, y: number) => number, texture: PerClass = [0.34, 0.33, 0.33, 0, 0], soilDepth = 2): World {
  const world = new World(w, h, { ...defaultParams(), infiltration: [0, 0, 0, 0, 0] });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = world.index(x, y);
      world.bedrock[i] = elevation(x, y) - soilDepth;
      world.soil.pushLayer(i, soilDepth, texture, 0);
    }
  }
  world.openEdges = { north: false, south: false, west: false, east: false };
  return world;
}

/** Substeps per GPU batch in the erosion cases (the game runs up to 400). */
const GPU_BATCH = 100;

const CASES: Case[] = [
  {
    name: "lake at rest over a bumpy bed",
    build: () => {
      const w = makeWorld(40, 40, (x, y) => 0.3 * Math.sin(x / 3) * Math.cos(y / 4));
      for (let i = 0; i < w.cells; i++) w.water[i] = 1 - w.soilTop(i);
      return w;
    },
    substeps: 300,
    tolerance: { maxDiff: 1e-4, totalRel: 1e-5 },
  },
  {
    name: "spring down a channel, out the south edge",
    build: () => {
      const w = makeWorld(24, 80, (x, y) => 0.03 * (80 - y) + 0.05 * Math.abs(x - 11.5));
      w.openEdges.south = true;
      w.sources = [{ x: 12, y: 2, rate: 0.3 }];
      return w;
    },
    substeps: 600,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "pond spilling off the map through a notch in an edge ridge",
    build: () => {
      const w = makeWorld(20, 40, (x, y) => 0.005 * (40 - y) + (y < 37 ? 0 : Math.abs(x - 10) <= 1 ? 0.1 : 0.3));
      w.openEdges.south = true;
      w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.1 }));
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "a creek running out through a hole scoured at the map edge",
    build: () => {
      const w = makeWorld(20, 40, (x, y) => 0.01 * (40 - y) + 0.02 * Math.abs(x - 10));
      w.openEdges.south = true;
      w.sources = [8, 9, 10, 11, 12].map((x) => ({ x, y: 2, rate: 0.2 }));
      w.edgeGrades();
      for (let y = 37; y < 40; y++) for (let x = 7; x <= 13; x++) w.soil.remove(w.index(x, y), 1, null);
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "porous rock dam ponding and leaking",
    build: () => {
      const w = makeWorld(12, 60, (_x, y) => 0.01 * (60 - y));
      w.openEdges.south = true;
      w.sources = Array.from({ length: 12 }, (_, x) => ({ x, y: 0, rate: 0.01 }));
      for (let x = 0; x < 12; x++) w.rock[w.index(x, 35)] = 0.6;
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "rain on an infiltrating slope",
    build: () => {
      const w = makeWorld(30, 30, (x, y) => 0.04 * y + 0.1 * Math.sin(x));
      w.params.infiltration = [4e-5, 1e-5, 2e-6, 6e-5, 1e-4];
      w.rainRate = 150 / 1000 / 3600; // heavier than the soil soaks up, so it runs off
      w.openEdges.south = true;
      return w;
    },
    substeps: 600,
    tolerance: { maxDiff: 2e-3, totalRel: 2e-3 },
  },
  {
    name: "creek water and rain soaking into a peat slope",
    build: () => {
      const w = makeWorld(24, 50, (x, y) => 0.02 * (50 - y) + 0.03 * Math.abs(x - 11.5));
      w.params.infiltration = [4e-5, 1e-5, 2e-6, 6e-5, 1e-4];
      w.openEdges.south = true;
      w.sources = [{ x: 12, y: 1, rate: 0.2 }];
      w.rainRate = 30 / 1000 / 3600;
      for (let i = 0; i < w.cells; i++) {
        w.soakMineral[i] = i % 3 === 0 ? 1 : 0.05; // patches of peat
        w.soilMineral[i] = w.soakMineral[i];
        w.moisture[i] = 0.5 * w.moistureCapacityAt(i);
      }
      return w;
    },
    substeps: 600,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "silt-laden inlet surge",
    build: () => {
      const w = makeWorld(16, 50, (x, y) => 0.02 * (50 - y) + 0.03 * Math.abs(x - 7.5));
      w.openEdges.south = true;
      w.sources = Array.from({ length: 6 }, (_, k) => ({ x: 5 + k, y: 1, rate: 0, inlet: true, share: 1 / 6 }));
      w.surge = 0.8;
      return w;
    },
    substeps: 600,
    tolerance: { maxDiff: 5e-3, totalRel: 2e-3 },
  },
  {
    name: "erosion: a spring cutting a channel into loose soil",
    build: () => {
      const w = makeWorld(20, 70, (x, y) => 0.05 * (70 - y) + 0.04 * Math.abs(x - 9.5), [0.6, 0.3, 0.1, 0, 0], 3);
      w.openEdges.south = true;
      w.sources = [{ x: 10, y: 2, rate: 0.4 }];
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 0.02, totalRel: 0.01 },
    erosion: { maxSoilDiff: 0.01 },
  },
  {
    name: "erosion: a spring washing the soil out from between stones",
    build: () => {
      // Gentle enough that the stones mostly stay put (a steep one moves them all).
      const w = makeWorld(20, 70, (x, y) => 0.02 * (70 - y) + 0.04 * Math.abs(x - 9.5), [0.45, 0.25, 0.05, 0, 0.25], 3);
      w.openEdges.south = true;
      w.sources = [{ x: 10, y: 2, rate: 0.2 }];
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 0.02, totalRel: 0.01 },
    erosion: { maxSoilDiff: 0.01 },
    // The GPU keeps one mixed surface layer where the CPU keeps the lag of stones and fresh
    // deposits as layers, re-washing the freshly settled sand first: the GPU suspends a siltier
    // mix. The soil and the total solids still agree.
    sedimentRel: 0.3,
  },
  {
    name: "erosion: a silt-laden surge settling on a flat",
    build: () => {
      const w = makeWorld(20, 60, (x, y) => (y < 20 ? 0.03 * (20 - y) : 0) + 0.02 * Math.abs(x - 9.5), [0.4, 0.4, 0.2, 0, 0], 3);
      w.sources = Array.from({ length: 6 }, (_, k) => ({ x: 7 + k, y: 1, rate: 0, inlet: true, share: 1 / 6 }));
      w.surge = 0.6;
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 0.01, totalRel: 0.005 },
    erosion: { maxSoilDiff: 0.005 },
  },
  {
    name: "erosion: a big clear surge scouring below the inlet, not into it",
    build: () => {
      const w = makeWorld(40, 40, (x, y) => 0.01 * (40 - y) + 0.01 * Math.abs(x - 20), [0.6, 0.3, 0.1, 0, 0], 4);
      w.openEdges.south = true;
      w.sources = Array.from({ length: 9 }, (_, k) => ({ x: 16 + k, y: 1, rate: 0, inlet: true, share: 1 / 9 }));
      w.params.surgeSediment = [0, 0, 0, 0, 0];
      w.surge = 10;
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 0.01, totalRel: 0.005 },
    erosion: { maxSoilDiff: 0.005 },
  },
  {
    name: "erosion: a rock dam silting up",
    build: () => {
      const w = makeWorld(12, 60, (_x, y) => 0.01 * (60 - y), [0.5, 0.35, 0.15, 0, 0], 3);
      w.openEdges.south = true;
      w.sources = Array.from({ length: 12 }, (_, x) => ({ x, y: 0, rate: 0, inlet: true, share: 1 / 12 }));
      w.surge = 1.2;
      for (let x = 0; x < 12; x++) w.rock[w.index(x, 35)] = 0.4;
      return w;
    },
    substeps: 800,
    tolerance: { maxDiff: 0.01, totalRel: 0.005 },
    erosion: { maxSoilDiff: 0.005 },
  },
  {
    name: "held-back seepage comes up at its rate and runs down a slope",
    build: () => {
      const w = makeWorld(30, 30, (x, y) => 0.02 * (x + y));
      for (let y = 5; y < 15; y++) {
        for (let x = 5; x < 15; x++) {
          const i = w.index(x, y);
          w.seepLeft[i] = 0.05 + 0.002 * x;
          w.seepRate[i] = w.seepLeft[i] / 120;
        }
      }
      return w;
    },
    substeps: 600,
    tolerance: { maxDiff: 1e-3, totalRel: 1e-4 },
  },
];

function totalWater(w: World): number {
  let s = 0;
  for (let i = 0; i < w.cells; i++) s += w.water[i];
  return s;
}

function totalSediment(w: World): number {
  let s = 0;
  for (let j = 0; j < w.sediment.length; j++) s += w.sediment[j];
  return s;
}

export interface ParityResult {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runParity(): Promise<ParityResult[]> {
  const out: ParityResult[] = [];
  for (const c of CASES) {
    const cpu = c.build();
    const region = new ActiveRegion(cpu);
    const hydro = new HydrologySolver(cpu);
    const flow = new FlowSolver(cpu, region);
    const erosion = new ErosionSolver(cpu, region);
    let cpuTime = 0;
    for (let k = 0; k < c.substeps; k++) {
      region.update();
      const dt = flow.stableDt();
      hydro.step(dt, region);
      flow.step(dt);
      if (c.erosion) erosion.step(dt, 0);
      cpuTime += dt;
    }

    const gpuWorld = c.build();
    const gpu = await GpuFlow.create(gpuWorld);
    if (!gpu) return [{ name: "WebGPU", ok: false, detail: "no WebGPU adapter" }];
    const gpuHydro = new HydrologySolver(gpuWorld);
    gpu.erosion = !!c.erosion;
    gpu.upload(gpuHydro);
    // In game-sized batches, as Simulation.advanceGpu runs them: the soil and the lips beyond
    // the open edges are updated on the CPU between batches.
    const r = { seconds: 0, substeps: 0, outWater: 0, outSediment: new Array<number>(5).fill(0) };
    for (let done = 0; done < c.substeps; ) {
      const n = Math.min(c.erosion ? GPU_BATCH : c.substeps, c.substeps - done);
      gpu.run(n);
      const touched: number[] = [];
      const b = await gpu.download(gpuHydro, 0, (i) => touched.push(i));
      r.seconds += b.seconds;
      r.substeps += b.substeps;
      r.outWater += b.outWater;
      b.outSediment.forEach((v, k) => (r.outSediment[k] += v));
      done += n;
      if (c.erosion) {
        erodeEdgeSills(gpuWorld, b.seconds, gpuWorld.params.maxBedChangePerStep * Math.max(1, b.substeps));
        gpu.writeEdgeSills();
        if (touched.length > 0) gpu.refreshSoil(gpuHydro, touched);
      }
    }
    gpu.destroy();

    let maxDiff = 0;
    for (let i = 0; i < cpu.cells; i++) maxDiff = Math.max(maxDiff, Math.abs(cpu.water[i] - gpuWorld.water[i]));
    const tc = totalWater(cpu);
    const tg = totalWater(gpuWorld);
    const rel = Math.abs(tc - tg) / Math.max(1e-9, tc);
    const sc = totalSediment(cpu);
    const sg = totalSediment(gpuWorld);
    const sedRel = sc > 0 ? Math.abs(sc - sg) / sc : 0;
    const timeRel = Math.abs(r.seconds - cpuTime) / cpuTime;
    // Mineral water: how much there is, and what it has left in the soil.
    let mc = 0;
    let mg = 0;
    let soilMineralDiff = 0;
    for (let i = 0; i < cpu.cells; i++) {
      mc += cpu.solute[i];
      mg += gpuWorld.solute[i];
      soilMineralDiff = Math.max(soilMineralDiff, Math.abs(cpu.soilMineral[i] - gpuWorld.soilMineral[i]));
    }
    const minRel = mc > 1e-6 ? Math.abs(mc - mg) / mc : Math.abs(mc - mg);
    let ok =
      maxDiff <= c.tolerance.maxDiff &&
      rel <= c.tolerance.totalRel &&
      sedRel <= (c.sedimentRel ?? 0.02) &&
      minRel <= 0.02 &&
      soilMineralDiff <= 0.01 &&
      timeRel < 2e-3 &&
      r.substeps === c.substeps;
    let erosionDetail = "";
    if (c.erosion) {
      let soilDiff = 0;
      let cut = 0;
      for (let i = 0; i < cpu.cells; i++) {
        soilDiff = Math.max(soilDiff, Math.abs(cpu.soil.total[i] - gpuWorld.soil.total[i]));
        cut = Math.max(cut, Math.abs(cpu.bedChange[i]));
      }
      const solidsCpu = cpu.totalSediment() + flow.outflow.sediment.reduce((a, b) => a + b, 0);
      const solidsGpu = gpuWorld.totalSediment() + r.outSediment.reduce((a, b) => a + b, 0);
      const solidsRel = Math.abs(solidsCpu - solidsGpu) / solidsCpu;
      ok = ok && soilDiff <= c.erosion.maxSoilDiff && solidsRel < 1e-4;
      erosionDetail = `, soil diff ${soilDiff.toExponential(2)} m (bed change up to ${cut.toFixed(3)} m), solids ${(solidsRel * 100).toFixed(4)}%`;
    }
    out.push({
      name: c.name,
      ok,
      detail:
        `max depth diff ${maxDiff.toExponential(2)} m, total water ${tc.toFixed(3)} vs ${tg.toFixed(3)} (${(rel * 100).toFixed(3)}%), ` +
        `sediment ${(sedRel * 100).toFixed(2)}%, mineral water ${(minRel * 100).toFixed(2)}% (soil share diff ${soilMineralDiff.toExponential(1)}), time ${cpuTime.toFixed(1)} vs ${r.seconds.toFixed(1)} s, out ${r.outWater.toFixed(2)} m³` +
        erosionDetail,
    });
  }
  return out;
}

/** Substeps per second of the wet clock (hydraulics and erosion) on the desert map mid-storm, GPU vs CPU. */
export async function benchmark(): Promise<string> {
  const storm = () => {
    const sc = buildScenario("desert", 1);
    sc.timeline.startStorm();
    for (let k = 0; k < 40; k++) sc.timeline.advance(15, 0);
    return sc;
  };
  const g = storm();
  const gpu = await GpuFlow.create(g.world);
  if (!gpu) return "no WebGPU adapter";
  gpu.upload(g.sim.hydrology);
  gpu.run(10);
  await gpu.download(g.sim.hydrology);
  gpu.upload(g.sim.hydrology);
  const t0 = performance.now();
  const n = 2000;
  gpu.run(n);
  const r = await gpu.download(g.sim.hydrology);
  const gpuMs = (performance.now() - t0) / n;
  gpu.destroy();

  const c = storm();
  const w = c.world;
  const region = new ActiveRegion(w);
  const flow = new FlowSolver(w, region);
  const erosion = new ErosionSolver(w, region);
  const t1 = performance.now();
  let m = 0;
  let cpuTime = 0;
  while (performance.now() - t1 < 3000) {
    region.update();
    const dt = flow.stableDt();
    c.sim.hydrology.step(dt, region);
    flow.step(dt);
    erosion.step(dt, 0);
    cpuTime += dt;
    m++;
  }
  const cpuMs = (performance.now() - t1) / m;
  const gpuDt = r.seconds / r.substeps;
  return (
    `GPU ${gpuMs.toFixed(3)} ms/substep (dt ${gpuDt.toFixed(3)} s, ${((gpuDt / gpuMs) * 1000).toFixed(0)}x realtime) · ` +
    `CPU ${cpuMs.toFixed(3)} ms/substep (dt ${(cpuTime / m).toFixed(3)} s, ${((cpuTime / m / cpuMs) * 1000).toFixed(0)}x) · hydraulics + erosion`
  );
}
