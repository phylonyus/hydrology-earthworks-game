// GPU-vs-CPU parity checks and benchmark for the WebGPU solver, in headless Chromium on the real
// GPU. Needs `npm run dev` running. Exits non-zero if any parity check fails.
import { chromium } from "playwright";

const url = process.env.URL ?? "http://localhost:5173/gpu-test.html";
const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: ["--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
});
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[${m.type()}] ${m.text()}`); });
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForFunction(() => window.gpuReady === true, null, { timeout: 30000 });
const { parity, bench } = await page.evaluate(() => window.gpuCheck());
let failed = 0;
for (const r of parity) {
  console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}: ${r.detail}`);
  if (!r.ok) failed++;
}
console.log(`bench: ${bench}`);
await browser.close();
process.exit(failed ? 1 : 0);
