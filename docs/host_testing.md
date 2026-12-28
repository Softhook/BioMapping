# Host-Side Testing

> **Living document.** Update the "Status" section as coverage changes.
> Referenced from: `tests/shims/furi_hal.h`, `run_tests.sh`.

## What this is

Some firmware source files can be compiled and unit-tested on a Mac/Linux
host compiler (`gcc`) instead of the Flipper Zero ARM toolchain, without
touching real hardware. `run_tests.sh` builds and runs all of it.

## Running modes

Use the harness in two modes so it stays practical during day-to-day work:

- `./firmware/run_tests.sh --quick`
: Fast local pass, skips the ThreadSanitizer binary.
- `./firmware/run_tests.sh --full`
: Full suite, including ThreadSanitizer (default).

Equivalent env toggles:

- `RUN_TESTS_MODE=quick ./firmware/run_tests.sh`
- `RUN_TESTS_TSAN=no ./firmware/run_tests.sh`

Run `./firmware/run_tests.sh --help` for all options.

## Testing the tests

- `tests/must_check.py` fails if a test function has no `assert()`, in itself or
  in a function it calls. `run_tests.sh` runs it first.
- `tests/break_check.py` breaks the C lines changed since the last push, one
  small break at a time, and lists the breaks no test noticed. It works on
  copies, never on the project's files. `--since=HEAD~3` goes further back, and
  `--seconds=120` tries for longer. The pre-push hook runs it as advice. It can't
  build `test_card_driver`, and code in no test program (most of the Cardputer's
  `.cpp` files) is only listed.

The visualiser has the same two: see `visualiser/tests/README.md`.

## IDE IntelliSense for the test files

`compile_commands.json` files are git-ignored (machine-specific paths). ufbt
writes `firmware/.vscode/compile_commands.json` for the FAP sources on every
build; for the host tests, run once after cloning:

- `./firmware/tests/gen_compile_commands.sh`

Re-run it whenever `run_tests.sh` starts building another file or its `-I`
flags change (add the file to the list at the top of the script first), then
"C/C++: Reset IntelliSense Database" in VSCode.

There are two different techniques in play, depending on whether the file
touches hardware:

### 1. Pure logic — no shimming needed

`core/biomap_pipeline.c` (IIR filter, EMA smoothing, graph buffer, time
helpers) and `core/biomap_format.c` (CSV row formatting, cycle selection,
calibration fitting, saved-file checksums) have no Flipper SDK dependency
at all, so their test build needs no shims. They compile on a
host compiler exactly as they ship to the device. `tests/test_firmware.c`
links both directly, so tests exercise the real code rather than copies.

### 2. Driver code — shim the SDK itself, not the driver

`flipper/gps_uart_flipper.c` (the Flipper side of the shared GPS code in
`core/gps_uart.c`) calls the real Flipper SDK directly —
`furi_hal_serial_*`, `furi_mutex_*`, `furi_stream_buffer_*`,
`furi_message_queue_put`, `furi_get_tick`, `FURI_LOG_*`, `expansion_*` —
same as what ships in the Flipper build. **The driver file is not written
against any custom interface.** For host tests, `tests/shims/` provides
fake headers with the same names and signatures as the real SDK
(`furi.h`, `furi_hal.h`, `expansion/expansion.h`) so that when
`gps_uart_flipper.c`'s `#include <furi_hal.h>` resolves during a host compile, it
picks up the fake instead of the real thing (via `-I tests/shims` placed
ahead of everything else on the include path — see `run_tests.sh`).
`tests/shims/furi_hal_mock.c` simulates a single USART1 peripheral well
enough that a test can inject bytes as if they'd arrived from the ISR
(`furi_hal_mock_feed_byte`/`_string`), and the real, unmodified
`gps_uart_process_rx()` drains and parses them for real. The tests link
both GPS files, so they test the shared logic through the real Flipper side.

The GSR sensor needs one more piece: `flipper/gsr_sensor_flipper.c` owns a
real background `FuriThread` that runs the shared worker pass
(`core/gsr_sensor.c`) continuously, polling I2C and writing into a ring
buffer the main thread's `gsr_sensor_tick()` reads from. The tests link both
files, so they test the shared logic through the real Flipper side. A single-threaded fake
wouldn't exercise any of that — `FuriMutex` and `FuriThread` in
`tests/shims/furi.h` are backed by real `pthread`s, and the I2C mock in
`furi_hal_mock.c` is fully atomic, so the real worker thread runs
concurrently with the test's main thread, same as it does on device.

---

## Why this instead of a custom HAL layer

An earlier version of this (2026-07-22) went a different way: `gps_uart.c`
and `gsr_sensor.c` were rewritten against custom interfaces
(`hal_uart.h`, `hal_i2c.h`, `hal_time.h`) with a `_flipper.c`
backend implementing each one, so a second MCU target could in principle
swap in its own backend file. That's a real portability mechanism, but it
came at a cost that turned out not to be worth paying yet: **6 new
production files** across two peripherals, plus a parallel set of test
mocks for the custom interfaces — 12 new files total, none of which map
onto anything a reader familiar with the Flipper SDK would recognize.

Reverted the same day in favour of what's described above: fake the SDK,
not the driver. Net result: **zero new driver files** — `gps_uart.c`
stayed exactly as it was. The cost moved
entirely into `tests/`, and even there it's now shaped like the real SDK
(`furi.h`, `furi_hal.h`) rather than a bespoke interface only this project
has.

**Be clear about the trade-off this makes:** this does *not* give you
"swap one file to target a different MCU." A future port to different
hardware means rewriting `gps_uart.c`'s `furi_hal_serial_*` calls directly,
same as any file that's never been touched (`sd_logger.c`). What it *does* give you is confidence that the parsing/protocol
logic is correct — verified by tests that exercise the real driver code —
independent of whether the firmware ever targets a different MCU. If actual
MCU portability becomes a goal again, that's a separate, larger effort with
its own design questions (probably closer to what the reverted approach was
trying to do) — this document doesn't claim to deliver it.

**Update: the Cardputer port.** That larger effort has now started
([cardputer_port.md](cardputer_port.md)). It takes a narrower route than the
reverted one: the shared logic moves into `firmware/core/` and asks the
device for a handful of functions, one file per device, rather than a HAL
per peripheral. The GSR sensor went first: `core/gsr_sensor.c` works through
a `GsrPlatform` (I2C read/write, ms clock, wait, lock, log), and
`flipper/gsr_sensor_flipper.c` supplies it with the real `furi_hal_i2c_*` and
`FuriThread` calls. The GPS followed the same way: `core/gps_uart.c` works
through a `GpsPlatform` (set the baud, send, start/stop receiving, read
received bytes, ms clock, wait, lock, log), and `flipper/gps_uart_flipper.c`
supplies it with `furi_hal_serial_*`, the receive interrupt and the held
USART1 port. The Flipper side is still tested by faking the SDK as above.

---

## Directory map

```
firmware/                      — ufbt project root (run `ufbt` and run_tests.sh from here)

firmware/core/                 — shared plain C, no Flipper code (run_tests.sh compiles each file without the shims)
  biomap_pipeline.h / .c        — signal processing
  biomap_format.h / .c          — CSV rows, calibration fit, CalDwell (wizard averaging)
  gsr_sensor.h / .c             — ADS1115 PGA autoranging, bias check, TIA; works through GsrPlatform
  gps_uart.h / .c               — M10Q set-up, wake/sleep sequences, NMEA parsing + framing; works through GpsPlatform
  sd_logger.h / .c              — the recording file: row buffer, CRC trailer, file names; works through SdPlatform
  eff_short_wordlist.h          — word list for the GPS chip-ID phrase and the Cardputer's name
  device_name.h / .c            — the Cardputer's name ("scary-cozy"), two words picked from its MAC address
  biomap_cues.h                 — the named cues (recording started, write error, key click, ...) and the rules for when a cue may sound
  core_check.h                  — CORE_CHECK / core_fatal(), supplied by each device
  (run_tests.sh also links tests/core_cpp_link.cpp against these, to prove the headers work from C++)

firmware/flipper/              — all the Flipper-only code
  biomap.h / .c                 — the app: entry point, BioMapApp, start-up and exit (not host-tested)
  biomap_gui.c, biomap_render.h / .c, biomap_rf_cal.c
                                — menus, Options and calibration screens (not host-tested)
  gsr_sensor_flipper.h / .c     — GSR thread + GsrPlatform via furi_hal_i2c_* / FuriMutex
  gps_uart_flipper.h / .c       — USART1, RX interrupt, held port + GpsPlatform via furi_hal_serial_*
  sd_logger_flipper.h / .c      — SdPlatform via Storage/File, in /ext/biomapping/
  biomap_cues_flipper.h / .c    — each cue as an LED pattern and/or tone
  sound.h                       — the tones, via furi_hal_speaker_* (only biomap_cues_flipper.c calls it)
  core_fatal.c                  — core_fatal() via furi_crash()
  em_scan_rf.h / .c             — SubGHz RF sweep/RSSI, calls furi_hal_subghz_* directly
  em_scan_sampler.h / .c        — paced RSSI sampling in the GSR thread's spare time
  em_scan_cal.h / .c            — RF noise-floor calibration + on-disk persistence
  bt_stream.h / .c              — BLE serial-profile lifecycle + send-or-drop (Live Stream)

firmware/tests/                 — each file's own heading says what it checks
  Shared code (core/):
    test_firmware.c             — signal maths, CSV rows, calibration fit
    test_session.c              — the session and its screens on a pretend device, with the
                                   real GSR and GPS code on a pretend ADS1115 and GPS module
    test_sd_blocks.c            — the recording file, written in whole blocks as on the Cardputer
    core_cpp_link.cpp           — the headers work from C++
  Shared code through its Flipper side (flipper/), using the shims below:
    test_gps_uart.c             — GPS set-up, wake and sleep, NMEA
    test_gsr_sensor.c           — GSR gain switching and cuffs off, with the real worker thread
    test_sd_logger.c            — the recording file, on a pretend file system
    test_em_scan_cal.c, test_em_scan_rf.c
                                — radio calibration, and the radio sweep
    test_bt_stream.c            — Live Stream's Bluetooth: connect, send or drop
    test_cues.c                 — each cue's light and tones
  Cardputer (cardputer/src/):
    test_cardputer_time.c       — setting the clock, waking the GPS, 10 Hz ticks, local time
    test_cardputer_keys.c       — keyboard, G0 button, hold to stop, armed start
    test_cardputer_motion.c     — which way up it is, and the motion sums in each row
    test_cardputer_files.c      — file and device names, Wi-Fi Files, ZIP, the card queue
    test_cardputer_sound.c      — beeps and the start-up chime
    test_cardputer_splash.c     — the start-up animation
    test_gsr_audio.c            — GSR Audio
    test_battery_rules.c        — on battery, charging, full, switch off
    test_load_test.cpp          — the battery is never read during a recording
    test_card_file.c, test_card_writer.c, test_card_driver.cpp
                                — recording on a card that is slow, fails or dies
    test_settings_store.c       — settings and calibration, with the power going at any moment
    test_recording_list.c       — the Wi-Fi Files list on a card that fails part-way
    test_resistor_test.c        — GSR Resistor Test: the steps, the file and its graph
    ../cardputer/layout/check/test_make_header.py
                                — the header made from the screen layout
  Other firmware:
    test_sound_level.c          — cardputer_sound: loudness maths
    test_audio_recorder.c       — cardputer_audio: delay, flip to record, WAV, limiter
  Building and joining up:
    test_build_rev.py           — the build code in each recording's "# Firmware" line
    emit_contract_artifacts.c   — makes real files and a Bluetooth packet, which the visualiser's
                                   and the Python script's own readers then have to read
  pretend_card.h                — the pretend SD card the Cardputer card tests share
  minmea_host.c                 — builds minmea for the tests
  benchmarks/
    analyze_gsr_filtering.c      — investigative tool, not pass/fail: measures
                                   the real IIR+EMA frequency response and the
                                   boxcar mains-notch's rate sensitivity. See
                                   `research/gsr_filtering_analysis.md` (local only, not in git).
  shims/
    furi.h                      — fakes the Furi-core calls these drivers make
                                   directly: mutex + thread (real pthreads —
                                   see "Why this instead" below), stream buffer,
                                   message queue, log, tick, record registry
    furi_hal.h / furi_hal_mock.c — fakes furi_hal_serial_* (one simulated
                                   USART1) and furi_hal_i2c_* (one simulated
                                   I2C bus/ADS1115), plus both test-injection APIs
    furi_hal_subghz.h / furi_hal_subghz_mock.c — fakes the CC1101 control
                                   surface (reset/idle/sleep/flush_rx/rx/
                                   load_custom_preset/set_frequency_and_path)
                                   for test_em_scan_rf.c only — a separate,
                                   single-threaded mock, mutually exclusive
                                   with furi_hal_mock.c's own RSSI mock (used
                                   instead by test_gsr_sensor.c)
    lib/subghz/devices/cc1101_configs.h — stub preset array symbol
                                   em_scan_rf.c loads by pointer
    storage/storage.h / storage_mock.c — fakes storage_file_*/storage_dir_*
                                   with a real in-memory filesystem (paths ->
                                   byte buffers), plus test-injection APIs to
                                   pre-seed files and force open/write failures
    expansion/expansion.h       — no-op stub (gps_uart.c disables/re-enables
                                   the Expansion Service around USART1)
    input/input.h                — InputEvent stub (only needed because
                                   biomap_events.h pulls it in)
    notification/notification_messages.h — opaque NotificationApp stub
    bt/bt_service/bt.h           — fakes Bt/bt_profile_start/bt_profile_restore_default
                                   + the status-changed callback (for test_bt_stream.c)
    profiles/serial_profile.h    — fakes ble_profile_serial_tx (can fail) and the
                                   serial-profile event callback

firmware/run_tests.sh           — builds + runs all host test binaries
```

---

## How to add a shim for another driver

Same idea, whatever peripheral it is:

1. Look at exactly which SDK functions the driver calls directly (e.g.
   `gsr_sensor.c` calls `furi_hal_i2c_acquire/read_mem/write_mem/release`
   plus `FuriThread`/`FuriMutex`).
2. Declare fakes for those, with the **same names and signatures as the
   real SDK** (check `~/.ufbt/current/sdk_headers/.../api_symbols.csv` for
   exact signatures — don't guess), in the matching shim header
   (`furi_hal.h` for `furi_hal_*` calls, extend `furi.h` for core Furi
   calls). Don't invent a new interface name — the whole point is that the
   driver file needs zero changes.
3. Implement the fake in a `_mock.c`, with real behaviour where it matters
   (the existing `furi.h` shim's `FuriStreamBuffer` is a genuine ring
   buffer, not a stub, because `gps_uart.c`'s RX framing logic depends on
   real partial-read semantics) and a test-injection API for whatever the
   test needs to control (a byte arriving, a register value, ...).
4. Write `tests/test_<driver>.c` against the driver's real public API and
   add it to `run_tests.sh`.
5. If the driver owns a background thread, decide whether the behaviour
   worth testing actually lives inside that thread. For `gsr_sensor.c` it
   does (autoranging, TIA conversion, and disconnect debounce all run
   inside the worker) — `tests/shims/furi.h`'s `FuriThread`/`FuriMutex` are
   real `pthread`s for exactly this reason, and any mock state the worker
   touches concurrently with the test (see `furi_hal_i2c_mock_*` in
   `furi_hal_mock.c`) must be atomic or otherwise properly synchronized —
   this is genuine concurrency, not single-threaded convenience. Because
   `furi_delay_ms()` is a no-op in the shim, a worker loop built around it
   spins essentially unthrottled; don't synchronize a test against it with
   a guessed `sleep()` duration — poll an atomic counter the mock
   increments (`wait_for_more_reads()` in `test_gsr_sensor.c`) until the
   worker has demonstrably done enough work, with a generous timeout that
   turns "something is broken" into a clear assertion failure instead of
   an indefinite hang.

---

## Status

Approximate test counts — the exact numbers drift with each addition; run
`./run_tests.sh` for the current tally.

| File | Touches hardware | Host-tested |
|---|---|---|
| `core/biomap_pipeline.c` + `core/biomap_format.c` | No | ✅ `tests/test_firmware.c` (~35 tests) |
| `core/gps_uart.c` + `flipper/gps_uart_flipper.c` | Flipper side only (`furi_hal_serial_*`) | ✅ `tests/test_gps_uart.c` (~39 tests) |
| `core/gsr_sensor.c` + `flipper/gsr_sensor_flipper.c` | Flipper side only (`furi_hal_i2c_*`, real `FuriThread`) | ✅ `tests/test_gsr_sensor.c` (~47 tests) + a ThreadSanitizer pass |
| `core/sd_logger.c` + `flipper/sd_logger_flipper.c` | Flipper side only (`Storage`/`File`) | ✅ `tests/test_sd_logger.c` (~30 tests, includes log-file pre-allocation & CRC32 integrity trailer) + `tests/test_sd_blocks.c` (whole-block writes, as on the Cardputer) |
| `flipper/em_scan_cal.c` | No (pure calc + Storage for persist) | ✅ `tests/test_em_scan_cal.c` (~5 tests) |
| `flipper/bt_stream.c` | Yes (`Bt`/`ble_profile_serial_*`) | ✅ `tests/test_bt_stream.c` (~13 tests, BLE mock shims) |
| `flipper/em_scan_rf.c` | Yes (CC1101 SPI) | ✅ `tests/test_em_scan_rf.c` (~9 tests, dedicated `furi_hal_subghz_mock.c`) |
| `flipper/biomap_cues_flipper.c` + `flipper/sound.h` | Yes (`notification_message`, `furi_hal_speaker_*`) | ✅ `tests/test_cues.c` (4 tests over all 20 cues, `cue_mock.c` shims) |
| `core/biomap_session.c` | No (everything through `SessionPlatform`) | ✅ `tests/test_session.c` (the Flipper loop in `flipper/biomap_session_flipper.c` is not host-tested) |
| `core/biomap_screen.c` | No (everything through `ScreenDraw`) | ✅ `tests/test_session.c` (every mode's screen on a pretend screen; the Flipper's canvas calls in `flipper/biomap_screen_flipper.c` are not host-tested) |
| `cardputer/src/*.c` | No (plain C, kept apart from the Arduino code) | ✅ the Cardputer tests above; the `.cpp` files need the device, and [tools/hw_test.py](../firmware/cardputer/tools/hw_test.py) checks them there |

`test_gps_uart.c` covers every NMEA sentence type `gps_uart_parse_line()`
dispatches on (RMC, GGA, GSA — including SBAS PRN detection, GLL — valid
and void status, PUBX 00 — hAcc and the satellite count), the
RX-buffer-full reinit path, the 5 s NMEA watchdog reinit, cold start, Super-S,
standby, split-line buffering, and malformed/unrecognised input. Every sentence fixture's checksum was verified
with a throwaway `minmea_checksum()` probe before use, not hand-computed —
see the checksum bug below for why that matters.

`test_firmware.c` (extended 2026-07-24) now also covers `pipeline_update_graph`
(scroll-divider gating of the ring-buffer write, buffer wraparound, manual-zoom
timeout countdown/expiry with the peak reset that avoids a visual jump, the
`ZOOM_PEAK_FLOOR` clamp, and peak growth on a rising signal), `pipeline_unix_epoch`
(leap years, the century-non-leap-year rule, the RTC-unset sentinel, and
out-of-range month/day guards) and `pipeline_rel_seconds`.

`test_gsr_sensor.c` (added 2026-07-22, reversing the earlier decision to
skip it) covers: ADS1115 probe success/failure at `alloc()`, TIA
conversion against an independently-computed expected value, calibration
zero and gain application, PGA autoranging in both directions (5-tick
hysteresis ranging up, immediate ranging down on saturation), PGA lock
suppressing autoranging, and both disconnect paths — the `tick()`-level
20-consecutive-out-of-range debounce, and the worker-level
50-consecutive-I2C-failure trip, which are genuinely different code paths
(one runs on the main thread reading `raw`, the other runs inside the
worker reacting to transport failures) and needed separate tests. This
required the `pthread`-backed `FuriThread`/`FuriMutex` upgrade described
above — the real worker thread runs for every one of these tests, not a
stub standing in for it.

This checksum bug and this header-hygiene bug are why `test_gps_uart.c`
exists at all, not just a compiling build:

- **Bad NMEA checksum in a test fixture.** The GGA sentence
  `tests/test_firmware.c` uses for `test_nmea_parsing` had checksum `*50`;
  the real XOR is `*6C`. That test calls `minmea_parse_gga()` directly,
  bypassing the checksum check `gps_uart.c`'s real dispatch
  (`minmea_sentence_id()` → `minmea_check()`) performs — so it never
  noticed. `test_gps_uart.c` drives the real dispatch and caught it
  immediately. Both fixtures are now fixed.
- **Hidden transitive `#include`.** `gsr_sensor.c` never included
  `<furi.h>` itself — it only compiled because `gsr_sensor.h` happened to
  include it, and every `.c` file that includes the header got `furi.h`
  along for free. Removing the unused include from the header (while
  cleaning up the now-abandoned I2C HAL seam) broke the build immediately.
  Fixed by including `<furi.h>` where it's actually used.

Both were caught by actually compiling and running code, not by reviewing
a diff — the practical argument for this whole approach.

`test_sd_logger.c` (added 2026-07-24) drives the real `sd_logger.c` against
`storage_mock.c`, a genuine in-memory filesystem (paths mapped to growable
byte buffers) rather than a stub that always succeeds — `find_next_index()`'s
directory scan and the batch-write path both need real read-back behaviour
to be worth testing. Covers: auto-incrementing file index (first file, next
free index skipping gaps, wraparound past `LOGGER_MAX_INDEX` back to 001),
the distinct "directory doesn't exist yet" vs. "open fails" vs. "header
write fails" failure paths in `open_log_file()` (each must leave the logger
cleanly inactive, not half-open), `sd_logger_stop()` returning the logger to
a reusable state, the batch append/flush round trip actually landing
bytes on "disk", and `sd_logger_batch_append()`'s overflow rejection. `storage_sd_api.h`
pulling in `<furi.h>` transitively is the same "hidden transitive include"
shape as the `gsr_sensor.c` bug above; the shim's `storage/storage.h`
replicates it (`#include <furi.h>`) so `sd_logger.c` needs zero changes.

This surfaced a production bug, since fixed (2026-07-24): `sd_logger_batch_flush()`
used to zero `gsr_batch_len` right after the `storage_file_write()` call
regardless of whether the write actually succeeded, so a failed flush (e.g.
a full SD card) silently discarded the batch instead of leaving it for a
retry. It now only clears the buffer on confirmed success — see the
comment above `sd_logger_batch_flush()` in `core/sd_logger.c`.
`test_sd_logger.c`'s `test_sd_logger_batch_flush_failure_preserves_buffer_for_retry`
asserts on this directly: fail a write, append more data on top, recover,
and confirm both the pre- and post-failure rows land on disk.

That fix only matters if callers actually retry, so `biomap_session.c` was
also audited: of its five `sd_logger_batch_flush()` call sites, two
(the periodic mid-recording flush in `handle_second_boundary`, and the
emergency flush on batch overflow) already checked the return value and
react to failure by stopping the recording with a red LED + warning tone —
deliberately not retried, since the batch buffer only holds ~5 s of
headroom, so retrying instead of stopping just delays the same outcome
while risking a worse, partial-row loss once appends start overflowing.
The other three — `session_deinit`, `key_toggle_recording`'s stop path, and
the Back-key stop path in `handle_recording_key` — are all *final* flushes
on a normal, user-initiated stop, and none of them checked the result. That
meant a failed final flush was indistinguishable from a clean stop: same
"recording stopped" tone, silently short file. All three now go through a
shared `flush_before_stop()` helper that retries once (covers a transient
SD-busy blip) and, if still failing, plays `biomap_sound_warning()` instead
of the ordinary stop chirp so a failed final flush is audibly distinct
from a clean stop. At the time no host test existed for the session code
(it was Flipper-SDK-heavy), so this path was verified by a full `ufbt build`.
The session logic now lives in `core/biomap_session.c`, and
`tests/test_session.c` covers the final-flush retry and warning
(`test_stop_keys`) along with the ride-out rules (`test_sd_ride_out_and_stop`).

`test_em_scan_rf.c` (added 2026-09-16) drives the real, unmodified
`flipper/em_scan_rf.c` against a dedicated `furi_hal_subghz_mock.c` — not
`furi_hal_mock.c`'s existing (weak) `em_scan_rf_*` fakes, which exist so
`test_gsr_sensor.c` can stand in for this module rather than link it.
Covers `em_scan_rf_init()`'s reset→preset→per-band-tune sequence (including
that a few hundred Hz of simulated PLL quantization drift doesn't change
behaviour, only the log line), `em_scan_rf_deinit()`'s idle+sleep,
`em_scan_rf_dwell_band()`'s peak-hold (returns the MAX RSSI seen across
exactly `EM_SCAN_DWELL_MS` polls, not a single snapshot — the specific bug
this function's own doc comment says an earlier, naive version had), and
`em_scan_rf_fast_sweep_snapshot()`'s one-read-per-band behaviour plus its
`out_retune_peak_ms` contract (provably excludes the RSSI read itself,
since nothing in this harness advances the fake tick except that read).
The mock is single-threaded by design, unlike `gsr_sensor.c`'s worker-backed
tests — `em_scan_rf.c`'s functions are plain synchronous calls with no
thread of their own.

`flipper/sound.h` (`furi_hal_speaker_*`) is tested through the cues:
`tests/test_cues.c` checks every cue's tones (pitch, count, order relative
to the light) against the values the app used before cues existed, that
the six light-only cues never acquire the speaker, and that Sound off
silences every tone but keeps every light.
