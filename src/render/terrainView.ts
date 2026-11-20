import * as THREE from "three";
import { ARMOR_THICKNESS } from "../sim/erosion";
import { hash2 } from "../sim/noise";
import type { World } from "../sim/world";
import { HeightfieldGeometry } from "./heightfieldGeometry";
import { divergingColor, ROCK_COLOR, type RGB, sequentialColor, soilColor, VEG_DRY, VEG_LUSH } from "./palette";

/**
 * Inject world-space procedural detail into the terrain shader: fine mottling of the albedo
 * so ground stays crisp up close where 1 m vertex colours would look smeared.
 */
function addSurfaceDetail(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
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
        varying vec3 vDetailPos;
        float dHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float dNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(dHash(i), dHash(i + vec2(1, 0)), u.x), mix(dHash(i + vec2(0, 1)), dHash(i + vec2(1, 1)), u.x), u.y);
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vec2 dp = vDetailPos.xz;
        float detail = dNoise(dp * 2.3) * 0.5 + dNoise(dp * 7.1) * 0.3 + dNoise(dp * 0.6) * 0.2;
        diffuseColor.rgb *= 0.86 + 0.28 * detail;`,
      );
  };
}

export type Overlay = "none" | "erosion" | "depth" | "speed" | "moisture" | "sediment" | "cover";

/** Strength of the overlay tint over the natural colours. */
const OVERLAY_MIX = 0.82;

/** Terrain surface mesh coloured by exposed soil texture, wetness, rock, and the active overlay. */
export class TerrainView {
  readonly mesh: THREE.Mesh;
  overlay: Overlay = "none";
  private readonly grid: HeightfieldGeometry;
  private readonly colors: Float32Array;
  /** Per-cell brightness jitter so flat areas don't look plastic. */
  private readonly grain: Float32Array;
  private readonly tmp: RGB = [0, 0, 0];
  private readonly tmp2: RGB = [0, 0, 0];

  constructor(private readonly world: World) {
    const { width, height, params } = world;
    this.grid = new HeightfieldGeometry(width, height, params.dx);
    this.colors = new Float32Array(world.cells * 3);
    this.grid.addAttribute("color", this.colors, 3);
    this.grain = new Float32Array(world.cells);
    for (let i = 0; i < world.cells; i++) {
      const x = i % width;
      this.grain[i] = 0.94 + 0.08 * hash2(x, (i - x) / width);
    }
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    addSurfaceDetail(material);
    this.mesh = new THREE.Mesh(this.grid.geometry, material);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = true;
  }

  update(): void {
    const w = this.world;
    this.grid.update((i) => w.ground(i));
    this.updateColors();
  }

  private updateColors(): void {
    const w = this.world;
    const c = this.colors;
    const base = this.tmp;
    const over = this.tmp2;
    const moistCap = w.params.moistureCapacity;
    const dry = w.params.dryDepth;
    const soil = w.soil;
    const G = 3;

    for (let i = 0; i < w.cells; i++) {
      const s = soil.topSlot(i);
      if (s >= 0) soilColor(soil.frac[s * G], soil.frac[s * G + 1], soil.frac[s * G + 2], base);
      else soilColor(0, 0, 0, base);
      if (s < 0) base[0] = base[1] = base[2] = 0.38;

      // Plant cover, greener where the soil is moist.
      const cov = w.cover[i];
      if (cov > 0) {
        const lush = Math.min(1, w.moisture[i] / moistCap);
        const t = Math.min(1, cov * 1.1) * this.grain[i];
        base[0] += (VEG_DRY[0] + (VEG_LUSH[0] - VEG_DRY[0]) * lush - base[0]) * t;
        base[1] += (VEG_DRY[1] + (VEG_LUSH[1] - VEG_DRY[1]) * lush - base[1]) * t;
        base[2] += (VEG_DRY[2] + (VEG_LUSH[2] - VEG_DRY[2]) * lush - base[2]) * t;
      }

      // Rock armour reads as grey gravel under the instanced boulders.
      const r = w.rock[i];
      if (r > 0) {
        const t = Math.min(1, r / (ARMOR_THICKNESS * 4));
        base[0] += (ROCK_COLOR[0] - base[0]) * t;
        base[1] += (ROCK_COLOR[1] - base[1]) * t;
        base[2] += (ROCK_COLOR[2] - base[2]) * t;
      }

      // Damp soil darkens (plants hide it).
      const wet = (w.water[i] > dry ? 1 : Math.min(1, w.moisture[i] / moistCap)) * (1 - 0.7 * cov);
      const shade = this.grain[i] * (1 - 0.38 * wet);
      let red = base[0] * shade;
      let green = base[1] * shade;
      let blue = base[2] * shade;

      const strength = this.overlay === "none" ? 0 : this.overlayColor(i, over) * OVERLAY_MIX;
      if (strength > 0) {
        red += (over[0] - red) * strength;
        green += (over[1] - green) * strength;
        blue += (over[2] - blue) * strength;
      }
      // Palette is authored in sRGB; vertex colours are linear. Squaring is a cheap gamma-2 decode.
      c[i * 3] = red * red;
      c[i * 3 + 1] = green * green;
      c[i * 3 + 2] = blue * blue;
    }
    this.mesh.geometry.attributes.color.needsUpdate = true;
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
        sequentialColor(Math.sqrt(h / 1.5), out);
        return 1;
      }
      case "speed": {
        const v = Math.hypot(w.vx[i], w.vy[i]);
        if (v < 0.01) return 0;
        sequentialColor(Math.min(1, v / 2), out);
        return 1;
      }
      case "cover":
        if (w.cover[i] < 0.02) return 0;
        out[0] = 0.85 - 0.6 * w.cover[i];
        out[1] = 0.9 - 0.35 * w.cover[i];
        out[2] = 0.75 - 0.6 * w.cover[i];
        return 1;
      case "moisture":
        sequentialColor(w.moisture[i] / w.params.moistureCapacity, out);
        return 1;
      case "sediment": {
        const water = w.water[i];
        if (water < w.params.dryDepth) return 0;
        const s = w.sediment[i * 3] + w.sediment[i * 3 + 1] + w.sediment[i * 3 + 2];
        sequentialColor(Math.min(1, Math.sqrt(s / water / 0.05)), out);
        return 1;
      }
      default:
        return 0;
    }
  }
}
