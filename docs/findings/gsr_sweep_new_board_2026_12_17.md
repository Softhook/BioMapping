# GSR resistor sweep on the new board (17 December 2026)

## The short version

- **The test is sound.** All 20 resistors were measured, none was marked as
  doubtful, and working each reading out again from the raw sensor values
  gives the same answers.
- **The graph looks different mainly because of one small fixed shift.** The
  new board reads about 2 nS low at high resistance. The last November
  sweep (sweep 5) read about 2.5 nS high. That flips the right-hand side of the
  graph from up to down.
- **2 nS only looks large there because the readings are so small.** At 9 MΩ
  the true value is 111 nS, so 2 nS is nearly 2 %. At 100 kΩ it is 0.02 %.
- **Apart from that shift, the two boards draw nearly the same shape.** That
  shape most likely belongs to the resistors, not to either board.
- **The new op-amp did its job.** With nothing connected, the new board is
  about 1 nS out before calibration. The prototype was about 104 nS out.
- **The bump at 47k is real, and the resistor is probably fine.** About half
  of it has been there in every sweep so far. The rest is new with this
  board.
- **The 2 nS is not from calibrating days earlier.** On the morning of the
  test, with nothing connected, the board read 0.1 nS.
- **A second run the same afternoon gave the same answers.** It also showed
  that the leads don't cause the 2 nS. It only appears with a resistor
  connected, and its cause is still not known.

![Old and new sweeps: error in %, in nS, and the shape left over](../gsr_sweeps/gsr_sweeps_2026_12_17.svg)

## What was compared

| | November sweeps | This sweep |
|---|---|---|
| Board | Hand-built prototype | Printed board, rev G |
| Op-amp | MCP6002 | OPA2333 |
| Zero error before calibration | about −313 steps (104 nS) | −3.8 steps (1.3 nS) |
| How it was read | By eye from the screen, in whole nS | Saved by the Resistor Test, 100 readings each |
| Resistors | The 0.1 % resistor board | The same one |

One step is the smallest change the sensor chip can report, about 0.33 nS.

- New sweep: [gsr_test_affix-kitty_0002.csv](../gsr_sweeps/gsr_test_affix-kitty_0002.csv),
  and [its own graph](../gsr_sweeps/gsr_test_affix-kitty_0002.svg). It was
  made on 17 December 2026 at about midday, on battery. The GPS hadn't set
  the clock, so the date was added to the file by hand afterwards.
- Second run, the same afternoon:
  [gsr_test_affix-kitty_0004.csv](../gsr_sweeps/gsr_test_affix-kitty_0004.csv),
  and [its own graph](../gsr_sweeps/gsr_test_affix-kitty_0004.svg). It has its
  own section below. Everywhere else, "this sweep" and "the new board" mean the
  first run.
- Sweep 5 (19 November) is the fairest one to compare with. It uses the same
  calibration method, and it was the README's graph until 17 December.
- Sweep 3 (18 November) is the next best. It removes the zero the same way,
  but its calibration leaned on the 47k resistor.
- August and sweep 2 used an older calibration method. Sweep 4 had an extra
  correction that was later removed. All three are in the table below but
  not in the chart.

## Is the test itself right?

Yes. These were checked:

- **The sums.** Each reading was worked out again from the raw sensor value,
  the 0.5 V supply and the calibration. They agree to within 0.5 nS from 47k
  up, and within 0.003 % below that. That last bit is the calibration being
  rounded in the file.
- **The supply.** The 0.5 V stayed between 499.29 and 499.39 mV throughout.
- **The sensor.** No failed readings, and every resistor was measured on the
  range it should be.
- **The steadiness.** Readings wobbled by 0.5 to 0.8 nS from 22k up, and by
  2.2 nS at 10k, where the reading is 100,000 nS.
- **The calibration.** The errors at its three resistors (47k, 100k and
  470k) average out at 0.00 %, as they should. So there is no sign that the
  scale has moved since the board was calibrated on 12 December.

## The numbers

Error in %. (The November note rounds the true value to whole nS first, so a
few of its figures at high resistance differ slightly: +9.91 for +9.80.)

| Resistor | August | Sweep 2 | Sweep 3 | Sweep 4 | Sweep 5 | New board |
|---|---|---|---|---|---|---|
| 10k | −0.53 | −0.17 | −0.10 | −0.19 | +0.05 | +0.04 |
| 15k | −0.41 | −0.17 | −0.14 | −0.19 | +0.03 | +0.02 |
| 22k | −0.24 | −0.05 | −0.05 | −0.16 | +0.12 | +0.12 |
| 33k | −0.14 | 0.00 | −0.04 | −0.13 | +0.14 | +0.13 |
| 47k | 0.00 | +0.06 | 0.00 | 0.00 | +0.16 | +0.24 |
| 68k | +0.02 | +0.07 | −0.02 | −0.03 | +0.14 | +0.14 |
| 100k | −0.06 | +0.02 | −0.11 | −0.13 | +0.05 | −0.03 |
| 150k | +0.01 | +0.08 | −0.10 | −0.13 | +0.08 | −0.05 |
| 200k | 0.00 | +0.12 | −0.12 | −0.18 | +0.04 | −0.11 |
| 270k | +0.04 | +0.17 | −0.13 | −0.18 | +0.09 | −0.11 |
| 330k | −0.01 | +0.25 | −0.18 | −0.24 | +0.06 | −0.17 |
| 470k | +0.02 | +0.25 | −0.27 | −0.31 | +0.06 | −0.21 |
| 680k | +0.10 | +0.44 | −0.18 | −0.38 | +0.10 | −0.25 |
| 1M | +0.10 | +0.70 | −0.40 | −0.50 | +0.10 | −0.42 |
| 1.5M | +0.35 | +1.25 | −0.25 | −0.55 | +0.35 | −0.39 |
| 2.2M | +0.54 | +1.86 | −0.56 | −0.78 | +0.54 | −0.52 |
| 3.3M | +0.98 | +2.96 | −0.67 | −0.67 | +0.98 | −0.65 |
| 4.7M | +1.05 | +4.34 | −0.36 | −0.83 | +1.05 | −0.89 |
| 6.8M | +1.32 | +6.76 | −0.72 | −1.40 | +1.32 | −1.43 |
| 9M | +2.60 | +9.80 | −0.10 | −1.90 | +2.60 | −1.59 |

Error in nS, where the fixed shift is easiest to see:

| Resistor | Sweep 3 | Sweep 5 | New board | New board minus sweep 5 |
|---|---|---|---|---|
| 100k | −11.0 | +5.0 | −3.0 | −8.0 |
| 150k | −6.7 | +5.3 | −3.4 | −8.7 |
| 200k | −6.0 | +2.0 | −5.5 | −7.5 |
| 270k | −4.7 | +3.3 | −4.2 | −7.5 |
| 330k | −5.3 | +1.7 | −5.0 | −6.7 |
| 470k | −5.7 | +1.3 | −4.5 | −5.8 |
| 680k | −2.6 | +1.4 | −3.6 | −5.0 |
| 1M | −4.0 | +1.0 | −4.2 | −5.2 |
| 1.5M | −1.7 | +2.3 | −2.6 | −4.9 |
| 2.2M | −2.5 | +2.5 | −2.4 | −4.8 |
| 3.3M | −2.0 | +3.0 | −2.0 | −4.9 |
| 4.7M | −0.8 | +2.2 | −1.9 | −4.1 |
| 6.8M | −1.1 | +1.9 | −2.1 | −4.0 |
| 9M | −0.1 | +2.9 | −1.8 | −4.7 |

Summary:

| | Sweep 3 | Sweep 5 | New board |
|---|---|---|---|
| Average error, 10k–1M | 0.13 % | 0.09 % | 0.15 % |
| Worst, 10k–1M | 0.40 % | 0.16 % | 0.42 % (at 1M) |
| Average shift, 1.5M–9M | −1.4 nS | +2.5 nS | −2.1 nS |

So from 200k to 1M this sweep is a little further out than sweep 5. Above
that it is closer at most resistors. From 10k to 1M it is about as close as
sweep 3.

## Why the graph looks different

**1. A fixed shift.** From 680k to 9M, the new board reads 4 to 5 nS below
sweep 5 at every resistor. An error that stays the same number of nS usually
means the zero is slightly off. On the prototype the zero moved by several nS
between calibrations, so sweep 5 most likely landed high, and sweeps 3 and 4
low, by chance. The new sweep is within 2 nS of sweep 3 from 200k up. But the
new board's zero is right when nothing is connected, so here the shift needs
another explanation (see "Still open" at the end).

As a check, adding 2 nS to every new reading brings all 20 resistors within
±0.25 %, including 9 MΩ (+0.2 %). This is only a test of the idea. The
firmware and the file are unchanged.

**2. The same shape underneath.** Take away each sweep's own shift and
overall scale, and the new board and sweep 5 rise and fall together from 10k
to 1M (part 3 of the chart). Both climb from 15k to 47k, drop between 68k and
100k, and dip again at 1M. The boards have different op-amps and different
sensor chips. What they share is the resistor board and the sums, so the
shape most likely comes from the resistors, which are allowed to be 0.1 %
out. The earlier note reached the same view about the step at 100k.

**3. One resistor stands out: 47k.** See the next section.

## The bump at 47k

47k reads 51 nS too high (+0.24 %).

**It is real, not noise.** The reading is good to about 0.05 nS, so the error
is about 1,000 times bigger than its uncertainty.

**It is not a bad connection.** A poor contact adds resistance, which makes a
reading too low. This one is too high. It was also one of the steadiest
readings of the test.

**About half of it was there before.** This is how far 47k sits above the
general trend of each sweep, once the sweep's own shift and scale are taken
out (part 3 of the chart):

| August | Sweep 2 | Sweep 3 | Sweep 4 | Sweep 5 | New board |
|---|---|---|---|---|---|
| +0.14 % | +0.11 % | +0.10 % | +0.15 % | +0.10 % | +0.23 % |

A 47k resistor that is really about 46,950 Ω would give that steady +0.1 %.
That is just inside what a 0.1 % resistor is allowed to be.

**The other half is new with this board.** The resistor is the same one, so it
can't explain a change on its own. The best suspect is the sensor chip. It has
several ranges, and 47k and 68k are the only two resistors measured on range 4. Both went up compared with
sweep 5: 47k by about 0.13 % and 68k by about 0.06 %. The datasheet allows the
ranges to differ by up to 0.1 %. On the prototype's chip, ranges 4 and 5 were
measured and agreed to 0.001 %. This is a different chip, and its ranges
haven't been compared.

It doesn't fit perfectly: a range error should move both resistors by the
same amount. One run can't settle it.

**It matters a little, because 47k is also a calibration resistor.** The
calibration makes the errors at 47k, 100k and 470k balance out. With 47k
reading high, everything else is pushed down. Without 47k in the calibration,
every reading would be about 0.12 % higher: 200k and 270k would be at +0.01 %
and 470k at −0.09 %, but 10k to 68k would be further out (+0.14 to +0.36 %).

**How to find out:** see "Still open" at the end.

## Was it the age of the calibration?

The November sweeps were made straight after a calibration. This one used a
calibration from 12 December, five days old. That was a good reason to
suspect it, but three things say no:

1. **The zero was still right that morning.** In `biomap_0030_nodate.csv`,
   recorded between 08:40 and 10:42 the same day with the same calibration,
   the cuffs were off for about 20 seconds. The typical reading was 0.1 nS. If
   the zero had moved by 2 nS, it would have been stuck at 0.0.
2. **The same low reading was there 79 minutes after a calibration.** On
   12 December a 220k resistor on this board read 4.6 and 4.9 nS low, in two
   recordings. Today its neighbours read 5.5 nS low (200k) and 4.2 nS low
   (270k). This is weaker evidence, because that resistor's tolerance isn't
   written down.
3. **The scale hasn't moved either.** The three calibration resistors still
   average 0.00 %.

Calibrating just before a sweep didn't prevent a shift in November either:
sweeps 3, 4 and 5 were −1.4, −2.5 and +2.5 nS out at the high end.

On the prototype, though, age did matter. Its readings of a 220k resistor
moved by about 11 nS between 22 November and 7 December, with the same
calibration (if it was the same resistor each time).

## What the noise figures show

The November sweeps had no noise figures. These are new.

- **The readings are very fine.** Each is the average of 10 seconds, and is
  good to about 0.05 to 0.2 nS. So every error in the table bigger than that
  is a real, steady difference and not luck.
- **The wobble is the same size at every resistor.** In nS it looks bigger at
  10k (2.2 nS) than at 9M (0.6 nS), but at the sensor chip it is always 1 to
  2 steps, about 9 to 17 millionths of a volt. Noise from the resistor or from
  the 0.5 V supply would grow with the signal. This doesn't, so it comes from
  the electronics or the wiring.
- **The 0.5 V supply is very steady.** At 10k, where supply noise would show
  most, the whole wobble is 0.002 % of the reading.
- **With nothing connected, the board is about five times quieter.** In
  `biomap_0030` the wobble with the cuffs off is about 0.1 nS, against 0.6 nS
  with 9M connected. To the circuit, 9M is almost the same as nothing. So
  connecting something brings in extra wobble.

That last point may be a clue to the 2 nS. Both the shift and most of the
wobble appear when something is connected, and neither depends on the
resistance. Interference picked up by the resistor board and its leads could
do both. That is an idea, not a finding.

## What the new op-amp changed

- **The zero error is about 80 times smaller:** 1.3 nS instead of 104 nS. At
  9 MΩ the prototype's error was nearly as big as the reading itself.
- **The zero now repeats.** The board was calibrated twice on 12 December,
  once on each of two Cardputers. The zeros were −3.7 and −3.8 steps, 0.03 nS
  apart. Two zeros on the prototype were 14 steps apart, about 5 nS. (Files
  from both calibrations carry the same GPS chip number, which is why we take
  it to be one board.)
- **It did not make the calibrated readings closer to the resistors.** The
  calibration was already removing the prototype's big zero error, and what
  is left is mostly the resistors and the last 2 nS.

## Does it matter for skin?

No. A 2 nS shift is the same all the way through a recording, so it can't
make or hide a response. Skin usually reads above 1,000 nS, where 2 nS is
0.2 % or less.

## The second run

This was made at about 13:30 the same day, on battery, with the same board and
the same 12 December calibration. The date was again added by hand. The list
of resistors had changed by then, to values that need fewer jumpers on the
resistor board.

![Second run: error in % at each resistor](../gsr_sweeps/gsr_test_affix-kitty_0004.svg)

Eight resistors were in both runs:

| Resistor | First run | Second run | Change |
|---|---|---|---|
| 10k | +0.04 % | +0.04 % | +0.3 nS |
| 15k | +0.02 % | +0.02 % | +0.3 nS |
| 100k | −0.03 % | −0.03 % | −0.3 nS |
| 150k | −0.05 % | −0.06 % | −0.9 nS |
| 200k | −0.11 % | −0.13 % | −0.9 nS |
| 1M | −0.42 % | −0.45 % | −0.3 nS |
| 1.5M | −0.39 % | −0.41 % | −0.2 nS |
| 9M | −1.60 % | −1.83 % | −0.3 nS |

- **It repeats.** No resistor moved by more than 0.9 nS, which is under three
  steps of the sensor chip. The small drop from 100k up has no known cause.
- **The leads are not the cause of the 2 nS.** With only the leads and the
  resistor board plugged in, and no resistor, it read 0.04 nS. From 1.5M to 9M
  the average shift was −2.4 nS, about the same as in the first run.
- **It was steadier.** From 200k up the wobble was about half the first run's.
- **50k and 70k both read high.** They are +0.22 % and +0.15 %, about 0.13 to
  0.15 % above a straight line drawn from 30k to 100k. They are the only two
  measured on range 4, so this fits a range that reads slightly high. It can't
  be the whole answer, because the datasheet allows 0.1 % at most. 20k and 30k
  also read high (+0.13 and +0.14 %), on range 3, so the resistors may play a
  part too.

**Run the test on battery.** A run just before this one, with the Cardputer
plugged into a computer, wobbled about 10 times more. Its averages still agreed
within 0.15 % up to 5M, and within 0.5 % at 7M and 9M. It isn't kept here.

## Still open: the last 2 nS

The zero is right with nothing connected, and with only the leads. The shift
appears once a resistor is connected, so the board is the next place to look.
If the cause is on the board, skin readings have the shift too, where it is too
small to matter.

**Worth doing next:** calibrate, then run the whole Resistor Test straight
afterwards, on battery. Both runs so far used the 12 December calibration. If a
new one gives the same result, the age of the calibration is ruled out for
good.

**For the 47k bump:** measure one resistor on both range 4 and range 5. That was
done on the prototype, and it would show whether this chip's ranges differ.

**The README's accuracy line** said ±0.2 % from 10 kΩ to 1 MΩ, which came from
sweep 5 on the prototype. The new board is up to 0.45 % out there, so the
README and the green zone on the graphs now say ±0.5 %. The README's graph and
figures now come from the second run.
