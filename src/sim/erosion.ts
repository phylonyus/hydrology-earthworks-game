import type { ActiveRegion } from "./active";
import { AXIS_WIDTH, DIAG_WIDTH } from "./flow";
import { COBBLE, GRAIN_CLASSES, ORGANIC } from "./params";
import { INLET_RISE, NO_FLOOR, NO_SILL, type World } from "./world";

const G = GRAIN_CLASSES;
/** Rock thicker than this fully armors the soil below it. */
export const ARMOR_THICKNESS = 0.02;
/** Depth of bed the flow works on (m): the surface whose stones armour it. */
export const ACTIVE_DEPTH = 0.1;
/**
 * Cobble share of the bed surface at which the stones start to touch and shelter the finer soil
 * between them, and at which they lock into a full armour.
 */
export const ARMOR_START = 0.2;
export const ARMOR_FULL = 0.7;

/**
 * Old clay binds: a bed of consolidated clay past about a third clay starts to hold together
 * (its sand and silt locked in the clay), and by half it is a stiff clay that only a flood well
 * past its grains' own threshold, or a plunging jet, can pluck at. Loams and tills stay loose.
 */
export const COHESION_START = 0.35;
export const COHESION_FULL = 0.5;

/** How cohesive a bed is, with consolidated clay share `fc` (0..1). */
export function cohesion(fc: number): number {
  const u = Math.min(1, Math.max(0, (fc - COHESION_START) / (COHESION_FULL - COHESION_START)));
  return u * u * (3 - 2 * u);
}

/** How fully a bed surface with cobble share `fc` is armoured by its stones (0..1). */
export function armour(fc: number): number {
  const u = Math.min(1, Math.max(0, (fc - ARMOR_START) / (ARMOR_FULL - ARMOR_START)));
  return u * u * (3 - 2 * u);
}

/**
 * Critical shear (Pa) of a bed surface with class fractions f (over ACTIVE_DEPTH): that of its
 * finer soil, rising to the stones' own as they come to armour it. Loose stones scattered
 * through soil don't hold it; a pavement of them does.
 */
export function bedCriticalShear(f: ArrayLike<number>, tc: ArrayLike<number>): number {
  const fines = 1 - f[COBBLE];
  if (fines < 1e-6) return tc[COBBLE];
  let t = 0;
  for (let k = 0; k < G; k++) if (k !== COBBLE) t += f[k] * tc[k];
  t /= fines;
  return t + armour(f[COBBLE]) * (tc[COBBLE] - t);
}

/**
 * Turn cell i's rock and the sediment filling its voids into a soil layer of the same
 * thickness: cobbles in a matrix of whatever settled between them.
 */
export function buryRock(w: World, i: number, epoch: number): void {
  const r = w.rock[i];
  if (r <= 0) return;
  const o = i * G;
  const layer = new Float64Array(G);
  for (let k = 0; k < G; k++) layer[k] = w.rockFill[o + k];
  // Stones become cobbles; buried wood becomes organic matter.
  const share = w.woodShare[i];
  layer[COBBLE] += r * (1 - share) * (1 - w.params.rockPorosity);
  layer[ORGANIC] += r * share * (1 - w.params.woodPorosity);
  let solid = 0;
  for (let k = 0; k < G; k++) solid += layer[k];
  // Any voids still open close up as the pile settles under its cover.
  w.soil.pushLayer(i, solid, layer, epoch);
  w.rock[i] = 0;
  w.woodShare[i] = 0;
  for (let k = 0; k < G; k++) w.rockFill[o + k] = 0;
}

/**
 * Sediment settling on a rock pile fills its voids (the ground doesn't rise). Once they are
 * full the pile is buried: rock and fill become a cobbly soil layer of the same height, and
 * the rest settles on top as ordinary soil.
 */
export function fillRock(w: World, i: number, amounts: ArrayLike<number>, total: number, epoch: number): void {
  const o = i * G;
  const room = w.rock[i] * w.porosity(i) - w.rockFillTotal(i);
  const into = Math.min(1, Math.max(0, room) / total);
  for (let k = 0; k < G; k++) w.rockFill[o + k] += amounts[k] * into;
  if (into >= 1) return;
  buryRock(w, i, epoch);
  w.soil.deposit(i, amounts, epoch, 1 - into);
}

/**
 * Wear the lip of the land beyond each open edge (World.edgeSills) over `dt` seconds as the bed
 * of a channel carrying on off the map would change: scoured by the water running out over it
 * (shear from its speed there, against the lip's own material, the edge's bed as the map was
 * made), and built back by what that water carries settling out, as on any channel cell. Its
 * soil is off the map, so neither goes anywhere. It never drops below the edge's floor (World.edgeSillFloor), nor
 * builds above the edge cell's bed (the edge cell builds up first).
 */
export function erodeEdgeSills(w: World, dt: number, maxChange: number): void {
  const p = w.params;
  const sills = w.edgeSills();
  const W = w.width;
  const H = w.height;
  const W1 = W + 1;
  const rhoG = p.waterDensity * p.gravity;
  const n2 = p.manningSoil * p.manningSoil;
  const ws = p.settling;
  const wear = (i: number, q: number) => {
    const sill = sills[i];
    const top = w.soilTop(i);
    // Only a lip the water runs over: buried under the edge cell's own deposits, it's left be.
    if (sill === NO_SILL || q <= 0 || sill < top - 1e-4) return;
    const h = w.waterLevel(i) - sill;
    if (h < p.dryDepth || w.rock[i] > ARMOR_THICKNESS) return;
    const u = q / Math.max(h, 0.05);
    const tau = (rhoG * n2 * u * u) / Math.cbrt(h);
    const tauC = bedCriticalShear(w.edgeSillFrac.get(i)!, p.criticalShear);
    let change = -p.erodibility * Math.max(0, tau - tauC) * dt;
    // What the water over it carries settles out at its grains' speeds, less so the faster it runs.
    const water = w.water[i];
    if (water > p.dryDepth) {
      let dep = 0;
      for (let k = 0; k < G; k++) dep += (w.sediment[i * G + k] / water) * ws[k];
      change += (dep * dt) / (1 + tau / p.depositionShear);
    }
    change = Math.max(-maxChange, Math.min(maxChange, change));
    w.lowerEdgeSill(i, Math.min(Math.max(sill, top), Math.max(w.edgeSillFloor(i), sill + change)));
  };
  const o = w.openEdges;
  for (let x = 0; x < W; x++) {
    if (o.north) wear(x, -w.qy[x]);
    if (o.south) wear((H - 1) * W + x, w.qy[H * W + x]);
  }
  for (let y = 0; y < H; y++) {
    if (o.west) wear(y * W, -w.qx[y * W1]);
    if (o.east) wear(y * W + W - 1, w.qx[y * W1 + W]);
  }
}

/**
 * Bed erosion and size-selective deposition.
 *
 * Erosion removes bulk soil when bed shear exceeds the soil's critical shear (Partheniades-style),
 * plus a plunge-pool term at the foot of drops so headcuts migrate instead of smearing out.
 * Deposition is per grain class at its settling velocity, so sand drops quickly near structures
 * while silt and clay settle in slack water further away.
 */
export class ErosionSolver {
  private readonly removed = new Float64Array(G);
  private readonly settled = new Float64Array(G);
  private readonly surface = new Float64Array(G);

  constructor(
    private readonly world: World,
    private readonly region: ActiveRegion,
  ) {}

  /** Advance by `dt` seconds, standing for `substeps` flow substeps (scales the per-step change cap). */
  step(dt: number, epoch: number, substeps = 1): void {
    const w = this.world;
    const p = w.params;
    const W = w.width;
    const H = w.height;
    const W1 = W + 1;
    const soil = w.soil;
    const sed = w.sediment;
    const rhoG = p.waterDensity * p.gravity;
    const n2 = p.manningSoil * p.manningSoil;
    const tc = p.criticalShear;
    const minTauC = Math.min(...tc);
    const ws = p.settling;
    const maxChange = p.maxBedChangePerStep * substeps;
    const removed = this.removed;
    const settled = this.settled;
    w.updateInletFloors();
    erodeEdgeSills(w, dt, maxChange);

    const { lo, hi } = this.region;
    for (let y = 0; y < H; y++) {
      for (let x = lo[y]; x <= hi[y]; x++) {
        const i = y * W + x;
        const o = i * G;
        const water = w.water[i];
        const armored = w.rock[i] > ARMOR_THICKNESS;

        if (water < p.dryDepth) {
          // Water has gone: everything it carried settles out here.
          let load = 0;
          for (let k = 0; k < G; k++) load += sed[o + k];
          if (load > 0) {
            for (let k = 0; k < G; k++) settled[k] = sed[o + k];
            if (armored) fillRock(w, i, settled, load, epoch);
            else soil.deposit(i, settled, epoch);
            w.bedChange[i] += load;
            for (let k = 0; k < G; k++) sed[o + k] = 0;
          }
          continue;
        }
        // Deposition below works from what was suspended before this step's erosion.
        let load = 0;
        for (let k = 0; k < G; k++) {
          settled[k] = sed[o + k];
          load += settled[k];
        }

        // --- Bed shear and plunge-pool turbulence ---
        const h = w.surfaceDepth(i);
        let tau = 0;
        if (h >= p.dryDepth) {
          const u2 = w.vx[i] * w.vx[i] + w.vy[i] * w.vy[i];
          tau = (rhoG * n2 * u2) / Math.cbrt(h);
        }
        const plunge = this.plungePower(i, x, y, W, W1, H, rhoG);
        if (tau > w.peakShear[i]) w.peakShear[i] = tau;

        // --- Erosion ---
        let eroded = 0;
        // Below the weakest material's threshold, with no plunge, nothing can erode: skip the
        // per-class work (most of a rain sheet or a still pond).
        if (!armored && soil.count[i] > 0 && (tau > minTauC || plunge > 0)) {
          const f = this.surface;
          soil.surfaceFracs(i, ACTIVE_DEPTH, f);
          const bound = cohesion(soil.consolidatedClay(i, ACTIVE_DEPTH));
          const tauC = w.cover[i] * p.vegCohesion + bedCriticalShear(f, tc) + bound * p.clayCohesion;
          // An armour of stones, or a stiff clay, shrugs off plunge scour too.
          const plungeResist = (1 - 0.9 * armour(f[COBBLE])) * (1 - 0.8 * bound);
          let e = (p.erodibility * Math.max(0, tau - tauC) + p.plungeErodibility * plunge * plungeResist) * dt;
          if (e > maxChange) e = maxChange;
          const floor = w.scourFloor[i];
          if (floor > NO_FLOOR) e = Math.min(e, Math.max(0, w.ground(i) - floor));
          if (e > 0) {
            removed.fill(0);
            // Stones the flow can't shift stay behind as the soil around them washes out.
            eroded = tau > tc[COBBLE] ? soil.remove(i, e, removed) : soil.winnow(i, e, COBBLE, removed, epoch);
            for (let k = 0; k < G; k++) sed[o + k] += removed[k];
          }
        }

        // --- Deposition ---
        // Turbulence keeps grains suspended: deposition falls off with shear, and stops in active plunge pools.
        // Nor does it settle where the inlet pours in once that ground is up with the land just
        // past it: what the flood brings in is carried on (World.updateInletFloors).
        const floored = w.scourFloor[i] > NO_FLOOR && w.ground(i) >= w.scourFloor[i] + INLET_RISE;
        if (plunge > 0 || load === 0 || floored) {
          w.bedChange[i] -= eroded;
          continue;
        }
        // Plant stems calm the water near the bed and catch particles; rock voids strain them out.
        let trap = 1 + p.vegSedimentTrap * w.plantRoughness[i];
        if (armored) trap *= 1 + p.rockStraining + (p.woodStraining - p.rockStraining) * w.woodShare[i];
        const rate = ((dt / water) * trap) / (1 + tau / p.depositionShear);
        let dep = 0;
        for (let k = 0; k < G; k++) {
          const d = Math.min(settled[k], settled[k] * ws[k] * rate);
          settled[k] = d;
          dep += d;
        }
        if (dep > 0) {
          for (let k = 0; k < G; k++) sed[o + k] -= settled[k];
          if (armored) fillRock(w, i, settled, dep, epoch);
          else soil.deposit(i, settled, epoch);
        }
        w.bedChange[i] += dep - eroded;
      }
    }
  }



  /**
   * Stream power (W/m²) of water plunging into cell i over a step from any neighbour.
   * Uses the water-surface fall height, cushioned by the pool depth, so scour reaches an
   * equilibrium pool depth instead of drilling down without limit.
   */
  private plungePower(i: number, x: number, y: number, W: number, W1: number, H: number, rhoG: number): number {
    const w = this.world;
    const fw = y * W1 + x;
    let axis = 0;
    // Inflow from west (qx[fw] > 0), east (qx[fw+1] < 0), north (qy[i] > 0), south (qy[i+W] < 0).
    if (x > 0 && w.qx[fw] > 0) axis += this.fallPower(i, i - 1, w.qx[fw]);
    if (x < W - 1 && w.qx[fw + 1] < 0) axis += this.fallPower(i, i + 1, -w.qx[fw + 1]);
    if (y > 0 && w.qy[i] > 0) axis += this.fallPower(i, i - W, w.qy[i]);
    if (y < H - 1 && w.qy[i + W] < 0) axis += this.fallPower(i, i + W, -w.qy[i + W]);
    // ... and over the corners: from the north-west, north-east, south-west and south-east.
    let diag = 0;
    if (y > 0 && x > 0 && w.qse[i - W - 1] > 0) diag += this.fallPower(i, i - W - 1, w.qse[i - W - 1]);
    if (y > 0 && x < W - 1 && w.qsw[i - W + 1] > 0) diag += this.fallPower(i, i - W + 1, w.qsw[i - W + 1]);
    if (y < H - 1 && x > 0 && w.qsw[i] < 0) diag += this.fallPower(i, i + W - 1, -w.qsw[i]);
    if (y < H - 1 && x < W - 1 && w.qse[i] < 0) diag += this.fallPower(i, i + W + 1, -w.qse[i]);
    return (rhoG * (AXIS_WIDTH * axis + DIAG_WIDTH * diag)) / w.params.dx;
  }

  /** q·fall for unit discharge q entering pool cell i from upstream cell j, 0 if not a step. */
  private fallPower(i: number, j: number, q: number): number {
    const w = this.world;
    if (w.ground(j) - w.ground(i) < w.params.plungeMinDrop) return 0;
    const fall = w.waterLevel(j) - w.waterLevel(i);
    if (fall <= 0) return 0;
    const cushion = 1 / (1 + w.surfaceDepth(i) / fall);
    return q * fall * cushion;
  }
}
