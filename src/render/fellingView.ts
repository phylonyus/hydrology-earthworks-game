import * as THREE from "three";
import type { Beavers } from "../sim/beavers";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { WOOD_DEBRIS_COLOR } from "./palette";
import { CONIFER } from "../sim/vegetation";
import { addCutaway, coniferGeometry, placeTree, treeGeometry, trunkRadius } from "./plantView";
import { treeHeight } from "../sim/stands";

/** Seconds a felled tree takes to topple, and how long it lies before the log takes over. */
const FALL_TIME = 1.6;
const LIE_TIME = 0.8;
const MAX_FALLING = 64;
const MAX_STUMPS = 2000;
const STUMP_HEIGHT = 0.45;
/** A trunk is drawn while this much wood (m) still lies where it fell. */
const LOG_LEFT = 0.01;

interface Falling {
  /** The tree as it stood. */
  matrix: THREE.Matrix4;
  /** A spruce rather than a broadleaf tree. */
  conifer: boolean;
  color: THREE.Color;
  /** Its base, and the horizontal axis it topples about. */
  base: THREE.Vector3;
  axis: THREE.Vector3;
  t: number;
}

/**
 * Trees beavers fell: each topples toward the pond from the spot where it stood (the same tree
 * the plant view drew there), then gives way to the log the simulation left; gnawed stumps
 * stay behind for a few years.
 */
export class FellingView {
  readonly meshes: THREE.InstancedMesh[];
  private readonly falling: Falling[] = [];
  private readonly trees: THREE.InstancedMesh;
  private readonly conifers: THREE.InstancedMesh;
  private readonly stumps: THREE.InstancedMesh;
  private readonly logs: THREE.InstancedMesh;
  private readonly d = new THREE.Object3D();
  private readonly q = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly pivot = new THREE.Matrix4();

  constructor(
    private readonly world: World,
    private readonly beavers: Beavers,
    private readonly surfaceAt: (i: number) => number,
    cutaway: { value: THREE.Vector4 },
  ) {
    const treeMat = new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true });
    addCutaway(treeMat, cutaway);
    this.trees = new THREE.InstancedMesh(treeGeometry(), treeMat, MAX_FALLING);
    this.conifers = new THREE.InstancedMesh(coniferGeometry(), treeMat, MAX_FALLING);
    const stumpMat = new THREE.MeshStandardMaterial({ roughness: 1 });
    stumpMat.color.setRGB(WOOD_DEBRIS_COLOR[0] * 1.6, WOOD_DEBRIS_COLOR[1] * 1.6, WOOD_DEBRIS_COLOR[2] * 1.5, THREE.SRGBColorSpace);
    // A gnawed stump: a short cylinder, pointed on top.
    const stumpGeo = new THREE.CylinderGeometry(0.4, 1, 1, 7).translate(0, 0.5, 0);
    this.stumps = new THREE.InstancedMesh(stumpGeo, stumpMat, MAX_STUMPS);
    // A unit log along +x from the origin, resting on the ground.
    const logGeo = new THREE.CylinderGeometry(0.8, 1, 1, 7).rotateZ(-Math.PI / 2).translate(0.5, 0.8, 0);
    this.logs = new THREE.InstancedMesh(logGeo, stumpMat, MAX_STUMPS);
    for (const mesh of [this.trees, this.conifers, this.stumps, this.logs]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    this.meshes = [this.trees, this.conifers, this.stumps, this.logs];
  }

  /** Advance the animations by `dt` real seconds and pick up new fellings (true if there were any). */
  update(dt: number): boolean {
    const w = this.world;
    const fresh = this.beavers.takeFellings();
    for (const f of fresh) {
      if (this.falling.length >= MAX_FALLING) break;
      const i = Math.round(f.y) * w.width + Math.round(f.x);
      const color = new THREE.Color();
      placeTree(w, f, f.kg, this.surfaceAt(i), this.d, color, f.type);
      const dir = new THREE.Vector3(Math.cos(f.angle), 0, Math.sin(f.angle));
      this.falling.push({
        matrix: this.d.matrix.clone(),
        conifer: f.type === CONIFER,
        color,
        base: this.d.position.clone(),
        // Rotating "up" about up × dir tips the tree toward dir.
        axis: new THREE.Vector3(dir.z, 0, -dir.x),
        t: 0,
      });
    }

    let n = 0;
    let nc = 0;
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const f = this.falling[k];
      f.t += dt;
      if (f.t > FALL_TIME + LIE_TIME) {
        this.falling.splice(k, 1);
        continue;
      }
      // Slow at first, then accelerating, like a tree going over.
      const s = Math.min(1, f.t / FALL_TIME);
      this.q.setFromAxisAngle(f.axis, (Math.PI / 2) * s * s);
      this.pivot.makeTranslation(f.base.x, f.base.y, f.base.z);
      this.m.makeRotationFromQuaternion(this.q);
      this.pivot.multiply(this.m);
      this.m.makeTranslation(-f.base.x, -f.base.y, -f.base.z);
      this.pivot.multiply(this.m).multiply(f.matrix);
      const mesh = f.conifer ? this.conifers : this.trees;
      const at = f.conifer ? nc++ : n++;
      mesh.setMatrixAt(at, this.pivot);
      mesh.setColorAt(at, f.color);
    }
    for (const [mesh, count] of [[this.trees, n], [this.conifers, nc]] as const) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    const dx = w.params.dx;
    let m = 0;
    let logs = 0;
    for (const s of this.beavers.stumps) {
      if (m >= MAX_STUMPS) break;
      const i = Math.round(s.y) * w.width + Math.round(s.x);
      const r = trunkRadius(s.kg);
      const ground = this.surfaceAt(i);
      this.d.position.set(sceneX(s.x, w.width, dx), ground - 0.05, sceneZ(s.y, w.height, dx));
      this.d.rotation.set(0, 0, 0);
      this.d.scale.set(r, STUMP_HEIGHT, r);
      this.d.updateMatrix();
      this.stumps.setMatrixAt(m++, this.d.matrix);
      // The trunk, while its wood hasn't rotted or washed away; it settles on the ground
      // (or the pond floor) along the line it fell.
      const mid = s.trunk[s.trunk.length >> 1];
      if (mid === undefined || w.rock[mid] * w.woodShare[mid] < LOG_LEFT) continue;
      const length = treeHeight(s.kg) * 0.6;
      const end = s.trunk[s.trunk.length - 1];
      const drop = Math.min(0, this.surfaceAt(end) - ground);
      // It slid off its stump as it went over.
      const off = 2 * r;
      this.d.position.set(sceneX(s.x + Math.cos(s.angle) * off, w.width, dx), ground - 0.1, sceneZ(s.y + Math.sin(s.angle) * off, w.height, dx));
      // Rotating about y by -angle points +x along (cos a, sin a) in the scene's (x, z).
      this.d.rotation.set(0, -s.angle, Math.atan2(drop, length));
      this.d.scale.set(length, r * 0.8, r * 0.8);
      this.d.updateMatrix();
      this.logs.setMatrixAt(logs++, this.d.matrix);
    }
    this.stumps.count = m;
    this.stumps.instanceMatrix.needsUpdate = true;
    this.logs.count = logs;
    this.logs.instanceMatrix.needsUpdate = true;
    return fresh.length > 0;
  }
}
