import { drawColumn } from "../render/strata";
import type { Groundwater } from "../sim/groundwater";
import type { World } from "../sim/world";

export interface CellPoint {
  x: number;
  y: number;
}

/** 2D panel drawing the stratigraphy, rock, water and water tables along a line across the map. */
export class CrossSectionPanel {
  private readonly panel = document.getElementById("section-panel")!;
  private readonly canvas = document.getElementById("section-canvas") as HTMLCanvasElement;
  private readonly exaggeration = document.getElementById("section-vx")!;
  private line: [CellPoint, CellPoint] | null = null;

  constructor(
    private readonly world: World,
    private readonly groundwater: Groundwater,
    onClose: () => void,
  ) {
    document.getElementById("btn-close-section")!.addEventListener("click", () => {
      this.hide();
      onClose();
    });
  }

  get visible(): boolean {
    return this.line !== null;
  }

  show(a: CellPoint, b: CellPoint): void {
    this.line = [a, b];
    this.panel.classList.remove("hidden");
    this.draw();
  }

  hide(): void {
    this.line = null;
    this.panel.classList.add("hidden");
  }

  draw(): void {
    if (!this.line) return;
    const [a, b] = this.line;
    const w = this.world;
    const ctx = this.canvas.getContext("2d")!;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const lengthCells = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    const samples = Math.min(cw, Math.max(2, Math.ceil(lengthCells * 4)));

    const cells: number[] = [];
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < samples; k++) {
      const t = k / (samples - 1);
      const x = Math.min(w.width - 1, Math.max(0, Math.round(a.x + (b.x - a.x) * t)));
      const y = Math.min(w.height - 1, Math.max(0, Math.round(a.y + (b.y - a.y) * t)));
      const i = y * w.width + x;
      cells.push(i);
      hi = Math.max(hi, w.ground(i), w.waterLevel(i));
      lo = Math.min(lo, w.ground(i));
    }
    // Show a few metres below the lowest surface so strata are visible, deeper if needed to
    // include the water table (but not the whole column).
    let table = Infinity;
    for (const i of cells) table = Math.min(table, this.groundwater.headAt(i));
    lo = Math.max(lo - 12, Math.min(lo - 3, table - 0.8));
    hi += 0.5;
    const pad = 18;
    const plotH = ch - pad;
    const toPy = (z: number) => ((hi - z) / (hi - lo)) * plotH;

    ctx.fillStyle = "#cfd9e2";
    ctx.fillRect(0, 0, cw, ch);
    const colW = cw / samples;
    for (let k = 0; k < samples; k++) {
      drawColumn(ctx, w, cells[k], Math.floor(k * colW), Math.ceil(colW) + 1, toPy, plotH, true);
    }

    // Water tables: regional (blue) and perched (aqua), where they fall inside the plot.
    const gw = this.groundwater;
    const traceLine = (level: (i: number) => number, colour: string, dash: number[]) => {
      ctx.strokeStyle = colour;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let drawing = false;
      for (let k = 0; k < samples; k++) {
        const z = level(cells[k]);
        const px = (k + 0.5) * colW;
        if (!Number.isFinite(z) || z < lo) {
          drawing = false;
          continue;
        }
        if (drawing) ctx.lineTo(px, toPy(z));
        else ctx.moveTo(px, toPy(z));
        drawing = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    traceLine((i) => gw.headAt(i), "#1d5fd1", [6, 4]);
    traceLine((i) => gw.perched.tableAt(i), "#1fd3c4", []);

    // Scale bar and axis labels.
    const metres = lengthCells * w.params.dx;
    ctx.fillStyle = "rgba(20,24,28,0.85)";
    ctx.fillRect(0, plotH, cw, pad);
    ctx.fillStyle = "#e9e6df";
    ctx.font = "11px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(`0 m`, 6, plotH + pad / 2);
    const end = `${metres.toFixed(0)} m`;
    ctx.fillText(end, cw - ctx.measureText(end).width - 6, plotH + pad / 2);
    const range = `${(hi - lo).toFixed(1)} m tall`;
    ctx.fillText(range, (cw - ctx.measureText(range).width) / 2, plotH + pad / 2);

    const pxPerMetreX = cw / metres;
    const pxPerMetreY = plotH / (hi - lo);
    this.exaggeration.textContent = (pxPerMetreY / pxPerMetreX).toFixed(1);
  }
}
