import { MAX_LEAP, MAX_SPEED, PASS_DEPTH, SKITTER_DEPTH, SWIM_RISE, TAKEOFF_DEPTH, LEAP_POOL } from "../src/sim/salmon";
import type { World } from "../src/sim/world";

/**
 * Where the fish stop and why: for each cell they couldn't get into (survey path 2), the first
 * of the passage rules (surveySalmon) it fails from the best cell beside it they did reach.
 * Lists the furthest-up ones, then a tally of the reasons.
 */
export function whyStopped(world: World, path: Uint8Array, rows = 12): string {
  const W = world.width;
  const H = world.height;
  const speed = (i: number) => Math.hypot(world.vx[i], world.vy[i]);
  const stops: Array<{ y: number; line: string; why: string }> = [];
  let top = H;
  for (let i = 0; i < world.cells; i++) if (path[i] === 1) top = Math.min(top, Math.floor(i / W));
  for (let j = 0; j < world.cells; j++) {
    if (path[j] !== 2) continue;
    const x = j % W;
    const y = (j - x) / W;
    const h = world.water[j];
    let best: { why: string; rank: number; from: number } | null = null;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ax = x + dx;
        const ay = y + dy;
        if ((!dx && !dy) || ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
        const a = ay * W + ax;
        if (path[a] !== 1) continue;
        const rise = world.waterLevel(j) - world.waterLevel(a);
        let why: string;
        let rank: number;
        if (rise > MAX_LEAP) (why = `step ${rise.toFixed(2)} m: too high to leap (max ${MAX_LEAP})`), (rank = 0);
        else if (rise > SWIM_RISE && world.water[a] < Math.max(TAKEOFF_DEPTH, LEAP_POOL * rise))
          (why = `step ${rise.toFixed(2)} m from a pool only ${world.water[a].toFixed(2)} m deep (needs ${Math.max(TAKEOFF_DEPTH, LEAP_POOL * rise).toFixed(2)})`), (rank = 1);
        else if (rise <= SWIM_RISE && speed(j) > MAX_SPEED) (why = `too fast: ${speed(j).toFixed(2)} m/s (max ${MAX_SPEED})`), (rank = 2);
        else if (h < PASS_DEPTH) (why = `too shallow for too long: ${h.toFixed(2)} m (needs ${PASS_DEPTH}, or under ${SKITTER_DEPTH} is dry)`), (rank = 3);
        else (why = "reachable by a longer way round (shallow-run limit)"), (rank = 4);
        if (!best || rank > best.rank) best = { why, rank, from: a };
      }
    }
    if (!best) continue;
    stops.push({ y, why: best.why.replace(/[0-9.]+ m(\/s)?/g, "").replace(/\(.*\)/, "").trim(), line: `  (${x}, ${y}) water ${h.toFixed(2)} m at ${speed(j).toFixed(2)} m/s, ground ${world.ground(j).toFixed(2)}: ${best.why}` });
  }
  stops.sort((a, b) => a.y - b.y);
  const tally = new Map<string, number>();
  for (const s of stops) tally.set(s.why, (tally.get(s.why) ?? 0) + 1);
  return [
    `fish reach row ${top} (${H - 1 - top} m up); ${stops.length} cells stop them. Furthest up:`,
    ...stops.slice(0, rows).map((s) => s.line),
    "  all stops: " + [...tally].map(([k, n]) => `${k} ×${n}`).join("; "),
  ].join("\n");
}
