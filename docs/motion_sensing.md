# Motion sensing: what we know and what's planned

The Cardputer ADV has a motion sensor built in (a BMI270: three directions
of pull and three of turning). This page brings together what we've learnt
about it, what the main firmware should save, what the visualiser could do
with it, and how it could let the GPS run slower.

**Status:** one test walk has been logged and analysed. Nothing is built into
the main firmware or the visualiser yet. The next steps wait for the full
Cardputer board with the GPS fitted properly, because they need walks with
GPS and motion recorded together.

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

The evidence is in the walk report,
[motion_walk_2026_11_29.md](motion_walk_2026_11_29.md).

## What we've done

- **A separate test firmware**,
  [`firmware/cardputer_motion/`](../firmware/cardputer_motion/), saves the
  raw motion sensor 200 times a second to the SD card. Its README covers
  flashing, the file format and getting logs off.
- **One 22-minute walk**, carried screen down, no GPS, analysed in the
  [walk report](motion_walk_2026_11_29.md).
- **Three scripts** in
  [`firmware/cardputer_motion/tools/`](../firmware/cardputer_motion/tools/):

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
  between rows (the `ms` column).
- **About 1–1.5 MB more per hour.**
- **The Cardputer still works out tilt itself** for the "turn it over"
  alert, but doesn't save it. The visualiser can get tilt from the three
  pull columns.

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
[What the main firmware should save](motion_walk_2026_11_29.md#what-the-main-firmware-should-save).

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
give the junction analysis ([junction_turn_analysis.md](junction_turn_analysis.md))
the exact moment of each turn.

**Walking as a second signal next to GSR.** Stops, slow-downs and uneven
steps show how you reacted to a place. A spot where you slowed down *and*
your GSR rose is stronger evidence than either alone.

**Pulse while walking.** The pulse finder uses GPS movement to guess which
peaks are footsteps. With the real step rate from the motion sensor, it can
leave exactly that rate out.

**Bumps.** A GSR peak at the same moment as a sharp jolt can be marked as
possibly caused by movement rather than a feeling.

**The "turn it over" alert.** A tilt limit around 45–60° would leave plenty
of room for normal walking. A log of a forgotten, screen-up carry is needed
to set it properly.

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
knows the shape, not where it belongs. Only the street map could catch
that, by matching gyro corners to real corners. That might bring a typical
point to about 2 m, at the risk of putting you on the wrong street.

**What matters most for biomapping** is probably timing, not metres. With
the gyro we'd know whether a GSR rise came just before or just after a
corner. Today the GPS blurs that by several seconds, so the junction
analysis ([junction_turn_analysis.md](junction_turn_analysis.md)) would
gain directly.

**How to check it.** With walks that have GPS and motion together, rebuild
the street-distance score and walk the same streets several times to see
whether the tracks move closer together. If the bad moments don't improve
by at least a third, the combined route isn't worth its complexity.

## A slower GPS

### How the GPS is set up now

- Every time the firmware starts the GPS, it asks for 10 positions a second
  ([gps_uart.c](../firmware/core/gps_uart.c), `ubx_send_rate`). The request
  only lasts until power-off and is sent again on every start.
- The chip also has a permanent setting that makes its processor run
  faster, so it can keep up with 10 a second. It can only be written once
  and can't be undone. We have never written it, on purpose.
- So the chip runs at 10 a second on its normal, slower clock. The SAM-M10Q
  datasheet (Table 1) gives **4 a second** as its top rate on this clock
  with all four satellite systems on. u-blox allows going faster, but warns
  the chip may not keep up when it sees a lot of satellites.
- When it falls behind, it sends the previous position again. On some
  walks, 7–17% of moving rows repeat the position before when more than
  20 satellites are in view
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

## The order of work

All of this waits for the full board.

1. **Save the six averages in the main firmware.** Keep GPS at 10 a second
   for now so nothing is lost.
2. **Record walks with GPS and motion together.** Several ordinary walks
   with good sky, plus some with tight corners and stops. Count steps on a
   phone on at least one.
3. **Build the combined route in the visualiser** from GPS, steps, turning
   and stops, with step length learnt from the GPS. This is the big piece
   of work, and the same walks show which way of finding "down" is right.
4. **Test slower GPS rates on the computer.** Thin the 10-a-second GPS
   from step 2 down to 4, 2 and 1 a second, feed each into step 3, and see
   where the route starts getting worse. This needs no new walks. It's a
   cautious test, because a chip actually set to 2 a second may do slightly
   better than thinned 10-a-second data.
5. **Check with real walks.** Carry one device at the chosen rate next to
   one at 10 a second on the same walk. Two devices at once are needed
   because GPS error changes a lot from one walk to the next, so separate
   walks can't be compared fairly.
6. **Pick the rate and change the firmware.** My guess is 2–4 a second.

## Still open

- **Which way the sensor's x and y point.** Needs the edge test in the
  motion logger's README. Screen up/down is already known: +z comes out of
  the screen.
- **Does the drawn route match the real walk?** And what caused the five
  slow-downs (9:44, 15:44, 15:58, 17:45, 17:58)?
- **A screen-up or forgotten carry**, to set the alert limit.
- **Whether the combined route uses the street map**, or only GPS and
  motion.
- **Whether the live view needs the GPS faster** than the saved file does.
- **Which GPS rate** (step 6 above).
