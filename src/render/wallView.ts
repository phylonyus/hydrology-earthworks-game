import * as THREE from "three";
import type { World } from "../sim/world";
import { sceneX, sceneZ } from "./heightfieldGeometry";
import { drawColumn } from "./strata";

const TEX_HEIGHT = 512;

interface Wall {
  cells: number[];
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  geometry: THREE.BufferGeometry;
}

/**
 * Diorama-style side walls showing the stratigraphy along each map edge,
 * so the soil layers (and later the deposits) are visible from any angle.
 */
export class WallView {
  readonly group = new THREE.Group();
  private readonly walls: Wall[] = [];
  private readonly zMin: number;
  private readonly zMax: number;

  constructor(
    private readonly world: World,
    /** Rendered ground height per cell, so wall tops meet the smoothed terrain. */
    private readonly surfaceAt: (i: number) => number,
  ) {
    const { width: W, height: H } = world;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < world.cells; i++) {
      lo = Math.min(lo, world.bedrock[i]);
      hi = Math.max(hi, world.ground(i));
    }
    this.zMin = lo - 1.5;
    this.zMax = hi + 4;

    const row = (y: number) => Array.from({ length: W }, (_, x) => y * W + x);
    const col = (x: number) => Array.from({ length: H }, (_, y) => y * W + x);
    // Order cells so each wall's front face points outward.
    this.addWall(row(0).reverse(), [0, 0, -1]);
    this.addWall(row(H - 1), [0, 0, 1]);
    this.addWall(col(0), [-1, 0, 0]);
    this.addWall(col(W - 1).reverse(), [1, 0, 0]);
  }

  private addWall(cells: number[], normal: [number, number, number]): void {
    const canvas = document.createElement("canvas");
    canvas.width = cells.length;
    canvas.height = TEX_HEIGHT;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;

    const n = cells.length;
    const pos = new Float32Array(n * 2 * 3);
    const uv = new Float32Array(n * 2 * 2);
    const nrm = new Float32Array(n * 2 * 3);
    const { width: W, height: H, params } = this.world;
    for (let k = 0; k < n; k++) {
      const i = cells[k];
      const x = i % W;
      const y = (i - x) / W;
      // Push the wall half a cell outward so it meets the terrain edge.
      const X = sceneX(x + normal[0] * 0.5, W, params.dx);
      const Z = sceneZ(y + normal[2] * 0.5, H, params.dx);
      for (let t = 0; t < 2; t++) {
        const v = (k * 2 + t) * 3;
        pos[v] = X;
        pos[v + 2] = Z;
        nrm[v] = normal[0];
        nrm[v + 1] = normal[1];
        nrm[v + 2] = normal[2];
        uv[(k * 2 + t) * 2] = (k + 0.5) / n;
      }
    }
    const index: number[] = [];
    for (let k = 0; k < n - 1; k++) {
      const a = k * 2; // bottom
      const b = a + 1; // top
      const c = a + 2;
      const d = a + 3;
      index.push(a, c, b, b, c, d);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    geometry.setIndex(index);

    // Partly self-lit so walls facing away from the sun still read as a diorama cutaway.
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 1,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0.45,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.walls.push({ cells, canvas, texture, geometry });
  }

  update(): void {
    const span = this.zMax - this.zMin;
    const toV = (z: number) => (z - this.zMin) / span;
    const toPy = (z: number) => TEX_HEIGHT * (1 - toV(z));
    for (const wall of this.walls) {
      const ctx = wall.canvas.getContext("2d")!;
      ctx.clearRect(0, 0, wall.canvas.width, TEX_HEIGHT);
      const pos = wall.geometry.attributes.position as THREE.BufferAttribute;
      const uv = wall.geometry.attributes.uv as THREE.BufferAttribute;
      wall.cells.forEach((i, k) => {
        drawColumn(ctx, this.world, i, k, 1, toPy, TEX_HEIGHT, false);
        const top = this.surfaceAt(i);
        pos.setY(k * 2, this.zMin);
        pos.setY(k * 2 + 1, top);
        uv.setY(k * 2, 0);
        uv.setY(k * 2 + 1, toV(top));
      });
      pos.needsUpdate = true;
      uv.needsUpdate = true;
      wall.texture.needsUpdate = true;
    }
  }
}
