# Cardputer Firmware: Partial & Full ESP-IDF Port Plan

This document lays out a two-stage plan for moving the Cardputer firmware (`firmware/cardputer` and `firmware/cardputer_audio`) from standard Arduino-ESP32 toward native **ESP-IDF**:

- **Stage 1 (Partial port — Hybrid ESP-IDF + Arduino):** Keep the M5Stack screen, keyboard, and sensor libraries working while unlocking ESP-IDF's configuration menu (`menuconfig`) for power saving, lighter Bluetooth (NimBLE), and RAM tuning.
- **Stage 2 (Complete port — Pure ESP-IDF):** Replace the remaining Arduino and M5 wrappers module by module, only if Stage 1 still leaves a hard limit we need to break through.

---

## Why consider this (and what it won't change)

First, an important reality check: **Arduino on the ESP32-S3 is already compiled native C/C++ running on top of ESP-IDF and FreeRTOS.** Our own code compiles with the same compiler and runs at the same 240 MHz CPU speed. Porting away from Arduino will **not** make GSR filtering, audio limiting, or math noticeably faster.

What ESP-IDF *does* unlock:

| Area | What we gain |
|---|---|
| **Battery life** | Standard Arduino builds ship with Espressif's power manager turned off. ESP-IDF enables **automatic CPU speed scaling** (240 MHz → 80 MHz when idle) and **automatic light sleep** between sensor ticks — the biggest non-RAM win for multi-hour walks. |
| **Free RAM** | Fine-grained control over Wi-Fi/TCP buffers, task stack sizes, and disabling unused subsystems (e.g. Bluetooth Classic). Crucial if we add a **64 KB 2-second audio pre-roll ring buffer** alongside GSR, GPS, and Bluetooth. |
| **Lighter Bluetooth** | Switching from Arduino's heavy Bluedroid BLE stack (~70–100 KB RAM) to **NimBLE** cuts BLE RAM usage roughly in half. |
| **Direct audio control** | Talking directly to ESP-IDF's I2S driver and the ES8311 sound chip opens up **24-bit audio** (huge dynamic range, far less sensitive to gain mistakes) and tighter DMA buffer control. *(Note: the mic and speaker still share hardware and cannot run at the exact same time.)* |
| **Diagnostics & stability** | Built-in crash core dumps to flash, heap corruption checks, and cleaner control over interrupt priorities. |

### Good news about our codebase
Most of BioMapping's real logic is **already plain C** with zero Arduino dependency:
- `firmware/core/*.c` (GSR pipeline, calibration, CSV formatting, GPS/NMEA, session logic, screen layout)
- `firmware/cardputer/src/*.c` (`clock_local.c`, `clock_rule.c`, `gsr_audio.c`, `hold_to_stop.c`, `splash_anim.c`, `tick_schedule.c`, `wake_watch.c`, `wifi_files_rules.c`, `write_queue.c`, `zip_stream.c`)
- `firmware/cardputer_audio/src/*.c` (`audio_limiter.c`, `flip_recorder.c`, `wav_header.c`)

Only the thin hardware glue files (`*_cardputer.cpp`) touch Arduino or M5 libraries.

---

## Stage 1: Partial Port (Hybrid ESP-IDF + Arduino)

**Goal:** Get ~80% of the benefits (battery life, NimBLE RAM savings, `menuconfig` tuning) with ~20% of the effort, without rewriting the screen, keyboard, or Wi-Fi file server.

PlatformIO supports `framework = espidf, arduino`, where ESP-IDF is the main build system and `arduino-esp32` (plus `M5Cardputer`, `M5Unified`, and `M5GFX`) runs as a component inside it.

### Step 1.1 — Add a parallel hybrid build environment
- Keep the current working Arduino build untouched until the hybrid build is proven on hardware.
- Add a second PlatformIO environment (e.g. `[env:cardputer_idf]`) using `framework = espidf, arduino` with compatible ESP-IDF 5.x and `arduino-esp32` 3.x versions.
- Add `sdkconfig.defaults` matching current partition table, USB CDC serial (`ARDUINO_USB_CDC_ON_BOOT=1`), and flash size (8 MB).
- **Check:** Firmware builds cleanly, flashes over USB, and passes a smoke test of all modes (`GPS + GSR`, `GSR Only`, `Live Stream`, `Wi-Fi Files`, `GSR Audio`, `Options`).

### Step 1.2 — Turn on power management and measure battery gain
- Enable `CONFIG_PM_ENABLE=y` and FreeRTOS tickless idle (`CONFIG_FREERTOS_USE_TICKLESS_IDLE=y`) in `sdkconfig.defaults`.
- Configure dynamic frequency scaling (max 240 MHz, min 80 MHz) and automatic light sleep when peripheral locks allow it.
- Verify that GSR sampling cadence, GPS UART reception, and SD card writes stay rock-solid (take a brief PM lock around SPI/SD bursts or audio DMA if needed).
- **Check:** Measure current draw (mA) during a 15-minute `GPS + GSR` walk vs. the current Arduino build, and verify zero missed GSR ticks or GPS sentences.

### Step 1.3 — Switch Bluetooth Live Stream to NimBLE
- Disable Bluedroid and enable **NimBLE** (`CONFIG_BT_NIMBLE_ENABLED=y`) in `sdkconfig.defaults`.
- Update `firmware/cardputer/src/bt_cardputer.cpp` to use NimBLE (either ESP-IDF NimBLE directly or `NimBLE-Arduino`), keeping the exact same BLE service/characteristic UUIDs and packet framing so the web visualiser needs zero changes.
- **Check:** Measure free heap with `Live Stream` running (expect ~40–60 KB more free RAM), and verify `test_bt_stream` plus a live browser connection.

### Step 1.4 — Tune RAM and integrate audio pre-roll (optional)
- Trim unused Wi-Fi/LwIP buffer counts in `sdkconfig.defaults` (Wi-Fi Files only serves one browser at a time).
- Verify that `GPS + GSR + 64 KB 2-second audio ring buffer` (and optionally `Live Stream` via NimBLE) fits with comfortable heap margin (>50 KB free).

### Decision gate after Stage 1
**Stop here if** battery life is noticeably better, free RAM comfortably fits the 2-second audio ring buffer (and any compression/DSP you want), and builds are stable. Only move to Stage 2 if you hit a hard limit that the Arduino component still causes (such as version-pinning friction, cold-boot speed, or needing the last ~20–40 KB of RAM).

### Known pitfalls of the hybrid approach (from real-world ESP32-S3 / M5Stack reports)
Developers using `framework = espidf, arduino` with ESP32-S3 and M5Unified regularly run into a few specific headaches:
- **Brittle PlatformIO build glue:** Combining both frameworks in PlatformIO often triggers missing-header errors, CMake component-manager conflicts between `arduino-esp32`, `M5GFX`, and `M5Unified`, or `sdkconfig` settings getting overwritten on rebuild. Many developers end up using native `idf.py` (or dropping `arduino-esp32` / `M5Unified` into a local `components/` folder) instead of PlatformIO's `espidf, arduino` shorthand.
- **Much slower builds:** Because ESP-IDF and Arduino compile from source instead of pre-built archives, clean builds take minutes rather than ~10 seconds.
- **Boot crashes & USB serial quirks:** ESP-IDF's default main-task stack (3.5 KB) is too small for `M5Unified`/`M5GFX` (needs 8–16 KB), `app_main()` / `initArduino()` must be wired cleanly, and ESP32-S3 native USB-CDC console flags can conflict with `sdkconfig` defaults.
- **I2C bus collisions:** Mixing native ESP-IDF I2C drivers with Arduino `Wire` / `M5Unified` on the same pins causes silent failures or crashes — one side must own each bus.
- **Tip before even trying hybrid:** If **Bluetooth RAM** is the main bottleneck, `NimBLE-Arduino` can be added directly to the *existing* Arduino build (via `lib_deps`) to save ~50–80 KB of RAM with none of the hybrid build pain. The hybrid build is mainly needed if you specifically want **ESP-IDF power management (light sleep / CPU frequency scaling)** or custom `sdkconfig` tuning.

---

## Stage 2: Complete Port (Pure Native ESP-IDF)

**Goal:** Remove `arduino-esp32`, `M5Cardputer`, and `M5Unified` completely so the firmware has zero Arduino dependency, minimal RAM/flash footprint, and full control over every hardware bus.

The safest way to do Stage 2 is **incrementally inside the Stage 1 hybrid project** — replacing one hardware wrapper at a time while the firmware keeps working at every commit, then dropping the `arduino` component at the end.

### Module-by-module replacement map

| Current file | Arduino / M5 dependency | Pure ESP-IDF replacement | Effort |
|---|---|---|---|
| `firmware/core/*.c` + all `*.c` helpers | None | Keep as-is | None |
| `settings_cardputer.cpp` | `Preferences` | `nvs_flash` / `nvs_open` | Low |
| `gps_cardputer.cpp` | `HardwareSerial` | `driver/uart.h` | Low |
| `gsr_cardputer.cpp` | `Wire` (I2C) | `driver/i2c_master.h` | Low |
| `sd_cardputer.cpp` | `SD` / `SPI` | `esp_vfs_fat_sdspi_mount` (already uses POSIX `open`/`write`/`fsync`) | Low |
| `bt_cardputer.cpp` | `BLE` | Already on NimBLE from Stage 1 | None |
| `wifi_files_cardputer.cpp` | `WiFi`, `WebServer`, `DNSServer` | `esp_wifi` + `esp_http_server` + tiny UDP DNS responder for captive portal | Medium |
| `gsr_audio_cardputer.cpp`, `cues_cardputer.cpp`, audio mic | `M5Cardputer.Speaker` / `Mic` | `driver/i2s_std.h` + direct ES8311 I2C init (keep pin 46 input fix; enables 24-bit capture) | Medium |
| `keys.cpp`, `clock_cardputer.cpp`, IMU | `M5Cardputer.Keyboard`, `M5.Imu`, `M5.Power` | Small direct I2C drivers for TCA8418 keyboard (keep interrupt-unstick logic), BMI270 accelerometer, and battery ADC | Medium |
| `screen_cardputer.cpp`, `menu_cardputer.cpp`, `splash_cardputer.cpp` | `M5GFX` / `M5Cardputer.Display` | **Recommended:** Keep **LovyanGFX** in native ESP-IDF mode (it supports pure ESP-IDF with no Arduino) so existing drawing, fonts, and sprites stay intact. *(Alternative: rewrite UI on `esp_lcd` + LVGL — much higher effort.)* | Low (LovyanGFX) / High (LVGL) |

### Phased migration order
1. **Low-risk bus swaps:** Port `settings` (NVS), `gps` (UART), `gsr` (I2C), and `sd` (VFS FAT over SDSPI) one PR at a time.
2. **Wi-Fi Files:** Port `wifi_files_cardputer.cpp` to `esp_wifi` + `esp_http_server` + minimal DNS captive-portal task.
3. **Audio & I2S:** Replace `M5Cardputer.Mic` / `Speaker` with a shared ES8311 + `i2s_std` driver (unlocking 24-bit mic capture if desired).
4. **Input & sensors:** Replace `M5Cardputer.Keyboard`, `M5.Imu`, and battery reading with small direct I2C/ADC drivers.
5. **Display & cutover:** Switch `M5GFX` to standalone `LovyanGFX` (ESP-IDF component), switch `platformio.ini` from `framework = espidf, arduino` to `framework = espidf`, and remove `arduino-esp32`, `M5Cardputer`, and `M5Unified`.
6. **Full verification:** Run `firmware/run_tests.sh` plus a full on-device check of GSR calibration accuracy, GPS fix, SD write peak latency, audio recording quality, Wi-Fi Files download, BLE Live Stream, and walk battery life.

---

## Summary comparison

| | Current (Arduino) | Stage 1 (Hybrid) | Stage 2 (Pure ESP-IDF) |
|---|---|---|---|
| **Engineering effort** | Done | Small–Medium (days) | Large (weeks) |
| **RAM freed** | Baseline (~180–220 KB free) | +40–80 KB (NimBLE + tuning) | +60–110 KB total |
| **Battery saving (light sleep / DFS)** | No | **Yes** | **Yes** |
| **24-bit I2S mic option** | No (via M5Unified) | Optional (direct I2S) | **Yes** |
| **Keeps M5 screen/keyboard code** | Yes | **Yes** | LovyanGFX only; rest rewritten |
| **Risk of hardware regressions** | None | Low | Medium–High (must re-verify every peripheral) |
