import { ActiveRegion } from "../sim/active";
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
    let cpuTime = 0;
    for (let k = 0; k < c.substeps; k++) {
      region.update();
      const dt = flow.stableDt();
      hydro.step(dt, region);
      flow.step(dt);
      cpuTime += dt;
    }

    const gpuWorld = c.build();
    const gpu = await GpuFlow.create(gpuWorld);
    if (!gpu) return [{ name: "WebGPU", ok: false, detail: "no WebGPU adapter" }];
    const gpuHydro = new HydrologySolver(gpuWorld);
    gpu.upload(gpuHydro);
    gpu.run(c.substeps);
    const r = await gpu.download(gpuHydro);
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
    const ok = maxDiff <= c.tolerance.maxDiff && rel <= c.tolerance.totalRel && sedRel <= 0.01 && timeRel < 1e-3 && r.substeps === c.substeps;
    out.push({
      name: c.name,
      ok,
      detail:
        `max depth diff ${maxDiff.toExponential(2)} m, total water ${tc.toFixed(3)} vs ${tg.toFixed(3)} (${(rel * 100).toFixed(3)}%), ` +
        `sediment ${(sedRel * 100).toFixed(2)}%, time ${cpuTime.toFixed(1)} vs ${r.seconds.toFixed(1)} s, out ${r.outWater.toFixed(2)} m³`,
    });
  }
  return out;
}

/** Substeps per second of surface hydraulics on the desert map mid-storm, GPU vs CPU. */
export async function benchmark(): Promise<string> {
  const sc = buildScenario("desert", 1);
  sc.timeline.startStorm();
  for (let k = 0; k < 40; k++) sc.timeline.advance(15, 0);
  const w = sc.world;
  const gpu = await GpuFlow.create(w);
  if (!gpu) return "no WebGPU adapter";
  gpu.upload(sc.sim.hydrology);
  gpu.run(10);
  await gpu.download(sc.sim.hydrology);
  const t0 = performance.now();
  const n = 2000;
  gpu.run(n);
  const r = await gpu.download(sc.sim.hydrology);
  const gpuMs = (performance.now() - t0) / n;
  gpu.destroy();

  const region = new ActiveRegion(w);
  const hydro = sc.sim.hydrology;
  const flow = new FlowSolver(w, region);
  const t1 = performance.now();
  let m = 0;
  let cpuTime = 0;
  while (performance.now() - t1 < 3000) {
    region.update();
    const dt = flow.stableDt();
    hydro.step(dt, region);
    flow.step(dt);
    cpuTime += dt;
    m++;
  }
  const cpuMs = (performance.now() - t1) / m;
  const gpuDt = r.seconds / r.substeps;
  return (
    `GPU ${gpuMs.toFixed(3)} ms/substep (dt ${gpuDt.toFixed(3)} s, ${(gpuDt / gpuMs * 1000).toFixed(0)}x realtime) · ` +
    `CPU ${cpuMs.toFixed(3)} ms/substep (dt ${(cpuTime / m).toFixed(3)} s, ${((cpuTime / m) / cpuMs * 1000).toFixed(0)}x) · hydraulics only`
  );
}
