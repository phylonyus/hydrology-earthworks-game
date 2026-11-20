import * as THREE from "three";

/**
 * Grid geometry with one vertex per simulation cell. World cell (x, y) maps to
 * scene (X, Z) centred on the origin; elevation is scene Y.
 */
export class HeightfieldGeometry {
  readonly geometry = new THREE.BufferGeometry();
  readonly positions: Float32Array;
  readonly normals: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly dx: number,
  ) {
    const n = width * height;
    this.positions = new Float32Array(n * 3);
    this.normals = new Float32Array(n * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = (y * width + x) * 3;
        this.positions[v] = sceneX(x, width, dx);
        this.positions[v + 2] = sceneZ(y, height, dx);
      }
    }
    const index = new Uint32Array((width - 1) * (height - 1) * 6);
    let k = 0;
    for (let y = 0; y < height - 1; y++) {
      for (let x = 0; x < width - 1; x++) {
        const a = y * width + x;
        const b = a + 1;
        const c = a + width;
        const d = c + 1;
        index[k++] = a;
        index[k++] = c;
        index[k++] = b;
        index[k++] = b;
        index[k++] = c;
        index[k++] = d;
      }
    }
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setAttribute("position", dynamicAttr(this.positions, 3));
    this.geometry.setAttribute("normal", dynamicAttr(this.normals, 3));
    const half = (Math.max(width, height) * dx) / 2;
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), half * 1.6);
  }

  /** Set vertex heights from `heightOf(i)` and recompute normals. */
  update(heightOf: (i: number) => number): void {
    const { width: W, height: H, positions: p, normals: nm } = this;
    for (let i = 0; i < W * H; i++) p[i * 3 + 1] = heightOf(i);
    const dx = this.dx;
    for (let y = 0; y < H; y++) {
      const yu = y > 0 ? y - 1 : y;
      const yd = y < H - 1 ? y + 1 : y;
      for (let x = 0; x < W; x++) {
        const xl = x > 0 ? x - 1 : x;
        const xr = x < W - 1 ? x + 1 : x;
        const dhdx = (p[(y * W + xr) * 3 + 1] - p[(y * W + xl) * 3 + 1]) / ((xr - xl) * dx);
        const dhdz = (p[(yd * W + x) * 3 + 1] - p[(yu * W + x) * 3 + 1]) / ((yd - yu) * dx);
        const len = Math.hypot(dhdx, 1, dhdz);
        const v = (y * W + x) * 3;
        nm[v] = -dhdx / len;
        nm[v + 1] = 1 / len;
        nm[v + 2] = -dhdz / len;
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.normal.needsUpdate = true;
  }

  addAttribute(name: string, data: Float32Array, itemSize: number): THREE.BufferAttribute {
    const attr = dynamicAttr(data, itemSize);
    this.geometry.setAttribute(name, attr);
    return attr;
  }
}

export function sceneX(x: number, width: number, dx: number): number {
  return (x - (width - 1) / 2) * dx;
}

export function sceneZ(y: number, height: number, dx: number): number {
  return (y - (height - 1) / 2) * dx;
}

function dynamicAttr(data: Float32Array, itemSize: number): THREE.BufferAttribute {
  const attr = new THREE.BufferAttribute(data, itemSize);
  attr.setUsage(THREE.DynamicDrawUsage);
  return attr;
}
