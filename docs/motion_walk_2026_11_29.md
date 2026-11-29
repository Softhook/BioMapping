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
- **For the main firmware:** one row every 100 ms with **tilt** and the
  **average pull** over those 100 ms is enough to find every step. The
  earlier idea, the biggest minus the smallest pull in each row, gets the
  walking speed wrong more often.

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

**Suggestion:** two columns, `tilt_deg` and `acc_mg` (the average pull over
the row). Together they give still or moving, steps and walking speed, and
which way up it is carried. This isn't agreed yet.

## Still open

- The x and y directions of the sensor (the edge test in the motion
  logger's README).
- A screen-up or forgotten carry, to set the alert limit.
- A walk with a phone step count to compare against.
- The motion logger has no way to send files. Getting a log off means
  flashing the main firmware for Wi-Fi Files, and then flashing the motion
  logger back (see its README).
