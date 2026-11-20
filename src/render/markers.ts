import * as THREE from "three";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";

const RING_SEGMENTS = 64;
const LINE_SEGMENTS = 96;
const LIFT = 0.12;

function groundNear(world: World, x: number, y: number): number {
  const cx = Math.min(world.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(world.height - 1, Math.max(0, Math.round(y)));
  const i = cy * world.width + cx;
  return Math.max(world.ground(i), world.waterLevel(i));
}

/** Terrain-hugging overlays: the brush ring, cross-section line, and spring markers. */
export class Markers {
  readonly group = new THREE.Group();
  private readonly ring: THREE.LineLoop;
  private readonly section: THREE.Line;
  private readonly springs = new THREE.Group();
  private readonly springGeo = new THREE.ConeGeometry(0.6, 1.6, 12);
  private readonly springMat = new THREE.MeshStandardMaterial({ color: 0x3fa7d6, emissive: 0x0a3550, roughness: 0.4 });

  constructor(private readonly world: World) {
    const ringGeo = new THREE.BufferGeometry();
    ringGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(RING_SEGMENTS * 3), 3));
    this.ring = new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false }));
    this.ring.renderOrder = 10;
    this.ring.frustumCulled = false;
    this.ring.visible = false;

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(LINE_SEGMENTS * 3), 3));
    this.section = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xffd34d, depthTest: false }));
    this.section.renderOrder = 10;
    this.section.frustumCulled = false;
    this.section.visible = false;

    this.group.add(this.ring, this.section, this.springs);
  }

  showRing(x: number, y: number, radius: number, color: number): void {
    const w = this.world;
    const pos = this.ring.geometry.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < RING_SEGMENTS; k++) {
      const a = (k / RING_SEGMENTS) * Math.PI * 2;
      const px = x + Math.cos(a) * radius;
      const py = y + Math.sin(a) * radius;
      pos.setXYZ(k, sceneX(px, w.width, w.params.dx), groundNear(w, px, py) + LIFT, sceneZ(py, w.height, w.params.dx));
    }
    pos.needsUpdate = true;
    (this.ring.material as THREE.LineBasicMaterial).color.setHex(color);
    this.ring.visible = true;
  }

  hideRing(): void {
    this.ring.visible = false;
  }

  showSection(a: { x: number; y: number }, b: { x: number; y: number }): void {
    const w = this.world;
    const pos = this.section.geometry.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < LINE_SEGMENTS; k++) {
      const t = k / (LINE_SEGMENTS - 1);
      const px = a.x + (b.x - a.x) * t;
      const py = a.y + (b.y - a.y) * t;
      pos.setXYZ(k, sceneX(px, w.width, w.params.dx), groundNear(w, px, py) + LIFT, sceneZ(py, w.height, w.params.dx));
    }
    pos.needsUpdate = true;
    this.section.visible = true;
  }

  hideSection(): void {
    this.section.visible = false;
  }

  /** Rebuild spring markers to match the world's sources: each spring, and one for the inlet. */
  updateSprings(): void {
    const w = this.world;
    const inlets = w.sources.filter((s) => s.inlet);
    const mainInlet = inlets.reduce<(typeof inlets)[number] | null>((m, s) => (!m || (s.share ?? 1) > (m.share ?? 1) ? s : m), null);
    const shown = w.sources.filter((s) => !s.inlet || s === mainInlet);
    while (this.springs.children.length < shown.length) {
      const m = new THREE.Mesh(this.springGeo, this.springMat);
      m.rotation.x = Math.PI;
      m.castShadow = true;
      this.springs.add(m);
    }
    this.springs.children.forEach((m, k) => {
      const s = shown[k];
      m.visible = !!s;
      if (!s) return;
      m.position.set(sceneX(s.x, w.width, w.params.dx), groundNear(w, s.x, s.y) + 1.6, sceneZ(s.y, w.height, w.params.dx));
    });
  }
}
