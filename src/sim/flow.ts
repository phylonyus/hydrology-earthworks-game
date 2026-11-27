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
 * Each cell exchanges water with all 8 neighbours. Widths (fractions of a cell) follow the
 * isotropic 9-point Laplacian (axis 2/3, diagonal 1/6 per unit distance), normalised so a
 * straight channel along an axis conveys exactly as before. With axis faces alone, flow at
 * an angle to the grid can only move as a staircase of x and y steps; water leaving a point
 * (a leak through rock, an overflow) fans out into a wedge bounded by the grid axes, and
 * erosion carves its edges into straight axis-aligned banks.
 */
const RAW_AXIS = 2 / 3;
const RAW_DIAG = Math.SQRT2 / 6;
/** Axis-aligned conveyance with the raw widths, under Manning friction (q ∝ √slope). */
const RAW_CONVEYANCE = RAW_AXIS + 2 * RAW_DIAG * 2 ** -0.25;
/** Width of an interior axis face, as a fraction of the cell size. Domain-edge faces are full width. */
export const AXIS_WIDTH = RAW_AXIS / RAW_CONVEYANCE;
/** Width of a diagonal connection, as a fraction of the cell size. */
export const DIAG_WIDTH = RAW_DIAG / RAW_CONVEYANCE;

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
  private edgeGrade: Float32Array = new Float32Array(0);
  private edgeSill: Float32Array = new Float32Array(0);
  private readonly bed: Float32Array;
  private readonly rockTop: Float32Array;
  private readonly sedDelta: Float32Array;
  private readonly soluteDelta: Float32Array;
  private readonly qxPrev: Float32Array;
  private readonly qyPrev: Float32Array;
  private readonly qsePrev: Float32Array;
  private readonly qswPrev: Float32Array;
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
    this.soluteDelta = new Float32Array(n);
    this.qxPrev = new Float32Array(world.qx.length);
    this.qyPrev = new Float32Array(world.qy.length);
    this.qsePrev = new Float32Array(world.qse.length);
    this.qswPrev = new Float32Array(world.qsw.length);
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
    const { lo, hi } = this.region;
    let hMax = 0;
    for (let y = 0; y < w.height; y++) {
      for (let i = y * w.width + lo[y], end = y * w.width + hi[y]; i <= end; i++) {
        let h = w.waterLevel(i) - w.soilTop(i);
        // Only the part of the column inside the rock voids responds 1/porosity faster.
        if (w.rock[i] > 0) h += Math.min(h, w.rock[i]) * (1 / w.porosity(i) - 1);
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
    w.qse.fill(0);
    w.qsw.fill(0);
    w.vx.fill(0);
    w.vy.fill(0);
  }

  step(dt: number): void {
    this.edgeGrade = this.world.edgeGrades();
    this.edgeSill = this.world.edgeSills();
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
   * Manning's n on a face: soil plus plant drag, blended with pore flow through rock
   * below the rock crest `rt` (-Infinity when there is no rock).
   */
  private faceManning(a: number, b: number, rt: number, etaMax: number, hf: number): number {
    const w = this.world;
    const p = w.params;
    const surface = p.manningSoil + 0.5 * (w.plantRoughness[a] + w.plantRoughness[b]);
    if (rt === -Infinity) return surface;
    const over = Math.min(1, Math.max(0, (etaMax - rt) / hf));
    // Silt in the voids chokes pore flow (Kozeny–Carman: permeability falls like open porosity cubed).
    const fill = Math.max(w.rockFillFraction(a), w.rockFillFraction(b));
    // Branches catch and slow pore flow far more than stones do.
    const wood = Math.max(w.woodShare[a], w.woodShare[b]);
    const open = p.manningRockPores + (p.manningWoodPores - p.manningRockPores) * wood;
    const pores = open / (1 - 0.95 * fill) ** 1.5;
    return pores + (surface - pores) * over;
  }

  /** Inertial update of the interior face between cells a (west/north) and b (east/south). */
  private faceFlux(q: number, qBar: number, a: number, b: number, dt: number): number {
    const w = this.world;
    if (qBar === 0 && w.water[a] === 0 && w.water[b] === 0) return 0; // dry and still: nothing to do
    const p = w.params;
    const ea = this.level[a];
    const eb = this.level[b];
    const etaMax = ea > eb ? ea : eb;
    const zMax = this.bed[a] > this.bed[b] ? this.bed[a] : this.bed[b];
    const hf = etaMax - zMax;
    if (hf <= MIN_FACE_DEPTH) return 0;
    const n = this.faceManning(a, b, Math.max(this.rockTop[a], this.rockTop[b]), etaMax, hf);
    return inertialFlux(q, qBar, hf, (eb - ea) / p.dx, n, dt, p.gravity);
  }

  /**
   * Inertial update of the diagonal connection from cell a to b, whose shared corner is
   * pinched between cells c1 and c2. Water passes the corner only over the lower of the two,
   * so a dam laid as a diagonal line of rocks doesn't leak between them.
   */
  private diagFlux(q: number, qBar: number, a: number, b: number, c1: number, c2: number, dt: number): number {
    const w = this.world;
    if (qBar === 0 && w.water[a] === 0 && w.water[b] === 0) return 0; // dry and still: nothing to do
    const p = w.params;
    const ea = this.level[a];
    const eb = this.level[b];
    const etaMax = ea > eb ? ea : eb;
    const zMax = Math.max(this.bed[a], this.bed[b], Math.min(this.bed[c1], this.bed[c2]));
    const hf = etaMax - zMax;
    if (hf <= MIN_FACE_DEPTH) return 0;
    // Rock in the corner: the lower of the two pinch cells' tops, where it stands above the soil.
    const top1 = Math.max(this.bed[c1], this.rockTop[c1]);
    const top2 = Math.max(this.bed[c2], this.rockTop[c2]);
    const cornerTop = top1 < top2 ? top1 : top2;
    const rt = Math.max(this.rockTop[a], this.rockTop[b], cornerTop > zMax ? cornerTop : -Infinity);
    const n = this.faceManning(a, b, rt, etaMax, hf);
    return inertialFlux(q, qBar, hf, (eb - ea) / (Math.SQRT2 * p.dx), n, dt, p.gravity);
  }

  /**
   * Open boundary face: the water runs on off the map at normal depth, down the grade the land
   * beyond keeps, over the lip of that land (World.edgeSills) or the edge cell's bed if higher.
   * A free outfall here would draw the edge cell down to a shallow race that scours to bedrock;
   * depth measured from a bed that scours away would let a hole at the edge feed itself.
   * `sign` = +1 if outward is +axis.
   */
  private boundaryFlux(q: number, i: number, sign: number, dt: number): number {
    const w = this.world;
    const p = w.params;
    // The water runs out over the bed or the lip beyond the edge, whichever stands higher.
    const sill = this.edgeSill[i];
    const hf = this.level[i] - (sill > this.bed[i] ? sill : this.bed[i]);
    if (hf <= MIN_FACE_DEPTH) return 0;
    const n =
      this.rockTop[i] === -Infinity
        ? p.manningSoil
        : p.manningRockPores + (p.manningWoodPores - p.manningRockPores) * w.woodShare[i];
    const slope = -this.edgeGrade[i] * sign; // water surface drops toward the outside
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
    this.updateDiagonalFluxes(dt);
  }

  /** Diagonal connections, where both ends and both pinch cells are in the region (all interior). */
  private updateDiagonalFluxes(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const qse = w.qse;
    const qsw = w.qsw;
    const pse = this.qsePrev;
    const psw = this.qswPrev;
    pse.set(qse);
    psw.set(qsw);
    const side = (1 - THETA) / 2;
    const { lo, hi } = this.region;
    for (let y = 0; y < H - 1; y++) {
      if (hi[y] < lo[y]) continue;
      const lo1 = lo[y + 1];
      const hi1 = hi[y + 1];
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        // South-east: to (x+1, y+1), pinched by (x+1, y) and (x, y+1).
        if (x + 1 <= hi[y] && x >= lo1 && x + 1 <= hi1) {
          const prev = y > 0 && x > 0 ? pse[i - W - 1] : 0;
          const next = y < H - 2 && x < W - 2 ? pse[i + W + 1] : 0;
          qse[i] = this.diagFlux(pse[i], THETA * pse[i] + side * (prev + next), i, i + W + 1, i + 1, i + W, dt);
        } else qse[i] = 0;
        // South-west: to (x-1, y+1), pinched by (x-1, y) and (x, y+1).
        if (x - 1 >= lo[y] && x - 1 >= lo1 && x <= hi1) {
          const prev = y > 0 && x < W - 1 ? psw[i - W + 1] : 0;
          const next = y < H - 2 && x > 1 ? psw[i + W - 1] : 0;
          qsw[i] = this.diagFlux(psw[i], THETA * psw[i] + side * (prev + next), i, i + W - 1, i - 1, i + W, dt);
        } else qsw[i] = 0;
      }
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
    const qse = w.qse;
    const qsw = w.qsw;
    const k = dt / w.params.dx;
    const A = AXIS_WIDTH;
    const D = DIAG_WIDTH;
    const { lo, hi } = this.region;

    for (let y = 0; y < H; y++) {
      const wy0 = y === 0 ? 1 : A;
      const wy1 = y === H - 1 ? 1 : A;
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const fw = y * W1 + x;
        // Outward discharge × width over all 8 connections.
        let out = 0;
        if (qx[fw] < 0) out -= qx[fw] * (x === 0 ? 1 : A);
        if (qx[fw + 1] > 0) out += qx[fw + 1] * (x === W - 1 ? 1 : A);
        if (qy[i] < 0) out -= qy[i] * wy0;
        if (qy[i + W] > 0) out += qy[i + W] * wy1;
        const nw = y > 0 && x > 0 ? i - W - 1 : -1;
        const ne = y > 0 && x < W - 1 ? i - W + 1 : -1;
        if (qse[i] > 0) out += qse[i] * D;
        if (qsw[i] > 0) out += qsw[i] * D;
        if (nw >= 0 && qse[nw] < 0) out -= qse[nw] * D;
        if (ne >= 0 && qsw[ne] < 0) out -= qsw[ne] * D;
        out *= k;
        const avail = w.water[i];
        if (out <= avail || out <= 0) continue;
        const s = avail / out;
        if (qx[fw] < 0) qx[fw] *= s;
        if (qx[fw + 1] > 0) qx[fw + 1] *= s;
        if (qy[i] < 0) qy[i] *= s;
        if (qy[i + W] > 0) qy[i + W] *= s;
        if (qse[i] > 0) qse[i] *= s;
        if (qsw[i] > 0) qsw[i] *= s;
        if (nw >= 0 && qse[nw] < 0) qse[nw] *= s;
        if (ne >= 0 && qsw[ne] < 0) qsw[ne] *= s;
      }
    }
  }

  /** Move suspended sediment and mineral water with the water leaving each donor cell (upwind, proportional). */
  private advectSediment(dt: number): void {
    const w = this.world;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const sed = w.sediment;
    const d = this.sedDelta;
    const sol = w.solute;
    const ds = this.soluteDelta;
    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) {
      if (hi[y] < lo[y]) continue;
      d.fill(0, (y * W + lo[y]) * G, (y * W + hi[y] + 1) * G);
      ds.fill(0, y * W + lo[y], y * W + hi[y] + 1);
    }
    const k = dt / w.params.dx;
    const cellArea = w.params.dx * w.params.dx;

    /** Move load along a connection carrying q·width (m²/s) from a to b (negative: b to a); -1 is outside. */
    const transfer = (q: number, a: number, b: number) => {
      const donor = q > 0 ? a : b;
      const recv = q > 0 ? b : a;
      if (donor < 0) return;
      const wd = w.water[donor];
      if (wd <= 0) return;
      const frac = (Math.abs(q) * k) / wd;
      const m = sol[donor] * frac;
      if (m !== 0) {
        ds[donor] -= m;
        if (recv >= 0) ds[recv] += m;
      }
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
        const width = x === 0 || x === W ? 1 : AXIS_WIDTH;
        transfer(q * width, x > 0 ? row + x - 1 : -1, x < W ? row + x : -1);
      }
    }
    for (let y = 0; y <= H; y++) {
      const r = Math.min(y, H - 1);
      const width = y === 0 || y === H ? 1 : AXIS_WIDTH;
      for (let x = lo[r]; x <= hi[r]; x++) {
        const q = w.qy[y * W + x];
        if (q === 0) continue;
        transfer(q * width, y > 0 ? (y - 1) * W + x : -1, y < H ? y * W + x : -1);
      }
    }
    // Diagonals are interior only and set only within the region.
    for (let y = 0; y < H - 1; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        if (w.qse[i] !== 0) transfer(w.qse[i] * DIAG_WIDTH, i, i + W + 1);
        if (w.qsw[i] !== 0) transfer(w.qsw[i] * DIAG_WIDTH, i, i + W - 1);
      }
    }
    for (let y = 0; y < H; y++) {
      for (let j = (y * W + lo[y]) * G, end = (y * W + hi[y] + 1) * G; j < end; j++) {
        const v = sed[j] + d[j];
        sed[j] = v > 0 ? v : 0;
      }
      for (let i = y * W + lo[y], end = y * W + hi[y] + 1; i < end; i++) {
        const v = sol[i] + ds[i];
        sol[i] = v > 0 ? v : 0;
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
        const wy0 = y === 0 ? 1 : AXIS_WIDTH;
        const wy1 = y === H - 1 ? 1 : AXIS_WIDTH;
        let net =
          (x === 0 ? 1 : AXIS_WIDTH) * w.qx[fw] -
          (x === W - 1 ? 1 : AXIS_WIDTH) * w.qx[fw + 1] +
          wy0 * w.qy[i] -
          wy1 * w.qy[i + W];
        let diag = -w.qse[i] - w.qsw[i];
        if (y > 0) {
          if (x > 0) diag += w.qse[i - W - 1];
          if (x < W - 1) diag += w.qsw[i - W + 1];
        }
        net += DIAG_WIDTH * diag;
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
        // Cell discharge vector: mean through opposite faces, axis plus both diagonal lines.
        const se = 0.5 * (w.qse[i] + (y > 0 && x > 0 ? w.qse[i - W - 1] : 0));
        const sw = 0.5 * (w.qsw[i] + (y > 0 && x < W - 1 ? w.qsw[i - W + 1] : 0));
        const u = (0.5 * AXIS_WIDTH * (w.qx[fw] + w.qx[fw + 1]) + DIAG_WIDTH * (se - sw)) / hv;
        const v = (0.5 * AXIS_WIDTH * (w.qy[i] + w.qy[i + W]) + DIAG_WIDTH * (se + sw)) / hv;
        // Thin films behind a large inherited discharge can produce spurious speeds; cap them.
        w.vx[i] = u > MAX_SPEED ? MAX_SPEED : u < -MAX_SPEED ? -MAX_SPEED : u;
        w.vy[i] = v > MAX_SPEED ? MAX_SPEED : v < -MAX_SPEED ? -MAX_SPEED : v;
      }
    }
  }
}
