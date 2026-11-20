// Usage: [HOVER=x,y] [VIEWPORT=WxH] node tools/screenshot.mjs <out.png> [waitSeconds] [script.js]
// Opens the dev server, waits, optionally evaluates a script in the page, and saves a screenshot.
// Prints browser console errors so rendering problems surface without a manual check.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const [out = "shot.png", wait = "4", scriptPath] = process.argv.slice(2);
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const [vw, vh] = (process.env.VIEWPORT ?? "1400x860").split("x").map(Number);
const page = await browser.newPage({ viewport: { width: vw, height: vh } });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[${m.type()}] ${m.text()}`); });
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForFunction(() => "game" in window, null, { timeout: 30000 });
if (scriptPath) {
  // Scripts run as an async function body, so they may use await and return a value.
  const result = await page.evaluate(`(async () => { ${readFileSync(scriptPath, "utf8")} })()`);
  if (result !== undefined) console.log("script:", JSON.stringify(result));
}
// HOVER="x,y" parks the mouse there (pixels) so cursor-driven visuals show up.
if (process.env.HOVER) {
  const [hx, hy] = process.env.HOVER.split(",").map(Number);
  await page.mouse.move(hx, hy);
}
await page.waitForTimeout(Number(wait) * 1000);
await page.screenshot({ path: out });
const fps = await page.evaluate(() => window.__fps ?? null);
if (fps) console.log("fps:", fps);
await browser.close();
