# Earthworks

A hydrology, erosion and restoration sandbox. On the default **Desert wash** map, rare monsoon
storms send silt-laden flash floods down a dry arroyo. Capture that water and sediment with
poured-rock check dams, berms and plantings so it soaks in, raises the water table, fills the
gully back in, and the desert greens up. Woody biomass change is the headline score. The **Creek valley** map is a healthy valley with a perennial creek to keep that way: hold its soil and its plant communities for two years.

See [the design doc](./Earthworks%20Hydrology%20Sandbox%20Simulation%20Design.md) for the long-term vision.
This README covers what is built and how.

## Running

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # simulation tests (Vitest)
npm run typecheck
npm run build
```

**Controls.** Left-drag uses the current tool. Right-drag orbits, middle-drag pans and the wheel zooms.
Rocks are poured: hold the button and they drop from the cursor and tumble downhill until they
come to rest, so pouring on a headcut lip armours the face and pool. Plants turn see-through
around the cursor while you work the ground.

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| 1–8 | dig, fill, smooth, rocks, wood, plant, spring, cross-section | Space | pause |
| Ctrl+Z | undo last stroke | N | fast-forward to the next storm |
| `[` `]` | brush size | R | cycle steady rain |
| T | big storm now | O | cycle overlay |
| C | contour lines (25 cm, heavier every 1 m) | H | toggle help |

## How time works

Plants and water tables respond over months, but floods last minutes, so the game runs on two
clocks (`src/sim/timeline.ts`):

- **Wet clock.** When a storm arrives (rain plus a surge hydrograph at the inlet), or while you
  run steady rain, the full hydraulic simulation runs, auto-slowed so you can watch the water
  hit your work.
- **Dry clock.** Once the storm is over and the water has settled, the calendar advances a day
  per step. Ponds soak in and evaporate, the root zone drains to the water table, groundwater
  flows, and plants grow or die back. Steady inflow (springs, a creek's base flow) is routed
  downhill each day by fill-and-spill (`steadyFlow.ts`), so it keeps its ponds and channels
  wet without simulating every second. At 10× this is 2.5 days per second, at 50× about 12.

Storms come from a seeded seasonal climate (`climate.ts`): summer monsoon flash floods, gentle
winter rains, and long dry spells in between.

## Technical decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Platform | TypeScript, Vite, Three.js in the browser | Easy to share. Typed-array sim code is GPU-portable later. |
| Sim location | 256×256 cells at 1 m. The wet clock's hydraulics and erosion run on the GPU (WebGPU compute) when available, batching many substeps per frame; soil layers, slumping and the slow processes stay on the CPU, which applies the GPU's erosion tallies each batch. Without WebGPU (or with `?cpu`) everything runs on the CPU in an active region around water. | A storm on the desert map runs ~200× realtime on the GPU vs ~45× on the CPU; the GPU path is checked against the CPU solvers (`tools/gpu-check.mjs`). |
| Surface flow | Local inertial shallow water (Bates 2010) with θ-weighting (de Almeida 2012), staggered grid, Courant 0.5 | Friction is implicit and depth-aware. This is the CAESAR-Lisflood scheme. |
| Erosion | Bulk erosion over a texture-weighted critical shear. Per-class settling, suppressed by turbulence. | Sorting emerges: sand drops at structures, fines settle in slack water. |
| Headcuts | Plunge-pool power from the fall height, cushioned by pool depth, plus wet/dry repose slumping | Steps migrate upstream. Armoring them (a Zuni bowl) stops them. |
| Structures | Loose rock is a porous layer: pore storage plus high pore roughness. Placed by pouring: each rock rolls to rest at the repose angle. | Dams pond water and leak, get undercut, and get flanked. |
| Woody debris | The loose layer carries a wood share per cell: logs and branches are more porous, much rougher to flow through and strain silt better than stone, stand steeper, rot over years (fastest damp) and break out in big floods. Buried wood becomes organic soil. | Analog beaver dams: pond more and catch more sediment than rock, but need tending. |
| Beavers | Families settle where water ≥ 0.5 m deep has lasted 30 days with woody food in 40 m; they cut trees and shrubs nearest the pond, build a lodge, and raise the pond's lowest spill points with branches packed with mud dug from the pond floor; they leave after 60 days of hunger or a dry pond. | Real beaver dams take over from your analogs, raising ponds and water tables. |
| Flood sediment | Inlet surges carry 4% sediment by volume. The soil score is a net balance: trapped minus exported. | Check dams fill in from upstream, not only by eroding your own map. |
| Soil organic matter | A fourth sediment class next to sand, silt and clay. Dead plants stand as surface litter (cured grass shows straw-gold) that rots into the topsoil over months; floods sweep litter up at low shear, and tear out living plants at higher shear, as suspended organic load that settles in slack water. Humus decomposes (faster when moist), holds water, infiltrates fast and feeds growth. | Vegetation builds healthy soil, which grows more vegetation; ponds collect dark, rich muck. |
| Infiltration | Root-zone bucket, with percolation straight through once it's full. Field-capacity drainage. Seasonal PET drives evaporation. | Ponded water recharges the aquifer, which is the core restoration loop. |
| Groundwater | Dupuit unconfined aquifer on a 4× coarse grid. Recharge, root uptake, seepage where the table meets the surface, regional throughflow. | Raising the water table makes springs and lets riparian trees establish. |
| Perched water | Percolation collects above the least permeable layer between the root zone and the regional table (geometric-mean layer conductivity; clay ~1e-9 m/s), leaks through it, spreads sideways and spills off its edges. Shallow tables wet the root zone by capillary rise. The desert has patchy clay lenses under the plain. | A pond over clay holds up a local water table for months, so trees grow around it; over sand the same water recharges the regional table instead. |
| Plants | Biomass fields for grass, shrub and riparian tree types. They differ in water stress, rooting depth, groundwater use, seed dispersal, competition, and flood damage. | Plants spread where your earthworks put water. Each type adds its own flow resistance (a tree thicket n≈0.2), so groves divert floods and trap sediment; cover adds cohesion and infiltration. |
| Rendering | Heights as float textures. A 2× mesh displaced on the GPU with Catmull-Rom interpolation and analytic normals. Per-pixel filtered colour and water fields. | Hides the 1 m grid without a finer sim, and keeps dam crests at their true height. |

Deferred from the design doc: nutrients, animals (grazers, beavers), explicit piping failure,
scenarios with goals, multiplayer, and DEM import.

## Code map

```
src/sim/       Pure simulation, no DOM. Everything is flat typed arrays.
  world.ts       State container (bedrock, soil layers, rock, water, fluxes, sediment, cover, exchange fields)
  active.ts      Active region (per-row x-ranges around water)
  flow.ts        Inertial shallow-water solver and sediment advection
  erosion.ts     Erosion, deposition, plunge pools
  slump.ts       Mass wasting for soil and rock
  hydrology.ts   Sources, rain, infiltration, percolation, evaporation
  groundwater.ts Coarse-grid aquifer, capillary rise
  perched.ts     Perched water on slow layers (clay lenses) above the aquifer
  vegetation.ts  Plant functional types and their dynamics
  structures.ts  Woody debris rotting and breaking up
  beavers.ts     Beaver families: settling, foraging, lodges and dams
  simulation.ts  Substepping and process clocks; dryStep for dry days
  climate.ts     Seasonal storm regimes and PET
  weather.ts     Applies steady rain and storm events (rain plus inlet surge)
  timeline.ts    Calendar and the wet/dry clocks
  steadyFlow.ts  Fill-and-spill routing of springs and base flow on the dry clock
  terrain.ts     Procedural creek valley and desert wash
  maps.ts        Builds a scenario: terrain, aquifer, plants, climate
  edits.ts       Player edits
  history.ts     Per-stroke undo journal
  metrics.ts     Scoreboard: biomass change, water table, recharge, soil lost
src/gpu/       WebGPU compute port of the wet clock's hydraulics (gpuFlow.ts, flowKernels.wgsl.ts) and its parity harness
src/render/    Three.js views (heightfield terrain and water, rocks, plants, strata walls, markers, rain)
src/ui/        DOM panels, tool input, cross-section panel
src/game.ts    Session (scenario + views) and the frame loop
test/          Invariants and behaviours: water, sediment and aquifer mass balance, lake at rest,
               Manning flow, pond stability, sorting, dam ponding, headcut migration, Zuni bowl,
               isotropic channel cutting, poured-rock piles, plant growth and spread,
               phreatophytes, litter/humus cycle, flood/dry cycling, undo.
               Run `BENCH=1 npm test` for timing.
tools/         Playwright screenshot and input smoke-test scripts (need `npm run dev` running)
```

## Development checks

```sh
node tools/interact.mjs            # drives every tool with real pointer input and asserts the world changed
node tools/gpu-check.mjs           # WebGPU solver vs CPU parity checks + benchmark (headless Chromium on the real GPU)
SCENARIO=1 npx vitest run test/scenario.test.ts   # ~25 min: a year of desert with vs without check dams
CHANNELING=1 ROCKS=tall ANGLE=30 DUMP=1 npx vitest run test/channeling.test.ts --silent=false  # grid-alignment probe
PACING=1 LOG=pacing.log npx vitest run test/pacing.test.ts   # real-time length of storm/settle/dry phases at 50x
node tools/screenshot.mjs out.png 4 script.js
```

`script.js` is run as an async function body in the page with `game` in scope. Useful calls:
`game.session.step(floodSeconds, dryDays)`, `game.startStorm()`, `game.setOverlay("watertable")`
and `game.stage.camera`.
