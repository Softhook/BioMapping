# SD card speed test (test firmware)

A separate firmware that times saves to the SD card through different drivers. It shows how fast the main firmware's driver is, where its time goes, and what a faster one would gain. The results so far and the plan they led to are in [docs/cardputer_sd_speed.md](../../docs/cardputer_sd_speed.md).

It is not the real firmware. Flash it, read the results, then flash the main firmware back. It only makes one file of its own on the card (`speed_test.tmp`) and deletes it after every run. Recordings, settings and calibration are left alone. Keep about 9 MB free on the card.

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # the results
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`. If it won't connect, hold the G0 button while plugging in USB.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## What it does

It starts on its own and takes about 5 minutes. Each run uses one driver at one processor speed: it makes a file, reserves 8 MB as a recording does, saves 12 KB 30 times, then reads the whole file back and checks every byte. After each run the Cardputer restarts, because two drivers can't share the card. Every way gets 4 runs.

| Way | What it is |
|---|---|
| Arduino | Arduino's `SD` library, which the main firmware used until December 2026 |
| ESP-IDF (ours) | The driver the main firmware uses |
| ESP-IDF, timers inside | The same driver with timers, to see where its time goes. The timers add about 1 % |
| ESP-IDF, whole blocks | The same driver, but each block goes to the card in one piece ([src/block_writer.c](src/block_writer.c)). A trial, not fit for recordings yet |
| SdFat | The [SdFat](https://github.com/greiman/SdFat) library. Only in the `with_sdfat` version, see below |

80 MHz is the processor speed during a recording, 240 MHz is full speed.

## Reading the results

When all runs are done, the screen shows the average and the slowest save for each way. The serial port repeats the full table every 5 seconds: the write, the sync, and where the time goes inside ESP-IDF's driver.

- **The output stops.** The USB link sometimes jams after a restart. The test itself carries on: watch the screen, or unplug the cable and plug it in again (with the power switch on, so the battery keeps it running).
- **`STOPPED: ...`** says what went wrong, for example `the file read back wrong` or `hung or crashed with ..., while writing`. Restarting the Cardputer starts the test over.

## With SdFat

```
pio run -e with_sdfat -t upload
```

**This may hang the card.** On 16 December 2026 a card stopped answering after the last SdFat run. Restarting didn't help; it needed its power cut: switch off, unplug USB, wait 10 seconds, switch on. The card and its files were fine afterwards. SdFat is the main suspect, but that isn't proven. Copy your recordings off the card first.
