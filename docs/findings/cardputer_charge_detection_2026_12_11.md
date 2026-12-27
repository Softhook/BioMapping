# Can the Cardputer tell whether it is charging? (11 December 2026)

## The question

The Cardputer ADV has a power switch. It only charges its battery with the
switch **on**. With the switch off and USB plugged in, it still runs (USB
powers it), but the battery is cut off and doesn't charge. So it is easy to
leave it "charging" overnight and find it no fuller in the morning.

Can the firmware tell, on its own, whether it is really charging? And can it
show that on the screen, then turn the screen off for the night?

## The short version

- **There is no direct signal.** The charger chip has "charging" and "full"
  outputs, but they aren't connected to anything. Nothing tells the
  processor that USB power is there either. M5Stack's own documentation says
  the Cardputer "cannot read battery charging status".
- **Three clues work instead, in software alone:**
  - **The level.** The battery reading is taken on the charger's side of the
    switch. With the switch off and USB in, it reads the charger's own
    output, 4.15–4.3 V, whatever the battery holds. With the switch on it
    reads the real battery.
  - **The dip.** Make the Cardputer draw a little more current for a moment
    and watch the battery reading. On battery it dips by 13–21 mV
    (thousandths of a volt). On USB power, from a computer or a wall plug, it
    usually moves only 1–7 mV, because USB is feeding the load, not the
    battery. The dip also changes with the voltage: see
    [The dip follows the voltage](#the-dip-follows-the-voltage-27-december).
  - **The direction.** Charging makes the reading rise; on battery it is
    flat or falls. This settles the dips that land in between.
- **Together they give a clear answer** in almost every case: on battery,
  charging, or switch off. A test firmware showed this on the screen and
  logged it ([firmware/cardputer_battery/](https://github.com/Softhook/BioMapping/tree/1f2e250a956824f700be0c79e9462aa680845fd6/firmware/cardputer_battery),
  since removed: the main firmware now does both, with Options > Battery Log
  for the logging). It answers within a few seconds of a change.
- **One gap remains:** on USB power with a high reading, a full battery and
  a switch that is off look the same. The firmware can only tell them apart
  if it saw the switch go off, or saw the battery low earlier.
- **FULL now means the charger has stopped.** Overnight, both Cardputers
  charged to about 4.2 V in about 3 hours. When the charger stopped, the
  reading fell about 10 mV and stayed down; logger 0.4 says FULL on that
  fall. Earlier versions said FULL at 4.08 V, about four-fifths full. See
  [Test 7](#test-7-an-overnight-charge-on-both-12-december).
- **Other Cardputer firmware don't solve it either.** The two that try to
  show charging (Bruce and Meshtastic) would get the power switch backwards
  on the ADV. See
  [What other Cardputer firmware do](#what-other-cardputer-firmware-do).
- **A surprise:** plugged in while it is already running on its battery,
  the Cardputer doesn't charge at all, and a computer can't see it.
  Switching off and on again fixes it. So the way to charge is: **switch
  off, plug in, switch on.**
- **A second Cardputer gave the same answers** and the same voltages, within
  0.01 V. But twice its dip came close to the old 10 mV dividing line, once
  on each side. In both cases whether the reading was rising or falling
  still told the truth, so the direction is now the third clue.

## Where things stand (12 December)

### The firmware

Battery logger 0.7, in
[firmware/cardputer_battery/](https://github.com/Softhook/BioMapping/tree/1f2e250a956824f700be0c79e9462aa680845fd6/firmware/cardputer_battery), a
separate test firmware. It was removed on 13 December, once Options >
Battery Log in the main firmware did the same logging; the link goes to its
last version. Since 12 December the main Bio Mapping firmware has
the same check on its menu, built from the same rule files (see
[In the main firmware](#in-the-main-firmware)); not yet tried on a
Cardputer.

- The screen shows a battery picture at the top right and, for 3 s at
  start-up, a big one with a plain message: on battery (with the
  percentage), battery low, charging, full, or not charging (turn the
  switch on). See [Test 8](#test-8-battery-pictures-and-a-slow-start-12-december).
  Then it turns itself off.
- It answers about 3 s after start-up, and within a few seconds of plugging
  in, unplugging or the switch. Each test takes 1.2 s.
- It says FULL when the charger has really stopped, and the screen doesn't
  wake for that (see [Test 7](#test-7-an-overnight-charge-on-both-12-december)).
- Switched on already plugged in and nearly full, it says FULL? at first,
  then CHARGING once it sees a steady rise, after 15 minutes at the
  soonest (see [Logger 0.7](#logger-07-a-steady-rise-turns-full-into-charging-12-december)).
- It saves a row every 10 s to `/sd/biomapping/battery_NNNN.csv`, a new file
  each power-on, for each Cardputer's own battery curves.

### What has been shown

On two Cardputers (BioMapping-2C6C and BioMapping-9158, neither with the
Bio Mapping board), on a Mac, a USB hub and a wall charger:

- With the switch off on USB, the reading is the charger's own output:
  a steady 4.15–4.16 V on both on 11 December, but a jumpy 4.28–4.30 V on
  BioMapping-9158 on the morning of the 12th. Why it changed isn't known.
- The dip tells the battery (usually 10–21 mV; 9–10 mV on BioMapping-2C6C
  with the screen on) from USB power (usually 1–5 mV).
- Charged overnight from half full, both reached about 4.2 V in about
  3 hours, then the charger stopped by itself and didn't start again.
- Plugged in while running, neither Cardputer charges and a computer can't
  see it. To charge: switch off, plug in, switch on.

### Running now

Both Cardputers run logger 0.6 (see
[Logger 0.6](#logger-06-three-fixes-from-a-review-12-december)), in its
tidied form with the rules in their own file (6466f81). BioMapping-9158
ran a temporary build for a few minutes to compare 80 and 240 MHz
([Test 9](#test-9-the-test-at-80-mhz-12-december)), then went back to
0.6. Neither has yet been watched through a whole charge: the
end-of-charge rule was only played back over the logs of the night
before. Logger 0.7 is built and tested on the computer, not yet flashed.

### FULL: fixed in logger 0.4

Loggers 0.1 to 0.3 said FULL once the reading passed 4.08 V on USB power.
While charging, that is only about four-fifths full: the reading sits up to
0.1 V above the battery's own level, and the charger carries on to 4.2 V.
The overnight charge showed what the end really looks like (see
[Test 7](#test-7-an-overnight-charge-on-both-12-december)), and logger 0.4
uses it:

- **CHARGING until the charger stops.** FULL once the reading has fallen
  7 mV below its highest point (at 4.15 V or more), or hasn't climbed 3 mV
  in 30 minutes.
- **No screen wake between CHARGING and FULL.** It still wakes for answers
  that need something done, such as ON BATTERY and SWITCH OFF.

### Open questions

- **Does the load test cut charging short on a weak supply?** Not on the
  wall charger: with the fast test, charging ran to 4.21 V, as it did with
  the slow one (see [Test 7](#test-7-an-overnight-charge-on-both-12-december)).
  A USB hub, which gave dips of 6–7 mV while charging, hasn't been tried
  for a whole charge.
- **The end-of-charge rule comes from one night.** Logger 0.6 needs
  watching through a real charge, ideally on another charger too.
- **The switch flipped while plugged in** (logger 0.6's first fix) has only
  been played back over old logs. Flipping it on a Cardputer that is
  plugged in and nearly full should give "Turn on", then "Charging" when
  switched back.
- **Why plugging in while running fails** is still a theory (power leaking
  backwards onto the USB 5 V wire). Measuring 5VI to GND on battery, with
  nothing plugged in, would confirm or rule it out.
- **Full, or switch off?** On USB power with a high reading, it can only tell
  them apart if it saw the change happen, saw the battery low earlier, or
  (logger 0.7) sees a steady rise. A wire from the battery's + pad to a
  spare input would close this gap.
- **Does the charger start at all when switched on nearly full?** Two logs
  at about 97% (4.11 V) look like it doesn't (see
  [Logger 0.7](#logger-07-a-steady-rise-turns-full-into-charging-12-december)).
  If so, FULL? there is the right answer.
- **The battery percentage** needs each Cardputer's own curve, from a full
  discharge run.
- **Testing without someone there** needs a USB hub that really switches
  its ports' power. The hub tried only cuts the data.

### In the main firmware

**Built on 12 December, not yet tried on a Cardputer**
([battery_cardputer.cpp](../../firmware/cardputer/src/battery_cardputer.cpp)).
What it does, item by item, is under "What was built" below; the plan and
the reasons follow first. The rule files (`battery_rules.c`, `load_test.cpp`,
`battery_icon.cpp`) moved to `firmware/cardputer/src/`, and the logger
builds them from there, so there is one copy. Two things were added on the
way, at the user's request: the big battery view shows at start-up (after
the start-up animation, which came back on 12 December with the first
checks running between its frames), and Options > Battery Log saves every
check to `battery_NNNN.csv`, in the logger's columns.

The plan (12 December): **run the load test only on the menu screens.**
Everywhere else something is measuring or busy, so the test waits:

| Mode | What is running | Load test |
|---|---|---|
| GPS + GSR, GSR Only (recordings) | GSR sensor | No |
| Live Stream | GSR sensor and Bluetooth | No |
| Calibration wizard | GSR sensor, measuring the reference resistors | No |
| GSR Audio | GSR sensor and speaker | No |
| Wi-Fi Files | Wi-Fi radio, which would swamp the dip | No |
| Main menu, Options | Nothing: the GSR sensor is switched off | Yes |

On the menu the GSR sensor isn't running at all, so the test can't touch
any recorded data. The test switches about 40 mA on and off every 100 ms,
the same rhythm the GSR is read at, and the main firmware already times its
screen redraws to the GSR readings because screen activity disturbs them.
So keeping the test away from the GSR sensor is the safe choice, rather
than checking how much it shows.

It costs very little. But a Cardputer can charge during a recording:
plugging in while running doesn't charge, but one plugged in first and
then switched on charges the whole time, Live Stream at the laptop
included.

**Decided (12 December): the recording screens don't show the battery.**
Their top bar is already full (the GPS badge, the time and the GSR
reading). The battery shows on the menu only. Back on the menu it shows
"checking" for about 3 s, then a fresh answer.

It also means the main firmware's own changes during a walk (Wi-Fi, sound,
the GPS waking) can't look like plugging in or switching, and there are
fewer conditions to measure the dips in.

Still to check on a Cardputer (it moved over before these were done):

- A whole charge on logger 0.6, and the switch flipped while plugged in
  (see [Open questions](#open-questions)).
- How long the battery takes to settle after a real walk (item 2). Until
  it is measured, rising is ignored for a generous 15 minutes.
- The dips once more with the Bio Mapping board fitted (item 3).

What had to be solved for the move (each is built; see "What was built"):

1. **A break between tests must start the check again,** as at power-on,
   remembering only whether the switch was on (agreed 12 December). The
   rules compare each test with the last one, and in the main firmware the
   last one can be from before a walk, a Live Stream or Wi-Fi Files.
   Played through the logger's rules with made-up readings: charging above
   4.08 V, 40 minutes of Live Stream while plugged in, the reading 35 mV
   higher afterwards: it said "Turn on" while charging. Charging near the
   top, 30 minutes away: it said "Full" at once, and stayed "Full" while
   still charging. Fix: a "start again" step in the rules for when the
   menu comes back. It forgets the old readings, the 30-minute climb timer
   and the charge's highest point. It keeps what is known about the
   switch: forgetting that too would make a Cardputer charging near the
   top say "Full", as it can at power-on. Build it in the logger first,
   and add both stories to tests/test_battery_rules.c.
2. **A drop in current on the menu must not look like charging.** On a
   Cardputer whose battery dip sits in between the two bands
   (BioMapping-2C6C), a rise of 1.5 mV a minute means USB power. After a
   walk the battery recovers; on the menu, Cold Reset GPS puts the GPS to
   sleep and the Backlight option can go to DIM. Each makes the reading
   rise a little. In made-up stories a rise of 5–8 mV was enough to say
   "Charging" on battery, and it never went back: on the menu the battery
   falls well under 1.5 mV a minute. (The sizes of those rises are
   guesses.) Fix: empty the direction's points after any key press and
   whenever the menu comes back, and ignore "rising" for a while after a
   recording, Wi-Fi Files or GSR Audio. Measure how long the battery
   recovers after a real walk; without that, about 15 minutes. A generous
   wait costs little: a rising reading is only needed for an unusual case,
   a Cardputer charging with a dip in between the bands, and that can
   wait. Build it in the logger first, with host tests.
3. **Run the test at 240 MHz (agreed 12 December), then drop back to
   80 MHz.** Otherwise the battery dip shrinks. The dip lines
   (7 and 12 mV) come from the logger at 240 MHz. The main firmware's menu
   runs at 80 MHz, and there the battery dip was about 3 mV smaller (see
   [Test 9](#test-9-the-test-at-80-mhz-12-december)). BioMapping-2C6C's
   battery dip is only 9–10 mV with the screen on, and the main firmware's
   screen is always on face up, so at 80 MHz it would land on or under the
   7 mV USB line. Switching to 240 MHz for the test's 1.2 s keeps the lines
   as measured. The GPS is awake on the menu after start-up, drawing
   current four times a second, which could blur the dip by a mV or two:
   measure once more with the Bio Mapping board fitted.
4. **Stop the test the moment a key is pressed, without losing the key:**
   load off at once, and that test is thrown away. Then the load is always
   off before a recording starts, and the menu never feels stuck for the
   1.2 s a test takes. The logger reads the keyboard during a test, which
   uses up the key press; in the main firmware the menu would then never
   see it. Instead, watch G11 (the keyboard chip holds it low while keys
   wait; see keys.cpp) and keys typed over USB, and leave them for the menu.
5. **Keep the motion sensor and the status line going during a test.** A
   test holds up the main loop for 1.2 s. The motion sensor only keeps
   about 0.85 s of readings, and the status line comes once a second. The
   start-up check in tools/hw_test.py watches the menu for 4 s right after
   start-up, when the first tests run, and would fail on both.
6. **Turn the screen off on the menu the way the logger does (decided
   12 December).** The main firmware has no screen timeout: face up, the
   screen stays on, so charging overnight would leave it lit all night.
   Off once the answer has settled, any key wakes it. The face-down rule
   comes first: never wake the screen face down.
7. **Save the battery level once when each recording ends,** not during
   it: writing to the chip's own memory briefly pauses the processor. Then
   "Turn on" works after a walk. Like the logger, it should forget the
   saved level after a flash, as another firmware may have run in between.
8. **One battery percentage.** The menu header and the Wi-Fi Files page
   each take one quick reading through M5Stack's own call; they should use
   the same averaged reading as the battery picture.

Smaller things for the build, with nothing to decide:

- Keep one copy of `battery_rules.c`, in `firmware/cardputer/src/` beside
  the other plain-C rule files, and build the logger from it. (The Flipper
  build lists its files by name, so it won't pick it up.)
- The menu only redraws after a key press today. The battery picture needs
  a timed redraw: once a second, or every 400 ms while charging. Never
  during a test.
- The Options header shows "3/9" at the top right, where the battery goes.
- The test's busy-core task takes about 2.4 KB of memory for good.
- Already fine: the GSR sensor is off on the menu, Bluetooth and Wi-Fi are
  fully off afterwards, menu sounds end before a test could start, the GPS
  buffer covers a 1.2 s test, M5Stack's battery call reads the pin the same
  way, and the pictures draw correctly on the main firmware's 8-bit screen.

#### What was built (12 December)

1. **Starting again after a break:** `battery_rules_restart()`. When the
   menu comes back after anything else (a recording, Live Stream, GSR
   Audio, Wi-Fi Files, the calibration wizard), it forgets the readings,
   the direction, the charge's highest point and its climb timer, and keeps
   only what is known about the switch and the saved level. The picture says
   "checking" until the fresh answer. Host tests play both stories that went
   wrong: still "Charging" (not "Turn on") after 40 minutes away with the
   reading 35 mV higher, and still "Charging" (not "Full") after 30 minutes
   away near the top, until the charger stops.
2. **A drop in current not looking like charging:** after each break,
   a rising reading doesn't count as USB power for 15 minutes
   (`BATTERY_RISE_HOLD_MS`), and every key press empties the direction's
   points (`battery_rules_forget_direction()`). Host tests: a battery
   recovering 2 mV a minute after a walk stays "on battery"; a 6 mV step
   from a key (the Backlight option) isn't read as a rise.
3. **240 MHz for each test,** then back to 80 MHz, without a line in the
   USB log (`cpu_cardputer_battery_test()`).
4. **A key stops a test at once:** the load goes off and that test is
   thrown away. The test watches for a waiting key without reading it
   (`keys_waiting()`: G11 low, or a character over USB), so the menu still
   gets the key.
5. **The motion sensor and the status line keep going** during a test:
   both are called from the test's 20 ms idle step.
6. **The menu's screen goes off when left alone,** with the logger's
   times (20 s; 60 s when unsure; stays on while checking or after seeing
   the switch go off). Any key brings it back and does nothing else; a new
   answer brings it back too, but never face down.
7. **The level is saved when a recording stops** (a 128 ms reading, if the
   switch is known to be on), and forgotten after a flash, as in the logger.
   The logger and the main firmware share the same place in the chip's
   memory.
8. **One battery percentage:** the menu header and the Wi-Fi Files page
   both use the last counted test's level.

**At start-up** the first tests run while the animation plays: between
its frames, and during a test the test's 20 ms idle step draws the next
frame, so the picture keeps moving. No test starts while the animation's
bells ring or are still to come (the speaker's current would spoil the
reading). The tune that ran to about 7 s was cut on 12 December to a
short chime in the first second, so with Sound on the checks start about
2 s in and the answer is in before the animation ends. A key that skips
the animation stops a test, and that test doesn't use up its turn: the
battery view starts the next one at once. The big battery view follows with the answer, and
the direction's points are emptied as it starts: drawing the animation may
load the battery a little differently from the menu, which hasn't been
measured yet (device check in docs/todo.md).

**After a review (13 December):**

- **Checks during the animation are marked** `why` = `splash` in Battery
  Log, so the device check can find them (the animation's length varies:
  a key ends it early, a slow GPS start holds it).
- **A check needs 20 readings in every half to count.** The 20 ms idle
  step draws a frame during the animation, and no reading is taken while
  it draws. Sending one whole picture to the screen takes about 13 ms by
  itself (its 40 MHz clock). Played on the computer with the real
  `load_test.cpp` and a made-up clock: an idle step of 1 ms (the menu)
  leaves about 75 readings a half; 15 ms leaves 21; 18 ms or more leaves
  3-7, all just after each frame. Under 20 the check doesn't count, and
  the answer comes in the battery view instead. A new `readings` column
  (both firmwares) gives the fewest any half got.
- **SWITCH OFF? from an old level needs the battery last seen below
  3.95 V, not 4.0 V.** Charging lifts the reading about 0.09 V above the
  battery's own level (Test 2: 3.84 V just unplugged, 3.93 V charging).
  So a battery last seen at 3.99 V reads about 4.08 V once charging, and
  with the 4.0 V line it would say "Turn on" with the switch on; anyone who did
  what it said would switch the charging off. The level saved is also a
  little low: it is read while the Cardputer works (the end of a walk, the
  GPS awake), and the battery recovers while it is off. 3.95 V leaves about
  40 mV for both. Host test: last seen at 3.97 V, then charging at
  4.09 V, says FULL?, not "Turn on"; with the line back at 4.0 V it fails.
- **The level saved at the end of a recording is a 128 ms reading,** not
  32 ms: the SD card has only just written its last block. It is still
  read while the GPS works; the GPS stays awake on the menu too, so the
  menu's own first answer saves a level read under much the same load.

Also: the menu redraws once a second (5 times a second while the charging
picture moves), so the clock in the header moves too; the battery shows in
the main menu's header only, so the Options header keeps its "3/10"; the
status line ends with `batt=` and `batt_mv=`; and
`tools/hw_test.py battery` checks the answer at start-up, "checking" back on
the menu, and Battery Log rows.

### Charging overnight: safety

- Charging is done entirely by the charger chip (TP4057). Neither firmware
  can change it: nothing connects the processor to that chip. It charges at
  about 300 mA (a gentle rate for the 1750 mAh battery), holds 4.2 V near
  full, then stops.
- The charger doesn't check the battery's temperature, and the board has no
  separate battery-protection chip. So the usual LiPo care applies: charge
  on a hard surface that won't burn, not covered, and check it says
  CHARGING before leaving it (if it says ON BATTERY it would run itself flat
  instead). Warm is normal; too hot to hold means unplug.

## What the circuit allows

From M5Stack's circuit diagram for the Cardputer ADV
([PDF](https://m5stack-doc.oss-cn-shenzhen.aliyuncs.com/1178/Sch_M5CardputerAdv_v1.0_2025_06_20_17_19_58.pdf), page 1)
and for the Stamp module inside it:

- The charger is a TP4057. Its two status outputs (charging, full) end in
  short stubs: not connected.
- The power switch doesn't carry the battery current itself. It turns a
  transistor on and off between the battery and the rest.
- The battery reading (pin G10, through two 100 kΩ resistors) is on the
  **charger's side** of that transistor, not the battery's side. That is
  why the switch changes what it reads.
- When USB is in, a small chip notices and moves the Cardputer's power over
  to USB. The battery then only gets the charger's current; it doesn't feed
  the Cardputer. That is why a load dips the reading on battery but hardly
  at all on USB power.
- No pin senses USB power. The firmware can tell when a computer is
  talking to it over USB, but a wall plug gives no sign.
- On paper, with the switch off, a small trickle may still reach the battery
  through the transistor's built-in diode. It can't fill it. Not tested.

## Test 1: the switch, on a computer

The device-test firmware's live screen, one battery reading a second, on a
Mac's USB, with the switch flipped three times each way:

| Switch | Reading | Spread |
|---|---|---|
| Off | 4.12–4.16 V | wobbles a little |
| On | 3.91–3.93 V (the real battery, charging) | very steady |

It changed the moment the switch moved, every time. The wobble with the
switch off was too small to rely on; the level is the clue.

## Test 2: the dip

A small test program changed the load every 5 seconds: screen dim with the
processor idle, then screen bright with one processor core busy. It averaged
the battery reading over each part and logged the difference (the dip).

| Power | Reading | Dip |
|---|---|---|
| Computer, switch off | 4.15 V | 3–4 mV |
| Computer, switch on | 3.93 V, slowly rising | about 2 mV (higher for the first minute) |
| Battery only | 3.84 V, slowly falling | 14–19 mV |
| Wall charger, plugged in while running | 3.83 V, still falling | 17–21 mV: not charging |
| Wall charger, switch off | 4.15 V | 3 mV |

Charging lifts the reading by about 0.09 V above the battery at rest
(3.93 V on charge, 3.84 V just unplugged).

## Test 3: the battery logger

The screen can't be the load when it is meant to be off. The
[battery logger](https://github.com/Softhook/BioMapping/tree/1f2e250a956824f700be0c79e9462aa680845fd6/firmware/cardputer_battery) uses the IR LED on the
top edge instead (invisible to the eye) and a busy processor core. Each
cycle tries the LED alone, the core alone, then both.

| Power | LED alone | Core alone | Both | What it said |
|---|---|---|---|---|
| Computer, switch off | 1.8–2.7 mV | 0.4–1.1 mV | 2.0–2.7 mV | FULL? (no earlier reading) |
| Computer, switch on | 1.7–3.3 mV | 0.6–2.1 mV | 1.7–3.2 mV | CHARGING |
| Battery only | 11.0–16.2 mV | 1.3–4.5 mV | 13.7–18.8 mV | ON BATTERY |
| Wall charger (switch off, plug in, switch on) | 1.9–8.0 mV | 0.1–2.9 mV | 2.5–6.9 mV | CHARGING |
| Computer, switch off, battery last seen at 3.84 V | 1.3–2.6 mV | 0.5–1.2 mV | 2.0–2.6 mV | SWITCH OFF? |
| Computer, charging, then switch off | 2.1 mV | 0.5–0.9 mV | 2.0–2.2 mV | SWITCH OFF (the reading jumped 0.21 V) |

- The LED does most of the work. The busy core alone isn't enough.
- With both, the dividing line is set at 10 mV: the highest USB-power dip
  was 6.9 mV and the lowest battery dip 13.7 mV.
- The wall charger's dips were a bit larger than the computer's, mostly in
  the first minute of charging.
- Each answer takes about a minute (two cycles of 20 s).

## Test 4: a second Cardputer

The same logger on a second Cardputer (BioMapping-9158, no Bio Mapping
board), with the same Mac and wall charger. The first is BioMapping-2C6C.
The dips are for the LED and the core together.

| Power | First Cardputer | Second Cardputer | What the second said |
|---|---|---|---|
| Computer, switch off | 4.150 V, dip 2.0–2.7 mV | 4.147 V, dip 1.4–1.5 mV | FULL? (no earlier reading) |
| Computer, switch on | 3.93 V, rising, dip 1.7–3.2 mV | 3.93 V, rising, dip 1.0–3.0 mV | CHARGING |
| Battery only | 3.84 V, falling, dip 13.7–18.8 mV | 3.84 V, falling, dip 13.0–20.7 mV | ON BATTERY |
| Plugged in while running | wall charger: dip 17.3–18.8 mV | Mac: 3.82 V, not rising, dip 9.4–11.2 mV | ON BATTERY (only just) |
| Wall charger (switch off, plug in, switch on) | 3.93→3.95 V, dip 2.5–6.9 mV | 3.93→3.95 V, dip 2.0–10.4 mV | CHARGING |
| Computer, charging, then switch off | 4.15 V, dip 2.0–2.2 mV | 4.16 V, dip 1.1–2.2 mV | SWITCH OFF |

- **The voltages match.** Switch off on USB reads 4.15–4.16 V on both;
  charging reads 3.93 V on both. The 4.08 V line tells these two apart on
  both. (A charge near the top passes it too: see
  [FULL: fixed in logger 0.4](#full-fixed-in-logger-04).)
- **The battery dips match** (13–21 mV), and the screen turned itself off
  20 s after CHARGING, as on the first.
- **The plug-in problem is the same.** Plugged into the Mac while running,
  the Mac couldn't see it and it didn't charge. Switching off while still
  plugged in made it start up at once, powered by the Mac, and the Mac saw
  it. That fits the leak explained below.
- **Two near misses on the 10 mV line:**
  - **On the wall charger the dip grew** after a few minutes, to 7.8 then
    10.4 mV. The first Cardputer's crept up too (to 5.3 mV after three
    minutes). A likely reason: the charger or its cable can't quite supply
    the charging and the Cardputer together, so the extra load takes some of
    the charging current. If it kept rising, the logger would wrongly say
    ON BATTERY while it was charging.
  - **Plugged into the Mac while running, the dip fell** to 9.4–11.2 mV, even
    though it wasn't charging. Something on the USB side seems to carry part
    of the load; why isn't known. A little lower and the logger would wrongly
    say CHARGING.
- **The direction of the reading told the truth both times.** On the wall
  charger it rose from 3.929 to 3.945 V in 80 s. Plugged in while running it
  didn't rise. Charging raised the reading by 5–12 mV a minute on both
  Cardputers, at this half-full level. (Close to full it rises much more
  slowly, but there the level itself is the clue.)

## Test 5: faster, with the direction (logger 0.2)

Version 0.2 of the logger changes how it measures and decides:

- **One load test per cycle** (rest, LED and core, rest: 5.4 s) instead of
  three. The LED and core alone were only there to find out which load
  works.
- **Back-to-back cycles while checking**, and a cycle every 10 s once it has
  an answer.
- **A quick reading every half second between cycles.** If it has moved
  30 mV, a cycle starts at once.
- **A cycle only counts if its two rest windows agree** within 15 mV. This
  throws out the cycle a change lands in, and the first one after start-up,
  instead of waiting for a whole extra cycle.
- **Three bands for the dip:** 7 mV or less is USB power, 13 mV or more is
  the battery, and in between the direction decides (rising at 1.5 mV a
  minute or more means USB power). The direction needs 2 minutes with the
  screen staying the same; until then it keeps its last answer.

Before flashing it, the rule was replayed on every logged cycle from both
Cardputers: it gave the right answer each time. Then, on the second
Cardputer, the same steps again:

| Change | Logger 0.1 | Logger 0.2 |
|---|---|---|
| Start-up on USB, switch off | about 35 s | 12 s (SWITCH OFF?) |
| Switch on, on the computer | about 50 s | 12–17 s (CHARGING) |
| Unplugged while charging | about 50 s | 12 s (ON BATTERY) |
| Start-up on the wall charger, then switch on | about 30 s | 12–18 s (CHARGING) |
| Switch off while charging on the computer | about 65 s | 11–17 s (SWITCH OFF) |

The quick reading started a cycle at once after switching on, unplugging,
and switching off ("step" in the log). Every answer was right.

- **The in-between band came up twice**, just after unplugging: the dips
  were 12.5–13.0 mV as the battery settled. It kept saying ON BATTERY, which
  was right. Then they rose to 19–20 mV.
- **Plugged into the Mac while running**, the dips stayed 12–20 mV this time,
  not 9.4–11.2 mV as before, and it said ON BATTERY throughout. The Mac
  didn't see it, as before.
- **On the wall charger** the dips stayed 4.5–5.9 mV for 3 minutes, without
  creeping up as they did once before.
- **The direction itself never got to decide:** each key press or screen
  change starts its 2 minutes again, and no stretch was quiet for long
  enough. It needs a longer run with the screen off, such as an overnight
  charge.
- **A rise slows as the battery fills:** the first Cardputer, charging at
  4.01 V, rose 23 mV in 10 minutes (2.3 mV a minute), against 4–12 mV a
  minute at about 3.93 V.

## Test 6: a 1.2 s test (logger 0.3)

To see how short the test could be, a temporary version recorded the shape of
the dip: the load off for 200 ms then on for 200 ms, eight times, the reading
taken every 1 ms and averaged. It ran on the second Cardputer on USB power
(switch off, then charging) and for a minute on battery.

- **On battery the dip arrives almost at once:** about two fifths of it in
  the first 4 ms after the load comes on, nine tenths by 12 ms. The rest of
  the time the reading sits at its new level.
- **A test using only 100 ms halves** (skipping the first 16 ms of each)
  separates the two as well as the slow test did:

| Power | Dip, 100 ms halves |
|---|---|
| USB, switch off | 1.4–3.0 mV |
| USB, charging | 1.7–4.6 mV |
| Battery | 13.6–15.3 mV |

So logger 0.3 uses one test of 1.2 s: the load off 100 ms, then on 100 ms,
six times over. While checking, tests run every 1.5 s; once settled, every
10 s. The battery line moved from 13 to 12 mV, because this test reads the
battery dip about 1 mV lower; the cases that gave 9–11 mV before still land
in between, where the direction decides.

On the second Cardputer:

- **Start-up while charging:** CHARGING 3.3 s after start-up (12 s with
  logger 0.2).
- **Unplugged:** ON BATTERY "after a few seconds", as seen on the screen.
- **Wall charger** (switch off, plug in, switch on): CHARGING "really
  quick", as seen on the screen.
- **On a USB hub, charging with the screen off,** the dip was 6.2–7.0 mV,
  close to the 7 mV line. The hub's port seems to struggle a little to
  supply both, as the wall charger did once. Above 7 mV the logger keeps
  its last answer and lets the direction decide.

### Testing without unplugging by hand

A USB hub whose ports can be switched off from the computer would let the
unplug-and-replug tests run without anyone there. The hub tried (VIA Labs
VL813) says it can, and `uhubctl` turned its port "off", but the Cardputer
kept running with its switch off: only the data was cut, not the 5 V. Many
hubs are like this. The `uhubctl` project lists hubs that really switch the
power.

## Test 7: an overnight charge on both (12 December)

Both Cardputers charged overnight on the same Apple two-port USB-C wall
charger, from about half full, with the screen off. BioMapping-9158 ran
logger 0.3 (the 1.2 s test, a row every 10 s); BioMapping-2C6C ran logger
0.1 (the slow test, a row every 20 s).

| | BioMapping-9158 (0.3) | BioMapping-2C6C (0.1) |
|---|---|---|
| First reading, charging | 3.96 V | 3.94 V |
| Highest reading | 4.206 V | 4.217 V |
| Charger stopped after | 3 h 4 min | 2 h 53 min |
| Fall when it stopped | 9 mV in 1 minute, 10 mV in 5 | 5 mV in 1 minute, 10 mV in 5 |
| Started again by morning? | No (settled at 4.18 V) | No (settled at 4.19 V) |
| Screen woke by itself | FULL at 4.08 V (44 min), then flipped back and forth for a minute; ON BATTERY twice (95 and 98 min) | FULL at 4.08 V (54 min), one flip back and forth |

What the logs show:

- **The charge ends the same way on both.** The reading rose 2–3 mV a minute
  up to about 4.13–4.14 V, then slower and slower: mostly 0.5–0.9 mV a
  minute in the last hour, about 0.3 mV a minute in the last half hour. Then, when the
  charger stopped, it fell about 10 mV within 5 minutes and stayed down. No
  stop-and-start: in 8 to 10 hours afterwards, neither charger started
  again.
- **The fast test didn't cut the charge short.** Both reached about 4.2 V.
  The 0.01 V between them is about how far apart the two Cardputers'
  readings usually are.
- **"Stopped rising" would have said FULL too early.** The last half hour
  of charging rose so slowly that a rule waiting for the rise to stop would
  have fired 20–35 minutes before the charger really stopped. The fall
  marks the end much better.
- **The fall can't be mistaken.** Before either charger stopped, the
  reading never fell more than 4.7 mV below its highest point of the last
  10 minutes, even when the screen came on (which lowered it by about 4 mV
  on BioMapping-9158).
- **Logger 0.3 wrongly said ON BATTERY twice** on BioMapping-9158, at 4.16 V,
  still charging. Its dip had crept up to 7.3–9.5 mV (in between the two
  bands), and the reading was rising by under 1.5 mV a minute, so the
  direction said "battery". Each time the screen came on, its dip shrank
  back to 4–5 mV and the answer went back to FULL. This also saved 4.16 V
  as "the battery level last seen on its own battery", which was wrong.
- **The FULL wake was real.** The screen came on by itself when the answer
  changed from CHARGING to FULL at 4.08 V. The `screen` column also shows
  one key press, at 2 h 37 min.

In the morning, plugged into the Mac:

- **BioMapping-9158 with the switch off** read a jumpy 4.28–4.30 V, not the
  steady 4.15–4.16 V of the day before. Switched on, it read a steady
  4.186 V: the battery itself, full and not overcharged.
- **BioMapping-2C6C with the switch on** read 4.19 V but said SWITCH OFF?.
  Logger 0.1 only remembers the battery level from running on its battery,
  and it hadn't since before the charge (3.85 V), so it decided a battery
  that low couldn't be full.

So logger 0.4 changes five things:

1. **FULL when the charger stops:** the reading has fallen 7 mV below its
   highest point of this charge (at 4.15 V or more), using the middle one
   of the last three readings. Or, if it hasn't climbed 3 mV in 30 minutes
   (switched on already full), FULL then.
2. **No screen wake between CHARGING and FULL.**
3. **In between the dip bands, a flat reading keeps the answer it has.** Only
   a clear rise (1.5 mV a minute or more) or a clear fall (the same) changes
   it. With no answer yet, flat still means the battery.
4. **The remembered battery level is kept up to date while charging and
   full too**, not only on battery.
5. **A drop of 0.1 V or more on USB power means the switch went on.** After
   it, the end-of-charge rule follows the charge as usual. (Saying FULL at
   once would be wrong: switch off, plug in, switch on, the usual way to
   charge, always gives this drop, also with a half-empty battery.)

Played back over the two overnight logs, 0.4 says CHARGING all night until
FULL 0.3 minutes (BioMapping-9158) and 1.9 minutes (BioMapping-2C6C) after
the charger stopped, and the screen wakes only at the start. With the fall
set to 3 mV instead of 7, the playback says FULL 90 minutes early, so the
playback does catch a rule that is too eager. Played back over the morning
on the Mac, it says FULL? with the switch off, then CHARGING once it is
switched on.

## Test 8: battery pictures and a slow start (12 December)

What a user needs from the battery is simple, so logger 0.5 shows it as a
battery picture, in the style of the main firmware's screens: a small one at
the top right, always there, and a big one for 3 s at start-up.

| Picture | Top right | Start-up message |
|---|---|---|
| White, filled to its level | `63%` | Ready, with the percentage across the battery |
| Red (under 20%) | `12%` | Battery low: charge it soon |
| Green, filling up over and over | `Charging` | Charging: leave it plugged in |
| Full and green | `100%` | Full: ready to use |
| Red cross | `Turn on` | Not charging: turn the switch ON to charge |

When it can't tell full from switch off (on USB power, reading high, the
battery last seen nearly full), it shows the full battery: little is lost if
the switch was really off, and it never asks for a switch that is already on
to be flipped. The percentage is still M5Stack's straight line.

All six pictures (with "checking") were checked on BioMapping-2C6C by
forcing each one over USB and copying the screen back to the computer.

**A slow start.** Switched on away from USB, BioMapping-2C6C showed
"Checking battery" for minutes. Its battery dip with the screen on was only
9.2–10.4 mV, in between the two bands, and with no answer yet the rule waited
2 minutes for a direction. (Earlier on battery its dips were 10–18 mV with
the screen off; the 12 mV line came from BioMapping-9158, whose battery dips
13–15 mV.) Logger 0.5 now:

- says ON BATTERY straight away when a dip is in between and there is no
  answer yet; the direction can still turn it to USB power;
- ends the start-up view after 8 s at most, so it never looks stuck;
- reads a jump up of 0.1 V or more as the switch going off whatever the
  last answer was. Twice that day it was plugged in and switched off within
  seconds; the jump came while the answer was still ON BATTERY.

Played back over that day's logs, the three slow start-ups now answer ON
BATTERY within 3 s, the two plug-in-and-switch-off moments show "Turn on",
and the two overnight charges come out as before.

**Plugged in while running, on another USB port,** BioMapping-2C6C was seen
by the Mac and powered by USB (dip 3 mV), unlike every earlier try. With the
switch then turned off, it too read a jumpy 4.27–4.28 V.

## Logger 0.6: three fixes from a review (12 December)

A review of logger 0.5 played every saved log (25 files) back through its
rules, plus some made-up cases around the switch. It found three faults.

1. **"Turn on" with the switch already on.** Logger 0.5 only took the switch
   as gone on when the reading dropped 0.1 V. Near full the switch moves it
   less: switched off, the reading is 4.15–4.16 V (or a jumpy 4.28 V), and
   a full battery reads about 4.19 V. Made up: switch off with the battery
   last seen at 3.99 V, then switched on while charging at 4.09 V. It kept
   saying "Turn on" for the whole charge, and anyone who did what the
   screen said would have switched the charging off. It also happened for
   real: BioMapping-2C6C, just flashed with logger 0.4, switch on, battery
   full, said SWITCH OFF?. The level it remembered (3.85 V) was from before
   the overnight charge, when logger 0.1 was on it.
2. **Switched off part-way through the end of a charge** (reading above
   about 4.06 V), it kept saying CHARGING for 30 minutes, then FULL.
3. **Back-to-back tests with the jumpy 4.28 V.** The half-second quick
   reading moved 30 mV almost every time, so a new test started every 1–2 s
   and the load was on about half the time: 44 of 46 tests in
   BioMapping-9158's log 16 started that way.

Logger 0.6 changes three things:

- **A move of 30 mV or more, with USB power before and after it, is the
  switch.** Charging moves the reading 12 mV a minute at most, and
  unplugging leaves the battery feeding it (a big dip). It compares the
  last level before the move with the level once it has an answer again, a
  few seconds later. If the switch was known to be on, it went off; if it
  was thought off, it went on. If it wasn't known either way, it still
  isn't.
- **After a flash, the remembered battery level is forgotten.** Every
  `reset=USB` start in the logs was a flash; switching on or plugging in
  gives `reset=power on`. Another firmware may have run between flashes and
  charged the battery. The log header now says `forgotten=1`.
- **Quick readings rest for a minute after a false alarm,** that is, when
  one starts a test that then finds no move. The 10 s tests still catch a
  change.

Played back over all 25 logs, the answers are the same as 0.5's except just
after a flash:

- BioMapping-2C6C's log 8 (switch on, full) says FULL? instead of SWITCH
  OFF?: now right.
- BioMapping-9158's logs 7 and 11 (switch off) say FULL? instead of SWITCH
  OFF? for their first seconds: the price of forgetting. In log 7 the switch
  went on 20 s later and it said CHARGING as before.
- No log shows a false switch flip.
- The jumpy logs: about 2 extra tests instead of 44 in log 16 (1.3
  minutes), about 5 instead of 180 in log 16b (5 minutes).

Made-up cases, played back:

| What happens | Logger 0.5 | Logger 0.6 |
|---|---|---|
| Thought off (battery last seen at 3.99 V), switched on while charging at 4.09 V | "Turn on" for the whole charge | CHARGING |
| Charging at 4.18 V, off (jump to 4.28 V), on again (4.19 V) | "Turn on" for the whole charge | "Turn on", then CHARGING |
| Charging, switched off at 4.12 V (about 90% full) | CHARGING for 30 min, then FULL | "Turn on" |
| Charging at 4.12 V, off and on again within one test | CHARGING | CHARGING |
| Charging at 4.12 V, unplugged | ON BATTERY | ON BATTERY |
| Switched off, jumpy 4.28 V ± 10 mV for 20 minutes | "Turn on" | "Turn on", no false flips |
| Thought off, switched on with a full battery (+30 mV) | "Turn on" for good | CHARGING for 30 min, then FULL |

Still not caught: switched off at the very end of a charge, the reading
moves only about 25 mV, under 30. It says FULL a few minutes later, which is
nearly true. Nor is a switch moved in the first second after start-up,
before there is a reading to compare with: BioMapping-2C6C, switched on
just after plugging in, showed FULL? at 4.115 V. (It was probably not
charging at all: see
[Logger 0.7](#logger-07-a-steady-rise-turns-full-into-charging-12-december).)

Flashed on BioMapping-2C6C; its first 0.6 log says `forgotten=1`.

## Test 9: the test at 80 MHz (12 December)

The main firmware's menu runs the processor at 80 MHz; the logger runs at
240 MHz, and the dip lines come from there. A temporary build of logger
0.6 (not committed) took turns: one test at 240 MHz, the next at 80 MHz,
every 3 s, with the screen kept on as in the main firmware. On
BioMapping-9158, about 2 minutes plugged in and charging (4.11 V), then
about 4 minutes on its battery (4.08 V), face up. Log: its SD card,
`battery_0030.csv`.

| | 240 MHz | 80 MHz |
|---|---|---|
| Plugged in, charging | 1.3–2.1 mV | 1.6–2.5 mV |
| On battery | 14.3–15.4 mV | 10.9–13.1 mV |

- **On battery, the dip is about 3 mV smaller at 80 MHz** (2.9 mV on
  average, over 37 pairs of tests next to each other). The busy core draws
  less at the lower speed. Half the 80 MHz tests fell under the 12 mV
  battery line, into the in-between band.
- **Plugged in, nothing changes:** about 2 mV at both speeds, far under the
  7 mV line.
- **BioMapping-2C6C would cross the line.** Its battery dip is 9–10 mV with
  the screen on at 240 MHz; 3 mV less puts it at 6–7 mV, where the rules
  say USB power. On its battery, it would say CHARGING. So in the main
  firmware the test should run at 240 MHz.
- At 80 MHz the dip grew from about 11.4 mV in the first 2 minutes after
  unplugging to 12.6 mV in the next 2; at 240 MHz it stayed at about
  15 mV. Not explained; it had just stopped charging.

## Logger 0.7: a steady rise turns FULL? into CHARGING (12 December)

What happened: one of the Cardputers (both run logger 0.6) was plugged
into the wall charger while running at about 97%. It said ON BATTERY, with a dip of
14.1 mV: true, it wasn't charging (see
[Plugging in while it's on](#plugging-in-while-its-on)). Switched off and
on again, still plugged in, the dip fell to 2 mV and it said FULL?: USB
power, a high reading, and nothing to say whether the switch was on (full)
or off (the charger's own output).

**The rule.** With the switch off, the reading stays flat. So while it
says FULL?, a steady rise means a battery is there and charging. It takes
the average reading of each 5 minutes. If that goes up 2 mV or more twice
in a row, with the readings moving smoothly (on average under 2 mV from one
test to the next), it says CHARGING and follows the charge as usual. The
screen doesn't wake for this: FULL? and CHARGING both mean "leave it
plugged in". A screen change starts the watch again. The rule is in
`battery_rules.c`; SWITCH OFF? (battery last seen below 4.0 V) is left as
it was.

Where the numbers come from, played back through the new rules:

| | What it said |
|---|---|
| The two overnight charges, started part-way at 4.08–4.19 V (every 10 minutes from 45–60 minutes in) | FULL?, then CHARGING after 15–40 minutes (mostly 15), then FULL when the charger stopped, at the same minute as before |
| The same, started in the last 30–40 minutes of the charge | FULL? all the way: the rise slows to about 2 mV in 5 minutes there. (On BioMapping-2C6C, the old logger's own screen coming on also started the watch again; logger 0.7 wouldn't wake it there) |
| The same, started after the charger stopped (8–9 hours each) | FULL? all the way |
| All 31 saved logs, from the start | The same answers and screen wakes as 0.6: none stayed on FULL? for more than 7 minutes |
| Jumpy 4.28 V switch-off nights, made up from the real jumpy readings (40 nights of 12 hours) | Never CHARGING. Without the smoothness check, 12 of the 40 said CHARGING at some point |

- **Smoothness.** In every 5 minutes of both overnight charges, the reading
  moved 0.2–1.5 mV from one test to the next on average. The jumpy
  switch-off reading moved 2.4–4.6 mV.
- **Host tests:** four new stories in `tests/test_battery_rules.c` (the
  steady rise, a slow creep, ten jumpy nights, the screen). Five deliberate
  breaks of the rule (no smoothness check, screen change ignored, 0.5 mV
  enough, waking the screen, the rule off) each made one fail.

**At 97% it may not charge at all.** BioMapping-2C6C's log 23 (logger 0.5)
starts the same way: last seen on battery at 4.09 V, switched on plugged
in, dip 3 mV. It read 4.108–4.116 V for 7 minutes. Charging lifts the
reading up to 0.1 V above the battery's own level (overnight, 3.85 V on
battery read 3.94 V charging), so a battery charging from 4.09 V should
read close to 4.2 V. Instead it crept up 1.5 mV in the last 6 minutes,
slowing down, as a battery does when its load is taken away. So the
charger probably didn't start: chargers like this one usually don't start
a new charge until the battery falls below about 4.05 V (not checked in
this chip's datasheet). If so, FULL? was the right answer there, and the
new rule rightly leaves it.

Not covered yet:

- **The last 30–40 minutes of a charge** stay FULL?: the rise is too
  slow there to be sure of.
- **The switch-off reading over hours.** The longest saved stretch with
  the switch off on USB is 7 minutes. A reading that slowly creeps up over
  hours (a charger warming up, say) would show CHARGING, then FULL within
  about 30 minutes.
- **SWITCH OFF? from an old reading** (battery last seen below 3.95 V
  since 13 December, 4.0 V before; now plugged in reading 4.08 V or more)
  doesn't use the rise. If that battery
  is in fact charging, it says "Turn on" until something moves.
- **Not yet seen on a Cardputer:** logger 0.7 is built and tested on the
  computer only.

## Plugging in while it's on

Every time the Cardputer was already running on its battery when the cable
went in, nothing happened:

- On the wall charger it kept running on its battery; the reading kept
  falling and the dip stayed large.
- On a Mac, the Mac didn't see it.
- Switching off made it restart (the battery was cut and USB wasn't
  powering it). After that, USB powered it, and switching on started the
  charging.

The likely cause is in the Stamp module. It has its own regulator from the
USB socket's 5 V wire down to 3.3 V, and that 3.3 V is joined to the
Cardputer's own 3.3 V supply. On battery, the Cardputer's supply drives the
3.3 V, and a little current leaks backwards through the Stamp's regulator
onto the USB wire, holding it at roughly 2.5–3 V. USB-C chargers and computer
ports only switch their 5 V on when they find that wire at 0 V (a safety
rule), so they never switch on. Switching off removes the leak; the wire
falls to 0 V and the charger switches on.

Not yet confirmed. The check: run it on battery with nothing plugged in and
measure between the EXT socket's **5VI** and **GND** legs. About 2.5–3 V
confirms it; about 0 V rules it out. An old USB-A charger, which doesn't
make the check, would then charge it even when plugged in while running.

The firmware can't see this case: with no power and no data coming through
the cable, it looks exactly like running on battery. So the battery logger
says ON BATTERY (which is true) and shows "To charge: switch OFF, plug in,
ON".

## What other Cardputer firmware do

Checked on 11 December by reading their source code on GitHub, not by
running them. What they would show on the ADV is worked out from the
voltages measured here.

- **None can reliably tell whether it is charging.** No one was found who
  has wired the charger's "charging" signal to the processor, and no one
  uses a load test.
- **Most only show a percentage, from a straight line:**
  - **M5Stack's library** (M5Unified) and **its ADV demo firmware** read
    G10, double it, and draw a straight line from 3.30 V (0%) to 4.10 V
    (100%). The library has no charging state for the Cardputer or the
    ADV. The demo shows the level as a four-step icon, updated every 5 s.
  - **Evil-Cardputer** uses the same line from its own reading of G10, and
    shows a low-battery picture below 15%.
  - **NEMO** uses M5Stack's percentage, averaged over 30 readings in 3 s. A
    note in its code says it is only sensible when unplugged.
  - **MicroHydra** uses a straight line from 3.15 V to 4.2 V, shown as a
    four-step icon.
- **Bruce and Launcher guess charging.** They share a developer; the guess
  went into Bruce in October 2026. It says "charging" if a computer is
  talking to it over USB, or the reading is above 4.22 V, or the reading
  jumps up 0.1 V or more from its recent average. It says "not charging"
  after a drop of 0.1 V or more, or about 16 s of steady falling. On the
  ADV, by the numbers measured here:
  - The reading never gets to 4.22 V: 4.16 V at most, with the switch off.
  - Switching off on USB makes the reading jump up 0.21 V, so it would say
    charging when it isn't.
  - Switching on makes the reading drop, so it would say not charging just
    as charging starts. Only the computer link would put that right, and
    only on a computer.
- **Meshtastic says charging above 4.20 V.** For the ADV it multiplies
  every reading by 1.02, on purpose, "to kick the voltage over the max
  voltage to show charging". So with the switch off on USB, 4.15 V counts
  as 4.23 V and it says charging, which is wrong. A half-full battery that
  really is charging (3.93 V, counted as 4.01 V) shows as not charging. It
  only gets it right near full. Its percentage uses a curve, not a straight
  line: see [The battery percentage](#the-battery-percentage).
- **Saving power:** Bruce dims the screen to a third of its brightness after
  a set time, then fades it out 5 s later. Its sleep mode also slows the
  processor to 80 MHz.

Ideas worth taking from them:

- **The computer link is a sure sign of USB power.** It can't say whether
  the switch is on. The battery logger records it (`usb_link`) but doesn't
  use it in its answer yet.
- **Bruce's "16 s of steady falling means unplugged"** is the same idea as
  the direction clue here.
- **Dim, then fade out,** rather than switching the screen straight off.

Sources: [M5Unified power code](https://github.com/m5stack/M5Unified/blob/master/src/utility/Power_Class.inl),
[M5Stack's Cardputer battery page](https://docs.m5stack.com/en/arduino/m5cardputer/battery),
[M5Stack's ADV demo status bar](https://github.com/m5stack/M5Cardputer-UserDemo/blob/CardputerADV/main/apps/app_launcher/view/system_bar/system_bar.cpp),
[Bruce battery code](https://github.com/BruceDevices/firmware/blob/main/src/hal/power/gauge.cpp)
and [its charging change](https://github.com/BruceDevices/firmware/commit/9ac6617075c97e7b04bc41d958e8facf8bdf604e),
[Bruce power saving](https://github.com/BruceDevices/firmware/blob/main/src/core/powerSave.cpp),
[Launcher](https://github.com/bmorcelli/Launcher/blob/main/src/mykeyboard.cpp),
[Meshtastic ADV settings](https://github.com/meshtastic/firmware/blob/develop/variants/esp32s3/m5stack_cardputer_adv/variant.h),
[its charging rule](https://github.com/meshtastic/firmware/blob/develop/src/Power.cpp)
and [its battery curve](https://github.com/meshtastic/firmware/blob/develop/src/Power.h),
[MicroHydra](https://github.com/echo-lalia/MicroHydra/blob/main/src/lib/battlevel.py),
[Evil-Cardputer](https://github.com/7h30th3r0n3/Evil-M5Project/blob/main/Evil-Cardputer-v1-5-9.ino),
[NEMO](https://github.com/n0xa/m5stick-nemo/blob/main/m5stick-nemo.ino).

## Closing the gap: a wire

Software alone can't tell a full battery from a switch that is off. A wire
could. The battery socket's **+** pad (just right of the EXT legs) is on the
battery's side of the switch. Measuring it as well as G10 would give:

- the real battery voltage at all times, whatever the switch does;
- the switch position: the two readings match when it is on, and differ
  when it is off.

A sketch, not tried: a 470 kΩ resistor soldered right at the + pad (so the
wire never carries the battery's full current), a thin wire to **G6**, and
470 kΩ plus 100 nF from G6 to ground. It would draw about 4.5 µA, about 2%
of the battery a year. G6 is in the middle of the EXT socket's hidden row,
which is hard to reach. On a future board, the GSR converter's spare input
(AIN2, unused on rev G) could measure the battery instead, with one wire from
the + pad.

## The battery percentage

The main firmware's percentage was M5Stack's straight line (`battery_pct()` in
`battery_rules.c` gave the same number as M5Stack's library): 3.30 V (0%)
to 4.10 V (100%). It now uses the table measured on affix-kitty (see
"Charge from empty" below). A real LiPo battery isn't straight. It
drops quickly from full, stays almost flat around 3.7–3.9 V for most of its
charge, then falls off quickly at the end. While charging, the reading is
also about 0.1 V high, so the percentage reads high too.

Published curves for a typical LiPo don't agree with each other. Meshtastic
uses this one, with straight lines between the points
([src/Power.h](https://github.com/meshtastic/firmware/blob/develop/src/Power.h)):

| Battery | Shown |
|---|---|
| 4.19 V | 100% |
| 4.05 V | 90% |
| 3.99 V | 80% |
| 3.89 V | 70% |
| 3.80 V | 60% |
| 3.72 V | 50% |
| 3.63 V | 40% |
| 3.53 V | 30% |
| 3.42 V | 20% |
| 3.30 V | 10% |
| 3.10 V | 0% |

- **Across the middle it is close to M5Stack's straight line,** within
  about 6%. At 3.80 V the line says 62% and the curve 60%.
- **They differ most at the ends.** At 4.10 V the line says 100% and the
  curve about 94%. At 3.30 V the line says 0% and the curve 10%.
- **Other tables are much gloomier about the middle.** Some put 3.80 V at
  about 40% and 3.70 V at only 10–15%, where this curve says about 48%.
- On the ADV, Meshtastic also adds 2% to the reading before using the
  curve, so it shows more than the table above.

So which curve fits the Cardputer's battery can only be found by measuring
it. The battery logger is there to measure each Cardputer's own curve: charge
it full, unplug it, and let it run until it switches itself off. The share
of the run left at each voltage is the percentage at that voltage.

### Measured on affix-kitty (18 December)

There has been no run to empty yet. But affix-kitty (the Cardputer with the
rev G board) has 74 Battery Log files and four walks with a battery reading
before and after. That is enough for the shape of the curve and the cost
of a walk. Copies of its card are in `tracks/affix-kitty_2026-12-18/`, on
the Mac only (`tracks/` isn't in git). Logs 1–42 come from the battery
logger, 43–74 from the main firmware's Battery Log.

**The curve is a straight line through the middle.** One night on the main
menu (`battery_0059`) ran 12 hours 40 minutes on battery, screen off, GPS
asleep. The reading fell from 4.05 V to 3.71 V at 0.45 mV a minute, and
was never more than 6 mV off a straight line. A later run at 3.69 V
(`battery_0061`) fell at the same speed. So this battery has no flat
stretch in the middle, at least at this load.

- **At the top** the reading falls fast for a few minutes after charging,
  then slowly around 4.06–4.09 V: about 0.3 mV a minute (`battery_0048`).
- **At the bottom** there is nothing: it has never gone below 3.66 V.
- **The screen being on lowers the reading by about 5 mV** (more load).
  Compare readings with the screen in the same state.
- **The battery logger's runs fell faster,** 0.6–1.0 mV a minute, because
  the logger works harder than the main menu. The shape is the same.

**How much is left at each reading: an estimate.** (The run to empty on
18–19 December replaced this estimate: see "Run to empty" below.) The overnight charge
in Test 7 (`battery_0015`) took about 3 hours from 3.89 V to full. At the
charger's 300 mA that is about 800 mAh. On the menu the same stretch, full
down to 3.89 V, takes about 9½ hours. About 3 hours of that comes from
shorter runs near the top, so it is less certain. So the menu draws about
85 mA, and 1,750 mAh lasts about 21 hours on the menu. Full down to 3.66 V
took about 17¾ of those hours, which leaves about 16% at 3.66 V. The
300 mA and 1,750 mAh come from the parts, not from a measurement.

| Reading | The straight line shows | Estimated left |
|---|---|---|
| 4.10 V | 100% | about 98% |
| 4.05 V | 94% | about 83% |
| 3.95 V | 81% | about 65% |
| 3.85 V | 69% | about 46% |
| 3.75 V | 56% | about 30% |
| 3.70 V | 50% | about 23% |
| 3.66 V | 45% | about 16% |

So the straight line reads too high from about 4.05 V down, by about 25
points at 3.7 V. Its red "low" warning (under 20%) comes at 3.46 V, which
this estimate puts close to empty.

**A walk costs about 0.1% of the battery a minute.** Battery Log was on for
four walks on 14 and 15 December. Each pair below is with the screen on.
Right after a walk the reading is 5–7 mV low and climbs back over the next
few minutes, so the "after" reading is the one at the next switch-on where
there is one.

- `biomap_0005`, 33 minutes: 4.072 → 4.060 V, 12 mV
  (`battery_0056` → `battery_0057`).
- `biomap_0006`, 11 minutes: 4.060 → 4.054 V, 6 mV
  (`battery_0058` → `battery_0059`).
- `biomap_0007`, 20 minutes: 3.707 → 3.694 V, 13 mV
  (`battery_0060` → `battery_0061`).
- `biomap_0008`, 21 minutes: 3.681 → 3.664 V, 17 mV
  (`battery_0063` → `battery_0064`). Probably too much: a short charge just
  before (`battery_0062`) lifted the starting reading.

Together: 48 mV in 85 minutes, 0.56 mV a minute, about 1¼ times the menu.
That fits: the GPS sleeps on the menu and runs on a walk. In percent:

- About 0.1% a minute, 2% for a 20-minute walk, 6% for an hour.
- A full battery would last very roughly 15 hours of walking with the
  Cardputer face down (screen off), somewhere between 12 and 18.
  [cardputer_port.md](../cardputer_port.md) guessed 8–10 hours, with the
  screen on the whole time.
- This barely depends on the estimate above. The night on the menu used
  between 43% of the battery (by the straight line) and 60% (by the
  estimate). Either way a walking minute costs 0.08–0.11%.

**How sure:** one Cardputer, one night, four walks. Each walk moved the
reading only 6–17 mV, and readings wobble by a few mV, so the average is
worth more than any one walk. Battery Log was off from 16 December, so the
later walks can't be used.

**Still to do:**

1. One run to empty, to find the bottom of the curve. Either charge it
   full, switch Battery Log on and leave it on the menu until it switches
   off (about 20 hours by the estimate). Or start a GPS + GSR recording
   from full and leave it on a windowsill until it dies: the recording's
   length is how long a walk can last.
2. Then correct the table in `battery_pct()` at the bottom. Until then
   the firmware uses the estimate above as it is (18 December): the
   percentage follows the table, the picture turns red under 20% (about
   3.68 V), and `GPS + GSR` or `GSR Only` on a red battery asks first
   ("Battery low": Enter starts it anyway, Esc goes back). A warning
   sound plays then, and again each time a recording starts on a low
   battery, so it is heard face down.
3. Keep Battery Log on, so every walk gets a reading before and after.

### Run to empty (18–19 December)

affix-kitty ran until its battery gave out, in two `GPS + GSR`
recordings at home: face down the whole time (so the screen was off),
cuffs off, GPS fix all the way. Copies of its card (134 files) are in
`tracks/affix-kitty_2026-12-19/`, on the Mac only.

- 18:14, on the menu: **3.651 V** (screen on, 30 s after the walk
  `biomap_0048`; `battery_0075`).
- `biomap_0049`: 18:15 to 21:15, 3 hours.
- 21:15, on the menu: **3.596 V** (screen on; `battery_0075`).
- `biomap_0050`: 21:16 to 08:28 the next morning, **11 hours 12
  minutes**, then the power cut out. The file has no End line, but every
  row up to the last save is there. GPS and GSR look normal right up to
  the last row: no sign of the supply sagging first, so the recording
  can't show the voltage at the very end.
- 09:36 the next morning, charging (switch off, plug in, switch on):
  the first reading was **3.18 V** (`battery_0079`). Charging lifts the
  reading, so the battery itself was at about 3.1 V or a little under.
  It ran well below the 3.39 V that the table below guesses as empty.
- The charge from empty, to shape the bottom of the curve (in a steady
  charge, time stands for charge put in): on the Mac's USB 09:36–12:08,
  3.18 → 3.73 V (charging readings; the USB log with clock times is
  `charge_from_empty_usb_log_2026-12-19.txt` in the downloads folder,
  not in git). The reading shot up to 3.42 V in the first 10 minutes,
  then slowed: 3.55 V at 30 minutes, 3.60 V at 1 hour, 3.70 V at 2 hours.
  Card files `battery_0079` to `battery_0120` (split by test flashes).
  At 12:08 it moved to a wall charger, switch on, on the menu: the rest
  is only on the card, to download when it reads 100%. Not yet analysed.
  *(Caution when analysing: charging voltage sits above discharge voltage by
  `(I_chg + I_dis) * R_int(SoC)`, which grows near empty, CV current tapers
  near full, and the source changed at 12:08. Good for full charge time and
  checking `battery_rules` from 3.18 V to FULL, but an uninterrupted menu
  discharge from 100% with Battery Log on is still needed for an accurate
  discharge curve below 3.60 V.)*

So from 3.60 V it still recorded for 11 hours, and from 3.65 V for 14
hours. The firmware's table calls 3.60 V about 5% and 3.65 V about 14%,
and puts empty at 3.57 V. **It is far too gloomy at the bottom.** By the
table, both recordings should have started with the `Battery low`
question.

**The curve flattens around 3.6 V.** From 3.651 to 3.596 V took 3 hours
of recording: 0.30 mV a minute. On the menu between 4.05 and 3.69 V the
reading fell 0.45 mV a minute, and a recording draws about 1¼ times as
much as the menu. So near 3.6 V the reading falls at about half its
speed higher up.

**Hours left at each reading.** The two measured times above, plus the
night on the menu (`battery_0059`) turned into recording time by dividing
by 1.2 (the walks gave 1.1–1.25), plus about 3.3 menu hours from full down
to 4.05 V (the 18 December estimate). Readings are on the menu with the
screen on. Below 3.60 V there are no readings: the table assumes the
reading keeps falling at 0.30 mV a minute until it cuts out, which puts
empty at about 3.39 V. A LiPo battery usually falls faster near the end,
which would leave more time at each reading than this, so the guess
errs on the safe side. The 3.1 V found the next morning fits that: the
real end is lower and steeper than the guess.

| Reading | Face-down recording left | Left | Firmware table now |
|---|---|---|---|
| 4.19 V | about 29 hours | 100% | 100% |
| 4.10 V | 28 hours | 96% | 98% |
| 4.05 V | 26½ hours | 91% | 83% |
| 3.95 V | 23 hours | 80% | 65% |
| 3.85 V | 20 hours | 70% | 46% |
| 3.75 V | 17 hours | 59% | 30% |
| 3.70 V | 15½ hours | 54% | 23% |
| 3.65 V | 14 hours | 49% | 14% |
| 3.60 V | 11½ hours | 39% | 5% |
| 3.55 V | 8½ hours (guess) | 30% | 0% |
| 3.50 V | 6 hours (guess) | 20% | 0% |
| 3.45 V | 3 hours (guess) | 11% | 0% |

As a table for `battery_pct()`, straight lines between: 3.39 V 0%,
3.60 V 39%, 3.65 V 49%, 3.70 V 54%, 4.05 V 91%, 4.10 V 96%, 4.19 V 100%.

- **How sure:** changing the 1.2 to 1.1 or 1.25, or the top from 2 to 4½
  menu hours, moves each figure down to 3.60 V by 2 points or less. The
  step from 3.65 to 3.70 V joins two different days with a short charge
  in between, so the 49% could be a few points out. One battery, one run.
- **It is close to the Meshtastic curve** (top of this section) down to
  3.6 V: ours is up to about 7 points higher. Below 3.6 V Meshtastic's
  is more hopeful than our guess (it has 3.42 V at 20%).
- **A full battery lasts about 29 hours of face-down recording**, about
  3½% an hour, not the 15 hours estimated on 18 December. That estimate
  rested on a guessed charger current (300 mA) and a guessed bottom; the
  run to empty replaces both.
- **The low warning would move.** With this table, "under 20%" comes at
  about 3.50 V, with about 6 hours of recording left by the safe-side
  guess. With the table in the firmware now it comes at 3.68 V, with
  about 15 hours left.

**Still to do:**

1. Put the new table into `battery_pct()` (offered 19 December, not
   done). Replaced by the table from the charge: see "Charge from empty".
2. Measure below 3.60 V: on the menu with Battery Log on until it
   switches off. The log writes every 10 s, so its last lines show where
   it cuts out. From full that is about 35 hours, and gives the whole
   curve at one load in one file.

### Charge from empty (19 December)

affix-kitty charged from flat in one go, with Battery Log on: on the
Mac's USB from 09:36 to 12:08, then on a wall plug (switch on, on the
menu) until the charger stopped at about 17:20. Card files
`battery_0079` to `battery_0121`; `battery_0121` is the whole wall-plug
part in one file. Copies are in `tracks/affix-kitty_2026-12-19/`, on the
Mac only, with the Mac's clock-time log
(`charge_from_empty_usb_log_2026-12-19.txt`).

- **7 hours 40 minutes from flat to full.** The reading started at
  3.18 V and topped out at 4.204 V. Then the charger stopped: the
  reading stepped down 7 mV and Battery Log said FULL in the same test,
  as designed. It settled at 4.19 V.
- **The Mac and the wall plug charged at the same speed.** Just before
  the move the reading rose 1.1–1.5 mV a minute; just after, 1.2–1.4.
  On USB the Cardputer runs from the cable, not the battery, so all of
  the charger's current went into the battery.
- **The shape:** a fast climb in the first 20 minutes (3.18 → 3.52 V);
  the slowest part from 3.55 to 3.75 V (10:00 to 12:30, 1–1.5 mV a
  minute); a steady 2–3 mV a minute up to 4.10 V (15:05); then slower
  and slower for the last two hours.
- **Charging lifts the reading.** Unplugging dropped it by 97 mV at
  10:07 (from 3.547 V) and by 77 mV at 12:08 (from 3.728 V), within
  5 seconds. It keeps sinking for a while after that.

**How a charge gives the curve.** While the charger gives a steady
current, every minute on it puts in the same amount. So the minutes can
be counted like a measuring jug. The last two hours count for only a
bit over one hour, because the charger slows down as the battery nears
full.
That makes about 6¾ "full-speed hours" in all. Two more steps:

1. **Where empty is.** The recording stopped at 08:28; the charge
   started at 09:36. In between, the GPS kept running off the battery
   (see "What the parts do near empty"). That is taken as the first 7
   minutes of the charge. So the Cardputer itself stops at about
   **3.2 V** on the menu, and the battery then sank to about 3.1 V.
2. **Matching charging readings to menu readings.** The run to empty
   says 3.60 V on the menu has about 39% left. At 39% of the way through
   the charge (about 12:20) the charging reading was 3.74 V: 140 mV
   higher. Lower down, the gap is a bit bigger, as the unplugging drops
   showed (20 mV bigger at 10:07 than at 12:08).

An example: **3.45 V on the menu.** Charging, the reading passed about
3.60 V (3.45 V plus a 155 mV gap) one hour in, at 10:36. One hour, less
the 7 minutes below empty, out of 6¾ hours is **13%**. At the
Cardputer's face-down recording speed (29 hours for a full battery,
from the run to empty) that is about **4 hours**.

**The curve.** Menu readings with the screen on. Hours are face-down
`GPS + GSR` recording.

| Menu reading | Left | Recording left | Table in the firmware now |
|---|---|---|---|
| 4.19 V | 100% | 29 hours | 100% |
| 4.10 V | 96% | 28 hours | 98% |
| 4.05 V | 90% | 26½ hours | 83% |
| 3.95 V | 80% | 23½ hours | 65% |
| 3.85 V | 69% | 20 hours | 46% |
| 3.75 V | 59% | 17 hours | 30% |
| 3.70 V | 53% | 15½ hours | 23% |
| 3.65 V | 48% | 14 hours | 14% |
| 3.60 V | 39% | 11½ hours | 5% |
| 3.55 V | 29% | 8½ hours | 0% |
| 3.50 V | 19% | 5½ hours | 0% |
| 3.45 V | 13% | 4 hours | 0% |
| 3.40 V | 8% | 2½ hours | 0% |
| 3.35 V | 3% | 1 hour | 0% |
| 3.20 V | 0% | stops | 0% |

As a table for `battery_pct()`, straight lines between: 3.20 V 0%,
3.35 V 3%, 3.40 V 8%, 3.45 V 13%, 3.50 V 19%, 3.55 V 29%, 3.60 V 39%,
3.65 V 48%, 3.70 V 53%, 4.05 V 90%, 4.10 V 96%, 4.19 V 100%. It stays
within about 1 point of the worked-out curve.

- **From 3.50 V up, the table offered on 19 December was right**, within
  about 1½ points: the charge agrees with the run to empty there.
- **Below 3.50 V there is more left than that table guessed.** It put
  empty at 3.39 V and 3.40 V at 2%. In fact 3.40 V still has about 8%
  (2½ hours), and the end comes at about 3.2 V, after a steep fall from
  3.40 V.
- **Around 3.55–3.65 V the reading hardly moves.** About a fifth of the
  battery goes in that 0.1 V. So there, a few mV of wobble is a few
  percent.

**How sure.** Above 3.60 V, about as sure as the run to empty: a few
points either way.
Below, it rests on guesses: the gap between charging and menu readings,
how much the last two hours of the charge count, how long the GPS ran
after the end, and the recording-to-menu ratio. Trying sensible values
for each moves 3.50 V between 14% and 27%, 3.45 V between 8% and 19%,
and 3.40 V between 2% and 14%. The table takes the middle of each. Below
3.35 V it is rough: in the first minutes of a charge the reading climbs
fast for reasons other than charge. One battery, one charge.

**What it changed in the firmware (19 December):**

- "Battery low" (under 20%) now comes at about **3.50 V**, with about
  5½ hours of face-down recording left; before, it came at 3.68 V, with
  about 15 hours left. It clears again at 3.52 V (23%).
- The battery guard plan's stop at about 3.40 V (below) would leave about
  8%, 2½ hours, unused. That is the price of stopping before the 3.3 V
  supply starts to follow the battery down.

**Still to do:**

1. Put the table into `battery_pct()`, with the low warning, tests and
   README to match. Done (19 December), flashed on affix-kitty.
2. The one direct check of the bottom is still a menu run from full to
   empty with Battery Log on (about 35 hours).
3. Another Cardputer's battery, to see how much batteries differ.

### The dip follows the voltage (27 December)

After a 45-minute walk on affix-kitty the dip had gone from 9 mV to
14.5 mV. That looks like a change in the battery, but it isn't. The dip
depends on the voltage at that moment, and it goes up and down as the
battery drains:

| Reading | Dip in an earlier log (`battery_0019`) | Dip on 27 December |
|---|---|---|
| 4.136 V | 15.1 mV | 15.4 mV |
| 4.128 V | 10.8 mV | 11.4 mV |
| 4.122 V | 8.0 mV | 9.0–9.2 mV |
| 4.120 V | 10.4 mV | 11.3 mV |

- **It repeats.** Two long runs on different firmware (`battery_0037` and
  `battery_0059`) give nearly the same ups and downs from 3.85 to 4.06 V
  (a match of 0.96 out of 1). Over the 12-hour run in `battery_0059` the
  dip mostly moved between 10 and 19 mV.
- **The likely cause is the Cardputer's own voltage readings,** which seem
  to have slightly uneven steps, like a ruler with some marks too close
  together. If so, the reading should also fall faster wherever the dip is
  bigger, and it does: a match of 0.83 in `battery_0059` (chance alone gives
  up to 0.65), 0.72 in `battery_0037` and 0.93 in the short stretch of
  `battery_0019`. It hasn't been checked against a meter.
- **Near 4.12 V the dip comes close to the 7 mV USB line.** The lowest on
  battery was 7.4 mV. No wrong answer has been seen there. If one came, a
  nearly full battery would show as on USB power until the reading moved on.
  A Cardputer whose dips are smaller, such as BioMapping-2C6C (9–10 mV with
  the screen on), could cross the line at such a spot. That hasn't been
  checked.
- **So compare dips only at the same voltage,** and look at the dip against
  the voltage before moving the 7 or 12 mV lines.

### What the parts do near empty (from the schematic)

From page 1 of M5Stack's schematic (`Sch_M5CardputerAdv_v1.0`). The
battery reaches the rest of the Cardputer through the power switch (two
P-channel transistors, Q2 and Q3, worked by SW1) and Q1, which a reset
chip (CN809J) turns off when USB power is there. On USB the Cardputer runs
from USB through a diode (D1) instead. From there, two separate paths:

- **The Cardputer's own 3.3 V** (ESP32, SD card, keyboard, motion sensor,
  sound chip, speaker amplifier) comes from a step-down regulator,
  SY8089, set to 3.32 V. It can only lower a voltage, so once the battery
  is under about 3.35 V it passes the battery straight through (it can
  run fully on, 100% duty). At a 3.1 V battery these parts run at about
  3.1 V. Datasheet limits, roughly: ESP32 3.0 V (its brown-out reset
  trips lower, around 2.4–2.5 V by ESP-IDF's figures), SD card 2.7 V,
  SY8089 switches off near 2.5 V.
- **Our board** (GSR and GPS) takes EXT 5V out, which comes from a boost
  converter, SY7088, set to 5.3 V, then a diode (D2): about 4.9 V. The
  boost holds that whatever the battery does, down to about 2.3 V. Our
  board's TLV75533 then makes 3.3 V from it. It is a linear regulator:
  it burns off the extra 1.6 V as heat, and needs only a little over
  3.3 V in. **So the GSR's 0.5 V bias, the op-amp, the ADS1115 and the
  GPS see the same 3.3 V from full to empty.** That is why `biomap_0050`
  shows no change right up to its last row. Readings near empty can be
  trusted.

So the end comes from the Cardputer's side, not ours: its 3.3 V sinks with
the battery until the ESP32 resets, or the battery's own protection
switches it off, if the pack has one (it isn't on the schematic). Either
way it is sudden, which fits what happened.

**After it dies, the battery keeps draining.** The boost's enable pin is
wired to its own input, so it is on whenever the switch is on, and the
firmware can't turn it off. With the ESP32 stopped, our board's GPS
(10–20 mA) still runs from the flat battery, until the boost gives up
near 2.3 V. That is deep enough to harm a LiPo battery, and it would get
there within an hour or so. Only the power switch stops it. This time it
was flat for under an hour and came back at about 3.1 V.

**A power cut while writing can also damage the SD card's file system.**
It survived this time: every file downloaded.

So the thing to avoid is the device dying, not low voltage itself.

### Plan: stop before the battery is flat (19 December, not built)

**What was built instead (19 December).** The realistic way to run it
flat is not a walk (a full battery lasts about 29 hours, and the red
battery warns before a recording) but a Cardputer left switched on: on
the menu the screen goes dark after 20 s, so it looks off. So the first
piece built is only this: on the menu screens, on its battery (the check
says "battery", not on USB), after an hour with no key press, it puts the
GPS, motion sensor, sound chip and screen to sleep and goes into deep
sleep (`sleep_cardputer.cpp`, rule `battery_rules_sleep_due()`). A key or
the power switch wakes it into a normal start-up. While asleep it holds
the line to the GPS high (our board has no pull-up on it, only a series
resistor, so a floating line would wake the GPS) and the backlight and IR
LED low. Not while Battery Log is on, so runs down on the menu can still
be measured. Checked over USB with a 5 s test sleep (`hw_test.py sleep`):
it goes, wakes, and the GPS stayed asleep throughout. A real key woke it
too, and the keyboard worked after the wake. The drain while
asleep (step 4) is still to be measured. The full guard below stays a
plan.

The same hour now applies outside the menu too, wherever nothing is
being recorded: `GPS + GSR`, `GSR Only` and Diagnostics not recording
(an armed recording still waiting for the GPS included), and Live Stream
with no phone connected. The session is closed the normal way first (GSR
sensor off, GPS stopped and asleep, Bluetooth off). Not GSR Audio, the
calibration wizard, the Resistor Test, or a recording; those are left to
the guard. `hw_test.py sleep_session` checks that a recording refuses the
test sleep and that GSR Only closes first.

After a review the same day: the hour now starts again whenever a screen
becomes one that may sleep (before, a phone dropping out of an hour-long
Live Stream, or a long recording stopped by a card fault, slept at once);
a session still "checking" the battery (opened before the menu's check
had an answer) may sleep unless a computer is on the USB cable (before,
it never could); the G0 button wakes it too (checked on affix-kitty: G0
also chooses programming mode at power-on, but waking from sleep with it
held gave a normal start-up); closing a session for sleep
is silent; and the SD card's select line is held high while asleep, so
the card stays idle. The drain check (step 4) should include a sleep
after a recording, when the card has been busy. The card is always
started at power-on (the settings are on it), so there is no "never
used" case.

Nothing the firmware can do cuts the battery off completely: the power
switch and the 5 V boost aren't under its control. What it can do is stop
cleanly while there is still a little left, then draw as little as
possible. That keeps the recording and the card safe, and turns "flat in
about an hour" into "flat in days", which is time to switch it off or
charge it.

**1. Pick the two levels.** From the curve (the charge from empty on 19
December shapes the bottom):

- *Warning*: a sound about an hour of recording before the stop, so a
  walker can finish.
- *Stop*: about 3.40 V. That is above where the Cardputer's own 3.3 V
  starts to sink (about 3.35 V), and leaves about 8%: enough for days of
  sleep, at the price of about 2½ hours of recording (see "Charge from
  empty").

**2. A battery guard in the firmware.** One piece that runs in every
mode except a recording: menu, Live Stream, GSR Audio, Wi-Fi Files.

**Decided 26 December: the battery is never read during a recording.** So
the guard can't stop a recording near empty, and the points below about
recordings no longer apply. `load_test.cpp`, the only file that reads the
battery, refuses while a recording runs, and `test_load_test.cpp` checks
it. The warning before a recording starts is what protects a walk.

- A plain battery reading every 10 s (the same 128-reading average used
  after a walk; not the 1.2 s load test). Not stored in the recording,
  not shown on the recording screens.
- It acts on the median of the last few minutes, so a short dip (a sound,
  an SD card write, the GPS starting, Wi-Fi) can't trigger it. Never on
  USB power.
- Warning level: the low sound, repeated every few minutes.
- Stop level: end the recording the normal way (End line written, file
  closed), play a distinct short "empty" sound, show "Battery empty:
  switch off and charge", then put everything to sleep: GPS to backup
  mode, ADS1115 to power-down, motion sensor suspended, screen chip
  asleep, speaker amplifier off, and the ESP32 into deep sleep with
  nothing to wake it. Switching off and on again (as for charging) is
  the way out.
- *At start-up*: if the first reading is under the stop level, the
  start-up check decides between USB (charging: carry on) and battery
  (show "Battery empty" and go back to sleep). Without this a flat
  Cardputer switched on again would start up, die, and drain further.
- Its rules in plain C with host tests, like `battery_rules.c`: dips
  ignored, USB never stops, start-up while charging from empty carries
  on (it read 3.18 V this morning).
- *Design constraints from the 19 December review (address before building):*
  - **Do not block 128 ms every 10 s:** `load_test_level(128)` sleeps
    128 ms on the main loop, which would miss a 10 Hz (100 ms) recording
    tick every 10 s and risk glitching GSR Audio. Sample non-blockingly
    (e.g. one `analogReadMilliVolts(BAT_PIN)` per tick or a quick burst
    under 1 ms) and accumulate/median over 10 s.
  - **A charger can't be seen in a session:** load tests stop inside a
    session, so `g_rules.power` keeps the menu's last answer.
    `battery_cardputer_on_usb()` allows for this: away from the menu only a
    computer counts as USB power. The guard still has to decide what to do
    in a session on a wall charger with a nearly empty battery.
  - **Start-up guard vs. weak chargers & brownout below 3.40 V:** an
    in-between dip (7–12 mV) with no prior answer currently resolves to
    `BatteryOnBattery` immediately, which would falsely deep-sleep a
    3.18 V battery charging on a weak wall charger; and a 1.2 s 40 mA
    240 MHz load test on a genuinely flat cell risks browning out before
    two tests finish. Check `Serial.isPlugged()` first and require a brief
    non-rising check (or gentler probe) before sleeping on boot.
  - **Readable empty message:** USB-C backfeed still prevents charging in
    deep sleep until SW1 is flipped OFF, so keep *"Battery empty: switch
    off and charge"* lit for several seconds before shutting the screen off.

**3. Test it without running the battery down.** A serial command that
pretends the reading is lower (for example 3.45 V, then 3.38 V), driven
by `hw_test.py`: the warning sound, the clean stop, the End line, the
sleep, and the start-up check. Then one real run to empty to confirm.

**4. Measure what it still draws asleep.** Estimate: our board with the
GPS asleep about 0.2–0.3 mA (the OPA2333 op-amp 0.03 mA, the bias
divider 0.05 mA, the regulator 0.03 mA, the GPS in backup mode), the
Cardputer's own parts asleep perhaps as much again, plus the two
converters idling: roughly 0.5–1 mA in all. A few percent left is then
2–4 days. To measure it, put it to sleep at a known reading, read it
again a day later: near the bottom 1% moves the reading by tens of mV.

**5. Hardware, next board revision (optional).** Our board's regulator
(TLV75533) has an on/off pin, now tied to its input so it is always on.
Wiring it instead to the cable's spare 8th pin (today the ADC ready
line, which the firmware doesn't use) and on to G4, with a resistor
pulling it to off, means our board is only on while the ESP32 holds it
on. Whenever the ESP32 isn't running (deep sleep, a reset, a sudden
death) the GPS and GSR switch off by themselves. That covers the sudden
cases the firmware can't, and roughly halves the sleep drain. Price: the
GPS loses its stored data each time (the backup cell isn't fitted), and
G4 is the hard-to-reach leg (no wire fitted yet). On rev G boards it is a
fiddly modification: lift the regulator's on/off leg, add the resistor,
wire it to G4.

**6. Check the battery itself.** Most LiPo packs have a small
protection board under the tape where the wires leave the cell. It cuts
the cell off at about 2.5–3.0 V: the last safety net, below everything
above. It isn't on the Cardputer's schematic, so look at the pack.

## Side findings

- [docs/todo.md](../todo.md) says the library's line ends at 4.15 V. It ends
  at 4.10 V: the code subtracts 3300 but divides by 4150 − 3350.
- The device-test firmware's battery step says "On USB the charger holds the
  battery near 4.2 V". That is only true near full, or with the switch off.
  With the switch on and a half-full battery it read 3.91 V.

## Next

1. Watch logger 0.6 through a real charge: CHARGING all the way, FULL soon
   after the charger stops, and no screen wake for it.
2. Flash logger 0.7. Switch it on already plugged in at about 85–95%:
   FULL? at first, CHARGING after about 15 minutes, no screen wake.
3. Flip the switch while plugged in and nearly full: "Turn on", then
   "Charging" when switched back.
4. Build the two rule changes the main firmware needs (starting again
   after a break, and ignoring a rising reading after a break or a key) in
   the logger first, with host tests that play the stories that went
   wrong. See "In the main firmware". Done (12 December): built in the
   shared rules, with host tests.
5. A full discharge run, to get each Cardputer's battery curve. Half
   done (18 December): affix-kitty's logs give the curve down to 3.66 V
   and the cost of a walk, but not the bottom. See "Measured on
   affix-kitty". Run to empty on 18–19 December: the curve down to
   3.60 V, and about 29 hours of face-down recording from full. See
   "Run to empty". Charge from empty on 19 December: the bottom of the curve,
   empty at about 3.2 V. See "Charge from empty".
6. Measure 5VI on battery.
7. Try it with the Bio Mapping board fitted.

It is in the main firmware now (see "In the main firmware"); the checks it
owes on a Cardputer are listed there and in docs/todo.md.
