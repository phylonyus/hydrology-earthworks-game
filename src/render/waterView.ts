import * as THREE from "three";
import type { World } from "../sim/world";
import { bsplineGlsl, HeightTexture, heightfieldGlsl, makeGridGeometry } from "./heightfieldGeometry";

/** How far below ground the surface sits away from water, so it stays hidden. */
const DRY_SINK = 0.08;

const vertexShader = /* glsl */ `
  ${heightfieldGlsl}
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vec3 hf = sampleHeightfield(position.xz);
    vec4 world = modelMatrix * vec4(position.x, hf.x, position.z, 1.0);
    vWorldPos = world.xyz;
    vNormal = normalize(mat3(modelMatrix) * vec3(-hf.y, 1.0, -hf.z));
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uLight;
  /** 1 while an overlay is on: the water draws as a faint film so the ground's colours show. */
  uniform float uOverlay;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyColor;
  uniform sampler2D uInfoTex;
  ${bsplineGlsl}
  varying vec2 vUv;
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
    // Depth, flow and turbidity are filtered per pixel, so shorelines and foam don't follow the grid.
    vec4 info = bsplineSample(uInfoTex, vUv);
    float vDepth = info.r;
    vec2 vFlow = info.gb;
    float vTurbidity = info.a;
    if (vDepth < 0.0005) discard;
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
    float edge = smoothstep(0.0005, 0.04, vDepth);
    float alpha = edge * mix(0.62, 0.95, max(depthT, clamp(vTurbidity * 10.0, 0.0, 1.0)));
    alpha = max(alpha, foam * edge);
    // Overlay on: a faint clear film, with a brighter line along the shore so it still reads.
    float shore = edge * (1.0 - smoothstep(0.04, 0.12, vDepth));
    vec3 film = mix(uSkyColor, vec3(1.0), 0.3) * uLight + uSunColor * spec;
    lit = mix(lit, film, uOverlay);
    alpha = mix(alpha, max(0.1 * edge + 0.3 * spec, 0.45 * shore), uOverlay);
    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/**
 * Translucent water surface with depth tint, turbidity, flow-advected ripples, and foam.
 * The surface is a smooth GPU-displaced heightfield; under dry cells next to water it continues
 * at the neighbouring water level, so shorelines are where the flat surface meets the terrain.
 */
export class WaterView {
  readonly mesh: THREE.Mesh;
  private readonly surface: HeightTexture;
  private readonly info: Float32Array;
  private readonly infoTex: THREE.DataTexture;
  private readonly material: THREE.ShaderMaterial;

  constructor(
    private readonly world: World,
    sunDir: THREE.Vector3,
  ) {
    const { width, height, params, cells } = world;
    this.surface = new HeightTexture(width, height, params.dx);
    this.info = new Float32Array(cells * 4);
    this.infoTex = new THREE.DataTexture(this.info, width, height, THREE.RGBAFormat, THREE.FloatType);
    this.infoTex.magFilter = THREE.LinearFilter;
    this.infoTex.minFilter = THREE.LinearFilter;
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        ...this.surface.uniforms,
        uInfoTex: { value: this.infoTex },
        uTime: { value: 0 },
        uLight: { value: 1 },
        uOverlay: { value: 0 },
        uSunDir: { value: sunDir.clone().normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.96, 0.88) },
        uSkyColor: { value: new THREE.Color(0.7, 0.82, 0.92) },
      },
    });
    this.mesh = new THREE.Mesh(makeGridGeometry(width, height, params.dx), this.material);
    this.mesh.renderOrder = 1;
  }

  /** Advance ripple and foam animation (cheap; runs every frame, even when paused). */
  animate(time: number, light: number): void {
    this.material.uniforms.uTime.value = time;
    this.material.uniforms.uLight.value = light;
  }

  /** Draw the water as a faint film (while an overlay is on), or as water. */
  setFilm(on: boolean): void {
    this.material.uniforms.uOverlay.value = on ? 1 : 0;
  }

  /** Rebuild the surface from the world state. */
  update(): void {
    const w = this.world;
    const { width: W, height: H } = w;
    const dry = w.params.dryDepth;
    const info = this.info;
    for (let i = 0; i < w.cells; i++) {
      const h = w.surfaceDepth(i);
      const water = w.water[i];
      info[i * 4] = h > dry ? h : 0;
      info[i * 4 + 1] = w.vx[i];
      info[i * 4 + 2] = w.vy[i];
      info[i * 4 + 3] = water > dry ? w.suspendedLoad(i) / water : 0;
    }
    this.surface.update((i) => {
      if (info[i * 4] > 0) return w.waterLevel(i);
      // Dry: extend the highest neighbouring water level under the bank, else sink below ground.
      const x = i % W;
      const y = (i - x) / W;
      let level = -Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (info[j * 4] > 0) level = Math.max(level, w.waterLevel(j));
        }
      }
      return level > -Infinity ? level : w.ground(i) - DRY_SINK;
    });
    this.infoTex.needsUpdate = true;
  }
}
