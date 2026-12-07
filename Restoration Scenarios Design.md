# Restoration Scenarios: Design

Every map except the creek valley becomes a restoration project: land damaged in a specific,
real-world way, which the player repairs mostly by putting the water back where it belongs and
letting plants and animals do the rest. The creek valley is the other way round: a healthy
valley to keep healthy.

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
- **Status (2026-11-25):** story and objective tracking in `src/goals.ts` and the HUD's project
  panel. Objectives hold for 30 days before they count, and slip back if lost. The beaver valley,
  marsh and bog start degraded (see "As built" under each) and measure over a **project area**
  (`Scenario.focus`: the meadows, the floodplain, the drained bog block) against absolute
  targets. The desert's measures stay map-wide. Recovery is emergent only, decided 2026-11-25:
  plants, peat and beavers respond to the water the player restores, and nothing is scripted.
- **Rehearsals:** `test/restoration.test.ts` (opt-in, `RESTORE=<map> ARM=treated|control`)
  applies each map's standard fix in code and runs it against the untouched map, to check the
  fix works and that the land doesn't heal itself.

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

### As built (2026-11-25)
- A straight trench 2 m deep, 3 m wide at the bed, through the meadow silts into the outwash
  gravel. The old winding course shows as faint swales. Water table about 2.1 m under the
  meadows. Groundwater conductivity is raised to suit the gravel (1e-4 m/s), so the trench
  really drains the meadows and dams really refill them.
- Meadows of dry grass ("fescue & bluegrass") and sagebrush. Willow only at the trench lip;
  sedge only round the two springs. No beavers.
- Objectives: water table in the meadows within 0.6 m; sedge over 25% of the meadows; willow
  over 10% of them (cover, not growth: from almost nothing, a doubling means nothing); beavers
  stay a year.
- Rehearsal without storms, two years: rock-and-wood dams across the trench every 25 m bring
  the meadow water table up to about 0.45 m, sedge to 57%, sagebrush down to 0.45×, and four
  beaver colonies. Untouched, the table holds at 1.4–1.7 m, sedge stays at 1%, willow under 1%,
  and sagebrush spreads.
- Willow roots were shortened from 2.5 to 1.5 m. Before that, willow spread across the
  untouched dry meadow on a water table 1.5 m down.
- (2026-11-26) Aspen, spruce, sagebrush and dry grass now need drained soil above the water
  table (`PlantType.aeration`: trees 1.3 m, sagebrush 1 m, grass 0.3 m; wetland plants none).
  Over a shallower table they are stunted and die back (`AIRLESS_KILL`, about two years), though
  seedlings still take on the wet edge, as cottonwood recruits. Before, trees shaded willow out
  of every band but the flooded one. Now the restored meadow zones by depth: cattail and sedge
  under water, sedge at the edge, willow 0.15–1 m, aspen and spruce beyond. The willow goal is
  then mostly limited by how much ground falls in that band: a meadow drowned by tall dams is
  half pond.
- (2026-11-26) Storms wash out the rehearsal's simple rock-and-wood dams within a year, and the
  four colonies that moved in didn't keep the meadow wet. Player upkeep is acceptable; better
  beaver dams are a later job.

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

### As built (2026-11-25)
- The drained fields have sunk 0.3–0.8 m, more with distance from the levees. The levees, the
  oxbow and its rim, and the backswamp didn't sink, because they stayed wet. A collector ditch
  1.3 m deep runs along each levee toe and out the south edge. Field drains 1 m deep cross the
  western fields into it.
- The grass is "reed canarygrass", the invader: a dense, even sward.
- Objectives: water table on the floodplain within 0.3 m; cattail and sedge over 40% of it;
  reed canarygrass down to 0.3×; 50 m³ of soil trapped.
- Rehearsal without storms, one year: plugging the drains, breaching the levees in three
  places and putting a rock weir across the river below each breach brings the water table
  from 0.96 to 0.28 m, marsh cover from 7% to 21%, and the canarygrass down to 0.6×. Without
  storms the river never overtops, so the weirs stand in for floods. Untouched, beavers moved
  into the oxbow and the table rose to about 0.4 m, but marsh cover stayed at 7%.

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

### As built (2026-11-26)
- The whole bog is the project: a raised dome of peat 1.7 m high over a flattened basin, so it
  stands clear of the land on every side and sheds water all round. (The first version sat on
  a tilted plain, so water ran off its low side whatever the ditches did. It also had an intact
  half, which players read as arbitrary: nothing on the map marks a property line.)
- Drainage that actually drains: nine parallel drains down both flanks from a divide on the
  crown, 0.9 m deep, into a collector round the dome's foot, which outfalls once into the
  stream and meets its bed. Every bed falls all the way to the outfall (`test/maps.test.ts`
  walks the network). The first version's main ditch was 0.5 m below the stream bed, and the
  stream ran into it; its side drains were dead ends.
- Plough furrows every 4 m between the drains, with spruce planted on the ridges. The peat has
  sunk 0.15–0.4 m, most beside the drains. The water table starts about 0.7 m down.
- Three fixes in the physics before dams could re-wet it:
  - Groundwater seeped into any cell whose ground lay below the table, however much water
    already stood in it, so a dammed ditch went on pumping the bog out over its dams. Seepage
    now stops when the standing water reaches the table. The beaver valley rehearsal is
    unchanged by it.
  - The boreal climate's evaporation (about 620 mm a year) outran its rain, with a dry winter
    and no snowmelt. Now evaporation is about 490 mm, winter snow melts in over the thaw (about
    120 mm), and rain beats evaporation, as a raised bog needs.
  - Peat conductivity 1e-7 m/s, realistic for deep peat and the till under it. At 1e-6 the
    dome drained sideways about 0.1 m a month through winter.
- Plantation spruce has 1.2 m roots, so it thrives on drained peat. It needs 0.4 m of drained
  peat above the table (`aeration`). At 0.3 m, the spruce left after smoothing grew back to
  0.7× whenever a dry spell let the table down. Dams alone don't kill it: it stands on the ridges, above
  even a raised table, and grew to 1.3× in the dams-only rehearsal. Smoothing the ridges into the
  furrows (the smooth tool) takes the trees with them, as felling and ground-smoothing do in
  real restorations. The objective's hint says so.
- The peat objective measures organic matter in the bog's soil (thickness × organic share), not
  the thickness of peaty layers. The old measure jumped by hundreds of m³ when soil layers
  merged. Its target is a loss under 2 m³ in 90 days, against 10–15 m³ untouched. Re-wetted
  peat all but stops rotting, but takes years to start growing again.
- Rehearsals with storms, first year:
  - Untouched: the table falls to about 1.1 m, moss to 2%, and the peat loses about 15 m³ a
    quarter.
  - Dams only: the table rises to about 0.15 m by autumn and holds through winter (0.2–0.27
    m), and moss reaches 30%. But the spruce on the ridges grows, and the peat still loses
    about 9–13 m³ a quarter.
  - Dams plus smoothed ridges: the table rises to 0.05 m in autumn and is 0.2 m at winter's end,
    moss reaches 45%, spruce falls to 0.35×, and peat loss drops to 2–3 m³ a quarter.
  - Second year, dams plus smoothed ridges: all four objectives met together from late spring
    to summer: table 0.13 m, moss 53–55%, spruce 0.3–0.35×, peat loss 1.1–1.4 m³ a quarter.
    Winter dips moss below the line, and the spruce creeps back toward 0.5× by the year's end.
    Untouched, the table stays near 1 m, moss dies out, and spruce grows to 1.3×.

### Player levers
- **Fill/rock/wood:** dam the ditch in steps. Each dam only holds water back a short way on
  peat, so it takes a series.
- **Smooth:** level the plough ridges into the furrows; it clears the planted spruce.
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

Both are realistic and common. **Decided: start with B** (built as an interior PNW dredge field, see "As built"), because the fix is moving huge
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

### As built (2026-11-28)
- **Map:** "Salmon creek" (`src/sim/dredged.ts`), modelled on interior Pacific Northwest dredge
  fields (Yankee Fork, Idaho; Sumpter Valley, Oregon), which are real salmon restoration sites.
  The user accepted either Alaska or the PNW, whichever is more realistic.
  - **Dredged reach:** the middle 64% of the valley. Crescent tailings ridges in two or three
    side-by-side dredge passes, with dredge ponds between them.
  - **Ditch:** wide and shallow, with a clay floor, along the west wall.
  - **Drop:** about 1.1 m over a lip of old clay where the ditch rejoins the old creek.
  - **Intact creek:** winding, riffle and pool, above and below the workings.
  - **Climate and fish:** a snowmelt climate (the beaver valley's) and chinook and steelhead
    thresholds.
- **No gravel class.** The cobble class's critical shear (25 Pa) is about 3 cm gravel by Shields,
  so "gravel" in the goals means a cobble-class share of at least 0.5 and fines of at most 0.15
  in the top 10 cm of the bed.
- **Survey** (`src/sim/salmon.ts`): a fish path from the mouth, spawning m², reachable pools and
  shade, read off the hydraulic solver's water and speeds.
  - It runs only in a storm's tail, once the surge is back near base flow and the solver has run
    30 minutes. It holds between storms, because the dry clock's routed water is too rough.
  - The goals and the salmon overlay update after high water.
- **Passage rules:**
  - 0.24 m depth, allowing two cells of 0.12 m skittering;
  - speeds up to 2.5 m/s;
  - leaps up to 0.45 m, from a pool 1.25 times the leap height deep (at least 0.3 m).
- **Phase 2, not built yet:** fish sprites and a redd count, and the culvert.

### Playtest rework (2026-12-02)
The user found spawning gravel hard to get, beaver dams by the outlet blocking the fish, and no
way to dig the lower creek down through the bedrock under it.
- **Clay hardpan, not bedrock:** the dredge's "false bedrock" is a stiff old clay, diggable.
  - Clay laid down before play (epoch 0) binds once it is over about a third clay
    (`cohesion()` in `erosion.ts`): extra critical shear, less plunge-pool scour, steeper slump
    faces. Loams and tills stay loose.
  - The drop holds on its clay lip; the lower creek runs on 0.5 m of gravel over the hardpan.
  - The lip beyond an open map edge can't wear below stiff old clay under that edge
    (`World.edgeSillFloor`). Without that floor, the outlet cut down 3 m in a year, and the cut
    climbed up the lower creek until the fish couldn't get through. This applies on every map
    with stiff clay under an edge, which also means the creek and marsh maps.
- **Spawning:** 0.15–1 m of water (no ceiling short of a pool); pools are 1 m deep or more.
  - The overlay shows near misses: grey-gold where the gravel is right but the water isn't,
    brown where the water is right but the bed is sand, silt or boulders.
- **Sand:** the inflow carries about 2.5 times a real load, not the usual tenfold. At tenfold,
  sand buried the restored channel's gravel within a season.
- **Wetland plants:** cattails and sedges don't take a washed gravel bed.
- **Beavers:** one colony on this map. Real densities are about one per kilometre of stream,
  and four colonies stripped every planted willow, so the shade goal failed. None settle within
  15 cells of an outlet edge.
- **Beavers stay above the drop** (`Beavers.range`). The one family picked the deep scour pools
  of the lower creek, nearest the outlet: its dam and canals spread the creek over the floodplain,
  and fish got 5-10 m in from the edge. That reach is the salmon's way in, outside the project
  area, so the player shouldn't have to manage it. Rehearsal arms `ARM=dropdig` and
  `ARM=droprock` fix the drop alone, the way a player might try.
- **Ponds keep their water between storms.** Saves from the user's playthrough (days 195 and
  778) showed the lower creek running dry for hours at the start of every storm, just when the
  fish are surveyed, while the solver refilled a chain of ponds the dry clock had let empty
  (about 900 m³ held against the solver's 7,800). Two causes, both fixed:
  - Standing water soaked in at the soil's full rate even where the water table stood above
    the ground (nearly all of it, under those ponds): 0.6 m³/s lost on the wet clock, and the
    dry clock's day-long soak emptied every pond before topping it up. Saturated ground now
    takes no more (`HydrologySolver.tableDepth`); the GPU reads the same rates.
  - The dry clock's routing filled a pond only to its lip; a pond passing flow on stands above
    its lip by the depth of that flow, so it now stands at the level of the reach it spills into.
- **The mouth holds its level** (`World.edgeWear = 0`). The outlet's lip wore 0.4 m down to its
  clay floor in the day-195 save. It wasn't the main cause of the dry lower creek (the above
  was), but the creek off the map is a healthy reach outside the project, so its bed doesn't
  wear. Saves made before this keep the lip as worn as it was.
- **The drop is dug, not filled.** The lip stands about 0.9 m over the lower creek's water, and
  that creek's banks are only about 0.5 m high, so rock piled at the foot of the drop tops the
  banks before it can step the water up to the lip (`droprock` never passed and spilled). Digging
  the lip out and grading the ditch's end onto the creek gets the fish into the ditch
  (`dropdig`); the passage hint says so.
- **Rehearsal** (`RESTORE=salmon`, 730 days):
  - With the fix, all four goals are met by about day 420 and still held at day 734: spawning
    bed about 300 m², 10 pools, 53% shade.
  - Untouched, it never wins: spawning bed stays under 20 m², the ditch's clay floor being
    no spawning bed. From the second year the fish sometimes get past the drop on their own
    (days 451, 574 and 691–734). The cause hasn't been traced; a beaver pond backing water
    up over the lip is the likely one.
  - `FILM=` writes a filmstrip PNG of the grid for debugging.

## Creek valley

"Keep the valley": the one map to preserve rather than repair. All tools are available,
including springs.

- **The valley:** a semi-arid foothill valley. Bunchgrass and sagebrush grow on its sides. Along
  the creek, sedge grows at the water, sandbar willow on the banks and cottonwoods behind them,
  planted within a few metres of the lowest cell of each row. Lower down, a gully ends in a
  headcut.
- **Goals:**
  - **Keep the soil on the land:** lose no more than an allowance over the last 365 days (or
    since the start, in the first year). The allowance is about half the untouched valley's
    yearly loss.
    - The soil balance (`Metrics.soilLost`, on every map) counts sediment carried off the map
      minus sediment floods bring in, less the humus plants build. That humus is litter and
      fallen wood worked into the topsoil, minus what rots.
    - Left alone the creek scours its own bed in big storms, about 600 m³ in the first half
      year. Plants build back only about 12 m³ over the same time.
    - Raising the inflow's sediment load can't balance it: at 12× it was still −174 m³ by
      day 184. So "≥ 0 since the start" was dropped.
  - **Keep the plant communities:** at least 4 plant types, each with stands of its own (filling
    12% of a cell) on 2% of the valley or more. The valley starts with 5. Stands are counted,
    not the type seen from above, because green grass hides sparse sagebrush every wet season.
  - **Look after it for 2 years:** a clock that's met on day 730.
- **Banners:** goals met from the start aren't announced as done. They only are if lost and won
  back. The final banner says the valley has been kept, not restored.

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
