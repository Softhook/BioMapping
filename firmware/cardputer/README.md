# BioMapping on the Cardputer ADV

The BioMapping firmware for the M5Stack Cardputer ADV. How it works, and what is still to check, is in [docs/cardputer_port.md](../../docs/cardputer_port.md). It boots into a colour main menu (`GPS + GSR`, `GSR Only`, `Live Stream`, `Wi-Fi Files`, `GSR Audio`, `Options`), includes the full **Options** menu and 4-step **GSR Calibration Wizard**, persists settings and calibration to `/sd/biomapping/` on the built-in SD card, streams live BLE packets to the visualiser's **Live** tab, and draws the live GSR graph and Diagnostics screens through the shared code in [`../core/`](../core/).

The shared code is built straight from `../core/` and `../vendor/minmea/`; nothing is copied into this folder. Our own code and `core/` are built with warnings treated as errors.

## Build and flash

From this folder:

```
pio run -t upload        # flash over USB-C
pio device monitor       # watch the log
```

If `pio` isn't found, use `~/.platformio/penv/bin/pio`. The Cardputer uses its chip's own USB serial port, so flashing resets it by itself; if it ever won't connect, hold the G0 button while plugging in USB.

## Testing on the device

[`tools/hw_test.py`](tools/hw_test.py) tests the Cardputer automatically over the USB cable. It restarts the Cardputer before each test, presses keys over the serial port and checks what it prints. With the GSR board fitted, from this folder:

```
~/.platformio/penv/bin/python tools/hw_test.py            # all automatic tests, about 8 minutes
~/.platformio/penv/bin/python tools/hw_test.py gsr_only   # one test (--list shows them all)
```

Add `-v` to see every line the Cardputer prints. The tests put back any settings they change (Auto-zoom, Debug Fields, Battery Log, Large Interface), and leave their short test recordings on the card. Don't run `pio device monitor` at the same time: only one program can use the port.

## Screen layout editor

[`layout/`](layout/README.md) has a page for laying out the list menus and recording screens on the computer: `python3 layout/editor.py` from this folder. You can step through a preview of the menus and recording screens. The firmware takes their editable positions and sizes from `layout/screens.json` at every build.

## Keys

The Flipper's six buttons are:

| Flipper | Cardputer |
|---|---|
| Up, Down, Left, Right | `;` `.` `,` `/` (the keys with arrows printed on them), with or without Fn |
| OK | Enter, or the **G0** button on the top edge |
| Back | Esc (the `` ` `` key) or Del |

The same keys also work typed into a serial monitor on the computer (`pio device monitor`): `;` `.` `,` `/` for the arrows, Enter for OK, and Esc or `` ` `` for Back. One Enter is one OK, whichever line ending the monitor sends. Keys from the serial monitor act at once, even during a recording (see hold to stop below).

**G0 is a second Enter.** It is easier to find by feel, and does whatever Enter does on every screen, under the same rules: a tap selects, starts or arms a recording, stopping a recording takes a 2-second hold, and face down it does nothing. Wherever this page says Enter, G0 works too.

## Using it

At power-up it loads saved settings and calibration from the SD card. With **Options > Start-up Intro** on, it plays a short animation (about 9 s: space, the Earth, London, a body, then the Bio Mapping 2 logo), opening with a short, quiet chime when Options > Sound is on. Meanwhile it wakes the GPS, reads the time from the GPS module's own clock (if it is still running: see "The clock" below), and puts the GPS straight back to sleep so it doesn't burn power on the menu or while charging. With the intro off, it waits for the same GPS start-up on a simple `Starting GPS...` screen. Once start-up finishes, a big battery picture runs the first battery checks on a quiet screen and shows what it found for a few seconds: `Ready` with the percentage on battery, `Charging`, `Full`, or `Not charging` when the switch needs turning on (`Checking battery` until the first answer). Any key skips the animation; the first battery check cannot be skipped. It then shows the main menu, headed with this Cardputer's own name (such as `scary-cozy`, the same as its Wi-Fi Files hotspot). The line near the bottom gives the number of the last recording (`Last file: 0046`), which goes up by one after each recording and matches the front of the file's name; it only mentions the SD card, in red, if the card can't be used.

The GPS stays asleep on the menu and after every session so it draws no power while idle or charging; opening `GPS + GSR` or `Live Stream` wakes it when needed.

- **`GPS + GSR`** — sets up the GPS module (waking it first if it is asleep), opens the live GSR waveform screen, and records `GPS+GSR` CSV files: the Flipper's 11 columns plus the six motion columns (below).
- **`GSR Only`** — puts the GPS to sleep, opens the live GSR waveform screen, and records `GSR Only` CSV files: the Flipper's 2 columns plus the six motion columns.
- **`Live Stream`** — starts the GPS and GSR sensors and advertises over Bluetooth Low Energy (`Cardputer`) with the visualiser's Live service and notify characteristic UUIDs (52-byte MTU for 49-byte packets every 300 ms). Bluetooth is switched on only while Live Stream is open. Leaving with **Esc** disconnects any phone or browser and switches Bluetooth off completely. Esc has to be **held** for 2 seconds here, as when stopping a recording, because the visualiser is recording what the stream sends.
- **`Wi-Fi Files`** — turns on a Wi-Fi hotspot named with two words, such as `scary-cozy` (each Cardputer has its own; open — no password) and starts a small web server at `http://192.168.4.1` for downloading or deleting `.csv` recordings (one by one or all at once as a streamed `.zip`) from a phone, tablet, or laptop. Expand **Device options** on the page to change the Large Interface, GPS Profile, Super-S, Auto-zoom, Backlight, Screen Timeout, Sound, Debug Fields, Battery Log, and Start-up Intro settings; changes are saved on the Cardputer. Shows a **Join Wi-Fi** QR code first and automatically switches to the **Open page** QR code as soon as a device connects (use Left / Right to switch manually). Wi-Fi is switched off completely when you press **Esc**, or by itself after 10 minutes with no device connected (the screen counts down, e.g. `Off in 9 min`).
- **`GSR Audio`** — puts the GPS to sleep (just like `GSR Only`) and opens a completely separate sound-listening mode (no recording, no Bluetooth, no Wi-Fi) that turns the wearer's skin signal into smooth 48 kHz sound through the built-in speaker or 3.5 mm headphones. Silent until fingers settle on the cuffs:
  - **Left / Right** (`,` / `/`) or **Tab** switches between six soundscapes (`BOWLS` and `CHIMES` ring in a warm hall echo): **`DRONE`** (warm chordal hum), **`BREATH`** (slow ~6-breaths/min ocean surf and chord tide), **`CHORD`** (steady ambient chord whose upper harmonic layers gently open and close without sliding pitch), **`BOWLS`** (soft felt-mallet singing bowls on steady warm notes), **`RAIN`** (natural rainfall with gusts, raindrop impacts and sparse puddle drips), and **`CHIMES`** (delicate plucked pentatonic wind chimes / kalimba).
  - The sound starts from your skin level when your fingers settle. Fresh cuffs read higher and higher for a minute or two, so for the first minute slow changes fade back towards the starting note, while quick ones are still heard. After that the sound moves only when your skin does. Each bit of relaxing goes lower and stays there, with no bottom to hit: halving your skin signal lowers the pitch by one and a half octaves (half that in `BREATH` and `RAIN`). `CHORD` keeps its pitch and changes its brightness instead. To start again from the middle, lift your fingers off the cuffs for a moment; this also starts a new settling minute.
  - **Up / Down** (`;` / `.`, or `[` / `]`) adjusts how strongly the sound responds to GSR changes (`10%`–`150%` in `10%` steps, default `100%`).
  - **`-` / `+`** (`-` and `=`) turns volume down or up in `10%` logarithmic steps (`0%`–`100%`, `6 dB` per step down to a whisper-quiet `-54 dB` at `10%`).
  - **Enter** mutes or unmutes; **Esc** fades out cleanly, stops the sound task and sensor, frees all audio memory, and returns to the main menu (leaving the GPS asleep, as after `GSR Only`).
- **`Options`** — configures and saves:
  - **Large Interface** (`ON` / `OFF`): bigger text for anyone who finds the normal screens hard to read. It belongs to this Cardputer, not the SD card: it is kept in the Cardputer's own memory, through power-offs and flashing.
    - The main menu, Options, the GSR Calibration menu and the `Battery low` question show one item at a time in big text, with no bar along the bottom. Up and Down move through the same items as before (all of them are still there), and Enter does the same. Under an item it shows its setting (in Options), `No SD card` in red under the items that need the card, and `Unplug USB first` under the wizard and the Resistor Test. The top bar is a little taller, with the name and battery in bigger letters; it leaves out the time, which often doesn't fit beside them at that size.
    - `GPS + GSR` shows only what matters on a walk, with no graph: a band across the top (red `RECORDING`, yellow `ARMED`, or grey `Not recording`), the time recorded so far in big figures (`12:34`), the GPS (`GPS 4 m` in green at 10 m or better, yellow when worse, `No GPS fix` in red), and `Finger cuffs off` in red when they are.
    - `GSR Only` keeps its graph, with the reading (`4321 nS`) in big letters above it, a red square and the time recorded so far at the top right, and the graph's zoom and time span in bigger letters. The square blinks orange while a card write is being retried.
    - Live Stream, Diagnostics and the other screens don't change.
  - **GPS Profile** (`PED`, `WRIST`, `VEHICLE`, `STATION`, `SEA`, `BIKE`, `FLIGHT`)
  - **Super-S** (`AUTO` / `OFF`)
  - **Cold Reset GPS** (sends the M10Q a cold-start reset to clear its backup RAM, then puts it to sleep so it can't relearn anything before the next GPS session)
  - **Auto-zoom GSR** (`ON` / `OFF`)
  - **GSR Calibration** (`YES >` / `NO >`) → `Start Wizard`, `Reset to Default`, `Show Current`, `Resistor Test` (see [the Resistor Test](#the-resistor-test), below). USB power makes the readings noisy, so the wizard and the Resistor Test don't start while the Cardputer is powered by a computer or a wall plug: the menu says `Unplug USB to calibrate or test`. A cable plugged in while it is already running on battery usually gives no power, and then can't be seen, so unplug it yourself
  - **Backlight** (`ON` / `DIM`)
  - **Screen Timeout** (`20s` / `60s` / `OFF`): how long the menu stays lit with no key press (recordings never time out; only turning face down turns their screen off)
  - **Sound** (`ON` / `OFF`)
  - **Diagnostics** (opens the live raw/filtered GSR, PGA, worker Hz, and bias voltage screen)
  - **Debug Fields** (`ON` / `OFF`)
  - **Battery Log** (`ON` / `OFF`): saves every battery check to the card (see the battery, below)
  - **Start-up Intro** (`ON` / `OFF`): show or skip the animated start-up screen and chime. GPS start-up still completes before the device continues. Kept in the Cardputer's own memory, through power-offs and flashing.

Inside a session:

- **Enter** starts a recording. In `GPS + GSR`, pressing it before the GPS is ready **arms** the recording: there is a short high beep, and a yellow strip along the bottom says `ARMED: records when GPS ready`. Turn the Cardputer face down and wait: when the GPS is ready, a rising fanfare plays, then the recording starts by itself with the usual start sound. Press Enter again before then to cancel (a low beep, and the strip goes). With the GPS already ready, Enter starts recording at once. Ready means the GPS has locked on and says its position is within 10 m: the first positions after a lock can be 50 m or more out, and they usually settle within a few seconds. If they haven't after 10 seconds, the recording starts anyway.
- To stop a recording, **hold** Enter for 2 seconds: a red bar fills along the bottom of the screen, and the recording stops when it is full. Let go early and nothing stops; a short tap just shows `Hold Enter or Esc to stop`. After a hold has stopped it, the keyboard does nothing until every key is let go. The device is carried face down, with the keys against a hand, so one tap must not end a walk. Files go in `biomapping/` on the card, with the same columns and check lines as the Flipper's, plus the six motion columns. Record on battery: unplug the USB cable before the electrodes go on someone (see [Electrode Safety](../../README.md#electrode-safety)).
- **Up / Down** (`;` / `.`) zoom the GSR graph vertically; **Left / Right** (`,` / `/`) change the time span.
- **Esc** (or Del) returns to the main menu. During a recording it has to be held for 2 seconds too, and then stops the recording and returns to the menu. Leaving a GPS session puts the GPS back to sleep.
- Any other key is counted (`keys` in the USB log), for the typing test.

**The clock.** The Cardputer has no clock chip of its own, so it gets the time from the GPS module. The module keeps its clock running as long as the Cardputer is switched on, even while it sleeps on the menu. Our boards have no backup battery for the GPS, so the clock stops whenever the power switch is off. At power-up the Cardputer reads the module's clock anyway: after a sleep or a reset the menu and `GSR Only` have the right date and time straight away, even indoors. After a switch-off, the time comes from the GPS once it hears its first satellite, which is usually well before a position fix. Times are UK time (GMT in winter, BST in summer, switching automatically), and the clock is set again whenever it is 2 s or more out from GPS time. In `GPS + GSR`, a recording only starts once the GPS has a position and the time is known; pressed before that, Enter arms it (see above). With nothing armed, the fanfare still plays once per visit to the screen, before the first recording there, so you know you can turn the Cardputer over and press Enter. The sounds need Options > Sound on; an armed recording starts either way. GSR Only records anyway; with no time yet, the name says `nodate` instead of a date and the header's start time is 0.

**Face down, the screen goes off.** The Cardputer is carried face down, GPS to the sky, so nobody sees the screen on a walk. When it has been lying within about 50° of face down for 0.3 s, the screen goes dark, its own chip goes to sleep, and it stops being drawn, which saves battery, and the keyboard does nothing at all (keys sent over the USB cable still work). Turned back over, it comes on at once (within 0.13 s: the chip needs that long between sleeping and waking), showing what is happening now; if a key was still being held when it turned over, the keyboard stays quiet until every key is let go. Recording and GPS carry on as before. Wi-Fi Files and the Backlight setting only change how bright the screen is while it is on. The USB log prints `[Screen] off: face down` and `[Screen] on`, and the status line ends `motion_hz=200 face=down` (or `up`, or `tilted` in between). To save battery further, the processor drops from 240 MHz to 80 MHz once start-up is over, and only steps back up to 240 MHz while `Wi-Fi Files` or `GSR Audio` is open (`[CPU] 80 MHz` and `[CPU] 240 MHz` in the USB log), and for the 1.2 s of each battery check on the menu (not in the log); all sensor, serial, SD, USB and Bluetooth clocks keep their normal speeds.

**The battery.** The main menu's top bar shows the battery at the right: its percentage on battery (from a table measured on one Cardputer; red when under 20%, about 3.50 V, with about 5½ hours of face-down recording left), `Charging`, `100%` when the charge has finished, or a red cross and `Turn on` when it is plugged in with the switch off (then it isn't charging). The Cardputer can't ask its charger what it is doing, so it finds out with a short check: for 1.2 s it draws a little extra current (the IR LED and one busy core) and watches the battery reading. On battery the reading dips; on USB power it hardly moves. The rules, and the tests on two Cardputers behind them, are in [the charge detection note](../../docs/findings/cardputer_charge_detection_2026_12_11.md). Apart from start-up, the check runs only on the menu screens (main menu, Options, the GSR Calibration menu and the `Battery low` question), where the GSR sensor is off, so it never touches a recording: every 10 s, or every 1.5 s until it has an answer. During a recording, Live Stream, GSR Audio, Wi-Fi Files or the calibration wizard it doesn't run; back on the menu the picture says it is checking for a few seconds, then gives a fresh answer. A key press stops a check at once, and the key still works. The level last seen with the switch on is kept in the Cardputer's own memory (saved when a recording stops, too), so that plugging in with the switch off can say `Turn on` after a walk. Back on the menu after a walk (or anything else), the percentage is brought up to date at once from a short reading, so Wi-Fi Files never shows the level from before the walk.

**Battery low before a recording.** Choosing `GPS + GSR` or `GSR Only` while the battery picture is red (on battery, under 20%) asks first: a `Battery low` screen, with the battery warning sound (a falling fanfare: the GPS ready fanfare upside down, just as loud), says about how many hours of recording are left (from the percentage: a full battery lasts about 29 hours of recording face down, less with the screen on) and to charge it before a long walk, or to charge it first when an hour or less is left. Enter starts it anyway; Esc goes back to the menu. The same sound plays again each time a recording starts on a low battery, just before the start sound, so it is heard face down too: an armed recording that starts by itself, or a second walk without going back to the menu. The recording still starts. Inside `GPS + GSR` or `GSR Only` the check isn't running, so the reading taken when the last recording stopped decides; straight after switching on, before the first answer, a short reading does. The same goes if it was charging when you opened `GPS + GSR` or `GSR Only`, as the cable may be out by now; so on a charger with a nearly empty battery the sound can still play there. The battery is never read while a recording runs, so nothing warns or stops it if the battery runs down on the way. Nothing asks on the menu on USB power, nothing plays with a computer on the cable, and the sound needs Options > Sound on.

**The menu's screen goes off when left alone:** after `Options > Screen Timeout` (default `20s`, or `60s`, or `OFF` to stay lit) with no key once the battery answer has settled (after at least 60 s when it isn't sure whether the switch is off; never while it is checking or saying `Turn on` after seeing the switch go off), so a Cardputer charging overnight isn't lit all night. Recordings never time out — only turning face down turns their screen off. Any key turns the menu back on and does nothing else; so does turning it face down and back up. A new battery answer turns it back on too, but never face down. The USB log prints `[Screen] off: menu left alone`.

**Left switched on and forgotten, it goes to sleep.** On battery (not plugged in), after an hour with no key press, it switches off the GPS, the motion sensor, the sound chip and the screen and goes into deep sleep. Left on, a full battery would be flat in about a day and a half, and then the GPS board, which stays powered, would keep draining it far enough to harm it. This happens on the menu screens, and in `GPS + GSR`, `GSR Only` or Diagnostics when nothing is being recorded (including a recording still waiting for the GPS), and in `Live Stream` with no phone connected; those are closed the normal way first, without a sound. Turning it face up doesn't count as a key (it does that by itself in a bag), but it never goes to sleep in the first minute after the screen comes on. The hour starts when the USB cable comes out, and starts again whenever a screen becomes one that may sleep: when a phone drops out of Live Stream, or a recording stops by itself after a card fault. Away from the menu, and before the first battery check has an answer, only a computer on the USB cable keeps it awake: on a wall charger it goes to sleep after the hour, and carries on charging. Never during a recording, in Live Stream with a phone connected, in GSR Audio (someone may be listening), the calibration wizard or the Resistor Test, or while Battery Log is on (so a run down on the menu can still be measured). Wi-Fi Files turns itself off after 10 minutes with no device connected, and the hour on the menu starts then. Any key or the G0 button wakes it, and so does switching it off and on; each way it starts up from the beginning. Asleep it still uses a little, so switch it off when you're done. The USB log prints `[Sleep] Going to sleep` and, at the end of the next start-up, `[Sleep] Woke: key` (or `G0`). For testing over USB, Ctrl-Z sends it to sleep for 5 s wherever it may sleep (`hw_test.py sleep` and `sleep_session`).

**Battery Log** (Options) saves every check (at start-up and on the menu) to `battery_NNNN.csv` next to the recordings, one file per power-on, for generating each unit's battery curve. Wi-Fi Files lists them with the recordings. It stays on or off across power-offs. The status line on USB always ends with the last answer and reading, e.g. `batt=charging batt_mv=4102`.

**Motion columns.** Every recording also has the motion sensor's six averages for each row: the pull along its three directions (`ax_mg`, `ay_mg`, `az_mg`, in thousandths of gravity) and the turning around them (`gx_dps`, `gy_dps`, `gz_dps`, in degrees a second). They come after the mode's own columns and before any debug columns. Each covers all the time since the row before. See [Motion Columns](../../docs/csv_schema.md#motion-columns-cardputer) for the details, and [motion_sensing.md](../../docs/motion_sensing.md) for why these six. The sensor is read directly, not through M5Unified. If it isn't found at start-up, the USB log says so, recordings have no motion columns, and the screen stays on face down.

**File names.** Every recording gets the next recording number, then its start date and time: `biomap_0042_2026-11-21_14-32-05.csv`, or `biomap_0043_nodate.csv` with no GPS time. The number goes up by one for every recording and is kept in the Cardputer's own memory, so it carries on after the card is emptied. That is how the Wi-Fi Files page always lists the newest recording first, dated or not. Files from before the numbers are listed below all numbered ones. A name already on the card gets "_2", "_3" and so on, so nothing is overwritten.

## Getting the files off

The SD card stays inside the Cardputer. To get the files onto a computer, phone or tablet, choose **Wi-Fi Files** on the main menu:

- Scan the first QR code to join the Cardputer's Wi-Fi network. To join by hand instead, pick the name the screen shows (two words, such as `scary-cozy`) in your Wi-Fi list; there is no password.
- Once connected, most phones and laptops pop up the file page by themselves, like a café Wi-Fi sign-in page. You can see and delete files there.
- A Mac's or iPhone's pop-up can't save files: press **Open in browser to download** and the page opens in your normal browser. If it doesn't, click **Done** (you stay on the Cardputer's Wi-Fi) and type `192.168.4.1` into your browser.
- The screen also switches to a second QR code for `http://192.168.4.1` (you can also switch between the two QR codes with Left / Right).
- Open that address in your browser (Chrome, Safari or any other) to download individual `.csv` files, tap **Download all** for a single `.zip` of every recording, or delete old files. The page shows the Cardputer's name (such as `scary-cozy`) at the top, so you can tell which device you're on, its battery level (red under 20%, as on the Cardputer) and firmware version, and lists the recordings by day with their start time. (With more than 256 recordings the page lists only the newest 256, but the ZIP still has all of them.)
- To choose where downloads are saved, turn on **Ask where to save each file before downloading** in Chrome's settings (under Downloads). Chrome then opens the folder you used last time.
- On a Mac or Linux computer, `python3 scripts/workshop_collect.py --web` opens a page with a **Choose folder** button that copies every new recording straight into that folder. It joins the Cardputer's Wi-Fi by itself, skips recordings already in the folder, checks each file's checksum, and then switches the computer back to its usual Wi-Fi. It remembers the folder and Wi-Fi name for next time. Without `--web`, the same script does this in the terminal (`-o` sets the folder).
- Press **Esc** when done to stop the server and turn Wi-Fi completely off before recording. If you forget, it turns itself off after 10 minutes with no device connected.

## The Resistor Test

`Options > GSR Calibration > Resistor Test` checks how true the GSR readings are. You connect 20 known resistors one at a time, 6 kΩ to 9 MΩ, and it saves how far out each one reads. Use 0.1 % resistors, calibrate first, and run it on battery with nothing plugged into the USB socket. A whole test takes about 5 minutes of measuring, plus the time to change resistors.

The values suit a programmable resistor board, where jumpers pick the 1k, 10k, 100k and 1M digits: 6k, then 10k, 15k, 20k, 30k, 50k and 70k, the same again ten times higher, then 1M, 1.5M, 2M, 3M, 5M, 7M and 9M. Each needs only one jumper, or two for 15k, 150k and 1.5M.

It starts with one step that uses no resistor, **leads**: the leads (and the resistor board, if you use one) plugged in as for the rest of the test. It should read 0 nS. If it doesn't, the leads or the board's own zero add an error to every resistor's reading too. It can read below 0, which a recording never does.

6 kΩ is there to show how the sensor does far above skin: it reads 167 µS, about eight times more than skin usually does. Pass over any step with **Right** if you don't have the resistor.

1. With the leads in and no resistor, press **Enter** and take your hands away.
2. For each resistor, connect the one the screen asks for and let go. When the reading is within 10 % of the right value and has held steady for 2 seconds, two rising notes say it has started by itself. It waits 2 seconds more, then averages 10 seconds of readings. Fingers conduct a little, so it may not start while you are still holding the resistor.
3. A sound says it has finished, and the screen asks for the next one. If the reading is more than 10 % out (or 20 nS, with no resistor), unsteady, or the sensor had a fault, it asks: **Enter** to try again, or **Right** (`/`) to keep it. A kept one is marked in the file.
4. **Left / Right** (`,` / `/`) pick another resistor, to measure one again or pass one over. **Esc** stops a measurement, or ends the test early.
5. **Enter** starts a measurement by hand. It is needed for a resistor that reads more than 10 % out, for one you have already measured, and after stopping one with **Esc** (unless you disconnect it first).
6. At the end it shows the worst errors, and what it read with no resistor. **Enter** saves the file, such as `gsr_test_scary-cozy_0001.csv`, in `biomapping/` on the card. Download it with Wi-Fi Files.

The top of the file says which Cardputer it was (its name and address), its processor and firmware, which GPS module is on the board, the sensor's health, the calibration in use, the battery, and when the test was done. (The date is `unknown` if the GPS hasn't set the clock since power-on.) The columns are described in [the CSV notes](../../docs/csv_schema.md#resistor-test-files-cardputer).

To draw the graph, on a computer, from the repo's main folder:

```
python3 scripts/make_error_svg.py gsr_test_scary-cozy_0001.csv
```

This makes `gsr_test_scary-cozy_0001.svg` next to it, which opens in any browser.

## Files

| File | What it does |
|---|---|
| `src/main.cpp` | Start-up, the main loop, and where keys from the keyboard and USB serial go |
| `src/battery_cardputer.cpp` | The battery: the big start-up battery view, when checks run on the menu, the menu's screen timeout, and the remembered level |
| `src/battery_log_cardputer.cpp` | Battery Log (`Options > Battery Log`): writes each test to `battery_NNNN.csv` on the SD card |
| `src/battery_rules.c` | How each battery check becomes an answer: on battery, charging, full, or the switch off (plain C, host-tested) |
| `src/sleep_cardputer.cpp` | Deep sleep when left alone for an hour on battery (menu, or a session not recording): everything off, wakes on a key or G0 |
| `src/load_test.cpp` | The battery check itself: the extra load switched on and off, and the readings. The only file that reads the battery; it refuses during a recording |
| `src/battery_icon.cpp` | The battery pictures: the small one in the header and the big start-up one |
| `src/splash_cardputer.cpp` | Animated start-up screen (space -> 3D Earth -> London -> body -> Bio Mapping 2 logo & title) opening with a chime, shown while the GPS starts and its backup clock is read |
| `src/splash_anim.c` | Easing curves, timeline, 3D globe projection, simplified continents, and favicon waveform path (plain C, host-tested) |
| `src/splash_chime.c` | The start-up chime (plain C, host-tested) |
| `src/menu_cardputer.cpp` | The colour main menu, Options and GSR Calibration menus, normal or large; opens and closes Wi-Fi Files and GSR Audio |
| `src/large_ui_cardputer.cpp` | The Large Interface setting (`Options > Large Interface`), kept in the Cardputer's own memory |
| `src/cal_wizard_cardputer.cpp` | The 4-step GSR Calibration wizard screen, run without blocking the main loop (the steps are shared, in `core/cal_wizard.c`) |
| `src/resistor_test.c` | The Resistor Test's steps, its checks on each reading, and the file it saves (plain C, host-tested) |
| `src/resistor_test_cardputer.cpp` | The Resistor Test's screen, its sensor readings, and the details of this Cardputer for the top of the file |
| `src/screen_cardputer.cpp` | The shared recording screen (`core/biomap_screen.c`) stretched to 240 × 135 with colour accents and a native 30 FPS smooth GSR spline graph |
| `src/bt_cardputer.cpp` | Bluetooth Low Energy Live Stream server and 49-byte packet notifications for the visualiser's Live tab |
| `src/wifi_files_cardputer.cpp` | Open Wi-Fi hotspot (no password), web server, QR code screen, and single/ZIP CSV downloads |
| `src/recording_number.cpp` | The recording number at the front of every file name (kept in the Cardputer's flash) |
| `src/recording_list.c` | The list of recordings for Wi-Fi Files, newest first, and whether the whole card could be read (plain C, host-tested) |
| `src/wifi_files_rules.c` | CSV filename checks, newest-first name order, hotspot name/QR formatting, JSON escaping, DOS timestamps, and the Apple sign-in pop-up rules (plain C, host-tested) |
| `src/zip_stream.c` | Single-pass uncompressed ZIP streamer with exact upfront size and CRC-32 (plain C, host-tested) |
| `src/settings_cardputer.cpp` | The settings and GSR calibration in use |
| `src/settings_store.c` | Keeping `biomap.settings` and `biomap.cal` in `/sd/biomapping/`, whatever the card does (plain C, host-tested) |
| `src/session_cardputer.cpp` | The device functions for the shared session, and its 10 Hz tick |
| `src/gsr_cardputer.cpp` | The GSR thread, reading the ADS1115 through M5's I2C driver |
| `src/gps_cardputer.cpp` | The serial port to the M10Q, held from start-up to power-off; start-up and backup-clock read, sleep for non-GPS modes, the wake-up check, and Cold Reset GPS |
| `src/clock_cardputer.cpp` | The clock, set from the GPS module's backup clock at start-up and from GPS time after that, in UK time |
| `src/clock_local.c` | UK local time and keeping the start's UTC offset across a recording (plain C, host-tested) |
| `src/clock_rule.c` | When the clock is set from GPS time (plain C, host-tested) |
| `src/tick_schedule.c` | The 10 Hz tick schedule, catch-up after a stall, and GPS byte slicing (plain C, host-tested) |
| `src/wake_watch.c` | The wake-up wait's "first clean byte" check (plain C, host-tested) |
| `src/sd_cardputer.cpp` | The SD card, written in whole 512-byte blocks from a task of its own (so a slow card never holds up the GSR) |
| `src/card_driver.c` | The commands sent to the card: no missed write errors, no crash after a failed write, and starting a stuck card again (plain C, host-tested) |
| `src/card_writer.c` | When queued bytes go to the card, when a failed write is tried again, and when to give up (plain C, host-tested) |
| `src/card_file.c` | The recording file, and opening it again after a failed card write (plain C, host-tested) |
| `src/write_queue.c` | The queue of bytes waiting for the card (plain C, host-tested) |
| `src/cues_cardputer.cpp` | The Flipper's sounds |
| `src/speaker_cardputer.cpp` | The sound chip (ES8311), driven directly: muted between menu sounds, and fully off during a recording and whenever Sound is off |
| `src/speaker_dsp.c` | Making the beeps, and loudness (plain C, host-tested) |
| `src/gsr_audio.c` | Standalone 48 kHz GSR audification: footstep filter, pitch that follows the skin signal without limits or drift, sensitivity scaling, hall echo for `BOWLS` and `CHIMES`, and the `DRONE`, `BREATH`, `CHORD`, `BOWLS`, `RAIN`, and `CHIMES` soundscapes (plain C, host-tested) |
| `src/gsr_audio_cardputer.cpp` | Standalone `GSR Audio` screen, its 48 kHz sound task on core 0, sensitivity (`10%`–`150%`) and logarithmic `10%` volume controls |
| `src/motion_cardputer.cpp` | The BMI270 motion sensor: set up at 200 readings a second, emptied every 20 ms from the main loop |
| `src/motion_sums.c` | The running sums behind each row's six motion averages (plain C, host-tested) |
| `src/orientation.c` | Face up, face down or tilted, with the 0.3 s hold (plain C, host-tested) |
| `src/backlight_cardputer.cpp` | The screen's brightness: off face down or when the menu is left alone (its chip asleep too), full for Wi-Fi Files, otherwise the Backlight setting |
| `src/cpu_cardputer.cpp` | Switches the processor between 80 MHz (menus, walks, Live Stream) and 240 MHz (start-up, Wi-Fi Files, GSR Audio, battery checks) at quiet mode boundaries (`cpu_speed.h` has the host-tested rule) |
| `src/hold_to_stop.c` | The 2-second hold that stops a recording from the keyboard, and ignoring keyboard presses while face down (plain C, host-tested) |
| `src/armed_start.c` | When the GPS is ready, Enter arming a GPS recording that starts then, and when the fanfare plays (plain C, host-tested) |
| `src/keys.cpp` | The Cardputer's keys and G0 as the Flipper's six buttons, reading the keyboard chip (TCA8418) directly |
| `src/tca8418_keys.c` | Which keys are down, from the keyboard chip's press and release events (plain C, host-tested) |
| `src/button_debounce.c` | The G0 button's debounce (plain C, host-tested) |
| `src/status_log_cardputer.cpp` | The once-a-second status line on USB, which `tools/hw_test.py` reads |
| `src/device_cardputer.cpp` | This Cardputer's own name (`scary-cozy`) for the menu and the hotspot; its header has the device type and firmware text used in recordings, Bluetooth and the Wi-Fi Files page |
| `src/core_fatal.cpp` | What happens when the shared code stops on a broken rule |
| `tools/hw_test.py` | Automated tests on the real Cardputer over USB (see "Testing on the device") |
