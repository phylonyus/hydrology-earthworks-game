# Earthworks Hydrology Sandbox: Simulation Design

Nov 19, 2026 · @Tyler

The core trick is a **2.5D layered heightfield** where each cell carries a stack of state, plus a **multi-rate scheduler** so slow and fast processes each update at their own pace. Geomorphology research has been doing roughly this for decades; CAESAR-Lisflood and Landlab are close to this design. Landlab in particular is worth using as a Python prototyping testbed before writing GPU code, because it already has components for overland flow, sediment transport, Dupuit groundwater, and vegetation.

## Per-cell state (around 0.5–1 m cells)

- **Terrain stack:** bedrock elevation, then a list of soil layers. Each layer records sand/silt/clay fractions, organic matter, and bulk density. Appending a new layer at each deposition event gives real stratigraphy for free, so a cross-section view can show the fine silt bands that built up behind a dam over ten years. That's a strong visual payoff.
- **Surface:** water depth, velocity, and suspended sediment per grain class.
- **Vadose zone:** a 2–3 layer bucket model of soil moisture.
- **Groundwater:** hydraulic head on a coarser grid, for example 4×.
- **Biota and chemistry:** biomass per plant functional type, litter, and N/P/C pools.
- **Structures:** an armor/rock layer with properties for porosity, roughness, erodibility (near zero), and an integrity value.

## Hydrology and erosion

**Surface flow:** use the virtual pipes shallow-water model (Mei et al. 2007, "Fast Hydraulic Erosion Simulation on GPU"). It's cheap, stable, conserves mass, and runs at 512² or more in real time.

**Erosion and deposition:** compare actual sediment load to transport capacity, roughly C ∝ v·depth·slope.

- Below capacity, the flow erodes. Above capacity, it deposits.
- Run 3 grain classes with different settling velocities. This gives **sorting**: sand drops right at a structure and silt/clay settle further back in the slack water. Nutrients bind to the fines (especially P), so fertile pockets emerge behind structures without any special-casing.
- Šťava et al. 2008 covers the multi-layer, multi-sediment version.

**Headcuts:** these need special treatment, because the whole point of a Zuni bowl is to stop a migrating headcut. Detect a slope discontinuity above a threshold, then apply plunge-pool scour at its base and undermine/collapse the lip upslope. Without this, gullies just smear out diffusively.

**Infiltration:** Horton or Green-Ampt, with the rate modified by:

- Crusting. Raindrop impact on bare soil drops infiltration hard.
- Organic matter.
- Root and burrow macropores.

This is the central positive feedback of drylands: vegetation increases infiltration, which feeds more vegetation. Rietkerk et al. 2002 shows that this alone produces **emergent banded "tiger bush" patterning**. Watching that self-organize would be magical.

**Groundwater:** use a 2D Dupuit aquifer with Darcy flow between cells and recharge from the vadose bottom. Couple it to the surface: where the water table crosses the surface you get seeps and springs, and you get gaining and losing reaches. The "a spring appears in year 8" moment comes from this.

## Plants and animals as density fields

**Plants:** don't model individuals. Store biomass per functional type (bunchgrass, forbs, shrubs, cottonwood/willow, sedges). Each type gets:

- **Root depth.** This determines which moisture layer it draws from. Phreatophytes tap groundwater, so riparian species only establish once the water table rises.
- Water use, a growth curve, and a mortality threshold.
- **Roughness** contribution, which slows flow and causes deposition.
- **Root cohesion**, which lowers erodibility.
- **Seed dispersal** by wind diffusion, by being advected with water and dropping wherever sediment drops, and by animals.

Render plants with GPU instancing driven by the density values.

**Animals:** use fields or lightweight agents with Lotka-Volterra-style coupling.

- **Grazers** reduce cover, increase crusting, and erode banks. They're the antagonist pressure.
- **Burrowers** (prairie dogs, ants) add macropores and mix nutrients.
- **Beavers** are the endgame. They colonize only when there's perennial water and woody food, then build dams themselves, so the system takes over the player's job. That's a great "you won" signal.

## Time scheduling

Different processes run on very different clocks:

| Process | Timestep | When it runs |
| --- | --- | --- |
| Surface flow and erosion | Seconds | Storms only |
| Soil moisture | Hours | Always |
| Groundwater | Days | Always |
| Vegetation | Days to weeks | Always |

Use a stochastic storm generator: Poisson arrivals, an intensity distribution, and seasonality, plus Hargreaves for evapotranspiration. In fast-forward, dry spells jump in big steps and storms subcycle at fine dt. Optionally auto-slow time during big storms so the player watches the flood hit their work. That's the dramatic beat.

## Structures and failure modes

Model structures as rock voxels with porosity, so flow leaks through, plus an integrity value. Give them the real failure modes:

- **Flanking:** water goes around the structure.
- **Undercutting:** plunge-pool scour at the toe.
- **Piping:** water tunnels underneath.
- **Overtopping**, when the structure is built too tall.

This turns Zeedyk's design principles into emergent gameplay: tall dams fail, and many low ones work. Players learn real lessons.

## Overlays and metrics

- **Overlays:** erosion/deposition delta (red/blue), water table depth, soil moisture, nutrient heatmaps, sediment flux streamlines, and a draggable cross-section slice showing strata and the water table.
- **Scoreboard:** days of baseflow per year, sediment yield leaving the watershed, water table trend, and vegetation cover/diversity.

## Extra ideas

- **Import real DEMs** (USGS 3DEP 1 m lidar) to play actual degraded watersheds.
- **Multiplayer upstream/downstream:** the downstream player's water and sediment depend on what upstream builds.
- **Extract the channel network as a graph** to get stream-order analytics and to cheaply route flow on coarse LOD tiles far from the player.
