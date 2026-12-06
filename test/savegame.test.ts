import { describe, expect, it } from "vitest";
import { addLoose, dig } from "../src/sim/edits";
import { buildScenario, type Scenario } from "../src/sim/maps";
import { Metrics } from "../src/sim/metrics";
import { readSave, saveGame, type SaveHeader } from "../src/sim/savegame";

const roots = (sc: Scenario, m: Metrics) => ({ world: sc.world, sim: sc.sim, weather: sc.weather, timeline: sc.timeline, metrics: m });
const header = (sc: Scenario): SaveHeader => ({ version: 1, kind: sc.kind, seed: 1, day: sc.timeline.day, savedAt: "", solver: "CPU", params: sc.world.params });

/** Run a game on: a few hours of flowing water, then dry days. */
function play(sc: Scenario, m: Metrics, wet: number): void {
  sc.timeline.fastDry = false;
  for (let s = 0; s < wet; s += 120) sc.timeline.advance(120, 1);
  sc.timeline.fastDry = true;
  for (let d = 0; d < 4; d++) sc.timeline.advance(120, 1);
  m.update();
}

describe("Save files", () => {
  it("a loaded game carries on exactly as the one saved would have", { timeout: 1_200_000 }, async () => {
    const a = buildScenario("salmon", 1);
    const ma = new Metrics(a.sim, a.focus, true);
    // The player's work: a hole dug in the ditch, and rock dropped at the drop.
    const W = a.world.width;
    dig(a.world, 60, 200, 3, 0.6);
    for (let x = 55; x < 65; x++) addLoose(a.world, 211 * W + x, 0.4, false);
    a.sim.hydrology.soilChanged();
    play(a, ma, 3600);

    const file = await saveGame(header(a), roots(a, ma));
    const save = await readSave(file);
    expect(save.header.kind).toBe("salmon");
    const b = buildScenario(save.header.kind, save.header.seed);
    const mb = new Metrics(b.sim, b.focus, true);
    // (A fresh map isn't already the saved one.)
    expect(b.world.soil.total.some((v, i) => v !== a.world.soil.total[i])).toBe(true);
    // The whole 256 by 256 map fits in a file small enough to send.
    expect(file.byteLength).toBeLessThan(40e6);
    process.stderr.write(`save file ${(file.byteLength / 1e6).toFixed(1)} MB
`);
    expect(save.apply(roots(b, mb))).toEqual([]);
    b.sim.invalidateGpu();

    // Both carry on alike, step for step.
    play(a, ma, 1800);
    play(b, mb, 1800);
    expect(b.timeline.day).toBe(a.timeline.day);
    expect(b.sim.time).toBe(a.sim.time);
    const same = (x: ArrayLike<number>, y: ArrayLike<number>) => {
      expect(y.length).toBe(x.length);
      let diff = 0;
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i] && !(Number.isNaN(x[i]) && Number.isNaN(y[i]))) diff++;
      return diff;
    };
    expect(same(a.world.water, b.world.water)).toBe(0);
    expect(same(a.world.sediment, b.world.sediment)).toBe(0);
    expect(same(a.world.rock, b.world.rock)).toBe(0);
    expect(same(a.world.soil.total, b.world.soil.total)).toBe(0);
    expect(same(a.sim.groundwater.head, b.sim.groundwater.head)).toBe(0);
    a.sim.vegetation.biomass.forEach((x, k) => expect(same(x, b.sim.vegetation.biomass[k])).toBe(0));
    expect(JSON.stringify(b.world.sources)).toBe(JSON.stringify(a.world.sources));
    expect(b.sim.beavers.colonies.length).toBe(a.sim.beavers.colonies.length);
    expect(mb.focusDepth).toBe(ma.focusDepth);
    // The storms to come: the climate's random stream picks up where it was.
    expect(b.timeline.daysToStorm).toBe(a.timeline.daysToStorm);
    const rng = (sc: Scenario) => (sc.timeline as unknown as { climate: { rng: { state: number } } }).climate.rng.state;
    expect(rng(b)).toBe(rng(a));
  });

  it("refuses a file that isn't a save", async () => {
    const bytes = new Uint8Array(await new Response(new Blob(["hello"]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    await expect(readSave(bytes)).rejects.toThrow(/save file/);
  });
});
