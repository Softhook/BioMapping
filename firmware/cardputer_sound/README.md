# Sound logger (test firmware)

A small separate firmware for a bare Cardputer ADV (nothing attached). It
measures how loud it is with the built-in microphone and saves the levels
to the SD card, ten rows a second, so we can look at real walks and decide
whether sound is worth adding to the main firmware. It doesn't use GSR or
GPS.

**Only loudness numbers are saved, never the sound itself.** Nobody's
speech can be played back from a log.

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: one status line a second
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## Use

There's no clock to set: it's ready as soon as it starts.

| Key | Does |
|---|---|
| **Enter** | Start a log / stop it. Wait for `SAVING...` to clear before switching off |
| **D** | Screen: bright → dim → off. With the screen off, any key turns it back on and does nothing else, so a press in the dark can't stop a log |

- Files go to `/sd/biomapping/`, numbered: `sound_0001.csv`,
  `sound_0002.csv`, ... Nothing is ever overwritten. They aren't
  recordings, so don't load them into the visualiser.
- The file is saved every 2 s, so a flat battery loses at most a few seconds.
- About 1 MB an hour.

The screen shows:

| Line | Meaning |
|---|---|
| `A 52 dB` | How loud it sounds to people (A-weighted), over the last second, in rough real-world dB like a sound meter app |
| `Z ... dB  peak ... dB` | The unweighted level over the last second (low rumble, wind and handling count fully), and the loudest moment |
| `10 blocks/s rows ...` | Measurements a second (should be 10), and rows saved so far |
| `clip gap mic lost sd` | Problems: clipped samples in the last second (too loud), times the microphone missed sound, microphone errors, measurements or rows dropped, failed card writes. Grey when all 0, red otherwise |

`warming up` shows for about a second after start-up, while the microphone
sends only zeros. `MIC SETUP FAILED` means the microphone didn't start or
didn't take its settings; restart the Cardputer.

### What the numbers mean

The screen shows **rough real-world dB** (dB SPL), the same kind of number
a sound meter shows: a quiet room is about 30–40, talking about 60, a busy
street 70–80. Each 10 dB step is about twice as loud to the ear. The
number comes from the microphone's and sound chip's datasheets, not from a
measurement, so it may be a few dB out until check 3 below.

The log files keep the raw numbers, **dB below full scale**: 0 dB is the
loudest pure tone the microphone can take without clipping, and everything
else is negative. To get the screen's numbers, add 105 to `la_db` and
`lz_db`, and 108 to `peak_db` (each file's header says so too).

A-weighting turns down the low and very high sounds the ear hardly hears.
So a lorry's rumble counts less in `A` than in `Z`. Traffic already puts
`Z` well above `A`; a much bigger gap than usual often means wind, rustling
clothes or handling noise rather than sound from around you.

## Getting the logs off

The sound logger can't send files itself, and the card can't come out.
Flash the main firmware (`../cardputer/`), open **Wi-Fi Files**, and fetch
them with the downloader:

Put your Cardputer's name (the two words on its Wi-Fi Files screen) in
place of `scary-cozy`:

```
python3 scripts/workshop_collect.py --devices scary-cozy --out tracks/sound
```

`tracks/` is kept out of git, so the logs stay on this Mac only. Then flash
the sound logger back on.

## First checks on the device

1. **It hears:** in a quiet room, `A` drops when you stay quiet and rises
   clearly when you speak softly near it. If a soft voice doesn't move it,
   the microphone gain is too low.
2. **Not too loud:** loud everyday sounds (a shout nearby, a bus going
   past) should not turn `clip` red; a clap right next to it may. If
   everyday sounds clip, the gain is too high.
3. **Real dB check:** put a phone sound meter app (set to dBA) next to
   the Cardputer, with a steady sound such as a fan or running tap, and
   compare it with `A`. If they differ by more than a few dB (for example,
   phone 55, Cardputer 49), change `SPL_AT_FULL_SCALE` in
   [src/main.cpp](src/main.cpp) by the difference (here +6). A phone app is
   only good to a few dB, which is fine for comparing places.
4. **Rate:** `10 blocks/s`, and `gap` and `mic` stay 0.
5. **In a pocket:** log 5 minutes walking with it in the pocket or bag
   you'd really use, screen down as with GPS. Then look at how far `Z` sits
   above `A`: this is the rustling and footstep noise that would get into
   the main firmware's readings.

## File format

```
# Sound level test log
# Firmware:sound-logger 0.1 (<commit>)
# HardwareAddress:<MAC>
# StartTime:none (this logger has no clock)
# Microphone:built-in, ES8311 sound chip, 48000 samples a second, analog gain +21 dB, automatic level control off; codec 14=17 ...
# ... (column notes)
block,ms,la_db,lz_db,peak_db,clipped
0,98,-52.3,-38.1,-31.0,0
1,198,-51.9,-37.5,-29.4,0
...
# End:rows=...,duration_ms=...,dropped_rows=...,lost_blocks=...,mic_gaps=...,mic_errors=...,clipped=...,write_errors=...,write_peak_ms=...
```

- `block` counts 100 ms blocks from 0, by the microphone's own clock
  (4800 samples each), so `block / 10` is seconds since the log started.
- `ms` is the Cardputer's clock (ms since the log started) when the block
  was measured, just after it ended.
- `la_db` is the A-weighted level over the block, `lz_db` the unweighted
  level (above 10 Hz), `peak_db` the loudest single sample. All dB below
  full scale, one decimal.
- `clipped` counts samples at the limit in the block. More than 0 means
  that block was too loud for the microphone and its levels read low.
- To get a longer average (a minute, say), average `10^(la_db/10)` over
  the rows and turn it back with `10 × log10(...)`. Averaging the dB
  numbers themselves gives too low a figure.
- **Empty level fields** mean the microphone sent only zeros (right after
  start-up).
- **Gaps in `block`** mean rows were dropped (`lost_blocks`,
  `dropped_rows`). `mic_gaps` above 0 means sound was missed without a gap
  in `block`, so the timing after it is a little off; `ms` is still right.
- **No `# End` line** means the log was cut off (power lost), and the counts
  are unknown; the rows before that are still fine. If the card was stuck
  for 10 s at the moment of stopping, the screen says `# End line missing`.

## How it works

The microphone runs all the time at 48000 samples a second. M5Unified fills
100 ms buffers in turn, and always holds the next one, so no sound falls
between blocks. A task of its own measures each full buffer
([src/sound_level.c](src/sound_level.c)) after handing the next one over,
and a second task writes the rows to the card, so neither the screen nor a
slow card write can make the microphone miss sound.

The microphone settings: M5Unified switches the sound chip (ES8311) to the
microphone with the analog gain at its lowest. The logger raises that to
+21 dB, so a quiet room isn't lost in the chip's own noise. It also sets
the chip's extra digital gain to +12 dB: without it a quiet room moves the
samples by only 1 or 2 steps, too coarse to measure. The loudest sound that
fits is then about 105 dB SPL, above a passing bus. Setting it every time
also keeps the real-world dB on the screen right whatever an earlier
program left there. It also makes sure the
chip's automatic level control is off, because that would turn quiet sounds
up and loud ones down. It turns off M5Unified's extra digital gain and
smoothing too. The chip's settings as read back go in each log's header.

M5Unified drives pin 46 high as an output at start-up (on some other M5
devices that pin keeps the power on) and doesn't give it back on the
Cardputer. On the ADV that pin carries the microphone's sound from the
chip, so the logger turns it back into an input before starting the
microphone. Without that, every sample reads −1 and the levels stay flat.

The A-weighting filter is the standard one (IEC 61672-1). At 48000 samples
a second it is within 0.5 dB of the standard curve up to 6.3 kHz, 0.6 dB at
8 kHz and 1.2 dB at 10 kHz. `tests/test_sound_level.c` checks this, and the
level of test tones from loud down to very quiet (`./run_tests.sh` in
`firmware/`).
