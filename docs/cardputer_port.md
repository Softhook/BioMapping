# BioMapping 2 on the M5Stack Cardputer ADV

This page explains how BioMapping 2 runs on the M5Stack Cardputer ADV: the hardware, how the firmware is built, how each part works, and what is still to do.

- How to use the device, build it and flash it: [firmware/cardputer/README.md](../firmware/cardputer/README.md).
- The circuit board: [hardware/README.md](../hardware/README.md).
- The printed back case and its tests: [hardware/case/README.md](../hardware/case/README.md).

The Cardputer records GSR and GPS. **It has no EM (radio) scan**: that stays on the Flipper. Only the Cardputer ADV is a target for now. The CardputerZero (section 7) is a possible later one.

The step-by-step record of how the port was built (steps 1–11, each with its checks) is in this file's git history before 2 December 2026.

---

## Where things stand (2 December 2026)

- **Firmware: built, and working on the prototype board.** Every mode runs on a real Cardputer ADV: `GPS + GSR`, `GSR Only`, `Live Stream`, `Wi-Fi Files`, `GSR Audio` and `Options`, with the calibration wizard. It writes the same CSV files as the Flipper. The host tests pass, and the on-device tests passed before the GPS changes of 24 November (section 5). Some recent changes still need checking on the device (section 6).
- **Circuit board: rev G is being made.** JLCPCB's photos of the first assembled board were checked on 2 December and matched the design.
- **Case (30 December): printed once, in filament, on 11 December.** It came out well but felt a bit loose. The drawing has been improved since, and is ready for a second print once two spacers have been tried in the first one. The nylon version has not been printed. Tests 2 and 3 and part of Test 4 are still to do (case README).
- **Not done yet: walks wearing both devices.** Until then, the Cardputer's results can't be taken as the same as the Flipper's.

---

## 1. Why the Cardputer

The Flipper Zero works, but it wasn't made for this job. The Cardputer ADV is a small ESP32-S3 computer about the size of a credit card, with:

- a 240 × 135 colour screen (the Flipper's is 128 × 64, black and white)
- a full keyboard
- a 1,750 mAh battery
- a built-in microSD card
- Bluetooth and Wi-Fi
- a Grove port and a 14-pin expansion header (called "EXT") on the back

What that means:

- **Easier to read, and you can type.** The colour screen has room for more. The keyboard makes typed notes during a walk possible ([cardputer_notes.md](cardputer_notes.md)).
- **Cheaper and less awkward to carry.** A Cardputer costs much less than a Flipper, which matters for a workshop. It looks like an ordinary gadget, while the Flipper is known as a "hacking tool" and has faced customs seizures and proposed bans.
- **Easier to build many.** One printed board inside a printed back, instead of wiring onto a Flipper prototyping board.
- **Installing is different.** The firmware is flashed over USB from a computer, not copied to the SD card. The README's Quick Start doesn't cover the Cardputer yet.
- **No EM data.** Cardputer walks have no radio columns, so the EM Fog and RF views stay empty for them. A collective map can mix walks from both devices, but its EM layer only covers the Flipper walks.
- **Carried screen-down.** The GPS on the back has to face the sky, so the screen faces down while walking. Decided for rev G: carry it GPS side up (a rounded outline on the back marks the GPS). The typed-notes plan builds on this: turning the device over opens a note.

---

## 2. Hardware

### How the board connects

The board (`hardware/biomap_cardputer/`, rev G, 79.8 × 49.8 mm) sits inside a printed back that replaces M5Stack's own. The battery stays where it is, and the board lies where M5Stack's floor was, with the GPS facing out. A short cable joins the two: its wires are soldered onto the legs of the EXT socket inside the Cardputer, and its plug latches into a JST GH socket on the board. Nothing sticks out. The device becomes about 31.5 mm thick (19.6 mm as sold). That leaves a gap of 3 mm over the GPS (3.8 mm right above it), less than the 5 mm u-blox asks for, to keep the case thinner. Test 2 in the case README checks whether that costs any signal. The details are in the case README and in the hardware README under "How the Cardputer connects".

**Which edge?** In [M5Stack's drawing of the Cardputer ADV](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/K132-Adv-cardputer-ADV.pdf), the two M2 screw holes (and so the EXT socket) are at the **screen end** of the device. `cardputer.py` and the hardware docs call this the "bottom edge", because it is at the bottom when you look at the back.

### Power and connections

Our board (op-amp, ADS1115 converter, SAM-M10Q GPS) runs on 3.3 V. On the Flipper it takes 3.3 V from GPIO pin 9.

**The Cardputer ADV has no 3.3 V on either outside connector.** [M5Stack's pinout](https://docs.m5stack.com/en/products/sku/K132-Adv) gives the EXT header only 5 V (pin 2 "5V in" and pin 6 "5V out") and ground (pin 4). The Grove port is the same. So the board has **its own 3.3 V regulator** (TLV75533), fed from 5V out.

[M5Stack's schematic](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Sch_M5CardputerAdv_v1.0_2025_06_20_17_19_58.pdf) shows where the power comes from. 5V out comes from a boost converter fed by the battery, followed by a diode, so the header sees about 4.9 V. It is on whenever the Cardputer is on, on battery or USB, and it carries some fast switching ripple, which the regulator mostly removes. The Cardputer's own 3.3 V comes from a separate switching regulator. It powers the keyboard controller, the audio chip, the motion sensor and the SD card, and it doesn't reach any outside connector.

The signal pins need no level shifting: the ESP32 uses 3.3 V logic, like the Flipper.

| EXT pin | Signal | Connects to |
|---|---|---|
| 6 | 5V out | the board's 3.3 V regulator |
| 4 | GND | common ground |
| 13 | G5 (I2C SDA) | ADS1115 SDA |
| 1 | G3 (I2C SCL) | ADS1115 SCL |
| 12 | G13 (serial out) | M10Q RX |
| 14 | G15 (serial in) | M10Q TX |
| 3 | G4 | spare: the ADS1115's ready line reaches a pin on the board's cable socket, but no wire is fitted and the firmware doesn't use it |
| 5 | G6 | rev H boards only (not made yet): turns our board on while held high |

- **Pull-ups.** G3 and G5 have no pull-up resistors on the Cardputer, so the board has two: 4.7 kΩ from each line to its own 3.3 V (R6, R7).
- **G3 at power-on.** The ESP32 reads G3 at power-on only if a one-off setting has been burned into the chip. It hasn't on ours (checked in Test 1), and the pull-up holds G3 at the normal choice anyway. Details: the case README, "What we checked about G3".
- **Pins left alone.** EXT pins 7, 9 and 11 (G40, G14, G39) are the built-in SD card's bus. Pin 2 (5V in) is for powering the Cardputer from an add-on, and is never used here. The cable leaves pins 8 and 10 (G8/G9, the Cardputer's shared bus) unconnected.
- **Wire by signal name, not pin number.** The schematic and the online pin table number the EXT pins differently: the schematic counts 1–7 down one side and 8–14 down the other, the table alternates sides. Check with a multimeter before connecting anything.

### The GSR has its own I2C bus (G3/G5)

The ESP32 has two I2C controllers. M5Stack's library uses one for the Cardputer's own parts (`M5.In_I2C`, on G8/G9) and leaves the other (`M5.Ex_I2C`) free. [gsr_cardputer.cpp](../firmware/cardputer/src/gsr_cardputer.cpp) starts that second one on G5 (SDA) and G3 (SCL) the first time the GSR starts, and leaves it open.

Why a bus of its own:

- **Less noise, measured.** On the same 600 kΩ resistor, the noise fell from 0.81–1.8 nS on the shared bus to 0.25–0.30 nS on its own, about the Flipper's level. The wires were twisted at the same time, so the two changes weren't measured apart.
- **Nothing else on it.** The keyboard, audio chip and motion sensor can never hold up a GSR read, and no second driver can fight over the pins.
- **Quieter pull-ups.** They run from the board's own regulator, not from the Cardputer's 3.3 V, which also powers the ESP32 and its radio.

`GSR_OWN_BUS = false` at the top of gsr_cardputer.cpp puts the ADS1115 back on the shared bus. That is for comparison tests on the prototype only: the printed board's cable doesn't connect G8/G9.

### The Cardputer's shared I2C bus (G8/G9)

The keyboard controller (TCA8418), the audio chip (ES8311) and the motion sensor (BMI270) share G8/G9, with 3.3 kΩ pull-ups on the Cardputer. Two things to know for any code that uses it:

- **One driver for the bus: M5Stack's (`M5.In_I2C`).** It locks the bus for each read or write, so threads take turns. Opening the same pins with a second driver (such as Arduino's `Wire`) makes the two fight, and the keyboard or the readings fail at random. This is what broke an RFID reader on G8/G9 in the Bruce firmware ([issue #2143](https://github.com/BruceDevices/firmware/issues/2143)).
- **Direct TCA8418 keyboard driver.** M5Cardputer 1.1.1's keyboard reader has an interrupt race that can leave G11 stuck low after 10–20 minutes ([issue #12](https://github.com/Mr-PauI/Gameboy-Enhanced-Firmware-m5stack-cardputer-/issues/12)). The firmware disables M5Cardputer's keyboard (`M5Cardputer.begin(cfg, false)`) and reads the TCA8418 directly over `M5.In_I2C` in [keys.cpp](../firmware/cardputer/src/keys.cpp) + [tca8418_keys.c](../firmware/cardputer/src/tca8418_keys.c) whenever G11 is low (level-checked on the main loop, with no interrupt race).

### Making the bias voltage stop mattering

The GSR circuit makes its 0.5 V bias from the 3.3 V supply with a resistor divider (56 kΩ and 10 kΩ, see [wiring_guide.md](wiring_guide.md)). Every reading is in proportion to the bias, so a supply 2 % low would read 2 % low if the firmware assumed 0.5 V. Three things stop that:

- **The firmware measures the bias** on the ADS1115 (AIN1 against ground) and uses the measured value ([gsr_sensor.h](../firmware/core/gsr_sensor.h), "0.5 V bias measurement"). It measures at start-up, at the start of each recording (written to the `# GSR Bias` header line), when a phone first connects to Live Stream, and before each resistor in the calibration wizard. It never measures during a recording, because a new value would put a step in the data. So a supply that is a little off is corrected, but drift during a recording is not.
- **A steady regulator** keeps that drift small. The board's regulator powers only our board, away from the ESP32 and its radio.
- **C9 smooths the bias.** 10 µF from the divider's middle point (op-amp B's input) to ground makes a filter at about 2 Hz with the divider's own resistance, which removes mains hum and short supply blips. On the Cardputer board it is a tantalum part (Kyocera AVX TAJP106M010RNJ), because ordinary ceramic capacitors turn knocks into tiny voltages and the device is carried while walking. The prototype board has no C9.

Not done: feeding the divider from a voltage reference chip, which would hold the bias fixed whatever the supply does. It is only worth it if a real board shows drift.

Fast switching ripple matters less than slow drift. The amplifier's 47 kΩ / 100 nF feedback is a filter at about 34 Hz, and the ADS1115 filters fast noise too.

### Current draw and battery life

These are estimates from the datasheets, not measurements.

| Part | Normal | Short peaks |
|---|---|---|
| SAM-M10Q, finding satellites | about 15–20 mA | up to about 40–50 mA |
| SAM-M10Q, with a fix | about 10–12 mA | — |
| ADS1115, op-amp and bias divider | about 1–2 mA | — |
| **Our board in total** | **about 15–25 mA** | **about 50 mA** |

The regulator is a linear type, so it draws the same current from 5V out as it gives at 3.3 V. The boost converter loses some power turning the battery's 3.7 V into 5 V, so our 25 mA costs about 35–40 mA from the battery. With the Cardputer's own 120–155 mA, that is about 160–195 mA in all: very roughly **8–10 hours** on the 1,750 mAh battery, less with Bluetooth streaming. Measured since (affix-kitty, December 2026): a full battery lasts about **29 hours** of `GPS + GSR` recording face down (screen off), and the GPS sleeps on the menu. See "Run to empty" and "Charge from empty" in [the charge detection note](findings/cardputer_charge_detection_2026_12_11.md).

---

## 3. Software: how it is built

### One shared core, one folder per device

```
firmware/
  application.fam    the Flipper build's file list (ufbt runs from firmware/)
  core/              shared plain C, with no device code at all
  flipper/           Flipper-only code, including all of the radio scan
  cardputer/         the Cardputer project (PlatformIO)
  vendor/minmea/     the NMEA (GPS sentence) reader
  tests/             host tests for all of it
```

- **`core/`** works things out but never touches hardware: the signal processing, the CSV format and the calibration fit; the GPS logic (the M10Q's setup commands, its replies, sleep and wake); the GSR logic (gain switching, settling, converting to nanosiemens); the session (start and stop, what each tenth of a second and each second does, building rows); the calibration wizard; the recording file (row batching, the 8 MB reserve, the `# End` check line, whole-block writes); the recording screen's layout; and the named cues with their tones.
- **`flipper/`** and **`cardputer/`** hold the parts that touch hardware: threads, the serial port, I2C, files, Bluetooth, the screen and the sounds.

Two other ways were turned down. A separate copy of the firmware for the ESP32 would drift apart, with every fix made twice. A fake Flipper library on the ESP32 (the host tests already fake the Flipper this way) would shape the Cardputer code around Flipper ideas for good, and the screen, keys and notifications don't map well.

### How the shared code talks to each device

The shared code never starts a thread. It works step by step: "here is a new reading", "here are the GPS bytes that arrived", "a tenth of a second has passed". Each device hands it a short list of functions to reach the hardware.

| Part | Shared, in `core/` | What the device supplies | Flipper (`flipper/`) | Cardputer (`cardputer/src/`) |
|---|---|---|---|---|
| GSR | `gsr_sensor.c` | `GsrPlatform`: I2C read and write, a ms clock, a wait, a lock, a log line | `gsr_sensor_flipper.c` | `gsr_cardputer.cpp` |
| GPS | `gps_uart.c` | `GpsPlatform`: serial speed, send, receive, a ms clock, a wait, a lock, a log line | `gps_uart_flipper.c` | `gps_cardputer.cpp`, `wake_watch.c` |
| Recording file | `sd_logger.c` | `SdPlatform`: new file, write, save, move, cut off, close, clock | `sd_logger_flipper.c` | `sd_cardputer.cpp`, `card_writer.c`, `card_file.c`, `write_queue.c` |
| Session | `biomap_session.c` | `SessionPlatform`: lock, clock, wait, cues, log, date, the file, and optionally the radio, motion sensor and Live Stream | `biomap_session_flipper.c` | `session_cardputer.cpp`, `tick_schedule.c` |
| Recording screen | `biomap_screen.c` | `ScreenDraw`: ten drawing calls, and an optional graph hook | `biomap_screen_flipper.c` | `screen_cardputer.cpp` |
| Light and sound cues | `biomap_cues.h` | one function: "this happened" | `biomap_cues_flipper.c` | `cues_cardputer.cpp` |
| Calibration wizard | `cal_wizard.c`, `biomap_format.c` | — | `biomap_gui.c` | `cal_wizard_cardputer.cpp` |
| Settings and calibration files | `biomap_format.c` (the record formats) | — | `biomap.c` | `settings_cardputer.cpp`, `settings_store.c` |
| Live Stream packet | `biomap_format.c` (`bt_stream_pack_packet()`) | — | `bt_stream.c` | `bt_cardputer.cpp` |
| Clock | — | — | the Flipper's own clock | `clock_cardputer.cpp`, `clock_rule.c`, `clock_local.c` |
| Radio (EM) scan | — | — | `em_scan_*.c`, `biomap_rf_cal.c` | none |

**When the shared code waits.** Normally it never does. Three kinds of wait were already in the Flipper code and were kept: the GPS wake, speed change and sleep sequences (timed by nature and proven on hardware, so they were moved, not rewritten); the GSR start-up check and the bias check at the start of a recording (up to 200 ms); and the 200 ms pause after the start sound, so readings taken during the sound leave the buffer before the first row.

**When the shared code finds a broken rule** (such as a missing pointer), it calls `core_fatal()`. The Flipper crashes with the message. The Cardputer turns the screen red and shows it ([core_fatal.cpp](../firmware/cardputer/src/core_fatal.cpp)).

**Keeping `core/` clean.** Nothing Flipper-, ESP32- or Arduino-specific may go into `core/`. `run_tests.sh` builds every `core/` file with no Flipper headers available. It also builds a C++ program against every `core/` header, because the Cardputer's own code is C++, so a header that C++ can't read fails the tests.

### Build tools

- **Flipper:** `ufbt`, run from `firmware/`. `application.fam` lists the files it needs from `core/` and `flipper/` one by one.
- **Cardputer:** PlatformIO with the Arduino setup (`espressif32@8.0.0`, `M5Cardputer` 1.1.1), run from `firmware/cardputer/`. It builds `core/` and minmea from where they are; nothing is copied. Our own code and `core/` are built with warnings treated as errors. Arduino was chosen over Espressif's own toolkit (ESP-IDF) because M5Stack's screen, keyboard and SD libraries work there directly, and because of the 1 ms pause (see "Gotchas").
- **Version numbers:** each device has its own: `fap_version` in `application.fam` and `custom_firmware_version` in `cardputer/platformio.ini`. Every recording's `# Firmware` line carries it, with the git commit it was built from.

### What runs at the same time on the Cardputer

The ESP32-S3 has two 240 MHz cores and 512 KB of memory (no extra PSRAM chip). After start-up it drops to 80 MHz on menus, recordings and `Live Stream` to save battery, raising back to 240 MHz only while `Wi-Fi Files` or `GSR Audio` is open, and for each 1.2 s battery check on the menu ([cpu_cardputer.cpp](../firmware/cardputer/src/cpu_cardputer.cpp)). The Flipper does the same job on one 64 MHz core with 256 KB.

- **The main loop** (core 1): keys, menus, the motion sensor, the session and its 10 Hz tick, the GPS bytes, and the screen (skipped while face down).
- **The GSR thread** (`gsr`, core 1, above the main loop): the shared "one pass" function, then a 1 ms pause. It reads about 1,000 times a second. The ADS1115 only makes 860 new readings a second, so about 14 % of reads fetch a reading already taken. That is harmless: it counts that reading twice in the 100 ms average.
- **The SD writer** (`sd_write`, core 0): only while a recording session is open (see "SD card pauses").
- **The GSR Audio sound task** (`gsr_aud`, core 0): only in `GSR Audio`.
- **At start-up**, a short task brings the GPS up while the start-up animation plays (the first battery checks run between its frames).
- **The battery check's busy task** (`spin`, core 0): spins only during a 1.2 s battery check on the menu, as part of the check's extra load ([battery_cardputer.cpp](../firmware/cardputer/src/battery_cardputer.cpp)), and sleeps the rest of the time until a check wakes it. It keeps its 2 KB stack for good.
- **Bluetooth and Wi-Fi** run their own tasks, only while `Live Stream` or `Wi-Fi Files` is open.

### Gotchas for the Cardputer code

Each of these causes a confusing fault if it is missed.

- **The 1 ms pause.** The GSR thread pauses with `vTaskDelay(1)`, which is 1 ms only because Arduino's clock ticks every 1 ms. ESP-IDF's default 10 ms tick would round it down to nothing: the thread would never rest, and the watchdog would restart the device.
- **Bluetooth message size.** Each Live Stream packet is 49 bytes (`BT_STREAM_PACKET_SIZE` in [core/biomap_format.h](../firmware/core/biomap_format.h)). ESP32 Bluetooth sends only 20 bytes per message by default, so [bt_cardputer.cpp](../firmware/cardputer/src/bt_cardputer.cpp) raises the limit (the MTU) to 52 bytes.
- **One I2C driver per bus.** See "The Cardputer's shared I2C bus" above. The GSR's own bus uses `M5.Ex_I2C`; with `GSR_OWN_BUS = false` it must use `M5.In_I2C`, never `Wire`.
- **Keep the GPS serial port open all the time.** A sleeping M10Q wakes on any signal on its receive wire. Letting go of the port leaves that wire floating, and the module wakes within seconds (found on the Flipper). So the port is opened at start-up and held until power-off.
- **Pin 46.** M5Unified drives pin 46 high as an output at start-up (it keeps the power on for some other M5Stack devices) and doesn't give it back on the Cardputer. On the ADV, pin 46 is the sound chip's microphone output. [main.cpp](../firmware/cardputer/src/main.cpp) sets it back to an input straight after start-up.
- **C-only features in shared headers.** The Arduino setup compiles our code as C++, which can't read C-only features such as `_Atomic`. Keep those inside `.c` files. Shared headers also need the usual `extern "C"` wrapper.

---

## 4. How each part works on the Cardputer

### Screen and keys

- **Colour menus** ([menu_cardputer.cpp](../firmware/cardputer/src/menu_cardputer.cpp)) **and the calibration wizard** ([cal_wizard_cardputer.cpp](../firmware/cardputer/src/cal_wizard_cardputer.cpp)) are laid out directly for the 240 × 135 screen. Shared colours and header and footer styles are in `ui_theme.h`.
- **The recording screen** ([screen_cardputer.cpp](../firmware/cardputer/src/screen_cardputer.cpp)) reuses the Flipper's: the top bar and Diagnostics come from [core/biomap_screen.c](../firmware/core/biomap_screen.c), laid out in the Flipper's 128 × 64 units and stretched by about 1.9. The rule (written in `biomap_screen.h`): every number going in or out of the drawing calls is in those layout units, including the text width the device reports, which it divides by the stretch. Otherwise right-aligned and centred text would land in the wrong place.
- **The live GSR graph** is drawn natively at 240 × 135, as a smooth curve at 30 frames a second, by `screen_cardputer.cpp` itself.
- **Keys.** The Flipper's six buttons are `;` `.` `,` `/` for the arrows (the keys with arrows printed on them, with or without Fn), Enter or the G0 button on the top edge for OK, and Esc (the `` ` `` key) or Del for Back. The same keys work typed into a serial monitor over USB, which is how `hw_test.py` drives the device.
- **Face down, the screen goes off** ([backlight_cardputer.cpp](../firmware/cardputer/src/backlight_cardputer.cpp)). The motion sensor tells which way up the Cardputer is ([orientation.c](../firmware/cardputer/src/orientation.c)): within about 50° of face down for 0.3 s, the screen goes dark and isn't drawn, and keyboard presses are ignored; turned back over, it comes on at once. Brightness is set only there, from the Backlight setting, Wi-Fi Files and the face-down rule.
- **Enter arms a GPS recording.** In `GPS + GSR`, Enter pressed before the GPS has the time and a settled position (within 10 m by its own figure, or 10 s after the lock) doesn't start a recording but arms one, with a beep and a yellow strip along the bottom of the screen. When the GPS is ready, the fanfare plays and the recording starts by itself, so the device can be put face down straight after pressing Enter. Enter again cancels ([armed_start.c](../firmware/cardputer/src/armed_start.c)).
- **Hold to stop.** The device is carried face down, with the keyboard against a hand or the body, so a single tap must not end a walk. During a recording, stopping needs Enter (or G0), Del or Esc held for 2 seconds, with a bar filling on screen, and leaving `Live Stream` needs Esc held the same way ([hold_to_stop.c](../firmware/cardputer/src/hold_to_stop.c)). Turning face down drops any hold in progress and blocks the keyboard until turned back over (and until any held key is let go). Keys sent over USB act at once, face down or not.

### GSR

All of the GSR logic is shared ([core/gsr_sensor.c](../firmware/core/gsr_sensor.c)): gain switching, the settling waits, the bias check, the 100 ms average (counted back from the newest reading), converting to nanosiemens, the calibration, and spotting when the cuffs are off. The Cardputer adds only the thread and its own I2C bus. The screen's number and graph use the same 100 ms average as the file, which cancels mains hum.

### GSR reading speed

The ADS1115 makes 860 readings a second. The Cardputer collects most of them, about 70 different readings in each 100 ms window, against about 45 on the Flipper (whose 1 ms pause really lasts 2 ms). Two ways could collect every reading exactly once:

- **A precise timer.** The ESP32's hardware timers could read about every 1.2 ms. The ADS1115's own clock can run up to 10 % slow, so a reading would still be missed or read twice now and then.
- **The ADC's ready line.** The ADS1115 can pulse its ALERT/RDY pin each time a reading is ready. Waiting for that pulse gives exactly 860 a second. The board brings the pin to pin 8 of its cable socket, for a wire to EXT pin 3 (G4); no wire is fitted. The firmware would need to turn on G4's internal pull-up (the pin can only pull the line low) and switch the ADC's ready mode on (top bit of Hi_thresh set, top bit of Lo_thresh clear).

Little gain is expected. The measured noise is mostly slow and analogue, not the ADC's own random noise, which averaging already shrinks (`firmware/tests/benchmarks/gsr_hum_sim.c` simulates this). And until the side-by-side walks are done, the Cardputer should read the same way as the Flipper, so any difference is easier to explain. The `gsr_hz` debug column records the real rate in every file.

### GPS

All of the GPS logic is shared ([core/gps_uart.c](../firmware/core/gps_uart.c)): the M10Q's setup commands and checking each reply, sleep and wake, the speed change to 115200, the chip ID, reading NMEA sentences, and the 5-second watchdog. The Cardputer side ([gps_cardputer.cpp](../firmware/cardputer/src/gps_cardputer.cpp)) uses serial port 1 on G13 and G15, with an 8 KB receive buffer, held open from start-up to power-off. Bytes are read on the main loop.

- **When the GPS runs.** At power-up the module is brought up at 115200, its backup clock is read, and it is put straight back to sleep to save battery. It sleeps on the menu and in every mode that doesn't use it. `GPS + GSR` and `Live Stream` wake it, and leaving them puts it back to sleep. While asleep it keeps its clock and satellite data, as long as the power switch is on. The Flipper is different: its GPS keeps running on the menu, and only the modes that don't use it (`GSR Only`, `Diagnostics`, calibration) put it to sleep. It also doesn't read the backup clock.
- **The wake check** ([wake_watch.c](../firmware/cardputer/src/wake_watch.c)). Waking the module means waiting for its first clean byte. The ESP32's serial driver reports a garbled byte separately, before the byte itself can be read, and leaves that report switched off, so `gps_cardputer_port_open()` switches it on. After a report, bytes are ignored for 30 ms. A byte that isn't NMEA text also counts as garbled.
- **Lost bytes.** `gps_rx_drops` counts the times the chip's own receive queue overflowed (the driver doesn't say how many bytes went). A full 8 KB buffer only holds bytes back, so it is a near miss, shown as `gps_full` in the USB log.
- **After a pause.** When a slow moment holds up the main loop, the missed rows are written at once, and the GPS bytes that arrived meanwhile are read a slice at a time between them, so each row gets the position of its own moment ([tick_schedule.c](../firmware/cardputer/src/tick_schedule.c)).

### The clock

The Cardputer has no clock chip, so it loses the time at every power-off. The time comes from the GPS, in UK time: GMT in winter, BST from the last Sunday of March to the last Sunday of October, switching on its own ([clock_cardputer.cpp](../firmware/cardputer/src/clock_cardputer.cpp), [clock_rule.c](../firmware/cardputer/src/clock_rule.c), [clock_local.c](../firmware/cardputer/src/clock_local.c)).

- **At power-up**, from the GPS module's own clock, if it is still running. Our boards have no backup cell for the GPS, so it only runs after a sleep or a reset, not after the power switch was off. The log says `[Clock] set from GPS backup RTC`, and the menu and `GSR Only` have the date and time at once, even indoors.
- **After that**, from the GPS time as soon as the module sends one, fix or not. (The M10Q leaves the time and date out until it believes them.) The clock is set again if it drifts 2 s or more, but only when the GPS time has moved forward since the last look, no GPS bytes are waiting, and two looks in a row agree. So a loose GPS cable, or a long pause, can't pull the clock back.
- **`GPS + GSR` won't start a recording until the clock is set and the GPS has a position.** Enter before then arms the recording (see [Screen and keys](#screen-and-keys)). `GSR Only` records anyway: the file name says `nodate` and the header's start time is 0.
- **File names** start with a recording number kept in the Cardputer's flash memory, for example `0042_2026-11-21_14-32-05` or `0043_nodate`.
- **Across a clock change**, a recording's end time keeps the UTC offset of its start, so a recording over the October change doesn't seem to end before it started.

### Recording and the SD card

The recording file is written by the same shared code as on the Flipper ([core/sd_logger.c](../firmware/core/sd_logger.c)): the row buffer, the `# Integrity` and `# End` lines with their checksum, the 8 MB reserved at the start (saved before the start sound), and `_2`, `_3` on a name clash. The card is built in and can't be taken out while the Cardputer runs, so it is mounted once, at 20 MHz, with ESP-IDF's own card driver (set up as in [M5Stack's firmware for this board](https://github.com/m5stack/M5Cardputer-UserDemo/tree/CardputerADV)). Files are written with the plain file calls.

- **Whole 512-byte blocks.** Every 10 seconds the logger writes up to the last whole block of the file and keeps the rest for next time. The last write before a stop takes everything. The finished file is byte for byte what the Flipper would write.
- **No lost rows after a pause.** The 10 Hz tick runs any missed ticks at once, up to 64 (6.4 s), so no row goes missing and the time column stays right.
- **Settings and calibration** are kept in `biomap.settings` and `biomap.cal` in `/sd/biomapping/`, in the same record formats as the Flipper's ([settings_store.c](../firmware/cardputer/src/settings_store.c)). A save writes a spare `.tmp` file first, then the file itself, then deletes the spare, so there is a good copy on the card at every moment, also when a write fails or the power goes. If the card can't be read at start-up, it is asked again when `Options`, `GSR Audio` or a session opens, and the defaults are never saved over settings that haven't been read yet. If a new calibration can't be saved, the wizard says so and Enter tries again.

#### SD card pauses

Measured on the bench, writing about 12 KB every 10 seconds (one batch): plain writes took 34 ms typically and 87 ms at worst; with 8 MB reserved, 24 and 40 ms; reserved and in whole blocks, 15 and 57 ms. At 40 MHz instead of 25 MHz it was 14 and 16 ms, but that wasn't needed. SD writing didn't change the GSR noise.

Now and then the card itself takes most of a second over the first write of a recording (877 ms was seen). So the logger's writes only copy into a 16 KB queue, and a task on core 0 writes the queue to the card and saves it. [card_writer.c](../firmware/cardputer/src/card_writer.c) decides what is written when, and what happens after a failure; [sd_cardputer.cpp](../firmware/cardputer/src/sd_cardputer.cpp) has the task and the card itself. A slow card never holds up the rows. The task and queue exist only while a recording session is open, so `Wi-Fi Files` and `Live Stream` have that memory. If the memory can't be had, the logger writes directly and the log says so. `sd_peak` in the USB status line and `flush_peak` in the debug columns are the card's own times.

**How long a write may take.** The card may stay busy for 2 seconds before a write counts as failed. Arduino's SD library gives up after half a second, which the first save of a recording comes close to: four recordings had a first save of about 870 ms, probably two waits of about 430 ms each. ESP-IDF's driver would wait 5 seconds, but nothing else can run on that core meanwhile, and after 5 seconds the Cardputer's watchdog restarts it. One write can end in two waits in a row, so 2 seconds each stays below that.

**After a failed write.** The card's file system (FatFs) remembers a failed write on the open file and refuses every later write, move and cut on it, even when the card is fine again. One bad moment would end the recording and leave the 8 MB reserve in the file. So [card_file.c](../firmware/cardputer/src/card_file.c) saves what it can, closes the file, opens it again, goes back to where the good data ends and sends the failed bytes again. The log then says `opened the file again and carried on`. The writing task tries once a second. Stopping a recording waits until the last rows are on the card, giving a card in trouble 5 tries at each step, then cuts the file where the good data ends. If the rows didn't get there, the stop says the recording is incomplete. With a card that has died completely, a stop takes about 16 seconds. The idea of closing and opening the file again comes from [can-logger-esp32](https://github.com/mhmmdbdrhmd/can-logger-esp32), which lost half a recording to the same fault.

**A stuck card.** If the driver gives up in the middle of writing several blocks, the card goes on waiting for the rest and refuses everything else: opening the file again fails, and so does starting a new recording. So before each new recording, and before each new try, the Cardputer asks the card for its status. A stuck card answers "illegal command" or doesn't answer at all, and is started again (`the card was stuck; started it again` in the log). A card that is only busy is left alone, because restarting it then could spoil what it is storing.

**Three small changes to how the driver is used.** After a good write, ESP-IDF's driver asks the card for its status twice and only looks at the second answer. Asking clears the card's errors, so one could be missed. Here the second question gets the first answer again. And for each new file the queue goes back to the start of its memory, so the file's whole blocks begin on 4-byte boundaries and are sent as they are. Otherwise the driver borrows 8 KB for every save and copies them there first.

The third avoids a crash. After a failed write of several blocks, the driver asks the card how many arrived, only for its log. If that short answer comes at the wrong moment (3 of every 8 possible ones), ESP-IDF 5.5.5 writes far past its memory and the Cardputer restarts. [Its newest version](https://github.com/espressif/esp-idf/blob/master/components/esp_driver_sdspi/src/sdspi_host.c) checks for this. Here the question is never asked. No Cardputer is known to have crashed this way: it was found with the pretend card in [test_card_driver.cpp](../firmware/tests/test_card_driver.cpp).

**Speed.** This driver is slower than Arduino's: a 12 KB save takes 21 ms instead of 12.5 ms on average, with the processor at 80 MHz. Saves run in the background every 10 seconds, so it makes no difference to a recording. Why it is slower, and how to get the speed back if it is ever needed: [cardputer_sd_speed.md](cardputer_sd_speed.md).

Checked on a Cardputer on 16 December 2026 with a test build that made card writes fail on request: single failures, several in a row, the driver giving up part-way, and two recordings of 5 and 6 minutes with 104 rounds of random failures between them. Every file came back whole, with a matching checksum. With the reopening switched off, one failed write left an 8 MB file with no ending. A 3.9-second busy card did no harm; 5.6 seconds restarted the Cardputer. The card also started cleanly after 30 plain restarts and 12 in the middle of a recording.

### Live Stream (Bluetooth)

The Cardputer advertises as `Cardputer` with the same service and characteristic IDs as the Flipper. The visualiser's Live tab finds devices by those IDs, not by name, so it connects with no change. Every 300 ms it sends the shared 49-byte packet ([bt_cardputer.cpp](../firmware/cardputer/src/bt_cardputer.cpp)).

- **On only while `Live Stream` is open.** If the phone or browser drops off, advertising starts again so the visualiser can reconnect. Leaving (Esc, held for 2 seconds) disconnects and switches Bluetooth off completely.
- **The bias check** runs on the first connection only, not on a reconnect.
- **About 1 KB lost per visit.** The Bluetooth library never frees its service and characteristic. It would take about 100 visits without a restart to lose 100 KB, so it is left as it is; `hw_test.py` fails if the loss grows. The `[BLE] on` and `[BLE] off` log lines show the free memory.

### Wi-Fi Files

An open hotspot named from the Cardputer's address (two words, such as `scary-cozy`; [device_name.c](../firmware/core/device_name.c)) with a web page at `http://192.168.4.1`, for downloading one recording, all of them as a ZIP, or deleting old ones. The ZIP is streamed straight from the card ([zip_stream.c](../firmware/cardputer/src/zip_stream.c)), with no extra memory or card space. If the card can't be read to the end of its folder, the page shows what there is and says that recordings may be missing, and `Download all` and `Delete all` are refused ([recording_list.c](../firmware/cardputer/src/recording_list.c)). **Wi-Fi never runs during a recording**: its bursts of current sit right beside the GSR circuit, and it drains the battery. It switches off on Esc, or by itself after 10 minutes with no device connected. [scripts/workshop_collect.py](../scripts/workshop_collect.py) collects new recordings from several Cardputers in turn. How to use it: the firmware README.

### GSR Audio

Turns the skin signal into sound through the speaker or headphones, with five soundscapes. It records nothing, uses no Bluetooth or Wi-Fi, and puts the GPS to sleep. The sound rules are plain C and host-tested ([gsr_audio.c](../firmware/cardputer/src/gsr_audio.c)); the screen and sound task are in [gsr_audio_cardputer.cpp](../firmware/cardputer/src/gsr_audio_cardputer.cpp), and the speaker driver that every sound uses is in [speaker_cardputer.cpp](../firmware/cardputer/src/speaker_cardputer.cpp). How to use it: the firmware README.

### CSV format

The same as the Flipper's ([csv_schema.md](csv_schema.md)): `GPS+GSR` files have 11 columns and `GSR Only` files 2, plus the debug columns when Debug Fields is on. There are no radio columns. The `# DeviceName` line says `Cardputer` on every Cardputer, so the header also carries the chip's own MAC address to tell devices apart.

---

## 5. Testing

### Host tests

`./run_tests.sh` from `firmware/` runs everything on a computer: all of `core/` with pretend devices, the Flipper side through fake Flipper headers (`tests/shims/`), and the Cardputer's plain C files (the clock rule, wake check, tick schedule, write queue, ZIP streamer, Wi-Fi Files rules, hold to stop, GSR Audio and the start-up animation) in the `test_cardputer_*.c` files and [tests/test_gsr_audio.c](../firmware/tests/test_gsr_audio.c), [tests/test_card_file.c](../firmware/tests/test_card_file.c) (the recording file after a failed card write), [tests/test_card_writer.c](../firmware/tests/test_card_writer.c) (about 3,000 whole recordings on a card that is slow, fails, gets stuck or dies, with the main loop and the writing task taking turns in a different order each time), [tests/test_settings_store.c](../firmware/tests/test_settings_store.c) (saving settings and calibration with the card failing, or the power going, at every moment), [tests/test_recording_list.c](../firmware/tests/test_recording_list.c) (the Wi-Fi Files list, with the same) and [tests/test_card_driver.cpp](../firmware/tests/test_card_driver.cpp) (ESP-IDF's own SD card driver with a pretend card that can be slow, stuck or dead). How the host tests work: [host_testing.md](host_testing.md).

### On-device tests

[firmware/cardputer/tools/hw_test.py](../firmware/cardputer/tools/hw_test.py) tests a real Cardputer over its USB cable. It restarts the Cardputer before each test, presses keys over the serial port, and checks what it prints. 13 tests run by default: start-up, GSR Only, one Enter is one OK, Diagnostics, GSR Audio, GPS + GSR, a restart in the middle of a GPS session, a 200-key flood during a recording, settings surviving a restart, 8 Live Stream visits, 5 Wi-Fi Files visits, 15 quick sessions (free memory must stay flat), and a 60-second recording. A 14th (a Wi-Fi device that stops reading mid-download) runs only by name, with the computer on the hotspot. The tests turn Sound off and leave it off. How to run them: the firmware README.

What they have shown on the prototype board: about 1,000 GSR reads a second with every I2C read succeeding, in every mode and during the key flood; free memory exactly the same after 15 sessions; the 1 KB lost per Live Stream visit; and one 246 ms card stall in a 60-second recording, caught up with no row lost.

They can't cover the real keyboard (keys over USB skip the keyboard chip), a connected Bluetooth client, a GPS fix (indoors), or GSR accuracy.

### What the measurements show so far (prototype board)

- **Readings agree with the Flipper.** On a 600 kΩ resistor, with everything on battery, the two devices agreed within 0.09 %; on 220 kΩ, within 0.02 %.
- **Noise: about the Flipper's level, with the same board, resistor and power.** On 220 kΩ the Cardputer is 0.6–0.8 nS between its drops, and two Flippers 0.4 and 0.6 nS. On 600 kΩ, once the ADS1115 had its own bus, the Cardputer measured 0.25–0.30 nS (21 November), against 0.33 nS on a Flipper. The same 600 kΩ test on 25 November gave about 0.5 nS, with the clock on G3 or G6 alike; that doubling hasn't been explained. The full account is in [findings/cardputer_gsr_noise_investigation.md](findings/cardputer_gsr_noise_investigation.md).
- **Most of the bench trouble came from the set-up.** The prototype has no power of its own on the Cardputer, so a Flipper or a bench supply powered it over about 20 cm of jumper wires. Powered that way, the reading made sudden jumps, and the extra ground paths gave 10–20 nS errors. The printed board, powered by the Cardputer over short tracks, removes this. Also, a laptop on its charger puts mains hum on its USB ground (a charging MacBook gave about 18 nS of jitter on 1 MΩ), so test with the laptop on battery and only one device plugged in.
- **The heartbeat shows** in the skin reading, as a ripple of about 3 nS at about 80 beats a minute. Separately, on the 47 kΩ resistor, one reading a second sometimes dips by about 2.5 nS; the cause isn't known. Both are far too small to matter: a small skin response is 10–50 nS ([findings/gsr_pulse_observation_2026_11_21.md](findings/gsr_pulse_observation_2026_11_21.md)).
- **No effect on the GSR** from Bluetooth sending, any backlight level, or the recording-start sound. The 200 ms pause after the start sound is long enough.

---

## 6. What's left

### Checks on the Cardputer

These changes haven't been recorded as checked on the device:

1. A full `hw_test.py` run since the GPS changes of 24 November, including the start-up backup-clock read (`[Clock] set from GPS backup RTC`) and a second GPS session waking the GPS from its sleep on the menu.
2. The calibration wizard on the Cardputer, then the 47 kΩ recording and the full resistor sweep, to compare accuracy with the Flipper.
3. One minute of typing during a recording: the GSR shouldn't move.
4. The clock set before the fix. Enter before the fix: the strip and beep, then the fanfare and the recording starting by itself, face down; Enter again cancelling.
5. Recording start, with Debug Fields on: row 0 has `tick_dt_ms` 0 and later rows about 100 ms; the first card write takes well under 100 ms.
6. Outdoors: a cold start (time to first fix), and a long recording, watching `gps_rx_drops` and the slowest card writes.
7. `Live Stream` with the visualiser's Live tab, over several visits.
8. The G0 button as Enter: in the menus, waking the menu screen, arming, starting, and the 2-second hold to stop; nothing while face down.
9. Hold to stop: a quick press doesn't stop a recording, a 2-second hold does, in `Live Stream` too.
10. By ear, with Sound on: the start-up click and menu volume, the louder alert and recording tones, the GSR Audio soundscapes, and Esc in GSR Audio fading out cleanly. No crackle in GSR Audio, and no clicks when a recording starts or stops or when Sound is switched off: the sound chip now powers down and up at those moments. Also whether the speaker in GSR Audio adds noise to the GSR.
11. Start-up: holding Enter through the animation doesn't start a session; the menu's GPS line says "GPS asleep", also after a GPS session.
12. On battery with no computer attached, the once-a-second USB status line doesn't hold anything up.
13. Battery life, now that the GPS sleeps on the menu.

### The last Flipper release

Decided on 28 December 2026: the Flipper app gets one last release, version 2.1.0, and no updates after it. Later changes to the shared code won't reach it, and it needs no more checks. It keeps the radio (EM) scan as it is now.

The public version, 2.0, needs replacing. It was built for Flipper's system software 1.4, and a Flipper updated to 1.5 (October 2026) refuses it with "Outdated App". In the same way, a Flipper still on 1.4 refuses 2.1.0 with "Outdated Firmware" until it is updated.

**Done on the computer** (28 December 2026): read every code change since the last build that ran on a Flipper (`a4781fd`, 23 November), ran the tests, and built it for system software 1.5.1. No fault found.

**Still to check on a real Flipper**, updated to 1.5.1, with Debug Fields and Sound on.

Indoors over USB, with nobody wearing the cuffs:

1. Options: Left and Right step GPS Profile back and forward, and do nothing on Cold Reset GPS, the two calibrations and Diagnostics.
2. `Diagnostics` and `Live Stream` open and close.
3. A short recording in `GPS + GSR + RF`, `GPS + GSR`, `GPS + RF` and `GSR Only`. The files pass the visualiser's `# End` check and have the `# GSR Bias` line (GSR modes) and the `# GPSChipID` line (GPS modes). In the GPS modes, `tick_dt_ms` is 0 on the first row and about 100 after it.
4. The GPS sleeps when it isn't needed: going from `GSR Only`, `Diagnostics` or a calibration to a GPS mode, the log says `Idle: GPS silent (stayed asleep)`.

By hand, on battery:

5. The GSR calibration with the three resistors. Then "Show Current": the R² line fits the screen.
6. Outdoors, a few minutes of `GPS + GSR + RF` with the cuffs on: a sharp breath draws upward, and Up and Down zoom without a click.
7. After a minute on the menu, `GPS + RF` has its position within seconds. While recording, it shows the start time at the top left and four lines of GPS.
8. `Live Stream` with the visualiser's Live tab.

**When they pass:** tag the commit `flipper-v2.1.0` and publish the same file that was checked. In the README, say that it is the last version, that it needs system software 1.5, and that anyone building it themselves should start from the tag, not from `main`: what changes in `main` after the tag is never checked on a Flipper.

**If a later Flipper system won't open it:** build it again from that tag, in `firmware/`: `ufbt update`, then `ufbt`.

`firmware/flipper/` stays in `main` for now, because the shared code's tests are built through it.

### The first printed board

1. Test 4 in the case README: the board's GSR circuit. The zero should fall from about −313 counts on the prototype to under about 10.
2. GSR noise and battery life with the board on the Cardputer's own 5 V.
3. The case: try two spacers in the first print, then order the second. Tests 2 and 3 and the open measurements are in the case README.

### Side-by-side walks

Wear the Flipper and the Cardputer together on real walks, and compare the GSR traces and GPS tracks in the visualiser.

### Later, if wanted

- Faster GSR reading (section 4, "GSR reading speed").
- Typed notes during a walk ([cardputer_notes.md](cardputer_notes.md); hold to stop, its first part, is built).
- Sound level (the `firmware/cardputer_sound/` test firmware). The motion sensor is built in: six columns on every row ([csv_schema.md](csv_schema.md#motion-columns-cardputer)) and the screen off face down.
- A better battery percentage ([todo.md](todo.md)).
- A Cardputer section in the README's Quick Start.
- The CardputerZero (section 7).

### Known quirks, left as they are

- Live Stream loses about 1 KB per visit (section 4).
- Leaving Wi-Fi Files with a device still connected sometimes prints an error line ([todo.md](todo.md)). Harmless so far.

### Open decisions

- **Seeing the screen while the GPS faces the sky.** For now the device is carried GPS side up, and the typed-notes plan works with that.

---

## 7. Later: the CardputerZero

M5Stack's **CardputerZero** has the same size and shape as the Cardputer ADV (84 × 54 mm), but inside it is a Raspberry Pi CM0 running Linux, not an ESP32. It isn't a target now. These notes come from [M5Stack's CardputerZero docs](https://docs.m5stack.com/en/CardputerZero), its [usage guide](https://docs.m5stack.com/en/compute/cardputerzero/usage), and [someone who ran M5Stack's LoRa/GPS Cap on one](https://github.com/oumike/camillia-mt/issues/155). Nothing here has been tried on a real Zero.

**What it could do that the ADV can't** (ideas, looked at on 2026-12-31):

- **Take photos where people react.** The standard version has an 8 megapixel camera. Skin responses arrive a couple of seconds late, so it could keep the last few seconds of video and save them when the signal jumps. Filming strangers would need some thought.
- **Show the results straight after a walk.** It could find the hotspots itself and show a map on its own screen. The full visualiser might be slow, as the Zero has only 512 MB of memory.
- **Show a walk on a big screen**, through its video output. This could be handy in workshops.
- **Turn spoken notes into text without the internet.** Probably slow, so best done after the walk.
- **Use USB things**, such as a better microphone, a memory stick or a mobile internet stick.
- **Run Python tools on the device**, and be fixed or updated over Wi-Fi.

It isn't needed for sound recording, motion, live Bluetooth or Wi-Fi, which the ADV already has. A Bluetooth chest strap should work with the ADV too.

**Advice for now: don't move over.** Keep the ADV for walks, where long battery life and steady recording matter most. If the camera idea is worth trying, buy one Zero just for that. Get the standard version: the Lite has no camera or motion sensor.

**The board should fit.** M5Stack sells the same add-ons for both devices, and its LoRa Cap's GPS uses the same two serial pins as ours (EXT 12 and 14, `/dev/serial0` on the Zero). What would change:

- **5V out starts switched off.** The board gets no power until it is switched on, by the user (Settings > ExtPort) or by our app. The app should switch it on at start-up and check that the ADS1115 answers.
- **Never drive the GPS while the board has no power.** The Pi's serial output (GPIO14) sits at 3.3 V when idle. With 5V out off, it would push up to about 6 mA through R9 (470 Ω) into the unpowered GPS, which u-blox says can damage the module for good ([SAM-M10Q integration manual](datasheets/sam-m10q_integrationmanual.pdf), Table 23). So the app must: leave GPIO14 as an input (and no Linux console on `serial0`) until 5V out is on; only then open the port; and close it and set GPIO14 back to an input before switching 5V out off, or as soon as it sees ExtPort turned off.
- **The ADS1115's pins.** Our board uses EXT pins 13 and 1 for its own I2C bus (G5 and G3 on the ADV). M5Stack's Zero docs list pin 13 as G7 (GPIO7, also `SPI0_CS1`) and pin 1 as `HAT_P0` (GPIO26). Pin 1 can also be switched over to USB, but it is an ordinary pin by default and must stay that way. Check both with a multimeter first, as some labels look swapped (next point). Linux would probably need a software I2C driver (`i2c-gpio`) on them.
- **The serial pin labels look swapped** in M5Stack's Zero docs, probably labelled from the other end. Check with a multimeter before connecting anything. M5Stack also says the Zero doesn't support plugging in with the power on.

**The software** would be a third device folder, `firmware/cardputerzero/`. The shared core suits Linux: I2C through `/dev/i2c-1`, the serial port through `/dev/serial0`, ordinary file calls, pthreads, and `clock_gettime` and `nanosleep` for the clock and waits. The hard parts: Bluetooth goes through Linux's BlueZ, which is quite different (it must still use the same service IDs and 49-byte messages); the 320 × 170 screen's drawing library isn't known yet; and Linux can pause the GSR thread now and then (`gsr_hz` would record it).

**Easier:** the Zero has a battery-backed clock chip, closes files properly when switched off, and installs apps without a computer. **Worse:** it draws about 2.5 W doing nothing, roughly five times the ADV. Its battery is the same size (1,750 mAh), so that works out at about 2½ hours at best, and less with the camera running. Also, Linux has to boot before recording can start.

**Still to check on a real Zero:** how long the battery really lasts; that its screw holes and EXT socket are where the ADV's are; where its camera is (our board might cover it); whether its greater thickness (23.1 mm) and the shape of its back fit the printed case.
