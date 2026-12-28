# BioMapping CSV Schema

> **Canonical reference.** Update this file whenever the column list changes.
> Referenced from: `core/biomap_session.c`, `sd_logger.h`, `analyzer.mjs`, `scripts/analyze_track.py`.
>
> The live receiver's CSV export (`visualiser/src/live/live_csv.mjs`) and wire
> decoder (`visualiser/src/live/live_binary_parser.mjs`) are locked to the
> firmware save format by `visualiser/tests/app/test_firmware_csv_contract.js`,
> which reads the firmware source directly and fails on any drift — run
> `npm test` in `visualiser/` after changing the format on either side.

---

## File Naming

```
/ext/biomapping/biomap_2026-11-19_14-32-05.csv
/ext/biomapping/biomap_2026-11-19_14-32-05_2.csv  (same start second as an existing file)
```

Each file is named after the time the recording started, read from the
Flipper's clock (local time, no time zone). The order follows ISO 8601
(year, month, day, hour, minute, second), so files sort by time. "-" stands
in for ":" because ":" is not allowed in file names on the SD card. If a file
with the same name already exists, `_2`, `_3` and so on is added before `.csv`,
so an older recording is never overwritten. The same clock reading is written
to the `# RecordingStartTime` header line.

---

## Metadata Header Lines

Each CSV begins with comment lines (prefixed `#`) before the column header:

```
# RecordingStartTime:<unix_epoch_seconds>
# DeviceName:<flipper_device_name>
# Firmware:<device> <version> (<build>)
# HardwareAddress:<mac_address>
# Mode:<mode>
# Band Floors (dBm): 815:<float>,868:<float>,915:<float>
# GPSChipID:<word1 word2 word3 word4 word5>
# GSR Calibration: gain:<float>,zero_counts:<float>,r2:<float>,noise_ns:<float>,<float>,<float>,cal_time:<unix_epoch_seconds>
# GSR Bias: measured_mv:<float|none>,used_mv:<float>
```

Emitted in the order shown above (`core/biomap_session.c`,
`build_header()`). `RecordingStartTime`, `DeviceName`, `Firmware` and `Mode`
are always present; the others are conditional (see below).

`RecordingStartTime` is `0` if the Flipper RTC has never been set.

`DeviceName` is always present — the Flipper's user-visible name
(`furi_hal_version_get_name_ptr()`, Settings > System > Device Name),
for tracing which physical unit recorded a given file. Empty
(`# DeviceName:`) only if the HAL returns no name. The Cardputer always
writes `Cardputer`, the same on every unit; its `HardwareAddress` line
tells units apart.

`Firmware` names the device type, the firmware version and the exact build
it came from, e.g. `# Firmware:Cardputer 1.0.0 (396a8f1)`, so a bug found
later can be traced to the recordings it affects. Each device has its own
version number: the Flipper's is `fap_version` in `application.fam`, the
Cardputer's is `custom_firmware_version` in `cardputer/platformio.ini`.
The build is the short git commit (`build_rev.py`); `+changes` is added
when the firmware was built with edits not yet committed
(`396a8f1+changes`), and it is `unknown` when there was no git (a build
from a downloaded zip). Recordings made before the line existed have no
`Firmware` line.

`HardwareAddress` is the Cardputer's own MAC address, burned into its chip
at the factory (`esp_efuse_mac_get_default()`), upper-case hex with colons:
`DC:54:75:0C:2A:03`. It is the address the flashing tool prints as `MAC:`.
The Wi-Fi Files hotspot's name (two words, such as `scary-cozy`) is
picked from this address (`core/device_name.c`), so a recording's address
tells which Cardputer made it. The Flipper writes no `HardwareAddress` line.

`Mode` is the recording mode as the device's main menu names it:
`GPS + GSR + RF`, `GPS + GSR`, `GPS + RF` or `GSR Only`
(`biomap_mode_name()`, `core/biomap_format.c`). It says which sensors the
file holds. `GPS + RF` keeps the `gsr_raw` column but writes `0.0` in it, so
this line is how a reader tells a radio recording from a GSR recording whose
sensor wasn't found; the visualiser shows such a file as having no GSR. A
Live Stream save from the visualiser writes `# Mode:Live Stream`.
Recordings made before the line existed have no `Mode` line.

`GPSChipID` is a 5-word mnemonic phrase (e.g. `axis slang boast putt
chunk`) derived from the u-blox SAM-M10Q module's unique chip identifier,
retrieved via a binary UBX-SEC-UNIQID poll during GPS init and rendered
using the EFF short wordlist (`core/eff_short_wordlist.h`) instead of
the raw 12-hex-digit value — see `gps_uart_get_chip_id()`'s doc comment in
`core/gps_uart.h` for the exact derivation. `1296^5 == 6^20 >= 2^48`,
so this is a lossless, collision-free encoding of the full 48-bit chip
ID, not just a recognisable approximation. It only
appears when GPS is active for the session **and** the poll actually got a
valid response — best-effort (the poll gets one retry, then gives up), so
this line may be absent even in a GPS-bearing session if the module didn't
answer. Once
found, the ID is cached for the rest of the app session, so if it's present
on one recording it should be present on every recording after that until
the app is closed.

The `# Band Floors` line only appears when RF is active for the session (GPS +
GSR + RF or GPS + RF) **and** an RF calibration exists (`build_header()`,
`core/biomap_session.c`).

`GSR Calibration` records the calibration applied inside `GsrSensor` before
`gsr_raw` is ever computed (`gsr_sensor_set_calibration()`) — the only
record of what transform produced the logged values:
`gsr_raw = gain × TIA(counts − zero_counts)`. `zero_counts` is the board's
open-circuit reading (normalised ADC counts, 7.8125 µV each), measured by
the wizard's first step with nothing connected and removed before the nS
conversion; `gain` is a fit through the origin on the three resistors. It
appears only when a calibration is active — a `biomap.cal` was loaded or one
was set through the calibration wizard (`cal_active`, `biomap.c`). An
uncalibrated recording (gain 1.0, no zero removed) omits the line.

`r2` is the wizard's least-squares fit goodness (0..1) and `noise_ns` is the
per-resistor σ (nanosiemens, 470k/100k/47k order) from its pre-flight
noise/resolution check — see `CalNoiseGrade` (`biomap_format.h`) and
the `CalDwell` accumulator (`core/biomap_format.h`). These
are written as the actual measured numbers, not the Excellent/Acceptable/
Poor label the wizard screens show, so a recording's data quality is
reportable and comparable across tracks straight from the CSV. Both ride on
the same `cal_active` gate as `gain`/`zero_counts` — an uncalibrated recording has
no fit or noise data to report, so the whole line is omitted.

`GSR Bias` records the 0.5 V bias that drives the skin current, measured
when the recording started (AIN1 against ground, `gsr_sensor.h`). The skin
reading is directly proportional to this bias, and the bias follows the
3.3 V supply, so `gsr_raw` is computed with the measured value rather than
an assumed 500 mV. It is measured once, before the first row (the mean of
16 readings over about 16 ms), and the same value is used for the whole
file — never updated mid-recording, so it can't put a step in the data.
Short wobbles on the 3.3 V supply are smoothed out by C9 on the board
(over about 85 ms) before the bias is read; a supply dip that lasts longer
than that at the moment of the check would still be captured.

- `measured_mv` is what the check read, or `none` if it failed (I2C error,
  or no answer within 200 ms).
- `used_mv` is the bias applied to every row. It equals `measured_mv` when
  the reading was in range (450–550 mV). Otherwise it is the last good value
  from earlier in the session, or 500.0 if there has been none — so a
  difference between the two flags a wiring or supply problem.

The line appears in every recording with GSR (GSR-only, GPS + GSR, GPS + GSR
+ RF). The bias correction is applied before the calibration fit in
`GSR Calibration`; calibrations saved before it existed (version 4) are
rejected, and the wizard must be run again.

`cal_time` is when the calibration was saved (Unix epoch seconds, same units
as `RecordingStartTime`; `BioMapCalibration.timestamp` in `biomap_format.h`),
so an old recording can be traced back to the calibration behind it. It is
`0` if the Flipper's clock was unset when the calibration was saved.

---

## Integrity Bracket

Every recording is wrapped by two lines so the visualiser (or any external
tool) can tell a complete, unaltered file from a truncated or corrupted one
(`core/sd_logger.c`, `SD_LOGGER_INTEGRITY_LINE` / `sd_logger_write_trailer()`).

**First line of the file** — the marker, always present:

```
# Integrity: crc32 v1
```

It announces that a trailer is expected and names the algorithm/version so
the format can evolve without breaking older parsers.

**Last line of the file** — the trailer, written by `sd_logger_stop()` once
the final batch has flushed:

```
# End rows:<n> bytes:<n> crc32:<8 hex digits> [end_time:<unix_epoch_seconds>] overflows:<n> flush_fails:<n>
```

| Field | Meaning |
|---|---|
| `rows` | Number of data rows (`\n` count after the column header). Truncation check. |
| `bytes` | Byte length of the CRC-covered region: the marker line + metadata header + column header + every data row, i.e. everything from byte 0 up to (not including) this trailer line. |
| `crc32` | CRC32 (reflected, polynomial `0xEDB88320`, same as `em_scan_cal.c`) over exactly those `bytes` bytes. Lower-case, zero-padded to 8 digits. |
| `end_time` | Wall-clock time at stop, Unix epoch seconds. **Omitted entirely** (not written as `0`) when the RTC is unset — same convention as `RecordingStartTime`. Pair with `RecordingStartTime` for an authoritative recording duration. |
| `overflows` | Rows that could not be buffered during the recording (actual data loss under SD pressure). `0` for a healthy recording. |
| `flush_fails` | SD write/sync failures during the recording, even if a later retry recovered. `> 0` flags a file that hit SD pressure. |

Verification on import:

- **No marker, no trailer** — a pre-integrity file (or one written by other
  tooling). Nothing to check.
- **Marker present, no trailer** — the recording never stopped cleanly (flat
  battery, crash, card pulled mid-write). The rows that are present are
  still usable; the tail may be missing.
- **Cut off with the reserved space still attached** — the logger reserves
  8 MB when a recording starts and gives back the unused part when it stops.
  A recording that never stopped keeps it, and the card doesn't wipe it, so
  zeros or rows of old, deleted recordings can follow the last row. Such a
  file ends in a zero byte, the one written to reserve the space (unless the
  card was too full to reserve all of it).
  The visualiser then reads only up to the first line that isn't a row of
  this recording: the wrong number of columns, a time that goes back, or one
  that jumps ahead by more than 1 s. It also drops the row before, which can
  be half old, unless zeros follow it. This can't catch old rows whose times
  happen to carry straight on. That can happen when both recordings are
  `GSR Only`, because their rows are nearly the same length, and it is rare
  with GPS. The Python scripts in `scripts/` don't check for old rows at all.
- **Trailer present, `crc32` / `rows` / `bytes` disagree with the data** —
  the file was truncated or altered after the Flipper wrote it.
- **Trailer present and everything matches** — complete and unmodified since
  the Flipper wrote it. (This is corruption detection, not tamper
  protection: a plain CRC can be recomputed by whoever edited the file.)

The CRC region is byte-exact: the trailer line is always preceded by a
`\n` that terminates the last data row (`sd_logger_stop()` inserts one if a
partial row somehow reached the file), so a consumer can split on the last
`\n# End ` and CRC everything before that `\n` inclusive.

---

## Debug Field Toggle

CSV debug columns are controlled by **Options > Debug Fields** on the device
(saved in the settings file with the other options) — **off by default**.
Both column sets (`BIOMAP_CSV_COLS_*_PROD` / `_DEBUG` in `biomap_config.h`)
are always compiled in, so switching needs no rebuild. It is read once at
`session_core_init()`, so a change takes effect from the *next* recording,
not one already in progress.

- Off (default): core schemas only.
- On: appends diagnostic columns to GPS+GSR, GPS+GSR+RF, and GSR-only rows.

Core production schemas:

- GPS+GSR: 11 columns (`timestamp`..`hacc_m`)
- GPS+GSR+RF: 14 columns (`timestamp`..`hacc_m` + `rssi_815/868/915`)
- GSR-only: 2 columns (`timestamp`,`gsr_raw`)

The Cardputer adds six motion columns to each of these, after the mode's own
columns and before any debug columns (see [Motion Columns](#motion-columns-cardputer)).

Debug-only appended columns when enabled:

- `tick_dt_ms`, `gps_rx_drops`, `nmea_fail`, `gps_reinit_count` (GPS-bearing modes only), `gsr_hz`
- `i2c_peak_ms`, `rf_rssi_peak_ms`, `rf_retune_peak_ms`
- `flush_peak_ms`, `log_fill_bytes`, `log_fill_peak_bytes`, `log_overflow_count`, `log_flush_fail_count`
- `pga_change_count`, `i2c_consec_fail` (all GSR-bearing modes, including GSR-only)
- `prealloc_ms` (all three variants) — one-shot SD log-file pre-allocation duration at recording start, session-constant rather than a lifetime-max like the columns above
- `gsr_spread_ns` (all three variants, last column) — how far the readings inside the row's 100 ms GSR window spread out

### Debug Column Definitions

| Column | Type | Unit | Description |
|---|---|---|---|
| `tick_dt_ms` | uint32 | ms | Measured wall-clock time between consecutive main loop Tick events (ideal = 100 ms at 10 Hz). |
| `gps_rx_drops` | uint32 | bytes | Cumulative UART bytes dropped due to RX stream buffer capacity exhaustion. |
| `nmea_fail` | uint32 | count | Cumulative NMEA sentences that failed checksum verification or parsing. |
| `gps_reinit_count` | uint32 | count | Cumulative count of full GPS module re-initialization/recovery cycles. |
| `gsr_hz` | float | Hz | Rolling measured sample rate of the background GSR I2C worker thread (~400–500 Hz). |
| `i2c_peak_ms` | uint32 | ms | Worst single I2C transaction duration (read or PGA change) recorded this session. |
| `rf_rssi_peak_ms` | uint32 | ms | Worst single SubGHz RSSI read SPI transaction duration recorded this session. |
| `rf_retune_peak_ms` | uint32 | ms | Worst single SubGHz band-retune SPI transaction duration recorded this session. |
| `flush_peak_ms` | uint32 | ms | Worst single SD batch flush (write + sync) duration recorded this session. |
| `log_fill_bytes` | uint32 | bytes | Current SD logger batch buffer occupancy in memory. |
| `log_fill_peak_bytes` | uint32 | bytes | Peak high-water mark of SD logger batch buffer memory usage this session. |
| `log_overflow_count` | uint32 | rows | Cumulative data rows dropped due to batch buffer overflow during SD stalls. |
| `log_flush_fail_count` | uint32 | count | Cumulative count of failed SD write/sync flush attempts (batch retained for retry). |
| `pga_change_count` | uint32 | count | ADC programmable gain amplifier (PGA) auto-ranging range switches in the most recent ~1 s window (`gsr_sensor_get_pga_change_count()`). Not cumulative: a single switch shows as `1` for about ten rows, starting up to 1 s after it happened. |
| `i2c_consec_fail` | uint32 | count | Current run length of consecutive I2C read failures (0 = healthy; 50 = disconnect trip). |
| `prealloc_ms` | uint32 | ms | Duration of one-shot SD log file pre-allocation seek/extend at recording start. |
| `gsr_spread_ns` | float | nS | Standard deviation of the ADC readings inside this row's 100 ms window (the ones averaged into `gsr_raw`), converted to nS at the row's reading (`gsr_sensor_get_window_spread_ns()`). Mains hum that the average cancels still shows here: hum of RMS *h* in the readings gives a spread of about *h*. A burst of odd readings inside one window shows as one row with a much larger spread. The ADC's own noise sets the floor. |

---

## Column Definitions

| # | Column | Type | Unit | Sentinel / Notes |
|---|---|---|---|---|
| 1 | `timestamp` | float | seconds (relative) | Seconds since recording start. Resolution = 0.1 s (TICK_HZ = 10). |
| 2 | `lat` | float | decimal degrees | **Empty string** unless a new GPS fix has arrived since the last row that had one (see [GPS Column Sentinel Behaviour](#gps-column-sentinel-behaviour)). Only satellite fixes count: the receiver's own estimates after losing the satellites (GGA quality 6 / RMC mode `E`) are left empty. |
| 3 | `lon` | float | decimal degrees | **Empty string** whenever `lat` is. |
| 4 | `hdop` | float | dimensionless | `99.9` = no fix or no GSA sentence yet. |
| 5 | `pdop` | float | dimensionless | `99.9` = no GSA sentence received. Chip-computed across all constellations. |
| 6 | `sats` | int | count | Satellites used in the position fix, all constellations (PUBX 00 `numSvs`; not capped at 12 like GGA). `0` = none used. |
| 7 | `fix_type` | int | enum | `1` = no fix, `2` = 2D fix, `3` = 3D fix (from GSA sentence). |
| 8 | `speed_kts` | float | knots | Doppler-derived speed from RMC. More accurate than position-derived. **Empty string** if unavailable. Logged even when `course_deg` is empty. |
| 9 | `course_deg` | float | degrees (true north) | True course over ground from RMC. **Empty string** if unavailable — including when nearly still, where the receiver stops reporting course but still reports speed. |
| 10 | `gsr_raw` | float | nanosiemens (nS) | Skin conductance: the average of every ADC reading in the 100 ms before the row (about 50 on the Flipper, 100 on the Cardputer), with the measured bias (`# GSR Bias`) and any calibration (`# GSR Calibration`) applied. "Raw" means not smoothed or filtered. `0.0` on every row in `GPS + RF` mode (see `# Mode`), and while the GSR sensor can't be reached. |
| 11 | `hacc_m` | float | meters | Horizontal accuracy from `$PUBX,00` Field 9. **Empty string** whenever `lat` is. `99.9` = no `$PUBX,00`. M10Q-only. |
| 12 | `rssi_815` | float | dBm | SubGHz 815 MHz instantaneous RSSI peak for most recent dwell on band. |
| 13 | `rssi_868` | float | dBm | SubGHz 868 MHz instantaneous RSSI peak for most recent dwell on band. |
| 14 | `rssi_915` | float | dBm | SubGHz 915 MHz instantaneous RSSI peak for most recent dwell on band. |

---

## Motion Columns (Cardputer)

The Cardputer has a motion sensor built in (a BMI270). Its recordings have
six more columns, in every mode including GSR Only. They come after the
mode's own columns (after `hacc_m`, or after `rssi_915` in `GPS + GSR + RF`)
and before any debug columns (`BIOMAP_CSV_COLS_MOTION`,
`core/biomap_config.h`). The Flipper has no motion sensor and writes none of
them.

| Column | Type | Unit | Notes |
|---|---|---|---|
| `ax_mg` | int | mg (1000 = gravity) | Average pull along the sensor's x. |
| `ay_mg` | int | mg | Average pull along the sensor's y. |
| `az_mg` | int | mg | Average pull along the sensor's z. +z points out of the screen, so this reads about +1000 lying face up and −1000 face down. |
| `gx_dps` | float | degrees a second | Average turning around the sensor's x, to 0.01, with the sensor's own correction applied (below). |
| `gy_dps` | float | degrees a second | Average turning around the sensor's y, to 0.01. |
| `gz_dps` | float | degrees a second | Average turning around the sensor's z, to 0.01. |

- **Each value is the average of every reading since the row before**, not
  of "the last 100 ms". The sensor reads 200 times a second, so a row
  usually averages 20 readings, and nothing between two rows is left out.
- **After a hold-up, each caught-up row still gets its own share.** The
  Cardputer writes the rows it missed straight away
  (`cardputer/src/tick_schedule.h`), and the readings the sensor kept
  during the hold-up are split evenly between them, so each row covers
  about its own 100 ms.
- **Empty when readings were lost.** The sensor keeps about 0.85 s (2 KB)
  of readings itself. If the main loop is held up for longer, those are
  thrown away and the sensor starts again, so the caught-up rows have
  empty motion columns. Treat them as missing: nothing is known about that
  time.
- **No columns at all if the sensor isn't working.** If it isn't found at
  start-up, the header doesn't list the six names and the rows don't have
  them. The USB log says why (`[Motion] warning: …`).
- **The sensor's own factory values.** It is read directly, not through
  M5Unified, which shifts every reading by one taken at start-up
  ([motion_sensing.md](motion_sensing.md), "What the main firmware should
  save"). The pull reads a few percent high: 1,027 mg for gravity on the
  29 Nov test walk.
- **`gx_dps` has one correction.** A little of the turning around z shows
  up in the sensor's x reading. Each sensor stores how much, and Bosch asks
  for that share of z to be taken off x (BMI270 datasheet §4.6.10, in
  `docs/datasheets/`). The firmware reads the share at start-up, prints it
  in the USB log (`… gyro x correction <n>/512 of z`), and takes it off
  every row's `gx_dps`. `gy_dps` and `gz_dps` need none.
- **Which way x and y point on the case is still to be measured**
  ([motion_sensing.md](motion_sensing.md), "Still open").
- The visualiser uses them for turning and stops in the GPS filter, for
  walking speed across GPS gaps
  ([gps_filtering_pipeline.md](gps_filtering_pipeline.md) §3.2), for
  the step count, to look for the pulse only while the device is still, for
  the Motion graph view, and to help mark movement jolts under the GSR
  graph.

---

## Live Stream BLE Binary Packet Format

In **Live Stream** mode (`BioMapModeLiveStream`), data is streamed in real time over Bluetooth Low Energy using Flipper's stock serial profile rather than logged to SD. Packets are 49 bytes, little-endian, sent every ~300 ms (`BT_STREAM_INTERVAL_MS`).

| Offset | Size (Bytes) | Field | Type | Unit / Description |
|---|---|---|---|---|
| 0 | 2 | `magic` | `uint8[2]` | Synchronization bytes: `0x42 0x4E` ("BN"). |
| 2 | 4 | `timestamp_ms` | `uint32` | Milliseconds since stream start. |
| 6 | 8 | `lat` | `double` | Latitude in decimal degrees (IEEE 754 float64). |
| 14 | 8 | `lon` | `double` | Longitude in decimal degrees (IEEE 754 float64). |
| 22 | 4 | `gsr_raw` | `float` | Conductance in nanosiemens (nS) (IEEE 754 float32). |
| 26 | 4 | `hdop` | `float` | Horizontal Dilution of Precision (`99.9` = unknown). |
| 30 | 4 | `pdop` | `float` | Positional Dilution of Precision (`99.9` = unknown). |
| 34 | 4 | `speed_kts` | `float` | Speed over ground in knots. NaN when unknown. |
| 38 | 4 | `course_deg` | `float` | Course over ground in degrees true. NaN when unknown, as when nearly still (the CSV leaves the cell empty). |
| 42 | 1 | `sats` | `uint8` | Satellites used in the position fix (PUBX 00 `numSvs`), as the CSV `sats` column. |
| 43 | 1 | `fix_type` | `uint8` | GPS fix type: `1` = None, `2` = 2D, `3` = 3D. |
| 44 | 1 | `valid` | `uint8` | `1` = GPS fix valid, `0` = no fix. There is no GSR validity flag: `gsr_raw` is sent as read (`0.0` when the ADC is unreachable, the open-circuit floor when the cuffs are off). |
| 45 | 4 | `hacc_m` | `float` | u-blox horizontal accuracy in metres (`99.9` = unknown), exported as the CSV `hacc_m` column. |

Parsed client-side by `visualiser/src/live/live_binary_parser.mjs` (`GSRLiveBinaryParser`). The live viewer (`visualiser/live.html`) exports recorded live sessions into canonical CSV matching the 11-column GPS+GSR format above, with `# Mode:Live Stream` after `# DeviceName`.

---

## GPS Column Sentinel Behaviour

`lat` and `lon` are **empty strings** (not `0.0`) on every row without a new fix. The GPS module works out 4 fixes a second and rows come 10 a second, so a row has GPS only when a fix has arrived since the last row that had one: on a good walk, about 4 rows in 10. Those rows, and every row while there is no fix at all, leave all the GPS cells empty (`lat` to `course_deg`, and `hacc_m`). So an empty `lat` doesn't by itself mean the fix was lost; a lost fix shows as a longer run of rows without one. When parsing, check `row.get('lat', '').strip()` to find the rows with a fix.

---

## HDOP Gate Design

The firmware applies **no** record-time HDOP threshold — every fix the receiver reports is logged, so urban-canyon data is never permanently discarded. HDOP filtering happens only downstream, in the visualiser:

| Context | Value | Location | Purpose |
|---|---|---|---|
| JS visualiser default | `3.0` | `constants.mjs GPS_DEFAULT.maxHdop` | Post-processing quality filter, user-adjustable, non-destructive |

---

## GSR Validity Range

| Condition | Range | Interpretation |
|---|---|---|
| Normal | 1 000 – 20 000 nS | Typical resting range (1–20 µS) |
| Open circuit | < 100 nS | Electrodes not attached (`GSR_VALID_MIN_NS`) |
| Short circuit | > 75 000 nS | Electrodes touching each other, or a wiring fault (`GSR_VALID_MAX_NS`). The circuit itself can read up to about 34 000 000 nS (a dead short through the two 4.7 kΩ safety resistors). |

Defined in `core/gsr_sensor.h` as `GSR_VALID_MIN_NS` and `GSR_VALID_MAX_NS`. The visualiser warns about readings above the same limit (`GSR_CONST.GSR_VALID_MAX_US`, checked against the firmware by `test_firmware_csv_contract.js`), and reports a file whose every reading is `0.0` as having no GSR.

---

## Resistor Test Files (Cardputer)

`gsr_test_<own name>_NNNN.csv`, from `Options > GSR Calibration > Resistor Test`, isn't a recording: it holds one row for each known resistor, after a row with only the leads (no resistor) (`firmware/cardputer/src/resistor_test.c`). `scripts/make_error_svg.py` draws the error graph from it. The visualiser doesn't open it, and says why.

The header lines `DeviceName`, `HardwareAddress`, `Firmware`, `GPSChipID` and `GSR Calibration` are the same as a recording's. Every line is always there: what isn't known is written as `unknown`, and no calibration as `none`. The others:

| Line | Meaning |
|---|---|
| `# GSR Resistor Test:v2` | What the file is. Always the first line. `v1` files have no `leads` row, and 20 resistors with partly other values (22k, 33k, 47k and so on) |
| `# TestStarted:` | Local date and time, `2026-12-17 14:32:05` |
| `# OwnName:` | This Cardputer's name, such as `scary-cozy` |
| `# Processor:` | The chip, its version and its flash memory size |
| `# GSR Sensor:` | The chip, how many times a second it was read, and the percentage of reads that worked, in the last second of the test |
| `# Battery at start:` | On battery, charging and so on, its level, and whether a computer was connected over USB |
| `# Measured:24 of 24` | How many rows follow: fewer in the file means it was cut short |

| Column | Unit | Meaning |
|---|---|---|
| `resistor`, `ohms` | Ω | The resistor the screen asked for. `leads` is the leads with no resistor, and its `ohms` is empty |
| `expected_ns` | nS | 1 000 000 000 / `ohms`; 0 with no resistor |
| `reading_ns` | nS | Mean of 100 readings over 10 s, with the calibration in use. With no resistor it can be below 0, which a recording never is |
| `error_ns`, `error_pct` | nS, % | `reading_ns` − `expected_ns`. Negative means it reads low. `error_pct` is empty with no resistor |
| `noise_ns` | nS | Standard deviation of the 100 readings |
| `counts` | count | The sensor's mean count before the zero and gain are applied, so a different calibration can be tried on the same test later |
| `bias_mv` | mV | The 0.5 V bias, measured just before this resistor and used for it (unless it was out of range: then the last good one is used, and the row says `sensor fault`). Empty if it couldn't be read |
| `pga` | — | The sensor's range, 0–5 |
| `at_s` | s | When the measurement finished, counted from the start of the test |
| `note` | — | Empty, or why the reading was doubted but kept: `far out` (over 10 %, or 20 nS with no resistor), `unsteady` or `sensor fault` |

---

## Schema Version History

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-06 | Initial: `timestamp, lat, lon, alt, sats, fix, gsr_raw` (7 columns) |
| 1.1 | 2026-07 | Added `hdop, pdop, speed_kts, course_deg`; renamed `fix`→`fix_type`; removed `alt`; total 10 columns |
| 1.2 | 2026-07 | Added `hacc_m` (M10Q-only physical accuracy in meters, `$PUBX,00`); total 11 columns |
| 1.3 | 2026-07 | Added SubGHz RF columns (`rssi_815/868/915` & `rssi_peak_815/868/915`) for `GPS+GSR+RF` mode; total 17 columns |
| 1.4 | 2026-07 | Removed `rssi_peak_815/868/915` (decaying peak-hold) — redundant with raw RSSI for offline analysis; total 14 columns |
| 1.5 | 2026-08-05 | Debug-field review: added `gps_reinit_count` (GPS-bearing debug modes) and `pga_change_count`/`i2c_consec_fail` (all GSR-bearing debug modes) — promoted from serial-only/Diagnostics-screen-only readings that never reached the CSV. No production (non-debug) column changes. |
| 1.6 | 2026-08-05 | `BIOMAP_DEBUG_FIELDS` compile-time switch replaced with a persisted runtime Options-menu toggle (`BioMapApp::debug_fields_enabled`, Options > Debug Fields), off by default. No column-list changes — same debug columns as 1.5, just switchable per-session without a rebuild. |
| 1.7 | 2026-08-05 | Added `prealloc_ms` (all three debug variants) alongside `BIOMAP_SD_PREALLOC`. Also: corrected metadata header format to `# RecordingStartTime:` + conditional `# Band Floors` line. |
| 1.8 | 2026-08-28 | Doc sync, no column changes: documented the `# GSR Calibration: gain:…,offset:…` metadata line (emitted since custom GSR calibration shipped) and corrected the metadata-header order to match `biomap_session.c`. Post-processing enrichment columns (`osm_*`, snapped GPS) are appended by the visualiser, not the firmware writer. |
| 1.9 | 2026-08-30 | Added the **Integrity Bracket** (see section above): a `# Integrity: crc32 v1` marker as the first line of every file and a `# End rows:… bytes:… crc32:… [end_time:…] overflows:… flush_fails:…` trailer written on clean stop. No data-column changes. The visualiser verifies it on import and shows a per-track status tick. |
| 1.10 | 2026-09-16 | The calibration wizard's 3-step resistor ladder now doubles as a pre-flight noise/resolution check (per-resistor σ via a Welford accumulator over a 20 s dwell, gated against `CAL_NOISE_ACCEPTABLE_NS`); `# GSR Calibration` gained `r2:<float>,noise_ns:<float>,<float>,<float>` so a recording's fit goodness and noise floor are real reportable numbers, not just the wizard's Excellent/Acceptable/Poor label. No data-column changes. |
| 1.11 | 2026-09-26 | `# GSR Calibration` gained `cal_time:<unix_epoch_seconds>` (when the calibration was saved; `0` if the RTC was unset) for traceability. No data-column changes. |
| 1.12 | 2026-11-17 | Added `# GSR Bias: measured_mv:…,used_mv:…`: the 0.5 V bias measured at recording start and applied to `gsr_raw` for the whole file. GSR calibration file version 4 → 5 (old fits rejected). No data-column changes. |
| 1.13 | 2026-11-18 | `# GSR Calibration` now carries `zero_counts` (open-circuit zero, removed before the nS conversion) in place of `offset` (nS); the fit is gain-only. GSR calibration file version 5 → 6 (old fits rejected). No data-column changes. |
| 1.14 | 2026-11-21 | Added `gsr_spread_ns` as the last debug column in all three debug variants. No production (non-debug) column changes. |
| 1.15 | 2026-11-23 | Added `# Firmware:<device> <version> (<build>)` after `# DeviceName` on both devices, and `# HardwareAddress:<mac>` after it on the Cardputer. Flipper and Cardputer firmware versions start at 1.0.0. No data-column changes. |
| 1.16 | 2026-11-23 | Added `# Mode:<mode>` after the device lines (the menu's name for the mode), so a `GPS + RF` file can't be mistaken for a GSR recording with a missing sensor. Live Stream packets now send an unknown `speed_kts` / `course_deg` as NaN instead of 0, and a Live Stream save leaves those cells empty. No data-column changes. |
| 1.17 | 2026-12-06 | Cardputer only: six motion columns (`ax_mg, ay_mg, az_mg, gx_dps, gy_dps, gz_dps`) after the mode's own columns and before the debug columns, in every recording mode (see [Motion Columns](#motion-columns-cardputer)). The Flipper's columns don't change. |
| 1.18 | 2026-12-07 | GPS at 4 fixes a second instead of 10. A row has GPS cells only when a new fix has arrived since the last row that had one; the rows between leave them empty, as rows without a fix always have (see [GPS Column Sentinel Behaviour](#gps-column-sentinel-behaviour)). Cardputer: after a hold-up, the motion readings are split between the caught-up rows; only rows whose readings were lost have empty motion columns. No column changes. |
| 1.19 | 2026-12-07 | Cardputer: `gx_dps` now has the motion sensor's own correction for turning around z that shows up in x (see [Motion Columns](#motion-columns-cardputer)). No column changes. |

---

## `hacc_m`: Direct Spatial Error in Meters

`hacc_m` lets downstream Kalman filters substitute unitless $\text{DOP}^2$ measurement noise scaling with exact physical measurement covariance ($R = \text{hacc\_m}^2$), improving track smoothing in urban multipath environments where HDOP/PDOP stay low but true position error spikes. See [`gps_filtering_pipeline.md`](gps_filtering_pipeline.md) §5 for the Kalman-side implementation. Since it's M10Q-only, downstream consumers must fall back to DOP²-scaling when `hacc_m` is empty or `99.9`.
