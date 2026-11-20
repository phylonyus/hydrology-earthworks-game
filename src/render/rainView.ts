import * as THREE from "three";

const DROPS = 6000;
const FALL_SPEED = 28;
const STREAK = 0.9;

/** Falling rain streaks in a box around the camera target; density follows rain intensity. */
export class RainView {
  readonly lines: THREE.LineSegments;
  private readonly offsets: Float32Array;
  private readonly positions: Float32Array;
  private readonly material: THREE.LineBasicMaterial;

  constructor(extent: number) {
    this.offsets = new Float32Array(DROPS * 3);
    for (let k = 0; k < DROPS; k++) {
      this.offsets[k * 3] = (Math.random() - 0.5) * extent;
      this.offsets[k * 3 + 1] = Math.random() * 60;
      this.offsets[k * 3 + 2] = (Math.random() - 0.5) * extent;
    }
    this.positions = new Float32Array(DROPS * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.LineBasicMaterial({ color: 0xc8d8e8, transparent: true, opacity: 0.35, depthWrite: false });
    this.lines = new THREE.LineSegments(geo, this.material);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
  }

  /** `intensity` in [0, 1]; `dt` in real seconds; drops fall around `center`. */
  update(intensity: number, dt: number, center: THREE.Vector3): void {
    this.lines.visible = intensity > 0;
    if (!this.lines.visible) return;
    const count = Math.floor(DROPS * Math.min(1, intensity));
    const o = this.offsets;
    const p = this.positions;
    for (let k = 0; k < count; k++) {
      o[k * 3 + 1] -= FALL_SPEED * dt;
      if (o[k * 3 + 1] < 0) o[k * 3 + 1] += 60;
      const x = center.x + o[k * 3];
      const y = center.y - 10 + o[k * 3 + 1];
      const z = center.z + o[k * 3 + 2];
      p[k * 6] = x;
      p[k * 6 + 1] = y;
      p[k * 6 + 2] = z;
      p[k * 6 + 3] = x + 0.1;
      p[k * 6 + 4] = y + STREAK;
      p[k * 6 + 5] = z;
    }
    this.lines.geometry.setDrawRange(0, count * 2);
    this.lines.geometry.attributes.position.needsUpdate = true;
    this.material.opacity = 0.2 + 0.25 * Math.min(1, intensity);
  }
}
