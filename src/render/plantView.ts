import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hash2 } from "../sim/noise";
import { PLANT_TYPES, SHRUB, TREE, type Vegetation } from "../sim/vegetation";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { CANOPY, VEG_DRY, VEG_LUSH } from "./palette";

/**
 * How plants of one type are scattered: candidate spots on a lattice (cells apart), a spot is
 * filled with probability rising with the local biomass, and plants are sized by it too.
 */
interface Scatter {
  type: number;
  spacing: number;
  max: number;
  /** Occupancy (biomass / max) below which no plant is drawn. */
  minOccupancy: number;
}

const SHRUBS: Scatter = { type: SHRUB, spacing: 2, max: 20000, minOccupancy: 0.08 };
const TREES: Scatter = { type: TREE, spacing: 4, max: 4000, minOccupancy: 0.01 };

/** A lumpy, slightly flattened clump: an icosphere pushed in and out per vertex. */
function clumpGeometry(radius: number, salt: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, 1);
  const pos = geo.attributes.position;
  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    const y = pos.getY(v);
    const z = pos.getZ(v);
    const k = 0.8 + 0.4 * hash2(Math.round(x * 50), Math.round(y * 50), Math.round(z * 50) + salt);
    pos.setXYZ(v, x * k, Math.max(-radius * 0.3, y * k), z * k);
  }
  geo.computeVertexNormals();
  return geo;
}

function paint(geo: THREE.BufferGeometry, r: number, g: number, b: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const colors = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) colors.set([r, g, b], v * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** Unit-height cottonwood: a trunk and a few canopy clumps, coloured per vertex. */
function treeGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.035, 0.06, 0.55, 6).translate(0, 0.275, 0);
  const parts = [
    paint(trunk.toNonIndexed(), 0.36, 0.3, 0.24),
    paint(clumpGeometry(0.28, 1).translate(0, 0.68, 0), 1, 1, 1),
    paint(clumpGeometry(0.2, 2).translate(0.16, 0.55, 0.06), 0.92, 0.95, 0.9),
    paint(clumpGeometry(0.2, 3).translate(-0.13, 0.58, -0.1), 0.95, 0.92, 0.95),
  ];
  for (const p of parts) p.deleteAttribute("uv");
  return mergeGeometries(parts)!;
}

/**
 * Cuts a dithered see-through capsule along the line of sight from the camera to a point
 * (scene xyz in .xyz, radius in .w; radius ≤ 0 disables it), so the ground under a canopy
 * stays visible while working there.
 */
function addCutaway(material: THREE.Material, cut: { value: THREE.Vector4 }): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCut = cut;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCutWorld;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vec4 cutWorld = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          cutWorld = instanceMatrix * cutWorld;
        #endif
        vCutWorld = (modelMatrix * cutWorld).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec4 uCut;\nvarying vec3 vCutWorld;")
      .replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
        if (uCut.w > 0.0) {
          vec3 axis = uCut.xyz - cameraPosition;
          float len = length(axis);
          axis /= len;
          vec3 rel = vCutWorld - cameraPosition;
          float along = dot(rel, axis);
          // Distance from the camera-to-cursor segment, extended a little past the cursor.
          float off = length(rel - axis * clamp(along, 0.0, len + uCut.w));
          float keep = smoothstep(uCut.w, uCut.w + 2.5, off);
          // Interleaved gradient noise: a stable screen-space dither for the soft edge.
          float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (n >= keep) discard;
        }`,
      );
  };
}

/** Instanced shrubs and riparian trees scattered by the vegetation biomass fields. */
export class PlantView {
  readonly meshes: THREE.InstancedMesh[];
  private readonly cut = { value: new THREE.Vector4(0, 0, 0, 0) };
  private readonly shrubs: THREE.InstancedMesh;
  private readonly trees: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(
    private readonly world: World,
    private readonly vegetation: Vegetation,
    /** Rendered ground height per cell, so plants sit on the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const shrubGeo = clumpGeometry(0.5, 0).translate(0, 0.3, 0).scale(1, 0.8, 1);
    this.shrubs = this.makeMesh(shrubGeo, SHRUBS.max, false);
    this.trees = this.makeMesh(treeGeometry(), TREES.max, true);
    this.meshes = [this.shrubs, this.trees];
  }

  private makeMesh(geo: THREE.BufferGeometry, count: number, vertexColors: boolean): THREE.InstancedMesh {
    const material = new THREE.MeshStandardMaterial({ roughness: 1, vertexColors });
    addCutaway(material, this.cut);
    const mesh = new THREE.InstancedMesh(geo, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  /** See-through hole around cell (x, y) with the given radius in cells; null removes it. */
  setCutaway(at: { x: number; y: number; radius: number } | null): void {
    const w = this.world;
    const dx = w.params.dx;
    if (!at) {
      this.cut.value.w = 0;
      return;
    }
    const i = Math.round(at.y) * w.width + Math.round(at.x);
    this.cut.value.set(sceneX(at.x, w.width, dx), this.surfaceAt(i), sceneZ(at.y, w.height, dx), at.radius * dx);
  }

  update(): void {
    // Shrubs: 1–2.5 m clumps (creosote, saltbush).
    this.scatter(this.shrubs, SHRUBS, (occ, x, y) => (0.9 + 0.8 * hash2(x, y, 4)) * (0.7 + 0.7 * occ));
    // Trees: saplings at low biomass, up to ~12 m cottonwoods at full.
    this.scatter(this.trees, TREES, (occ, x, y) => (1.2 + 11 * Math.sqrt(occ)) * (0.8 + 0.4 * hash2(x, y, 4)));
  }

  private scatter(mesh: THREE.InstancedMesh, s: Scatter, sizeOf: (occ: number, x: number, y: number) => number): void {
    const w = this.world;
    const { width: W, height: H } = w;
    const dx = w.params.dx;
    const d = this.dummy;
    const cap = w.params.moistureCapacity;
    const b = this.vegetation.biomass[s.type];
    const max = PLANT_TYPES[s.type].maxBiomass;
    const salt = s.type * 31;
    let n = 0;
    for (let y = 0; y < H && n < s.max; y += s.spacing) {
      for (let x = 0; x < W && n < s.max; x += s.spacing) {
        // Jitter within the lattice cell, then read the field there.
        const jx = Math.min(W - 1, x + Math.floor(hash2(x, y, 1 + salt) * s.spacing));
        const jy = Math.min(H - 1, y + Math.floor(hash2(x, y, 2 + salt) * s.spacing));
        const i = jy * W + jx;
        const occ = b[i] / max;
        // Sparse stands keep only some spots, so patches thin out at their edges.
        if (occ < s.minOccupancy || hash2(x, y, 3 + salt) > (occ - s.minOccupancy) * 3 + 0.15) continue;
        if (s.type !== TREE && w.surfaceDepth(i) > 0.05) continue;

        const size = sizeOf(Math.min(1, occ), x, y);
        d.position.set(sceneX(jx + hash2(x, y, 5) - 0.5, W, dx), this.surfaceAt(i) - 0.05, sceneZ(jy + hash2(x, y, 6) - 0.5, H, dx));
        d.rotation.set(0, hash2(x, y, 7) * Math.PI * 2, 0);
        d.scale.set(size * (0.9 + 0.3 * hash2(x, y, 8)), size, size);
        d.updateMatrix();
        mesh.setMatrixAt(n, d.matrix);

        const lush = Math.min(1, w.moisture[i] / cap);
        const v = 1.05 + 0.25 * hash2(x, y, 9);
        if (s.type === TREE) {
          this.color.setRGB(CANOPY[0] * v, CANOPY[1] * v, CANOPY[2] * v, THREE.SRGBColorSpace);
        } else {
          // Shrubs read a touch greyer and brighter than the ground tint (sage-like).
          const r = VEG_DRY[0] + (VEG_LUSH[0] - VEG_DRY[0]) * lush;
          const g = VEG_DRY[1] + (VEG_LUSH[1] - VEG_DRY[1]) * lush;
          const bl = VEG_DRY[2] + (VEG_LUSH[2] - VEG_DRY[2]) * lush;
          this.color.setRGB((r * 0.85 + 0.08) * v, (g * 0.85 + 0.1) * v, (bl * 0.85 + 0.08) * v, THREE.SRGBColorSpace);
        }
        mesh.setColorAt(n, this.color);
        n++;
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}
