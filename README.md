# Earthworks

A hydrology and erosion sandbox. Build rock dams, dig swales, and add springs in a degraded
dryland valley, then watch water, sediment and plants respond, sped up the way a
science-centre stream table is.

See [the design doc](./Earthworks%20Hydrology%20Sandbox%20Simulation%20Design.md) for the long-term vision.
This README covers what is built and how.

## Running

```sh
npm install          # if your npm config sets os=linux, add: --os=win32 --cpu=x64
npm run dev          # http://localhost:5173
npm test             # simulation tests (Vitest)
npm run typecheck
npm run build
```

**Controls.** Left-drag uses the current tool. Right-drag orbits, middle-drag pans and the wheel zooms.

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| 1–7 | dig, fill, smooth, rocks, plant, spring, cross-section | Space | pause |
| Ctrl+Z | undo last stroke | | |
| `[` `]` | brush size | R | cycle rain |
| T | storm (cloudburst plus creek flood) | O | cycle overlay |
| H | toggle help | | |

## Technical decisions

| Decision | Choice | Why |
| --- | --- | --- |
| Platform | TypeScript, Vite, Three.js in the browser | Easy to share. Typed-array sim code is GPU-portable later. |
| Sim location | CPU on the main thread, 256×256 cells at 1 m | About 3 ms per substep and 65× realtime on one core. A worker or WebGPU only if profiling demands it. |
| Surface flow | Local inertial shallow water (Bates 2010) with θ-weighting (de Almeida 2012), staggered grid | Same cost as Mei's virtual pipes, but friction is implicit and depth-aware. This is the CAESAR-Lisflood scheme. |
| Erosion | Bulk erosion over a texture-weighted critical shear. Per-class settling (sand, silt, clay), suppressed by turbulence. | Sorting emerges: sand drops at structures, while fines settle in slack water. |
| Headcuts | Plunge-pool power from the water fall height, cushioned by pool depth, plus wet/dry repose slumping | Steps migrate upstream instead of smearing out, without drilling bottomless holes. |
| Structures | Loose rock is a porous layer: pore storage plus high pore roughness | Dams pond water and leak. They get undercut when the soil beneath slumps, and flanked when flow goes around them. |
| Stratigraphy | Up to 16 epoch-stamped layers per cell | Cross-sections and edge walls show real deposit bands. |
| Plants | One cover density field: moisture-limited growth, scour, drowning, burial | Feeds back through root cohesion, roughness and infiltration. This is the minimal version of the design's plant model. |

Deferred (in the design doc, not yet built): groundwater, multiple plant functional types, nutrients,
animals, a stochastic storm generator, structure failure modes beyond the emergent ones, scenarios
and goals, and DEM import.

## Code map

```
src/sim/       Pure simulation, no DOM. Everything is flat typed arrays.
  world.ts       State container (bedrock, soil layers, rock, water, fluxes, sediment, cover)
  flow.ts        Inertial shallow-water solver and sediment advection
  erosion.ts     Erosion, deposition, plunge pools
  slump.ts       Mass wasting for soil and rock
  hydrology.ts   Rain, sources, infiltration, evaporation
  vegetation.ts  Cover field
  simulation.ts  Adaptive substepping and process clocks
  terrain.ts     Procedural degraded valley
  edits.ts       Player edits
  history.ts     Per-stroke undo journal
  metrics.ts     Windowed outflow, sediment yield and cover readouts
  weather.ts     Rain levels and storms
src/render/    Three.js views of the world (terrain, water, rocks, shrubs, strata walls, markers, rain)
src/ui/        DOM panels, tool input, cross-section panel
src/game.ts    Session (world + views) and the frame loop
test/          Physics invariants: mass conservation, lake at rest, Manning flow, pond stability,
               grain sorting, dam ponding, headcut migration, Zuni bowl armoring, undo.
               Run `BENCH=1 npm test` for timing.
tools/         Playwright screenshot and input smoke-test scripts (need `npm run dev` running)
```

## Development checks

```sh
node tools/interact.mjs            # drives every tool with real pointer input and asserts the world changed
node tools/screenshot.mjs out.png 4 script.js
```

`script.js` is run as an async function body in the page with `game` in scope. Useful calls:
`game.fastForward(seconds)`, `game.setOverlay("erosion")` and `game.stage.camera`.
