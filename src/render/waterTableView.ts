import * as THREE from "three";
import type { Groundwater } from "../sim/groundwater";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";

/** Vertices every this many cells (the regional table is smooth; perched patches are not tiny). */
const STEP = 2;
const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;
/** Depth within which the shallowest roots (trees) reach water (m); coloured green. */
const ROOT_REACH = 4.5;

const vertexShader = /* glsl */ `
  attribute float depth;
  attribute float present;
  varying float vDepth;
  varying float vPresent;
  varying vec2 vXZ;
  void main() {
    vDepth = depth;
    vPresent = present;
    vXZ = position.xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uSpacing;
  uniform float uOpacity;
  uniform float uPerched;
  uniform float uRootReach;
  varying float vDepth;
  varying float vPresent;
  varying vec2 vXZ;
  vec3 depthColor(float d) {
    // Above ground (seeping out): cyan. Within tree roots: green. Deeper: blue, fading darker.
    if (d < 0.0) return vec3(0.35, 0.95, 1.0);
    if (d < uRootReach) return mix(vec3(0.45, 1.0, 0.55), vec3(0.2, 0.8, 0.6), d / uRootReach);
    return mix(vec3(0.25, 0.55, 1.0), vec3(0.15, 0.25, 0.7), clamp((d - uRootReach) / 6.0, 0.0, 1.0));
  }
  void main() {
    if (vPresent < 0.5) discard;
    vec2 g = abs(fract(vXZ / uSpacing + 0.5) - 0.5) * uSpacing;
    vec2 fw = fwidth(vXZ);
    float line = 1.0 - smoothstep(0.6, 1.6, min(g.x / fw.x, g.y / fw.y));
    vec3 col = uPerched > 0.5 ? vec3(0.4, 1.0, 0.95) : depthColor(vDepth);
    float alpha = (0.12 + 0.78 * line) * uOpacity;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Water tables drawn as see-through grids under the ground: the regional table coloured by
 * depth (green where tree roots reach it), and perched water in aqua where it exists. Each
 * grid is drawn twice, brightly where nothing is in front of it and faintly where it lies
 * behind the terrain, so it reads through the ground as an x-ray.
 */
export class WaterTableView {
  readonly group = new THREE.Group();
  private readonly regional: THREE.BufferGeometry;
  private readonly perched: THREE.BufferGeometry;
  private readonly nx: number;
  private readonly ny: number;

  constructor(
    private readonly world: World,
    private readonly groundwater: Groundwater,
  ) {
    this.nx = Math.floor((world.width - 1) / STEP) + 1;
    this.ny = Math.floor((world.height - 1) / STEP) + 1;
    this.regional = this.makeGrid();
    this.perched = this.makeGrid();
    this.addLayer(this.regional, 4, false);
    this.addLayer(this.perched, 2, true);
    this.group.visible = false;
  }

  get visible(): boolean {
    return this.group.visible;
  }
  set visible(on: boolean) {
    this.group.visible = on;
    if (on) this.update();
  }

  private makeGrid(): THREE.BufferGeometry {
    const { nx, ny } = this;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(nx * ny * 3), 3));
    geo.setAttribute("depth", new THREE.BufferAttribute(new Float32Array(nx * ny), 1));
    geo.setAttribute("present", new THREE.BufferAttribute(new Float32Array(nx * ny), 1));
    const index: number[] = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let k = 0; k < nx - 1; k++) {
        const a = j * nx + k;
        index.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
      }
    }
    geo.setIndex(index);
    return geo;
  }

  private addLayer(geo: THREE.BufferGeometry, spacing: number, perched: boolean): void {
    const make = (opacity: number, hidden: boolean) => {
      const mat = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: {
          uSpacing: { value: spacing * this.world.params.dx },
          uOpacity: { value: opacity },
          uPerched: { value: perched ? 1 : 0 },
          uRootReach: { value: ROOT_REACH },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      if (hidden) mat.depthFunc = THREE.GreaterDepth;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 10;
      this.group.add(mesh);
    };
    make(1, false);
    make(0.55, true);
  }

  /** Re-sample both tables (call when visible and the sim has moved on). */
  update(): void {
    if (!this.group.visible) return;
    const w = this.world;
    const gw = this.groundwater;
    const { nx, ny } = this;
    const dx = w.params.dx;
    const fill = (geo: THREE.BufferGeometry, perched: boolean) => {
      const pos = geo.getAttribute("position") as THREE.BufferAttribute;
      const depth = geo.getAttribute("depth") as THREE.BufferAttribute;
      const present = geo.getAttribute("present") as THREE.BufferAttribute;
      for (let j = 0; j < ny; j++) {
        for (let k = 0; k < nx; k++) {
          const x = Math.min(w.width - 1, k * STEP);
          const y = Math.min(w.height - 1, j * STEP);
          const i = y * w.width + x;
          const v = j * nx + k;
          const table = perched ? gw.perched.tableAt(i) : gw.headAt(i);
          const has = Number.isFinite(table);
          pos.setXYZ(v, sceneX(x, w.width, dx), has ? table : w.bedrock[i], sceneZ(y, w.height, dx));
          depth.setX(v, has ? w.ground(i) - table : 0);
          present.setX(v, has ? 1 : 0);
        }
      }
      if (perched) {
        // Vertices with no perched water sit at their neighbours' level, so the edge triangles
        // of a patch stay level instead of plunging toward bedrock.
        for (let v = 0; v < nx * ny; v++) {
          if (present.getX(v) > 0) continue;
          const k = v % nx;
          const j = (v - k) / nx;
          let sum = 0;
          let n = 0;
          for (const [dk, dj] of NEIGHBOURS) {
            const kk = k + dk;
            const jj = j + dj;
            if (kk < 0 || jj < 0 || kk >= nx || jj >= ny) continue;
            const u = jj * nx + kk;
            if (present.getX(u) > 0) {
              sum += pos.getY(u);
              n++;
            }
          }
          if (n > 0) pos.setY(v, sum / n);
        }
      }
      pos.needsUpdate = depth.needsUpdate = present.needsUpdate = true;
    };
    fill(this.regional, false);
    fill(this.perched, true);
  }

}
