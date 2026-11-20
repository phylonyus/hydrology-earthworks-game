import * as THREE from "three";
import type { Markers } from "../render/markers";
import type { PlantView } from "../render/plantView";
import { type Pick, pickTerrain } from "../render/picking";
import { dig, fill, forEachInBrush, placeRock, plant, smooth, toggleSource } from "../sim/edits";
import type { EditHistory } from "../sim/history";
import type { Vegetation } from "../sim/vegetation";
import type { World } from "../sim/world";
import type { CellPoint } from "./crossSection";

export type Tool = "dig" | "fill" | "smooth" | "rock" | "plant" | "spring" | "section";

/** Peak edit rate at the brush centre (m per real second). */
const DIG_RATE = 0.7;
const FILL_RATE = 0.7;
const ROCK_RATE = 1.0;
/** Cover added per real second at the brush centre. */
const PLANT_RATE = 1.5;
const SPRING_RATE = 0.15; // m³/s
/** How far beyond the brush ring plants turn see-through (cells). */
const CUTAWAY_MARGIN = 3;
/** Rocks place with a tighter footprint than the earth brush so lines of boulders stay narrow. */
const ROCK_BRUSH_SCALE = 0.6;

const RING_COLORS: Record<Tool, number> = {
  dig: 0xff8a65,
  fill: 0xffe082,
  smooth: 0xb0bec5,
  rock: 0xe0e0e0,
  plant: 0x9ccc65,
  spring: 0x4fc3f7,
  section: 0xffd34d,
};

/** What the tool controller needs from the current game session. */
export interface ToolTarget {
  world: World;
  markers: Markers;
  plants: PlantView;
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
    t.history.begin();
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
    this.target().history.end();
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
    this.hover = this.hovering ? this.pick() : null;
    const h = this.hover;
    if (!h) {
      t.markers.hideRing();
      t.plants.setCutaway(null);
      return;
    }
    const ringRadius = this.tool === "spring" ? 2.5 : this.tool === "section" ? 0.8 : this.brush;
    t.markers.showRing(h.x, h.y, ringRadius, RING_COLORS[this.tool]);
    // Earthworks need to see the ground; planting wants to see the plants.
    t.plants.setCutaway(this.tool === "plant" ? null : { x: h.x, y: h.y, radius: ringRadius + CUTAWAY_MARGIN });
    if (this.tool === "section" && this.sectionStart) t.markers.showSection(this.sectionStart, h);
    if (!this.pressed) return;

    const radius = this.tool === "rock" ? this.brush * ROCK_BRUSH_SCALE : this.brush;
    if (this.tool !== "spring" && this.tool !== "section") {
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
        placeRock(t.world, h.x, h.y, radius, ROCK_RATE * dt);
        t.onEdit("rock");
        break;
      case "plant":
        plant(t.world, t.vegetation, h.x, h.y, radius, PLANT_RATE * dt);
        t.onEdit("plants");
        break;
      default:
        break;
    }
  }
}
