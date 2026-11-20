import * as THREE from "three";
import { Markers } from "./render/markers";
import { PlantView } from "./render/plantView";
import { RainView } from "./render/rainView";
import { RockView } from "./render/rockView";
import { Stage } from "./render/stage";
import { type Overlay, TerrainView } from "./render/terrainView";
import { WallView } from "./render/wallView";
import { WaterView } from "./render/waterView";
import { EditHistory } from "./sim/history";
import { Metrics } from "./sim/metrics";
import { defaultParams } from "./sim/params";
import { Simulation } from "./sim/simulation";
import { defaultValley, generateValley, valleyForSeed } from "./sim/terrain";
import { type RainLevel, Weather } from "./sim/weather";
import { World } from "./sim/world";
import { type ControlState, Controls, type GameActions } from "./ui/controls";
import { type CellPoint, CrossSectionPanel } from "./ui/crossSection";
import { type Tool, ToolController, type ToolTarget } from "./ui/tools";

const MAP_SIZE = 256;
/** Real milliseconds per frame the simulation may use before rendering. */
const SIM_BUDGET_MS = 11;
const WALL_REFRESH_S = 1;
const SECTION_REFRESH_S = 0.25;
const ROCK_REFRESH_S = 0.5;
const PLANT_REFRESH_S = 1.5;
/** Simulated seconds fast-forwarded (without erosion) so a new valley opens with the creek flowing. */
const WARMUP_S = 600;
/** Half-width of the box around the camera target that rain streaks fill (m). */
const RAIN_EXTENT = 140;

/** One world and everything drawn from it; replaced wholesale on "New valley". */
class Session implements ToolTarget {
  readonly world: World;
  readonly sim: Simulation;
  readonly weather: Weather;
  readonly group = new THREE.Group();
  readonly terrain: TerrainView;
  readonly water: WaterView;
  readonly rocks: RockView;
  readonly plants: PlantView;
  readonly walls: WallView;
  readonly markers: Markers;
  readonly section: CrossSectionPanel;
  readonly history: EditHistory;
  readonly metrics: Metrics;
  rockDirty = true;
  plantDirty = true;
  wallDirty = true;
  /** Terrain and water meshes need rebuilding (sim advanced, edit, or overlay change). */
  surfaceDirty = true;
  /** Simulated seconds of warm-up still to run. */
  warmupLeft = WARMUP_S;

  constructor(seed: number, sunDir: THREE.Vector3, onSectionClosed: () => void) {
    this.world = new World(MAP_SIZE, MAP_SIZE, defaultParams());
    generateValley(this.world, valleyForSeed(seed));
    this.sim = new Simulation(this.world);
    this.sim.vegetation.seed(seed);
    this.sim.erosionEnabled = false;
    this.weather = new Weather(this.world);
    this.terrain = new TerrainView(this.world);
    this.water = new WaterView(this.world, sunDir);
    this.rocks = new RockView(this.world, this.terrain.heightAt);
    this.plants = new PlantView(this.world, this.terrain.heightAt);
    this.walls = new WallView(this.world, this.terrain.heightAt);
    this.markers = new Markers(this.world);
    this.section = new CrossSectionPanel(this.world, onSectionClosed);
    this.history = new EditHistory(this.world);
    this.metrics = new Metrics(this.sim);
    this.group.add(
      this.terrain.mesh,
      this.water.mesh,
      this.rocks.mesh,
      this.plants.mesh,
      this.walls.group,
      this.markers.group,
    );
    this.markers.updateSprings();
  }

  get epoch(): number {
    return this.sim.epoch;
  }

  onEdit(kind: "terrain" | "rock" | "plants" | "springs"): void {
    if (kind === "rock") this.rockDirty = true;
    if (kind === "plants") this.plantDirty = true;
    if (kind === "springs") this.markers.updateSprings();
    this.wallDirty = true;
    this.surfaceDirty = true;
  }

  onSection(a: CellPoint, b: CellPoint): void {
    this.section.show(a, b);
  }

  get warming(): boolean {
    return this.warmupLeft > 0;
  }

  /**
   * Advance up to `target` simulated seconds, stopping early once `budgetMs` of real time is
   * spent. While warming up, runs the warm-up instead. Returns simulated seconds advanced.
   */
  step(target: number, budgetMs = Infinity): number {
    if (this.warming) target = this.warmupLeft;
    const start = performance.now();
    let done = 0;
    while (done < target && performance.now() - start < budgetMs) {
      const dt = this.sim.advance(Math.min(10, target - done), 1);
      this.weather.update(dt);
      done += dt;
    }
    if (this.warming) {
      this.warmupLeft = Math.max(0, this.warmupLeft - done);
      if (!this.warming) this.endWarmup();
    }
    if (done > 0) {
      this.metrics.update();
      this.wallDirty = this.surfaceDirty = true;
    }
    return done;
  }

  /** Erosion switches on, with a clean erosion record, once the creek has established. */
  private endWarmup(): void {
    this.sim.erosionEnabled = true;
    this.world.bedChange.fill(0);
    this.metrics.reset();
  }

  /** Centre elevation, for framing the camera. */
  centerHeight(): number {
    const w = this.world;
    return w.ground(w.index(w.width >> 1, w.height >> 1));
  }

  dispose(): void {
    this.section.hide();
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
      const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(m)) m.forEach((x) => x.dispose());
      else m?.dispose();
    });
  }
}

/** Top-level game: owns the stage, the current session, UI, and the frame loop. */
export class Game implements GameActions {
  private readonly stage: Stage;
  private session: Session;
  private readonly tools: ToolController;
  private readonly controls: Controls;
  private readonly rain: RainView;
  private seed = defaultValley.seed;

  private paused = false;
  private speed = 8;
  private overlay: Overlay = "none";

  private lastFrame = performance.now();
  private clock = 0;
  private wallClock = 0;
  private sectionClock = 0;
  private rockClock = 0;
  private plantClock = Infinity;
  private achievedSpeed = 0;
  private lastStorming = false;

  constructor(canvas: HTMLCanvasElement) {
    this.stage = new Stage(canvas, MAP_SIZE, 8);
    this.session = this.createSession();
    this.stage.controls.target.y = this.session.centerHeight();
    this.rain = new RainView(RAIN_EXTENT);
    this.stage.scene.add(this.rain.lines);
    this.tools = new ToolController(canvas, this.stage.camera, () => this.session);
    this.controls = new Controls(this, () => this.controlState());
    this.controls.sync();
    requestAnimationFrame((t) => this.frame(t));
  }

  private createSession(): Session {
    const s = new Session(this.seed, this.stage.sunDir, () => this.setTool("dig"));
    s.terrain.overlay = this.overlay;
    this.stage.scene.add(s.group);
    return s;
  }

  private controlState(): ControlState {
    return {
      paused: this.paused,
      speed: this.speed,
      rain: this.session.weather.rainLevel,
      storming: this.session.weather.storming,
      overlay: this.overlay,
      tool: this.tools.tool,
      brush: this.tools.brush,
    };
  }

  // --- GameActions ---
  togglePause(): void {
    this.paused = !this.paused;
    this.controls.sync();
  }
  setSpeed(speed: number): void {
    this.speed = speed;
    this.paused = false;
    this.controls.sync();
  }
  setRain(level: RainLevel): void {
    this.session.weather.rainLevel = level;
    this.controls.sync();
  }
  startStorm(): void {
    this.session.weather.startStorm();
    this.paused = false;
    this.controls.sync();
  }
  setOverlay(overlay: Overlay): void {
    this.overlay = overlay;
    this.session.terrain.overlay = overlay;
    this.session.surfaceDirty = true;
    this.controls.sync();
  }
  resetRecord(): void {
    this.session.world.bedChange.fill(0);
    this.session.surfaceDirty = true;
  }
  newMap(): void {
    this.stage.scene.remove(this.session.group);
    this.session.dispose();
    this.seed++;
    this.session = this.createSession();
    this.controls.sync();
  }
  setTool(tool: Tool): void {
    this.tools.tool = tool;
    if (tool !== "section") this.session.markers.hideSection();
    this.controls.sync();
  }
  undo(): void {
    const s = this.session;
    if (!s.history.undo()) return;
    s.onEdit("rock");
    s.onEdit("plants");
    s.onEdit("springs");
  }
  setBrush(radius: number): void {
    this.tools.brush = radius;
    this.controls.sync();
  }

  /** Synchronously advance the simulation (finishing any warm-up first). For scripts and testing. */
  fastForward(seconds: number): void {
    const s = this.session;
    if (s.warming) s.step(Infinity);
    if (seconds > 0) s.step(seconds);
    s.rockDirty = s.plantDirty = true;
  }

  // --- Frame loop ---
  private frame(now: number): void {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.clock += dt;
    const s = this.session;

    this.tools.frame(dt);
    const warming = s.warming;
    const simDone = warming || !this.paused ? s.step(dt * this.speed, SIM_BUDGET_MS) : 0;
    this.achievedSpeed += ((dt > 0 ? simDone / dt : 0) - this.achievedSpeed) * 0.1;

    if (s.surfaceDirty) {
      s.surfaceDirty = false;
      s.terrain.update();
      s.water.update();
    }
    s.water.animate(this.clock, this.stage.lightLevel);
    this.updatePeriodic(dt);
    this.rain.update(s.weather.visualIntensity, dt, this.stage.controls.target);
    this.stage.setWeather(s.weather.visualIntensity, dt);

    this.controls.showStats({
      timeSeconds: s.sim.time,
      achievedSpeed: this.paused && !warming ? 0 : this.achievedSpeed,
      warming,
      outflow: s.metrics.outflow,
      sedimentYield: s.metrics.sedimentYield,
      cover: s.metrics.cover,
      waterOnLand: s.metrics.waterOnLand,
    });
    if (s.weather.storming !== this.lastStorming) {
      this.lastStorming = s.weather.storming;
      this.controls.sync();
    }
    this.stage.render();
    requestAnimationFrame((t) => this.frame(t));
  }

  /** Refresh the slower-changing views on their own clocks. Rocks refresh regularly because slumping moves them. */
  private updatePeriodic(dt: number): void {
    const s = this.session;
    this.rockClock += dt;
    if (s.rockDirty || this.rockClock > ROCK_REFRESH_S) {
      this.rockClock = 0;
      s.rockDirty = false;
      s.rocks.update();
    }
    this.plantClock += dt;
    if (this.plantClock > PLANT_REFRESH_S || (s.plantDirty && this.plantClock > 0.2)) {
      this.plantClock = 0;
      s.plantDirty = false;
      s.plants.update();
    }
    this.wallClock += dt;
    if (s.wallDirty && this.wallClock > WALL_REFRESH_S) {
      this.wallClock = 0;
      s.wallDirty = false;
      s.walls.update();
    }
    this.sectionClock += dt;
    if (s.section.visible && this.sectionClock > SECTION_REFRESH_S) {
      this.sectionClock = 0;
      s.section.draw();
    }
  }
}
