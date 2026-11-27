import { GRAIN_CLASSES } from "./params";
import type { SoilColumn } from "./soil";
import type { Vegetation } from "./vegetation";
import type { WaterSource, World } from "./world";

const MAX_STROKES = 30;

interface Stroke {
  cells: Map<number, { soil: SoilColumn; rock: number; woodShare: number; rockFill: Float32Array; biomass: number[]; stems: number[]; regen: number[][]; litter: number }>;
  sources: WaterSource[];
}

/**
 * Undo journal for player edits. Each stroke records the original state of every cell it
 * touches (lazily, on first touch), so memory scales with what was edited, not the map.
 */
export class EditHistory {
  private readonly strokes: Stroke[] = [];
  private current: Stroke | null = null;

  constructor(
    private readonly world: World,
    private readonly vegetation: Vegetation,
  ) {}

  begin(): void {
    this.current = { cells: new Map(), sources: this.world.sources.map((s) => ({ ...s })) };
  }

  /** Record cell i's state before it is first modified in this stroke. */
  touch(i: number): void {
    const s = this.current;
    if (!s || s.cells.has(i)) return;
    s.cells.set(i, {
      soil: this.world.soil.saveColumn(i),
      rock: this.world.rock[i],
      woodShare: this.world.woodShare[i],
      rockFill: this.world.rockFill.slice(i * GRAIN_CLASSES, (i + 1) * GRAIN_CLASSES),
      biomass: this.vegetation.biomass.map((b) => b[i]),
      stems: this.vegetation.stems.map((n) => n[i]),
      regen: this.vegetation.regenBiomass.map((r, k) => [r[i], this.vegetation.regenStems[k][i]]),
      litter: this.vegetation.litter[i],
    });
  }

  end(): void {
    const s = this.current;
    this.current = null;
    if (!s) return;
    const sourcesChanged = JSON.stringify(s.sources) !== JSON.stringify(this.world.sources);
    if (s.cells.size === 0 && !sourcesChanged) return;
    this.strokes.push(s);
    if (this.strokes.length > MAX_STROKES) this.strokes.shift();
  }

  get canUndo(): boolean {
    return this.strokes.length > 0;
  }

  /** Revert the most recent stroke. Returns false if there was nothing to undo. */
  undo(): boolean {
    const s = this.strokes.pop();
    if (!s) return false;
    const w = this.world;
    for (const [i, cell] of s.cells) {
      w.soil.restoreColumn(i, cell.soil);
      w.rock[i] = cell.rock;
      w.woodShare[i] = cell.woodShare;
      w.rockFill.set(cell.rockFill, i * GRAIN_CLASSES);
      cell.biomass.forEach((v, k) => (this.vegetation.biomass[k][i] = v));
      cell.stems.forEach((v, k) => (this.vegetation.stems[k][i] = v));
      cell.regen.forEach(([rb, rn], k) => {
        this.vegetation.regenBiomass[k][i] = rb;
        this.vegetation.regenStems[k][i] = rn;
      });
      this.vegetation.litter[i] = cell.litter;
    }
    // The player's springs go back as they were; the map's inlet stays where the floods took it.
    w.sources = [...s.sources.filter((x) => !x.inlet), ...w.sources.filter((x) => x.inlet)];
    this.vegetation.updateCover();
    return true;
  }
}
