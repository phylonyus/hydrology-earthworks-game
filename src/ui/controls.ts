import { type Brief, type Gauge, HOLD, type ObjectiveView } from "../goals";
import { VIVID_CSS } from "../render/palette";
import { FISH_COLORS, type Overlay, SPAWN_COLORS } from "../render/terrainView";
import { HABITAT } from "../sim/salmon";
import type { MapKind } from "../sim/maps";
import type { RainLevel } from "../sim/weather";
import type { Tool } from "./tools";
import { formatTime } from "./clock";

/** Actions the control panels can trigger. */
export interface GameActions {
  togglePause(): void;
  setSpeed(speed: number): void;
  setRain(level: RainLevel): void;
  startStorm(): void;
  skipToStorm(): void;
  setOverlay(overlay: Overlay): void;
  toggleContours(): void;
  toggleTrees(): void;
  toggleFastDry(): void;
  resetRecord(): void;
  newMap(kind?: MapKind): void;
  /** Save the whole game to a file the browser downloads. */
  saveGame(): Promise<void>;
  /** Load a game saved to a file. */
  loadGame(file: File): Promise<void>;
  setTool(tool: Tool): void;
  setBrush(radius: number): void;
  undo(): void;
  /** Light up the project area on the map (while the pointer is over the project's goals). */
  highlightProject(on: boolean): void;
}

/** Current state the panels reflect. */
export interface ControlState {
  paused: boolean;
  speed: number;
  rain: RainLevel;
  storming: boolean;
  skipping: boolean;
  fastDry: boolean;
  overlay: Overlay;
  contours: boolean;
  trees: boolean;
  /** The map's plants: species, what they are, and their swatch (CSS colour). */
  flora: Array<{ species: string | null; kind: string; color: string }>;
  tool: Tool;
  brush: number;
  map: MapKind;
}

export interface Stats {
  year: number;
  dayOfYear: number;
  mode: "wet" | "dry" | "warming";
  /** Which engine runs the wet clock. */
  engine: "GPU" | "CPU";
  daysToStorm: number;
  /** Simulated seconds per real second. */
  rate: number;
  /** Woody biomass, kg */
  biomass: number;
  /** Grass biomass, kg */
  grass: number;
  /** Fraction change since the start. */
  biomassChange: number;
  /** m */
  waterTableChange: number;
  /** Mean depth to the water table under the project area, now and at the start (m); NaN on maps without one. */
  tableDepth: number;
  tableDepthStart: number;
  /** m³ */
  recharge: number;
  /** m³ */
  soilLost: number;
  /** 0..1 */
  cover: number;
  /** Topsoil organic fraction now and at the start (0..1). */
  humus: number;
  humusStart: number;
  beaverFamilies: number;
  beavers: number;
  /** Living biomass per plant type (kg), indexed like ControlState.flora. */
  plants: number[];
  /** Cover per plant type (0..1) over the project area (the whole map without one), now and at the start. */
  plantCover: number[];
  plantCoverStart: number[];
  /** Peat on the map now and at the start (m³). */
  peat: number;
  peatStart: number;
}

const OVERLAYS: Overlay[] = ["none", "erosion", "depth", "speed", "sediment", "moisture", "recharge", "watertable", "cover", "plants", "peat", "humus", "fish", "spawning"];
/** The salmon creek's own overlays. */
const SALMON_OVERLAYS: Overlay[] = ["fish", "spawning"];
/** The fish route overlay's key. */
const FISH_KEY: Array<[readonly number[], string]> = [
  [FISH_COLORS.path, "fish get here"],
  [FISH_COLORS.stopped, "fish stopped: too shallow, too fast, or a step too high"],
  [FISH_COLORS.pool, "pool they can reach (1 m deep or more)"],
];
/** The spawning gravel overlay's key: the bed, then each near miss and what would fix it. */
const SPAWN_KEY: Array<[readonly number[], string]> = [
  [SPAWN_COLORS[HABITAT.SPAWN]!, "spawning gravel"],
  [SPAWN_COLORS[HABITAT.SHALLOW]!, "gravel, water too shallow (under 0.15 m): narrow the channel"],
  [SPAWN_COLORS[HABITAT.SLOW]!, "gravel, water too slow (under 0.3 m/s): narrow or steepen it"],
  [SPAWN_COLORS[HABITAT.FAST]!, "gravel, water too fast (over 1.2 m/s): widen it, or wood to slow it"],
  [SPAWN_COLORS[HABITAT.FINE]!, "right water, but a bed of sand, silt or clay: move the channel onto gravel"],
  [SPAWN_COLORS[HABITAT.BOULDERS]!, "right water, but boulders"],
];
const css = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;
const TOOLS: Tool[] = ["dig", "fill", "smooth", "rock", "wood", "plant", "spring", "section"];

const LEGENDS: Partial<Record<Overlay, { ramp: string; lo: string; hi: string }>> = {
  erosion: { ramp: "linear-gradient(90deg,#d9402c,#f2f2eb,#2f6fd6)", lo: "eroded", hi: "deposited" },
  depth: { ramp: VIVID_CSS, lo: "shallow", hi: "1.5 m+" },
  speed: { ramp: VIVID_CSS, lo: "still", hi: "2 m/s+" },
  sediment: { ramp: VIVID_CSS, lo: "clear", hi: "muddy" },
  moisture: { ramp: VIVID_CSS, lo: "dry", hi: "saturated" },
  cover: { ramp: VIVID_CSS, lo: "sparse", hi: "full cover" },
  humus: { ramp: VIVID_CSS, lo: "bare mineral", hi: "5%+ humus" },
  peat: { ramp: VIVID_CSS, lo: "a few cm of peat", hi: "2 m+" },
  recharge: { ramp: VIVID_CSS, lo: "0.1 mm/day soaking down", hi: "100 mm/day" },
  watertable: {
    ramp: "linear-gradient(90deg,#59f2ff 0%,#73ff8c 8%,#33cc99 40%,#4089ff 45%,#26408f 100%)",
    lo: "at surface · tree roots (4.5 m)",
    hi: "deep · aqua grid: perched",
  },
};

/**
 * A goal's gauge: a track running from worse (left) to better (right), the target band shaded
 * from the target on to the better end, a tick where the measure started and a needle where it
 * is now. It spans the start, now and target, with room past the target to show the band.
 */
export function gaugeHtml(g: Gauge): string {
  const values = [g.start, g.now, g.target].filter((v) => !Number.isNaN(v));
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const span = hi - lo || Math.abs(g.target) || 1;
  // Room beyond the target (or the needle, if it's past it) on the better side, and a little on the worse.
  if (g.better > 0) {
    hi += 0.15 * span;
    lo -= 0.05 * span;
  } else {
    lo -= 0.15 * span;
    hi += 0.05 * span;
  }
  const at = (v: number) => (100 * (g.better > 0 ? v - lo : hi - v)) / (hi - lo);
  const pct = (v: number) => `${Math.max(0, Math.min(100, at(v))).toFixed(1)}%`;
  const start = Number.isNaN(g.start) ? "" : `<s style="left:${pct(g.start)}"></s>`;
  const needle = Number.isNaN(g.now) ? "" : `<i style="left:${pct(g.now)}"></i>`;
  return `<div class="gauge"><b style="left:${pct(g.target)}"></b>${start}${needle}</div>`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

function formatDate(year: number, doy: number): string {
  const d = Math.floor(doy);
  let m = 11;
  while (MONTH_START[m] > d) m--;
  return `Year ${year} · ${MONTHS[m]} ${d - MONTH_START[m] + 1}`;
}

function formatMass(kg: number): string {
  return kg >= 1000 ? `${(kg / 1000).toFixed(kg < 10000 ? 2 : 1)} t` : `${kg.toFixed(0)} kg`;
}

function signed(v: number, digits: number, unit: string): string {
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}${unit}`;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function formatVolume(m3: number): string {
  return m3 >= 1000 ? `${(m3 / 1000).toFixed(1)}k m³` : `${m3.toFixed(m3 < 10 ? 1 : 0)} m³`;
}

/** Binds the HTML panels to game actions and keyboard shortcuts. */
export class Controls {
  private readonly overlaySelect = $<HTMLSelectElement>("overlay");
  private readonly brushInput = $<HTMLInputElement>("brush-size");
  private readonly mapSelect = $<HTMLSelectElement>("map");
  private bannerTimer = 0;
  private readonly bannerQueue: { text: string; seconds: number }[] = [];

  private flora: ControlState["flora"] = [];

  constructor(private readonly actions: GameActions, private readonly state: () => ControlState) {
    $("btn-pause").addEventListener("click", () => actions.togglePause());
    document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) =>
      b.addEventListener("click", () => actions.setSpeed(Number(b.dataset.speed))),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-rain]").forEach((b) =>
      b.addEventListener("click", () => actions.setRain(Number(b.dataset.rain) as RainLevel)),
    );
    $("btn-storm").addEventListener("click", () => actions.startStorm());
    $("btn-skip").addEventListener("click", () => actions.skipToStorm());
    $("btn-fast-dry").addEventListener("click", () => actions.toggleFastDry());
    this.overlaySelect.addEventListener("change", () => actions.setOverlay(this.overlaySelect.value as Overlay));
    $("btn-reset-overlay").addEventListener("click", () => actions.resetRecord());
    $("btn-contours").addEventListener("click", () => actions.toggleContours());
    $("btn-trees").addEventListener("click", () => actions.toggleTrees());
    $("btn-new-map").addEventListener("click", () => actions.newMap());
    const gear = $("btn-settings");
    gear.addEventListener("click", () => {
      const open = $("settings").classList.toggle("hidden") === false;
      $("main-controls").classList.toggle("hidden", open);
      gear.classList.toggle("active", open);
      gear.setAttribute("aria-pressed", String(open));
    });
    const fail = (what: string) => (e: unknown) => alert(`Couldn't ${what} the game: ${e instanceof Error ? e.message : e}`);
    $("btn-save").addEventListener("click", () => actions.saveGame().catch(fail("save")));
    const picker = $("load-file") as HTMLInputElement;
    $("btn-load").addEventListener("click", () => picker.click());
    picker.addEventListener("change", () => {
      const file = picker.files?.[0];
      picker.value = "";
      if (file) actions.loadGame(file).catch(fail("load"));
    });
    this.mapSelect.addEventListener("change", () => actions.newMap(this.mapSelect.value as MapKind));
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => actions.setTool(b.dataset.tool as Tool)),
    );
    $("btn-undo").addEventListener("click", () => actions.undo());
    this.brushInput.addEventListener("input", () => actions.setBrush(Number(this.brushInput.value)));
    window.addEventListener("keydown", (e) => this.onKey(e));
    $("project").addEventListener("mouseenter", () => actions.highlightProject(true));
    $("project").addEventListener("mouseleave", () => actions.highlightProject(false));
    this.showWelcomeOnce();
  }

  /** Show the getting-started card on a first visit. */
  private showWelcomeOnce(): void {
    const KEY = "earthworks.welcomed";
    let seen = false;
    try {
      seen = localStorage.getItem(KEY) === "1";
    } catch {
      // Storage unavailable (private mode): just show the card.
    }
    if (seen) return;
    const card = $("welcome");
    card.classList.remove("hidden");
    $("btn-welcome").addEventListener("click", () => {
      card.classList.add("hidden");
      try {
        localStorage.setItem(KEY, "1");
      } catch {
        // Ignore: the card will simply show again next time.
      }
    });
  }

  private onKey(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const s = this.state();
    const a = this.actions;
    if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      a.undo();
      return;
    }
    const n = Number(e.key);
    if (n >= 1 && n <= TOOLS.length) a.setTool(TOOLS[n - 1]);
    else if (e.key === " ") {
      e.preventDefault();
      a.togglePause();
    } else if (e.key === "[") a.setBrush(Math.max(1, s.brush - 0.5));
    else if (e.key === "]") a.setBrush(Math.min(14, s.brush + 0.5));
    else if (e.key === "r" || e.key === "R") a.setRain(((s.rain + 1) % 3) as RainLevel);
    else if (e.key === "t" || e.key === "T") a.startStorm();
    else if (e.key === "n" || e.key === "N") a.skipToStorm();
    else if (e.key === "f" || e.key === "F") a.toggleFastDry();
    else if (e.key === "o" || e.key === "O") {
      const list = s.map === "salmon" ? OVERLAYS : OVERLAYS.filter((o) => !SALMON_OVERLAYS.includes(o));
      a.setOverlay(list[(list.indexOf(s.overlay) + 1) % list.length]);
    }
    else if (e.key === "h" || e.key === "H") $("help").classList.toggle("hidden");
    else if (e.key === "c" || e.key === "C") a.toggleContours();
    else if (e.key === "v" || e.key === "V") a.toggleTrees();
  }

  /** Reflect state in button highlights and inputs. */
  sync(): void {
    const s = this.state();
    $("btn-pause").textContent = s.paused ? "▶" : "❚❚";
    $("btn-pause").classList.toggle("active", s.paused);
    $("btn-contours").classList.toggle("active", s.contours);
    $("btn-trees").classList.toggle("active", s.trees);
    document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.speed) === s.speed),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-rain]").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.rain) === s.rain),
    );
    $("btn-storm").classList.toggle("active", s.storming);
    $("btn-skip").classList.toggle("active", s.skipping);
    ($("btn-skip") as HTMLButtonElement).disabled = !s.fastDry;
    $("btn-fast-dry").classList.toggle("active", s.fastDry);
    this.mapSelect.value = s.map;
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.classList.toggle("active", b.dataset.tool === s.tool),
    );
    this.overlaySelect.value = s.overlay;
    this.brushInput.value = String(s.brush);
    const legend = LEGENDS[s.overlay];
    // The salmon survey belongs to the salmon creek alone.
    for (const o of SALMON_OVERLAYS) {
      const option = this.overlaySelect.querySelector<HTMLOptionElement>(`option[value="${o}"]`);
      if (option) option.hidden = s.map !== "salmon";
    }
    if (s.overlay === "fish" || s.overlay === "spawning") {
      const key = s.overlay === "fish" ? FISH_KEY : SPAWN_KEY;
      $("legend").innerHTML =
        key.map(([c, label]) => `<div class="swatch-row"><span class="swatch" style="background:${css(c)}"></span>${label}</div>`).join("") +
        `<div class="swatch-row">surveyed as each storm's high water falls back</div>`;
    } else if (s.overlay === "plants") {
      $("legend").innerHTML = s.flora
        .filter((f) => f.species !== null)
        .map((f) => `<div class="swatch-row" title="${f.kind}"><span class="swatch" style="background:${f.color}"></span>${f.species}</div>`)
        .join("");
    } else {
      $("legend").innerHTML = legend
        ? `<div class="ramp" style="background:${legend.ramp}"></div><div class="ends"><span>${legend.lo}</span><span>${legend.hi}</span></div>`
        : "";
    }
    this.flora = s.flora;
  }

  showStats(st: Stats): void {
    // The hour only means something while the water moves second by second (dry spells go a day at a time).
    const clock = st.mode === "dry" ? "" : ` · ${formatTime(st.dayOfYear)}`;
    $("stat-date").textContent = formatDate(st.year, st.dayOfYear) + clock;
    let mode: string;
    if (st.mode === "warming") mode = "filling creek…";
    else if (st.rate === 0) mode = "paused";
    else if (st.mode === "wet") mode = `wet · water moving · ${st.rate.toFixed(0)}× · ${st.engine}`;
    else mode = `dry · ${(st.rate / 86400).toFixed(1)} days/s · storm in ~${Math.ceil(st.daysToStorm)} d`;
    $("stat-mode").textContent = mode;
    $("stat-biomass").textContent = `${formatMass(st.biomass)} (${signed(st.biomassChange * 100, 0, "%")})`;
    $("stat-biomass").classList.toggle("up", st.biomassChange > 0.005);
    $("stat-biomass").classList.toggle("down", st.biomassChange < -0.005);
    $("stat-grass").textContent = formatMass(st.grass);
    // Where there's a project area, the depth to its water table (what its goal measures).
    if (Number.isNaN(st.tableDepth)) $("stat-table").textContent = signed(st.waterTableChange, 2, " m");
    else $("stat-table").textContent = `${st.tableDepth.toFixed(2)} m down (${signed(st.tableDepth - st.tableDepthStart, 2, "")})`;
    const tableUp = Number.isNaN(st.tableDepth) ? st.waterTableChange : st.tableDepthStart - st.tableDepth;
    $("stat-table").classList.toggle("up", tableUp > 0.005);
    $("stat-table").classList.toggle("down", tableUp < -0.005);
    $("stat-recharge").textContent = formatVolume(st.recharge);
    // Shown as a balance: positive when the land is gaining soil (flood sediment trapped, humus built).
    const soil = -st.soilLost;
    $("stat-soil").textContent = (soil >= 0 ? "+" : "−") + formatVolume(Math.abs(soil));
    $("stat-soil").classList.toggle("up", soil > 1);
    $("stat-soil").classList.toggle("down", soil < -1);
    $("stat-cover").textContent = `${(st.cover * 100).toFixed(0)}%`;
    const humusChange = (st.humus - st.humusStart) * 100;
    $("stat-humus").textContent = `${(st.humus * 100).toFixed(2)}% (${signed(humusChange, 2, "")})`;
    $("stat-humus").classList.toggle("up", humusChange > 0.005);
    $("stat-humus").classList.toggle("down", humusChange < -0.005);
    const peatChange = st.peat - st.peatStart;
    $("stat-peat").textContent = st.peat < 1 ? "none" : `${formatVolume(st.peat)} (${peatChange >= 0 ? "+" : "−"}${formatVolume(Math.abs(peatChange))})`;
    $("stat-peat").classList.toggle("up", peatChange > 1);
    $("stat-peat").classList.toggle("down", peatChange < -1);
    $("stat-beavers").textContent =
      st.beaverFamilies === 0 ? "none yet" : `${st.beaverFamilies} ${st.beaverFamilies === 1 ? "family" : "families"} · ${st.beavers}`;
    // Plants on the map: species and what they are, biggest first; their mass on the whole map,
    // and their cover of the project area and its change since the start.
    const head = `<tr><th></th><th>mass</th><th>cover</th></tr>`;
    const rows =
      head +
      st.plants
        .map((kg, k) => ({ kg, k, f: this.flora[k] }))
        .filter((r) => r.f && r.f.species !== null && r.kg >= 1)
        .sort((a, b) => b.kg - a.kg)
        .map((r) => {
          const cover = st.plantCover[r.k] * 100;
          const change = cover - st.plantCoverStart[r.k] * 100;
          return (
            `<tr><td><span class="swatch" style="background:${r.f.color}"></span>${r.f.species} <span class="kind">${r.f.kind}</span></td>` +
            `<td>${formatMass(r.kg)}</td><td>${cover.toFixed(0)}% (${signed(change, 0, "")})</td></tr>`
          );
        })
        .join("");
    const list = $("plant-list");
    if (list.innerHTML !== rows) list.innerHTML = rows;
  }

  /** The map's restoration project: name, story and each objective's progress. */
  showGoals(brief: Brief, objectives: ObjectiveView[]): void {
    if ($("project-name").textContent !== brief.name) {
      $("project-name").textContent = brief.name;
      $("project-story").textContent = brief.story;
    }
    const DAY = 86400;
    const rows = objectives
      .map((o) => {
        const state = o.met ? "met" : o.holding > 0 ? "holding" : "";
        const note = o.met ? "✓" : o.holding > 0 ? `holding ${Math.floor(o.holding / DAY)}/${HOLD / DAY} d` : o.reading;
        return `<li class="${state}" title="${o.hint} (${o.reading})"><div class="row"><span>${o.label}</span><span class="reading">${note}</span></div>${gaugeHtml(o.gauge)}</li>`;
      })
      .join("");
    // Compare with what was written, not innerHTML (the browser re-serialises it), so an
    // unchanged list isn't rebuilt under the pointer every refresh.
    if (rows === this.goalRows) return;
    this.goalRows = rows;
    $("objectives").innerHTML = rows;
  }
  private goalRows = "";

  /** Briefly show a message across the top of the screen. */
  /** Queue a message for the banner; messages show one at a time, each for `seconds`. */
  showBanner(text: string, seconds: number): void {
    this.bannerQueue.push({ text, seconds });
    if (!this.bannerTimer) this.nextBanner();
  }

  private nextBanner(): void {
    const el = $("banner");
    const next = this.bannerQueue.shift();
    if (!next) {
      this.bannerTimer = 0;
      el.classList.add("hidden");
      return;
    }
    el.textContent = next.text;
    el.classList.remove("hidden");
    this.bannerTimer = window.setTimeout(() => this.nextBanner(), next.seconds * 1000);
  }
}
