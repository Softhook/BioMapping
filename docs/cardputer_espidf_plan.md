# Cardputer Firmware: Native Migration & ESP-IDF Analysis

This document evaluates moving parts or all of the Cardputer firmware (`firmware/cardputer` and `firmware/cardputer_audio`) from Arduino-ESP32 / M5Stack wrappers toward native ESP-IDF code, based on an audit of the codebase and the compiled `firmware.elf`:

- **Stage 0 (Existing Arduino build — do this first):** Capture the main battery savings (`setCpuFrequencyMhz(80)` + face-down auto screen-off, both built) and measure real on-device RAM before taking on any framework migration.
- **Stage 0.5 (Surgical native drivers inside PlatformIO — recommended path):** Arduino-ESP32 3.x already exposes ESP-IDF 5.x C APIs directly, so individual buggy M5/Arduino wrappers (starting with the TCA8418 keyboard, and later ES8311 + `driver/i2s_std.h` when merging mic recording) can be replaced with native code while keeping the fast ~10-second PlatformIO build.
- **Stage 1 (Hybrid PlatformIO `espidf + arduino`):** Not recommended. Slow, brittle build glue with negligible RAM gain.
- **Stage 2 (Complete port — Pure Native ESP-IDF):** Only worth doing if real on-device measurements hit a heap wall or a battery-life wall that requires `sdkconfig` tuning or tickless light sleep (after redesigning GSR polling).

---

## Reality check against the current codebase and `firmware.elf`

First: **Arduino on the ESP32-S3 is already compiled native C/C++ running on top of ESP-IDF and FreeRTOS.** Our own code compiles with the same compiler and runs at the same CPU speed. Porting away from Arduino will **not** make GSR filtering, audio limiting, or math noticeably faster.

Second, an audit of `firmware/cardputer` and its compiled `firmware.elf` (`1.6 MB` `.bin`, `59.1 KB` static DRAM, `88.2 KB` IRAM) invalidates four common theoretical assumptions about porting to ESP-IDF:

1. **Static Arduino/M5 RAM overhead is tiny (~3.6 KB).** Breaking down `.dram0.data` + `.dram0.bss` in `firmware.elf` shows Arduino-ESP32 Core takes only **~0.5 KB** and M5Unified/M5GFX takes **~3.1 KB** (`M5` global = `2.1 KB`). Almost all static DRAM (~43 KB), IRAM (`88 KB`), and Flash (>1 MB) belong to **ESP-IDF, FreeRTOS, NimBLE, and Wi-Fi/LwIP**, which stay in a pure ESP-IDF port. Keeping LovyanGFX also keeps the 32.4 KB `M5Canvas` sprite and most of M5GFX's ~118 KB Flash footprint. Realistic runtime heap reclaimed by a full pure-IDF port is closer to **~15–30 KB** (mostly M5Unified's always-on Speaker task/DMA and object overhead), not 30–60 KB—and Flash shrinks far less than 30–40% if LovyanGFX, BLE, and Wi-Fi stay.
2. **Measured on-device free heap (16 Dec 2026, `hw_test.py`):** Earlier estimates cited ~180–220 KB free while `sd_cardputer.cpp` had an older 54 KB note. Real on-device measurements with the 8-bit `M5Canvas` and direct TCA8418 driver show **~173 KB free** on the menu (`177,148 B`, 0 B/visit leak in `GSR Audio`), **~152 KB** after `Wi-Fi Files` (`155,648 B`, 0 B/visit leak), **~164 KB** after `Live Stream` (`168,104 B`, −1,014 B/visit), and **~120 KB free during active recording** (`122,916 B` flat across 15 sessions; lowest ever `120,956 B`, stack spare `main=4620`, `gsr=2904`). Even a 2 s audio pre-roll (16 KB ADPCM or 64 KB raw 16-bit PCM) fits with comfortable headroom in the current build.
3. **NimBLE is already active.** `firmware/cardputer/platformio.ini` uses `espressif32@8.0.0` (Arduino-ESP32 3.x), where `<BLEDevice.h>` **already runs on NimBLE**, not Bluedroid, and `bt_cardputer.cpp` already calls `BLEDevice::deinit(false)` to tear Bluetooth down completely outside Live Stream. There is **no** remaining +40–60 KB Bluedroid-to-NimBLE win to claim.
4. **Automatic light sleep cannot fire during a walk today.** ESP-IDF's FreeRTOS tickless idle (`CONFIG_FREERTOS_USE_TICKLESS_IDLE`) requires both cores to be idle for at least `CONFIG_FREERTOS_IDLE_TIME_BEFORE_SLEEP` ticks (default **3 ms**), and wake-up takes ~0.5–1 ms. Today:
   - `gsr_cardputer.cpp` polls the ADS1115 over I2C with a **1 ms** sleep (~700–1,000 reads/s).
   - `main.cpp` ends `loop()` with `delay(1)`.
   - Any continuous microphone pre-roll over I2S DMA holds `ESP_PM_NO_LIGHT_SLEEP` permanently.
   
   Without redesigning GSR sampling to a slower or DRDY-interrupt cadence (and disabling continuous mic DMA), **automatic light sleep would trigger 0% of the time during a walk**, even in pure ESP-IDF.

### What native code *actually* unlocks (and what does vs. doesn't need pure ESP-IDF)

| Area | Needs pure ESP-IDF? | What we gain (and caveat) |
|---|---|---|
| **Eliminating M5/Arduino driver bugs** | **No** (works inside PlatformIO) | Replacing `M5Cardputer.Keyboard` with a direct TCA8418 I2C driver removes the G11 interrupt-lockup race permanently (no `keys_unstick_poll()` workaround). Replacing `M5Cardputer.Speaker`/`Mic` with `driver/i2s_std.h` + direct ES8311 I2C control (when integrating mic recording) removes the GPIO 46 fight, allows powering down ES8311 when silent, and unlocks **24-bit audio**. |
| **Free RAM** | **Pure ESP-IDF only** (for the last ~15–30 KB) | Removing `arduino-esp32` and `M5Unified` (keeping LovyanGFX) reclaims roughly **~15–30 KB** of runtime heap. Hybrid mode reclaims ~0–15 KB at most. |
| **Battery life** | **No** (for 80 MHz + screen-off) / **Pure ESP-IDF** (for `esp_pm` light sleep) | Standard Arduino already supports `setCpuFrequencyMhz(80)` (~15–20 mA saved) and face-down screen-off (~30–60 mA). ESP-IDF `esp_pm` automatic light sleep only helps during a walk if GSR polling is redesigned away from 1 ms and continuous mic DMA is off. |
| **Diagnostics & `sdkconfig` control** | **Pure ESP-IDF** (or custom lib-builder) | Custom flash core dumps, heap corruption checks, and custom LwIP/NimBLE/FreeRTOS config. |

### Good news about our codebase
Most of BioMapping's real logic is **already plain C** with zero Arduino dependency, and several `*_cardputer.cpp` files already bypass Arduino/M5 directly:
- `firmware/core/*.c` (GSR pipeline, calibration, CSV formatting, GPS/NMEA, session logic, screen layout)
- `firmware/cardputer/src/*.c` (`armed_start.c`, `battery_rules.c`, `button_debounce.c`, `card_file.c`, `card_writer.c`, `clock_local.c`, `clock_rule.c`, `gsr_audio.c`, `hold_to_stop.c`, `motion_sums.c`, `orientation.c`, `recording_list.c`, `settings_store.c`, `speaker_dsp.c`, `splash_anim.c`, `tca8418_keys.c`, `tick_schedule.c`, `wake_watch.c`, `wifi_files_rules.c`, `write_queue.c`, `zip_stream.c`)
- `firmware/cardputer_audio/src/*.c` (`audio_limiter.c`, `flip_recorder.c`, `wav_header.c`)
- Direct native/register paths already in use: `sd_cardputer.cpp` (`esp_vfs_fat_sdspi_mount` + POSIX I/O + FreeRTOS writer), `motion_cardputer.cpp` (direct BMI270 registers over `M5.In_I2C`), `gps_cardputer.cpp` (`driver/uart.h` + `hal/uart_ll.h`), `keys.cpp` (direct TCA8418 over `M5.In_I2C` + direct GPIO 0 for G0), `speaker_cardputer.cpp` (direct ES8311 over `M5.In_I2C` + `driver/i2s_std.h`).

---

## Stage 0: Optimize & Measure in the Current Arduino Build First

Before committing to any ESP-IDF migration:
1. **Battery:** Face-down auto screen-off (`backlight_cardputer.cpp`, ~30–60 mA) and `setCpuFrequencyMhz(80)` (`cpu_cardputer.cpp`, ~15–20 mA saved; keeping 240 MHz only for boot splash, `Wi-Fi Files`, `GSR Audio`, and 1.2 s battery checks) are built in the Arduino firmware — see `docs/todo.md`. Measure real walk current draw (mA) on battery on rev G.
2. **RAM (measured 16 Dec 2026):** Active recording holds **~120 KB free** (`122,916 B`, min `120,956 B`), menu holds **~173 KB** (`177,148 B`), and post-Wi-Fi holds **~152 KB** (`155,648 B`). Only `largest_free_block` under simultaneous audio pre-roll + BLE would need checking later.

---

## Stage 0.5: Surgical Native Drivers Inside PlatformIO (Recommended)

Because Arduino-ESP32 3.x sits on ESP-IDF 5.x, we can replace only the wrappers that cause real friction without touching the build system or rewriting working subsystems:

1. **TCA8418 keyboard + G0 button (`tca8418_keys.c` + `keys.cpp`) — done:** Disabled `M5Cardputer.Keyboard` (`M5Cardputer.begin(cfg, false)`) and `M5Cardputer.BtnA` (`M5Cardputer.update()` removed); polls TCA8418 over `M5.In_I2C` when G11 is low and debounces G0 directly.
2. **ES8311 + `driver/i2s_std.h` speaker (`speaker_cardputer.cpp` + `speaker_dsp.c`) — done (speaker-only; mic deferred):** Replaced `M5Cardputer.Speaker` (`cfg.internal_spk = false; cfg.internal_mic = false`), removing `spk_task`, shrinking `GSR Audio` buffering from 23 KB to 2 KB, muting `0x32` when idle on menus, and powering down ES8311 + deleting I2S completely during recordings and whenever Sound is off. Extend with RX/mic capture only if/when mic recording is merged.
3. **SD card (`sd_cardputer.cpp` + `card_writer.c` + `card_file.c`) — done:** Replaced Arduino's `SD` library with `esp_vfs_fat_sdspi_mount`, so a card busy for more than 500 ms no longer fails a write. A write that does fail no longer ends the recording: the file is opened again (see "SD card pauses" in [cardputer_port.md](cardputer_port.md)). Costs about 21 KB of flash, 40 bytes of fixed RAM and about 3 KB of free memory while recording. Saves are slower, which doesn't matter for recordings; a way to speed them up is in [cardputer_sd_speed.md](cardputer_sd_speed.md).
4. **Native NimBLE (`bt_cardputer.cpp`) — optional:** Fixes the ~1 KB/visit Arduino-BLE leak, but low urgency unless Live Stream is opened dozens of times between reboots.
5. **Leave as-is:** `M5GFX`/`M5Canvas` (ST7789V2 sleep already solved; pure IDF keeps LovyanGFX anyway), `wifi_files_cardputer.cpp` (872 lines of tested code, idle-only), `gsr_cardputer.cpp`, `gps_cardputer.cpp`, and `Preferences`.

---

## Stage 1: Partial Port (Hybrid ESP-IDF + Arduino) — Narrow Use Case

**When this makes sense:** Only if you need a custom `sdkconfig` setting (such as `CONFIG_PM_ENABLE` *after* redesigning GSR polling for >3 ms idle windows, or custom flash/partition/mbedTLS options) while keeping `M5Unified` / `M5Cardputer`. **Do not do Stage 1 expecting large RAM savings.**

### How other ESP32-S3 / M5Stack projects handle hybrid in practice
Developers combining ESP-IDF 5.x + Arduino-ESP32 3.x + `M5Unified` regularly hit brittle build glue in stock PlatformIO (which stalled on Arduino 2.x / IDF 4.4). Three patterns actually work in the wild:
1. **`pioarduino/platform-espressif32` with `framework = arduino, espidf`:** The community fork that bridges Arduino 3.x and IDF 5.x in PlatformIO. Requires pinning matching `M5Unified`/`M5GFX` versions and wiping `.pio/build` whenever `sdkconfig.defaults` changes. Still prone to CMake header/component friction and multi-minute clean builds.
2. **Native `idf.py` with `arduino-esp32` as a component (e.g. `WuSiYu/M5Cardputer-UserDemo-Plus`):** Dropping PlatformIO's dual-framework wrapper in favor of a plain ESP-IDF CMake project with `arduino-esp32` and M5 libs in `components/` via `idf_component.yml`. Much more predictable than PlatformIO hybrid, at the cost of leaving PlatformIO's `lib_deps` workflow.
3. **`esp32-arduino-lib-builder` (custom prebuilt archive):** Rebuilding the Arduino-ESP32 static libraries once with custom `sdkconfig` flags and feeding them back into normal `framework = arduino`. Preserves fast ~10-second builds and avoids hybrid CMake breakage, at the cost of maintaining the custom archive across SDK updates.

### Known pitfalls of hybrid builds
- **Slow builds:** Compiling ESP-IDF + Arduino from source takes minutes on clean builds instead of ~10 seconds.
- **Boot crashes & USB serial quirks:** ESP-IDF's default main-task stack (3.5 KB) is too small for `M5Unified`/`M5GFX` (needs 8–16 KB), `app_main()` / `initArduino()` must be wired cleanly, and ESP32-S3 native USB-CDC console flags can conflict with `sdkconfig` defaults.
- **I2C bus collisions:** Mixing native ESP-IDF I2C drivers with Arduino `Wire` / `M5Unified` on the same pins causes silent failures or crashes — one side must own each bus.

### Decision gate
Skip Stage 1 altogether if your goal is **freeing RAM** or **24-bit audio** — go straight to Stage 2 (native `idf.py`) instead of fighting hybrid build glue twice.

---

## Stage 2: Complete Port (Pure Native ESP-IDF)

**Goal:** Remove `arduino-esp32`, `M5Cardputer`, and `M5Unified` completely so the firmware has zero Arduino dependency, reclaims ~30–60 KB of baseline RAM (and ~30–40% flash), and has direct control over every hardware bus.

### Real-world Cardputer ADV native references
- **`m5stack/M5Cardputer-UserDemo` (`CardputerADV` branch):** M5Stack's official factory firmware is native ESP-IDF with direct drivers for the ADV hardware.
- **`zeromem0/cardputer_adv`:** Standalone ESP-IDF v5.4+ Cardputer ADV firmware built with `idf.py`.
- **Display shortcut (`LovyanGFX`):** Native ESP-IDF ports on M5Stack hardware almost universally keep **LovyanGFX** in pure ESP-IDF mode (zero Arduino dependency), avoiding a costly rewrite to `esp_lcd` + LVGL.

### Module-by-module replacement map

| Current file | Arduino / M5 dependency | Pure ESP-IDF replacement | Effort |
|---|---|---|---|
| `firmware/core/*.c` + all `*.c` helpers | None | Keep as-is | None |
| `settings_cardputer.cpp` | `Preferences` | `nvs_flash` / `nvs_open` | Low |
| `gps_cardputer.cpp` | `HardwareSerial` | `driver/uart.h` | Low |
| `gsr_cardputer.cpp` | `M5.Ex_I2C` | `driver/i2c_master.h` | Low |
| `sd_cardputer.cpp` | `M5.getPin` only (the card already goes through `esp_vfs_fat_sdspi_mount`) | Fixed pin numbers | Low |
| `bt_cardputer.cpp` | Arduino `<BLEDevice.h>` (NimBLE wrapper) | Native ESP-IDF NimBLE (`esp_nimble_hci` / `nimble/nimble_port.h`) | Low–Medium |
| `wifi_files_cardputer.cpp` | `WiFi`, `WebServer`, `DNSServer` | `esp_wifi` + `esp_http_server` + tiny UDP DNS responder for captive portal | Medium |
| `speaker_cardputer.cpp` | `M5.In_I2C` only (sound already goes through `driver/i2s_std.h`) | `driver/i2c_master.h`; add microphone capture if wanted (keep pin 46 input fix; enables 24-bit capture) | Low (Medium with the microphone) |
| `keys.cpp`, `clock_cardputer.cpp`, IMU | `M5.In_I2C`, `M5.Imu`, `M5.Power` | `driver/i2c_master.h` for the TCA8418 keyboard (already read directly) and BMI270 accelerometer, plus the battery ADC | Medium |
| `screen_cardputer.cpp`, `menu_cardputer.cpp`, `splash_cardputer.cpp` | `M5GFX` / `M5Cardputer.Display` | **Recommended:** Standalone **LovyanGFX** in pure ESP-IDF mode so existing drawing, fonts, and sprites stay intact. *(Alternative: `esp_lcd` + LVGL — much higher effort.)* | Low (LovyanGFX) / High (LVGL) |

### Phased migration order
1. **Project scaffold:** Create a parallel native `idf.py` project (leaving the working Arduino build untouched) with `LovyanGFX` and `firmware/core/*.c` compiling cleanly.
2. **Low-risk bus swaps:** Port `settings` (NVS), `gps` (UART), `gsr` (I2C), and `sd` (VFS FAT over SDSPI).
3. **Input & sensors:** Move the direct TCA8418 keyboard and BMI270 IMU drivers to `driver/i2c_master.h`, and read the battery voltage with the ADC driver.
4. **BLE & Wi-Fi Files:** Port `bt_cardputer.cpp` to native NimBLE and `wifi_files_cardputer.cpp` to `esp_wifi` + `esp_http_server` + minimal DNS captive-portal task.
5. **Audio & I2S:** Extend `speaker_cardputer.cpp` (already ES8311 + `i2s_std`) with microphone capture if desired (24-bit possible).
6. **Full verification:** Run `firmware/run_tests.sh` plus a full on-device check of GSR calibration accuracy, GPS fix, SD write peak latency, audio recording quality, Wi-Fi Files download, BLE Live Stream, free RAM, and walk battery life.

---

## Summary comparison

| | Stage 0 / 0.5 (Arduino + 80 MHz + surgical native drivers) | Stage 1 (Hybrid `espidf` + `arduino`) | Stage 2 (Pure Native ESP-IDF) |
|---|---|---|---|
| **Engineering effort** | Small (hours per driver) | Medium (days + build-glue friction) | Large (weeks) |
| **RAM freed during a walk** | Baseline (**~120 KB free** recording, **~173 KB** menu; NimBLE & 8-bit canvas active) | ~0–15 KB (Arduino/M5 overhead remains) | **~15–30 KB** (drops Arduino/M5Unified; keeps LovyanGFX) |
| **Battery saving** | **Large** (~30–60 mA screen-off + ~15–20 mA at 80 MHz; ES8311 power-down when audio driver moves native) | Same as Stage 0 unless GSR 1 ms polling is redesigned for light sleep | Same as Stage 0, plus light sleep if GSR polling is redesigned |
| **24-bit I2S mic option** | **Yes** (via direct `driver/i2s_std.h` + ES8311) | Yes (direct I2S) | **Yes** |
| **Fixes keyboard G11 lockup** | **Yes** (direct TCA8418 over `M5.In_I2C`) | Only if keyboard rewritten | **Yes** |
| **Keeps M5 screen/Wi-Fi code** | Yes | Yes | LovyanGFX only; Wi-Fi/BLE/IMU/audio rewritten |
| **Risk of regressions / build pain** | Very low | Medium (brittle CMake/PIO glue) | Medium–High (must re-verify every peripheral) |
