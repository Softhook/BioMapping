# Motion logger (test firmware)

A small separate firmware for a bare Cardputer ADV (nothing attached). It
saves the built-in motion sensor (BMI270) to the SD card, 200 readings a
second, so we can look at real walks and decide which motion fields the main
firmware should log. It doesn't use GSR or GPS. What we've learnt so far, and
the plan, are in [docs/motion_sensing.md](../../docs/motion_sensing.md).

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: one status line a second
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## Use

**At start-up: set the clock.** The Cardputer has no clock chip, so it
forgets the time at every power-off. The screen asks for the date and time
(UK time), with the date already filled in. Type the time, for example
`1432` or `143200`, and press **Enter** at the moment your phone shows it.
**Del** goes back one digit; **Esc** skips, and the logs are then named
`nodate`. The clock drifts a few seconds a day, so set it each time.

Then:

| Key | Does |
|---|---|
| **Enter** | Start a log / stop it. Wait for `SAVING...` to clear before switching off |
| **D** | Screen: bright → dim → off. With the screen off, any key turns it back on and does nothing else, so a press in the dark can't stop a log |
| **T** | Set the clock again (not while logging) |

- Files go to `/sd/biomapping/`, for example
  `motion_0001_2026-11-29_14-32-05.csv` (start time) or
  `motion_0002_nodate.csv`. Nothing is ever overwritten. They aren't
  recordings, so don't load them into the visualiser.
- The file is saved every 2 s, so a flat battery loses at most a few seconds.
- About 32 MB an hour.

The screen shows:

| Line | Meaning |
|---|---|
| Top left | The time now (or `no clock`) |
| `\|a\| 1.000 g  tilt 12 deg` | Total pull on the sensor (1.000 g when still), and its angle from the sensor's z axis |
| `a ... mg` / `g ... dps` | Latest readings, averaged over a quarter of a second |
| `200/s rows ...` | Readings per second from the sensor, and rows saved so far |
| `lost full bus sd` | Problems: readings dropped for lack of buffer room, times the sensor's own memory filled up, failed sensor reads, failed card writes. Grey when all 0, red otherwise |

`SENSOR SETUP FAILED` means the sensor didn't start properly or didn't
take its settings; restart the Cardputer.

## Getting the logs off

The motion logger can't send files itself, and the card can't come out.
Flash the main firmware (`../cardputer/`), open **Wi-Fi Files**, and fetch
them with the downloader (the Mac joins the Cardputer's hotspot for a moment,
then goes back to its own Wi-Fi):

Put your Cardputer's name (the two words on its Wi-Fi Files screen) in
place of `scary-cozy`:

```
python3 scripts/workshop_collect.py --devices scary-cozy --out tracks/motion
```

`tracks/` is kept out of git, so the logs stay on this Mac only. Then flash
the motion logger back on.

## Looking at a log

```
python3 firmware/cardputer_motion/tools/analyze_motion.py tracks/motion/<log>.csv --svg tracks/motion/<log>.svg
```

It prints the file's health, how the Cardputer was held, still and moving
time, steps, the sensor at rest, and whether steps can still be found from
one value per 100 ms. `--svg` also draws a timeline. Standard Python only;
about a second for a 20-minute log.

```
python3 firmware/cardputer_motion/tools/draw_route.py tracks/motion/<log>.csv --out tracks/motion/<log>
```

Draws the route of the walk from the steps and the gyro alone (no GPS, so
north and step length are guesses), coloured by steps a minute with stops
and slow-downs marked. A second picture checks the same route from one row
every 100 ms. Needs numpy, scipy and matplotlib.

```
python3 firmware/cardputer_motion/tools/check_columns.py tracks/motion/<log>.csv
```

Checks what the six suggested 100 ms averages keep (steps, stops, step
timing, turning), against the full log. Needs numpy, scipy and matplotlib;
a minute or two for a 20-minute log.

## First checks on the device

1. **Still on the desk:** `|a|` reads about 1.000 g, and `g` reads near 0
   for all three.
2. **Rate:** about `200/s` (the first flash read 201–202: the sensor's clock
   runs a little fast against the Cardputer's).
3. **Axes:** lay it screen side down (the way the GPS board will face the
   sky), then screen side up, then on each edge. Note which of `ax`, `ay`,
   `az` reads about +1000 each time. This tells us which way the sensor
   faces, for the main firmware later. The first walk log already shows
   that `az` reads about +1000 screen up and −1000 screen down
   ([docs/findings/motion_walk_2026_11_29.md](../../docs/findings/motion_walk_2026_11_29.md));
   the edges are still to do.
4. **A 10-minute log** with a walk in it: the four problem counts stay 0.

## File format

```
# Motion test log
# Firmware:motion-logger 0.2 (<commit>)
# HardwareAddress:<MAC>
# StartTime:2026-11-29T14:32:05+00:00
# Clock:typed in by hand at start-up; ...
# Sensor:BMI270 at 0x69, 200 Hz, accel +-16 g, gyro +-2000 dps (low-noise), normal bandwidth
# ... (column notes)
sample,ms,ax_mg,ay_mg,az_mg,gx_dps,gy_dps,gz_dps
0,3,-12,4,1001,0.12,-0.31,0.06
1,3,,,,0.10,-0.29,0.05
...
# End:samples=...,duration_ms=...,dropped_samples=...,fifo_full=...,no_accel=...,no_gyro=...,i2c_errors=...,write_errors=...,write_peak_ms=...
```

- `StartTime` is when Enter was pressed, in UK time with its offset from UTC
  (`+00:00` GMT, `+01:00` BST), or `none (clock not set)`.
- `sample` counts readings from 0, one every 1/200 s by the sensor's own
  clock. That clock has its own small error (see check 2), so over a long
  log `sample / 200` and `ms` drift apart slowly.
- `ms` is the Cardputer's clock (ms since the log started) when the reading
  was taken off the sensor. Readings taken together share it.
- `ax/ay/az` in mg (1000 = the pull of gravity), `gx/gy/gz` in degrees per
  second, along the sensor's own axes.
- **Empty fields** mean the sensor had no new reading of that kind for that
  slot. This happens right after start-up. The row is kept so the timing
  stays right; `no_accel` / `no_gyro` in `# End` count them.
- **Gaps in `sample`** mean rows were dropped (`dropped_samples`).
- **No `# End` line** means the log was cut off (power lost), and the counts
  are unknown; the rows before that are still fine. If the card was stuck
  for 10 s at the moment of stopping, the screen says `# End line missing`.

## How it works

The sensor stores its readings in its own memory (its FIFO, about 2.5 s at
200 a second), which the main loop empties every 10 ms. The readings become
text in a 48 KB buffer (about 5 s), and a separate task writes that to the
card. So neither a slow screen draw nor a slow card write (the main firmware
has seen almost 1 s) loses readings. The sensor and the keyboard share a wire
bus; both are only used from the main loop, so they never clash.

The register settings, the frame layout (gyroscope then accelerometer) and
the "no reading" pattern follow Bosch's own BMI270 driver (`bmi2_defs.h`,
`bmi2.c`).
