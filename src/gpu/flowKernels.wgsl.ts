import { ARMOR_FULL, ARMOR_START } from "../sim/erosion";
import { INLET_RISE } from "../sim/world";
/**
 * WGSL compute kernels for the wet clock: a GPU port of HydrologySolver.step (surface exchange),
 * FlowSolver (local inertial flow on axis faces and diagonals, outflow limiting, sediment
 * advection, depths, velocities) and the CFL timestep, mirroring the CPU code line for line so
 * the two can be compared. See GpuFlow for the buffer layout.
 */

/** Per-cell fields in the cells buffer, each a block of N floats at offset field * N. */
export const F = {
  BED: 0, // top of soil (erodible bed under any rock)
  ROCK: 1, // loose rock / woody debris thickness
  PHI: 2, // porosity of that layer
  PORE_N: 3, // its open pore Manning's n (stone/wood blend), before silt clogging
  FILL: 4, // fraction of its voids filled with silt
  WOOD: 5, // wood share (for the boundary pore n)
  PLANT: 6, // Manning's n plants add
  INFIL: 7, // infiltration rate (0 on bare bedrock)
  CAP: 8, // root-zone capacity
  WATER: 9,
  MOIST: 10,
  RECHARGE: 11, // percolation accumulated since the last readback
  LEVEL: 12,
  SCALE: 13, // outflow limiter scale this substep
  VX: 14,
  VY: 15,
  // --- Erosion: the top of the soil as the GPU sees it, and tallies for the CPU to apply ---
  COVER: 16, // plant cover (root cohesion)
  SOIL: 17, // total soil thickness
  TOP_THICK: 18, // top layer thickness
  TOP_FRAC: 19, // ×G: top layer class fractions
  PLUNGE: 24, // plunge-pool stream power this substep
  PEAK: 25, // peak bed shear since the last download
  BED_CHANGE: 26, // net bed change since the last download
  ERODED: 27, // ×G: material eroded per class since the last download
  DEPOSITED: 32, // ×G: material deposited on the soil per class
  FILLED: 37, // ×G: material strained into rock voids per class
  STRIP_STONES: 42, // cobble share of the soil the flow washes out next (under any lag of stones)
  SEEP_LEFT: 43, // seepage still to come up (m)
  SEEP_RATE: 44, // the rate it comes up at (m/s)
  // --- Mineral water (World.solute and friends) ---
  SOLUTE: 45, // mineral water in the surface water (m)
  SOLUTE_NEXT: 46, // after this substep's advection
  SOIL_MINERAL: 47, // mineral share of the root-zone water
  SOAK_MINERAL: 48, // what water picks up soaking in here
  SEEP_SHARE: 49, // mineral share of the held-back seepage
  EDGE_GRADE: 50, // fall of the land beyond an open edge cell (World.edgeGrades)
  SCOUR_REF: 51, // 1 + the cell whose ground (with its two neighbours across) floors the scour here (World.scourRef)
  EDGE_SILL: 52, // lip of the land beyond an open edge cell (World.edgeSills), worn on the CPU between batches
} as const;
export const CELL_FIELDS = 53;

/** Indices into the state buffer (u32 words). */
export const S = {
  MAX_H: 0, // f32 bits, atomic max of the CFL depth
  DT: 1, // f32 bits
  TIME: 2, // f32: simulated seconds since the last readback
  STEPS: 3, // u32: substeps since the last readback
  OUT_WATER: 4, // f32: water out of open edges since the last readback (m³)
  OUT_SED: 5, // f32 ×G: sediment out per class (m³)
} as const;

export const WORKGROUP = 64;

export function flowKernels(G: number): string {
  const C = G - 1; // cobbles
  return /* wgsl */ `
struct Params {
  W: u32, H: u32, N: u32, nSources: u32,
  openW: u32, openE: u32, openN: u32, openS: u32,
  dx: f32, g: f32, theta: f32, froude: f32,
  minFace: f32, axisW: f32, diagW: f32, manningSoil: f32,
  rockPoreN: f32, woodPoreN: f32, rain: f32, openEvap: f32,
  maxDt: f32, courant: f32, dryDepth: f32, velMinDepth: f32,
  maxSpeed: f32, surge: f32, mixRate: f32, pad1: f32,
  surgeSed: array<vec4<f32>, 2>,
  rho: f32, erodibility: f32, plungeErodibility: f32, plungeMinDrop: f32,
  depositionShear: f32, vegCohesion: f32, vegTrap: f32, rockStraining: f32,
  woodStraining: f32, maxChange: f32, armor: f32, erosionOn: f32,
  criticalShear: array<vec4<f32>, 2>,
  settling: array<vec4<f32>, 2>,
};

struct Source { cell: u32, rate: f32, share: f32, inlet: u32 };

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> cells: array<f32>;
@group(0) @binding(2) var<storage, read_write> faces: array<f32>;
@group(0) @binding(3) var<storage, read_write> sed: array<f32>;
@group(0) @binding(4) var<storage, read_write> state: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> sources: array<Source>;
@group(0) @binding(6) var<storage, read_write> facesPrev: array<f32>;
@group(0) @binding(7) var<storage, read_write> sedNext: array<f32>;

const G: u32 = ${G}u;
const NO_ROCK: f32 = -1e30;

fn cf(field: u32, i: u32) -> f32 { return cells[field * P.N + i]; }
fn setCf(field: u32, i: u32, v: f32) { cells[field * P.N + i] = v; }
fn dt() -> f32 { return bitcast<f32>(atomicLoad(&state[${S.DT}])); }
fn surgeSed(k: u32) -> f32 { return P.surgeSed[k / 4u][k % 4u]; }
fn tauCrit(k: u32) -> f32 { return P.criticalShear[k / 4u][k % 4u]; }
fn settling(k: u32) -> f32 { return P.settling[k / 4u][k % 4u]; }
fn ground(i: u32) -> f32 { return cf(${F.BED}u, i) + cf(${F.ROCK}u, i); }

/** Mean ground of cell r and its neighbours across the row (World.updateInletFloors). */
fn scourFloor(r: u32) -> f32 {
  let x = r % P.W;
  var sum = ground(r);
  var n = 1.0;
  if (x > 0u) { sum += ground(r - 1u); n += 1.0; }
  if (x + 1u < P.W) { sum += ground(r + 1u); n += 1.0; }
  return sum / n;
}

// Face layout: qx ((W+1)·H), qy (W·(H+1)), qse (N), qsw (N); facesPrev holds the previous step's.
fn qxBase() -> u32 { return 0u; }
fn qyBase() -> u32 { return (P.W + 1u) * P.H; }
fn seBase() -> u32 { return qyBase() + P.W * (P.H + 1u); }
fn swBase() -> u32 { return seBase() + P.N; }
fn prev(f: u32) -> f32 { return facesPrev[f]; }

fn rockTop(i: u32) -> f32 {
  let r = cf(${F.ROCK}u, i);
  return select(NO_ROCK, cf(${F.BED}u, i) + r, r > 0.0);
}

fn waterLevel(i: u32) -> f32 {
  let base = cf(${F.BED}u, i);
  let r = cf(${F.ROCK}u, i);
  let d = cf(${F.WATER}u, i);
  if (r <= 0.0) { return base + d; }
  let phi = cf(${F.PHI}u, i);
  let cap = r * phi;
  if (d <= cap) { return base + d / phi; }
  return base + r + (d - cap);
}

fn surfaceDepth(i: u32) -> f32 {
  let r = cf(${F.ROCK}u, i);
  let w = cf(${F.WATER}u, i);
  if (r <= 0.0) { return w; }
  return max(0.0, w - r * cf(${F.PHI}u, i));
}

fn inertialFlux(q: f32, qBar: f32, hf: f32, slope: f32, n: f32, h: f32) -> f32 {
  let hf73 = hf * hf * pow(hf, 1.0 / 3.0);
  let qn = (qBar - P.g * hf * h * slope) / (1.0 + (P.g * h * n * n * abs(q)) / hf73);
  let qMax = P.froude * hf * sqrt(P.g * hf);
  return clamp(qn, -qMax, qMax);
}

fn poreManning(a: u32, b: u32) -> f32 {
  let fill = max(cf(${F.FILL}u, a), cf(${F.FILL}u, b));
  let open = max(cf(${F.PORE_N}u, a), cf(${F.PORE_N}u, b));
  return open / pow(1.0 - 0.95 * fill, 1.5);
}

fn faceManning(a: u32, b: u32, rt: f32, etaMax: f32, hf: f32) -> f32 {
  let surface = P.manningSoil + 0.5 * (cf(${F.PLANT}u, a) + cf(${F.PLANT}u, b));
  if (rt <= NO_ROCK) { return surface; }
  let over = clamp((etaMax - rt) / hf, 0.0, 1.0);
  let pores = poreManning(a, b);
  return pores + (surface - pores) * over;
}

fn faceFlux(q: f32, qBar: f32, a: u32, b: u32) -> f32 {
  if (qBar == 0.0 && cf(${F.WATER}u, a) == 0.0 && cf(${F.WATER}u, b) == 0.0) { return 0.0; }
  let ea = cf(${F.LEVEL}u, a);
  let eb = cf(${F.LEVEL}u, b);
  let etaMax = max(ea, eb);
  let zMax = max(cf(${F.BED}u, a), cf(${F.BED}u, b));
  let hf = etaMax - zMax;
  if (hf <= P.minFace) { return 0.0; }
  let n = faceManning(a, b, max(rockTop(a), rockTop(b)), etaMax, hf);
  return inertialFlux(q, qBar, hf, (eb - ea) / P.dx, n, dt());
}

fn diagFlux(q: f32, qBar: f32, a: u32, b: u32, c1: u32, c2: u32) -> f32 {
  if (qBar == 0.0 && cf(${F.WATER}u, a) == 0.0 && cf(${F.WATER}u, b) == 0.0) { return 0.0; }
  let ea = cf(${F.LEVEL}u, a);
  let eb = cf(${F.LEVEL}u, b);
  let etaMax = max(ea, eb);
  let bedA = cf(${F.BED}u, a);
  let bedB = cf(${F.BED}u, b);
  let bed1 = cf(${F.BED}u, c1);
  let bed2 = cf(${F.BED}u, c2);
  let zMax = max(max(bedA, bedB), min(bed1, bed2));
  let hf = etaMax - zMax;
  if (hf <= P.minFace) { return 0.0; }
  let top1 = max(bed1, rockTop(c1));
  let top2 = max(bed2, rockTop(c2));
  let cornerTop = min(top1, top2);
  let rt = max(max(rockTop(a), rockTop(b)), select(NO_ROCK, cornerTop, cornerTop > zMax));
  let n = faceManning(a, b, rt, etaMax, hf);
  return inertialFlux(q, qBar, hf, (eb - ea) / (1.41421356 * P.dx), n, dt());
}

// Water leaves at normal depth down the grade of the land beyond the edge, over its lip (FlowSolver.boundaryFlux).
fn boundaryFlux(q: f32, i: u32, sign: f32) -> f32 {
  let hf = cf(${F.LEVEL}u, i) - max(cf(${F.BED}u, i), cf(${F.EDGE_SILL}u, i));
  if (hf <= P.minFace) { return 0.0; }
  var n = P.manningSoil;
  if (rockTop(i) > NO_ROCK) { n = P.rockPoreN + (P.woodPoreN - P.rockPoreN) * cf(${F.WOOD}u, i); }
  let slope = -cf(${F.EDGE_GRADE}u, i) * sign;
  let qn = inertialFlux(q, q, hf, slope, n, dt());
  return select(0.0, qn, qn * sign > 0.0);
}

// ---------------------------------------------------------------- timestep

@compute @workgroup_size(${WORKGROUP})
fn maxDepth(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  var h = waterLevel(i) - cf(${F.BED}u, i);
  let r = cf(${F.ROCK}u, i);
  if (r > 0.0) { h += min(h, r) * (1.0 / cf(${F.PHI}u, i) - 1.0); }
  if (h > 0.0) { atomicMax(&state[${S.MAX_H}], bitcast<u32>(h)); }
}

@compute @workgroup_size(1)
fn setDt() {
  let hMax = bitcast<f32>(atomicLoad(&state[${S.MAX_H}]));
  var stepDt = P.maxDt;
  if (hMax > 0.0) { stepDt = min(P.maxDt, (P.courant * P.dx) / sqrt(P.g * hMax)); }
  atomicStore(&state[${S.DT}], bitcast<u32>(stepDt));
  atomicStore(&state[${S.TIME}], bitcast<u32>(bitcast<f32>(atomicLoad(&state[${S.TIME}])) + stepDt));
  atomicAdd(&state[${S.STEPS}], 1u);
  atomicStore(&state[${S.MAX_H}], 0u);
}

// ---------------------------------------------------------------- hydrology

@compute @workgroup_size(${WORKGROUP})
fn addSources(@builtin(global_invocation_id) id: vec3<u32>) {
  let k = id.x;
  if (k >= P.nSources) { return; }
  let s = sources[k];
  let stepDt = dt();
  let area = P.dx * P.dx;
  let surge = select(0.0, P.surge * s.share * stepDt, s.inlet != 0u);
  let added = (s.rate * stepDt + surge) / area;
  setCf(${F.WATER}u, s.cell, cf(${F.WATER}u, s.cell) + added);
  setCf(${F.SOLUTE}u, s.cell, cf(${F.SOLUTE}u, s.cell) + added); // creek and spring water is mineral
  if (surge > 0.0) {
    for (var c = 0u; c < G; c++) { sed[s.cell * G + c] += surge * surgeSed(c) / area; }
  }
}

@compute @workgroup_size(${WORKGROUP})
fn surface(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let stepDt = dt();
  var water = cf(${F.WATER}u, i);
  var solute = cf(${F.SOLUTE}u, i);
  let seepLeft = cf(${F.SEEP_LEFT}u, i);
  if (seepLeft > 0.0) {
    let up = min(seepLeft, cf(${F.SEEP_RATE}u, i) * stepDt);
    water += up;
    solute += up * cf(${F.SEEP_SHARE}u, i);
    setCf(${F.SEEP_LEFT}u, i, seepLeft - up);
  }
  setCf(${F.SOLUTE}u, i, solute);
  water += P.rain * stepDt;
  if (water <= 0.0) { return; }
  // Rain dilutes the mineral water; soaking in and evaporating leave the share as it is.
  let share = select(0.0, min(1.0, solute / water), solute > 0.0);
  let soak = cf(${F.SOAK_MINERAL}u, i);
  let infil = cf(${F.INFIL}u, i);
  if (infil > 0.0) {
    let amount = min(water, infil * stepDt);
    let moist = cf(${F.MOIST}u, i);
    let toRoots = max(0.0, min(amount, cf(${F.CAP}u, i) - moist));
    water -= amount;
    if (toRoots > 0.0) {
      let into = max(share, soak);
      setCf(${F.SOIL_MINERAL}u, i, (cf(${F.SOIL_MINERAL}u, i) * moist + into * toRoots) / (moist + toRoots));
    }
    setCf(${F.MOIST}u, i, moist + toRoots);
    setCf(${F.RECHARGE}u, i, cf(${F.RECHARGE}u, i) + amount - toRoots);
  }
  let e = min(water, P.openEvap * stepDt);
  setCf(${F.WATER}u, i, water - e);
  if (solute > 0.0) { setCf(${F.SOLUTE}u, i, share * (water - e)); }
  // Water on the ground mixes into the soaked soil under it, even where none soaks in.
  if (water > 0.0) {
    let into = max(share, soak);
    let sm = cf(${F.SOIL_MINERAL}u, i);
    setCf(${F.SOIL_MINERAL}u, i, sm + (into - sm) * min(1.0, stepDt * P.mixRate));
  }
}

@compute @workgroup_size(${WORKGROUP})
fn cacheLevels(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  setCf(${F.LEVEL}u, i, waterLevel(i));
}

// ---------------------------------------------------------------- fluxes

@compute @workgroup_size(${WORKGROUP})
fn fluxX(@builtin(global_invocation_id) id: vec3<u32>) {
  let W1 = P.W + 1u;
  let f = id.x;
  if (f >= W1 * P.H) { return; }
  let y = f / W1;
  let x = f % W1;
  let row = y * P.W;
  let q = prev(qxBase() + f);
  var out = 0.0;
  if (x == 0u) {
    if (P.openW != 0u) { out = boundaryFlux(q, row, -1.0); }
  } else if (x == P.W) {
    if (P.openE != 0u) { out = boundaryFlux(q, row + P.W - 1u, 1.0); }
  } else {
    let side = (1.0 - P.theta) * 0.5;
    let qBar = P.theta * q + side * (prev(qxBase() + f - 1u) + prev(qxBase() + f + 1u));
    out = faceFlux(q, qBar, row + x - 1u, row + x);
  }
  faces[qxBase() + f] = out;
}

@compute @workgroup_size(${WORKGROUP})
fn fluxY(@builtin(global_invocation_id) id: vec3<u32>) {
  let f = id.x;
  if (f >= P.W * (P.H + 1u)) { return; }
  let y = f / P.W;
  let x = f % P.W;
  let q = prev(qyBase() + f);
  var out = 0.0;
  if (y == 0u) {
    if (P.openN != 0u) { out = boundaryFlux(q, x, -1.0); }
  } else if (y == P.H) {
    if (P.openS != 0u) { out = boundaryFlux(q, (P.H - 1u) * P.W + x, 1.0); }
  } else {
    let side = (1.0 - P.theta) * 0.5;
    let qBar = P.theta * q + side * (prev(qyBase() + f - P.W) + prev(qyBase() + f + P.W));
    out = faceFlux(q, qBar, f - P.W, f);
  }
  faces[qyBase() + f] = out;
}

@compute @workgroup_size(${WORKGROUP})
fn fluxDiag(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let x = i % W;
  let y = i / W;
  let side = (1.0 - P.theta) * 0.5;
  var se = 0.0;
  var sw = 0.0;
  if (y + 1u < P.H) {
    if (x + 1u < W) {
      let q = prev(seBase() + i);
      var pv = 0.0;
      if (y > 0u && x > 0u) { pv = prev(seBase() + i - W - 1u); }
      var nx = 0.0;
      if (y + 2u < P.H && x + 2u < W) { nx = prev(seBase() + i + W + 1u); }
      se = diagFlux(q, P.theta * q + side * (pv + nx), i, i + W + 1u, i + 1u, i + W);
    }
    if (x > 0u) {
      let q = prev(swBase() + i);
      var pv = 0.0;
      if (y > 0u && x + 1u < W) { pv = prev(swBase() + i - W + 1u); }
      var nx = 0.0;
      if (y + 2u < P.H && x > 1u) { nx = prev(swBase() + i + W - 1u); }
      sw = diagFlux(q, P.theta * q + side * (pv + nx), i, i + W - 1u, i - 1u, i + W);
    }
  }
  faces[seBase() + i] = se;
  faces[swBase() + i] = sw;
}

// ---------------------------------------------------------------- outflow limiting

fn axisW(edge: bool) -> f32 { return select(P.axisW, 1.0, edge); }

@compute @workgroup_size(${WORKGROUP})
fn outScale(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let x = i % W;
  let y = i / W;
  let fw = y * (W + 1u) + x;
  let qxW = faces[qxBase() + fw];
  let qxE = faces[qxBase() + fw + 1u];
  let qyN = faces[qyBase() + i];
  let qyS = faces[qyBase() + i + W];
  var out = 0.0;
  if (qxW < 0.0) { out -= qxW * axisW(x == 0u); }
  if (qxE > 0.0) { out += qxE * axisW(x == W - 1u); }
  if (qyN < 0.0) { out -= qyN * axisW(y == 0u); }
  if (qyS > 0.0) { out += qyS * axisW(y == P.H - 1u); }
  let se = faces[seBase() + i];
  let sw = faces[swBase() + i];
  if (se > 0.0) { out += se * P.diagW; }
  if (sw > 0.0) { out += sw * P.diagW; }
  if (y > 0u && x > 0u) { let v = faces[seBase() + i - W - 1u]; if (v < 0.0) { out -= v * P.diagW; } }
  if (y > 0u && x + 1u < W) { let v = faces[swBase() + i - W + 1u]; if (v < 0.0) { out -= v * P.diagW; } }
  out *= dt() / P.dx;
  let avail = cf(${F.WATER}u, i);
  setCf(${F.SCALE}u, i, select(1.0, avail / out, out > avail && out > 0.0));
}

@compute @workgroup_size(${WORKGROUP})
fn applyScale(@builtin(global_invocation_id) id: vec3<u32>) {
  // One thread per cell scales the faces it owns: its east and south faces, its two diagonals,
  // plus the west/north domain-edge faces in the first column/row.
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let x = i % W;
  let y = i / W;
  let s = cf(${F.SCALE}u, i);
  let fw = y * (W + 1u) + x;
  // East face: donor is i when flowing east, i+1 when flowing west (or i alone at the east edge).
  let qe = faces[qxBase() + fw + 1u];
  if (qe > 0.0) { faces[qxBase() + fw + 1u] = qe * s; }
  else if (qe < 0.0 && x + 1u < W) { faces[qxBase() + fw + 1u] = qe * cf(${F.SCALE}u, i + 1u); }
  if (x == 0u) { let qw = faces[qxBase() + fw]; if (qw < 0.0) { faces[qxBase() + fw] = qw * s; } }
  let qs = faces[qyBase() + i + W];
  if (qs > 0.0) { faces[qyBase() + i + W] = qs * s; }
  else if (qs < 0.0 && y + 1u < P.H) { faces[qyBase() + i + W] = qs * cf(${F.SCALE}u, i + W); }
  if (y == 0u) { let qn = faces[qyBase() + i]; if (qn < 0.0) { faces[qyBase() + i] = qn * s; } }
  let se = faces[seBase() + i];
  if (se > 0.0) { faces[seBase() + i] = se * s; }
  else if (se < 0.0) { faces[seBase() + i] = se * cf(${F.SCALE}u, i + W + 1u); }
  let sw = faces[swBase() + i];
  if (sw > 0.0) { faces[swBase() + i] = sw * s; }
  else if (sw < 0.0) { faces[swBase() + i] = sw * cf(${F.SCALE}u, i + W - 1u); }
}

// ---------------------------------------------------------------- sediment, edges, depths

/** Share of donor d's load carried by discharge×width qw over this step (0 if d is dry). */
fn carried(qw: f32, d: u32) -> f32 {
  let wd = cf(${F.WATER}u, d);
  if (wd <= 0.0) { return 0.0; }
  return (abs(qw) * dt() / P.dx) / wd;
}

@compute @workgroup_size(1)
fn edgeOutflow() {
  // Water and sediment leaving through open edges this step (one thread: the edges are short).
  let W = P.W;
  let H = P.H;
  let k = dt() / P.dx;
  let area = P.dx * P.dx;
  var water = bitcast<f32>(atomicLoad(&state[${S.OUT_WATER}]));
  var outSed: array<f32, ${G}>;
  for (var c = 0u; c < G; c++) { outSed[c] = bitcast<f32>(atomicLoad(&state[${S.OUT_SED} + c])); }
  for (var y = 0u; y < H; y++) {
    for (var e = 0u; e < 2u; e++) {
      let f = y * (W + 1u) + select(0u, W, e == 1u);
      let q = faces[qxBase() + f];
      let outward = select(max(0.0, -q), max(0.0, q), e == 1u);
      if (outward <= 0.0) { continue; }
      let cell = y * W + select(0u, W - 1u, e == 1u);
      water += outward * k * area;
      let frac = carried(outward, cell);
      for (var c = 0u; c < G; c++) { outSed[c] += sed[cell * G + c] * frac * area; }
    }
  }
  for (var x = 0u; x < W; x++) {
    for (var e = 0u; e < 2u; e++) {
      let f = select(x, H * W + x, e == 1u);
      let q = faces[qyBase() + f];
      let outward = select(max(0.0, -q), max(0.0, q), e == 1u);
      if (outward <= 0.0) { continue; }
      let cell = select(x, (H - 1u) * W + x, e == 1u);
      water += outward * k * area;
      let frac = carried(outward, cell);
      for (var c = 0u; c < G; c++) { outSed[c] += sed[cell * G + c] * frac * area; }
    }
  }
  atomicStore(&state[${S.OUT_WATER}], bitcast<u32>(water));
  for (var c = 0u; c < G; c++) { atomicStore(&state[${S.OUT_SED} + c], bitcast<u32>(outSed[c])); }
}

/** Upwind exchange along one connection carrying qw (discharge × width) from a to b if positive. */
fn exchangeSed(qw: f32, me: u32, other: u32, meIsA: bool, delta: ptr<function, array<f32, ${G + 1}>>) {
  if (qw == 0.0) { return; }
  let fromMe = (qw > 0.0) == meIsA;
  let donor = select(other, me, fromMe);
  let frac = carried(qw, donor);
  if (frac == 0.0) { return; }
  // Mineral water travels with the water, in the last slot (outflow off the map drops it).
  let m = cf(${F.SOLUTE}u, donor) * frac;
  (*delta)[G] += select(m, -m, fromMe);
  for (var c = 0u; c < G; c++) {
    let amt = sed[donor * G + c] * frac;
    (*delta)[c] += select(amt, -amt, fromMe);
  }
}

@compute @workgroup_size(${WORKGROUP})
fn advect(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let H = P.H;
  let x = i % W;
  let y = i / W;
  let fw = y * (W + 1u) + x;
  var delta: array<f32, ${G + 1}>;
  for (var c = 0u; c <= G; c++) { delta[c] = 0.0; }
  // Axis faces (domain-edge faces are full width; outflow there is tallied by edgeOutflow).
  if (x > 0u) { exchangeSed(faces[qxBase() + fw] * P.axisW, i, i - 1u, false, &delta); }
  else { let q = faces[qxBase() + fw]; if (q < 0.0) { exchangeSed(q, i, i, false, &delta); } }
  if (x + 1u < W) { exchangeSed(faces[qxBase() + fw + 1u] * P.axisW, i, i + 1u, true, &delta); }
  else { let q = faces[qxBase() + fw + 1u]; if (q > 0.0) { exchangeSed(q, i, i, true, &delta); } }
  if (y > 0u) { exchangeSed(faces[qyBase() + i] * P.axisW, i, i - W, false, &delta); }
  else { let q = faces[qyBase() + i]; if (q < 0.0) { exchangeSed(q, i, i, false, &delta); } }
  if (y + 1u < H) { exchangeSed(faces[qyBase() + i + W] * P.axisW, i, i + W, true, &delta); }
  else { let q = faces[qyBase() + i + W]; if (q > 0.0) { exchangeSed(q, i, i, true, &delta); } }
  // Diagonals.
  if (y + 1u < H && x + 1u < W) { exchangeSed(faces[seBase() + i] * P.diagW, i, i + W + 1u, true, &delta); }
  if (y + 1u < H && x > 0u) { exchangeSed(faces[swBase() + i] * P.diagW, i, i + W - 1u, true, &delta); }
  if (y > 0u && x > 0u) { exchangeSed(faces[seBase() + i - W - 1u] * P.diagW, i, i - W - 1u, false, &delta); }
  if (y > 0u && x + 1u < W) { exchangeSed(faces[swBase() + i - W + 1u] * P.diagW, i, i - W + 1u, false, &delta); }
  for (var c = 0u; c < G; c++) { sedNext[i * G + c] = max(0.0, sed[i * G + c] + delta[c]); }
  setCf(${F.SOLUTE_NEXT}u, i, max(0.0, cf(${F.SOLUTE}u, i) + delta[G]));
}

@compute @workgroup_size(${WORKGROUP})
fn depths(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let x = i % W;
  let y = i / W;
  let fw = y * (W + 1u) + x;
  var net = axisW(x == 0u) * faces[qxBase() + fw] - axisW(x == W - 1u) * faces[qxBase() + fw + 1u]
    + axisW(y == 0u) * faces[qyBase() + i] - axisW(y == P.H - 1u) * faces[qyBase() + i + W];
  var diag = -faces[seBase() + i] - faces[swBase() + i];
  if (y > 0u) {
    if (x > 0u) { diag += faces[seBase() + i - W - 1u]; }
    if (x + 1u < W) { diag += faces[swBase() + i - W + 1u]; }
  }
  net += P.diagW * diag;
  setCf(${F.WATER}u, i, max(0.0, cf(${F.WATER}u, i) + (dt() / P.dx) * net));
  setCf(${F.SOLUTE}u, i, cf(${F.SOLUTE_NEXT}u, i));
}

@compute @workgroup_size(${WORKGROUP})
fn velocities(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let x = i % W;
  let y = i / W;
  let h = surfaceDepth(i);
  if (h < P.dryDepth) {
    setCf(${F.VX}u, i, 0.0);
    setCf(${F.VY}u, i, 0.0);
    return;
  }
  let fw = y * (W + 1u) + x;
  let hv = max(h, P.velMinDepth);
  var seNW = 0.0;
  if (y > 0u && x > 0u) { seNW = faces[seBase() + i - W - 1u]; }
  var swNE = 0.0;
  if (y > 0u && x + 1u < W) { swNE = faces[swBase() + i - W + 1u]; }
  let se = 0.5 * (faces[seBase() + i] + seNW);
  let sw = 0.5 * (faces[swBase() + i] + swNE);
  let u = (0.5 * P.axisW * (faces[qxBase() + fw] + faces[qxBase() + fw + 1u]) + P.diagW * (se - sw)) / hv;
  let v = (0.5 * P.axisW * (faces[qyBase() + i] + faces[qyBase() + i + W]) + P.diagW * (se + sw)) / hv;
  setCf(${F.VX}u, i, clamp(u, -P.maxSpeed, P.maxSpeed));
  setCf(${F.VY}u, i, clamp(v, -P.maxSpeed, P.maxSpeed));
}

// ---------------------------------------------------------------- erosion and deposition

/** q·fall for unit discharge q entering cell i over a step from upstream cell j, 0 if not a step. */
fn fallPower(i: u32, j: u32, q: f32) -> f32 {
  if (ground(j) - ground(i) < P.plungeMinDrop) { return 0.0; }
  let fall = waterLevel(j) - waterLevel(i);
  if (fall <= 0.0) { return 0.0; }
  let cushion = 1.0 / (1.0 + surfaceDepth(i) / fall);
  return q * fall * cushion;
}

// Plunge-pool power from water falling into each cell, from a consistent snapshot (before any
// cell's bed changes this substep).
@compute @workgroup_size(${WORKGROUP})
fn plunge(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N) { return; }
  let W = P.W;
  let H = P.H;
  let x = i % W;
  let y = i / W;
  let fw = y * (W + 1u) + x;
  var axis = 0.0;
  if (x > 0u) { let q = faces[qxBase() + fw]; if (q > 0.0) { axis += fallPower(i, i - 1u, q); } }
  if (x + 1u < W) { let q = faces[qxBase() + fw + 1u]; if (q < 0.0) { axis += fallPower(i, i + 1u, -q); } }
  if (y > 0u) { let q = faces[qyBase() + i]; if (q > 0.0) { axis += fallPower(i, i - W, q); } }
  if (y + 1u < H) { let q = faces[qyBase() + i + W]; if (q < 0.0) { axis += fallPower(i, i + W, -q); } }
  var diag = 0.0;
  if (y > 0u && x > 0u) { let q = faces[seBase() + i - W - 1u]; if (q > 0.0) { diag += fallPower(i, i - W - 1u, q); } }
  if (y > 0u && x + 1u < W) { let q = faces[swBase() + i - W + 1u]; if (q > 0.0) { diag += fallPower(i, i - W + 1u, q); } }
  if (y + 1u < H && x > 0u) { let q = faces[swBase() + i]; if (q < 0.0) { diag += fallPower(i, i + W - 1u, -q); } }
  if (y + 1u < H && x + 1u < W) { let q = faces[seBase() + i]; if (q < 0.0) { diag += fallPower(i, i + W + 1u, -q); } }
  setCf(${F.PLUNGE}u, i, (P.rho * P.g * (P.axisW * axis + P.diagW * diag)) / P.dx);
}

fn topFrac(i: u32, k: u32) -> f32 { return cf(${F.TOP_FRAC}u + k, i); }

/** Settle per-class amounts on cell i: into rock voids when armored (overflow onto the soil), else onto the soil. */
fn settle(i: u32, amounts: ptr<function, array<f32, ${G}>>, total: f32, armored: bool) {
  var toSoil = total;
  var soilShare = 1.0;
  if (armored) {
    let cap = cf(${F.ROCK}u, i) * cf(${F.PHI}u, i);
    let fill = cf(${F.FILL}u, i);
    let room = max(0.0, (1.0 - fill) * cap);
    let into = min(1.0, room / total);
    for (var k = 0u; k < G; k++) { setCf(${F.FILLED}u + k, i, cf(${F.FILLED}u + k, i) + (*amounts)[k] * into); }
    setCf(${F.FILL}u, i, min(1.0, fill + total * into / cap));
    soilShare = 1.0 - into;
    toSoil = total * soilShare;
  }
  if (toSoil <= 0.0) { return; }
  let t = cf(${F.TOP_THICK}u, i);
  for (var k = 0u; k < G; k++) {
    let a = (*amounts)[k] * soilShare;
    setCf(${F.DEPOSITED}u + k, i, cf(${F.DEPOSITED}u + k, i) + a);
    setCf(${F.TOP_FRAC}u + k, i, (topFrac(i, k) * t + a) / (t + toSoil));
  }
  setCf(${F.TOP_THICK}u, i, t + toSoil);
  setCf(${F.SOIL}u, i, cf(${F.SOIL}u, i) + toSoil);
  setCf(${F.BED}u, i, cf(${F.BED}u, i) + toSoil);
}

@compute @workgroup_size(${WORKGROUP})
fn erode(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= P.N || P.erosionOn == 0.0) { return; }
  let water = cf(${F.WATER}u, i);
  let armored = cf(${F.ROCK}u, i) > P.armor;
  var settled: array<f32, ${G}>;
  var load = 0.0;
  for (var k = 0u; k < G; k++) { settled[k] = sed[i * G + k]; load += settled[k]; }

  if (water < P.dryDepth) {
    // Water has gone: everything it carried settles out here.
    if (load > 0.0) {
      settle(i, &settled, load, armored);
      setCf(${F.BED_CHANGE}u, i, cf(${F.BED_CHANGE}u, i) + load);
      for (var k = 0u; k < G; k++) { sed[i * G + k] = 0.0; }
    }
    return;
  }

  let h = surfaceDepth(i);
  var tau = 0.0;
  if (h >= P.dryDepth) {
    let u2 = cf(${F.VX}u, i) * cf(${F.VX}u, i) + cf(${F.VY}u, i) * cf(${F.VY}u, i);
    tau = (P.rho * P.g * P.manningSoil * P.manningSoil * u2) / pow(h, 1.0 / 3.0);
  }
  let plungeP = cf(${F.PLUNGE}u, i);
  setCf(${F.PEAK}u, i, max(cf(${F.PEAK}u, i), tau));
  let stepDt = dt();

  var minTauC = tauCrit(0u);
  for (var k = 1u; k < G; k++) { minTauC = min(minTauC, tauCrit(k)); }
  var eroded = 0.0;
  let soil = cf(${F.SOIL}u, i);
  if (!armored && soil > 0.0 && (tau > minTauC || plungeP > 0.0)) {
    // The bed surface's finer soil sets the threshold, rising to the stones' own as they armour it.
    let fc = topFrac(i, ${C}u);
    let fines = 1.0 - fc;
    var tauF = tauCrit(${C}u);
    if (fines > 1e-6) {
      tauF = 0.0;
      for (var k = 0u; k < ${C}u; k++) { tauF += topFrac(i, k) * tauCrit(k); }
      tauF /= fines;
    }
    let u = clamp((fc - ${ARMOR_START}) / ${ARMOR_FULL - ARMOR_START}, 0.0, 1.0);
    let arm = u * u * (3.0 - 2.0 * u);
    let tauC = cf(${F.COVER}u, i) * P.vegCohesion + tauF + arm * (tauCrit(${C}u) - tauF);
    let resist = 1.0 - 0.9 * arm;
    var e = (P.erodibility * max(0.0, tau - tauC) + P.plungeErodibility * plungeP * resist) * stepDt;
    e = min(min(e, P.maxChange), soil);
    // The inlet scours no deeper than the ground just downstream (World.updateInletFloors).
    let scourAt = u32(cf(${F.SCOUR_REF}u, i) + 0.5);
    if (scourAt > 0u) { e = min(e, max(0.0, ground(i) - scourFloor(scourAt - 1u))); }
    let moveStones = tau > tauCrit(${C}u);
    if (!moveStones && fines <= 1e-6) { e = 0.0; }
    if (e > 0.0) {
      let d = max(cf(${F.TOP_THICK}u, i), 1e-4);
      if (moveStones) {
        for (var k = 0u; k < G; k++) {
          let a = e * topFrac(i, k);
          sed[i * G + k] += a;
          setCf(${F.ERODED}u + k, i, cf(${F.ERODED}u + k, i) + a);
        }
      } else {
        // The finer soil washes out; the stones stay, gathering on the surface as it goes down.
        for (var k = 0u; k < ${C}u; k++) {
          let a = e * topFrac(i, k) / fines;
          sed[i * G + k] += a;
          setCf(${F.ERODED}u + k, i, cf(${F.ERODED}u + k, i) + a);
        }
        let fc2 = min(1.0, fc + e * cf(${F.STRIP_STONES}u, i) / d);
        let scale = (1.0 - fc2) / fines;
        for (var k = 0u; k < ${C}u; k++) { setCf(${F.TOP_FRAC}u + k, i, topFrac(i, k) * scale); }
        setCf(${F.TOP_FRAC}u + ${C}u, i, fc2);
      }
      setCf(${F.SOIL}u, i, soil - e);
      setCf(${F.TOP_THICK}u, i, min(d, soil - e));
      setCf(${F.BED}u, i, cf(${F.BED}u, i) - e);
      eroded = e;
    }
  }

  // Nor where the inlet pours in, once that ground is up with the land just past it.
  let floorAt = u32(cf(${F.SCOUR_REF}u, i) + 0.5);
  let floored = floorAt > 0u && ground(i) >= scourFloor(floorAt - 1u) + ${INLET_RISE};
  if (plungeP > 0.0 || load == 0.0 || floored) {
    setCf(${F.BED_CHANGE}u, i, cf(${F.BED_CHANGE}u, i) - eroded);
    return;
  }
  var trap = 1.0 + P.vegTrap * cf(${F.PLANT}u, i);
  if (armored) { trap *= 1.0 + P.rockStraining + (P.woodStraining - P.rockStraining) * cf(${F.WOOD}u, i); }
  let rate = ((stepDt / water) * trap) / (1.0 + tau / P.depositionShear);
  var dep = 0.0;
  for (var k = 0u; k < G; k++) {
    let d = min(settled[k], settled[k] * settling(k) * rate);
    settled[k] = d;
    dep += d;
  }
  if (dep > 0.0) {
    for (var k = 0u; k < G; k++) { sed[i * G + k] -= settled[k]; }
    settle(i, &settled, dep, armored);
  }
  setCf(${F.BED_CHANGE}u, i, cf(${F.BED_CHANGE}u, i) + dep - eroded);
}
`;
}
