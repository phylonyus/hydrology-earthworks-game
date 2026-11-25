import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hash2 } from "../sim/noise";
import {
  bogShrubHeight,
  bogShrubWidth,
  coniferHeight,
  coniferWidth,
  crownWidth,
  occupant,
  REED_SALT,
  SHRUB_SALT,
  shrubHeight,
  shrubWidth,
  SLOT,
  spotAt,
  TREE_SALT,
  treeHeight,
  willowHeight,
  willowWidth,
} from "../sim/stands";
import { BOG_SHRUB, CATTAIL, CONIFER, LATE_TREE, PLANT_TYPES, SHRUB, TREE, TREES, type Vegetation, WILLOW } from "../sim/vegetation";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { BOG_SHRUB_LEAF, CANOPY, LATE_CANOPY, REED, REED_HEAD, SAGEBRUSH, SNAG, SPRUCE, VEG_DRY, VEG_LUSH, WILLOW_LEAF } from "./palette";

/** Kinds sharing the shrub spots, in stacking order. */
const SHRUB_KINDS = [SHRUB, WILLOW, BOG_SHRUB];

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

/** Unit-height, unit-width spruce: a thin trunk under a narrow stack of drooping tiers. */
export function coniferGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [paint(new THREE.CylinderGeometry(0.02, 0.05, 0.3, 5).translate(0, 0.15, 0).toNonIndexed(), 0.35, 0.27, 0.2)];
  for (let t = 0; t < 4; t++) {
    const r = 0.5 * (1 - t * 0.2);
    const h = 0.38 - t * 0.04;
    parts.push(paint(new THREE.ConeGeometry(r, h, 7).translate(0, 0.25 + t * 0.19 + h / 2, 0).toNonIndexed(), 1, 1, 1));
  }
  for (const p of parts) p.deleteAttribute("uv");
  return mergeGeometries(parts)!;
}

/** Unit-height willow clump: several upright, narrow leafy masses on thin stems. */
function willowGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, z, h, s] of [
    [0, 0, 0.62, 0],
    [0.24, 0.1, 0.5, 1],
    [-0.2, 0.16, 0.46, 2],
    [0.04, -0.24, 0.48, 3],
    [-0.16, -0.14, 0.42, 4],
  ]) {
    parts.push(paint(clumpGeometry(0.2, 10 + s).scale(1, 1.6, 1).translate(x, h, z).toNonIndexed(), 1, 1, 1));
    parts.push(paint(new THREE.CylinderGeometry(0.008, 0.014, h, 4).translate(x * 0.6, h / 2, z * 0.6).toNonIndexed(), 0.55, 0.42, 0.3));
  }
  for (const p of parts) p.deleteAttribute("uv");
  return mergeGeometries(parts)!;
}

/** Unit-height cattail clump: a fan of blades and a few brown seed heads, coloured per vertex. */
function reedGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2 + hash2(k, 2, 77);
    const h = 0.7 + 0.3 * hash2(k, 1, 77);
    const r = 0.05 + 0.12 * hash2(k, 3, 77);
    const blade = new THREE.ConeGeometry(0.045, h, 3).translate(0, h / 2, 0);
    blade.rotateZ(0.22 * Math.cos(a)).rotateX(0.22 * Math.sin(a)).translate(r * Math.cos(a), 0, r * Math.sin(a));
    parts.push(paint(blade.toNonIndexed(), REED[0], REED[1], REED[2]));
  }
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.5;
    const head = new THREE.CylinderGeometry(0.022, 0.022, 0.13, 5).translate(0.05 * Math.cos(a), 0.78, 0.05 * Math.sin(a));
    parts.push(paint(head.toNonIndexed(), REED_HEAD[0], REED_HEAD[1], REED_HEAD[2]));
  }
  for (const p of parts) p.deleteAttribute("uv");
  return mergeGeometries(parts)!;
}

/** Young trees smaller than this (kg, about knee high) aren't drawn. */
const SAPLING_KG = 0.3;

/** The unit tree geometry's crown is about this wide. */
const TREE_UNIT_WIDTH = 0.75;

/**
 * Place a tree of type `type` and `kg` at a stand spot: its matrix (in `d`) and canopy colour.
 * Shared with the felling animation, so the tree that falls is the one that stood there.
 */
export function placeTree(
  world: World,
  spot: { sx: number; sy: number; x: number; y: number },
  kg: number,
  ground: number,
  d: THREE.Object3D,
  color: THREE.Color,
  type = TREE,
): void {
  const dx = world.params.dx;
  if (type === CONIFER) {
    const wide = coniferWidth(kg) * (0.85 + 0.3 * hash2(spot.sx, spot.sy, 8));
    d.position.set(sceneX(spot.x, world.width, dx), ground - 0.05, sceneZ(spot.y, world.height, dx));
    d.rotation.set(0, hash2(spot.sx, spot.sy, 7) * Math.PI * 2, 0);
    d.scale.set(wide, coniferHeight(kg), wide);
    d.updateMatrix();
    const v = 0.95 + 0.25 * hash2(spot.sx, spot.sy, 9);
    color.setRGB(SPRUCE[0] * v, SPRUCE[1] * v, SPRUCE[2] * v, THREE.SRGBColorSpace);
    return;
  }
  // Shade-tolerant trees spread rounder, darker crowns.
  const late = type === LATE_TREE;
  const wide = (crownWidth(kg) / TREE_UNIT_WIDTH) * (0.9 + 0.2 * hash2(spot.sx, spot.sy, 8)) * (late ? 1.15 : 1);
  d.position.set(sceneX(spot.x, world.width, dx), ground - 0.05, sceneZ(spot.y, world.height, dx));
  d.rotation.set(0, hash2(spot.sx, spot.sy, 7) * Math.PI * 2, 0);
  d.scale.set(wide, treeHeight(kg) * (late ? 0.9 : 1), wide);
  d.updateMatrix();
  const v = 1.05 + 0.25 * hash2(spot.sx, spot.sy, 9);
  const c = late ? LATE_CANOPY : CANOPY;
  color.setRGB(c[0] * v, c[1] * v, c[2] * v, THREE.SRGBColorSpace);
}

/** Trunk radius at the base of a tree of `kg` (m), for stumps. */
export function trunkRadius(kg: number): number {
  return 0.06 * (crownWidth(kg) / TREE_UNIT_WIDTH);
}

/**
 * Instanced plants: shrubs and willows share the shrub spots, cottonwoods, shade-tolerant
 * trees and snags share the canopy spots (see stands.ts), and cattail clumps stand in the
 * marsh. Each is present when the local stem density (or cover, for cattails) says one should
 * be, sized by the mean plant there.
 */
export class PlantView {
  readonly meshes: THREE.InstancedMesh[];
  /** Hide trees and snags to see the ground and water beneath them. */
  showTrees = true;
  private readonly cut = { value: new THREE.Vector4(0, 0, 0, 0) };
  private readonly shrubs: THREE.InstancedMesh;
  private readonly willows: THREE.InstancedMesh;
  private readonly reeds: THREE.InstancedMesh;
  private readonly trees: THREE.InstancedMesh;
  private readonly conifers: THREE.InstancedMesh;
  private readonly snags: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();
  /** Per spot: the shrub-layer kinds' stands, then their understory saplings. */
  private readonly shrubDensity = new Float32Array(2 * SHRUB_KINDS.length);
  /** Per spot: the tree kinds' stands, their understory saplings, then snags. */
  private readonly canopyDensity = new Float32Array(2 * TREES.length + 1);

  constructor(
    private readonly world: World,
    private readonly vegetation: Vegetation,
    /** Rendered ground height per cell, so plants sit on the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const spots = Math.ceil(world.width / SLOT) * Math.ceil(world.height / SLOT);
    const shrubGeo = clumpGeometry(0.5, 0).translate(0, 0.3, 0).scale(1, 0.8, 1);
    this.shrubs = this.makeMesh(shrubGeo, spots, false);
    this.willows = this.makeMesh(willowGeometry(), spots, true);
    this.reeds = this.makeMesh(reedGeometry(), spots, true);
    this.trees = this.makeMesh(treeGeometry(), spots, true);
    this.conifers = this.makeMesh(coniferGeometry(), spots, true);
    this.snags = this.makeMesh(snagGeometry(), spots, false);
    (this.snags.material as THREE.MeshStandardMaterial).color.setRGB(SNAG[0], SNAG[1], SNAG[2], THREE.SRGBColorSpace);
    this.meshes = [this.shrubs, this.willows, this.reeds, this.trees, this.conifers, this.snags];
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
    this.updateReeds();
    this.trees.visible = this.conifers.visible = this.snags.visible = this.showTrees;
    if (this.showTrees) this.updateTrees();
  }

  /** Put the dummy at a spot on the ground, turned and scaled. */
  private stand(s: { sx: number; sy: number; x: number; y: number; i: number }, wide: number, high: number, sink = 0.05): void {
    const w = this.world;
    const d = this.dummy;
    d.position.set(sceneX(s.x, w.width, w.params.dx), this.surfaceAt(s.i) - sink, sceneZ(s.y, w.height, w.params.dx));
    d.rotation.set(0, hash2(s.sx, s.sy, 7) * Math.PI * 2, 0);
    d.scale.set(wide, high, wide);
    d.updateMatrix();
  }

  private updateShrubs(): void {
    const w = this.world;
    const veg = this.vegetation;
    const cap = w.params.moistureCapacity;
    const density = this.shrubDensity;
    const kinds = SHRUB_KINDS.length;
    let shrubs = 0;
    let willows = 0;
    // Sagebrush is silver whatever the weather; creosote and saltbush green up after rain.
    const sage = veg.flora[SHRUB]?.includes("sagebrush") ?? false;
    for (let sy = 0; sy * SLOT < w.height; sy++) {
      for (let sx = 0; sx * SLOT < w.width; sx++) {
        const s = spotAt(w, sx, sy, SHRUB_SALT);
        const i = s.i;
        for (let m = 0; m < kinds; m++) {
          density[m] = veg.stems[SHRUB_KINDS[m]][i];
          density[kinds + m] = veg.regenStems[SHRUB_KINDS[m]][i];
        }
        const which = occupant(w, s.rank, density);
        if (which < 0) continue;
        const k = SHRUB_KINDS[which % kinds];
        const pool = which >= kinds ? veg.regenBiomass : veg.biomass;
        const kg = pool[k][i] / density[which];
        const v = 1.05 + 0.25 * hash2(sx, sy, 9);
        const spread = 0.85 + 0.3 * hash2(sx, sy, 8);
        if (k === WILLOW) {
          // Willows stand in water too.
          this.stand(s, willowWidth(kg) * spread, willowHeight(kg), 0.1);
          this.willows.setMatrixAt(willows, this.dummy.matrix);
          this.color.setRGB(WILLOW_LEAF[0] * v, WILLOW_LEAF[1] * v, WILLOW_LEAF[2] * v, THREE.SRGBColorSpace);
          this.willows.setColorAt(willows++, this.color);
          continue;
        }
        if (w.surfaceDepth(i) > 0.05) continue;
        if (k === BOG_SHRUB) {
          // Knee-high, bronze-green evergreen hummocks.
          this.stand(s, bogShrubWidth(kg) * spread, bogShrubHeight(kg) / 0.7);
          this.color.setRGB(BOG_SHRUB_LEAF[0] * v, BOG_SHRUB_LEAF[1] * v, BOG_SHRUB_LEAF[2] * v, THREE.SRGBColorSpace);
        } else if (sage) {
          this.stand(s, shrubWidth(kg) * spread, shrubHeight(kg) / 0.7);
          this.color.setRGB(SAGEBRUSH[0] * v, SAGEBRUSH[1] * v, SAGEBRUSH[2] * v, THREE.SRGBColorSpace);
        } else {
          this.stand(s, shrubWidth(kg) * spread, shrubHeight(kg) / 0.7);
          // Desert shrubs read a touch greyer and brighter than the ground tint (sage-like).
          const lush = Math.min(1, w.moisture[i] / cap);
          const r = VEG_DRY[0] + (VEG_LUSH[0] - VEG_DRY[0]) * lush;
          const g = VEG_DRY[1] + (VEG_LUSH[1] - VEG_DRY[1]) * lush;
          const bl = VEG_DRY[2] + (VEG_LUSH[2] - VEG_DRY[2]) * lush;
          this.color.setRGB((r * 0.85 + 0.08) * v, (g * 0.85 + 0.1) * v, (bl * 0.85 + 0.08) * v, THREE.SRGBColorSpace);
        }
        this.shrubs.setMatrixAt(shrubs, this.dummy.matrix);
        this.shrubs.setColorAt(shrubs++, this.color);
      }
    }
    finish(this.shrubs, shrubs);
    finish(this.willows, willows);
  }

  /** Cattail clumps: one per spot where the marsh is thick enough, taller where it is lush. */
  private updateReeds(): void {
    const w = this.world;
    const veg = this.vegetation;
    const b = veg.biomass[CATTAIL];
    const max = PLANT_TYPES[CATTAIL].maxBiomass;
    let n = 0;
    for (let sy = 0; sy * SLOT < w.height; sy++) {
      for (let sx = 0; sx * SLOT < w.width; sx++) {
        const s = spotAt(w, sx, sy, REED_SALT);
        const occ = b[s.i] / max;
        if (s.rank >= occ * 1.6) continue;
        const high = (1.3 + 1.1 * Math.min(1, occ)) * (0.85 + 0.3 * hash2(sx, sy, 8));
        this.stand(s, high * 1.1, high, 0.02);
        this.reeds.setMatrixAt(n, this.dummy.matrix);
        // Green while growing, tan when the marsh dries out.
        const green = veg.isWet(s.i) ? 1 : 0.3;
        const v = (0.9 + 0.2 * hash2(sx, sy, 9)) * (0.8 + 0.2 * green);
        this.color.setRGB(v * (1.25 - 0.25 * green), v, v * (1.1 - 0.2 * green), THREE.SRGBColorSpace);
        this.reeds.setColorAt(n++, this.color);
      }
    }
    finish(this.reeds, n);
  }

  /** Trees of every kind, and the snags of dead ones at the same spots: the living hold the lowest ranks. */
  private updateTrees(): void {
    const w = this.world;
    const veg = this.vegetation;
    const density = this.canopyDensity;
    const kinds = TREES.length;
    const d = this.dummy;
    let trees = 0;
    let conifers = 0;
    let snags = 0;
    for (let sy = 0; sy * SLOT < w.height; sy++) {
      for (let sx = 0; sx * SLOT < w.width; sx++) {
        const s = spotAt(w, sx, sy, TREE_SALT);
        const i = s.i;
        for (let m = 0; m < kinds; m++) {
          density[m] = veg.stems[TREES[m]][i];
          density[kinds + m] = veg.regenStems[TREES[m]][i];
        }
        density[2 * kinds] = veg.snagStems[i];
        const which = occupant(w, s.rank, density);
        if (which < 0) continue;
        if (which < 2 * kinds) {
          const k = TREES[which % kinds];
          const pool = which < kinds ? veg.biomass : veg.regenBiomass;
          const kg = pool[k][i] / density[which];
          // Seedlings too small to see from above aren't drawn.
          if (kg < SAPLING_KG) continue;
          placeTree(w, s, kg, this.surfaceAt(i), d, this.color, k);
          const mesh = k === CONIFER ? this.conifers : this.trees;
          const n = k === CONIFER ? conifers++ : trees++;
          mesh.setMatrixAt(n, d.matrix);
          mesh.setColorAt(n, this.color);
          continue;
        }
        const kg = veg.snags[i] / density[2 * kinds];
        this.stand(s, (crownWidth(kg) / TREE_UNIT_WIDTH) * 0.8, treeHeight(kg) * 0.9, 0.1);
        this.snags.setMatrixAt(snags++, d.matrix);
      }
    }
    finish(this.trees, trees);
    finish(this.conifers, conifers);
    finish(this.snags, snags);
  }
}

function finish(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
