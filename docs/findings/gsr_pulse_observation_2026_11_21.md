# Heartbeat and a once-a-second dip in the Cardputer GSR (21 November 2026)

## The short version

- **The heartbeat shows up in the GSR.** With fingers in the cuffs, the
  Cardputer picks up a small, steady ripple at about **78–81 beats a
  minute**. It is tiny: about 3 nS on a reading of about 5,600 nS
  (0.05 %). A sweat response is hundreds to thousands of nS, so the pulse
  doesn't get in the way of the analysis.
- **There is also a once-a-second dip that is not the heartbeat.** On the
  47 kΩ test resistor, one reading in every ten drops by about 2.5 nS,
  exactly once a second, with the GPS on or off. So it isn't the GPS. The
  cause isn't known yet. It is also tiny (0.01 %).
- Neither needs a fix. Both are only visible because the graph zooms in on
  a very flat signal.

## The once-a-second dip

Recordings: `biomap_2026-11-20_23-04-31.csv` (129 s) and
`biomap_2026-11-21_08-30-13.csv` (98 s), both GPS + GSR, both with the
47 kΩ test resistor fitted rather than fingers. They read about
21,130 nS (47.3 kΩ) and move by only about ±2 nS, which skin never does.

What it looks like:

- The frequency analysis shows sharp spikes at exactly 1, 2, 3, 4 and 5
  times a second. That is what a short drop repeated once a second looks
  like. A heartbeat would give one broad bump that moves about, not a
  spike at exactly 60 a minute.
- Lining the readings up on each second shows the drop in the same tenth
  of a second for the whole recording, about 2.4 nS deep.
- The drop sits at a different point in the second in the two files. So
  it follows the device's running clock (`millis()`), not the start of the
  recording.

What it isn't: the once-a-second recording light (`BioMapCueHeartbeat`)
does nothing on the Cardputer, which has no light and plays no sound for
that cue.

It isn't the GPS. A GSR-only recording on the same resistor,
`biomap_0005_nodate.csv` (152 s, ADS1115 on its own bus, on battery),
has the same dip: about 2.5 nS, in 99 % of seconds. The fingers-on
GSR-only recording below can't show a dip this small. Skin readings
move about so much that lining them up on each second is only good to
about ±9 nS.

It is probably not the USB status line either (`status_log_cardputer_print()` in
[status_log_cardputer.cpp](../../firmware/cardputer/src/status_log_cardputer.cpp)). On battery no computer
is listening, and the USB code returns before sending anything.

It isn't the Flipper's supply either. With the board on a bench supply
and the Flipper disconnected (`biomap_0009_nodate.csv`), the dip is
still there. It comes and goes: one 47 kΩ recording on the Flipper's
supply (`biomap_0006_nodate.csv`) has none, and neither does the 600k
one (`biomap_0003_nodate.csv`). **Cause not yet known.** What has been
ruled out, and what to try next, is in
[cardputer_gsr_noise_investigation.md](cardputer_gsr_noise_investigation.md).

## The heartbeat

Recording: `biomap_1970-01-01_00-29-07.csv` on the card (the clock wasn't
set from GPS), GSR only, 122 s, fingers in the cuffs, sitting still.
Readings 4,900–7,900 nS, with several normal sweat responses.

To look for a pulse, the slow sweat changes were filtered out first,
leaving only what changes faster than about 0.7 times a second.

- **A separate peak at 1.30–1.40 a second (78–84 a minute),** with
  clearly less on both sides of it (1.20–1.25 and above 1.45). So it is
  not spill-over from the slow sweat changes.
- **A smaller peak at 2.7 a second,** exactly double. A repeating pulse
  shape makes this.
- **Steady over time:** in 20-second chunks the strongest peak sits at
  78–84 a minute in most chunks. The chunks where it doesn't are the ones
  with a big sweat response or movement.
- **Two different filters agree.** Subtracting a 1.5 s moving average
  and taking the difference between neighbouring readings both show the
  peak. With the second filter, 1.28–1.45 a second has 6–8 times the
  power of the bands either side.
- **Size:** about 3 nS in the calm middle of the recording (20–100 s).
- It is **not at exactly 60 a minute** and doesn't appear in the
  resistor recordings, so it isn't the device.

The likely reason: each heartbeat slightly changes the blood in the
fingertips under the cuffs, which nudges the skin contact a little.

**Not yet checked:** the rate against a pulse counted by hand at the
same time.

## More recordings (23 November)

Three more sitting-still recordings with fingers in the cuffs, on firmware
731226b and 0e7fa0f. Each was cut into 40 s chunks, and in each chunk the
strongest peak between 0.95 and 1.7 a second was compared with the
strongest between 1.9 and 3.4 a second.

| Recording | Mode | Heartbeat | The faster peak |
|---|---|---|---|
| `tracks/biomap_0077_nodate.csv` (200 s) | GSR only | 1.22–1.26 a second (73–76 a minute), 10–16 times the background, in 7 of 8 chunks | exactly double (1.99–2.02 times) in 6 of 8 chunks |
| `BioMapping-3E5C_biomap_0073_nodate.csv` (94 s) | GSR only | 1.24–1.31 a second (74–78 a minute) | about double (1.80–2.05 times) |
| `BioMapping-3E5C_biomap_0074_2026-11-23_22-43-39.csv` (203 s) | GPS + GSR | no clear peak (at most 3 times the background) | a wave at 2.50–2.63 a second that is **not** double anything |

- **The heartbeat is the same as on 21 November:** a peak that wanders
  with the pulse, and its double. In recording 77 it moves the reading by
  about 1 nS.
- **The faster wave in recording 74 is something else.** It is about
  3 nS, several times bigger than the whole heartbeat in recording 77,
  and there is no heartbeat at half its rate. It is the only GPS + GSR
  recording on skin so far, so it can't yet be told apart from GPS mode.
  One guess, not yet tested: the screen redraws the graph about 30 times a
  second, and a redraw rate of 27.4 a second would fold down to 2.6 a
  second in rows of 10 a second.
- **The visualiser's gait filter hides both.** It cuts everything faster
  than about 1 a second, which is why the graph looks smooth.
- The test resistor recordings show neither.

## How the analysis was done

Plain numpy on the `gsr_raw` column at 10 readings a second: averaged
frequency analysis over 20 s windows (Hann window, 50 % overlap), and
averaging the readings by their tenth-of-a-second position within each
second to find anything tied to the device's clock.
