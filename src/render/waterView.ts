import * as THREE from "three";
import type { World } from "../sim/world";
import { HeightfieldGeometry } from "./heightfieldGeometry";

/** How far below ground dry water vertices sit, so shorelines fade out instead of z-fighting. */
const DRY_SINK = 0.08;

const vertexShader = /* glsl */ `
  attribute float aDepth;
  attribute vec2 aFlow;
  attribute float aTurbidity;
  varying float vDepth;
  varying vec2 vFlow;
  varying float vTurbidity;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  #include <fog_pars_vertex>
  void main() {
    vDepth = aDepth;
    vFlow = aFlow;
    vTurbidity = aTurbidity;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uLight;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyColor;
  varying float vDepth;
  varying vec2 vFlow;
  varying float vTurbidity;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  #include <common>
  #include <fog_pars_fragment>

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float ripples(vec2 p) { return vnoise(p) * 0.6 + vnoise(p * 2.7 + 13.0) * 0.4; }

  /** Flow-mapped noise: two phases offset along the flow, crossfaded to hide resets. */
  float flowNoise(vec2 p, vec2 flow, float scale) {
    float t = uTime * 0.6;
    float p0 = fract(t), p1 = fract(t + 0.5);
    float w = abs(p0 - 0.5) * 2.0;
    float a = ripples((p - flow * p0 * 1.6) * scale);
    float b = ripples((p - flow * p1 * 1.6) * scale + 7.3);
    return mix(a, b, w);
  }

  void main() {
    if (vDepth < 0.002) discard;
    float speed = length(vFlow);
    float depthT = 1.0 - exp(-vDepth * 1.6);

    vec3 shallow = vec3(0.16, 0.5, 0.58);
    vec3 deep = vec3(0.02, 0.14, 0.28);
    vec3 muddy = vec3(0.42, 0.3, 0.16);
    vec3 col = mix(shallow, deep, depthT);
    col = mix(col, muddy, clamp(vTurbidity * 14.0, 0.0, 0.85));

    // Ripple normal perturbation from flow-advected noise.
    vec2 p = vWorldPos.xz;
    float e = 0.15;
    float n0 = flowNoise(p, vFlow, 1.3);
    float nx = flowNoise(p + vec2(e, 0.0), vFlow, 1.3);
    float nz = flowNoise(p + vec2(0.0, e), vFlow, 1.3);
    float bump = 0.15 + min(speed, 2.0) * 0.35;
    vec3 n = normalize(vNormal + vec3(n0 - nx, 0.0, n0 - nz) * bump / e * 0.2);

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float ndl = max(dot(n, uSunDir), 0.0);
    vec3 h = normalize(uSunDir + viewDir);
    float spec = pow(max(dot(n, h), 0.0), 120.0) * 1.4;
    float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 4.0);

    vec3 lit = col * (0.45 + 0.55 * ndl) * uSunColor;
    lit = mix(lit, uSkyColor * 0.8, fresnel * 0.35) + uSunColor * spec;

    // Whitewater where flow is fast.
    float foamN = flowNoise(p, vFlow, 3.1);
    float foam = smoothstep(0.55, 0.85, foamN) * smoothstep(1.0, 2.4, speed);
    lit = mix(lit, vec3(0.95), foam * 0.85);

    lit *= uLight;
    float edge = smoothstep(0.002, 0.05, vDepth);
    float alpha = edge * mix(0.62, 0.95, max(depthT, clamp(vTurbidity * 10.0, 0.0, 1.0)));
    alpha = max(alpha, foam * edge);
    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/** Translucent water surface with depth tint, turbidity, flow-advected ripples, and foam. */
export class WaterView {
  readonly mesh: THREE.Mesh;
  private readonly grid: HeightfieldGeometry;
  private readonly depth: Float32Array;
  private readonly flow: Float32Array;
  private readonly turbidity: Float32Array;
  private readonly material: THREE.ShaderMaterial;

  constructor(
    private readonly world: World,
    sunDir: THREE.Vector3,
  ) {
    const { width, height, params, cells } = world;
    this.grid = new HeightfieldGeometry(width, height, params.dx);
    this.depth = new Float32Array(cells);
    this.flow = new Float32Array(cells * 2);
    this.turbidity = new Float32Array(cells);
    this.grid.addAttribute("aDepth", this.depth, 1);
    this.grid.addAttribute("aFlow", this.flow, 2);
    this.grid.addAttribute("aTurbidity", this.turbidity, 1);
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          uTime: { value: 0 },
          uLight: { value: 1 },
          uSunDir: { value: sunDir.clone().normalize() },
          uSunColor: { value: new THREE.Color(1.0, 0.96, 0.88) },
          uSkyColor: { value: new THREE.Color(0.7, 0.82, 0.92) },
        },
      ]),
    });
    this.mesh = new THREE.Mesh(this.grid.geometry, this.material);
    this.mesh.renderOrder = 1;
  }

  /** Advance ripple and foam animation (cheap; runs every frame, even when paused). */
  animate(time: number, light: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uLight.value = light;
  }

  /** Rebuild the surface from the world state. */
  update(): void {
    const w = this.world;
    const dry = w.params.dryDepth;
    for (let i = 0; i < w.cells; i++) {
      const h = w.surfaceDepth(i);
      this.depth[i] = h;
      this.flow[i * 2] = w.vx[i];
      this.flow[i * 2 + 1] = w.vy[i];
      const water = w.water[i];
      this.turbidity[i] =
        water > dry ? (w.sediment[i * 3] + w.sediment[i * 3 + 1] + w.sediment[i * 3 + 2]) / water : 0;
    }
    this.grid.update((i) => (this.depth[i] > dry ? w.waterLevel(i) : w.ground(i) - DRY_SINK));
    const g = this.grid.geometry.attributes;
    g.aDepth.needsUpdate = true;
    g.aFlow.needsUpdate = true;
    g.aTurbidity.needsUpdate = true;
  }
}
