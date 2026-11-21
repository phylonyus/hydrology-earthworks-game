import { buryRock } from "./erosion";
import { GRAIN_CLASSES, ORGANIC } from "./params";
import type { World } from "./world";

const YEAR = 365 * 86400;
/** Water deeper than this keeps wood waterlogged, and it barely rots (m). */
const SUBMERGED = 0.2;

/**
 * Woody debris ages: logs and branches rot, slowly when dry or under water, fastest when
 * damp; and floods strong enough break pieces off and carry them away. Rotted wood feeds the
 * topsoil's humus; broken-off wood joins the flood's organic load. A rotting pile shrinks
 * under its silt until the silt buries what is left.
 */
export function ageWoodyDebris(world: World, dt: number, epoch: number): void {
  const w = world;
  const p = w.params;
  for (let i = 0; i < w.cells; i++) {
    const r = w.rock[i];
    const share = w.woodShare[i];
    if (r <= 0 || share <= 0) continue;
    const wood = r * share;

    // Rot: damp, aerated wood goes fastest.
    const damp = Math.min(1, w.moisture[i] / w.moistureCapacityAt(i));
    const soaked = w.surfaceDepth(i) > SUBMERGED ? 0.3 : 1;
    let lost = wood * Math.min(1, (p.woodDecay / YEAR) * dt * (0.5 + 1.5 * damp) * soaked);

    // Break-up by floods.
    const tau = w.peakShear[i];
    let carried = 0;
    if (tau > p.woodScourShear) carried = (wood - lost) * (1 - Math.exp(-0.5 * (tau / p.woodScourShear - 1)));
    lost += carried;
    if (lost <= 0) continue;

    const solid = 1 - p.woodPorosity;
    const rotted = (lost - carried) * solid;
    if (rotted > 0) w.soil.mixIntoTopsoil(i, ORGANIC, rotted);
    if (carried > 0) w.sediment[i * GRAIN_CLASSES + ORGANIC] += carried * solid;

    const left = r - lost;
    const fill = w.rockFillTotal(i);
    if (left <= 1e-6) {
      // Nothing left of the pile: the silt it held settles where it stood.
      w.rock[i] = 0;
      w.woodShare[i] = 0;
      if (fill > 0) {
        w.soil.deposit(i, w.rockFill.subarray(i * GRAIN_CLASSES, (i + 1) * GRAIN_CLASSES), epoch);
        w.rockFill.fill(0, i * GRAIN_CLASSES, (i + 1) * GRAIN_CLASSES);
      }
      continue;
    }
    w.rock[i] = left;
    w.woodShare[i] = (wood - lost) / left;
    // The silt it held is now more than its shrunken voids can take: what is left is buried.
    if (fill > 0 && fill >= left * w.porosity(i)) buryRock(w, i, epoch);
  }
}
