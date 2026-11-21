import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Beavers, Colony } from "../sim/beavers";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";

const MAX_SHOWN = 32;
/** Swimming speed (m/s) and how far from home a beaver roams (cells). */
const SPEED = 0.7;
const ROAM = 15;
/** Water a beaver will swim in (m). */
const SWIM_DEPTH = 0.25;

interface Swimmer {
  colony: Colony;
  x: number;
  y: number;
  tx: number;
  ty: number;
  heading: number;
  phase: number;
}

/** A beaver: body, head and a flat tail, pointing along +x. */
function beaverGeometry(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.5, 10, 8).scale(0.55, 0.3, 0.32);
  const head = new THREE.SphereGeometry(0.5, 8, 6).scale(0.22, 0.18, 0.2).translate(0.32, 0.04, 0);
  const tail = new THREE.BoxGeometry(0.32, 0.03, 0.16).translate(-0.4, -0.02, 0);
  const parts = [body, head, tail].map((g) => {
    g.deleteAttribute("uv");
    return g.index ? g.toNonIndexed() : g;
  });
  return mergeGeometries(parts)!;
}

/** Beavers swimming about their ponds. Purely visual: it follows the simulation's colonies. */
export class BeaverView {
  readonly mesh: THREE.InstancedMesh;
  private readonly swimmers: Swimmer[] = [];
  private readonly dummy = new THREE.Object3D();

  constructor(
    private readonly world: World,
    private readonly beavers: Beavers,
  ) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x5a3b24, roughness: 0.8 });
    this.mesh = new THREE.InstancedMesh(beaverGeometry(), mat, MAX_SHOWN);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  update(dt: number): void {
    const w = this.world;
    this.syncSwimmers();
    const d = this.dummy;
    let n = 0;
    for (const s of this.swimmers) {
      const dx = s.tx - s.x;
      const dy = s.ty - s.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.3) this.pickTarget(s);
      else {
        const step = Math.min(dist, (SPEED / w.params.dx) * dt);
        s.x += (dx / dist) * step;
        s.y += (dy / dist) * step;
        // Turn smoothly toward the heading of travel.
        const want = Math.atan2(dy, dx);
        let turn = want - s.heading;
        turn = Math.atan2(Math.sin(turn), Math.cos(turn));
        s.heading += turn * Math.min(1, dt * 3);
      }
      s.phase += dt;
      const i = Math.round(s.y) * w.width + Math.round(s.x);
      if (w.surfaceDepth(i) < SWIM_DEPTH * 0.5 || n >= MAX_SHOWN) continue;
      d.position.set(sceneX(s.x, w.width, w.params.dx), w.waterLevel(i) - 0.06 + 0.02 * Math.sin(s.phase * 4), sceneZ(s.y, w.height, w.params.dx));
      d.rotation.set(0, -s.heading, 0);
      d.scale.setScalar(1.3);
      d.updateMatrix();
      this.mesh.setMatrixAt(n++, d.matrix);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** One swimmer per beaver up to four a family; drop those whose family has gone. */
  private syncSwimmers(): void {
    const colonies = this.beavers.colonies;
    for (let k = this.swimmers.length - 1; k >= 0; k--) if (!colonies.includes(this.swimmers[k].colony)) this.swimmers.splice(k, 1);
    for (const c of colonies) {
      const have = this.swimmers.filter((s) => s.colony === c).length;
      for (let k = have; k < Math.min(4, c.size); k++) {
        const x = c.pond % this.world.width;
        const y = (c.pond - x) / this.world.width;
        const s: Swimmer = { colony: c, x, y, tx: x, ty: y, heading: Math.random() * 6.28, phase: Math.random() * 10 };
        this.pickTarget(s);
        this.swimmers.push(s);
      }
    }
  }

  /** Somewhere in the pond within roaming range of home, deep enough to swim. */
  private pickTarget(s: Swimmer): void {
    const w = this.world;
    const hx = s.colony.pond % w.width;
    const hy = (s.colony.pond - hx) / w.width;
    for (let tries = 0; tries < 12; tries++) {
      const x = Math.round(hx + (Math.random() * 2 - 1) * ROAM);
      const y = Math.round(hy + (Math.random() * 2 - 1) * ROAM);
      if (x < 0 || y < 0 || x >= w.width || y >= w.height) continue;
      if (w.surfaceDepth(y * w.width + x) >= SWIM_DEPTH) {
        s.tx = x;
        s.ty = y;
        return;
      }
    }
    s.tx = hx;
    s.ty = hy;
  }
}
