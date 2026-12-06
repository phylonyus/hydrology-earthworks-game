import * as THREE from "three";
import { GpuFlow } from "./gpu/gpuFlow";
import { BRIEFS, Goals } from "./goals";
import { Milestones } from "./milestones";
import { FallingRocksView } from "./render/fallingRocks";
import { Markers } from "./render/markers";
import { PlantView } from "./render/plantView";
import { RainView } from "./render/rainView";
import { RockView } from "./render/rockView";
import { Stage } from "./render/stage";
import { type Overlay, TerrainView } from "./render/terrainView";
import { WallView } from "./render/wallView";
import { WaterTableView } from "./render/waterTableView";
import { BeaverView } from "./render/beaverView";
import { FellingView } from "./render/fellingView";
import { PLANT_COLORS } from "./render/palette";
import { WaterView } from "./render/waterView";
import { EditHistory } from "./sim/history";
import { buildScenario, type MapKind } from "./sim/maps";
import { Metrics } from "./sim/metrics";
import { type LoadedSave, paramChanges, readSave, SAVE_EXTENSION, SAVE_VERSION, saveGame } from "./sim/savegame";
import type { Simulation } from "./sim/simulation";
import type { Advance, Mode, Timeline } from "./sim/timeline";
import { PLANT_TYPES, type Vegetation } from "./sim/vegetation";
import type { RainLevel, Weather } from "./sim/weather";
import type { World } from "./sim/world";
import { type ControlState, Controls, type GameActions } from "./ui/controls";
import { type CellPoint, CrossSectionPanel } from "./ui/crossSection";
import { type Tool, ToolController, type ToolTarget } from "./ui/tools";

const MAP_SIZE = 256;
/** Real milliseconds per frame the simulation may use before rendering. */
const SIM_BUDGET_MS = 13;
/** In dry spells, game days per real second at 1× speed. */
const DRY_DAYS_PER_SECOND = 0.25;
/** Floods start no faster than this, so the player sees the water hit their work. */
const WET_SPEED_CAP = 50;
/** A GPU batch catches up at most this many frames of owed time (avoids a spiral when it can't keep up). */
const MAX_OWED_FRAMES = 6;
const WALL_REFRESH_S = 1;
const SECTION_REFRESH_S = 0.25;
const ROCK_REFRESH_S = 0.5;
const PLANT_REFRESH_S = 1;
/** Simulated seconds fast-forwarded (without erosion) so a perennial creek is flowing at the start. */
const CREEK_WARMUP_S = 600;
/** Half-width of the box around the camera target that rain streaks fill (m). */
const RAIN_EXTENT = 140;

/** One scenario and everything drawn from it; replaced wholesale on "New map". */
class Session implements ToolTarget {
  readonly kind: MapKind;
  readonly world: World;
  readonly sim: Simulation;
  readonly weather: Weather;
  readonly timeline: Timeline;
  readonly group = new THREE.Group();
  readonly terrain: TerrainView;
  readonly water: WaterView;
  readonly rocks: RockView;
  readonly fallingRocks: FallingRocksView;
  readonly plants: PlantView;
  readonly walls: WallView;
  readonly waterTable: WaterTableView;
  readonly beaverView: BeaverView;
  readonly fellings: FellingView;
  readonly markers: Markers;
  readonly section: CrossSectionPanel;
  readonly history: EditHistory;
  readonly metrics: Metrics;
  /** The project area the goals measure (null: the whole map). */
  readonly focus: Uint8Array | null;
  milestones: Milestones;
  goals: Goals;
  rockDirty = true;
  plantDirty = true;
  wallDirty = true;
  /** Terrain and water meshes need rebuilding (sim advanced, edit, or overlay change). */
  surfaceDirty = true;
  /** Simulated seconds of warm-up still to run. */
  warmupLeft: number;

  constructor(kind: MapKind, seed: number, sunDir: THREE.Vector3, onSectionClosed: () => void) {
    const scenario = buildScenario(kind, seed);
    this.kind = kind;
    this.world = scenario.world;
    this.sim = scenario.sim;
    this.weather = scenario.weather;
    this.timeline = scenario.timeline;
    this.warmupLeft = kind === "creek" ? CREEK_WARMUP_S : 0;
    this.sim.erosionEnabled = !this.warming;
    this.terrain = new TerrainView(this.world, this.sim);
    this.water = new WaterView(this.world, sunDir);
    this.rocks = new RockView(this.world, this.terrain.heightAt, (i) => this.sim.beavers.freshness(i, this.sim.time));
    this.fallingRocks = new FallingRocksView(this.world, this.terrain.heightAt);
    this.plants = new PlantView(this.world, this.sim.vegetation, this.terrain.heightAt);
    this.walls = new WallView(this.world, this.terrain.heightAt);
    this.waterTable = new WaterTableView(this.world, this.sim.groundwater);
    this.beaverView = new BeaverView(this.world, this.sim.beavers);
    this.fellings = new FellingView(this.world, this.sim.beavers, this.terrain.heightAt, this.plants.cutaway);
    this.markers = new Markers(this.world);
    this.section = new CrossSectionPanel(this.world, this.sim.groundwater, onSectionClosed);
    this.history = new EditHistory(this.world, this.sim.vegetation);
    this.metrics = new Metrics(this.sim, scenario.focus, kind === "salmon");
    this.focus = scenario.focus;
    this.milestones = new Milestones(this.sim, this.metrics);
    this.goals = new Goals(BRIEFS[kind], this.sim, this.metrics);
    this.group.add(
      this.terrain.mesh,
      this.water.mesh,
      ...this.rocks.meshes,
      ...this.fallingRocks.meshes,
      ...this.plants.meshes,
      this.walls.group,
      this.waterTable.group,
      this.beaverView.mesh,
      ...this.fellings.meshes,
      this.markers.group,
    );
    this.markers.updateSprings();
  }

  get epoch(): number {
    return this.sim.epoch;
  }

  get vegetation(): Vegetation {
    return this.sim.vegetation;
  }

  onEdit(kind: "terrain" | "rock" | "plants" | "springs"): void {
    if (kind === "rock") this.rockDirty = true;
    if (kind === "plants") this.plantDirty = true;
    if (kind === "springs") this.markers.updateSprings();
    if (kind !== "springs") this.sim.hydrology.soilChanged();
    this.sim.invalidateGpu();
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
   * Advance by up to `wetSeconds` of flowing-water time or `dryDays` of dry-spell time,
   * within `budgetMs` of real time. While warming up, runs the warm-up instead.
   */
  /** A GPU batch is running; its result lands in `gpuResult`. */
  private gpuBusy = false;
  private gpuResult: Advance | null = null;
  /** Wet-clock time requested while a batch was running, for the next batch (s). */
  private gpuOwed = 0;

  /** Run the wet clock on this GPU solver from now on (null: back to the CPU). */
  attachGpu(gpu: GpuFlow | null): void {
    this.sim.gpu?.destroy();
    this.sim.gpu = gpu;
    this.sim.invalidateGpu();
  }

  /** Which engine runs the wet clock. */
  get engine(): "GPU" | "CPU" {
    return this.sim.gpu ? "GPU" : "CPU";
  }

  step(wetSeconds: number, dryDays: number, budgetMs = Infinity): Advance {
    if (this.warming) wetSeconds = this.warmupLeft;
    const result =
      this.sim.gpu && !this.warming && this.timeline.mode === "wet"
        ? this.stepGpu(wetSeconds)
        : this.timeline.advance(wetSeconds, dryDays, budgetMs);
    if (this.warming) {
      this.warmupLeft = Math.max(0, this.warmupLeft - result.seconds);
      if (!this.warming) this.endWarmup();
    }
    if (result.seconds > 0) {
      this.metrics.update();
      this.wallDirty = this.surfaceDirty = true;
    }
    return result;
  }

  /** Erosion switches on, with a clean record and scoreboard, once the creek has established. */
  private endWarmup(): void {
    this.sim.erosionEnabled = true;
    this.world.bedChange.fill(0);
    this.metrics.reset();
    this.milestones = new Milestones(this.sim, this.metrics);
    this.goals = new Goals(BRIEFS[this.kind], this.sim, this.metrics);
  }

  /** Everything a save file holds, by name (shared objects are written once, under the first). */
  private saveRoots(): Record<string, object> {
    return {
      world: this.world,
      sim: this.sim,
      weather: this.weather,
      timeline: this.timeline,
      metrics: this.metrics,
      milestones: this.milestones,
      goals: this.goals,
      session: { warmupLeft: this.warmupLeft },
    };
  }

  /** The whole game as a save file, once the GPU's batch in flight (if any) has landed. */
  async save(seed: number): Promise<Uint8Array> {
    while (this.gpuBusy) await new Promise((r) => setTimeout(r, 20));
    return saveGame(
      {
        version: SAVE_VERSION,
        kind: this.kind,
        seed,
        day: this.timeline.day,
        savedAt: new Date().toISOString(),
        solver: this.sim.gpu ? "GPU" : "CPU",
        params: this.world.params,
      },
      this.saveRoots(),
    );
  }

  /** Take on a saved game's state (this session built fresh from its kind and seed). */
  load(save: LoadedSave): void {
    const roots = this.saveRoots();
    const misfits = save.apply(roots);
    this.warmupLeft = (roots.session as { warmupLeft: number }).warmupLeft;
    this.sim.erosionEnabled = !this.warming;
    if (misfits.length) console.warn("Parts of the save didn't fit this version of the game:", misfits);
    const changed = paramChanges(save.header.params, this.world.params);
    if (changed.length) console.info("Parameters changed since the save (using today's):", changed);
    this.onEdit("rock");
    this.onEdit("plants");
    this.onEdit("springs");
  }

  /** Centre elevation, for framing the camera. */
  centerHeight(): number {
    const w = this.world;
    return w.ground(w.index(w.width >> 1, w.height >> 1));
  }

  /**
   * The wet clock on the GPU: start a batch when none is running and hand back the last
   * finished one, so the frame never waits on the GPU (the view trails it by a batch).
   */
  private stepGpu(seconds: number): Advance {
    const done = this.gpuResult;
    this.gpuResult = null;
    // A batch spans however many frames it takes, so the next one covers all of them.
    seconds = Math.max(0, seconds);
    this.gpuOwed = Math.min(this.gpuOwed + seconds, seconds * MAX_OWED_FRAMES);
    if (!this.gpuBusy && this.gpuOwed > 0) {
      const batch = this.gpuOwed;
      this.gpuOwed = 0;
      this.gpuBusy = true;
      this.timeline
        .advanceWetGpu(batch)
        .then((r) => {
          this.gpuResult = r;
        })
        .catch((e) => {
          console.error("GPU simulation failed; continuing on the CPU.", e);
          this.attachGpu(null);
        })
        .finally(() => {
          this.gpuBusy = false;
        });
    }
    return done ?? { seconds: 0, wetStarted: false, wetEnded: false };
  }

  dispose(): void {
    this.sim.gpu?.destroy();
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
  private mapKind: MapKind = "desert";
  private seed = 1;

  private paused = false;
  private speed = 10;
  private overlay: Overlay = "none";
  private contours = false;
  private showTrees = true;
  private fastDry = true;

  private lastFrame = performance.now();
  private clock = 0;
  private wallClock = 0;
  private sectionClock = 0;
  private milestoneClock = 0;
  private rockClock = 0;
  private plantClock = Infinity;
  /** Smoothed simulated seconds per real second. */
  private achievedRate = 0;
  private lastStorming = false;
  private lastMode: Mode = "dry";

  /** Run the wet clock on the GPU when WebGPU is there (?cpu in the URL to compare). */
  private readonly useGpu = !new URLSearchParams(location.search).has("cpu");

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
    const s = new Session(this.mapKind, this.seed, this.stage.sunDir, () => this.setTool("dig"));
    document.getElementById("stat-date")!.title =
      `Calendar time: water, storms and seasons run on it. Riparian trees and willows grow ${s.world.params.ecologySpeed}× faster, so a forest grows up in a few years.`;
    if (this.useGpu) {
      void GpuFlow.create(s.world).then((gpu) => {
        if (this.session === s) s.attachGpu(gpu);
        else gpu?.destroy();
        this.controls?.sync();
      });
    }
    s.terrain.overlay = this.overlay;
    s.waterTable.visible = this.overlay === "watertable";
    s.water.setFilm(this.overlay !== "none");
    s.terrain.contours = this.contours;
    s.plants.showTrees = this.showTrees;
    s.timeline.fastDry = this.fastDry;
    this.stage.scene.add(s.group);
    return s;
  }

  private controlState(): ControlState {
    const s = this.session;
    return {
      paused: this.paused,
      speed: this.speed,
      rain: s.weather.rainLevel,
      storming: s.weather.storming,
      skipping: s.timeline.skipping,
      fastDry: s.timeline.fastDry,
      overlay: this.overlay,
      contours: this.contours,
      trees: this.showTrees,
      flora: PLANT_TYPES.map((t, k) => ({
        species: s.sim.vegetation.flora[k],
        kind: t.name,
        color: `rgb(${PLANT_COLORS[k].map((c) => Math.round(c * 255)).join(",")})`,
      })),
      tool: this.tools.tool,
      brush: this.tools.brush,
      map: this.mapKind,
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
    this.session.timeline.startStorm();
    this.onWetStart();
  }
  skipToStorm(): void {
    const t = this.session.timeline;
    t.skipping = t.mode === "dry" && !t.skipping;
    this.paused = false;
    this.controls.sync();
  }
  setOverlay(overlay: Overlay): void {
    this.overlay = overlay;
    this.session.terrain.overlay = overlay;
    this.session.waterTable.visible = overlay === "watertable";
    this.session.water.setFilm(overlay !== "none");
    this.session.surfaceDirty = true;
    this.controls.sync();
  }
  highlightProject(on: boolean): void {
    const s = this.session;
    const area = on ? s.focus : null;
    if (s.terrain.highlight === area) return;
    s.terrain.highlight = area;
    s.surfaceDirty = true;
  }
  toggleContours(): void {
    this.contours = !this.contours;
    this.session.terrain.contours = this.contours;
    this.controls.sync();
  }
  toggleFastDry(): void {
    const t = this.session.timeline;
    this.fastDry = !this.fastDry;
    t.fastDry = this.fastDry;
    t.skipping = false;
    this.controls.sync();
  }
  toggleTrees(): void {
    this.showTrees = !this.showTrees;
    this.session.plants.showTrees = this.showTrees;
    this.session.plantDirty = true;
    this.controls.sync();
  }
  resetRecord(): void {
    this.session.world.bedChange.fill(0);
    this.session.surfaceDirty = true;
  }
  newMap(kind: MapKind = this.mapKind): void {
    this.stage.scene.remove(this.session.group);
    this.session.dispose();
    if (kind === this.mapKind) this.seed++;
    this.mapKind = kind;
    this.session = this.createSession();
    this.controls.sync();
  }
  async saveGame(): Promise<void> {
    const s = this.session;
    const bytes = await s.save(this.seed);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/gzip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${s.kind}-day${Math.floor(s.timeline.day)}${SAVE_EXTENSION}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  async loadGame(file: File): Promise<void> {
    const save = await readSave(new Uint8Array(await file.arrayBuffer()));
    this.stage.scene.remove(this.session.group);
    this.session.dispose();
    this.mapKind = save.header.kind;
    this.seed = save.header.seed;
    this.session = this.createSession();
    this.session.load(save);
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

  /**
   * Synchronously advance (finishing any warm-up first): flowing time in seconds, dry time in
   * days. For scripts. On the GPU the wet clock runs asynchronously, so a storm that comes due
   * during the dry days ends the fast-forward there.
   */
  fastForward(wetSeconds: number, dryDays = 0): void {
    const s = this.session;
    if (s.warming) s.step(Infinity, 0);
    let guard = 0;
    while ((wetSeconds > 0 || dryDays > 0) && guard++ < 1e6) {
      const r = s.step(Math.max(0, wetSeconds), dryDays);
      if (s.timeline.mode === "wet") wetSeconds -= r.seconds;
      else dryDays -= r.seconds / 86400;
      if (r.seconds === 0 && !r.wetStarted && !r.wetEnded) break;
    }
    s.rockDirty = s.plantDirty = true;
  }

  private onWetStart(): void {
    this.paused = false;
    const t = this.session.timeline;
    if (t.inletMoved) {
      t.inletMoved = false;
      this.session.markers.updateSprings();
    }
    if (this.speed > WET_SPEED_CAP) this.speed = WET_SPEED_CAP;
    this.controls.showBanner(this.session.kind === "desert" ? "Flash flood! Here comes the water." : "Storm!", 4);
    this.controls.sync();
  }

  // --- Frame loop ---
  private frame(now: number): void {
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.clock += dt;
    const s = this.session;

    this.tools.frame(dt);
    const running = s.warming || !this.paused;
    const result = running
      ? s.step(dt * this.speed, dt * this.speed * DRY_DAYS_PER_SECOND, SIM_BUDGET_MS)
      : { seconds: 0, wetStarted: false, wetEnded: false };
    if (result.wetStarted) this.onWetStart();
    if (result.wetEnded) {
      this.controls.showBanner("The water has settled. Time speeds up until the next storm.", 3);
      this.controls.sync();
    }
    // Smooth the displayed rate, but restart it when the clock changes gear (wet <-> dry).
    const rate = dt > 0 ? result.seconds / dt : 0;
    if (s.timeline.mode !== this.lastMode) this.achievedRate = rate;
    else this.achievedRate += (rate - this.achievedRate) * 0.1;
    this.lastMode = s.timeline.mode;

    if (s.terrain.salmon !== s.metrics.salmon) {
      s.terrain.salmon = s.metrics.salmon;
      s.surfaceDirty = true;
    }
    if (s.surfaceDirty) {
      s.surfaceDirty = false;
      s.terrain.update();
      s.water.update();
    }
    s.water.animate(this.clock, this.stage.lightLevel);
    this.updatePeriodic(dt);
    this.rain.update(s.weather.visualIntensity, dt, this.stage.controls.target);
    this.stage.setWeather(s.weather.visualIntensity, dt);

    const t = s.timeline;
    const m = s.metrics;
    this.controls.showStats({
      year: t.year,
      dayOfYear: t.dayOfYear,
      mode: s.warming ? "warming" : t.mode,
      engine: s.engine,
      daysToStorm: t.daysToStorm,
      rate: running ? this.achievedRate : 0,
      biomass: m.biomass,
      grass: m.grass,
      biomassChange: m.biomassChange,
      waterTableChange: m.waterTableChange,
      tableDepth: m.hasFocus ? m.focusDepth : NaN,
      tableDepthStart: m.hasFocus ? m.focusDepthStart : NaN,
      plantCover: m.focusCover,
      plantCoverStart: m.focusCoverStart,
      recharge: m.recharge,
      soilLost: m.soilLost,
      cover: m.cover,
      humus: m.humus,
      humusStart: m.humusStart,
      beaverFamilies: s.sim.beavers.colonies.length,
      beavers: s.sim.beavers.population,
      plants: m.byType,
      peat: m.peat,
      peatStart: m.peatStart,
    });
    if (s.weather.storming !== this.lastStorming) {
      this.lastStorming = s.weather.storming;
      this.controls.sync();
    }
    this.stage.render();
    requestAnimationFrame((time) => this.frame(time));
  }

  /** Refresh the slower-changing views on their own clocks. Rocks refresh regularly because slumping moves them. */
  private updatePeriodic(dt: number): void {
    const s = this.session;
    s.beaverView.update(dt);
    // A felled tree must leave its spot as it starts to fall.
    if (s.fellings.update(dt)) s.plantDirty = true;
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
      s.waterTable.update();
    }
    this.milestoneClock += dt;
    if (this.milestoneClock > 0.5) {
      this.milestoneClock = 0;
      const reached = s.milestones.check();
      for (const message of reached) this.controls.showBanner(message, 5);
      for (const message of s.goals.check()) this.controls.showBanner(message, 6);
      this.controls.showGoals(s.goals.brief, s.goals.view());
      for (const message of s.sim.beavers.takeEvents()) this.controls.showBanner(message, 6);
    }
    this.sectionClock += dt;
    if (s.section.visible && this.sectionClock > SECTION_REFRESH_S) {
      this.sectionClock = 0;
      s.section.draw();
    }
  }
}
