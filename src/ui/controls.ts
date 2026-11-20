import type { Overlay } from "../render/terrainView";
import type { RainLevel } from "../sim/weather";
import type { Tool } from "./tools";

/** Actions the control panels can trigger. */
export interface GameActions {
  togglePause(): void;
  setSpeed(speed: number): void;
  setRain(level: RainLevel): void;
  startStorm(): void;
  setOverlay(overlay: Overlay): void;
  resetRecord(): void;
  newMap(): void;
  setTool(tool: Tool): void;
  setBrush(radius: number): void;
  undo(): void;
}

/** Current state the panels reflect. */
export interface ControlState {
  paused: boolean;
  speed: number;
  rain: RainLevel;
  storming: boolean;
  overlay: Overlay;
  tool: Tool;
  brush: number;
}

export interface Stats {
  timeSeconds: number;
  achievedSpeed: number;
  /** True while the opening fast-forward fills the creek. */
  warming: boolean;
  outflow: number;
  /** m³/h */
  sedimentYield: number;
  /** 0..1 */
  cover: number;
  waterOnLand: number;
}

const OVERLAYS: Overlay[] = ["none", "erosion", "depth", "speed", "sediment", "moisture", "cover"];
const TOOLS: Tool[] = ["dig", "fill", "smooth", "rock", "plant", "spring", "section"];

const LEGENDS: Partial<Record<Overlay, { ramp: string; lo: string; hi: string }>> = {
  erosion: { ramp: "linear-gradient(90deg,#d9402c,#f2f2eb,#2f6fd6)", lo: "eroded", hi: "deposited" },
  depth: { ramp: "linear-gradient(90deg,#eef2f7,#1559a0)", lo: "shallow", hi: "1.5 m+" },
  speed: { ramp: "linear-gradient(90deg,#eef2f7,#1559a0)", lo: "still", hi: "2 m/s+" },
  sediment: { ramp: "linear-gradient(90deg,#eef2f7,#1559a0)", lo: "clear", hi: "muddy" },
  moisture: { ramp: "linear-gradient(90deg,#eef2f7,#1559a0)", lo: "dry", hi: "saturated" },
  cover: { ramp: "linear-gradient(90deg,#d9e6bf,#40731f)", lo: "sparse", hi: "full cover" },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function formatTime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(sec).padStart(2, "0")}`;
}

function formatVolume(m3: number): string {
  return m3 >= 1000 ? `${(m3 / 1000).toFixed(1)}k m³` : `${m3.toFixed(m3 < 10 ? 1 : 0)} m³`;
}

/** Binds the HTML panels to game actions and keyboard shortcuts. */
export class Controls {
  private readonly overlaySelect = $<HTMLSelectElement>("overlay");
  private readonly brushInput = $<HTMLInputElement>("brush-size");

  constructor(private readonly actions: GameActions, private readonly state: () => ControlState) {
    $("btn-pause").addEventListener("click", () => actions.togglePause());
    document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) =>
      b.addEventListener("click", () => actions.setSpeed(Number(b.dataset.speed))),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-rain]").forEach((b) =>
      b.addEventListener("click", () => actions.setRain(Number(b.dataset.rain) as RainLevel)),
    );
    $("btn-storm").addEventListener("click", () => actions.startStorm());
    this.overlaySelect.addEventListener("change", () => actions.setOverlay(this.overlaySelect.value as Overlay));
    $("btn-reset-overlay").addEventListener("click", () => actions.resetRecord());
    $("btn-new-map").addEventListener("click", () => actions.newMap());
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.addEventListener("click", () => actions.setTool(b.dataset.tool as Tool)),
    );
    $("btn-undo").addEventListener("click", () => actions.undo());
    this.brushInput.addEventListener("input", () => actions.setBrush(Number(this.brushInput.value)));
    window.addEventListener("keydown", (e) => this.onKey(e));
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
    else if (e.key === "o" || e.key === "O") a.setOverlay(OVERLAYS[(OVERLAYS.indexOf(s.overlay) + 1) % OVERLAYS.length]);
    else if (e.key === "h" || e.key === "H") $("help").classList.toggle("hidden");
  }

  /** Reflect state in button highlights and inputs. */
  sync(): void {
    const s = this.state();
    $("btn-pause").textContent = s.paused ? "▶" : "❚❚";
    $("btn-pause").classList.toggle("active", s.paused);
    document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.speed) === s.speed),
    );
    document.querySelectorAll<HTMLButtonElement>("[data-rain]").forEach((b) =>
      b.classList.toggle("active", Number(b.dataset.rain) === s.rain),
    );
    $("btn-storm").classList.toggle("active", s.storming);
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.classList.toggle("active", b.dataset.tool === s.tool),
    );
    this.overlaySelect.value = s.overlay;
    this.brushInput.value = String(s.brush);
    const legend = LEGENDS[s.overlay];
    $("legend").innerHTML = legend
      ? `<div class="ramp" style="background:${legend.ramp}"></div><div class="ends"><span>${legend.lo}</span><span>${legend.hi}</span></div>`
      : "";
  }

  showStats(st: Stats): void {
    $("stat-time").textContent = formatTime(st.timeSeconds);
    $("stat-speed").textContent = st.warming
      ? "filling creek…"
      : st.achievedSpeed > 0
        ? `${st.achievedSpeed.toFixed(0)}×`
        : "paused";
    $("stat-outflow").textContent = `${st.outflow.toFixed(2)} m³/s`;
    $("stat-sediment").textContent = `${st.sedimentYield.toFixed(st.sedimentYield < 10 ? 1 : 0)} m³/h`;
    $("stat-cover").textContent = `${(st.cover * 100).toFixed(0)}%`;
    $("stat-water").textContent = formatVolume(st.waterOnLand);
  }
}
