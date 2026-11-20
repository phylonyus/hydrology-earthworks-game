import * as THREE from "three";

/**
 * Rendering of simulation heightfields at a finer resolution than the simulation grid.
 *
 * Heights are uploaded as a float texture each frame. A static mesh with SUBDIVISIONS vertices per
 * cell is displaced on the GPU by Catmull-Rom interpolation of that texture, and normals come from
 * the spline's analytic derivative. This hides the 1 m grid (no faceting or diagonal
 * checkerboarding) without making the simulation any finer. Because the spline interpolates,
 * the rendered surface matches the simulation exactly at cell centres (dam crests keep their height).
 */

/** Mesh vertices per simulation cell along each axis. */
const SUBDIVISIONS = 2;

/**
 * GLSL: `vec4 bsplineSample(sampler2D tex, vec2 uv)`, a cubic B-spline lookup of a per-cell
 * field from four hardware-filtered taps. Plain linear filtering of 1 m cells shows the grid as
 * squares and staircase edges along any boundary that isn't axis-aligned; the B-spline is
 * C2-smooth, so colour and water boundaries curve with the terrain. It slightly softens values
 * (unlike Catmull-Rom it doesn't pass through them), which suits colours, not heights.
 */
export const bsplineGlsl = /* glsl */ `
  vec4 bsplineSample(sampler2D tex, vec2 uv) {
    vec2 size = vec2(textureSize(tex, 0));
    vec2 st = uv * size - 0.5;
    vec2 i = floor(st);
    vec2 f = st - i;
    vec2 f2 = f * f;
    vec2 f3 = f2 * f;
    vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
    vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
    vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
    vec2 w3 = f3 / 6.0;
    vec2 g0 = w0 + w1;
    vec2 g1 = w2 + w3;
    // Each pair of taps folds into one bilinear fetch placed between them.
    vec2 c0 = (i - 0.5 + w1 / g0) / size;
    vec2 c1 = (i + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * texture(tex, vec2(c0.x, c0.y)) + g1.x * texture(tex, vec2(c1.x, c0.y))) +
           g1.y * (g0.x * texture(tex, vec2(c0.x, c1.y)) + g1.x * texture(tex, vec2(c1.x, c1.y)));
  }
`;

/** GLSL: uniforms and `vec3 sampleHeightfield(vec2 scenePosXZ)` returning (height, dh/dX, dh/dZ). */
export const heightfieldGlsl = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform vec2 uGridSize;
  uniform float uCellSize;

  // Catmull-Rom: interpolates (passes through every cell's height), C1-continuous.
  vec4 splineWeights(float t) {
    float t2 = t * t;
    float t3 = t2 * t;
    return vec4(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2) * 0.5;
  }
  vec4 splineDerivs(float t) {
    float t2 = t * t;
    return vec4(-3.0 * t2 + 4.0 * t - 1.0, 9.0 * t2 - 10.0 * t, -9.0 * t2 + 8.0 * t + 1.0, 3.0 * t2 - 2.0 * t) * 0.5;
  }

  vec3 sampleHeightfield(vec2 xz) {
    vec2 c = xz / uCellSize + (uGridSize - 1.0) * 0.5;
    vec2 f = floor(c);
    vec2 t = c - f;
    vec4 wx = splineWeights(t.x), wy = splineWeights(t.y);
    vec4 dx = splineDerivs(t.x), dy = splineDerivs(t.y);
    ivec2 base = ivec2(f) - 1;
    ivec2 hi = ivec2(uGridSize) - 1;
    float h = 0.0, hx = 0.0, hy = 0.0;
    for (int j = 0; j < 4; j++) {
      for (int i = 0; i < 4; i++) {
        float s = texelFetch(uHeightTex, clamp(base + ivec2(i, j), ivec2(0), hi), 0).r;
        h += s * wx[i] * wy[j];
        hx += s * dx[i] * wy[j];
        hy += s * wx[i] * dy[j];
      }
    }
    return vec3(h, hx / uCellSize, hy / uCellSize);
  }
`;

/** A W×H float texture of per-cell heights, plus the uniforms the GLSL above needs. */
export class HeightTexture {
  readonly data: Float32Array;
  readonly texture: THREE.DataTexture;
  readonly uniforms: Record<string, THREE.IUniform>;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly dx: number,
  ) {
    this.data = new Float32Array(width * height);
    this.texture = new THREE.DataTexture(this.data, width, height, THREE.RedFormat, THREE.FloatType);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.uniforms = {
      uHeightTex: { value: this.texture },
      uGridSize: { value: new THREE.Vector2(width, height) },
      uCellSize: { value: dx },
    };
  }

  update(heightOf: (i: number) => number): void {
    const d = this.data;
    for (let i = 0; i < d.length; i++) d[i] = heightOf(i);
    this.texture.needsUpdate = true;
  }
}

/**
 * Patch a built-in material so its vertices are displaced by a HeightTexture, with normals from
 * the spline. Works for lit materials and for depth materials used in shadow passes.
 */
export function displaceByHeightfield(material: THREE.Material, heights: HeightTexture, chain?: (shader: THREE.WebGLProgramParametersWithUniforms) => void): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, heights.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${heightfieldGlsl}`)
      .replace(
        "#include <beginnormal_vertex>",
        "vec3 hfSample = sampleHeightfield(position.xz);\nvec3 objectNormal = normalize(vec3(-hfSample.y, 1.0, -hfSample.z));",
      )
      .replace("#include <begin_vertex>", "vec3 transformed = vec3(position.x, sampleHeightfield(position.xz).x, position.z);");
    chain?.(shader);
  };
}

/** Flat grid in the XZ plane covering cell centres, SUBDIVISIONS vertices per cell, with cell UVs. */
export function makeGridGeometry(width: number, height: number, dx: number): THREE.BufferGeometry {
  const nx = (width - 1) * SUBDIVISIONS + 1;
  const nz = (height - 1) * SUBDIVISIONS + 1;
  const pos = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const cx = i / SUBDIVISIONS;
      const cy = j / SUBDIVISIONS;
      const v = j * nx + i;
      pos[v * 3] = sceneX(cx, width, dx);
      pos[v * 3 + 2] = sceneZ(cy, height, dx);
      // UVs address texel centres so linear filtering lines up with cells.
      uv[v * 2] = (cx + 0.5) / width;
      uv[v * 2 + 1] = (cy + 0.5) / height;
    }
  }
  const index = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      // Alternate the diagonal so no direction is favoured.
      if ((i + j) % 2 === 0) index.set([a, c, b, b, c, d], k);
      else index.set([a, c, d, a, d, b], k);
      k += 6;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nx * nz * 3).fill(0), 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  const half = (Math.max(width, height) * dx) / 2;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), half * 1.6);
  return geo;
}

export function sceneX(x: number, width: number, dx: number): number {
  return (x - (width - 1) / 2) * dx;
}

export function sceneZ(y: number, height: number, dx: number): number {
  return (y - (height - 1) / 2) * dx;
}
