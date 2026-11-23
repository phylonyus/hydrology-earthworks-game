import { it } from "vitest";
import { buildScenario } from "../src/sim/maps";
import { makeRng } from "../src/sim/noise";

/** Opt-in: VALLEY=1. The beaver valley with wet spells for 180 days: dams, ponds, and where water gets away. */
const out = (s: string) => process.stderr.write(s + "\n");
it.runIf(process.env.VALLEY)("beaver valley dam shapes", { timeout: 4 * 3_600_000 }, () => {
  const { world: w, sim, timeline: t } = buildScenario("beaver", 1);
  (sim.beavers as unknown as { rand: () => number }).rand = makeRng(Number(process.env.SEED ?? 5));
  const W = w.width;
  const xy = (j: number) => `(${j % W},${Math.floor(j / W)})`;
  let next = Number(process.env.EVERY ?? 30);
  while (t.day < Number(process.env.DAYS ?? 180)) {
    t.advance(120, 5);
    if (t.day > next) {
      next += Number(process.env.EVERY ?? 30);
      out(`day ${t.day.toFixed(0)} colonies ${sim.beavers.colonies.map((c) => `${xy(c.pond)} dam ${c.dam.length} lvl ${w.waterLevel(c.pond).toFixed(2)} wood ${c.wood.toFixed(2)} stock ${c.stock.toFixed(0)} hard ${c.hardship.toFixed(0)} size ${c.size}`).join("; ")}`);
    }
  }
  const b = sim.beavers as unknown as Record<string, (...a: unknown[]) => unknown> & { isDam: Uint8Array };
  for (const c of sim.beavers.colonies) {
    if (c.dam.length === 0) continue;
    const level = w.waterLevel(c.pond);
    for (const j of c.dam) b.isDam[j] = 1;
    const pond = b.pondAround(c.pond, level) as number[];
    for (const j of c.dam) b.isDam[j] = 0;
    const top = Math.min(level + 0.15, Math.min(...c.damBase) + 1.5);
    const onDam = new Set(c.dam);
    const escapes = (b.rim(pond, top) as number[]).filter((j) => !onDam.has(j) && w.ground(j) <= level + 0.005 && (b.lowestOutside(j) as number) < level - 0.01);
    const inPond = new Set(pond);
    b.unmark(pond);
    const dist = (j: number) => Math.min(...c.dam.map((d) => Math.hypot((d % W) - (j % W), Math.floor(d / W) - Math.floor(j / W))));
    out(`\ncolony ${xy(c.pond)} lodge ${xy(c.lodge)} dam ${c.dam.length} level ${level.toFixed(2)} top ${top.toFixed(2)} pond ${pond.length} cells, flow ${c.damFlow} axis ${c.damAxis}`);
    out(`dam ${c.dam.map((j, k) => `${xy(j)}+${(w.ground(j) - c.damBase[k]).toFixed(2)}/${(w.ground(j) - top).toFixed(2)}`).join(" ")}`);
    {
      const work = c.dam.filter((j) => w.ground(j) < top - 0.01);
      const home = (b.deepestNear as (c: unknown) => number).call(b, c);
      out(`home ${xy(home)} depth ${w.surfaceDepth(home).toFixed(2)} (dry < 0.15) work ${work.length}`);
    }
    out(`wood ${c.wood.toFixed(2)} stock ${c.stock.toFixed(0)} hardship ${c.hardship.toFixed(0)} size ${c.size} leaking ${c.leaking}`);
    out(`escapes ${escapes.map((j) => `${xy(j)} d${dist(j).toFixed(1)} out${((b.lowestOutside(j) as number) - level).toFixed(2)} ground${(w.ground(j) - level).toFixed(2)} wl${(w.waterLevel(j) - level).toFixed(2)}`).join(" ")}`);
    const B = sim.beavers as unknown as { builtAt: Float64Array };
    const extra: string[] = [];
    for (let i = 0; i < w.cells; i++) if (B.builtAt[i] > -Infinity && !onDam.has(i) && true) extra.push(`${xy(i)} g${(w.ground(i) - level).toFixed(2)}`);
    out(`built off the dam ${extra.join(" ")}`);
    const cells = [...c.dam, ...escapes];
    const xs = cells.map((j) => j % W);
    const ys = cells.map((j) => Math.floor(j / W));
    for (let y = Math.max(0, Math.min(...ys) - 5); y <= Math.min(w.height - 1, Math.max(...ys) + 5); y++) {
      let s = `${String(y).padStart(4)} `;
      for (let x = Math.max(0, Math.min(...xs) - 6); x <= Math.min(W - 1, Math.max(...xs) + 6); x++) {
        const i = y * W + x;
        s += onDam.has(i) ? String(Math.min(9, Math.max(0, Math.round((w.ground(i) - c.damBase[c.dam.indexOf(i)]) * 10)))) : escapes.includes(i) ? "E" : i === c.lodge ? "L" : inPond.has(i) ? "~" : w.surfaceDepth(i) > 0.05 ? "-" : ".";
      }
      out(s);
    }
  }
});
