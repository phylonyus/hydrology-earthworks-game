import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { buildScenario } from "../src/sim/maps";

const SPEED = Number(process.env.SPEED ?? 50);

/**
 * Pacing diagnostic (opt-in): PACING=1 LOG=pacing.log npx vitest run test/pacing.test.ts
 * Plays the desert (with check dams) through the game loop at 50x, 60 frames a second with the
 * game's 13 ms sim budget, and logs each phase's real-time length: dry spell, storm, settling.
 * At 30x before the speed retune: dry 3-8 s, storm 134 s at 18x (a 40-minute storm), settling 34 s at 26x.
 */
it.runIf(process.env.PACING)("storm cycle pacing at 50x", { timeout: 1200000 }, () => {
  const sc = buildScenario("desert", 1);
  const { timeline: t } = sc;
  // Some check dams, as a player would have.
  const w = sc.world;
  const W = w.width;
  for (const y of [40, 70, 100, 160, 190, 220]) {
    let lo = W, hi = -1;
    for (let x = 0; x < W; x++) if (w.soil.topFrac(y * W + x, 0) > 0.8) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    for (let x = lo - 3; x <= hi + 3; x++) for (let dy = 0; dy < 2; dy++) w.rock[(y + dy) * W + x] += 0.5;
  }
  const frame = 1 / 60;
  let frames = 0;
  let phaseStart = 0;
  let phase = "";
  let simStart = 0;
  let simTime = 0;
  const log: string[] = [];
  let cpu = 0;
  while (t.day < 200 && log.length < 10) {
    const c0 = performance.now();
    const r = t.advance(frame * SPEED, frame * SPEED * 0.25, 13);
    simTime += t.mode === "flood" ? r.seconds : 0;
    cpu += performance.now() - c0;
    frames++;
    const now = t.mode === "dry" ? "dry" : sc.weather.storming ? "storm" : "settle";
    if (now !== phase) {
      if (phase) appendFileSync(process.env.LOG!, `${phase} ${((frames - phaseStart) * frame).toFixed(0)}s` + (phase !== "dry" ? ` (${((simTime - simStart) / ((frames - phaseStart) * frame)).toFixed(0)}x)` : "") + ` cpu/frame ${(cpu / frames).toFixed(1)}ms
`);
      if (phase) log.push(`${phase} ${((frames - phaseStart) * frame).toFixed(0)}s` + (phase !== "dry" ? ` (${((simTime - simStart) / ((frames - phaseStart) * frame)).toFixed(0)}x)` : ""));
      phaseStart = frames;
      simStart = simTime;
      phase = now;
    }
  }
  console.log(log.join(" | "));
  console.log(`mean sim ms/frame ${(cpu / frames).toFixed(1)}`);
});
