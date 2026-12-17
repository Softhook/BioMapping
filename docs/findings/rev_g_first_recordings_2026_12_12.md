# Rev G board: the first four recordings (12 December 2026)

Four recordings made on the first printed rev G Cardputer board, after
running the calibration wizard, with the Cardputer lying flat on a table,
screen up. The first two are on skin, sitting still. The last two are on a
fixed 220 kΩ resistor in the cuff socket (Test 4 step 2), untouched. In each
pair the first has the GPS off and the second has it on.

| | File | Mode | On | Length |
|---|---|---|---|---|
| Recording 1 | `tracks/biomap_0043_2026-12-12_12-59-23.csv` | GSR Only | skin | 194 s |
| Recording 2 | `tracks/biomap_0044_2026-12-12_13-06-41.csv` | GPS + GSR | skin | 285 s |
| Recording 3 | `tracks/biomap_0045_nodate.csv` | GSR Only | 220 kΩ | 239 s |
| Recording 4 | `tracks/biomap_0046_2026-12-12_14-17-15.csv` | GPS + GSR | 220 kΩ | 188 s |

All four were made on the same Cardputer as the prototype (`3E5C`), running
the 7 December build (`664eda2+changes`). That build does not have the 11
December screen-sleep change, which doesn't matter for anything here.

## The short version

- **The calibration zero passed (Test 4 step 1).** The board's zero is −3.7
  ADC steps, about 1 nS. The prototype's was −326 steps, about 104 nS. We
  predicted under 10 steps.
- **All four files are perfect.** Checksums match, no rows are missing,
  every row is exactly 0.1 s apart. There were no SD write failures, no
  sensor read failures, no range switches and no GPS read errors.
- **On skin, the board is as smooth as the prototype.** In the quiet
  stretches the reading wobbles by 0.9 nS from row to row, in both files.
  That is the same as the prototype on skin (0.7–1.7 nS). Most of this
  comes from the body, so skin can't show whether the board itself is
  quieter.
- **On the 220 kΩ resistor, the board is not quieter than the prototype
  (Test 4 step 2).** The reading wobbles by 0.5 nS from row to row, with the
  GPS off and on. That is at the top of the prototype's usual range
  (0.34–0.47 nS) and twice its best recording (0.23 nS). The new op-amp was
  not expected to change this, and the missing jumper wires didn't either.
  It is still 20–100 times smaller than a small skin response.
- **None of the prototype's old faults show on the resistor.** No
  once-a-second dip, no dip on SD writes, no steady tone, and no jumps
  except one small blip (below).
- **The rough patches in recording 1 come from the hand, not the board.**
  One drop is too fast for sweat to explain, and the rough moments line up
  with small movements of the device. Recording 2, with the hands kept
  still, has none.
- **The GPS doesn't affect the saved readings.** Nothing changes when a GPS
  fix arrives or when the satellite count changes, beyond what chance gives.
- **The GPS leaves one tiny trace, inside each 0.1 s window.** On the rows
  where a fix arrives, the individual readings inside the window wobble a
  little more (about 2–3 nS). Averaging those readings into the saved row
  removes it. The resistor recording shows the same trace at the same size,
  so it isn't a skin effect, and again nothing of it reaches the saved rows.
- **One small blip when the GPS first found its position.** In recording 4
  the reading rose about 1 nS and then fell about 1.5–2 nS, over 2 seconds,
  ending a second before the first fix. It is the only such moment in either
  resistor recording. It may be the GPS changing what it draws from the
  shared regulator as it locks on, but one event can't show that.
- **Two earlier worries ease.** Sharing one power regulator between the GPS
  and the 0.5 V bias doesn't show up in the readings. The unexplained 2.6 Hz
  wave from the 23 November GPS recording has gone, and so has the
  prototype's large once-a-second GPS dip.
- **Still to do:** the tap test (Test 4 step 3), a check on the blip, a
  second calibration to see how far the zero moves, and a walk.

## Calibration

The header of all four files carries the calibration made at 12:58, a
minute before recording 1 started.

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
  The resistor recordings (below) show it isn't.
- **Bias: 499.3 mV** with the GPS asleep (recordings 1 and 3), **499.2 mV**
  and **499.1 mV** with it on (recordings 2 and 4). All are within 1 mV of
  the 0.5 V design value.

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

## Recordings 3 and 4: the 220 kΩ resistor (Test 4 step 2)

A 220 kΩ resistor in the cuff socket, nothing touched until the stop key
(the motion sensor shows no movement before then). Recording 3 has the GPS
off, recording 4 has it on. On skin the body's own wobble hides the
board's; a fixed resistor shows the board on its own.

### The files

- Checksums, row counts and row timing all correct. No SD write failures,
  no sensor read failures, no range switches.
- Recording 4: no GPS bytes dropped, no bad GPS sentences, no GPS restarts.
  The ADC read 924–965 times a second, and the first SD write took 0.86 s
  without losing anything.

### The reading is steady

- Recording 3 reads 4,540.9 nS and recording 4 reads 4,540.6 nS. The GPS
  makes no difference to the level.
- Taken 10 seconds at a time, the reading stays within 0.7 nS (recording 3)
  and 1.0 nS (recording 4) over the whole recording. That is 0.02%.
- A perfect 220 kΩ would read 4,545.5 nS, so the board reads 0.1% under.
  Unless the resistor is a 0.1% part, that is within its own tolerance, so
  this test doesn't check accuracy.

### Row-to-row wobble: no better than the prototype

Measured the same way as on skin (see "How it was measured"):

| Recording | Board | Date | Row-to-row wobble |
|---|---|---|---|
| `biomap_0045_nodate.csv` (recording 3, GPS off) | rev G | 12 Dec | 0.51 nS |
| `biomap_0046_2026-12-12_14-17-15.csv` (recording 4, GPS on) | rev G | 12 Dec | 0.51 nS |
| `biomap_0012 220_nodate.csv` | prototype, powered by a Flipper | 22 Nov | 0.47 nS |
| `biomap_0014_nodate 220.csv` | prototype | 23 Nov | 0.40 nS |
| `biomap_0037_nodate.csv` | prototype | 7 Dec | 0.34 nS |
| `biomap_0038_nodate.csv` | prototype | 7 Dec | 0.36 nS |
| `biomap_0040_nodate.csv` | prototype | 7 Dec | 0.23 nS |

`biomap_0035_nodate.csv` (7 December, 1.1 nS) is left out: nearly all of
its wobble is at 2–5 Hz, like the USB-powered recording of 6 December.

- **The board sits at the top of the prototype's usual range, and at twice
  its best recording.** 0.51 nS is about 11 µV at the ADC, the same as the
  Cardputer prototype's 10–11 µV on 22 November
  ([cardputer_gsr_noise_investigation.md](cardputer_gsr_noise_investigation.md)).
  Why `biomap_0040` was so quiet is not known.
- **This was expected for the op-amp.** The case README (Test 4 step 2)
  predicted that the new op-amp on its own would change the wobble very
  little, and that a clear drop would mean the prototype's jumper wires had
  been adding noise. There is no drop, so they weren't.
- **The extra is spread evenly over all speeds.** The wobble's frequency
  content is flat from 0.5 to 5 Hz, with no peaks, at about 0.24 nS per √Hz
  on the board against 0.13 in `biomap_0040`. So it is not one source
  ticking at a fixed rate.
- **Inside each 0.1 s window the readings behave differently.** The hum
  column is 5.6–5.9 nS on the board against 7.5 nS in `biomap_0040`, so
  there is less mains hum. But the board's spread doesn't average away as
  well: the row wobble is about what averaging random wobble of that size
  would leave. In `biomap_0040` most of the spread was hum, which the 0.1 s
  average cancels. Each single reading wobbles by about 8 ADC steps on the
  board, several times the ADC's own noise at this speed (1 step, from its
  datasheet). Where this random wobble comes from is not known.
- **Next to skin it doesn't matter.** On skin the quiet-stretch wobble was
  0.9 nS, of which the board's share is about half. A small skin response is
  10–50 nS.

### The prototype's old faults don't show

- **No once-a-second dip.** Lined up by tenth of a second, no slot is more
  than 0.04 nS (recording 3) or 0.09 nS (recording 4) from the rest. Chance
  alone gives up to about 0.07–0.08 nS.
- **No dip on SD write rows.**
- **No jumps in recording 3.** One in recording 4: the blip below.
- **The hum column follows the hand.** In recording 3 it was above 9 nS for
  the first 3 seconds, probably the hand moving away after pressing start,
  and rose again in the last 10 seconds as it came back to stop.

### The GPS on the resistor

- The recording was started before the GPS had a fix. The first fix came at
  51.9 s. After that it was a 3D fix, exactly 4 a second, always on 2 of
  every 5 rows. 5–12 satellites, HDOP 1.0–2.4.
- **Row-to-row wobble is the same as with the GPS off** (0.51 nS both).
- **The GPS beat doesn't reach the saved readings.** Rows with a fix differ
  from the others by 0.04 nS, where chance gives up to 0.05 nS (p = 0.09).
- **The trace inside the window is there, at the same size as on skin.** On
  fix rows the hum column is 0.41 nS higher, far beyond chance (p < 0.001;
  0.45 nS on skin). Recording 3 shows nothing like it (±0.04 nS). It works
  out as about 2 nS of extra fast wobble inside the window, and averaging
  removes it.
- **Satellite count changes:** 12 of them. The reading moves across them
  by 0.24 nS on average, against 0.23 nS at random moments (p = 0.43).

### One blip near the first fix

From 49.8 to 50.7 s the reading rose about 1 nS above its level. At 50.8 s
it dropped to about 1.5 nS below it (one row 2.3 nS below), and over the
next seconds it came most of the way back. The first fix was logged at
51.9 s. `scripts/gsr_noise_check.py` flags it as the only jump in either
resistor recording (−1.6 nS at 50.7 s). Comparing the 1.5 s after each
moment with the 1.5 s before, no other moment in either recording moves as
much.

It is 0.03–0.04% of the reading: on skin, about 1 nS, too small to see in
a skin response. A change in the GPS's current as it locks on could cause
something this size through the shared regulator (the 26 November estimate
for GPS on against GPS asleep was about 0.11 mV of bias, or about 1 nS here).
But this is one event, so it may be chance. Starting a GPS + GSR recording on
the resistor before the GPS has a fix, two or three times, would show whether
it comes back at each first fix.

## What this adds to earlier questions

- **The shared regulator.** The board review (26 November) noted that the
  GPS and the 0.5 V bias share one regulator, so GPS current could nudge the
  bias. It predicted about 0.11 mV lower bias with the GPS on, and well
  under 1 nS on skin. The bias read 499.3 mV with the GPS asleep and 499.2
  and 499.1 mV with it on, which fits, though it is at the limit of what
  the header shows. Nothing shows in the readings, on skin or on the
  resistor, apart from possibly the one blip as the GPS first locked on
  (recording 4), which is 0.03%. This backs the earlier verdict that a
  second regulator isn't needed.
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
- **The heartbeat** shows in both skin recordings, at about 80 beats a
  minute.
- **The prototype's small once-a-second dip** (1–2.7 nS on 47 kΩ in GSR
  Only recordings, still unexplained: section 2 of
  [cardputer_gsr_noise_investigation.md](cardputer_gsr_noise_investigation.md))
  doesn't show in any of the four recordings. On 220 kΩ the same dip would
  be about 0.2–0.6 nS, and the resistor recordings would show anything over
  about 0.1 nS.
- **The cause of the noise floor** is still not known. The board takes away
  the jumper wires and the old op-amp, and the row-to-row wobble on 220 kΩ
  is no lower than the prototype's usual. So neither of those sets it.

## Still to do

- **The tap test (Test 4 step 3)** in [the case README](../../hardware/case/README.md).
- **The blip at the first fix:** two or three GPS + GSR recordings on the
  220 kΩ resistor, each started before the GPS has a fix.
- **A second calibration: done the same day.** The zero came out at −3.8
  steps, against −3.7 here. See
  [the resistor sweep on this board](gsr_sweep_new_board_2026_12_17.md).
- **A walk.** All four recordings were made sitting still.

## How it was measured

- File checks: the checksum is recalculated from the file and compared with
  the `# End` line, and the row times are checked step by step.
- `scripts/gsr_noise_check.py` for the dip, jump and hum-column checks.
- Responses: the visualiser's own analyser, run in Node on each file with
  the app's default settings, then with each other detector.
- Row-to-row wobble: each reading minus a smooth curve drawn through it and
  its 3 neighbours on each side, using a typical size that ignores the jumps.
  The same measure for the skin and resistor recordings and for the
  prototype's 220 kΩ files.
- Frequency content of the wobble (resistor recordings): the straight-line
  trend removed, then averaged over overlapping 25.6-second pieces.
- Blip: at every moment, the average of the 1.5 s after minus the average
  of the 1.5 s before.
- Heartbeat: frequency content of the calm 30-second stretches, compared
  with the smooth background at each frequency.
- GPS beat: the readings grouped by their row's place in each half second.
  Chance levels come from shuffling the row order inside each half second
  2,000 times, which removes any GPS-locked pattern and keeps everything
  else.
- Satellite steps: the change across each satellite or HDOP change (after
  allowing for the trend just before), compared with the same measure at
  20,000 random moments.
