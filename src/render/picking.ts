import * as THREE from "three";
import type { World } from "../sim/world";

export interface Pick {
  /** Fractional cell coordinates. */
  x: number;
  y: number;
  point: THREE.Vector3;
}

/** Intersect a ray with the terrain heightfield by marching then bisecting. */
export function pickTerrain(world: World, ray: THREE.Ray): Pick | null {
  const { width: W, height: H } = world;
  const dx = world.params.dx;
  const halfX = ((W - 1) / 2) * dx;
  const halfZ = ((H - 1) / 2) * dx;

  const groundAt = (p: THREE.Vector3): number | null => {
    const cx = Math.round(p.x / dx + (W - 1) / 2);
    const cy = Math.round(p.z / dx + (H - 1) / 2);
    if (cx < 0 || cy < 0 || cx >= W || cy >= H) return null;
    return world.ground(cy * W + cx);
  };

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < world.cells; i++) {
    const g = world.ground(i);
    if (g < lo) lo = g;
    if (g > hi) hi = g;
  }
  const box = new THREE.Box3(new THREE.Vector3(-halfX, lo - 1, -halfZ), new THREE.Vector3(halfX, hi + 1, halfZ));
  const entry = new THREE.Vector3();
  if (!ray.intersectBox(box, entry)) return null;

  const step = dx * 0.5;
  const p = entry.clone();
  const prev = entry.clone();
  const maxSteps = Math.ceil(((W + H) * dx * 2) / step);
  for (let s = 0; s < maxSteps; s++) {
    const g = groundAt(p);
    if (g === null) {
      if (s > 0) return null;
    } else if (p.y <= g) {
      // Bisect between prev (above) and p (below).
      const above = prev.clone();
      const below = p.clone();
      for (let k = 0; k < 10; k++) {
        const mid = above.clone().add(below).multiplyScalar(0.5);
        const gm = groundAt(mid);
        if (gm !== null && mid.y <= gm) below.copy(mid);
        else above.copy(mid);
      }
      return { x: below.x / dx + (W - 1) / 2, y: below.z / dx + (H - 1) / 2, point: below };
    }
    prev.copy(p);
    p.addScaledVector(ray.direction, step);
  }
  return null;
}
