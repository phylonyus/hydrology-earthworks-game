import { GRAIN_CLASSES } from "../sim/params";
import type { World } from "../sim/world";
import { BEDROCK_COLOR, cssColor, type RGB, ROCK_COLOR, soilColor } from "./palette";

const tmp: RGB = [0, 0, 0];
/** A rock pile packed with silt. */
const FILLED_ROCK_COLOR: RGB = [0.55, 0.47, 0.37];

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
const BEDROCK_CSS = cssColor(BEDROCK_COLOR);
const ROCK_CSS = cssColor(ROCK_COLOR);

/** Fill style for a soil layer slot, with recent deposits slightly lighter so bands stand out. */
function layerStyle(world: World, slot: number): string {
  const f = world.soil.frac;
  soilColor(f, slot * GRAIN_CLASSES, tmp);
  const lift = world.soil.epoch[slot] > 0 ? 1.08 : 1;
  // Alternate epochs get a faint brightness shift so successive deposits read as bands.
  const band = world.soil.epoch[slot] % 2 === 0 ? 1 : 0.94;
  const k = lift * band;
  return cssColor([Math.min(1, tmp[0] * k), Math.min(1, tmp[1] * k), Math.min(1, tmp[2] * k)]);
}

/**
 * Draw one cell's vertical column (bedrock, soil layers, rock, optional water) into a 2D canvas.
 * `toPy` maps elevation to canvas y; the column spans [px, px + pw).
 */
export function drawColumn(
  ctx: CanvasRenderingContext2D,
  world: World,
  i: number,
  px: number,
  pw: number,
  toPy: (z: number) => number,
  bottom: number,
  withWater: boolean,
): void {
  const L = world.soil.maxLayers;
  let z = world.bedrock[i];
  ctx.fillStyle = BEDROCK_CSS;
  ctx.fillRect(px, toPy(z), pw, bottom - toPy(z));
  for (let l = 0; l < world.soil.count[i]; l++) {
    const s = i * L + l;
    const top = z + world.soil.thick[s];
    const y0 = toPy(top);
    ctx.fillStyle = layerStyle(world, s);
    ctx.fillRect(px, y0, pw, Math.max(1, toPy(z) - y0));
    z = top;
  }
  if (world.rock[i] > 0.01) {
    const top = z + world.rock[i];
    // Silt in the voids shows as a browner, dirt-choked pile.
    const fill = world.rockFillFraction(i);
    ctx.fillStyle = fill < 0.05 ? ROCK_CSS : cssColor(mixRgb(ROCK_COLOR, FILLED_ROCK_COLOR, fill));
    ctx.fillRect(px, toPy(top), pw, Math.max(1, toPy(z) - toPy(top)));
    z = top;
  }
  if (withWater) {
    const h = world.surfaceDepth(i);
    if (h > world.params.dryDepth) {
      const lvl = world.waterLevel(i);
      ctx.fillStyle = "rgb(96,158,196)";
      ctx.fillRect(px, toPy(lvl), pw, toPy(z) - toPy(lvl));
    }
  }
}
