# Rev G board: the first two recordings (12 December 2026)

Two recordings made on the first printed rev G Cardputer board, straight
after running the calibration wizard. Both are on skin, sitting still, with
the Cardputer lying flat on a table, screen up. The first has the GPS off,
the second has it on.

| | File | Mode | Length |
|---|---|---|---|
| Recording 1 | `tracks/biomap_0043_2026-12-12_12-59-23.csv` | GSR Only | 194 s |
| Recording 2 | `tracks/biomap_0044_2026-12-12_13-06-41.csv` | GPS + GSR | 285 s |

Both were made on the same Cardputer as the prototype (`3E5C`), running the
7 December build (`664eda2+changes`). That build does not have the 11
December screen-sleep change, which doesn't matter for anything here.

## The short version

- **The calibration zero passed (Test 4 step 1).** The board's zero is −3.7
  ADC steps, about 1 nS. The prototype's was −326 steps, about 104 nS. We
  predicted under 10 steps.
- **Both files are perfect.** Checksums match, no rows are missing, every
  row is exactly 0.1 s apart. There were no SD write failures, no sensor read
  failures, no range switches and no GPS read errors.
- **On skin, the board is as smooth as the prototype.** In the quiet
  stretches the reading wobbles by 0.9 nS from row to row, in both files.
  That is the same as the prototype on skin (0.7–1.7 nS). On skin the body
  sets this level, so it can't show whether the board itself is quieter.
- **The rough patches in recording 1 come from the hand, not the board.**
  One drop is too fast for sweat to explain, and the rough moments line up
  with small movements of the device. Recording 2, with the hands kept
  still, has none.
- **The GPS doesn't affect the saved readings.** Nothing changes when a GPS
  fix arrives or when the satellite count changes, beyond what chance gives.
- **The GPS leaves one tiny trace, inside each 0.1 s window.** On the rows
  where a fix arrives, the individual readings inside the window wobble a
  little more (about 3 nS). Averaging those readings into the saved row
  removes it.
- **Two earlier worries ease.** Sharing one power regulator between the GPS
  and the 0.5 V bias doesn't show up. The unexplained 2.6 Hz wave from the
  23 November GPS recording has gone, and so has the prototype's large
  once-a-second GPS dip.
- **Still to do:** the 220 kΩ resistor test (Test 4 step 2), best done
  twice, once with the GPS off and once with it on, and the tap test (Test
  4 step 3).

## Calibration

The header of both files carries the calibration made at 12:58, a minute
before recording 1 started.

- **Zero: −3.7 steps.** This is the reading with nothing plugged in, and
  it is removed from every reading. On the prototype it was −326 steps
  (about 104 nS), almost all of it from the old op-amp. The board review
  predicted under about 10 steps, with up to about 25 still within what the
  parts allow. Because the zero is removed anyway, what matters is how much
  it shifts between calibrations. On the prototype it shifted by about 14
  steps (about 5 nS) from one run to the next, enough to put a 9 MΩ reading
  about 4% out. A zero this small should shift far less, which helps most
  with dry skin above 1 MΩ. A second calibration would show how much it
  really moves.
- **Gain: 0.9991.** Before correction the board read only 0.09% off. The
  prediction was that boards would match to about 0.2–0.3%.
- **Fit: r² 1.0000.**
- **Calibration noise: 0.50, 0.60 and 0.77 nS** on the 470k, 100k and 47k
  resistors. The Cardputer prototype's calibration gave 0.64, 0.68 and 1.06,
  so the board is 12–27% lower. The Flipper's calibrations were lower still
  (0.11–0.15, 0.18–0.23 and 0.40–0.54). These figures depend a lot on the
  conditions at the time, so they don't settle whether the board is quieter.
  The resistor test will.
- **Bias: 499.3 mV** (GPS asleep) and **499.2 mV** (GPS on). Both are
  within 1 mV of the 0.5 V design value.

## Recording 1: GPS off

### The skin signal

- The reading ran from 1.7 to 3.4 µS (1 µS = 1,000 nS). Its slow level fell
  from about 2.5 µS to 1.75 µS over the first 2½ minutes, then climbed again
  near the end. That looks like calming down after setting up, and a small
  rise when reaching to stop.
- The app's default detector finds 23 responses, about 7 a minute. With the
  gait filter off it finds 25. SparsEDA, cvxEDA and Prominence each find 18.
- **The heartbeat shows clearly:** 79 beats a minute, with exact copies at
  twice and three times that rate. It stands about 12 times above the
  background. The prototype's sit-still skin recordings gave 7–9 times.
  (Background on this: [gsr_pulse_observation_2026_11_21.md](gsr_pulse_observation_2026_11_21.md).)
- **The quiet stretches are smooth.** For example, from 135 to 140 s the
  reading moves by a few nS a row along a gentle curve. Measured over the
  whole file, the row-to-row wobble is 0.9 nS. The prototype's sit-still
  skin recordings gave 0.7–1.7 nS (`biomap_0077`, `biomap_0073`,
  `biomap_2026-11-21_cardputer_00-29-07`). On a resistor the prototype gave
  0.2 nS (`biomap_0040`), so on skin the floor is set by the body.

### The rough patches come from the hand

A few short stretches are jagged. They don't look like sweat responses:

- **26.4–26.7 s.** The reading falls by about 330 nS (11%) in 0.2 s. Sweat
  can't leave the skin that fast, so the fingers must have pressed
  differently on the cuffs. The same stretch has unusually fast rises before
  and after (up to 200 nS in one row).
- **35.5–36.4 s.** A jagged second (steps of +100 then −80 nS) starting
  about a second after the device was turned on the table.
- **104–109 s.** A jagged rise. The motion sensor shows tiny wobbles at the
  same time, as if the cable was tugged.
- **121.1 s.** One spike lasting 0.2 s.
- **190–194 s.** The hand reaching to stop the recording.

To check this, each second of the file was given a roughness score from the
GSR and a "stir" score from the motion sensor. Of the 20 roughest seconds, 8
had the device stirring, against 1.5 expected by chance (p = 0.005). The
roughest moment (26–29 s) had no device movement, but a hand can shift on
the cuffs without moving the device.

**What this means for the numbers:** the app's two biggest responses here
(0.70 µS at 26.4 s and 0.78 µS at 29.1 s) are a real rise with pressure
jumps on top. Their sizes can't be trusted. Up to 6 of the 23 responses
fall in the rough stretches above.

### Moving the device didn't disturb the reading

From 34.0 to 34.7 s the device was turned on the table, at up to 9 degrees
a second. The GSR reading kept falling smoothly through it. This is a small,
accidental version of the tap test (Test 4 step 3), and it passed.

### Mains hum

The `gsr_spread_ns` column measures how much the readings inside each 0.1 s
window spread out. Mains hum picked up by the body shows here. It sat at
about 11 nS (roughly 245 µV at the ADC), and it shifted when the body
moved: from about 13 to 10 nS just after the 26–29 s event (with a small
knock at 29.7 s), and from about 12 to 8 nS as the hand reached for the
device at 186 s. The 0.1 s averaging cancels the hum, so it doesn't reach
the saved readings. There is no once-a-second dip and no dip on SD write
rows.

## Recording 2: GPS on

### The file and the GPS

- Checksum, row count and row timing all correct. No GPS bytes dropped, no
  bad GPS sentences, no GPS restarts.
- The GPS had a 3D fix from the first row. It logged exactly 4 fixes a
  second, always on the same rows: the first and fourth of every five.
- 9–12 satellites, HDOP 1.0–1.9 (HDOP is the GPS's own measure of how well
  spread its satellites are). Sitting still, the position stayed within 1.9
  m half the time and within 5.9 m 95% of the time, and never went more than
  10 m away.
- The first SD write took 0.87 s. The separate SD writer handled it: the
  buffer reached half full and nothing was lost.

### The skin signal

- The reading ran from 2.9 to 6.0 µS, higher than in recording 1.
- The app's default detector finds 39 responses, about 8 a minute. The
  other methods find 35–42.
- **No hand jumps at all.** No row changes by more than 3% of the reading
  (recording 1: 1.2% of rows). Same board, same cuffs, hands kept still:
  this supports the hand explanation for recording 1.
- The heartbeat is there again, at 81 beats a minute with its exact double,
  but weaker: about 3.6 times the background.
- Quiet-stretch wobble: 0.9 nS, the same as with the GPS off.

### Does the GPS show up in the saved readings?

No. Three checks:

- **Row-to-row wobble** is the same with the GPS on and off (0.9 nS).
- **The GPS beat.** Each fix lands on the same row positions every half
  second, so any disturbance from the GPS would follow that beat. Lining the
  readings up by their place in the half second, the rows with a fix differ
  from the others by 0.16 nS. That is about what chance gives (p = 0.095),
  and tiny next to skin responses of 50–900 nS. Recording 1, used as a
  control, shows nothing either.
- **Satellite and HDOP changes.** At first these seemed to line up with
  bigger GSR changes. But the changes come in bursts, and one burst (226–229
  s) fell in the middle of a big skin response. Counting each moment once,
  the link goes away (p = 0.07), and the steps go both up and down. A real
  step of 30 nS would also need the GPS to draw hundreds of milliamps more;
  it draws about 12.

### The one trace the GPS leaves

On the rows where a fix arrives, the hum column is about 0.45 nS higher
(median 9.8 against 9.3 nS). That is far beyond chance (p < 0.001), it is
there in both halves of the file, and recording 1 shows nothing like it. It
works out as about 3 nS of extra fast wobble among the readings inside the
window. Averaging about 95 readings into each saved row removes it.

The firmware's timing hardly changes with the GPS beat: the main loop runs
about 2 ms late on the first row of each five, and the ADC read rate stays
the same. So the trace is most likely electrical, from the GPS module's
activity or the burst of GPS data on its wire. This file can't tell which.

## What this adds to earlier questions

- **The shared regulator.** The board review (26 November) noted that the
  GPS and the 0.5 V bias share one regulator, so GPS current could nudge the
  bias. It predicted about 0.11 mV lower bias with the GPS on, and well
  under 1 nS on skin. The bias read 499.3 mV with the GPS asleep and 499.2
  mV with it on, which fits, though it is at the limit of what the header
  shows. Nothing shows in the readings. This backs the earlier verdict that
  a second regulator isn't needed.
- **The 2.6 Hz wave.** On 23 November the only GPS-on skin recording
  (`biomap_0074`) had a 2.5–2.65 Hz wave that wasn't the heartbeat, and it
  was never explained. Here there is only a faint bump at 2.59 Hz, at
  background level. So it most likely came from the prototype set-up or the
  older GPS settings (the module was run at 10 fixes a second, above its
  rating, with its once-a-second timing pulse on). These recordings can't
  tell which.
- **The GPS's once-a-second dip.** On the prototype, the GPS breakout's
  timing-pulse light pulled the shared 3.3 V down once a second and put a
  130–350 nS dip in the reading. The pulse has been switched off in the
  firmware since 7 December, and the board has no light on it. Recording 2
  shows no once-a-second dip: the largest is 0.4 nS, where chance alone
  gives up to about 3.5 nS.
- **The heartbeat** shows in both recordings, at about 80 beats a minute.
- **The prototype's small once-a-second dip** (1–2.7 nS on 47 kΩ in GSR
  Only recordings, still unexplained: section 2 of
  [cardputer_gsr_noise_investigation.md](cardputer_gsr_noise_investigation.md))
  doesn't show in either recording. Skin is too busy to see a dip that
  small, so the resistor test is the real check.

## What these recordings can't tell us

On skin, the body's own wobble (about 0.9 nS) hides the board's. To measure
the board, use Test 4 step 2 in [the case README](../../hardware/case/README.md):

1. Put a 220 kΩ metal film resistor in the cuff socket, wait 2 minutes,
   then record 3 minutes in GSR Only without touching anything.
2. Do it again in GPS + GSR, with the GPS already showing a fix. Without
   skin, this shows the GPS trace at its true size, and whether any of it
   reaches the saved rows.

The prototype's figure to compare with is `tracks/biomap_0040_nodate.csv`
(220 kΩ, 7 December): row-to-row wobble 0.2 nS, hum column 7.5 nS.

Then the tap test (Test 4 step 3).

## How it was measured

- File checks: the checksum is recalculated from the file and compared with
  the `# End` line, and the row times are checked step by step.
- `scripts/gsr_noise_check.py` for the dip, jump and hum-column checks.
- Responses: the visualiser's own analyser, run in Node on each file with
  the app's default settings, then with each other detector.
- Row-to-row wobble: each reading minus a smooth curve drawn through it and
  its 3 neighbours on each side, using a typical size that ignores the jumps.
- Heartbeat: frequency content of the calm 30-second stretches, compared
  with the smooth background at each frequency.
- GPS beat: the readings grouped by their row's place in each half second.
  Chance levels come from shuffling the row order inside each half second
  2,000 times, which removes any GPS-locked pattern and keeps everything
  else.
- Satellite steps: the change across each satellite or HDOP change (after
  allowing for the trend just before), compared with the same measure at
  20,000 random moments.
