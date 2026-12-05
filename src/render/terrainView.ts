import * as THREE from "three";
import { HABITAT, type SalmonSurvey } from "../sim/salmon";
import { ARMOR_THICKNESS } from "../sim/erosion";
import { RECHARGE_MEMORY } from "../sim/groundwater";
import { GRAIN_CLASSES, ORGANIC } from "../sim/params";
import { VISIBLE_DEPTH } from "../sim/soil";
import type { World } from "../sim/world";
import { bsplineGlsl, displaceByHeightfield, HeightTexture, makeGridGeometry } from "./heightfieldGeometry";
import type { Simulation } from "../sim/simulation";
import { BOG_SHRUB, CATTAIL, CONIFER, GRASS, LATE_TREE, MOSS, PLANT_TYPES, SEDGE, SHRUB, TREE, WILLOW } from "../sim/vegetation";
import {
  divergingColor,
  GRASS_GREEN,
  CURED_GRASS,
  GRASS_STRAW,
  BOG_SHRUB_LEAF,
  LITTER,
  PLANT_COLORS,
  SPHAGNUM,
  SEDGE_GREEN,
  ROCK_COLOR,
  WOOD_DEBRIS_COLOR,
  FRESH_MUD_COLOR,
  type RGB,
  vividColor,
  soilColor,
  VEG_DRY,
} from "./palette";

/** Contour spacing (m): minor lines, and every fourth one drawn heavier. */
const CONTOUR_MINOR = 0.25;
const CONTOUR_MAJOR = 1;

/**
 * Fragment shader patch: B-spline colour lookup, world-space procedural mottling on the
 * albedo so ground stays crisp up close where the 1 m colour texture alone would look smeared,
 * and optional contour lines (`uContours`) for levelling earthworks.
 */
function addSurfaceDetail(shader: THREE.WebGLProgramParametersWithUniforms, contours: { value: number }): void {
  shader.uniforms.uContours = contours;
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vDetailPos;")
    .replace(
      "#include <worldpos_vertex>",
      "#include <worldpos_vertex>\nvDetailPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    );
  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
      ${bsplineGlsl}
      uniform float uContours;
      varying vec3 vDetailPos;
      // 1 on a contour line every 'spacing' metres of height, anti-aliased to about a pixel.
      float contourLine(float height, float spacing, float width) {
        float d = abs(fract(height / spacing + 0.5) - 0.5) * spacing;
        float fw = fwidth(height);
        return 1.0 - smoothstep(width * fw, (width + 1.0) * fw, d);
      }
      float dHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float dNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(dHash(i), dHash(i + vec2(1, 0)), u.x), mix(dHash(i + vec2(0, 1)), dHash(i + vec2(1, 1)), u.x), u.y);
      }`,
    )
    .replace(
      "#include <map_fragment>",
      // B-spline instead of linear lookup, so per-cell colours don't read as a grid of squares.
      `diffuseColor *= bsplineSample(map, vMapUv);
      vec2 dp = vDetailPos.xz;
      float detail = dNoise(dp * 2.3) * 0.5 + dNoise(dp * 7.1) * 0.3 + dNoise(dp * 0.6) * 0.2;
      diffuseColor.rgb *= 0.86 + 0.28 * detail;
      if (uContours > 0.5) {
        float h = vDetailPos.y;
        // Minor lines fade out where they would crowd closer than a few pixels.
        float crowd = 1.0 - smoothstep(${(CONTOUR_MINOR / 6).toFixed(4)}, ${(CONTOUR_MINOR / 3).toFixed(4)}, fwidth(h));
        float line = max(contourLine(h, ${CONTOUR_MAJOR.toFixed(1)}, 0.9) * 0.8, contourLine(h, ${CONTOUR_MINOR.toFixed(2)}, 0.4) * 0.45 * crowd);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.08, 0.06), line);
      }`,
    );
}

/** Blend `c` toward (r, g, b) by t. */
function mix(c: RGB, r: number, g: number, b: number, t: number): void {
  c[0] += (r - c[0]) * t;
  c[1] += (g - c[1]) * t;
  c[2] += (b - c[2]) * t;
}

export type Overlay =
  | "none"
  | "erosion"
  | "depth"
  | "speed"
  | "moisture"
  | "sediment"
  | "recharge"
  | "watertable"
  | "cover"
  | "plants"
  | "peat"
  | "humus"
  | "fish"
  | "spawning";

/** The fish route overlay: where fish get to, where they're stopped, and the pools they reach. */
export const FISH_COLORS: Record<"path" | "stopped" | "pool", RGB> = {
  path: [0.15, 0.8, 0.75],
  stopped: [0.92, 0.18, 0.12],
  pool: [0.32, 0.14, 0.7],
};

/**
 * The spawning gravel overlay, by survey HABITAT code: the bed, and each near miss in its own
 * vivid colour, none of them an earth tone, so none is lost against the ground.
 */
export const SPAWN_COLORS: Partial<Record<number, RGB>> = {
  [HABITAT.SPAWN]: [1, 0.85, 0.1],
  [HABITAT.SHALLOW]: [0.6, 0.95, 1],
  [HABITAT.SLOW]: [0.15, 0.35, 1],
  [HABITAT.FAST]: [1, 0.2, 0.8],
  [HABITAT.FINE]: [1, 0.4, 0.05],
  [HABITAT.BOULDERS]: [1, 1, 1],
};

/** The project area's outline while it's highlighted: bright gold. */
const HIGHLIGHT_EDGE: RGB = [1, 0.84, 0.25];

/** Strength of the overlay tint over the natural colours. */
const OVERLAY_MIX = 0.82;

/**
 * Terrain surface: GPU-displaced smooth heightfield, coloured per pixel from a texture of exposed
 * soil texture, wetness, plant cover, rock, and the active overlay.
 */
export class TerrainView {
  readonly mesh: THREE.Mesh;
  /** Ground heights as rendered; other views use this to sit on the same smoothed surface. */
  readonly heights: HeightTexture;
  overlay: Overlay = "none";
  /** Cells of the project area to pick out (the rest dimmed, its border drawn), or null. */
  highlight: Uint8Array | null = null;
  /** The latest salmon survey (Metrics.salmon), for the salmon overlay. */
  salmon: SalmonSurvey | null = null;

  /** Draw contour lines (every 25 cm, heavier every metre) on top of everything else. */
  get contours(): boolean {
    return this.contourUniform.value > 0.5;
  }
  set contours(on: boolean) {
    this.contourUniform.value = on ? 1 : 0;
  }
  private readonly colorData: Uint8Array;
  private readonly colorTex: THREE.DataTexture;
  private readonly tmp: RGB = [0, 0, 0];
  private readonly tmp2: RGB = [0, 0, 0];
  private readonly contourUniform = { value: 0 };
  private readonly fillFrac = new Float64Array(GRAIN_CLASSES);
  private readonly surfaceFrac = new Float64Array(GRAIN_CLASSES);

  constructor(
    private readonly world: World,
    private readonly sim: Simulation,
  ) {
    const { width, height, params } = world;
    this.heights = new HeightTexture(width, height, params.dx);
    this.colorData = new Uint8Array(world.cells * 4);
    this.colorTex = new THREE.DataTexture(this.colorData, width, height, THREE.RGBAFormat);
    this.colorTex.colorSpace = THREE.SRGBColorSpace;
    this.colorTex.magFilter = THREE.LinearFilter;
    this.colorTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.colorTex.generateMipmaps = true;

    const material = new THREE.MeshStandardMaterial({ map: this.colorTex, roughness: 0.95, metalness: 0 });
    displaceByHeightfield(material, this.heights, (shader) => addSurfaceDetail(shader, this.contourUniform));
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    displaceByHeightfield(depth, this.heights);

    this.mesh = new THREE.Mesh(makeGridGeometry(width, height, params.dx), material);
    this.mesh.customDepthMaterial = depth;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
  }

  update(): void {
    const w = this.world;
    this.heights.update((i) => w.ground(i));
    this.updateColors();
  }

  /** Cell i of area `a` touches a cell outside it (or the map's edge). */
  private onBorder(a: Uint8Array, i: number): boolean {
    const W = this.world.width;
    const x = i % W;
    const y = (i - x) / W;
    if (x === 0 || y === 0 || x === W - 1 || y === this.world.height - 1) return true;
    return !a[i - 1] || !a[i + 1] || !a[i - W] || !a[i + W];
  }

  /** Rendered ground height at the centre of cell i, as of the last update. */
  readonly heightAt = (i: number): number => this.heights.data[i];

  private updateColors(): void {
    const w = this.world;
    const c = this.colorData;
    const base = this.tmp;
    const over = this.tmp2;
    const moistCap = w.params.moistureCapacity;
    const dry = w.params.dryDepth;
    const soil = w.soil;
    const G = GRAIN_CLASSES;
    const veg = this.sim.vegetation;
    const beavers = this.sim.beavers;
    const now = this.sim.time;
    const grassMax = PLANT_TYPES[GRASS].maxBiomass;
    const occ = (k: number, i: number) => veg.biomass[k][i] / PLANT_TYPES[k].maxBiomass;

    for (let i = 0; i < w.cells; i++) {
      if (soil.count[i] > 0) {
        soil.surfaceFracs(i, VISIBLE_DEPTH, this.surfaceFrac);
        soilColor(this.surfaceFrac, 0, base);
      } else base[0] = base[1] = base[2] = 0.38;

      // Grass layer (green while growing, straw when dormant), then shade under shrubs and trees.
      // sqrt: even a thin desert flush should read on the ground.
      const grass = Math.min(1, Math.sqrt(veg.biomass[GRASS][i] / grassMax) * 1.2);
      if (grass > 0.01) {
        const v = veg.vigor[i];
        mix(base, GRASS_STRAW[0] + (GRASS_GREEN[0] - GRASS_STRAW[0]) * v, GRASS_STRAW[1] + (GRASS_GREEN[1] - GRASS_STRAW[1]) * v, GRASS_STRAW[2] + (GRASS_GREEN[2] - GRASS_STRAW[2]) * v, grass);
      }
      // Cured grass and litter lie straw-coloured through the dry season until a flood sweeps them.
      const litter = Math.min(0.85, Math.sqrt(veg.litter[i] / grassMax) * 1.1);
      if (litter > 0.02) mix(base, CURED_GRASS[0], CURED_GRASS[1], CURED_GRASS[2], litter);
      // Sedge meadow and marsh: dark, dense green on wet ground.
      const sedge = Math.min(1, Math.sqrt(occ(SEDGE, i)) * 1.1) + 0.6 * occ(CATTAIL, i);
      if (sedge > 0.02) mix(base, SEDGE_GREEN[0], SEDGE_GREEN[1], SEDGE_GREEN[2], Math.min(0.9, sedge));
      // A sphagnum lawn: the bog's yellow-green and red carpet.
      const moss = Math.min(1, Math.sqrt(occ(MOSS, i)) * 1.1);
      if (moss > 0.02) mix(base, SPHAGNUM[0], SPHAGNUM[1], SPHAGNUM[2], Math.min(0.9, moss));
      const heath = occ(BOG_SHRUB, i);
      if (heath > 0.02) mix(base, BOG_SHRUB_LEAF[0], BOG_SHRUB_LEAF[1], BOG_SHRUB_LEAF[2], Math.min(0.5, heath * 0.6));
      const shrub = occ(SHRUB, i);
      if (shrub > 0.01) mix(base, VEG_DRY[0], VEG_DRY[1], VEG_DRY[2], Math.min(0.5, shrub * 0.6));
      const canopy = occ(TREE, i) + occ(LATE_TREE, i) + 0.6 * occ(CONIFER, i) + 0.6 * occ(WILLOW, i);
      if (canopy > 0.01) mix(base, LITTER[0], LITTER[1], LITTER[2], Math.min(0.85, canopy * 1.5));
      const cov = w.cover[i];

      // Rock armour reads as grey gravel under the instanced boulders, turning to the colour
      // of the silt that fills it as the voids choke up.
      const r = w.rock[i];
      if (r > 0) {
        const fill = w.rockFillFraction(i);
        if (fill > 0.02) {
          const f = this.fillFrac;
          const total = w.rockFillTotal(i);
          for (let k = 0; k < G; k++) f[k] = w.rockFill[i * G + k] / total;
          soilColor(f, 0, over);
          mix(base, over[0], over[1], over[2], fill);
        }
        const t = Math.min(1, r / (ARMOR_THICKNESS * 4)) * (1 - 0.85 * fill);
        const s = w.woodShare[i];
        base[0] += (ROCK_COLOR[0] + (WOOD_DEBRIS_COLOR[0] - ROCK_COLOR[0]) * s - base[0]) * t;
        base[1] += (ROCK_COLOR[1] + (WOOD_DEBRIS_COLOR[1] - ROCK_COLOR[1]) * s - base[1]) * t;
        base[2] += (ROCK_COLOR[2] + (WOOD_DEBRIS_COLOR[2] - ROCK_COLOR[2]) * s - base[2]) * t;
      }
      // The beavers' work of the last few nights: fresh wet mud, so a new stretch of dam stands out.
      const fresh = beavers.freshness(i, now);
      if (fresh > 0) mix(base, FRESH_MUD_COLOR[0], FRESH_MUD_COLOR[1], FRESH_MUD_COLOR[2], 0.8 * fresh);

      // Damp soil darkens (plants hide it).
      const wet = (w.water[i] > dry ? 1 : Math.min(1, w.moisture[i] / moistCap)) * (1 - 0.7 * cov);
      const shade = 1 - 0.38 * wet;
      let red = base[0] * shade;
      let green = base[1] * shade;
      let blue = base[2] * shade;

      const strength = this.overlay === "none" ? 0 : this.overlayColor(i, over) * OVERLAY_MIX;
      if (strength > 0) {
        red += (over[0] - red) * strength;
        green += (over[1] - green) * strength;
        blue += (over[2] - blue) * strength;
      }
      const hl = this.highlight;
      if (hl) {
        if (!hl[i]) {
          // Outside the project area: greyed and darkened.
          const grey = (red + green + blue) / 3;
          red = (0.4 * red + 0.6 * grey) * 0.55;
          green = (0.4 * green + 0.6 * grey) * 0.55;
          blue = (0.4 * blue + 0.6 * grey) * 0.55;
        } else if (this.onBorder(hl, i)) {
          red = HIGHLIGHT_EDGE[0];
          green = HIGHLIGHT_EDGE[1];
          blue = HIGHLIGHT_EDGE[2];
        }
      }
      c[i * 4] = red * 255;
      c[i * 4 + 1] = green * 255;
      c[i * 4 + 2] = blue * 255;
      c[i * 4 + 3] = 255;
    }
    this.colorTex.needsUpdate = true;
  }

  /** Overlay colour for cell i and how strongly to apply it (0 = leave natural colour). */
  private overlayColor(i: number, out: RGB): number {
    const w = this.world;
    switch (this.overlay) {
      case "erosion": {
        // Unchanged ground keeps its natural colour; change fades in from 1 cm.
        const d = w.bedChange[i];
        const a = Math.abs(d);
        if (a < 0.01) return 0;
        divergingColor(Math.sign(d) * Math.min(1, 0.25 + Math.sqrt(a / 0.8)), out);
        return Math.min(1, a / 0.06);
      }
      case "depth": {
        const h = w.surfaceDepth(i);
        if (h < w.params.dryDepth) return 0;
        vividColor(Math.sqrt(h / 1.5), out);
        return 1;
      }
      case "speed": {
        const v = Math.hypot(w.vx[i], w.vy[i]);
        if (v < 0.01) return 0;
        vividColor(Math.min(1, v / 2), out);
        return 1;
      }
      case "cover":
        if (w.cover[i] < 0.02) return 0;
        vividColor(w.cover[i], out);
        return 1;
      case "plants": {
        const veg = this.sim.vegetation;
        const best = veg.seenFromAbove(i);
        const bestOcc = best < 0 ? 0 : Math.min(1, veg.biomass[best][i] / PLANT_TYPES[best].maxBiomass);
        if (best < 0) return 0;
        const c = PLANT_COLORS[best];
        out[0] = c[0];
        out[1] = c[1];
        out[2] = c[2];
        return Math.min(1, 0.5 + bestOcc);
      }
      case "peat": {
        // Peat depth: tan where thin, dark brown 2 m and deeper.
        const d = this.sim.vegetation.peat[i];
        if (d < 0.02) return 0;
        vividColor(Math.min(1, d / 2), out);
        return 1;
      }
      case "humus": {
        if (w.soil.count[i] === 0) return 0;
        vividColor(Math.min(1, w.soil.topsoilFrac(i, ORGANIC) / 0.05), out);
        return 1;
      }
      case "recharge": {
        // Recent percolation below the root zone, log scale from 0.1 to 100 mm/day.
        const mmPerDay = (this.sim.groundwater.recentRecharge[i] / RECHARGE_MEMORY) * 86400 * 1000;
        if (mmPerDay < 0.1) return 0;
        vividColor(Math.log10(mmPerDay / 0.1) / 3, out);
        return 1;
      }
      case "fish":
      case "spawning": {
        const f = this.salmon;
        if (!f) return 0;
        let c: RGB | undefined;
        if (this.overlay === "spawning") c = SPAWN_COLORS[f.habitat[i]];
        else {
          if (f.path[i] === 1) c = f.habitat[i] === HABITAT.POOL ? FISH_COLORS.pool : FISH_COLORS.path;
          if (f.path[i] === 2) c = FISH_COLORS.stopped;
        }
        if (!c) return 0;
        out[0] = c[0];
        out[1] = c[1];
        out[2] = c[2];
        return 1;
      }
      case "watertable":
        // Drawn in 3D under the ground by WaterTableView; the surface keeps its natural colour.
        return 0;
      case "moisture":
        vividColor(w.moisture[i] / w.moistureCapacityAt(i), out);
        return 1;
      case "sediment": {
        const water = w.water[i];
        if (water < w.params.dryDepth) return 0;
        vividColor(Math.min(1, Math.sqrt(w.suspendedLoad(i) / water / 0.05)), out);
        return 1;
      }
      default:
        return 0;
    }
  }
}
