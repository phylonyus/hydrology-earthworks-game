import * as THREE from "three";
import { hash2 } from "../sim/noise";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { VEG_DRY, VEG_LUSH } from "./palette";

/** Shrubs are considered on a coarser lattice than cells to keep instance counts modest. */
const SPACING = 2;
const MAX_PLANTS = 20000;
/** Cover needed before a lattice point can hold a shrub; denser cover fills more points. */
const MIN_COVER = 0.25;

/** Low-poly dryland shrubs (sage/saltbush-like clumps) scattered by the vegetation cover field. */
export class PlantView {
  readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(
    private readonly world: World,
    /** Rendered ground height per cell, so shrubs sit on the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    // A lumpy, slightly flattened clump: perturb an icosphere outward per vertex direction.
    const geo = new THREE.IcosahedronGeometry(0.5, 1);
    const pos = geo.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const x = pos.getX(v);
      const y = pos.getY(v);
      const z = pos.getZ(v);
      const k = 0.8 + 0.4 * hash2(Math.round(x * 50), Math.round(y * 50), Math.round(z * 50));
      pos.setXYZ(v, x * k, Math.max(-0.15, y * k), z * k);
    }
    geo.computeVertexNormals();
    geo.translate(0, 0.3, 0);
    geo.scale(1, 0.8, 1);
    const mat = new THREE.MeshStandardMaterial({ roughness: 1 });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PLANTS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  update(): void {
    const w = this.world;
    const { width: W, height: H } = w;
    const dx = w.params.dx;
    const d = this.dummy;
    const cap = w.params.moistureCapacity;
    let n = 0;
    for (let y = 0; y < H && n < MAX_PLANTS; y += SPACING) {
      for (let x = 0; x < W && n < MAX_PLANTS; x += SPACING) {
        // Jitter within the lattice cell, then read the field there.
        const jx = Math.min(W - 1, x + Math.floor(hash2(x, y, 1) * SPACING));
        const jy = Math.min(H - 1, y + Math.floor(hash2(x, y, 2) * SPACING));
        const i = jy * W + jx;
        const cover = w.cover[i];
        // Sparse cover keeps only some lattice points, so patches thin out at their edges.
        if (cover < MIN_COVER || hash2(x, y, 3) > (cover - MIN_COVER) * 2.2) continue;
        if (w.surfaceDepth(i) > 0.05 || w.rock[i] > 0.05) continue;

        const size = (0.55 + 0.6 * hash2(x, y, 4)) * (0.6 + 0.6 * cover);
        d.position.set(
          sceneX(jx + hash2(x, y, 5) - 0.5, W, dx),
          this.surfaceAt(i) - 0.05,
          sceneZ(jy + hash2(x, y, 6) - 0.5, H, dx),
        );
        d.rotation.set(0, hash2(x, y, 7) * Math.PI * 2, 0);
        d.scale.set(size * (0.9 + 0.3 * hash2(x, y, 8)), size, size);
        d.updateMatrix();
        this.mesh.setMatrixAt(n, d.matrix);

        const lush = Math.min(1, w.moisture[i] / cap);
        // Shrubs read a touch greyer and brighter than the ground tint (sage-like).
        const v = 1.05 + 0.25 * hash2(x, y, 9);
        const r = VEG_DRY[0] + (VEG_LUSH[0] - VEG_DRY[0]) * lush;
        const g = VEG_DRY[1] + (VEG_LUSH[1] - VEG_DRY[1]) * lush;
        const b = VEG_DRY[2] + (VEG_LUSH[2] - VEG_DRY[2]) * lush;
        this.color.setRGB(
          Math.min(1, (r * 0.85 + 0.08) * v),
          Math.min(1, (g * 0.85 + 0.1) * v),
          Math.min(1, (b * 0.85 + 0.08) * v),
          THREE.SRGBColorSpace,
        );
        this.mesh.setColorAt(n, this.color);
        n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
