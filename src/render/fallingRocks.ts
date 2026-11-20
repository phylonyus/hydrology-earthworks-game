import * as THREE from "three";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";

/** A poured rock on its way down: the cells it tumbles through and how long it has been moving. */
export interface FlyingRock {
  path: number[];
  age: number;
  /** Per-rock variety in size and spin. */
  seed: number;
}

const MAX_FLYING = 512;
/** Seconds to fall from the hand to the ground. */
const FALL_TIME = 0.3;
/** Drop height above the ground (m). */
const DROP_HEIGHT = 2.5;
/** Tumbling speed along the path (cells per second). */
const ROLL_SPEED = 7;

/** Seconds from release until the rock comes to rest. */
export function flightTime(rock: FlyingRock): number {
  return FALL_TIME + (rock.path.length - 1) / ROLL_SPEED;
}

/** Draws poured rocks falling from the cursor and tumbling down to where they settle. */
export class FallingRocksView {
  readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();

  constructor(
    private readonly world: World,
    /** Rendered ground height per cell. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const geo = new THREE.IcosahedronGeometry(0.5, 0).scale(1.1, 0.75, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8c8983, roughness: 0.9, flatShading: true });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_FLYING);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  update(rocks: readonly FlyingRock[]): void {
    const w = this.world;
    const dx = w.params.dx;
    const d = this.dummy;
    let n = 0;
    for (const r of rocks) {
      if (n >= MAX_FLYING) break;
      const size = dx * (0.6 + 0.3 * r.seed);
      // Position along the path: falling onto the first cell, then rolling cell to cell.
      const s = Math.max(0, (r.age - FALL_TIME) * ROLL_SPEED);
      const k = Math.min(r.path.length - 1, Math.floor(s));
      const a = r.path[k];
      const b = r.path[Math.min(r.path.length - 1, k + 1)];
      const f = Math.min(1, s - k);
      const ax = a % w.width;
      const bx = b % w.width;
      const x = ax + (bx - ax) * f;
      const y = (a - ax) / w.width + ((b - bx) / w.width - (a - ax) / w.width) * f;
      const ground = this.surfaceAt(a) + (this.surfaceAt(b) - this.surfaceAt(a)) * f;
      const fall = Math.max(0, 1 - r.age / FALL_TIME);
      d.position.set(sceneX(x, w.width, dx), ground + size * 0.3 + DROP_HEIGHT * fall * fall, sceneZ(y, w.height, dx));
      d.rotation.set(r.age * 9 * (0.5 + r.seed), r.seed * 6, r.age * 5);
      d.scale.setScalar(size);
      d.updateMatrix();
      this.mesh.setMatrixAt(n++, d.matrix);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
