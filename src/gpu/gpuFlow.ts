import { AXIS_WIDTH, DIAG_WIDTH } from "../sim/flow";
import { type HydrologySolver, POREWATER_MIXING } from "../sim/hydrology";
import { ACTIVE_DEPTH, ARMOR_THICKNESS, fillRock } from "../sim/erosion";
import { COBBLE, GRAIN_CLASSES } from "../sim/params";
import type { World } from "../sim/world";
import { CELL_FIELDS, F, flowKernels, S, WORKGROUP } from "./flowKernels.wgsl";

const G = GRAIN_CLASSES;
const MIN_FACE_DEPTH = 1e-5;
const FROUDE_LIMIT = 0.9;
const THETA = 0.8;
const VELOCITY_MIN_DEPTH = 0.01;
const MAX_SPEED = 6;
const MAX_SOURCES = 256;
const STATE_WORDS = 16;
const PARAM_BYTES = 256;
/** Fields derived from the soil, rock and plants: refreshed for cells the CPU changes. */
const SOIL_FIELDS = [
  F.BED, F.ROCK, F.PHI, F.PORE_N, F.FILL, F.WOOD, F.PLANT, F.INFIL, F.CAP, F.COVER, F.SOIL, F.TOP_THICK, F.STRIP_STONES,
  ...Array.from({ length: G }, (_, k) => F.TOP_FRAC + k),
];
/** Per-download tallies, cleared after each download (PEAK through FILLED are contiguous). */
/** Mineral water and what feeds it, sent up after the slow processes. */
const MINERAL_FIELDS = [F.SOLUTE, F.SOIL_MINERAL, F.SOAK_MINERAL, F.SEEP_SHARE];
const TALLY_FIRST = F.PEAK;
const TALLY_LAST = F.FILLED + G - 1;

let sharedDevice: Promise<GPUDevice | null> | null = null;

/** One WebGPU device for the whole game (maps come and go; the device stays). */
function gpuDevice(): Promise<GPUDevice | null> {
  sharedDevice ??= (async () => {
    if (typeof navigator === "undefined" || !("gpu" in navigator)) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    return adapter ? adapter.requestDevice() : null;
  })();
  return sharedDevice;
}

/** What a readback reports besides the fields it copies into the world. */
export interface GpuAdvance {
  /** Simulated seconds advanced. */
  seconds: number;
  substeps: number;
  /** Water and sediment (per class) that left the map (m³). */
  outWater: number;
  outSediment: number[];
}

/**
 * The wet clock's surface hydraulics on the GPU (WebGPU compute): rain, sources and
 * infiltration, local inertial flow on axis faces and diagonals, outflow limiting, sediment
 * advection, depths and velocities, with the CFL timestep computed on the GPU each substep so
 * many substeps run per submission without waiting on the CPU. Mirrors HydrologySolver.step and
 * FlowSolver; erosion, slumping and the slow processes stay on the CPU.
 *
 * Usage: `upload` the world (after anything on the CPU changed it), `run` substeps, then
 * `download` to copy the results back into the world.
 */
export class GpuFlow {
  private readonly surface = new Float64Array(G);
  private readonly cells: GPUBuffer;
  private readonly faces: GPUBuffer;
  private readonly facesPrev: GPUBuffer;
  private readonly sed: GPUBuffer;
  private readonly sedNext: GPUBuffer;
  private readonly state: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly sources: GPUBuffer;
  private readonly readCells: GPUBuffer;
  private readonly readFaces: GPUBuffer;
  private readonly readSed: GPUBuffer;
  private readonly readState: GPUBuffer;
  private readonly bindGroup: GPUBindGroup;
  private readonly pipelines: Record<string, GPUComputePipeline>;
  private readonly faceCount: number;
  private readonly paramData = new ArrayBuffer(PARAM_BYTES);
  /** CPU copy of the cells buffer, for writing back individual field blocks. */
  private readonly mirror: Float32Array;
  /** Run erosion and deposition (off during warm-up, as on the CPU). */
  erosion = true;
  private nSources = 0;

  private constructor(
    private readonly device: GPUDevice,
    private readonly world: World,
  ) {
    const { width: W, height: H, cells: N } = world;
    this.faceCount = (W + 1) * H + W * (H + 1) + 2 * N;
    this.mirror = new Float32Array(CELL_FIELDS * N);
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.cells = device.createBuffer({ size: CELL_FIELDS * N * 4, usage: storage });
    this.faces = device.createBuffer({ size: this.faceCount * 4, usage: storage });
    this.facesPrev = device.createBuffer({ size: this.faceCount * 4, usage: storage });
    this.sed = device.createBuffer({ size: N * G * 4, usage: storage });
    this.sedNext = device.createBuffer({ size: N * G * 4, usage: storage });
    this.state = device.createBuffer({ size: STATE_WORDS * 4, usage: storage });
    this.params = device.createBuffer({ size: PARAM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sources = device.createBuffer({ size: MAX_SOURCES * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const read = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;
    this.readCells = device.createBuffer({ size: CELL_FIELDS * N * 4, usage: read });
    this.readFaces = device.createBuffer({ size: this.faceCount * 4, usage: read });
    this.readSed = device.createBuffer({ size: N * G * 4, usage: read });
    this.readState = device.createBuffer({ size: STATE_WORDS * 4, usage: read });

    const module = device.createShaderModule({ code: flowKernels(G) });
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const names = [
      "maxDepth",
      "setDt",
      "addSources",
      "surface",
      "cacheLevels",
      "fluxX",
      "fluxY",
      "fluxDiag",
      "outScale",
      "applyScale",
      "edgeOutflow",
      "advect",
      "depths",
      "velocities",
      "plunge",
      "erode",
    ];
    this.pipelines = Object.fromEntries(
      names.map((entryPoint) => [entryPoint, device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint } })]),
    );
    this.bindGroup = device.createBindGroup({
      layout,
      entries: [this.params, this.cells, this.faces, this.sed, this.state, this.sources, this.facesPrev, this.sedNext].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    });
  }

  /** A GPU solver for this world, or null where WebGPU isn't available. */
  static async create(world: World): Promise<GpuFlow | null> {
    const device = await gpuDevice();
    return device ? new GpuFlow(device, world) : null;
  }

  /** Compute cell i's soil-derived fields into the mirror. */
  private soilCell(i: number, hydrology: HydrologySolver): void {
    const w = this.world;
    const N = w.cells;
    const p = w.params;
    const c = this.mirror;
    const share = w.woodShare[i];
    c[F.BED * N + i] = w.soilTop(i);
    c[F.ROCK * N + i] = w.rock[i];
    c[F.PHI * N + i] = w.porosity(i);
    c[F.PORE_N * N + i] = p.manningRockPores + (p.manningWoodPores - p.manningRockPores) * share;
    c[F.FILL * N + i] = w.rockFillFraction(i);
    c[F.WOOD * N + i] = share;
    c[F.PLANT * N + i] = w.plantRoughness[i];
    c[F.INFIL * N + i] = w.soil.count[i] > 0 ? hydrology.infiltrationRate(i) : 0;
    c[F.CAP * N + i] = w.moistureCapacityAt(i);
    c[F.COVER * N + i] = w.cover[i];
    c[F.SOIL * N + i] = w.soil.total[i];
    // The bed surface the flow works on (its top ACTIVE_DEPTH), whose stones armour it.
    c[F.TOP_THICK * N + i] = w.soil.surfaceFracs(i, ACTIVE_DEPTH, this.surface);
    for (let k = 0; k < G; k++) c[(F.TOP_FRAC + k) * N + i] = this.surface[k];
    c[F.STRIP_STONES * N + i] = w.soil.stripFrac(i, COBBLE);
  }

  /**
   * Re-send the soil-derived fields of the given cells (eroded, slumped or edited on the CPU)
   * without touching the GPU's water, flow or tallies.
   */
  refreshSoil(hydrology: HydrologySolver, cells: Iterable<number>): void {
    for (const i of cells) this.soilCell(i, hydrology);
    const N = this.world.cells;
    for (const field of SOIL_FIELDS) this.device.queue.writeBuffer(this.cells, field * N * 4, this.mirror, field * N, N);
  }

  /**
   * After the slow processes ran on the CPU between batches, send what they change instead of a
   * full upload: surface water (beavers move it), moisture, held-back seepage, and the
   * soil-derived fields of cells whose rock, wood, plants or soil changed.
   */
  refreshAfterSlow(hydrology: HydrologySolver): void {
    const w = this.world;
    const N = w.cells;
    const c = this.mirror;
    const f = Math.fround;
    for (let i = 0; i < N; i++) {
      if (
        c[F.ROCK * N + i] !== f(w.rock[i]) ||
        c[F.WOOD * N + i] !== f(w.woodShare[i]) ||
        c[F.PLANT * N + i] !== f(w.plantRoughness[i]) ||
        c[F.COVER * N + i] !== f(w.cover[i]) ||
        c[F.SOIL * N + i] !== f(w.soil.total[i])
      ) {
        this.soilCell(i, hydrology);
      }
    }
    c.set(w.water, F.WATER * N);
    c.set(w.moisture, F.MOIST * N);
    c.set(w.seepLeft, F.SEEP_LEFT * N);
    c.set(w.seepRate, F.SEEP_RATE * N);
    c.set(w.solute, F.SOLUTE * N);
    c.set(w.soilMineral, F.SOIL_MINERAL * N);
    c.set(w.soakMineral, F.SOAK_MINERAL * N);
    c.set(w.seepShare, F.SEEP_SHARE * N);
    for (const field of [...SOIL_FIELDS, F.WATER, F.MOIST, F.SEEP_LEFT, F.SEEP_RATE, ...MINERAL_FIELDS]) {
      this.device.queue.writeBuffer(this.cells, field * N * 4, this.mirror, field * N, N);
    }
  }

  /** Copy the world's whole current state (and its hydrology's soil properties) to the GPU. */
  upload(hydrology: HydrologySolver): void {
    const w = this.world;
    const N = w.cells;
    const c = this.mirror;
    c.fill(0);
    for (let i = 0; i < N; i++) {
      this.soilCell(i, hydrology);
      c[F.WATER * N + i] = w.water[i];
      c[F.MOIST * N + i] = w.moisture[i];
      c[F.VX * N + i] = w.vx[i];
      c[F.VY * N + i] = w.vy[i];
      c[F.SEEP_LEFT * N + i] = w.seepLeft[i];
      c[F.SEEP_RATE * N + i] = w.seepRate[i];
      c[F.SOLUTE * N + i] = w.solute[i];
      c[F.SOIL_MINERAL * N + i] = w.soilMineral[i];
      c[F.SOAK_MINERAL * N + i] = w.soakMineral[i];
      c[F.SEEP_SHARE * N + i] = w.seepShare[i];
    }
    // Fixed per map, and per inlet position (the inlet only moves before a storm, which re-uploads).
    c.set(w.edgeGrades(), F.EDGE_GRADE * N);
    c.set(w.edgeSills(), F.EDGE_SILL * N);
    w.updateInletFloors();
    c.set(w.scourRef, F.SCOUR_REF * N);
    this.device.queue.writeBuffer(this.cells, 0, c);
    const f = new Float32Array(this.faceCount);
    f.set(w.qx, 0);
    f.set(w.qy, w.qx.length);
    f.set(w.qse, w.qx.length + w.qy.length);
    f.set(w.qsw, w.qx.length + w.qy.length + w.qse.length);
    this.device.queue.writeBuffer(this.faces, 0, f);
    this.device.queue.writeBuffer(this.sed, 0, w.sediment);
    this.device.queue.writeBuffer(this.state, 0, new Uint32Array(STATE_WORDS));
    const src = new ArrayBuffer(MAX_SOURCES * 16);
    const u = new Uint32Array(src);
    const fl = new Float32Array(src);
    this.nSources = 0;
    for (const s of w.sources) {
      if (this.nSources >= MAX_SOURCES || s.x < 0 || s.y < 0 || s.x >= w.width || s.y >= w.height) continue;
      const o = this.nSources++ * 4;
      u[o] = w.index(s.x, s.y);
      fl[o + 1] = s.rate;
      fl[o + 2] = s.share ?? 1;
      u[o + 3] = s.inlet ? 1 : 0;
    }
    this.device.queue.writeBuffer(this.sources, 0, src);
  }

  /** Copy the edge lips and grades (worn on the CPU between batches) to the GPU: just the open edges' rows and columns. */
  writeEdgeSills(): void {
    const w = this.world;
    const N = w.cells;
    const W = w.width;
    const H = w.height;
    const c = this.mirror;
    c.set(w.edgeSills(), F.EDGE_SILL * N);
    c.set(w.edgeGrades(), F.EDGE_GRADE * N);
    for (const base of [F.EDGE_SILL * N, F.EDGE_GRADE * N]) {
      const write = (from: number, count: number) => this.device.queue.writeBuffer(this.cells, (base + from) * 4, c, base + from, count);
      const o = w.openEdges;
      if (o.north) write(0, W);
      if (o.south) write((H - 1) * W, W);
      for (let y = 0; y < H; y++) {
        if (o.west) write(y * W, 1);
        if (o.east) write(y * W + W - 1, 1);
      }
    }
  }

  /** Set the forcing (rain, surge, evaporation) for the next substeps from the world. */
  private writeParams(): void {
    const w = this.world;
    const p = w.params;
    const u = new Uint32Array(this.paramData);
    const f = new Float32Array(this.paramData);
    u.set([w.width, w.height, w.cells, this.nSources]);
    const open = w.openEdges;
    u.set([open.west ? 1 : 0, open.east ? 1 : 0, open.north ? 1 : 0, open.south ? 1 : 0], 4);
    f.set(
      [
        p.dx, p.gravity, THETA, FROUDE_LIMIT,
        MIN_FACE_DEPTH, AXIS_WIDTH, DIAG_WIDTH, p.manningSoil,
        p.manningRockPores, p.manningWoodPores, w.rainRate, w.pet * p.openWaterEvaporation,
        p.maxDt, p.courant, p.dryDepth, VELOCITY_MIN_DEPTH,
        MAX_SPEED, w.surge, 1 / POREWATER_MIXING, 0,
      ],
      8,
    );
    f.set([...p.surgeSediment.map((_, k) => w.surgeLoad(k)), 0, 0, 0], 28);
    f.set(
      [
        p.waterDensity, p.erodibility, p.plungeErodibility, p.plungeMinDrop,
        p.depositionShear, p.vegCohesion, p.vegSedimentTrap, p.rockStraining,
        p.woodStraining, p.maxBedChangePerStep, ARMOR_THICKNESS, this.erosion ? 1 : 0,
      ],
      36,
    );
    f.set([...p.criticalShear, 0, 0, 0], 48);
    f.set([...p.settling, 0, 0, 0], 56);
    this.device.queue.writeBuffer(this.params, 0, this.paramData);
  }

  /** Queue `substeps` substeps of surface hydraulics. */
  run(substeps: number): void {
    this.writeParams();
    const w = this.world;
    const N = w.cells;
    const enc = this.device.createCommandEncoder();
    const groups = (n: number) => Math.ceil(n / WORKGROUP);
    const W1 = w.width + 1;
    const faceBytes = this.faceCount * 4;
    for (let k = 0; k < substeps; k++) {
      enc.copyBufferToBuffer(this.faces, 0, this.facesPrev, 0, faceBytes);
      const pass = enc.beginComputePass();
      pass.setBindGroup(0, this.bindGroup);
      const dispatch = (name: string, n: number) => {
        pass.setPipeline(this.pipelines[name]);
        pass.dispatchWorkgroups(n);
      };
      dispatch("maxDepth", groups(N));
      dispatch("setDt", 1);
      if (this.nSources > 0) dispatch("addSources", groups(this.nSources));
      dispatch("surface", groups(N));
      dispatch("cacheLevels", groups(N));
      dispatch("fluxX", groups(W1 * w.height));
      dispatch("fluxY", groups(w.width * (w.height + 1)));
      dispatch("fluxDiag", groups(N));
      dispatch("outScale", groups(N));
      dispatch("applyScale", groups(N));
      dispatch("edgeOutflow", 1);
      dispatch("advect", groups(N));
      pass.end();
      enc.copyBufferToBuffer(this.sedNext, 0, this.sed, 0, N * G * 4);
      const pass2 = enc.beginComputePass();
      pass2.setBindGroup(0, this.bindGroup);
      pass2.setPipeline(this.pipelines.depths);
      pass2.dispatchWorkgroups(groups(N));
      pass2.setPipeline(this.pipelines.velocities);
      pass2.dispatchWorkgroups(groups(N));
      if (this.erosion) {
        pass2.setPipeline(this.pipelines.plunge);
        pass2.dispatchWorkgroups(groups(N));
        pass2.setPipeline(this.pipelines.erode);
        pass2.dispatchWorkgroups(groups(N));
      }
      pass2.end();
    }
    this.device.queue.submit([enc.finish()]);
  }

  /**
   * Copy the GPU's state back into the world: water, moisture, velocities, face fluxes and
   * sediment; percolation since the last download goes to the world's recharge and the
   * hydrology budget. Erosion and deposition since then are applied to the real soil layers
   * (deposits in `epoch`), rock voids filled (burying full piles), peak shear and the erosion
   * record merged. Resets the GPU's per-download tallies; `upload` again before the next run.
   */
  async download(hydrology: HydrologySolver, epoch = 0, touched?: (i: number) => void): Promise<GpuAdvance> {
    const w = this.world;
    const N = w.cells;
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.cells, 0, this.readCells, 0, CELL_FIELDS * N * 4);
    enc.copyBufferToBuffer(this.faces, 0, this.readFaces, 0, this.faceCount * 4);
    enc.copyBufferToBuffer(this.sed, 0, this.readSed, 0, N * G * 4);
    enc.copyBufferToBuffer(this.state, 0, this.readState, 0, STATE_WORDS * 4);
    this.device.queue.submit([enc.finish()]);
    await Promise.all([this.readCells, this.readFaces, this.readSed, this.readState].map((b) => b.mapAsync(GPUMapMode.READ)));
    const c = new Float32Array(this.readCells.getMappedRange());
    const area = w.params.dx * w.params.dx;
    let recharged = 0;
    for (let i = 0; i < N; i++) {
      w.water[i] = c[F.WATER * N + i];
      w.moisture[i] = c[F.MOIST * N + i];
      w.vx[i] = c[F.VX * N + i];
      w.vy[i] = c[F.VY * N + i];
      w.seepLeft[i] = c[F.SEEP_LEFT * N + i];
      w.solute[i] = c[F.SOLUTE * N + i];
      w.soilMineral[i] = c[F.SOIL_MINERAL * N + i];
      const r = c[F.RECHARGE * N + i];
      if (r > 0) {
        w.recharge[i] += r;
        recharged += r;
      }
    }
    hydrology.budget.recharge += recharged * area;
    if (this.erosion) this.applyErosion(c, epoch, touched);
    const f = new Float32Array(this.readFaces.getMappedRange());
    let o = 0;
    for (const q of [w.qx, w.qy, w.qse, w.qsw]) {
      q.set(f.subarray(o, o + q.length));
      o += q.length;
    }
    w.sediment.set(new Float32Array(this.readSed.getMappedRange()));
    const st = new Uint32Array(this.readState.getMappedRange()).slice();
    const sf = new Float32Array(st.buffer);
    for (const b of [this.readCells, this.readFaces, this.readSed, this.readState]) b.unmap();
    // Reset the tallies (keep the timestep word, cleared max).
    const reset = new Uint32Array(STATE_WORDS);
    reset[S.DT] = st[S.DT];
    this.device.queue.writeBuffer(this.state, 0, reset);
    this.device.queue.writeBuffer(this.cells, F.RECHARGE * N * 4, new Float32Array(N));
    this.device.queue.writeBuffer(this.cells, TALLY_FIRST * N * 4, new Float32Array((TALLY_LAST - TALLY_FIRST + 1) * N));
    return {
      seconds: sf[S.TIME],
      substeps: st[S.STEPS],
      outWater: sf[S.OUT_WATER],
      outSediment: Array.from(sf.subarray(S.OUT_SED, S.OUT_SED + G)),
    };
  }

  /** Apply the GPU's erosion tallies to the soil layers, rock voids and records. */
  private applyErosion(c: Float32Array, epoch: number, touched?: (i: number) => void): void {
    const w = this.world;
    const N = w.cells;
    const amounts = new Float64Array(G);
    for (let i = 0; i < N; i++) {
      let eroded = 0;
      for (let k = 0; k < G; k++) eroded += c[(F.ERODED + k) * N + i];
      // Stones left behind as the soil washed out from round them, unless a flood moved them too.
      if (eroded > 0) {
        if (c[(F.ERODED + COBBLE) * N + i] > 0) w.soil.remove(i, eroded, null);
        else w.soil.winnow(i, eroded, COBBLE, null, epoch);
      }
      let dep = 0;
      for (let k = 0; k < G; k++) dep += amounts[k] = c[(F.DEPOSITED + k) * N + i];
      if (dep > 0) w.soil.deposit(i, amounts, epoch);
      let filled = 0;
      for (let k = 0; k < G; k++) filled += amounts[k] = c[(F.FILLED + k) * N + i];
      if (filled > 0) {
        if (w.rock[i] > 0) fillRock(w, i, amounts, filled, epoch);
        else w.soil.deposit(i, amounts, epoch);
      }
      if (eroded > 0 || dep > 0 || filled > 0) touched?.(i);
      const peak = c[F.PEAK * N + i];
      if (peak > w.peakShear[i]) w.peakShear[i] = peak;
      w.bedChange[i] += c[F.BED_CHANGE * N + i];
    }
  }

  destroy(): void {
    for (const b of [this.cells, this.faces, this.facesPrev, this.sed, this.sedNext, this.state, this.params, this.sources, this.readCells, this.readFaces, this.readSed, this.readState]) b.destroy();
  }
}
