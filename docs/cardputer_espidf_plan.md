# Cardputer Firmware: Partial & Full ESP-IDF Port Plan

This document evaluates moving the Cardputer firmware (`firmware/cardputer` and `firmware/cardputer_audio`) from standard Arduino-ESP32 toward native **ESP-IDF**, based on an audit of the current codebase and real-world ESP32-S3 / Cardputer migration reports:

- **Stage 0 (Existing Arduino build — do this first):** Capture most of the battery savings (`setCpuFrequencyMhz(80)` + face-down auto screen-off) and measure real on-device RAM before taking on any framework migration.
- **Stage 1 (Partial port — Hybrid ESP-IDF + Arduino):** Only worth considering if you specifically need an `sdkconfig` feature (such as `CONFIG_PM_ENABLE` *after* redesigning GSR polling) while keeping `M5Unified`. **It does not meaningfully free RAM.**
- **Stage 2 (Complete port — Pure Native ESP-IDF):** The only path that actually reclaims the ~30–60 KB Arduino/M5 baseline RAM overhead and gives full direct control over peripherals (including 24-bit ES8311 audio).

---

## Reality check against the current codebase

First: **Arduino on the ESP32-S3 is already compiled native C/C++ running on top of ESP-IDF and FreeRTOS.** Our own code compiles with the same compiler and runs at the same CPU speed. Porting away from Arduino will **not** make GSR filtering, audio limiting, or math noticeably faster.

Second, an audit of the current `firmware/cardputer` codebase invalidates three common theoretical assumptions about porting to ESP-IDF:

1. **NimBLE is already active.** `firmware/cardputer/platformio.ini` uses `espressif32@8.0.0` (Arduino-ESP32 3.x), where `<BLEDevice.h>` **already runs on NimBLE**, not Bluedroid, and `bt_cardputer.cpp` already calls `BLEDevice::deinit(false)` to tear Bluetooth down completely outside Live Stream. There is **no** remaining +40–60 KB Bluedroid-to-NimBLE win to claim.
2. **Automatic light sleep cannot fire during a walk today.** ESP-IDF's FreeRTOS tickless idle (`CONFIG_FREERTOS_USE_TICKLESS_IDLE`) requires both cores to be idle for at least `CONFIG_FREERTOS_IDLE_TIME_BEFORE_SLEEP` ticks (default **3 ms**), and wake-up takes ~0.5–1 ms. Today:
   - `gsr_cardputer.cpp` polls the ADS1115 over I2C with a **1 ms** sleep (~700 reads/s).
   - `main.cpp` ends `loop()` with `delay(1)`.
   - Any continuous microphone pre-roll over I2S DMA holds `ESP_PM_NO_LIGHT_SLEEP` permanently.
   
   Without redesigning GSR sampling to a slower or DRDY-interrupt cadence (and disabling continuous mic DMA), **automatic light sleep would trigger 0% of the time during a walk**, even in pure ESP-IDF.
3. **Hybrid mode frees almost no RAM during a walk.** Because a hybrid build still links and initializes `arduino-esp32`, `M5Cardputer`, `M5Unified`, and `M5GFX`, you still pay their ~30–50 KB baseline RAM cost (`loopTask` stack, global C++ objects, wiring tables). Trimming Wi-Fi/LwIP buffers in `sdkconfig` only affects `Wi-Fi Files` mode, and Wi-Fi is already off during walks.

### What ESP-IDF *actually* unlocks

| Area | What we gain (and caveat) |
|---|---|
| **Free RAM (Pure ESP-IDF only)** | Removing `arduino-esp32`, `M5Cardputer`, and `M5Unified` reclaims **~30–60 KB** of internal RAM (consistent with ESPHome and Espressif ESP32-S3 benchmarks) and shrinks flash by ~30–40%. Hybrid mode reclaims very little (~0–15 KB at most from minor `sdkconfig` trims). |
| **Battery life** | Standard Arduino already supports `setCpuFrequencyMhz(80)` (~10–12 mA active CPU vs ~30–40 mA at 240 MHz) and face-down screen-off (~30–60 mA). ESP-IDF adds `esp_pm` dynamic frequency scaling and automatic light sleep, **but** light sleep only helps during a walk if GSR polling is redesigned away from 1 ms / 860 SPS and continuous mic DMA is off. |
| **Direct audio control** | Talking directly to ESP-IDF's `driver/i2s_std.h` and the ES8311 codec opens up **24-bit audio** (higher dynamic range, less sensitive to gain mistakes) and tighter DMA buffer control. *(Mic and speaker still share hardware and cannot run simultaneously.)* |
| **Diagnostics & stability** | Built-in crash core dumps to flash, heap corruption checks, and cleaner control over task stacks and interrupt priorities. |

### Good news about our codebase
Most of BioMapping's real logic is **already plain C** with zero Arduino dependency:
- `firmware/core/*.c` (GSR pipeline, calibration, CSV formatting, GPS/NMEA, session logic, screen layout)
- `firmware/cardputer/src/*.c` (`clock_local.c`, `clock_rule.c`, `gsr_audio.c`, `hold_to_stop.c`, `splash_anim.c`, `tick_schedule.c`, `wake_watch.c`, `wifi_files_rules.c`, `write_queue.c`, `zip_stream.c`)
- `firmware/cardputer_audio/src/*.c` (`audio_limiter.c`, `flip_recorder.c`, `wav_header.c`)

Only the thin hardware glue files (`*_cardputer.cpp`) touch Arduino or M5 libraries.

---

## Stage 0: Optimize & Measure in the Current Arduino Build First

Before committing to any ESP-IDF migration:
1. **Battery:** Face-down auto screen-off (`backlight_cardputer.cpp`, ~30–60 mA) and `setCpuFrequencyMhz(80)` (`cpu_cardputer.cpp`, ~15–20 mA saved; keeping 240 MHz only for boot splash, `Wi-Fi Files`, and `GSR Audio`) are now built in the Arduino firmware — see `docs/todo.md`. Measure real walk current draw (mA) on battery.
2. **RAM:** Measure actual free heap and largest contiguous block across all modes (`GPS + GSR`, `Live Stream`, `Wi-Fi Files`, `GSR Audio`) using the existing USB serial logs (`heartbeat heap:free=... min=...` in `session_cardputer.cpp`, plus `[BLE]` / `[WiFi]` / `[Audio]` lines) and `heap_caps_get_largest_free_block(MALLOC_CAP_8BIT)`.
   - Note: `main.cpp` already uses an 8-bit `M5Canvas` sprite (~32 KB saved), leaving ~180–220 KB free during a normal walk. A 2-second audio pre-roll as 4-bit IMA ADPCM (~16 KB) or raw 16-bit PCM (64 KB) may already fit comfortably without leaving Arduino.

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
| `sd_cardputer.cpp` | `SD` / `SPI` | `esp_vfs_fat_sdspi_mount` (already uses POSIX `open`/`write`/`fsync`) | Low |
| `bt_cardputer.cpp` | Arduino `<BLEDevice.h>` (NimBLE wrapper) | Native ESP-IDF NimBLE (`esp_nimble_hci` / `nimble/nimble_port.h`) | Low–Medium |
| `wifi_files_cardputer.cpp` | `WiFi`, `WebServer`, `DNSServer` | `esp_wifi` + `esp_http_server` + tiny UDP DNS responder for captive portal | Medium |
| `gsr_audio_cardputer.cpp`, `cues_cardputer.cpp`, audio mic | `M5Cardputer.Speaker` / `Mic` | `driver/i2s_std.h` + direct ES8311 I2C init (keep pin 46 input fix; enables 24-bit capture) | Medium |
| `keys.cpp`, `clock_cardputer.cpp`, IMU | `M5Cardputer.Keyboard`, `M5.Imu`, `M5.Power` | Direct I2C drivers for TCA8418 keyboard (keep interrupt-unstick logic), BMI270 accelerometer, and battery ADC | Medium |
| `screen_cardputer.cpp`, `menu_cardputer.cpp`, `splash_cardputer.cpp` | `M5GFX` / `M5Cardputer.Display` | **Recommended:** Standalone **LovyanGFX** in pure ESP-IDF mode so existing drawing, fonts, and sprites stay intact. *(Alternative: `esp_lcd` + LVGL — much higher effort.)* | Low (LovyanGFX) / High (LVGL) |

### Phased migration order
1. **Project scaffold:** Create a parallel native `idf.py` project (leaving the working Arduino build untouched) with `LovyanGFX` and `firmware/core/*.c` compiling cleanly.
2. **Low-risk bus swaps:** Port `settings` (NVS), `gps` (UART), `gsr` (I2C), and `sd` (VFS FAT over SDSPI).
3. **Input & sensors:** Implement small direct I2C/ADC drivers for TCA8418 keyboard (with unstick logic), BMI270 IMU, and battery voltage.
4. **BLE & Wi-Fi Files:** Port `bt_cardputer.cpp` to native NimBLE and `wifi_files_cardputer.cpp` to `esp_wifi` + `esp_http_server` + minimal DNS captive-portal task.
5. **Audio & I2S:** Replace `M5Cardputer.Mic` / `Speaker` with a shared ES8311 + `i2s_std` driver (unlocking 24-bit mic capture if desired).
6. **Full verification:** Run `firmware/run_tests.sh` plus a full on-device check of GSR calibration accuracy, GPS fix, SD write peak latency, audio recording quality, Wi-Fi Files download, BLE Live Stream, free RAM, and walk battery life.

---

## Summary comparison

| | Stage 0 (Arduino + 80 MHz + screen-off) | Stage 1 (Hybrid `espidf` + `arduino`) | Stage 2 (Pure Native ESP-IDF) |
|---|---|---|---|
| **Engineering effort** | Small (hours) | Medium (days + build-glue friction) | Large (weeks) |
| **RAM freed during a walk** | Baseline (~180–220 KB free; NimBLE & 8-bit canvas already active) | ~0–15 KB (Arduino/M5 overhead remains) | **+30–60 KB** (drops Arduino/M5; ~30–40% smaller flash) |
| **Battery saving** | **Large** (~30–60 mA screen-off + ~15–20 mA at 80 MHz) | Same as Stage 0 unless GSR 1 ms polling is redesigned for light sleep | Same as Stage 0, plus light sleep if GSR polling is redesigned |
| **24-bit I2S mic option** | No (via M5Unified) | Optional (direct I2S) | **Yes** |
| **Keeps M5 screen/keyboard code** | Yes | Yes | LovyanGFX only; keyboard/IMU/audio rewritten |
| **Risk of regressions / build pain** | Very low | Medium (brittle CMake/PIO glue) | Medium–High (must re-verify every peripheral) |
