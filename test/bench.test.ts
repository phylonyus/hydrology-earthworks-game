import { it } from "vitest";
import { defaultParams } from "../src/sim/params";
import { Simulation } from "../src/sim/simulation";
import { generateValley } from "../src/sim/terrain";
import { World } from "../src/sim/world";

/** Performance probe; run with BENCH=1 npm test. */
it.runIf(process.env.BENCH)("benchmark 256² valley", { timeout: 60000 }, () => {
  const w = new World(256, 256, defaultParams());
  generateValley(w);
  const sim = new Simulation(w);
  sim.advance(120); // let the creek establish
  const t0 = performance.now();
  let steps = 0;
  const simStart = sim.time;
  while (performance.now() - t0 < 3000) {
    sim.advance(1e9, 1);
    steps++;
  }
  const ms = (performance.now() - t0) / steps;
  const dt = (sim.time - simStart) / steps;
  process.stdout.write(`substep ${ms.toFixed(2)} ms, mean dt ${dt.toFixed(3)} s, ${(dt / ms * 1000).toFixed(1)}x realtime on one core\n`);
});
