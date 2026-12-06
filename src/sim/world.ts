import { GRAIN_CLASSES, ORGANIC, type SimParams } from "./params";
import { SoilLayers } from "./soil";

/** Which domain edges let water and sediment leave. */
export interface OpenEdges {
  north: boolean; // y = 0
  south: boolean; // y = H - 1
  west: boolean; // x = 0
  east: boolean; // x = W - 1
}

export interface WaterSource {
  x: number;
  y: number;
  /** Base discharge (m³/s). */
  rate: number;
  /** The map's upstream inlet: storm surges enter here on top of the base rate. */
  inlet?: boolean;
  /** Fraction of the storm surge this inlet cell takes (inlets spread across a channel). */
  share?: number;
}

/** Bounds on the grade water leaving the map runs on at (m/m). */
export const MIN_EDGE_GRADE = 0.002;
export const MAX_EDGE_GRADE = 0.05;
/** Distance (m) beyond the map edge to the fixed base level the land there falls to. */
export const OFFMAP_REACH = 64;
/** Grade of the land beyond an edge once its lip has worn right down to that base level. */
export const FLAT_EDGE_GRADE = 0.0002;
/**
 * Clay share (0..1) of a layer laid down before the game began that holds an outlet's lip: where
 * erosion's `cohesion` is half-bound, a stiff clay, not a clayey till or loam.
 */
export const OLD_CLAY = 0.425;
/** World.edgeSills off the open edges. */
export const NO_SILL = -1e30;
/** World.scourFloor where the bed may scour freely. */
export const NO_FLOOR = -1e30;
/** Rows below an inlet, and cells either side of it, where the inflow can't scour a pit (World.updateInletFloors). */
export const INLET_ENTRY = 2;
export const INLET_MARGIN = 2;
/** How far above that ground (m) the inlet's entry can build while the water runs. */
export const INLET_RISE = 0.1;

/** The range of row-1 positions an inlet's centre may move across, and its half width (cells). */
export interface InletDrift {
  lo: number;
  hi: number;
  halfWidth: number;
}

/**
 * All per-cell simulation state. Plain typed arrays, row-major (i = y * width + x).
 * Elevations are absolute (m). Ground surface = bedrock + soil + rock.
 */
export class World {
  readonly width: number;
  readonly height: number;
  readonly cells: number;
  readonly params: SimParams;

  readonly bedrock: Float32Array;
  readonly soil: SoilLayers;
  /** Loose rock (armor) thickness on top of soil (m). */
  readonly rock: Float32Array;
  /**
   * Sediment that has settled into the rock's voids, per class (m of solid thickness), index
   * i * GRAIN_CLASSES + k. At most rock × porosity; when the voids are full the pile is buried.
   */
  readonly rockFill: Float32Array;
  /**
   * Fraction of the loose layer (`rock`) that is woody debris rather than stone, by volume.
   * Logs and branches mix freely with rock (a beaver dam analog with a rock toe); the layer's
   * porosity, roughness, straining and repose blend between the two materials.
   */
  readonly woodShare: Float32Array;

  /** Water volume per unit area (m). Inside rock this is pore water, not free depth. */
  readonly water: Float32Array;
  /** Unit discharge (m²/s) on x-faces: index y * (W + 1) + x is the face on the west side of cell x. */
  readonly qx: Float32Array;
  /** Unit discharge (m²/s) on y-faces: index y * W + x is the face on the north side of cell (x, y). */
  readonly qy: Float32Array;
  /**
   * Unit discharge (m²/s) on the diagonal connections: index i is from cell i = (x, y) to
   * (x + 1, y + 1) for qse, and to (x − 1, y + 1) for qsw. Positive flows away from cell i.
   */
  readonly qse: Float32Array;
  readonly qsw: Float32Array;
  /** Cell-centred velocity (m/s), derived each step. */
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** Suspended sediment per class as solid thickness equivalent (m), index i * GRAIN_CLASSES + k. */
  readonly sediment: Float32Array;
  /**
   * Mineral water in the surface water (m): the part of `water` that came from a creek, a
   * spring or groundwater out of mineral ground, not rain. Carried with the water like a load
   * of its own; the share (`mineralShare`) is what feeds plants, making a fen of a flooded bog.
   */
  readonly solute: Float32Array;
  /** Vadose soil moisture (m of water). */
  readonly moisture: Float32Array;
  /** Share of the root-zone water that is mineral (0..1): what roots take their nutrients from. */
  readonly soilMineral: Float32Array;
  /**
   * How much water picks up minerals soaking into each cell (0..1): 1 in mineral soil, falling
   * toward 0 through deep peat. The vegetation keeps it as it reads the peat.
   */
  readonly soakMineral: Float32Array;
  /** Cumulative bed elevation change since last reset (m), for the erosion overlay. */
  readonly bedChange: Float32Array;
  /** Vegetation cover fraction (0..1), derived from biomass; drives cohesion and infiltration. */
  readonly cover: Float32Array;
  /** Manning's n that plants add to the ground's (stems, trunks, thickets), derived from biomass. */
  readonly plantRoughness: Float32Array;
  /** Water that percolated below the root zone since the groundwater last collected it (m). */
  readonly recharge: Float32Array;
  /** Water drawn from the water table by deep roots since the groundwater last collected it (m). */
  readonly gwUptake: Float32Array;
  /** Peak bed shear stress (Pa) since vegetation last looked, so short floods still scour plants. */
  readonly peakShear: Float32Array;
  /**
   * Groundwater that has seeped out but not yet reached the surface (m), and the rate it comes up
   * at (m/s). On the wet clock the slow processes run every ten minutes; their seepage is let out
   * steadily over the next ten, not dumped in one go.
   */
  readonly seepLeft: Float32Array;
  readonly seepRate: Float32Array;
  /** Mineral share of the seepage waiting to come up (that of the groundwater it came from). */
  readonly seepShare: Float32Array;

  openEdges: OpenEdges = { north: false, south: true, west: false, east: false };
  /**
   * Fall of the land beyond each open edge cell (m/m), where water leaving the map runs on at
   * normal depth. Fixed from the terrain the first time it's asked for: the off-map base level
   * doesn't move when the player digs at the edge. See {@link edgeGrades}.
   */
  private edgeGrade: Float32Array | null = null;
  /** See {@link edgeSills}. */
  private edgeSill: Float32Array | null = null;
  /** The grades and lips as the map was made (see {@link lowerEdgeSill}). */
  private edgeGrade0: Float32Array | null = null;
  private edgeSill0: Float32Array | null = null;
  /**
   * How far (m) an open edge's lip may wear below where it started, at most. A map whose creek
   * runs on off it as a stable reach (the salmon creek's, outside the project) sets 0: the creek
   * downstream holds the level the water leaves at, as a real one would over a few years.
   */
  edgeWear = Infinity;
  /** How low each lip can wear (see {@link edgeSillFloor}). */
  private edgeFloor: Float32Array | null = null;
  /** Grain-class fractions of each lip's surface (the edge's bed as the map was made). */
  readonly edgeSillFrac = new Map<number, Float64Array>();
  /**
   * Lowest the bed may scour to (m), at the inlet cells and the strip of ground behind them to
   * the map edge; NO_FLOOR elsewhere. See {@link updateInletFloors}.
   */
  readonly scourFloor: Float32Array;
  /** For those cells, 1 + the index of the cell just downstream of the inlet whose ground sets it (0 elsewhere). */
  readonly scourRef: Float32Array;
  private floored: number[] = [];
  sources: WaterSource[] = [];
  /** Where the inlet may wander between storms (a desert wash's flood finds the lowest way in); null keeps it put. */
  inletDrift: InletDrift | null = null;
  /** Rainfall intensity (m/s). */
  rainRate = 0;
  /** Storm surge discharge added at inlet sources (m³/s). */
  surge = 0;
  /** Potential evapotranspiration (m/s), set by the climate for the season. */
  pet = 0;

  constructor(width: number, height: number, params: SimParams) {
    this.width = width;
    this.height = height;
    this.params = params;
    const n = width * height;
    this.cells = n;
    this.bedrock = new Float32Array(n);
    this.soil = new SoilLayers(n, params.maxLayers);
    this.rock = new Float32Array(n);
    this.rockFill = new Float32Array(n * GRAIN_CLASSES);
    this.woodShare = new Float32Array(n);
    this.water = new Float32Array(n);
    this.qx = new Float32Array((width + 1) * height);
    this.qy = new Float32Array(width * (height + 1));
    this.qse = new Float32Array(width * height);
    this.qsw = new Float32Array(width * height);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.sediment = new Float32Array(n * GRAIN_CLASSES);
    this.scourFloor = new Float32Array(n).fill(NO_FLOOR);
    this.scourRef = new Float32Array(n);
    this.solute = new Float32Array(n);
    this.moisture = new Float32Array(n);
    this.soilMineral = new Float32Array(n).fill(1);
    this.soakMineral = new Float32Array(n).fill(1);
    this.bedChange = new Float32Array(n);
    this.cover = new Float32Array(n);
    this.plantRoughness = new Float32Array(n);
    this.recharge = new Float32Array(n);
    this.gwUptake = new Float32Array(n);
    this.peakShear = new Float32Array(n);
    this.seepLeft = new Float32Array(n);
    this.seepRate = new Float32Array(n);
    this.seepShare = new Float32Array(n);
  }

  /** Sediment of class k the inlet surge carries now, as a volume fraction of the surge (a rating curve). */
  surgeLoad(k: number): number {
    const p = this.params;
    return this.surge > 0 ? p.surgeSediment[k] * Math.sqrt(this.surge / p.surgeRef) : 0;
  }

  /** Mineral share of cell i's surface water (0..1; 0 where it's dry). */
  mineralShare(i: number): number {
    const d = this.water[i];
    return d > 1e-9 ? Math.min(1, this.solute[i] / d) : 0;
  }

  /** Add `amount` (m) of water of mineral share `share` to cell i's surface. */
  addWater(i: number, amount: number, share: number): void {
    this.water[i] += amount;
    this.solute[i] += amount * share;
  }

  /**
   * Root-zone water gains `amount` (m) of water of mineral share `share`: as mineral as it was, or
   * as the soil makes it, whichever is more (passing through the same peat again adds nothing).
   */
  soakSoil(i: number, amount: number, share: number): void {
    if (amount <= 0) return;
    const m = this.moisture[i];
    const into = Math.max(share, this.soakMineral[i]);
    this.soilMineral[i] = (this.soilMineral[i] * m + into * amount) / (m + amount);
    this.moisture[i] = m + amount;
  }

  /** Keep each cell's mineral water within its water (other processes take water, not solute). */
  tidySolute(): void {
    for (let i = 0; i < this.cells; i++) {
      const d = this.water[i];
      if (this.solute[i] > d) this.solute[i] = d > 0 ? d : 0;
    }
  }

  index(x: number, y: number): number {
    return y * this.width + x;
  }

  /** Top of soil (the erodible bed under any rock). */
  soilTop(i: number): number {
    return this.bedrock[i] + this.soil.total[i];
  }

  /** Solid ground surface including rock. */
  /**
   * Per cell, the grade the land keeps beyond the map edge (0 off the edges). The local outward
   * fall of the ground, smoothed along the edge, but never less than the map's overall fall
   * toward that edge (far side to this one): off the map the valley carries on, even past a
   * ridge at its rim.
   */
  edgeGrades(): Float32Array {
    if (this.edgeGrade) return this.edgeGrade;
    const g = new Float32Array(this.cells);
    const W = this.width;
    const H = this.height;
    const dx = this.params.dx;
    const SMOOTH = 2;
    const side = (len: number, span: number, at: (s: number, d: number) => number) => {
      // Overall fall toward the edge: the far side's mean ground against this edge's.
      let far = 0;
      let edge = 0;
      for (let s = 0; s < len; s++) {
        far += this.ground(at(s, span - 1));
        edge += this.ground(at(s, 0));
      }
      const regional = (far - edge) / len / ((span - 1) * dx);
      for (let s = 0; s < len; s++) {
        let fall = 0;
        let n = 0;
        for (let t = Math.max(0, s - SMOOTH); t <= Math.min(len - 1, s + SMOOTH); t++, n++) {
          fall += (this.ground(at(t, 2)) - this.ground(at(t, 0))) / (2 * dx);
        }
        const grade = Math.min(MAX_EDGE_GRADE, Math.max(MIN_EDGE_GRADE, fall / n, regional));
        const i = at(s, 0);
        g[i] = Math.max(g[i], grade);
      }
    };
    const o = this.openEdges;
    if (o.north) side(W, H, (s, d) => d * W + s);
    if (o.south) side(W, H, (s, d) => (H - 1 - d) * W + s);
    if (o.west) side(H, W, (s, d) => s * W + d);
    if (o.east) side(H, W, (s, d) => s * W + W - 1 - d);
    this.edgeGrade = g;
    // The lip the water leaves over: the bed as the map was made (NO_SILL off the open edges).
    // and what it's made of: the edge's surface as the map was made (its bed material carries on).
    const sill = new Float32Array(this.cells).fill(NO_SILL);
    const floor = new Float32Array(this.cells).fill(-Infinity);
    for (let i = 0; i < this.cells; i++) {
      if (g[i] <= 0) continue;
      sill[i] = this.soilTop(i);
      floor[i] = Math.max(this.bedrock[i], sill[i] - this.soil.depthToOldClay(i, OLD_CLAY));
      const f = new Float64Array(GRAIN_CLASSES);
      this.soil.surfaceFracs(i, 0.1, f);
      this.edgeSillFrac.set(i, f);
    }
    this.edgeSill = sill;
    this.edgeGrade0 = g.slice();
    this.edgeSill0 = sill.slice();
    this.edgeFloor = floor;
    return g;
  }

  /**
   * Move cell i's lip to `sill`. The land beyond keeps a fixed base level OFFMAP_REACH beyond
   * the edge, so as its lip wears down its grade flattens: an outlet can lower itself only so
   * far (the edge grade × OFFMAP_REACH) before the water off the map no longer runs fast enough
   * to cut it. Built back up, it steepens again.
   */
  lowerEdgeSill(i: number, sill: number): void {
    this.edgeGrades();
    this.edgeSill![i] = sill;
    const drop = this.edgeSill0![i] - sill;
    this.edgeGrade![i] = Math.max(FLAT_EDGE_GRADE, this.edgeGrade0![i] - drop / OFFMAP_REACH);
  }

  /**
   * The lowest open edge cell i's lip can wear: bedrock, or the old clay under the edge as the map
   * was made, whichever is higher. The channel off the map runs on the same clay, and holds there
   * as a creek on hardpan does; without it, an outlet over soft ground would cut on down and
   * send a headcut up the map. A map can hold it closer to where it started (edgeWear).
   */
  edgeSillFloor(i: number): number {
    this.edgeGrades();
    return Math.max(this.edgeFloor![i], this.edgeSill0![i] - this.edgeWear);
  }

  /**
   * Per open edge cell, the top of the ground just beyond the map edge (m) that the water leaves
   * over; NO_SILL elsewhere. It starts at the edge's bed and wears down only as a channel at the
   * edge grade would (erodeEdgeSills), so a hole scoured at the edge fills as a pool behind it
   * instead of drilling on to bedrock, while a new outlet still cuts itself down over time.
   */
  edgeSills(): Float32Array {
    this.edgeGrades();
    return this.edgeSill!;
  }

  /**
   * The inlet stands for a channel coming in from off the map, in step with the bed below it.
   * Where it pours in (its cells, a margin either side, from the map edge to INLET_ENTRY rows
   * below it) the bed scours no deeper than the ground just past that entry: the inflow never
   * drills a pit for itself while the land around builds up. Nor does it build more than
   * INLET_RISE above that ground while the water runs (the erosion solver carries the load on),
   * so it rises with the fan below it instead of choking on its own sand. An incision cutting
   * up the valley still lowers it.
   */
  updateInletFloors(): void {
    for (const i of this.floored) {
      this.scourFloor[i] = NO_FLOOR;
      this.scourRef[i] = 0;
    }
    this.floored = [];
    const W = this.width;
    for (const s of this.sources) {
      if (!s.inlet) continue;
      const below = s.y + INLET_ENTRY + 1;
      if (below >= this.height) continue;
      for (let x = Math.max(0, s.x - INLET_MARGIN); x <= Math.min(W - 1, s.x + INLET_MARGIN); x++) {
        // The floor is the ground just past the entry (with its neighbours across, as on the GPU).
        const r = below * W + x;
        let sum = this.ground(r);
        let n = 1;
        if (x > 0) (sum += this.ground(r - 1)), n++;
        if (x < W - 1) (sum += this.ground(r + 1)), n++;
        for (let y = 0; y < below; y++) {
          const i = y * W + x;
          if (this.scourRef[i] !== 0) continue; // already floored from a neighbouring inlet cell
          this.scourFloor[i] = sum / n;
          this.scourRef[i] = 1 + r;
          this.floored.push(i);
        }
      }
    }
  }

  ground(i: number): number {
    return this.bedrock[i] + this.soil.total[i] + this.rock[i];
  }

  /**
   * Free water surface elevation. Water inside rock fills the voids first,
   * so a given volume stands 1/porosity higher there.
   */
  waterLevel(i: number): number {
    const base = this.bedrock[i] + this.soil.total[i];
    const r = this.rock[i];
    const d = this.water[i];
    if (r <= 0) return base + d;
    const phi = this.porosity(i);
    const poreCap = r * phi;
    if (d <= poreCap) return base + d / phi;
    return base + r + (d - poreCap);
  }

  /** Void fraction of cell i's loose layer: stone and woody debris blended by share. */
  porosity(i: number): number {
    const p = this.params;
    return p.rockPorosity + (p.woodPorosity - p.rockPorosity) * this.woodShare[i];
  }

  /** Free water depth above ground (0 when water is only in rock voids). */
  surfaceDepth(i: number): number {
    const r = this.rock[i];
    if (r <= 0) return this.water[i];
    return Math.max(0, this.water[i] - r * this.porosity(i));
  }

  totalWater(): number {
    let s = 0;
    for (let i = 0; i < this.cells; i++) s += this.water[i] + this.seepLeft[i];
    return s * this.params.dx * this.params.dx;
  }

  /** Plant-available water the root zone holds when full (m): more where the topsoil has humus. */
  moistureCapacityAt(i: number): number {
    const p = this.params;
    return p.moistureCapacity * (1 + p.organicWaterHolding * this.soil.topsoilFrac(i, ORGANIC));
  }

  /** Suspended load of all classes at cell i (m of solid thickness). */
  suspendedLoad(i: number): number {
    let s = 0;
    for (let k = 0; k < GRAIN_CLASSES; k++) s += this.sediment[i * GRAIN_CLASSES + k];
    return s;
  }

  /** Sediment held in cell i's rock voids (m of solid thickness). */
  rockFillTotal(i: number): number {
    let s = 0;
    for (let k = 0; k < GRAIN_CLASSES; k++) s += this.rockFill[i * GRAIN_CLASSES + k];
    return s;
  }

  /** How full cell i's rock voids are with sediment (0..1; 0 without rock). */
  rockFillFraction(i: number): number {
    const cap = this.rock[i] * this.porosity(i);
    return cap > 0 ? Math.min(1, this.rockFillTotal(i) / cap) : 0;
  }

  /** Total solid volume: soil, suspended sediment and sediment in rock voids (rock itself excluded). */
  totalSediment(): number {
    let s = 0;
    for (let i = 0; i < this.cells; i++) s += this.soil.total[i];
    for (let j = 0; j < this.sediment.length; j++) s += this.sediment[j];
    for (let j = 0; j < this.rockFill.length; j++) s += this.rockFill[j];
    return s * this.params.dx * this.params.dx;
  }
}
