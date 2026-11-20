import * as THREE from "three";
import { ARMOR_THICKNESS } from "../sim/erosion";
import type { World } from "../sim/world";
import { HeightfieldGeometry } from "./heightfieldGeometry";
import { divergingColor, ROCK_COLOR, type RGB, sequentialColor, soilColor, VEG_DRY, VEG_LUSH } from "./palette";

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
      const h = Math.sin(i * 12.9898 + (i % width) * 78.233) * 43758.5453;
      this.grain[i] = 0.93 + 0.1 * (h - Math.floor(h));
    }
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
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

      if (this.overlay !== "none" && this.overlayColor(i, over)) {
        red += (over[0] - red) * OVERLAY_MIX;
        green += (over[1] - green) * OVERLAY_MIX;
        blue += (over[2] - blue) * OVERLAY_MIX;
      }
      // Palette is authored in sRGB; vertex colours are linear. Squaring is a cheap gamma-2 decode.
      c[i * 3] = red * red;
      c[i * 3 + 1] = green * green;
      c[i * 3 + 2] = blue * blue;
    }
    this.mesh.geometry.attributes.color.needsUpdate = true;
  }

  /** Overlay colour for cell i; returns false where the overlay has nothing to show. */
  private overlayColor(i: number, out: RGB): boolean {
    const w = this.world;
    switch (this.overlay) {
      case "erosion": {
        const d = w.bedChange[i];
        divergingColor(Math.sign(d) * Math.min(1, Math.sqrt(Math.abs(d) / 0.8)), out);
        return true;
      }
      case "depth": {
        const h = w.surfaceDepth(i);
        if (h < w.params.dryDepth) return false;
        sequentialColor(Math.sqrt(h / 1.5), out);
        return true;
      }
      case "speed": {
        const v = Math.hypot(w.vx[i], w.vy[i]);
        if (v < 0.01) return false;
        sequentialColor(Math.min(1, v / 2), out);
        return true;
      }
      case "cover":
        if (w.cover[i] < 0.02) return false;
        out[0] = 0.85 - 0.6 * w.cover[i];
        out[1] = 0.9 - 0.35 * w.cover[i];
        out[2] = 0.75 - 0.6 * w.cover[i];
        return true;
      case "moisture":
        sequentialColor(w.moisture[i] / w.params.moistureCapacity, out);
        return true;
      case "sediment": {
        const water = w.water[i];
        if (water < w.params.dryDepth) return false;
        const s = w.sediment[i * 3] + w.sediment[i * 3 + 1] + w.sediment[i * 3 + 2];
        sequentialColor(Math.min(1, Math.sqrt(s / water / 0.05)), out);
        return true;
      }
      default:
        return false;
    }
  }
}
