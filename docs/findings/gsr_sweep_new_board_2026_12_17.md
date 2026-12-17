# GSR resistor sweep on the new board (17 December 2026)

## The short version

- **The test is sound.** All 20 resistors were measured, none was marked as
  doubtful, and working each reading out again from the raw sensor values
  gives the same answers.
- **The graph looks different mainly because of one small fixed shift.** The
  new board reads about 2 nS low at high resistance. The November sweep in
  the README read about 2.5 nS high. That flips the right-hand side of the
  graph from up to down.
- **2 nS only looks large there because the readings are so small.** At 9 MΩ
  the true value is 111 nS, so 2 nS is nearly 2 %. At 100 kΩ it is 0.02 %.
- **Apart from that shift, the two boards draw nearly the same shape.** That
  shape most likely belongs to the resistors, not to either board.
- **The new op-amp did its job.** With nothing connected, the new board is
  about 1 nS out before calibration. The prototype was about 104 nS out.
- **Where the last 2 nS comes from is not known yet.** There is a one-minute
  check at the end.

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
  made on 17 December 2026 at about midday, on battery. The file says
  `TestStarted:unknown` because the GPS hadn't set the clock.
- Sweep 5 (19 November) is the fairest one to compare with. It uses the same
  calibration method, and it is the graph in the README.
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
sweep 5 at every resistor. An error that stays the same number of nS is a
zero error: the sensor's idea of "nothing connected" is slightly off. On the
prototype the zero moved by several nS between calibrations, so sweep 5
most likely landed high, and sweeps 3 and 4 low, by chance. The new sweep is
within 2 nS of sweep 3 from 200k up.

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

**3. One resistor stands out: 47k.** It reads +0.24 % here and +0.16 % in
sweep 5. The extra 0.08 % could be the new sensor chip: its datasheet allows
its ranges to differ by up to 0.1 %, and 47k and 100k are on different
ranges. One reading can't prove that.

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

## Still open: the last 2 nS

Calibrating again is unlikely to change it, since two calibrations agreed to
0.03 nS. On the same morning, on USB power with nothing connected, the board
read 0.4 nS, close to the right answer of 0. So the zero looked fine on USB, and this sweep
was on battery. That makes the power source worth checking first, but nothing
shows yet that it is the cause.

**The check:** open `Options > Diagnostics` with nothing in the cuff socket
and note the `Mean:` number, once on USB and once on battery.

- About −4 both times: the zero is fine, and the shift only appears with a
  resistor connected.
- About −4 on USB and −9 on battery: the zero moves with the power source, so
  the board should be calibrated on battery.

**The README's accuracy line** says ±0.2 % from 10 kΩ to 1 MΩ. That came from
sweep 5 on the prototype. On this sweep 47k, 470k, 680k and 1M are outside
it, by up to 0.42 %. It has not been changed.
