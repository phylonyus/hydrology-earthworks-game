# Restoration Scenarios: Design

Every map except the creek valley becomes a restoration project: land damaged in a specific,
real-world way, which the player repairs mostly by putting the water back where it belongs and
letting plants and animals do the rest. The creek valley stays a free-build sandbox with no goal.

The model for all of them is *process-based restoration*, the current practice in the field:
the player makes a few cheap structural changes (plug a ditch, breach a levee, build a leaky
dam, replace a culvert) and the river, the plants and the beavers do the slow work. The sim
already works this way, so goals should reward what the land does after the player acts, not
the earthworks themselves.

## Shared goal framework

- **One story per map**, told in the welcome panel: what happened to this land, and what
  healthy looks like.
- **Three to four objectives per map**, each a measured quantity with a target, shown with
  progress bars. Objectives build on each other (water first, then plants, then animals), so the
  list doubles as a guide to what to do next.
- **Measured over a season, not an instant.** Wetland objectives use the growing-season
  average or the fraction of the season a cell stayed wet, so a single storm can't complete
  them and a single drought can't undo them.
- **Restored, not finished.** When every objective holds, the map announces the land is
  restored and keeps running. Things can still go wrong (a flood can take out a dam, beavers can
  leave), and objectives can slip back to unmet.
- **Resources and time pressure come later, through contracts.** Decided 2026-11-24: shovelling
  dirt is free but slow. Faster or bigger tools, and materials, are earned by fulfilling
  time-limited contracts (say, from a government agency) whose terms steer the player toward
  the map's restoration goal. Time pressure lives in the contracts, not in the land.
- **Status:** the story and objective tracking are scaffolded (`src/goals.ts`, the project
  panel in the HUD). Objectives hold for 30 days before they count, and slip back if lost. The
  measures are still map-wide stand-ins; zone-scoped and season-averaged versions come with each
  map's rework.

Most of the needed measurements already exist in `Metrics`: woody biomass, water-table change,
recharge, soil lost, cover, humus, peat and beaver colonies. New ones are listed per map.

## 1. Desert wash (existing, no change)

**Story:** overgrazing and a headcut have turned a once-grassy valley into a bare, incised wash.
Storm water runs straight off.

**Goal:** sink storm water into the ground (recharge, water-table rise) and build a fertile
topsoil (humus, woody cover). The current scenario test already checks that check dams beat an
untouched wash. All that's needed is formal objectives and progress UI.

## 2. Beaver valley: incised creek, dried-out meadows

### Story
After the beavers were trapped out in the 1800s, decades of grazing and a road along the
valley left the creek without dams. It cut down 1.5–2.5 m into a narrow, straight trench. The
water table fell with it, and the meadows have gone from sedge and willow to dry grass and
scattered sagebrush. The surviving willows hang on only right at the trench's edge, and there
are no beavers.

### Realism notes
- This is the single most common stream restoration problem in the American West, and the
  subject of a large current restoration movement (beaver dam analogues, "Stage 0" floodplain
  reconnection, low-tech process-based restoration).
- The soil isn't badly damaged chemically. It's **dry**: the water table has dropped out of
  reach of roots. The meadow soil then loses organic matter and gets compacted. So the start
  state is mostly a deep water table plus somewhat low humus, not poisoned ground.
- Beavers can't recolonise a deeply incised creek on their own, because every flood blows out
  their dams in the narrow trench. Restoration crews build the first dams for them: posts driven
  into the bed with willow woven between them (beaver dam analogues). Once ponds hold and willow
  is back, beavers move in and take over the maintenance.

### Start state (changes to `generateBeaverValley`)
- A single straight, deep trench along the valley floor instead of the winding creek. The
  meadow basins are still there, but the creek no longer spreads into them.
- The water table 1.5–2.5 m below the meadow surface.
- Meadows of dry grass and sparse sagebrush-type shrub. Willow only in a thin line along the
  trench. Aspen and spruce on the slopes, unchanged, so beavers have somewhere to find food once
  the water's back.
- Lower meadow humus than now.
- No beavers. They arrive on their own once a site qualifies, which the existing settlement
  logic already handles.

### Player levers (existing tools)
- **Wood/rock across the trench:** leaky check dams and beaver dam analogues that raise the bed
  and push water out onto the floodplain.
- **Fill:** plug the trench where it's shallow, so the creek finds its old course.
- **Plant:** willow cuttings along the new wet edges.

### Objectives (targets are starting guesses, to tune)
1. **Raise the water table:** meadow-wide mean water table within 0.6 m of the surface over the
   growing season.
2. **Reconnect the floodplain:** a high-flow event spreads water onto at least X% of the meadow
   area (measured at peak of the next storm).
3. **Bring back the willow:** woody wetland biomass (willow, sedge cover) at Y × start.
4. **Beavers return and stay:** at least one colony living in the valley for a full year with
   its dam standing.

The fourth objective is the payoff. It's produced by the sim, not scripted, because beaver
settlement already requires lasting water and enough willow and aspen.

### New work
- Rewrite of `generateBeaverValley` start state (trench, low water table, dry meadow plants).
- A floodplain-connection measure: the area wet at the peak of the last high flow.
- A sagebrush-type dry shrub in `MOUNTAIN_FLORA` that dies back when the roots stay wet.
- A drowning or wet-feet response so dry-meadow plants lose to sedge and willow once the water
  table is back (check whether succession already covers this).

## 3. River marsh: leveed river, drained floodplain

### Story (existing map, already set up this way)
The river was straightened into a deep trench and walled with spoil levees, so floods no
longer spill out. The water table has dropped under the meadows. An oxbow lake and a backswamp
marsh hang on in the low spots.

### Realism notes
- Very realistic: most temperate floodplains in farm country were drained this way, with
  ditches, levees and buried drainage pipe.
- **Drained marsh ground sinks.** Marsh soils are full of organic matter, which rots once dry,
  so the land drops. California's Sacramento–San Joaquin Delta has sunk several metres. Re-flooded
  ground ends up deeper than the original marsh, so you need river silt or cattails to build the
  bed back up. That's the marsh's distinguishing challenge: too much water in the wrong places
  after reconnection, not too little.
- **Invasive grasses** (reed canarygrass, phragmites) take over drained floodplains. Long
  flooding kills them. The game can treat the current dry-meadow grass as that invader.

### Start state changes
- Add subsidence: the drained meadow sits 0.3–1 m lower than the levee crests and the oxbow
  rim, so breaching the levee floods it deeper than marsh plants like.
- Mark the dry-meadow grass as the invader to beat.

### Player levers
- **Dig:** breach or lower levees; reconnect the oxbow; cut side channels.
- **Fill:** raise the trench bed, plug drainage ditches.
- **Wood/rock:** slow the river so floods spill out more often.

### Objectives
1. **Floods reach the floodplain again:** at least X% of the floodplain wet at the peak of
   the season's high flow.
2. **Lasting marsh:** at least Y ha that stays wet for most of the growing season
   (fraction-of-season wet ≥ 0.6, say).
3. **Marsh plants win:** cattail and sedge cover over that marsh area ≥ Z%, invasive grass
   ≤ W%.
4. **The ground builds back:** net sediment and organic deposition on the subsided meadow is
   positive over a year. This can reuse `soilLost` and humus, scoped to the meadow zone.

### New work
- Subsidence in `generateMarsh`.
- Fraction-of-season-wet per cell (a counter like `Beavers.wetTime`, but seasonal).
- Zone-scoped measures: cover, deposition and wet fraction within a map zone.

## 4. Boreal peatland: ditched bog

### Story (existing map, already set up this way)
A raised bog was ditched decades ago to grow spruce. Next to the ditch the peat has dried, the
moss has died back, and spruce and shrubs have moved in.

### Realism notes
- Very realistic: a big current restoration programme in Finland, Scotland, Ireland and
  Canada.
- **A raised bog is fed only by rain.** You can't bring water in, only stop it running out. That
  rule cleanly separates the bog from the marsh. The bog is about holding rain in on almost
  flat ground. The marsh is about letting the river back in.
- The standard fix is dams across the ditch every few tens of metres (peat, or plastic piling),
  which brings the water table back to within about 10 cm of the surface. Sphagnum returns
  within a few years. Spruce drowns.
- Peat itself grows only about a millimetre a year, so peat growth can't be the main goal in
  game time. Water table and moss cover respond within seasons.

### Player levers
- **Fill/rock/wood:** dam the ditch in steps. Each dam only holds water back a short way on
  peat, so it takes a series.
- **Dig:** low peat bunds along the bog edge where water seeps out.
- No new water. The spring tool should be unavailable here.

### Objectives
1. **Water table up:** mean water table across the bog within 0.15 m of the surface over the
   growing season.
2. **Moss back:** sphagnum cover over the formerly drained strip ≥ X%.
3. **Trees out:** conifer biomass on the bog ≤ Y × start (it drowns once the peat stays wet).
4. **Peat stops shrinking:** peat volume steady or growing over a year (`peat` vs
   `peatStart`). This is a long-run bonus, not required for "restored".

### New work
- Zone-scoped water-table and cover measures, shared with the marsh.
- Check that drying peat oxidises (shrinks) and that the shrinking stops when re-wetted. If it
  doesn't, the peat objective has nothing to measure.

## 5. Salmon river (new map, PNW or Alaska)

### Story options
- **A. Logged Pacific Northwest creek.** Splash-dam log drives a century ago scoured the creek
  to bedrock. Logging roads shed fine sediment that smothers the spawning gravel. The old trees
  that used to fall in and make pools are gone. A road crosses on a culvert that has scoured a
  1 m drop at its outlet, so salmon can't get past it at all.
- **B. Placer-mined Alaskan creek.** Gold mining left the valley floor in rows of gravel
  tailings piles, with the creek pushed into a straight ditch along one side. There is no
  floodplain, no pools and no spawning gravel bars. Restoration means regrading the tailings
  into a floodplain and winding channel.

Both are realistic and common. **Decided: start with B**, because the fix is moving huge
amounts of earth, which is exactly what the tools do. A has the culvert, which is a
satisfying, very real single fix. It could be added later as a road crossing at the bottom of
the mined valley.

### Realism notes: what salmon need
- **Passage up the river.** The thresholds are rough, and juvenile fish need much gentler
  conditions.

  | Need | Threshold |
  |---|---|
  | Water depth | at least about 0.3 m |
  | Speed, swimming through | under about 2–3 m/s sustained |
  | Speed, short bursts | faster for a body length or two |
  | Drop per step | under about 0.3–0.6 m for adults to leap |
  | Resting pools | needed between fast stretches |

- **Spawning.** Clean gravel 1–10 cm across, in water about 0.2–0.6 m deep moving at
  0.3–1 m/s, so the eggs get oxygen. Too much fine sediment in the gravel suffocates the eggs.
- **Cold water.** Salmon struggle above about 18 °C. Streamside trees shade the water.
- **Wood in the channel.** Fallen trees and log jams make pools and sort gravel into bars.
  Engineered log jams are a standard restoration tool, and they're the existing wood tool.

### Player levers
- **Dig/fill/smooth:** regrade tailings, rebuild a floodplain, re-meander the channel, remove
  or step down the culvert drop.
- **Wood:** log jams to make pools and sort gravel.
- **Rock:** steps (a series of small drops) where a big drop can't be removed.
- **Plant:** streamside trees for shade.

### Objectives
1. **Open the river:** a fish path exists from the river mouth to the spawning reach through
   cells that meet the depth, speed and drop limits, with a resting pool at least every N
   cells. It's checked at a typical flow, not a flood.
2. **Spawning gravel:** at least X m² of bed that's mostly gravel-sized with little fine
   sediment, in the right depth and speed band.
3. **Pools:** at least Y pools of 1 m+ depth in the spawning reach.
4. **Shade:** a fraction of the channel shaded by trees. This could stand in for temperature,
   rather than simulating heat.
5. **Payoff:** a salmon run arrives after the next high water. A visual (fish moving up the
   path the check found) plus a count of redds on the gravel. Fish are a display of the
   passage and spawning results, not a population model.

### New work (the most of any map)
- New terrain generator: a tailings-pile valley, or a logged bedrock channel with a road and
  culvert.
- A culvert structure (a pipe through a road fill) that the player can remove or replace.
  Alternatively, start with the road fill and a scoured drop, and let digging and rock steps
  handle it.
- Fish passage check: a path search over the flow field using depth, speed and drop.
- A gravel quality measure: the sand/gravel/fines split of the bed. The cobble class exists. A
  gravel class may be needed between sand and cobble, or a gravel share inside cobble.
- A PNW/boreal flora: conifers and alder along the stream. Much of this can be reused from the
  boreal and mountain floras.
- Fish visuals.

## Creek valley

A free-build sandbox: no story, no objectives, all tools available, including springs.

## Suggested order

1. **Shared goal framework:** objectives panel, season-averaged measures, the "restored" state.
   Hook up the desert wash first, since its goal already exists.
2. **Beaver valley rewrite:** trench, low water table, dry meadow, and the four objectives.
3. **Bog and marsh objectives:** mostly zone-scoped measures plus marsh subsidence.
4. **Salmon river:** new map, passage check, gravel measure, culvert, fish.

## Open questions

- **Contracts:** who issues them, what they pay in (tool upgrades, materials, crew), and how
  their terms map onto each map's objectives.
- **Springs:** disable the spring tool on every restoration map? It creates water, which
  undercuts "put the water back".
