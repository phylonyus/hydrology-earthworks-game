import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hash2 } from "../sim/noise";
import { crownWidth, expectedAt, SHRUB_SALT, shrubHeight, shrubWidth, SLOT, spotAt, TREE_SALT, treeHeight } from "../sim/stands";
import { SHRUB, TREE, type Vegetation } from "../sim/vegetation";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { CANOPY, SNAG, VEG_DRY, VEG_LUSH } from "./palette";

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
export function treeGeometry(): THREE.BufferGeometry {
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
export function addCutaway(material: THREE.Material, cut: { value: THREE.Vector4 }): void {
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

/** Unit-height dead tree: a trunk broken off short and a few bare limbs. */
function snagGeometry(): THREE.BufferGeometry {
  const parts = [new THREE.CylinderGeometry(0.03, 0.06, 0.8, 6).translate(0, 0.4, 0)];
  for (const [yaw, tilt, at, len] of [
    [0.3, 0.7, 0.45, 0.3],
    [2.4, 0.8, 0.55, 0.25],
    [4.3, 0.6, 0.65, 0.22],
  ]) {
    const limb = new THREE.CylinderGeometry(0.012, 0.022, len, 5).translate(0, len / 2, 0);
    limb.rotateZ(-tilt).rotateY(yaw).translate(0, at, 0);
    parts.push(limb);
  }
  const flat = parts.map((p) => {
    const g = p.toNonIndexed();
    g.deleteAttribute("uv");
    return g;
  });
  return mergeGeometries(flat)!;
}

/** The unit tree geometry's crown is about this wide. */
const TREE_UNIT_WIDTH = 0.75;

/**
 * Place a tree of `kg` at a stand spot: its matrix (in `d`) and canopy colour. Shared with the
 * felling animation, so the tree that falls is the one that stood there.
 */
export function placeTree(
  world: World,
  spot: { sx: number; sy: number; x: number; y: number },
  kg: number,
  ground: number,
  d: THREE.Object3D,
  color: THREE.Color,
): void {
  const dx = world.params.dx;
  const wide = (crownWidth(kg) / TREE_UNIT_WIDTH) * (0.9 + 0.2 * hash2(spot.sx, spot.sy, 8));
  d.position.set(sceneX(spot.x, world.width, dx), ground - 0.05, sceneZ(spot.y, world.height, dx));
  d.rotation.set(0, hash2(spot.sx, spot.sy, 7) * Math.PI * 2, 0);
  d.scale.set(wide, treeHeight(kg), wide);
  d.updateMatrix();
  const v = 1.05 + 0.25 * hash2(spot.sx, spot.sy, 9);
  color.setRGB(CANOPY[0] * v, CANOPY[1] * v, CANOPY[2] * v, THREE.SRGBColorSpace);
}

/** Trunk radius at the base of a tree of `kg` (m), for stumps. */
export function trunkRadius(kg: number): number {
  return 0.06 * (crownWidth(kg) / TREE_UNIT_WIDTH);
}

/**
 * Instanced shrubs, riparian trees and snags. Each stands at a fixed spot (see stands.ts),
 * present when the local stem density says one should be, sized by the mean plant there.
 */
export class PlantView {
  readonly meshes: THREE.InstancedMesh[];
  /** Hide trees and snags to see the ground and water beneath them. */
  showTrees = true;
  private readonly cut = { value: new THREE.Vector4(0, 0, 0, 0) };
  private readonly shrubs: THREE.InstancedMesh;
  private readonly trees: THREE.InstancedMesh;
  private readonly snags: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(
    private readonly world: World,
    private readonly vegetation: Vegetation,
    /** Rendered ground height per cell, so plants sit on the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const spots = Math.ceil(world.width / SLOT) * Math.ceil(world.height / SLOT);
    const shrubGeo = clumpGeometry(0.5, 0).translate(0, 0.3, 0).scale(1, 0.8, 1);
    this.shrubs = this.makeMesh(shrubGeo, spots, false);
    this.trees = this.makeMesh(treeGeometry(), spots, true);
    this.snags = this.makeMesh(snagGeometry(), spots, false);
    (this.snags.material as THREE.MeshStandardMaterial).color.setRGB(SNAG[0], SNAG[1], SNAG[2], THREE.SRGBColorSpace);
    this.meshes = [this.shrubs, this.trees, this.snags];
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

  /** The see-through uniform, shared with other plant-like meshes (falling trees). */
  get cutaway(): { value: THREE.Vector4 } {
    return this.cut;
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
    this.updateShrubs();
    this.trees.visible = this.snags.visible = this.showTrees;
    if (this.showTrees) this.updateTrees();
  }

  private updateShrubs(): void {
    const w = this.world;
    const veg = this.vegetation;
    const b = veg.biomass[SHRUB];
    const n = veg.stems[SHRUB];
    const cap = w.params.moistureCapacity;
    const dx = w.params.dx;
    const d = this.dummy;
    const mesh = this.shrubs;
    let count = 0;
    for (let sy = 0; sy * SLOT < w.height; sy++) {
      for (let sx = 0; sx * SLOT < w.width; sx++) {
        const s = spotAt(w, sx, sy, SHRUB_SALT);
        const i = s.i;
        if (n[i] <= 0 || s.rank >= expectedAt(w, n[i]) || w.surfaceDepth(i) > 0.05) continue;
        const kg = b[i] / n[i];
        const wide = shrubWidth(kg) * (0.85 + 0.3 * hash2(sx, sy, 8));
        d.position.set(sceneX(s.x, w.width, dx), this.surfaceAt(i) - 0.05, sceneZ(s.y, w.height, dx));
        d.rotation.set(0, hash2(sx, sy, 7) * Math.PI * 2, 0);
        d.scale.set(wide, shrubHeight(kg) / 0.7, wide);
        d.updateMatrix();
        mesh.setMatrixAt(count, d.matrix);
        // Shrubs read a touch greyer and brighter than the ground tint (sage-like).
        const lush = Math.min(1, w.moisture[i] / cap);
        const v = 1.05 + 0.25 * hash2(sx, sy, 9);
        const r = VEG_DRY[0] + (VEG_LUSH[0] - VEG_DRY[0]) * lush;
        const g = VEG_DRY[1] + (VEG_LUSH[1] - VEG_DRY[1]) * lush;
        const bl = VEG_DRY[2] + (VEG_LUSH[2] - VEG_DRY[2]) * lush;
        this.color.setRGB((r * 0.85 + 0.08) * v, (g * 0.85 + 0.1) * v, (bl * 0.85 + 0.08) * v, THREE.SRGBColorSpace);
        mesh.setColorAt(count, this.color);
        count++;
      }
    }
    finish(mesh, count);
  }

  /** Trees, and the snags of dead ones at the same spots: the lowest ranks hold the living. */
  private updateTrees(): void {
    const w = this.world;
    const veg = this.vegetation;
    const b = veg.biomass[TREE];
    const n = veg.stems[TREE];
    const dx = w.params.dx;
    const d = this.dummy;
    let trees = 0;
    let snags = 0;
    for (let sy = 0; sy * SLOT < w.height; sy++) {
      for (let sx = 0; sx * SLOT < w.width; sx++) {
        const s = spotAt(w, sx, sy, TREE_SALT);
        const i = s.i;
        const living = n[i] > 0 ? expectedAt(w, n[i]) : 0;
        if (s.rank < living) {
          placeTree(w, s, b[i] / n[i], this.surfaceAt(i), d, this.color);
          this.trees.setMatrixAt(trees, d.matrix);
          this.trees.setColorAt(trees, this.color);
          trees++;
          continue;
        }
        const ns = veg.snagStems[i];
        if (ns <= 0 || s.rank >= living + expectedAt(w, ns)) continue;
        const kg = veg.snags[i] / ns;
        const wide = (crownWidth(kg) / TREE_UNIT_WIDTH) * 0.8;
        d.position.set(sceneX(s.x, w.width, dx), this.surfaceAt(i) - 0.1, sceneZ(s.y, w.height, dx));
        d.rotation.set(0, hash2(sx, sy, 7) * Math.PI * 2, 0);
        d.scale.set(wide, treeHeight(kg) * 0.9, wide);
        d.updateMatrix();
        this.snags.setMatrixAt(snags, d.matrix);
        snags++;
      }
    }
    finish(this.trees, trees);
    finish(this.snags, snags);
  }
}

function finish(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
