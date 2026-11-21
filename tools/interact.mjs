// Smoke test of real pointer input: drag each brush tool across the screen centre and
// check that the world changed as expected. Usage: node tools/interact.mjs [out.png]
import { launchBrowser } from "./browser.mjs";

const out = process.argv[2];
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto(process.env.URL ?? "http://localhost:5173/");
await page.waitForTimeout(800);
if (await page.isVisible("#btn-welcome")) await page.click("#btn-welcome");
await page.evaluate(() => { game.fastForward(0); game.togglePause(); });

const totals = () => page.evaluate(() => {
  const w = game.session.world;
  let soil = 0, rock = 0, cover = 0;
  for (let i = 0; i < w.cells; i++) { soil += w.soil.total[i]; rock += w.rock[i]; cover += w.cover[i]; }
  let wood = 0;
  for (let i = 0; i < w.cells; i++) wood += w.rock[i] * w.woodShare[i];
  return { soil, rock, wood, cover, springs: w.sources.filter((s) => !s.inlet).length, section: game.session.section.visible };
});
const drag = async (key, from, to) => {
  await page.keyboard.press(key);
  await page.mouse.move(...from);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) {
    await page.mouse.move(from[0] + ((to[0] - from[0]) * k) / 10, from[1] + ((to[1] - from[1]) * k) / 10);
    await page.waitForTimeout(60);
  }
  await page.mouse.up();
};

const results = [];
const check = (name, ok, detail) => results.push(`${ok ? "PASS" : "FAIL"} ${name} ${detail ?? ""}`);
let before = await totals();
await drag("4", [560, 420], [660, 420]);
await page.waitForTimeout(2000); // poured rocks are still tumbling into place
let after = await totals();
check("rocks", after.rock > before.rock + 1, `${before.rock.toFixed(1)} -> ${after.rock.toFixed(1)}`);
await page.keyboard.press("Control+z");
const undone = await totals();
check("rock undo", Math.abs(undone.rock - before.rock) < 1e-3, `${after.rock.toFixed(1)} -> ${undone.rock.toFixed(1)}`);
await drag("5", [560, 450], [660, 450]);
await page.waitForTimeout(2000);
const woody = await totals();
check("wood", woody.wood > 1, `${undone.wood.toFixed(1)} -> ${woody.wood.toFixed(1)}`);
await page.keyboard.press("Control+y"); // no redo: pour again so later checks see rock
await drag("4", [560, 420], [660, 420]);
await page.waitForTimeout(2000);
before = await totals();
await drag("1", [560, 480], [660, 480]);
after = await totals();
check("dig", after.soil < before.soil - 1, `${before.soil.toFixed(1)} -> ${after.soil.toFixed(1)}`);
before = after;
const beforeFill = before.soil;
await drag("2", [560, 520], [660, 520]);
after = await totals();
check("fill", after.soil > before.soil + 1, `${before.soil.toFixed(1)} -> ${after.soil.toFixed(1)}`);
before = after;
await page.keyboard.press("Control+z");
after = await totals();
// Undo puts back exactly what the fill stroke added.
check("undo", Math.abs(after.soil - beforeFill) < 0.01, `${before.soil.toFixed(1)} -> ${after.soil.toFixed(1)}`);
before = after;
await drag("6", [300, 600], [420, 600]);
after = await totals();
check("plant", after.cover > before.cover + 5, `${before.cover.toFixed(0)} -> ${after.cover.toFixed(0)}`);
await drag("7", [400, 400], [400, 400]);
after = await totals();
check("spring", after.springs === 1, `player springs ${after.springs}`);
await drag("8", [300, 300], [800, 500]);
after = await totals();
check("section", after.section, "");
await page.keyboard.press("v");
const treesHidden = await page.evaluate(() => !game.session.plants.showTrees && !document.getElementById("btn-trees").classList.contains("active"));
await page.keyboard.press("v");
const treesShown = await page.evaluate(() => game.session.plants.showTrees);
check("trees toggle", treesHidden && treesShown, "");
await page.keyboard.press("f");
const fastOff = await page.evaluate(() => !game.session.timeline.fastDry && !document.getElementById("btn-fast-dry").classList.contains("active"));
await page.keyboard.press("f");
const fastOn = await page.evaluate(() => game.session.timeline.fastDry);
check("fast dry toggle", fastOff && fastOn, "");
await page.waitForTimeout(500);
if (out) await page.screenshot({ path: out });
console.log(results.join("\n"));
if (errors.length) console.log("ERRORS:\n" + errors.join("\n"));
await browser.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
