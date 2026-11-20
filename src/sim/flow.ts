import type { ActiveRegion } from "./active";
import { GRAIN_CLASSES } from "./params";
import type { World } from "./world";

const G = GRAIN_CLASSES;
const MIN_FACE_DEPTH = 1e-5;
const MAX_SPEED = 6;
/** Depth floor when converting discharge to velocity, so millimetre films don't read as torrents. */
const VELOCITY_MIN_DEPTH = 0.01;

/** Froude number cap; suppresses the inertial scheme's instability in shallow, steep flow. */
const FROUDE_LIMIT = 0.9;
/**
 * Weight of a face's own previous flux versus its two in-line neighbours (de Almeida et al. 2012).
 * Values below 1 add just enough diffusion to stop checkerboard oscillations in deep, still water.
 */
const THETA = 0.8;

/**
 * Bates et al. (2010) semi-implicit inertial update of unit discharge across a face with
 * flow depth hf and water-surface slope `slope` (positive = surface rises in +axis direction).
 * `qBar` is the θ-weighted previous flux; friction uses the face's own previous flux `q`.
 */
function inertialFlux(q: number, qBar: number, hf: number, slope: number, n: number, dt: number, g: number): number {
  const hf73 = hf * hf * Math.cbrt(hf); // hf^(7/3), much cheaper than Math.pow
  const qn = (qBar - g * hf * dt * slope) / (1 + (g * dt * n * n * Math.abs(q)) / hf73);
  const qMax = FROUDE_LIMIT * hf * Math.sqrt(g * hf);
  return qn > qMax ? qMax : qn < -qMax ? -qMax : qn;
}

/** Water and sediment that left the domain through open edges (m³), cumulative. */
export interface OutflowTotals {
  water: number;
  /** Per sediment class. */
  sediment: number[];
}

/**
 * Shallow-water surface flow using the local inertial approximation (Bates et al. 2010,
 * as used in LISFLOOD-FP / CAESAR-Lisflood) on a staggered grid, with upwind sediment advection.
 * Mass-conservative for both water and suspended sediment. Works only inside the active
 * region (rows' x-ranges around water); everything outside it is dry and still.
 */
export class FlowSolver {
  private readonly level: Float32Array;
  private readonly bed: Float32Array;
  private readonly rockTop: Float32Array;
  private readonly sedDelta: Float32Array;
  private readonly qxPrev: Float32Array;
  private readonly qyPrev: Float32Array;
  readonly outflow: OutflowTotals = { water: 0, sediment: new Array<number>(G).fill(0) };

  constructor(
    private readonly world: World,
    private readonly region: ActiveRegion,
  ) {
    const n = world.cells;
    this.level = new Float32Array(n);
    this.bed = new Float32Array(n);
    this.rockTop = new Float32Array(n);
    this.sedDelta = new Float32Array(n * G);
    this.qxPrev = new Float32Array(world.qx.length);
    this.qyPrev = new Float32Array(world.qy.length);
  }

  /**
   * Largest stable timestep: gravity-wave CFL (Bates et al. 2010). The 2D explicit limit is
   * ~0.7, so the configured Courant number stays well below it. Water in rock voids rises
   * 1/porosity faster per unit volume, so that part of the column counts 1/porosity deeper.
   * Advection needs no extra limit because outflow is capped at each cell's volume.
   */
  stableDt(): number {
    const w = this.world;
    const p = w.params;
    const poreFactor = 1 / p.rockPorosity;
    const { lo, hi } = this.region;
    let hMax = 0;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * w.width + lo[y], end = y * w.width + hi[y]; i <= end; i++) {
        let h = w.waterLevel(i) - w.soilTop(i);
        // Only the part of the column inside the rock voids responds 1/porosity faster.
        if (w.rock[i] > 0) h += Math.min(h, w.rock[i]) * (poreFactor - 1);
        if (h > hMax) hMax = h;
      }
    }
    return hMax > 0 ? Math.min(p.maxDt, (p.courant * p.dx) / Math.sqrt(p.gravity * hMax)) : p.maxDt;
  }

  /** Zero all discharges and velocities (water left standing, e.g. when the land goes quiet). */
  halt(): void {
    const w = this.world;
    w.qx.fill(0);
    w.qy.fill(0);
    w.vx.fill(0);
    w.vy.fill(0);
  }

  step(dt: number): void {
    this.cacheLevels();
    this.updateFaceFluxes(dt);
    this.limitOutflow(dt);
    this.advectSediment(dt);
    this.updateDepths(dt);
    this.updateVelocities();
  }

  private cacheLevels(): void {
    const w = this.world;
    const { lo, hi } = this.region;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * w.width + lo[y], end = y * w.width + hi[y]; i <= end; i++) {
        const top = w.soilTop(i);
        this.bed[i] = top;
        this.rockTop[i] = w.rock[i] > 0 ? top + w.rock[i] : -Infinity;
        this.level[i] = w.waterLevel(i);
      }
    }
  }

  /**
   * Manning's n on a face: soil plus vegetation drag, blended with pore flow through rock
   * below the rock crest.
   */
  private faceManning(a: number, b: number, etaMax: number, hf: number): number {
    const w = this.world;
    const p = w.params;
    const surface = p.manningSoil + 0.5 * (w.cover[a] + w.cover[b]) * p.vegRoughness;
    const rt = Math.max(this.rockTop[a], this.rockTop[b]);
    if (rt === -Infinity) return surface;
    const over = Math.min(1, Math.max(0, (etaMax - rt) / hf));
    return p.manningRockPores + (surface - p.manningRockPores) * over;
  }

  /** Inertial update of the interior face between cells a (west/north) and b (east/south). */
  private faceFlux(q: number, qBar: number, a: number, b: number, dt: number): number {
    const p = this.world.params;
    const ea = this.level[a];
    const eb = this.level[b];
    const etaMax = ea > eb ? ea : eb;
    const zMax = this.bed[a] > this.bed[b] ? this.bed[a] : this.bed[b];
    const hf = etaMax - zMax;
    if (hf <= MIN_FACE_DEPTH) return 0;
    const n = this.faceManning(a, b, etaMax, hf);
    return inertialFlux(q, qBar, hf, (eb - ea) / p.dx, n, dt, p.gravity);
  }

  /** Free-outfall boundary face: ghost cell has the same bed and no water. `sign` = +1 if outward is +axis. */
  private boundaryFlux(q: number, i: number, sign: number, dt: number): number {
    const p = this.world.params;
    const hf = this.level[i] - this.bed[i];
    if (hf <= MIN_FACE_DEPTH) return 0;
    const n = this.rockTop[i] === -Infinity ? p.manningSoil : p.manningRockPores;
    const slope = (-hf / p.dx) * sign; // water surface drops toward the outside
    const qn = inertialFlux(q, q, hf, slope, n, dt, p.gravity);
    return qn * sign > 0 ? qn : 0;
  }

  private updateFaceFluxes(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const qx = w.qx;
    const qy = w.qy;
    const px = this.qxPrev;
    const py = this.qyPrev;
    px.set(qx);
    py.set(qy);
    const open = w.openEdges;
    const W1 = W + 1;
    const side = (1 - THETA) / 2;

    const { lo, hi } = this.region;

    // Faces between two active cells; the region's margin keeps flow off its edges.
    for (let y = 0; y < H; y++) {
      if (hi[y] < lo[y]) continue;
      const row = y * W;
      const frow = y * W1;
      for (let x = lo[y] + 1; x <= hi[y]; x++) {
        const f = frow + x;
        const qBar = THETA * px[f] + side * (px[f - 1] + px[f + 1]);
        qx[f] = this.faceFlux(px[f], qBar, row + x - 1, row + x, dt);
      }
      if (lo[y] === 0) qx[frow] = open.west ? this.boundaryFlux(qx[frow], row, -1, dt) : 0;
      if (hi[y] === W - 1) qx[frow + W] = open.east ? this.boundaryFlux(qx[frow + W], row + W - 1, 1, dt) : 0;
    }
    for (let y = 1; y < H; y++) {
      const x0 = Math.max(lo[y - 1], lo[y]);
      const x1 = Math.min(hi[y - 1], hi[y]);
      for (let x = x0; x <= x1; x++) {
        const f = y * W + x;
        const qBar = THETA * py[f] + side * (py[f - W] + py[f + W]);
        qy[f] = this.faceFlux(py[f], qBar, f - W, f, dt);
      }
    }
    for (let x = lo[0]; x <= hi[0]; x++) qy[x] = open.north ? this.boundaryFlux(qy[x], x, -1, dt) : 0;
    for (let x = lo[H - 1]; x <= hi[H - 1]; x++) {
      const fs = H * W + x;
      qy[fs] = open.south ? this.boundaryFlux(qy[fs], (H - 1) * W + x, 1, dt) : 0;
    }
  }

  /** Scale outgoing fluxes so no cell loses more water than it holds. */
  private limitOutflow(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const qx = w.qx;
    const qy = w.qy;
    const k = dt / w.params.dx;
    const { lo, hi } = this.region;

    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const fw = y * W1 + x;
        const fe = fw + 1;
        const fn = i;
        const fs = i + W;
        let out = 0;
        if (qx[fw] < 0) out -= qx[fw];
        if (qx[fe] > 0) out += qx[fe];
        if (qy[fn] < 0) out -= qy[fn];
        if (qy[fs] > 0) out += qy[fs];
        out *= k;
        const avail = w.water[i];
        if (out > avail && out > 0) {
          const s = avail / out;
          if (qx[fw] < 0) qx[fw] *= s;
          if (qx[fe] > 0) qx[fe] *= s;
          if (qy[fn] < 0) qy[fn] *= s;
          if (qy[fs] > 0) qy[fs] *= s;
        }
      }
    }
  }

  /** Move suspended sediment with the water leaving each donor cell (upwind, proportional). */
  private advectSediment(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const sed = w.sediment;
    const d = this.sedDelta;
    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) if (hi[y] >= lo[y]) d.fill(0, (y * W + lo[y]) * G, (y * W + hi[y] + 1) * G);
    const k = dt / w.params.dx;
    const cellArea = w.params.dx * w.params.dx;

    const transfer = (q: number, a: number, b: number) => {
      // q > 0 moves a -> b; b === -1 means out of the domain.
      const donor = q > 0 ? a : b;
      const recv = q > 0 ? b : a;
      if (donor < 0) return;
      const wd = w.water[donor];
      if (wd <= 0) return;
      const frac = (Math.abs(q) * k) / wd;
      const o = donor * G;
      for (let c = 0; c < G; c++) {
        const amt = sed[o + c] * frac;
        if (amt === 0) continue;
        d[o + c] -= amt;
        if (recv >= 0) d[recv * G + c] += amt;
        else this.outflow.sediment[c] += amt * cellArea;
      }
    };

    // Every non-zero face lies within the region (including its west/east/north/south edges).
    for (let y = 0; y < H; y++) {
      if (hi[y] < lo[y]) continue;
      const row = y * W;
      const frow = y * W1;
      for (let x = lo[y]; x <= hi[y] + 1; x++) {
        const q = w.qx[frow + x];
        if (q === 0) continue;
        transfer(q, x > 0 ? row + x - 1 : -1, x < W ? row + x : -1);
      }
    }
    for (let y = 0; y <= H; y++) {
      const r = Math.min(y, H - 1);
      for (let x = lo[r]; x <= hi[r]; x++) {
        const q = w.qy[y * W + x];
        if (q === 0) continue;
        transfer(q, y > 0 ? (y - 1) * W + x : -1, y < H ? y * W + x : -1);
      }
    }
    for (let y = 0; y < H; y++) {
      for (let j = (y * W + lo[y]) * G, end = (y * W + hi[y] + 1) * G; j < end; j++) {
        const v = sed[j] + d[j];
        sed[j] = v > 0 ? v : 0;
      }
    }
  }

  private updateDepths(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const k = dt / w.params.dx;
    const cellArea = w.params.dx * w.params.dx;
    let out = 0;
    const { lo, hi } = this.region;

    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const fw = y * W1 + x;
        const net = w.qx[fw] - w.qx[fw + 1] + w.qy[i] - w.qy[i + W];
        const nd = w.water[i] + k * net;
        w.water[i] = nd > 0 ? nd : 0;
      }
    }
    // Tally boundary outflow.
    for (let y = 0; y < H; y++) {
      out += Math.max(0, -w.qx[y * W1]) + Math.max(0, w.qx[y * W1 + W]);
    }
    for (let x = 0; x < W; x++) {
      out += Math.max(0, -w.qy[x]) + Math.max(0, w.qy[H * W + x]);
    }
    this.outflow.water += out * k * cellArea;
  }

  private updateVelocities(): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const dry = w.params.dryDepth;
    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const h = w.surfaceDepth(i);
        if (h < dry) {
          w.vx[i] = 0;
          w.vy[i] = 0;
          continue;
        }
        const fw = y * W1 + x;
        const hv = h > VELOCITY_MIN_DEPTH ? h : VELOCITY_MIN_DEPTH;
        const u = (0.5 * (w.qx[fw] + w.qx[fw + 1])) / hv;
        const v = (0.5 * (w.qy[i] + w.qy[i + W])) / hv;
        // Thin films behind a large inherited discharge can produce spurious speeds; cap them.
        w.vx[i] = u > MAX_SPEED ? MAX_SPEED : u < -MAX_SPEED ? -MAX_SPEED : u;
        w.vy[i] = v > MAX_SPEED ? MAX_SPEED : v < -MAX_SPEED ? -MAX_SPEED : v;
      }
    }
  }
}
