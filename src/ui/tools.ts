import * as THREE from "three";
import type { Markers } from "../render/markers";
import type { PlantView } from "../render/plantView";
import { type Pick, pickTerrain } from "../render/picking";
import { type FallingRocksView, type FlyingRock, flightTime } from "../render/fallingRocks";
import { dig, dropRock, fill, forEachInBrush, pickPourCell, plant, rockPath, smooth, toggleSource } from "../sim/edits";
import type { EditHistory } from "../sim/history";
import type { Vegetation } from "../sim/vegetation";
import type { World } from "../sim/world";
import type { CellPoint } from "./crossSection";

export type Tool = "dig" | "fill" | "smooth" | "rock" | "wood" | "plant" | "spring" | "section";

/** Peak edit rate at the brush centre (m per real second). */
const DIG_RATE = 0.7;
const FILL_RATE = 0.7;
/** Rocks poured per real second while the button is held. */
const ROCKS_PER_SECOND = 10;
/** Cover added per real second at the brush centre. */
const PLANT_RATE = 1.5;
const SPRING_RATE = 0.15; // m³/s
/** How far beyond the brush ring plants turn see-through (cells). */
const CUTAWAY_MARGIN = 7;
/** Rocks pour in a tighter stream than the earth brush so lines of boulders stay narrow. */
const ROCK_BRUSH_SCALE = 0.4;

const RING_COLORS: Record<Tool, number> = {
  dig: 0xff8a65,
  fill: 0xffe082,
  smooth: 0xb0bec5,
  rock: 0xe0e0e0,
  wood: 0xc49a6c,
  plant: 0x9ccc65,
  spring: 0x4fc3f7,
  section: 0xffd34d,
};

/** What the tool controller needs from the current game session. */
export interface ToolTarget {
  world: World;
  markers: Markers;
  plants: PlantView;
  fallingRocks: FallingRocksView;
  history: EditHistory;
  vegetation: Vegetation;
  epoch: number;
  /** Called after an edit changes terrain, rock, or springs. */
  onEdit(kind: "terrain" | "rock" | "plants" | "springs"): void;
  onSection(a: CellPoint, b: CellPoint): void;
}

/** Turns pointer input over the terrain into tool actions and brush feedback. */
export class ToolController {
  tool: Tool = "dig";
  brush = 3.5;
  private readonly ndc = new THREE.Vector2();
  private readonly raycaster = new THREE.Raycaster();
  private hovering = false;
  private pressed = false;
  private hover: Pick | null = null;
  private sectionStart: CellPoint | null = null;
  /** Poured rocks still in the air; they join the world when they land. */
  private readonly flying: FlyingRock[] = [];
  /** Fractional rocks owed to the pour stream. */
  private pourDebt = 0;
  /** An undo stroke is open: from pointer down until the last poured rock has landed. */
  private stroking = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: THREE.Camera,
    private readonly target: () => ToolTarget,
  ) {
    canvas.addEventListener("pointermove", (e) => this.onMove(e));
    canvas.addEventListener("pointerdown", (e) => this.onDown(e));
    window.addEventListener("pointerup", (e) => this.onUp(e));
    canvas.addEventListener("pointerleave", () => (this.hovering = false));
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /** Tools that pour material from the cursor. */
  private get pours(): boolean {
    return this.tool === "rock" || this.tool === "wood";
  }

  /** Rocks scatter within this radius of the cursor (cells). */
  private get pourRadius(): number {
    return this.brush * ROCK_BRUSH_SCALE;
  }

  private onMove(e: PointerEvent): void {
    const r = this.canvas.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.hovering = true;
  }

  private onDown(e: PointerEvent): void {
    if (e.button !== 0 || e.altKey) return;
    this.onMove(e);
    this.hover = this.pick();
    if (!this.hover) return;
    this.pressed = true;
    this.canvas.setPointerCapture(e.pointerId);
    const t = this.target();
    if (!this.stroking) t.history.begin();
    this.stroking = true;
    this.pourDebt = 1; // the first rock drops on the click
    if (this.tool === "spring") {
      toggleSource(t.world, Math.round(this.hover.x), Math.round(this.hover.y), 2.5, SPRING_RATE);
      t.onEdit("springs");
    } else if (this.tool === "section") {
      this.sectionStart = { x: this.hover.x, y: this.hover.y };
    }
  }

  private onUp(e: PointerEvent): void {
    if (e.button !== 0 || !this.pressed) return;
    this.pressed = false;
    this.endStrokeIfSettled();
    if (this.tool === "section" && this.sectionStart && this.hover) {
      const end = { x: this.hover.x, y: this.hover.y };
      if (Math.hypot(end.x - this.sectionStart.x, end.y - this.sectionStart.y) > 2) {
        this.target().onSection(this.sectionStart, end);
      }
    }
    this.sectionStart = null;
  }

  private pick(): Pick | null {
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return pickTerrain(this.target().world, this.raycaster.ray);
  }

  /** Per-frame update: refresh hover, draw feedback, and apply continuous brush tools. */
  frame(dt: number): void {
    const t = this.target();
    this.landRocks(t, dt);
    this.endStrokeIfSettled();
    this.hover = this.hovering ? this.pick() : null;
    const h = this.hover;
    if (!h) {
      t.markers.hideRing();
      t.plants.setCutaway(null);
      return;
    }
    const ringRadius =
      this.tool === "spring" ? 2.5 : this.tool === "section" ? 0.8 : this.pours ? this.pourRadius : this.brush;
    t.markers.showRing(h.x, h.y, ringRadius, RING_COLORS[this.tool]);
    // Earthworks need to see the ground; planting wants to see the plants.
    t.plants.setCutaway(this.tool === "plant" ? null : { x: h.x, y: h.y, radius: ringRadius + CUTAWAY_MARGIN });
    if (this.tool === "section" && this.sectionStart) t.markers.showSection(this.sectionStart, h);
    if (!this.pressed) return;

    const radius = this.pours ? this.pourRadius : this.brush;
    if (this.tool !== "spring" && this.tool !== "section" && !this.pours) {
      forEachInBrush(t.world, h.x, h.y, radius, (i) => t.history.touch(i));
    }
    switch (this.tool) {
      case "dig":
        dig(t.world, h.x, h.y, this.brush, DIG_RATE * dt);
        t.onEdit("terrain");
        break;
      case "fill":
        fill(t.world, h.x, h.y, this.brush, FILL_RATE * dt, t.epoch);
        t.onEdit("terrain");
        break;
      case "smooth":
        smooth(t.world, h.x, h.y, this.brush, Math.min(1, 4 * dt), t.epoch);
        t.onEdit("terrain");
        break;
      case "rock":
      case "wood":
        this.pour(t, h, radius, dt, this.tool === "wood");
        break;
      case "plant":
        plant(t.world, t.vegetation, h.x, h.y, radius, PLANT_RATE * dt);
        t.onEdit("plants");
        break;
      default:
        break;
    }
  }
  /** Close the undo stroke once the button is up and every poured rock has landed. */
  private endStrokeIfSettled(): void {
    if (!this.stroking || this.pressed || this.flying.length > 0) return;
    this.stroking = false;
    this.target().history.end();
  }

  /** Release rocks from the cursor at the pour rate, onto the lowest ground within `radius`. */
  private pour(t: ToolTarget, h: Pick, radius: number, dt: number, wood: boolean): void {
    const w = t.world;
    this.pourDebt += ROCKS_PER_SECOND * dt;
    if (this.pourDebt < 1) return;
    // Rocks still in the air count toward where they'll land.
    const pending = new Map<number, number>();
    for (const r of this.flying) {
      const end = r.path[r.path.length - 1];
      pending.set(end, (pending.get(end) ?? 0) + 1);
    }
    for (; this.pourDebt >= 1; this.pourDebt--) {
      const start = pickPourCell(w, h.x, h.y, radius, (i) => pending.get(i) ?? 0);
      const path = rockPath(w, start, Math.random, wood);
      const end = path[path.length - 1];
      pending.set(end, (pending.get(end) ?? 0) + 1);
      this.flying.push({ path, age: 0, seed: Math.random(), wood });
    }
  }

  /** Age rocks in flight; those that arrive settle into the world (re-rolled, as the pile may have grown). */
  private landRocks(t: ToolTarget, dt: number): void {
    let landed = false;
    for (let k = this.flying.length - 1; k >= 0; k--) {
      const r = this.flying[k];
      r.age += dt;
      if (r.age < flightTime(r)) continue;
      dropRock(t.world, r.path[r.path.length - 1], Math.random, (i) => t.history.touch(i), r.wood);
      this.flying.splice(k, 1);
      landed = true;
    }
    if (landed) t.onEdit("rock");
    t.fallingRocks.update(this.flying);
  }
}
