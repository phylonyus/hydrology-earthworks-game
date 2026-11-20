import type { SoilColumn } from "./soil";
import type { WaterSource, World } from "./world";

const MAX_STROKES = 30;

interface Stroke {
  cells: Map<number, { soil: SoilColumn; rock: number; cover: number }>;
  sources: WaterSource[];
}

/**
 * Undo journal for player edits. Each stroke records the original state of every cell it
 * touches (lazily, on first touch), so memory scales with what was edited, not the map.
 */
export class EditHistory {
  private readonly strokes: Stroke[] = [];
  private current: Stroke | null = null;

  constructor(private readonly world: World) {}

  begin(): void {
    this.current = { cells: new Map(), sources: this.world.sources.map((s) => ({ ...s })) };
  }

  /** Record cell i's state before it is first modified in this stroke. */
  touch(i: number): void {
    const s = this.current;
    if (!s || s.cells.has(i)) return;
    s.cells.set(i, { soil: this.world.soil.saveColumn(i), rock: this.world.rock[i], cover: this.world.cover[i] });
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
      w.cover[i] = cell.cover;
    }
    w.sources = s.sources;
    return true;
  }
}
