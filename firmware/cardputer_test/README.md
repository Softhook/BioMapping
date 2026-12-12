# Device test (test firmware)

A separate firmware that checks a Cardputer ADV with the Bio Mapping board fitted, one part at a time: screen, keyboard, sound, microphone, motion sensor, SD card, battery, radios, the GSR circuit and the GPS. Each step ends in **pass**, **fail** or **skipped**, and the results are saved to the SD card. It also has a **live readings** screen for long runs and for the case's GPS gap test.

It is not the real firmware. Flash it, test, then flash the main firmware back. It leaves the main firmware's settings, calibration and recordings alone; it only adds its report files to `/biomapping/` on the card.

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: watch what it prints
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`. If it won't connect, hold the G0 button while plugging in USB.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## Wiring

It reads the board the same way as the main firmware: the GSR converter on its own I2C bus (SDA on G5, EXT pin 13; SCL on G3, EXT pin 1), and the GPS on the serial pins (G13 to the GPS's RX, G15 from its TX). The printed board's cable does this. The prototype works too if it is wired the same way.

**Run the laptop on battery while testing.** A laptop on its charger puts a little mains hum on its USB ground, and the GSR input picks it up (a charging MacBook gave about 18 nS of jitter on 1 MΩ). For the same reason, plug only one device into the laptop.

**Prototype on a separate 3.3 V supply only: switch that supply on first and off last.** The Cardputer holds G13 at 3.3 V; with the GPS unpowered, that feeds the GPS through its RX pin, which u-blox warns can damage it. (The printed board takes its power from the Cardputer, so this doesn't arise.)

## The step-by-step test

At start-up, press **Enter** for the test (or **L** for live readings). It takes about 5 minutes. Have ready: headphones, a 1 % resistor between 15 kΩ and 4.7 MΩ (for example 220 kΩ) and the finger cuffs. For the last step, be outdoors or by a window. If it's plugged into a computer, the battery step asks you to unplug it for a few seconds.

**It also runs on a bare Cardputer, with nothing attached.** When neither the GSR converter nor the GPS answers, the six board steps (13–18) are skipped with "no Bio Mapping board found". If only one of the two answers, the board is there and the silent one fails. (A board with its cable unplugged looks the same as no board.) Without headphones or a resistor, press **Esc** at those steps.

The keys during the test:

- **Y** / **N** to answer a question, **R** to see or hear something again.
- **Enter** to go on when a step asks for it. The **G0** button works as Enter too, in case Enter is broken.
- **Esc** (the `` ` `` key) skips a step.
- After a **fail**, the result stays on screen: **Enter** carries on, **R** tries the step again. Passes and skips move on by themselves.

| # | Step | What you do | Passes when |
|---|---|---|---|
| 1 | Screen colours | Watch the screen turn red, green, blue, white, black | You press Y: no lines, spots or patches |
| 2 | Backlight | Watch the white screen dim in four steps | You press Y |
| 3 | Keyboard | Press every key once; each turns green on the on-screen keyboard | All 56 keys seen. A key only counts once it has been seen let go, so a key stuck down never passes: it shows red, and if it stays red it is stuck. If a key is broken, hold Enter or G0 for 2 s to give up (fail, naming any keys stuck down and the keys not seen) |
| 4 | G0 button | Press the G0 button | It is seen |
| 5 | Speaker | Listen for three rising notes | You press Y |
| 6 | Headphones | Plug headphones in and hold them near your ears, Enter, listen. The notes are quieter than the speaker's | You press Y: the notes played in the headphones and the speaker stayed silent (the Cardputer ADV turns its speaker off when a plug is in) |
| 7 | Microphone | Stay quiet for 3 s, then clap twice or say "hello" loudly | The sound is at least 20 dB louder than the quiet, and loud enough. A "flat line" fail means no sound reaches the chip at all |
| 8 | Motion sensor | Lay it flat and still, then turn it over, then stand it on a long side, then on a short end (leaning against something is fine), then shake it | About 1 g lying still (0.9–1.1), then gravity points the other way, then about 1 g on each edge too, then the shake shows in both the turning and the pushing readings. Lying flat only checks one of the sensor's three directions; the two edges check the other two |
| 9 | SD card | Nothing: it writes, reads back and deletes a 1 MB file, timing every write | What is read matches what was written, and no single write took over 2 s. Shows the card size, free space, speeds and the longest pause. (A recording rides out pauses of about 13 s; a good card's worst was 0.9 s, on the first write after start-up) |
| 10 | Battery | On USB: unplug the cable when asked, and leave it out until the step ends (5 s). Not on USB: nothing | It keeps running on its battery and reads 3.3–4.4 V there. On USB the charger holds the battery near 4.2 V, so a worn battery would look fine; unplugged, it has to do the work. If the Cardputer turns off when unplugged, the start menu says so next time: the battery is flat, worn or not connected, or the power switch is off. Use a computer's USB, not a wall charger: the step can't tell a wall charger from no USB |
| 11 | Wi-Fi | Nothing: it looks for networks | At least one network heard |
| 12 | Bluetooth | Nothing: it listens for 4 s | At least one device heard (a phone with Bluetooth on is enough) |
| 13 | GSR converter | Nothing | Found on G5/G3, the 0.5 V bias within 450–550 mV, at least 700 readings a second, no failed reads. Skipped when there is no board at all (see above) |
| 14 | GSR open circuit | Unplug the cuffs, Enter | The reading with nothing plugged in is within ±640 counts of 0 (about 210 nS). The printed board should read under about 25 counts; the prototype read about −313. More than 640 means something is connected or current is leaking into the amplifier. (The calibration wizard allows 2000, which a small leak would pass.) The reading is kept as the zero for steps 15–16 and the live screen |
| 15 | GSR resistor | Put the resistor in the cuff socket, type its value in kΩ (220 for 220k), Enter. It takes 15 to 4700 | It reads within 5 % of what the resistor should give, and steadily: the 100 ms values jump about by at most 15 counts within any second (about 5 nS for most resistors). No calibration is used, only the zero from step 14, so use a 1 % resistor: a 5 % one alone can use up the whole margin. The prototype jumped about 3–5 counts; a laptop charging on the same USB made 1 MΩ jump about 54 (18 nS), so run the laptop on battery |
| 16 | GSR fingers | Plug the cuffs back in and put them on two fingers | Over 300 nS for 2 seconds (fingers usually read thousands) |
| 17 | GPS data | Nothing | Readable data arrives from the GPS, and the GPS answers a command. The data proves the wire from the GPS (to G15); the answer proves the wire to it (from G13), which the main firmware needs to set the GPS up and put it to sleep. It has been tried since start-up, so this fails after a short wait if nothing has come |
| 18 | GPS satellites | Wait outdoors or by a window, GPS side up | A fix. The GPS has been running since start-up, so it may already have one. **Enter** stops waiting: that counts as skipped, with how many satellites it heard |

Steps 14–16 are skipped by themselves if there is no converter, and step 18 if there is no GPS data.

### Results

At the end, a list shows each step's result (**;** and **.** move up and down). The top line counts passes, fails and skips: green only when every step passed, yellow when something was skipped (a skipped step wasn't tested), red when something failed. It starts with **No board** when the board steps were skipped because no board answered. **Enter** opens a step's full details, and **R** there does that step again; the report is then saved again. **Esc** goes back to the start menu.

The report is saved as `/biomapping/test_0001.csv`, `test_0002.csv` and so on, one per run. It starts with the firmware, the device's name (two words such as `scary-cozy`, the same name as its Wi-Fi Files hotspot) and the date and time from the GPS (`unknown` if the GPS never had the time), then one line per step: name, result, details. Get it off with the main firmware's **Wi-Fi Files**, like a recording. It isn't a recording, so don't load it into the visualiser.

The same lines go to the USB serial port as each step ends (`[Test] pass | Keyboard | all 56 keys work`), and the whole report at the end, exactly as in the file. Lines for steps that end while the cable is out (from the battery step on) are lost, but the report at the end has them all.

### Running it from a computer

Keys typed into a serial monitor work like the keyboard: Enter, Esc, Y, N, R, digits and the rest. So a script can drive every step that doesn't need hands on the device. The keyboard step can't be passed this way, but Esc over serial skips it (on the device, the `` ` `` key is one of the keys to test). The battery step needs the cable pulled, so a script should skip it with Esc too.

## Live readings

Press **L** at the start menu. **Esc** goes back.

| Line | What it means | Good result |
|---|---|---|
| Bias, supply | The board's 0.5 V reference, and the 3.3 V supply worked out from it | About 500 mV and 3.30 V. Green inside 450–550 mV, the same window as step 13 |
| GSR | Skin conductance with the zero removed, and the resistance that means | `open circuit` with nothing connected; 1 MΩ reads about 1,000 nS / 1.00 Mohm. Yellow until a zero is set |
| Zero / Noise | Before a zero: the raw open-circuit reading. After: how much the 100 ms values jump about within a second (nS, highest minus lowest), and the saved zero | With a fixed resistor, a few nS at most: step 15 fails above 15 counts, about 5 nS for most resistors |
| reads/s, err, gap, pga | Readings a second, failed reads, the longest gap between two readings, and the converter's range | Close to 1,000/s (it is read about once a millisecond, in its own task as in the main firmware); errors stay at 0; gap a few ms |
| Sats | Satellites used in the fix / heard (with a signal) / in view | Outdoors: used climbs to 8+ |
| Fix / signal | Time from start-up to the first fix, HDOP, and the strongest signal (dB-Hz) | Strongest signal 35+ in open sky; below about 25 is weak |
| Batt, boot | Battery voltage, how many times this program has started, and why it last started | `power on`, `USB` or `software` are fine. `BROWNOUT` (red) means the power dipped and reset it |

The bottom line shows the keys and the time since start-up.

| Key | What it does |
|---|---|
| **Z** | Sets the zero: unplug the cuffs first. It averages for 3 seconds and keeps the result until the Cardputer restarts (the zero belongs to the board, and the Cardputer may be fitted to another). If something is still connected (more than 640 counts, as in step 14), it says "Zero refused" and keeps the old one |
| **G** | The GSR graph: the last 22 seconds, one point every 100 ms. Gaps mean open circuit. Press again to go back |
| **R** | Resets the error count, the longest gap and the key count |

While this screen is open, a CSV line goes to the USB serial port every second. To save it: `pio device monitor | tee live_log.txt`. The columns include `gps_top4_cno`, the mean signal of the four strongest satellites, which the case's GPS gap test uses ([hardware/case/README.md](../../hardware/case/README.md), Test 2).

Things to try:

1. **Zero, then a known resistor.** 1 MΩ across the cuff socket should read close to 1,000 nS.
2. **Keyboard and GSR together.** With a resistor in place, type for a while (number keys, so no key does anything). Noise and errors shouldn't change.
3. **Long run.** Press R, leave it for an hour, then check: errors 0, gap still small, boot count unchanged, keys still respond.
4. **GPS power.** If the boot line ever shows `BROWNOUT`, the GPS's power draw reset the Cardputer.

## If something is wrong

- **"GSR converter not found":** check the cable, that the board has 3.3 V, and (prototype) that SDA and SCL aren't swapped.
- **"no data from the GPS":** nothing is arriving. Check that G15 goes to the GPS's **TX**.
- **GPS "doesn't answer":** its data arrives, but it never answers a command, so what the Cardputer sends doesn't reach it. Check that G13 goes to the GPS's **RX**.
- **GPS data "can't be read":** bytes arrive but make no sense: a wrong speed or a noisy line. It tries 9600 and 115200 in turn by itself.
- **Bias far from 500 mV:** the board's 3.3 V is off, or its bias resistors are wrong.
- **Microphone "flat line":** no sound reaches the chip. Restart the Cardputer and try again; if it stays, the microphone or its wiring is faulty.
- **Start menu says "Last test: off when unplugged!":** in the last run's battery step, the Cardputer turned off when USB came out. Check the power switch is on, charge it on USB for an hour and try again; if it still turns off, the battery is worn or not connected.
- **GSR resistor "noisy":** the reading is right on average but jumps about. First rule out the laptop's charger (run the laptop on battery, only one device on its USB), then look for a loose joint in the cuff socket or the cable.
