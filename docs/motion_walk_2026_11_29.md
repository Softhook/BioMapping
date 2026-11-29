# Carrying the Cardputer screen down: first motion log (29 November 2026)

## The short version

- **The test:** a 22-minute walk with a bare Cardputer ADV carried screen
  down, the way it will be carried once the GPS board faces the sky. The
  motion logger ([`firmware/cardputer_motion/`](../firmware/cardputer_motion/))
  saved its motion sensor 200 times a second.
- **The log is clean.** Nothing was lost, there were no empty fields, and
  every problem count in the `# End` line is 0.
- **Screen down is a steady way to carry it.** It stayed within about 10°
  of flat the whole walk. It only turned over when Enter was pressed, at
  the start and at the end.
- **The steps come through clearly:** 2,178 steps at 107 a minute, very
  even, with no difference between left and right.
- **For the main firmware:** save **six columns** in every 100 ms row: the
  average of each of the motion sensor's six readings (three for pull,
  three for turning). From these the visualiser can find steps, stops,
  tilt, how even the steps are, and the turning. The earlier idea, the
  biggest minus the smallest pull in each row, gets the walking speed wrong
  more often.
- **The motion sensor can draw the route.** Steps plus the turning sensor
  give a street-like route that crosses back over itself where it should
  (see
  [Drawing the route from the motion sensor](#drawing-the-route-from-the-motion-sensor)).
- **The turning should not be worked out on the Cardputer.** Reasonable
  ways of doing it there end the walk 60–130° away from the route above,
  and we can't tell which is right without GPS. Saving the six averages keeps most of
  that choice open (see [Why six averages and not a turning column](#why-six-averages-and-not-a-turning-column)).

![Timeline: movement, steps per minute and tilt over the walk](motion_walk_2026_11_29_timeline.svg)

*Top: how much the Cardputer was moving. Middle: steps per minute.
Bottom: tilt away from screen down. The pale blue bands are the stops.*

## The recording

| | |
|---|---|
| File | `motion_0002_2026-11-29_10-22-02.csv` (12.2 MB; kept in `tracks/motion/`, not in git) |
| Start | 10:22:03 UK time, 22.3 minutes |
| Device | Cardputer ADV, nothing attached |
| Firmware | motion-logger 0.2 |
| Sensor | BMI270, 200 readings a second, ±16 g, ±2000 °/s |
| Carried | Screen down, by hand, all the way |

Run the report again with:

```
python3 firmware/cardputer_motion/tools/analyze_motion.py tracks/motion/BioMapping-3E5C_motion_0002_2026-11-29_10-22-02.csv --svg out.svg
```

## Is the log healthy?

Yes.

- **Readings:** 269,505 in total. None were missing, and none were empty.
- **The sensor's memory** never filled up. The Cardputer emptied it every
  10 ms, and the longest wait was 29 ms. It can hold about 2.5 s.
- **The SD card** once took 894 ms to save. The 5-second buffer covered
  it, so nothing was lost. The main firmware has seen pauses this long too.
- **The sensor's clock runs fast.** It gave 201.46 readings a second
  instead of 200, so 0.7% fast. Over 22 minutes, that adds up to about
  10 seconds. **To line the log up with anything else, use the `ms`
  column (the Cardputer's clock), not the reading number.**

## Which way the sensor faces

Gravity pointed along the sensor's **+z axis** for 1,334 of the walk's
1,340 seconds.

To press Enter, the Cardputer is held screen up, tilted towards you. At
those moments, the start and the last few seconds, the sensor's z axis
pointed up. So **+z comes out of the screen**:

- Screen down (the GPS-up way): the sensor's z reading is about −1000 mg.
- Screen up: about +1000 mg.

The first turn-over came 5 seconds after Enter was pressed. The last came
3 seconds before the end.

This answers the screen-down/screen-up part of check 3 in the motion
logger's README. The x and y directions still need the edge test.

## How steady screen down is

Tilt is the angle away from flat, screen down.

| | Tilt |
|---|---|
| Middle value (each second) | 4° |
| 95% of the walk, each second | under 9° |
| 95% of the walk, each 100 ms | under 16° |
| 99% of the walk, each 100 ms | under 21° |
| Seconds over 45° | 6, all while turning it over for Enter |

So carried this way, it stays close to flat. For the "turn it over" alert
later, a limit somewhere around 45–60° would leave plenty of room for
walking. We'd need a log of a forgotten, screen-up carry to set it
properly.

## Walking and stopping

- **Moving:** 1,267 s. **Still:** 73 s.
  - "Still" means the pull of gravity varied by under 25 mg over a second.
- **Stops of 3 s or more:** 8 stops, from 3 to 16 s long, at 3:03, 3:21,
  3:45, 4:32, 4:42, 5:29, 8:45 and 8:57. From 10 minutes on there were no
  stops at all.
- During the stops, the turning sensor still showed small movements (2–7 °/s
  either way). So these were stops standing up holding the Cardputer, not
  times it was put down.

### Steps

| | |
|---|---|
| Steps counted | 2,178 |
| Steps a minute | 107 (time between steps: 0.561 s) |
| Middle half of step times | 0.546–0.581 s |
| How even | Step times vary by about 7% |
| Left vs right | 0.568 s vs 0.565 s (no limp) |
| Pull at each step | about 1.7 g, at most 2.4 g |

Steps in each minute:

```
108 109 97 33 77 104 111 110 79 71 106 108 104 105 106 102 102 100 104 105 103 104 30
```

The low minutes (3, 4, 8, 9) are the stops. The last minute was only 20
seconds long.

The step counter has only been checked against itself:

- A different method (a proper filter and peak finder, in numpy and scipy)
  found 2,199 steps, 1% more.
- No phone or pedometer counted this walk. Comparing with one next time
  would check the count properly.

## The sensor itself

- **Total pull when still:** 1,026.9 mg, against 1,000 mg if the sensor
  were perfect. So it reads about 3% high. That doesn't matter for steps or
  tilt, but don't treat its numbers as exact.
- **Turning offset when still:** under 1 °/s on each axis. It was held in
  a hand, so this isn't a true zero.
- **The biggest readings were far inside the limits:** 2.9 g (the limit is
  16 g) and 464 °/s (the limit is 2000 °/s). A walk would fit in ±4 g and
  ±500 °/s.

## What this means for the main firmware

The main firmware writes one row every 100 ms. I cut the 200 Hz data into
100 ms pieces to see what each candidate column would keep:

| Column for each 100 ms | Steps found | Steps a minute, error over 20 s |
|---|---|---|
| Full 200 Hz data (for comparison) | 2,178 | — |
| **Average pull** (mean of \|a\|) | **2,189** | **under 1 a minute, at most 3** |
| Biggest minus smallest pull | — | 2 a minute typically, but sometimes off by up to 96 |

- **Average pull** keeps the rhythm of the steps. A step happens about
  twice a second, and 10 rows a second is plenty to follow that.
- **Biggest minus smallest** shows when you're moving, but it loses the
  timing of each step. In one stretch it read about double the real speed.
- **Tilt** per 100 ms is steady enough for the alert (see above).

### Suggestion: six columns

Save the average of each of the six motion readings in every row:

| Column | What it is | Saved to |
|---|---|---|
| `ax_mg`, `ay_mg`, `az_mg` | Pull along each of the sensor's three directions | 1 mg |
| `gx_dps`, `gy_dps`, `gz_dps` | Turning around each of the sensor's three directions | 0.01 °/s |

- Each average covers exactly the time since the row before, not "the
  last 100 ms". A late row then covers its longer time, and nothing is
  lost.
- They go on every row, with or without GPS.
- They add roughly 1–1.5 MB an hour to a recording.
- The Cardputer still works out tilt itself for the "turn it over" alert.
  Saving tilt as well isn't needed, because the visualiser can get it from
  the three pull columns.

Nothing about the six columns is agreed or built yet.

### What the visualiser gets from them

I cut the 200 Hz walk into 100 ms rows, kept only the six averages,
rounded as in the table, and checked each of these against the full data:

- **Tilt:** the direction of the average pull.
- **Steps:** 2,173. The full data gives 2,153 to 2,178, depending on the
  step finder.
- **Stops:** right for 99% of the walk's seconds. A second counts as still
  when the average pull hardly changes over it (spread under 15 mg).
- **Step timing and evenness:** each step's time is within about 7 ms of
  the full data, and step times vary by 6.1% (6.0% from the full data).
  Left and right steps still match. **This needs one extra step in the
  visualiser.** A step's peak usually falls between two rows, so the
  visualiser has to estimate where between them it fell. Without that,
  step times are only known to the nearest row, and the steps look much
  less even than they are (9.8%).
- **Turning:** the same route as the full data, for the ways of finding
  "down" that look right on this walk. See
  [Why six averages and not a turning column](#why-six-averages-and-not-a-turning-column).

### What isn't needed

- **Biggest minus smallest pull:** the averages already find stops well.
- **A step counter on the Cardputer:** the visualiser can do it better
  from the averages, and can be improved later without new firmware.
- **The height of each step's bounce:** some step-length methods use it,
  but here the step length will be learnt from the GPS.
- **A compass:** the Cardputer doesn't have one, and compasses are
  unreliable next to buildings, cars and railings anyway.

## Drawing the route from the motion sensor

Counting steps is the easy part: almost any method finds about 2,180 on
this walk. The more useful question is what the steps and the turning
sensor (the gyro) tell us together.

### How it works

- Gravity tells us which way is down. The gyro reading around that
  up-down direction is how fast you are turning left or right.
- Adding up that turning gives the direction you are facing at each
  moment.
- At every step, move one step length in that direction. Here the step
  length is a guess, 0.72 m, because this log has no GPS.

Draw the pictures and print the numbers in this section again with (needs
numpy, scipy and matplotlib):

```
python3 firmware/cardputer_motion/tools/draw_route.py tracks/motion/BioMapping-3E5C_motion_0002_2026-11-29_10-22-02.csv --out docs/motion_walk_2026_11_29
```

![The walk drawn from the motion sensor alone, coloured by steps a minute](motion_walk_2026_11_29_route.png)

*The walk drawn from the motion sensor alone. Colour is steps a minute
(red is slower). Squares are stops, bigger for longer stops. Triangles are
slow-downs without stopping. The green star is the start. North and scale
are unknown, so the drawing may be turned or slightly too big or small.*

### Can we trust the drawing?

There's no GPS to compare against yet, but the drawing agrees with itself:

- The corners come out close to square, like streets.
- At 10 minutes the path runs back down the same street as at 2 minutes.
- At 14 minutes it passes within a few metres of the start.
- The stops at about 3 minutes and at about 9 minutes land in the same
  spot.

The gyro barely drifts. On straight stretches the direction stays flat
(about 0.005 °/s of drift). During the stops the turning averaged about
0.7 °/s one way, but that was the hand moving, not a fault in the sensor.
Correcting for it actually bent the drawing out of shape, so the drawing
uses the gyro as it is.

The whole walk comes to about 2,150 steps, or roughly 1.5 km at the guessed
step length. The route script has its own step finder, a little stricter
than the report's, so it counts 2,153 steps instead of 2,178 (2,173 from
the 100 ms rows instead of 2,189). That 1% doesn't change the shape.

### It still works at 10 rows a second

The main firmware saves one row every 100 ms. Averaging the turning over
each 100 ms, and finding steps from the 100 ms average pull, gives almost
the same route. After 22 minutes the direction is only 2° different.

![The route from 200 readings a second next to the route from 10 rows a second](motion_walk_2026_11_29_route_10hz.png)

*Left: from all 200 readings a second. Right: from one row every 100 ms.
The numbers along the line are minutes into the walk.*

The picture averages the turning after working it out from all 200
readings a second. Working it out from only the six 100 ms averages gives
the same answer: again 2° different after 22 minutes.

### Why six averages and not a turning column

The obvious single column would be the turning around the up-down
direction, worked out on the Cardputer. There are two problems with that.

**1. It depends on how "down" is found, and we can't yet tell which way is
right.** To know how much you turned left or right, you first need to know
which way is down. Down comes from the pull of gravity, but walking adds
its own bumps and sway, so there are several ways to separate them. On
this walk they disagree a lot:

| How "down" is found | From all readings: direction at the end, compared with the route above | Passes the start at 14 minutes | From the six averages instead |
|---|---|---|---|
| Smoothed forwards and backwards (the route above; needs the whole walk) | — | within 1–2 m | 2° different, within 5 m |
| The same smoothing done live, as the Cardputer would have to | 72° more | within 2 m | 1.5° different, within 1 m |
| Stronger live smoothing | 58° less | 73 m away | 23° different, 20 m away |
| Gyro and pull combined (another common method) | 110–130° less | 70–100 m away | 4–26° different, 65–90 m away |

The route passing the start at 14 minutes suggests the first two are
closer to the truth. But that only shows the drawing agreeing with itself,
not that it matches the real walk. Only a walk with GPS will show which
method is right.

If the Cardputer saved only its own answer, a wrong choice would be built
into every recording, with no way to fix it afterwards. The six averages
keep most of the choice open:

- For the two ways that look right on this walk, they give the same answer
  as all 200 readings a second, to within 2°.
- The other ways use quicker changes in the pull, and some of those happen
  inside a single 100 ms row, so averaging loses part of them. From the
  six averages these come out 4–26° different from the full data, though
  they are still clearly worse than the first two.

So the visualiser can try each way against the GPS and keep the best. If
the GPS walk shows that a quick way is right after all, it's worth
checking again whether the six averages are good enough for it.

**2. Rows that are late or go missing.** A row can't carry turning that
happened during a row that was never saved. In a test with a single
turning column, where 1.3% of the rows were dropped, the direction ended
up 19° off. This applies to whatever is saved, so the rule is the same
for the six averages: each row covers all the time since the row before.
A late row then carries the turning of its longer time, and nothing goes
missing unless a row is lost altogether. For this to work, the visualiser
must use the real time between rows (the `ms` column), not assume 100 ms.

**Rounding.** Turning saved to 0.1 °/s moves the end direction by 0.6°.
Saved to 0.01 °/s, by 0.02° at most. That's why the table above says
0.01 °/s.

**The route is not a mirror image.** The gyro and the pull sensor agree
on which way each of the three directions points. The z direction (out of
the screen) is the one that decides left from right on the drawing. It
can only be checked while the Cardputer is tilted well away from flat,
which on this walk was about 5 seconds, when it was turned over to press
Enter. In those seconds the directions as logged fit clearly best, so the
check passes, but on only a few seconds of data. The edge test in the
motion logger's README would settle it.

Print the numbers in this section and in
[What the visualiser gets from them](#what-the-visualiser-gets-from-them)
again with (needs numpy, scipy and matplotlib; takes a minute or two):

```
python3 firmware/cardputer_motion/tools/check_columns.py tracks/motion/BioMapping-3E5C_motion_0002_2026-11-29_10-22-02.csv
```

### How the walking changed

- **Pace:** about 110 steps a minute before 9 minutes, about 104 after.
- **How even the steps are:** usually within 3–5% of each other. In
  minute 9 this rose to 11%.
- **Slow-downs without stopping** (pace below 92% of the minute around it
  for 3 s or more): five, at 9:44, 15:44, 15:58, 17:45 and 17:58.
- **Corners** barely slow you down: about 2% on average.

We don't yet know what caused the slow-downs (road crossings, people in
the way, or something else).

### What this could do for biomapping

**Better positions on the map.** Every GSR peak is put on the map by the
GPS, so a better position means arousal lands in the right place. The most
advanced method worth building is one program in the visualiser that works
out where you were from every clue at once, looking both forwards and
backwards over the walk, as the current GPS filter does:

- **GPS** says roughly where you were.
- **Steps** say how far you went. The step length is learnt from stretches
  where the GPS is good. Every walk is by the same walker, so it only has
  to be learnt once.
- **The gyro** says when you turned, and by how much.
- **Stops** say you were standing exactly still.
- **The street map** says where you could have walked. A corner in the
  gyro has to match a corner in the streets.

This would help with the GPS problems we keep running into: wandering
while standing, cutting corners, glitches when walking slowly, spikes when
the track is snapped to roads, and losing the fix between tall buildings
or indoors.

**Walking as a second signal next to GSR.** Stops, slow-downs and uneven
steps show how you reacted to a place. A spot where you slowed down *and*
your GSR rose is stronger evidence than either one alone.

**Pulse while walking.** The pulse finder can't currently tell a heartbeat
from footsteps. With the real step rate from the motion sensor, it can
leave that rate out.

**Bumps.** A GSR peak that comes at the same moment as a sharp jolt can be
marked as possibly caused by movement rather than a feeling.

**Not worth building:** a fancier step detector, since the steps are
already clean, or a filter for step jolts in the GSR, since earlier tests
showed they are already too small to matter.

Nothing in this section has been built into the firmware or the
visualiser yet.

## Still open

- The x and y directions of the sensor (the edge test in the motion
  logger's README).
- A screen-up or forgotten carry, to set the alert limit.
- A walk with a phone step count to compare against.
- Does the drawn route match where the walk really went? And what caused
  the slow-downs at 9:44, 15:44–15:58 and 17:45–17:58?
- A walk with GPS and motion recorded together, to learn the real step
  length and which way is north, and to find out which way of finding
  "down" gives the right turning.
- The motion logger has no way to send files. Getting a log off means
  flashing the main firmware for Wi-Fi Files, and then flashing the motion
  logger back (see its README).
