# Motion sensing: what we know and what's planned

The Cardputer ADV has a motion sensor built in (a BMI270: three directions
of pull and three of turning). This page brings together what we've learnt
about it, what the main firmware should save, what the visualiser could do
with it, and how it could let the GPS run slower.

**Status:** one test walk has been logged and analysed. The main firmware
now saves the six averages on every row (see
[Motion Columns](csv_schema.md#motion-columns-cardputer)) and turns the
screen off face down. The visualiser reads them: turning, stops and step
speed help the GPS filter, steps come from the motion sensor, the pulse is
only looked for while the device is still, a Motion graph view shows the
movement, and movement jolts under the GSR graph use it too. The next
steps wait for the full Cardputer board with the GPS fitted properly,
because they need walks with GPS and motion recorded together.

## The short version

- **Screen down is a steady way to carry it.** On the test walk it stayed
  within about 10° of flat, except when it was turned over to press Enter.
- **Steps are easy to find.** 2,178 steps, very even, and they still come
  through clearly from one row every 100 ms.
- **The turning sensor can draw the route without GPS.** Steps plus turning
  give a street-like route with square corners that crosses back over
  itself where it should.
- **Save six averages per row in the main firmware**: the average pull and
  the average turning along each of the sensor's three directions. Don't
  work out turning or steps on the Cardputer.
- **Then the GPS can slow down.** The motion sensor is much better at turns
  than the GPS, so the GPS only needs to say where you are. A few positions
  a second, within the chip's rating, should be enough.
- **More ideas worth trying:** averaging several walks of the same street,
  step length that changes with pace, and asking the GPS chip for what it
  sees of each satellite, not just its finished position (see
  [Other methods worth trying](#other-methods-worth-trying)).
- **A different GPS chip:** the DAN-F10N (two frequencies, antenna built
  in) is worth a side-by-side test. It fits on the board in one area, but
  it wants a bigger ground plane than our board has, and the case would
  get about 5.6 mm thicker (see
  [A different GPS chip: the DAN-F10N](#a-different-gps-chip-the-dan-f10n)).

The evidence is in the walk report,
[motion_walk_2026_11_29.md](findings/motion_walk_2026_11_29.md).

## What we've done

- **A separate test firmware** (`firmware/cardputer_motion/`, removed once
  motion logging moved into the main firmware; still in git history) saved
  the raw motion sensor 200 times a second to the SD card.
- **One 22-minute walk**, carried screen down, no GPS, analysed in the
  [walk report](findings/motion_walk_2026_11_29.md).
- **Three analysis scripts** (kept in git history under
  `firmware/cardputer_motion/tools/`):

  | Script | What it does | Needs |
  |---|---|---|
  | `analyze_motion.py` | Health of the log, how it was held, stops, steps, timeline picture | Standard Python |
  | `draw_route.py` | Draws the route from steps and turning alone | numpy, scipy, matplotlib |
  | `check_columns.py` | Checks what the six 100 ms averages keep, against the full log | numpy, scipy, matplotlib |

## What the main firmware should save

Six columns on every 100 ms row, with or without GPS:

| Column | What it is | Saved to |
|---|---|---|
| `ax_mg`, `ay_mg`, `az_mg` | Average pull along each of the sensor's directions | 1 mg |
| `gx_dps`, `gy_dps`, `gz_dps` | Average turning around each of the sensor's directions | 0.01 °/s |

- **Each average covers all the time since the row before**, not "the last
  100 ms". A late row then carries its longer stretch, and nothing goes
  missing unless a row is lost. The visualiser must use the real time
  between rows. In the main firmware's files, the readings from a hold-up
  are split between the rows written to catch up; only rows whose readings
  were lost (a hold-up over about 0.85 s) have empty motion columns
  ([Motion Columns](csv_schema.md#motion-columns-cardputer)).
- **About 1–1.5 MB more per hour.**
- **The Cardputer still works out which way up it is** (to turn the
  screen off face down), but doesn't save it. The visualiser can get tilt from the three
  pull columns.
- **Read the sensor directly**, not through
  `M5.Imu.getAccel` / `getGyro`. At every start-up M5Unified takes one
  reading and treats it as lying still: that turning reading becomes
  "zero", and the pull is shifted so that reading is exactly 1 g. It never
  saves a correction, so this happens on every start. If the Cardputer is
  being handled at that moment, every turning value is off until the next
  restart. If `M5.Imu` is used after all, call `M5.Imu.clearOffsetData()`
  straight after start-up. Either way, every recording gets the sensor's
  factory values and is treated the same way.

Why these and not something simpler:

- **Not "biggest minus smallest pull".** It shows movement but loses the
  timing of each step, and sometimes reads double the real walking pace.
- **Not one turning column.** To get left/right turning, you first need to
  know which way is down. There are several ways to find it, and on the
  test walk they end 60–130° apart. We can't tell which is right without
  GPS. A turning column worked out on the Cardputer would fix one choice
  into every recording. The six averages keep the choice open for the
  visualiser.
- **Not a step counter on the Cardputer.** The visualiser can count steps
  just as well from the averages, and can be improved later without new
  firmware.
- **Not a compass.** The Cardputer doesn't have one, and compasses are
  unreliable next to buildings, cars and railings.

The full checks, with numbers, are in the walk report under
[What the main firmware should save](findings/motion_walk_2026_11_29.md#what-the-main-firmware-should-save).

## What the visualiser could do with it

**Better positions on the map.** Every GSR peak is placed on the map by the
GPS, so a better position puts arousal in the right place. One program would
work out where you were from every clue at once, looking forwards and
backwards over the walk, as the GPS filter does now:

- **GPS** says roughly where you were.
- **Steps** say how far you went. Step length is learnt from stretches
  where the GPS is good. Every walk is by the same walker, so it only has
  to be learnt once.
- **The turning sensor** says when you turned, and by how much.
- **Stops** say you were standing exactly still.
- **The street map** (possibly) says where you could have walked. A corner
  in the turning has to match a corner in the streets.

This targets the GPS problems we keep meeting: wandering while standing,
cutting corners, poor direction at walking speed, spikes when snapping to
roads, and losing the fix between tall buildings or indoors. It would also
give the junction analysis ([junction_turn_analysis.md](findings/junction_turn_analysis.md))
the exact moment of each turn.

**Walking as a second signal next to GSR.** Stops, slow-downs and uneven
steps show how you reacted to a place. A spot where you slowed down *and*
your GSR rose is stronger evidence than either alone.

**Pulse while walking.** The pulse finder uses GPS movement to guess which
peaks are footsteps. With the real step rate from the motion sensor, it can
leave exactly that rate out.

**Telling jolts from reactions.** A knock or tug on a cuff makes a sudden
jump in the GSR. So does a strong real reaction. From the GSR alone the two
can't be told apart: when we checked, the sharpest jumps on walks were
mostly the biggest real hotspots, so marking every sharp jump would grey
out the best places. The motion sensor gives a second opinion:

- **A jump that starts with a knock in the motion data** (a short burst of
  pull or turning, well above the steady step rhythm) is possibly a jolt.
- **A jump while the device is steady** is treated as real.
- **Timing helps.** A jolt shows in the GSR straight away, in the same row
  or the next. A real reaction comes 1–3 s after whatever caused it. So the
  knock and the jump have to line up closely to count. A knock that startles
  you and brings a real reaction 1–3 s later should still count as real.
- **Mark, don't repair.** Show possible jolts on the graph only, and leave
  the readings and the analysis as they are unless we decide otherwise.
  Wavelet "repair" methods (for example Chen et al. 2015) subtract the bump
  and draw a smooth line underneath. That hides the fact that the cuff was
  knocked. It would also shave the top off real fast reactions, since they
  look like bumps too.
- **The sensor is in the Cardputer, not the cuffs.** It will catch knocks
  to the device and whole-body jolts. It may miss a finger squeeze or a tug
  on the cable that doesn't move the Cardputer.
- **How big a knock counts** has to be set from a deliberate-jolt recording:
  tap, squeeze, tug, cough and so on, filmed on a phone so we know exactly
  when each happened. The same recording shows which kinds of jolt the
  sensor sees at all.

Footsteps don't need this. They are a steady rhythm, about two a second,
and the Gait Filter already removes them (see below).

**The "turn it over" alert.** A tilt limit around 45–60° would leave plenty
of room for normal walking. A log of a forgotten, screen-up carry is needed
to set it properly.

**How hard you were moving.** Climbing a hill or hurrying warms you up and
can raise GSR on its own, without any feeling behind it. A "how active"
number for each few seconds would let the analysis allow for that. There
are standard published formulas for this, so we don't need to invent one.
All of them start from the size of the pull, whichever way it points:
`|a| = √(ax² + ay² + az²)`, in g (1 g = 1000 mg).

| Name | Formula, over a short stretch (usually 5 s) | What it means |
|---|---|---|
| **ENMO** (van Hees et al. 2013) | average of `max(\|a\| − 1, 0)` | Pull above the 1 g of gravity. 0 when still, rises with effort. The most widely used in health research. |
| **MAD** (Vähä-Ypyä et al. 2015) | average of `\|\|a\| − (average \|a\|)\|` | How much the pull swings around its own average. Ignores gravity and any small sensor offset. |
| HFEN | average of the size of the pull after a high-pass filter on each direction | Like ENMO, but the filter takes gravity out instead of subtracting 1 g. |
| Time above threshold | seconds with `\|a\|` above a set level | Simple, but the answer depends on the level picked. |

- **MAD is the safest first choice for us.** It doesn't care whether the
  sensor reads exactly 1 g when still. ENMO does: a sensor that reads
  1.02 g at rest adds 0.02 to every stretch. Each of the sensor's
  directions has its own small error, so the at-rest reading also shifts
  a little with how the Cardputer is carried, which moves ENMO but not MAD.
- **Use them to compare our own walks, not to match published cut-offs.**
  Published levels (the MAD or ENMO value that counts as "brisk walking",
  say) come from raw samples taken many times a second. The six 100 ms averages
  smooth each step a little, so our numbers will read somewhat lower.
- **The Python package BIOBSS has these formulas**, but its ENMO adds up
  the values above 1 g without subtracting the 1 g. Each formula is a few
  lines, so we'd write our own rather than use the package.

**Not worth building:** a fancier step finder, since the steps are already
clean, or a filter for step jolts in the GSR, since earlier tests showed
they are too small to matter.

## How much better could positions get? A guess

Nothing here is tested. It's an educated guess from our own GPS
measurements and published walking studies.

**Where we are now** (u-blox walks, distance from the nearest street line,
see [gps_filtering_pipeline.md](gps_filtering_pipeline.md)):

- A typical point is about 3 m off.
- The worst one point in ten is more than about 11 m off, and the worst
  one in a hundred more than about 21 m.
- Walking the same street twice, the two tracks sit about 4–5 m apart on a
  typical walk, and sometimes 15 m or more.

**Why the motion sensor helps.** Most of the GPS error is slow: reflections
off buildings push the position a few metres to one side and keep it there
for tens of seconds, and the chip's speed and direction get pushed the same
way. That's why every GPS filter we tried scored about the same. There was
nothing else to check the GPS against. The motion sensor is independent: it
knows the shape of the walk (how far, where the corners are, how sharp).
The GPS then only has to say where that shape sits. A slow GPS error then
shows up as the GPS pulling the shape to one side, and it can be averaged
over a minute or more instead of a few seconds.

| | Now | With the motion sensor | How sure |
|---|---|---|---|
| Typical point | ~3 m | ~2–2.5 m | Fairly. A small gain |
| Bad moments (worst 1 in 10) | ~11 m | ~5–7 m | Fairly. Most of the gain is here |
| Worst 1 in 100 | ~21 m | ~8–12 m | Less sure |
| Corners | Often cut by several metres | Mostly the right shape | Quite sure: the gyro gets corners to a few degrees |
| Losing GPS (indoors, under a bridge) | A straight line across the gap | ~2–5 m off after 100 m | Fairly, once step length is learnt |
| When you turned | To within a few seconds | To within 0.1 s | Very sure |

In short: the typical point improves a little, the bad stretches get
roughly twice as good, and corners and gaps get much better. This roughly
matches published phone-based GPS-plus-steps systems, which report about
3–5 m in cities against 3–10 m for GPS alone in the same streets.

**What it can't fix.** If a whole street is shifted (every pass down one
narrow street comes out 5 m to the side), the motion sensor can't tell: it
knows the shape, not where it belongs. The street map could catch some of
it, by matching gyro corners to real corners. That might bring a typical
point to about 2 m, at the risk of putting you on the wrong street.
Averaging several walks of the same street, or working out our own
positions from the satellite data, could also help (see
[Other methods worth trying](#other-methods-worth-trying)).

**What matters most for biomapping** is probably timing, not metres. With
the gyro we'd know whether a GSR rise came just before or just after a
corner. Today the GPS blurs that by several seconds, so the junction
analysis ([junction_turn_analysis.md](findings/junction_turn_analysis.md)) would
gain directly.

**How to check it.** With walks that have GPS and motion together, rebuild
the street-distance score and walk the same streets several times to see
whether the tracks move closer together. If the bad moments don't improve
by at least a third, the combined route isn't worth its complexity.

## A slower GPS

### How the GPS is set up now

- Every time the firmware starts the GPS, it asks for 4 positions a second
  ([gps_uart.c](../firmware/core/gps_uart.c), `ubx_send_rate`). The request
  only lasts until power-off and is sent again on every start. A row gets
  GPS only when a new position has arrived, so about 4 rows in 10 have one.
- The chip also has a permanent setting that makes its processor run
  faster, so it can keep up with 10 a second. It can only be written once
  and can't be undone. We have never written it, on purpose.
- The SAM-M10Q datasheet (Table 1) gives **4 a second** as its top rate on
  the normal clock with all four satellite systems on.
- Recordings before 2026-12-07 asked for 10 a second on that clock. u-blox
  allows it, but warns the chip may not keep up when it sees a lot of
  satellites, and then it sends the previous position again. On some of
  those walks, 7–17% of moving rows repeat the position before when more
  than 20 satellites are in view
  ([gps_filtering_pipeline.md](gps_filtering_pipeline.md)).

### Why 10 a second doesn't show turns well

- **The positions aren't independent.** The chip smooths its own output. If
  it is 3 m off, it stays about 3 m off for several seconds. Ten points a
  second gives many points on a line that is already smoothed and a bit
  wrong. The GPS filter allows for this by treating about 3 seconds of
  fixes as worth one (`NOISE_CORR_S` in
  [gps_cv_kalman.mjs](../visualiser/src/gps/gps_cv_kalman.mjs)).
- **The chip's direction is weak at walking speed.** Below about 0.6 m/s
  the filter ignores it. On walk 032b it was 12–23° off for 40 seconds,
  and the filter cut a bend by 8 m.
- **The motion sensor measures turning directly.** On the test walk it
  drifted almost nothing while walking, corners came out close to 90°, and
  each turn's timing is good to a tenth of a second.

### Who does what

| | Motion sensor | GPS |
|---|---|---|
| When you turn, and how sharply | ✓ | |
| Steps and stops | ✓ | |
| Where you are | | ✓ |
| Which way the whole route faces | | ✓ |
| Your step length (learnt on good-GPS stretches) | | ✓ |

Everything the GPS still has to do changes slowly, so a few positions a
second should be plenty.

### What would change when the rate drops

- **Rows stay at 10 a second.** GSR and motion still fill every row. GPS
  fills only some of them.
- **Check the visualiser** reads rows without a new GPS position correctly:
  map, live view, stop pinning and track quality.
- **Check the stop rules.** They use "at least 5 s" and "moved more than
  2 m in 5 s", so they should be fine at 2 a second or more. 1 a second
  needs checking.
- **Possible bonus:** less power and less data on the GPS serial link.
  Worth measuring, not promised.

### Other ways to stop the repeated positions

This isn't special to our chip. Almost every GPS chip gets slower the more
satellite systems it uses, because each position is worked out from every
satellite in view. The M10 datasheets give 4 a second with all four
systems, 6 with three (GPS, Galileo, GLONASS), 10 with GPS and Galileo only,
and 18 with one system. Drone users often switch systems off to get their
rate back.

So besides slowing down, there are two other ways:

- **Write the permanent faster-clock setting** and keep 10 a second with all
  four systems. It can't be undone, uses a little more power, and still
  leaves the smoothing and direction problems above.
- **Keep 10 a second but switch off GLONASS and BeiDou** (GPS and Galileo
  only). Nothing permanent, but fewer satellites usually means worse
  positions between tall buildings. For city walks the extra satellites
  probably matter more than the extra positions a second.

This plan needs neither. If step 4 below shows that slower GPS makes the
route worse after all, the GPS-and-Galileo option is the one to test next,
since it can be tried and undone with one setting.

## Other methods worth trying

Published work on combining GPS with steps and turning suggests a few more
ideas. These are the ones that look possible for us, roughly from most to
least promising. Nothing here is tested. Particle filters for street
matching are left out: they're heavier than the street snapping we already
have, and solve the same problem.

### 1. Average several walks of the same street

**The idea.** All the walks are by one walker, often down the same streets.
Earlier tests found that the GPS error depends mostly on the time and which
satellites are up, not on the street or which way you face. Two walks of
the same street sat about 4–5 m apart on a typical walk, and an
out-and-back on one walk only 3.8 m. So each walk is wrong in its own way.
Once the motion sensor gives each walk's shape, walks of the same street
can be lined up and their GPS averaged.

**What it might give.** If the two walks' errors were completely separate,
a 4–5 m gap between two walks means each walk is about 3 m off on its own.
Averaging four walks would then bring that down to about 1.5 m. Any part of
the error that comes back on every walk (the same building reflecting the
same way) won't average out, and that part is what's left at the end.
Research on combining many GPS traces of one route finds the combined
result clearly better than any single trace.

**What it needs.** Several walks with motion data down the same streets.
A way to decide which stretches of two walks are "the same street" (the
street snapping already does most of this). Then each walk's route is
pulled towards the shared line, and its GSR peaks move with it.

**Cost and risk.** Medium work, all in the visualiser, and no firmware
change. It only helps streets walked more than once, and a walker on the
other pavement on a different day looks like GPS error. **This fits
collective mapping well and is probably the best idea here.**

**How to check it.** Hold one walk back, average the others, and see
whether the held-back walk moves closer to the average than to its raw
GPS.

### 2. Step length that changes with pace

**The idea.** The plan learns one step length from good-GPS stretches. Most
walking methods instead let it change with step rate, for example "step
length = a + b × steps a minute", learnt the same way. Some also use how
hard each step bounces.

**Why it matters here.** On the test walk the pace dropped from about 110
to about 104 steps a minute after 9 minutes. People usually take shorter
steps when they slow down. With a fixed length, slowing down by 5% would
come out as a distance error of a similar size.

**Cost and risk.** Small. Step rate comes straight from the six averages.
The bounce versions are less reliable from 100 ms averages, because
averaging lowers the peaks, so start with step rate only. Only worth
keeping if it beats the fixed length on GPS walks.

### 3. Keep the GPS and motion clocks lined up

**The idea.** Each GPS fix describes a moment slightly before it arrives
on the Cardputer. If that delay is ignored, the GPS and the motion sensor
disagree about when each corner happened. In a Google competition on phone
positioning, motion data was used only a little, mainly because its timing
didn't line up with the GPS.

**What it might give.** At walking speed the delay is probably only
a fraction of a metre along the street, so this won't change the map much.
It does matter when matching gyro corners to GPS corners.

**Cost.** Small. The delay can be measured from the walks themselves, by
finding the time shift where gyro turns and GPS direction changes line up
best, the same way the GSR response delay was found.

### 4. Ask the chip for more than finished positions

The chip sends finished positions in text sentences now. In its own binary
format (UBX) it can also say what it sees of each satellite. It can't give
the fullest raw data that high-end chips give (there's no `UBX-RXM-RAWX` on
the M10), but three messages get much closer than what we save now. All can
be switched on with ordinary settings, and none is permanent.

| Message | What it gives, for each satellite | Size |
|---|---|---|
| `UBX-NAV-SAT` | Signal strength, position in the sky, how far it disagrees with the chip's answer, whether it was used | about 0.4 KB a reading |
| `UBX-RXM-MEASX` | Speed along the line to the satellite (to 0.04 m/s), timing of its signal within 1 ms, a reflection flag (low/medium/high), an error estimate | about 0.8 KB a reading |
| `UBX-NAV-PVT` | One binary fix: north/east/up speed, plus how accurate the speed and direction are | about 0.1 KB a reading |

**NAV-SAT: the cheap first step.** Once a second, it adds about 1.5 MB an
hour. It can't be used to recompute positions properly, but it shows which
satellites the chip used and how badly each one disagreed. That would
explain our bad stretches (for example a low satellite with a big
disagreement, probably a reflection off a building). It would also let the
combined route trust the GPS less at those moments. It might even allow a
rough re-working of the position without the worst satellite. That would
be approximate, because the chip doesn't say how it weighted each one.

**MEASX: our own GPS sums.** This is the closest the M10 gets to raw data.
The chip's makers built it so a phone network could work out the position
instead of the chip. With it, and the satellite orbits for the day (free to
download, or logged from the chip with `UBX-RXM-SFRBX`), the visualiser
could work out its own positions:

- Leave out satellites flagged as reflected, or that disagree with the
  motion sensor.
- Use each satellite's speed directly with the gyro and steps. Then the
  motion sensor can check each satellite on its own, not just the chip's
  final answer.

This goes at our main problem, the slow sideways error from buildings,
which no filter on the chip's finished positions can see. Costs:

- About 3–6 MB an hour at 1–2 readings a second. The serial link and SD
  card can manage it.
- Without the most precise kind of satellite measurement (carrier phase),
  each satellite is good to a few metres, not centimetres. So this means
  better choices about which satellites to believe, not survey-grade
  accuracy.
- Writing our own GPS solver is the hardest piece in this whole page. A
  shortcut may be to turn MEASX into the standard exchange format (RINEX)
  and use existing free software such as RTKLIB. We'd need to check that
  MEASX's timing is precise enough.
- We don't yet know how good MEASX is on this chip. A short test log
  would tell us.

**NAV-PVT** is a tidier version of what we save now, with accuracy figures
for speed and direction. It's not raw data, so it's only worth it if we're
changing the GPS messages anyway.

**Suggested:** when the six motion columns go into the firmware, also log
NAV-SAT once a second. Like the six averages, it saves the information now
so the choice of method stays open later. Try MEASX on a test log once the
combined route works, and only build our own solver if it looks good
enough.

### 5. Solve the whole walk at once (a factor graph)

**The idea.** Our GPS filter is a Kalman filter run forwards and then
backwards. A newer approach, a factor graph, solves for the whole walk in
one go. It makes it easy to add rules such as "you stood still here",
"you were on this street twice" or "this corner is that street corner".
There is free GPS-plus-steps code built on the GTSAM library, and Kalman
and factor-graph versions do about equally well on simple problems.

**Advice.** Start by extending the filter we already have (adding heading
and step length to it). Only move to a factor graph if we add the
repeat-street or map rules, which is where it does better.

## A different GPS chip: the DAN-F10N

The u-blox DAN-F10N is a newer GPS chip that uses two satellite
frequencies and has its antenna built in. It's the one replacement for the
SAM-M10Q that looks worth testing.

| | SAM-M10Q (now) | DAN-F10N |
|---|---|---|
| Satellite frequencies | One (L1) | Two (L1 + L5) |
| Satellite systems by default | GPS, Galileo, BeiDou, GLONASS | GPS, Galileo, BeiDou (no GLONASS) |
| Antenna | Built in | Built in |
| Size | 15.5 × 15.5 × 6.3 mm | 20 × 20 × 11.6 mm, 17.5 g |
| Ground plane for best results | 50 × 50 mm | **70 × 70 mm** |
| Top rate with default systems | 4 a second | **10 a second** |
| Accuracy alone (datasheet, open sky) | 1.5 m | 1 m (with SBAS) |
| Current while tracking | About 12 mA | 21 mA (up to 100 mA at switch-on) |
| Raw satellite data | Per-satellite timing (MEASX), no carrier phase | Per-satellite timing only, no carrier phase |
| Board price (SparkFun breakout) | — | About $40–60 |

All figures are from the u-blox datasheets.

### What's good

- **It aims at our main problem.** u-blox says its two-frequency
  reflection handling gives "solid meter-level position accuracy in urban
  environment". L5 signals are much harder to fool with reflections than
  L1. (u-blox gives no measured comparison with M10 chips in cities.)
- **10 a second within its rating** with its default satellite systems.
  That's not possible on the M10 with four systems.
- **Antenna built in**, same serial wiring, same UBX binary language. The
  firmware change would be moderate: the settings keys need checking,
  because it runs newer chip firmware (SPG 6.00 against the M10's 5.10).
- **Dual-band by default** for Galileo (E5a) and BeiDou (B2a). GPS's own L5
  signal isn't used by default, because the US hasn't declared it
  operational yet. A setting can use it anyway.

### Does it fit on the Cardputer board?

Checked against the rev G board (`hardware/pcbtools/boards/cardputer.py`)
and the back case (`hardware/case/cardputer_back.scad`), using each part's
outline from the board file. The GPS's own small parts (its capacitors,
test pads, serial resistor and backup cell) were treated as movable,
because a new module needs its own layout anyway. Everything else stayed
where it is: the regulator, the GSR circuit, the four screw holes and the
case's posts under them.

**Flat on the board: yes, but only in one area.**

- The module is up to 20.2 mm square, plus up to 0.5 mm of leftover tabs
  on its edges, so 21.2 mm was used.
- Keeping it 10 mm from the metal screws (u-blox's rule for the SAM-M10Q;
  the DAN-F10N's own rule wasn't checked), its centre has to sit roughly
  between x 25.5–40 and y 35.5–40.5. That's lower and a little to the right
  of where the SAM-M10Q sits now (30.5, 33).
- A good spot is about (33.5, 38.5). That leaves about 12 mm to both long
  screws, 5.8 mm to the nearest GSR part and 2.8 mm to the keyboard edge of
  the board.
- **The backup cell's pads have to move.** They sit below the GPS now
  (the cell itself isn't fitted), where the bigger module would go. There's room on the left, between the module and
  the board's end (about 20 × 28 mm free), for the cell, its charger and
  the test pads.
- **The module sits off-centre in its ground.** u-blox wants the module in
  the middle of its ground plane. Here it would have only about 3 mm of
  board below it and over 25 mm above, in an area that is already smaller
  than the 70 × 70 mm it asks for.

**In the case: only if the case gets thicker.**

- The case is built up from the tallest part on the board, the GPS
  (6.8 mm at most for the SAM-M10Q). The DAN-F10N is up to 12.4 mm tall, so
  the case would be 5.6 mm deeper: about 25.5 mm from rim to floor instead
  of 19.9, and the whole device about 37 mm thick instead of 31.5.
- The other way is to keep the case as it is and add a raised square on
  the back, about 25 mm across and 5.6 mm high, over the module only.
- Either way the GPS window and pocket in the case floor (18.5 mm now)
  must grow to about 23 mm.
- The two long screws are still long enough (checked against the case's
  own screw-length rule).

**Power: fine.** The regulator (TLV75533) is rated for 500 mA, so the
100 mA switch-on surge is no problem. The GPS shares this regulator with
the GSR's 0.5 V bias. Its current swings by about 5 mA between searching
and tracking, about the same swing as the SAM-M10Q's, so the bias should
be no worse off.

### How it would do on our ground plane

**Two frequencies do help in cities.** The SAM-M10Q is one of the best of
the older kind of chip, which uses one frequency. Two-frequency chips are
now about as cheap and draw about as much power. Real tests favour them
between buildings:

- In DC Rainmaker's Manhattan watch tests, one-frequency watches were
  "mostly a hot mess in the buildings", and two-frequency ones were
  clearly cleaner.
- European Space Agency tests found two-frequency phones beat
  one-frequency ones, and positions from L5 alone beat L1 alone "even with
  fewer satellites".

Watches have tiny antennas and very little ground plane, so this suggests
L5 still helps on small devices. But watch makers tune their antenna to
their own case.

**What u-blox measured.** The DAN-F10N's design guide (integration manual,
section 4.3, Figure 14) has graphs of antenna strength on four sizes of
ground plane. Read straight up off those graphs, against its ideal
70 × 70 mm plane:

| Ground plane | L1 strength | L5 strength |
|---|---|---|
| 70 × 70 mm (ideal) | — | — |
| **50 × 50 mm (about ours)** | **about −1.3 dB** | **about −4 dB** |
| 40 × 40 mm | about −3 dB | about −5.3 dB |
| 20 × 20 mm | about −5 dB | about −9.4 dB |

L5 suffers about three times as much as L1, because its longer wavelength
needs more ground. The loss is similar across most of the sky, and the
plane also blocks a little less from below.

**Against the SAM-M10Q on our board** (rough, read off graphs to about
±0.5 dB). The SAM-M10Q is tuned for a 50 × 50 mm plane and peaks at
3 dBic there:

| | Antenna strength on our board |
|---|---|
| SAM-M10Q, L1 | about 3 dBic (its best) |
| DAN-F10N, L1 | about 1.7 dBic, a little weaker than now |
| DAN-F10N, L5 | about −3 dBic, about 6 dB weaker than our L1 now |

**What that means on a walk.**

- **In ordinary streets** it should still hear both frequencies. L5's
  resistance to reflections comes from the signal's design, not from the
  antenna, so the benefit stays whenever L5 is heard.
- **In narrow streets with tall buildings** the signals are already weak,
  and an extra 4 dB on L5 means it drops out more often. The chip then
  falls back to L1 only, slightly weaker than the SAM-M10Q. Those are the
  streets where L5 matters most.
- **Our ground isn't a clean 50 × 50 mm square.** The board's ground runs
  about 80 mm along the board but only about 50 mm across, the module
  would sit off-centre near one edge, and the Cardputer and its battery
  sit just behind it. The real result could fall either side of the
  50 × 50 mm curve.

**Best guess:** on our board a two-frequency chip probably still beats the
SAM-M10Q in ordinary streets, but by less than u-blox's "metre-level in
cities" suggests. It may only equal it, or do slightly worse, in the
narrowest streets. A flat chip with a separate two-frequency antenna faces
the same physics, so it doesn't avoid this.

### Smaller points

- No GLONASS, so fewer satellites in total. Dual-band is meant to make up
  for that.
- Raw data is per-satellite timing only, like MEASX on the M10. It doesn't
  open any new raw-data methods.
- It has only been on sale since 2025 (the datasheet says "initial
  production").

### How to test it

Carry a SparkFun DAN-F10N breakout (about $60) next to the Cardputer on
the same walks, logging both. Ideally test once on its full-size breakout
and once on a ground plane the size of the Cardputer's GPS area (about
48 × 50 mm, with the module near one edge, as it would sit). That shows
whether two frequencies still beat the M10 on our board. If they do, the
board and case can be redrawn. If it only wins with a large ground plane,
it isn't worth changing.

## The order of work

This was planned to wait for the full board. Steps 1, 3 and 6 are done
already, 6 ahead of 4 and 5.

1. **Save the six averages in the main firmware.** Done. Suggested: also
   log `UBX-NAV-SAT` once a second (see
   [method 4](#4-ask-the-chip-for-more-than-finished-positions)).
2. **Record walks with GPS and motion together.** Several ordinary walks
   with good sky, plus some with tight corners and stops. Count steps on a
   phone on at least one.
3. **Build the combined route in the visualiser** from GPS, steps, turning
   and stops, with step length learnt from the GPS. This is the big piece
   of work, and the same walks show which way of finding "down" is right.
   Measure the GPS delay first (method 3), and try step length that
   changes with pace (method 2). Done in a first form, without those two
   ([gps_filtering_pipeline.md](gps_filtering_pipeline.md) §3.2).
4. **Test slower GPS rates on the computer.** Thin the 10-a-second GPS
   from step 2 down to 4, 2 and 1 a second, feed each into step 3, and see
   where the route starts getting worse. This needs no new walks. It's a
   cautious test, because a chip actually set to 2 a second may do slightly
   better than thinned 10-a-second data. Not done yet.
5. **Check with real walks.** Carry one device at the chosen rate next to
   one at 10 a second on the same walk. Two devices at once are needed
   because GPS error changes a lot from one walk to the next, so separate
   walks can't be compared fairly. Not done yet.
6. **Pick the rate and change the firmware.** Done: 4 a second, the
   module's rated rate with all four satellite systems. Steps 4 and 5 are
   still the way to show it loses nothing against 10.

After that, in either order:

- **Average walks of the same street** (method 1), once there are a few
  motion walks down the same streets.
- **A short MEASX test log**, to see whether working out our own
  positions is worth it (method 4).
- **Jolt marking on the graph.** Started: a single snap-back in the GSR is
  now marked when the motion sensor shows the device moving at the same
  moment; movement with no jump in the reading isn't marked. A
  deliberate-jolt recording is still needed to check it and to see which
  jolts the sensor picks up
  (see [Telling jolts from reactions](#what-the-visualiser-could-do-with-it)).
- **A DAN-F10N side-by-side test**, at any point: it needs only a
  breakout and the walks (see [A different GPS chip: the DAN-F10N](#a-different-gps-chip-the-dan-f10n)).

## Still open

- **Which way the sensor's x and y point.** Needs a quick edge check
  (standing the Cardputer on each edge while recording and noting which axis
  reads +1000 mg). Screen up/down is already known: +z comes out of the
  screen.
- **A correction for each direction of the pull sensor, if ENMO is ever
  wanted.** Still, it reads 1,027 mg instead of 1,000 mg (the 29 Nov
  walk). Steps, stops, tilt and MAD don't mind, but ENMO does. The device
  test already lays the Cardputer flat, turns it over and stands it on two
  edges. Adding the other two edges and saving each still reading would
  give each direction its own offset and scale. No routine is needed for
  turning: it drifted about 0.005 °/s on the walk, and the 0.7 °/s in
  hand-held stops was the hand moving, not sensor error.
- **Does the drawn route match the real walk?** And what caused the five
  slow-downs (9:44, 15:44, 15:58, 17:45, 17:58)?
- **How the GPS path uses the motion sensor**, to check again once there
  are more walks: stops inside GPS gaps, whether the gyro helps inside the
  filter, and the GPS direction running about 0.6 s late. See
  [motion_gps_review.md](findings/motion_gps_review.md).
- **A screen-up or forgotten carry**, to set the alert limit.
- **A deliberate-jolt recording**, to set how big a knock counts and to
  see which jolts (tap, squeeze, cable tug) the Cardputer's sensor picks up.
- **Whether the combined route uses the street map**, or only GPS and
  motion.
- **Whether the live view needs the GPS faster** than the saved file does.
- **Which GPS rate** (step 6 above).
- **Whether to log NAV-SAT**, and later MEASX (method 4).
- **How good MEASX is on this chip**, and whether existing free software
  can use it.
- **Whether the DAN-F10N beats the SAM-M10Q on a Cardputer-sized ground
  plane.** If it does: a thicker case, or a raised square on the back over
  the module, and what u-blox's DAN-F10N integration manual says about
  distance to metal and module placement.
