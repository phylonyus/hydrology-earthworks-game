import * as THREE from "three";
import { hash2 } from "../sim/noise";
import { COBBLE } from "../sim/params";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";

const MAX_ROCKS = 60000;
/** Stones drawn per cell at most, and the rock thickness each one stands for (m). */
const MAX_STONES = 4;
const STONE_THICKNESS = 0.25;
/** Rock thicker than this gets a boulder drawn on it. */
const MIN_VISIBLE = 0.04;

/** Stable per-cell pseudo-random number in [0, 1). */
const hash = (i: number, salt: number) => hash2(i, 0, salt);

/** Instanced boulders on every cell carrying loose rock: one for a thin layer, a heap for a pile. */
export class RockView {
  readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(
    private readonly world: World,
    /** Rendered ground height per cell, so boulders sit on the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const geo = new THREE.IcosahedronGeometry(0.5, 1);
    // Squash and dent the base shape so instances read as stones, not balls.
    const pos = geo.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      const k = 0.85 + 0.3 * hash(Math.round((x + 1) * 97 + (y + 1) * 31 + (z + 1) * 7), 3);
      pos.setXYZ(v, x * k * 1.1, y * k * 0.7, z * k);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_ROCKS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
  }

  update(): void {
    const w = this.world;
    const { width: W, height: H } = w;
    const dx = w.params.dx;
    const d = this.dummy;
    let n = 0;
    for (let i = 0; i < w.cells && n < MAX_ROCKS; i++) {
      const r = w.rock[i];
      if (r < MIN_VISIBLE) {
        n = this.exposedCobbles(i, n);
        continue;
      }
      // Stones settle into the silt that fills the pile, until they are buried.
      const sink = w.rockFillFraction(i) * 0.45;
      const x = i % W;
      const y = (i - x) / W;
      // Thin rock is one boulder sized by thickness; thicker piles show a heap of stones.
      const stones = Math.min(MAX_STONES, Math.max(1, Math.round(r / STONE_THICKNESS)));
      for (let k = 0; k < stones && n < MAX_ROCKS; k++) {
        const salt = k * 16;
        const size =
          stones === 1
            ? dx * (0.75 + 0.5 * hash(i, 1)) * Math.min(1.25, 0.55 + r * 0.9)
            : dx * (0.6 + 0.35 * hash(i, 1 + salt));
        const spread = stones === 1 ? 0.4 : 0.8;
        d.position.set(
          sceneX(x + (hash(i, 2 + salt) - 0.5) * spread, W, dx),
          this.surfaceAt(i) - size * (0.22 + sink) - (k > 0 ? 0.1 + 0.2 * hash(i, 3 + salt) : 0),
          sceneZ(y + (hash(i, 4 + salt) - 0.5) * spread, H, dx),
        );
        d.rotation.set(hash(i, 5 + salt) * 0.6, hash(i, 6 + salt) * Math.PI * 2, hash(i, 7 + salt) * 0.6);
        d.scale.setScalar(size);
        d.updateMatrix();
        this.mesh.setMatrixAt(n, d.matrix);
        const shade = 0.36 + 0.2 * hash(i, 8 + salt);
        this.color.setRGB(shade * 1.02, shade, shade * 0.95);
        this.mesh.setColorAt(n, this.color);
        n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Stones of a buried rock pile showing where erosion has laid its cobble layer bare again. */
  private exposedCobbles(i: number, n: number): number {
    const w = this.world;
    const cobble = w.soil.topFrac(i, COBBLE);
    if (cobble < 0.25 || n >= MAX_ROCKS) return n;
    const { width: W, height: H } = w;
    const dx = w.params.dx;
    const x = i % W;
    const y = (i - x) / W;
    const d = this.dummy;
    const size = dx * (0.3 + 0.2 * hash(i, 11)) * Math.min(1, cobble * 1.4);
    d.position.set(sceneX(x + (hash(i, 12) - 0.5) * 0.6, W, dx), this.surfaceAt(i) - size * 0.45, sceneZ(y + (hash(i, 13) - 0.5) * 0.6, H, dx));
    d.rotation.set(hash(i, 14) * 0.6, hash(i, 15) * Math.PI * 2, hash(i, 16) * 0.6);
    d.scale.setScalar(size);
    d.updateMatrix();
    this.mesh.setMatrixAt(n, d.matrix);
    const shade = 0.4 + 0.15 * hash(i, 17);
    this.color.setRGB(shade * 1.02, shade, shade * 0.95);
    this.mesh.setColorAt(n, this.color);
    return n + 1;
  }
}
