# Audio recorder (test firmware)

A small separate firmware for a bare Cardputer ADV (nothing attached). It
records real WAV audio from the built-in microphone to the SD card whenever
the Cardputer is turned **face up** (screen and microphone facing upwards),
and stops saving when turned **face down** again.

Pressing **Enter** starts a **10-second delay** first, so you have time to
turn the Cardputer face down (or put it in your hand/pocket) before automatic
recording becomes active.

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: one status line a second
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## Use

| Key | Does |
|---|---|
| **Enter** | Start the 10-second arming countdown; press again to cancel, disarm, or stop recording |
| **Esc** | Cancel countdown, disarm, or stop recording |
| **D** | Screen: bright → dim → off. With the screen off, any key turns it back on and does nothing else |

### How the flip-to-record flow works

1. Press **Enter** — the screen counts down from **10s** (`WAIT 10s` → `WAIT 1s`).
   Turn the Cardputer face down before the countdown finishes.
2. When the countdown ends, the status changes to **ARMED**.
3. Turn the Cardputer **face up** (screen and microphone facing upwards) for
   about a third of a second — recording starts automatically (`REC 00:00:00`)
   and saves a new WAV file (`/sd/biomapping/audio_0001.wav`, `audio_0002.wav`, ...).
   Tilting the Cardputer slightly toward your mouth while speaking keeps it
   recording.
4. Turn the Cardputer **face down** again — recording stops, the WAV header
   is finalized (`SAVING...`), and the device returns to **ARMED**, ready for
   the next clip when you flip it face up again.
5. Press **Enter** (or **Esc**) at any time to disarm and return to **READY**.

## Audio format

- Standard uncompressed **WAV** (16-bit signed PCM, mono, **16,000 samples/s**).
- About **1.9 MB per minute** (32 KB/s).
- Files are saved in `/sd/biomapping/` as `audio_0001.wav`, `audio_0002.wav`,
  and so on. Nothing is ever overwritten.
- At the FAT32 file-size limit (just under 4 GiB, about 37 hours), recording
  stops, saves and disarms; the screen reports the limit.
- Uses the ES8311 microphone at its cleanest analog gain (+21 dB), fixed
  digital gain (+24 dB scale, +10 dB volume, hardware ALC off so pauses don't
  pump up background hiss), 2× oversampling (32 kHz averaged to 16 kHz), a
  high-pass filter to cut handling thumps, and a software emergency peak
  limiter (plus the pin 46 input fix from `../cardputer_sound/`).

## Getting the files off

Plug the Cardputer in over USB and run:

```
~/.platformio/penv/bin/python firmware/cardputer_audio/tools/pull_wav.py --out tracks/audio
```

This downloads all `.wav` files from `/sd/biomapping/` on the SD card into
`tracks/audio/` without needing to remove the SD card.

## Testing the logic

The flip-to-record state machine ([src/flip_recorder.c](src/flip_recorder.c))
and WAV header builder ([src/wav_header.c](src/wav_header.c)) are plain C and
tested on the host by `firmware/tests/test_audio_recorder.c` via
`./run_tests.sh` in `firmware/`.
