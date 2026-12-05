import { HABITAT, type SalmonSurvey } from "../src/sim/salmon";
import type { World } from "../src/sim/world";
import { writePng } from "./png";

type RGB = readonly [number, number, number];

/** One strip of the filmstrip: a colour per cell, read from the world as each frame is taken. */
export interface Panel {
  name: string;
  color: (i: number) => RGB;
}

/** Blue below zero, red above, white at zero: `v` scaled so ±1 is full colour. */
export function diverging(v: number): RGB {
  const t = Math.max(-1, Math.min(1, v));
  return t < 0 ? [255 * (1 + t), 255 * (1 + t), 255] : [255, 255 * (1 - t), 255 * (1 - t)];
}

/** Black through blue to white as `v` runs 0..1. */
export function ramp(v: number): RGB {
  const t = Math.max(0, Math.min(1, v));
  return t < 0.5 ? [0, 80 * t * 2, 255 * t * 2] : [255 * (t - 0.5) * 2, 80 + 175 * (t - 0.5) * 2, 255];
}

/**
 * The panels most debugging wants, given the world (and, on the salmon creek, a getter for the
 * latest survey):
 * - bed: ground change since the strip began (±1 m);
 * - depth: water depth (0–1.2 m);
 * - speed: flow speed (0–1.5 m/s), grey where dry;
 * - drag: plant Manning's n (0–0.2), green;
 * - fish: the salmon survey's path (teal), stopped (red), spawning (gold), near misses (blue too
 *   slow, magenta too fast, pale cyan too shallow, orange fine bed), pools (indigo).
 */
export function standardPanels(w: World, salmon?: () => SalmonSurvey | null): Panel[] {
  const ground0 = Float32Array.from({ length: w.cells }, (_, i) => w.ground(i));
  const panels: Panel[] = [
    { name: "bed", color: (i) => diverging(w.ground(i) - ground0[i]) },
    { name: "depth", color: (i) => (w.water[i] < 0.02 ? [40, 30, 20] : ramp(w.water[i] / 1.2)) },
    {
      name: "speed",
      color: (i) => (w.water[i] < 0.02 ? [60, 60, 60] : ramp(Math.hypot(w.vx[i], w.vy[i]) / 1.5)),
    },
    { name: "drag", color: (i) => [20, 20 + 235 * Math.min(1, w.plantRoughness[i] / 0.2), 20] },
  ];
  if (salmon) {
    panels.push({
      name: "fish",
      color: (i) => {
        const f = salmon();
        const wet = w.water[i] > 0.02;
        let c: RGB = wet ? [50, 80, 120] : [30, 30, 30];
        if (!f) return c;
        if (f.path[i] === 1) c = [40, 200, 190];
        if (f.habitat[i] === HABITAT.SLOW && f.path[i] !== 2) c = [40, 90, 255];
        if (f.habitat[i] === HABITAT.FAST && f.path[i] !== 2) c = [255, 50, 200];
        if (f.habitat[i] === HABITAT.SHALLOW && f.path[i] !== 2) c = [150, 240, 255];
        if (f.habitat[i] === HABITAT.FINE && f.path[i] !== 2) c = [255, 100, 15];
        if (f.habitat[i] === HABITAT.SPAWN) c = [240, 200, 40];
        if (f.habitat[i] === HABITAT.POOL && f.path[i] === 1) c = [80, 40, 180];
        if (f.path[i] === 2) c = [230, 50, 40];
        return c;
      },
    });
  }
  return panels;
}

/**
 * A filmstrip of the sim grid: each frame is a column, each panel a row, so one image shows how
 * every field evolved. `box` = [x0, y0, x1, y1] crops it; `zoom` scales each cell to zoom² pixels.
 */
export class Filmstrip {
  private readonly frames: Uint8Array[][] = [];
  readonly labels: string[] = [];
  constructor(
    private readonly w: World,
    private readonly panels: Panel[],
    private readonly box: readonly [number, number, number, number] = [0, 0, w.width, w.height],
    private readonly zoom = 1,
  ) {}

  /** Take a frame now. */
  capture(label = ""): void {
    const [x0, y0, x1, y1] = this.box;
    const W = this.w.width;
    this.frames.push(
      this.panels.map((p) => {
        const img = new Uint8Array((x1 - x0) * (y1 - y0) * 3);
        let o = 0;
        for (let y = y0; y < y1; y++)
          for (let x = x0; x < x1; x++) {
            const c = p.color(y * W + x);
            img[o++] = c[0];
            img[o++] = c[1];
            img[o++] = c[2];
          }
        return img;
      }),
    );
    this.labels.push(label);
  }

  /** Write the strip: frames left to right, panels top to bottom, a 2-pixel gap between. */
  write(path: string): void {
    const [x0, y0, x1, y1] = this.box;
    const fw = (x1 - x0) * this.zoom;
    const fh = (y1 - y0) * this.zoom;
    const GAP = 2;
    const cols = this.frames.length;
    const rows = this.panels.length;
    writePng(path, cols * (fw + GAP) - GAP, rows * (fh + GAP) - GAP, (px, py) => {
      const c = Math.floor(px / (fw + GAP));
      const r = Math.floor(py / (fh + GAP));
      const fx = px - c * (fw + GAP);
      const fy = py - r * (fh + GAP);
      if (fx >= fw || fy >= fh) return [255, 255, 255];
      const k = (Math.floor(fy / this.zoom) * (x1 - x0) + Math.floor(fx / this.zoom)) * 3;
      const img = this.frames[c][r];
      return [img[k], img[k + 1], img[k + 2]];
    });
  }
}
