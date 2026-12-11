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
    output, about 4.15 V, whatever the battery holds. With the switch on it
    reads the real battery.
  - **The dip.** Make the Cardputer draw a little more current for a moment
    and watch the battery reading. On battery it dips by 13–21 mV
    (thousandths of a volt). On USB power, from a computer or a wall plug, it
    usually moves only 1–7 mV, because USB is feeding the load, not the
    battery.
  - **The direction.** Charging makes the reading rise; on battery it is
    flat or falls. This settles the dips that land in between.
- **Together they give a clear answer** in almost every case: on battery,
  charging, or switch off. A test firmware now shows this on the screen and
  logs it ([firmware/cardputer_battery/](../../firmware/cardputer_battery/)).
  It answers within a few seconds of a change.
- **One gap remains:** on USB power with a high reading, a full battery and
  a switch that is off look the same. The firmware can only tell them apart
  if it saw the switch go off, or saw the battery low earlier.
- **FULL comes too early.** It says FULL once the reading passes 4.08 V on
  USB power, but while charging that happens at about four-fifths full. A
  fix is planned: see
  [FULL comes too early](#full-comes-too-early-to-fix).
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

## Where things stand (evening of 11 December)

### The firmware

Battery logger 0.3, in
[firmware/cardputer_battery/](../../firmware/cardputer_battery/). It is a
separate test firmware: nothing is in the main Bio Mapping firmware yet.

- The screen says ON BATTERY, CHARGING, FULL, FULL?, SWITCH OFF or
  SWITCH OFF?, then turns itself off.
- It answers about 3 s after start-up, and within a few seconds of plugging
  in, unplugging or the switch. Each test takes 1.2 s.
- It saves a row every 10 s to `/sd/biomapping/battery_NNNN.csv`, a new file
  each power-on, for each Cardputer's own battery curves.

### What has been shown

On two Cardputers (BioMapping-2C6C and BioMapping-9158, neither with the
Bio Mapping board), on a Mac, a USB hub and a wall charger:

- With the switch off on USB, the reading is the charger's own output,
  4.15–4.16 V, on both.
- The dip tells the battery (13–21 mV) from USB power (usually 1–5 mV).
- Once it had settled after each change, every answer the logger gave in
  the tests was right.
- Plugged in while running, neither Cardputer charges and a computer can't
  see it. To charge: switch off, plug in, switch on.

### Running now

An overnight charge. Both Cardputers are on the same Apple two-port USB-C
charger: BioMapping-9158 runs logger 0.3 (the fast test), BioMapping-2C6C
runs logger 0.1 (the old slow test). Both said CHARGING before they were
left. In the morning, their logs will show how charging ended on each: the
top voltage, and whether the reading levelled off smoothly or stopped and
started.

During the night, BioMapping-9158's screen came on saying FULL at 4.08 V,
then went off again. It was still charging (see the next section). It isn't
clear whether the screen woke by itself, because the answer changed, or from
a knock on the keyboard. The log's `screen` and `verdict` columns will show
which.

### FULL comes too early (to fix)

On USB power, the logger says CHARGING below 4.08 V and FULL above it. The
line was chosen from only two readings: a half-charged battery read about
3.93 V while charging, and the switch off read about 4.15 V. No charge had
yet been watched up to the top.

But while charging, the reading sits about 0.09 V above the battery's own
level. So 4.08 V on the screen means about 4.0 V in the battery, which is
roughly four-fifths full. The charger carries on until the battery reaches
4.2 V, then stops by itself. What the screen says has no effect on it.
Loggers 0.1 and 0.3 both use this rule.

The planned change, once the overnight logs have been read:

- **Above 4.08 V, keep saying CHARGING while the reading is still rising.**
  Say FULL only once the reading is high and has stopped rising. Until the
  direction is known (it needs 2 minutes with the screen unchanged), keep
  the last answer. The checks for the switch being off (the jump up, and the
  battery last seen low) stay as they are.
- **Don't wake the screen when CHARGING turns into FULL.** Nothing needs
  doing then. Keep waking it for answers that need something done, such as
  ON BATTERY and SWITCH OFF.

What to look for in the overnight logs first, to set the numbers:

- **The highest reading while charging.** Probably close to 4.2 V.
- **How the end of the charge looks.** Near the top, the charger holds the
  battery at 4.2 V while the current slowly falls. So the reading may sit
  flat for a while before the charger stops, and "stopped rising" may come
  a little before the real end. When the charger stops, the reading may
  fall back a little, which could mark the real end better. Or the charger
  may stop and start again.
- **How slowly it rises just before it levels off.** The rule must not
  mistake a slow rise for "stopped": at 4.01 V, the first Cardputer rose
  only 2.3 mV a minute.
- **How often the answer flipped** between charging and full as the reading
  passed 4.08 V. Each flip wakes the screen, and small wobbles in the
  reading could cause several.

### Open questions

- **Does the load test cut charging short?** On a supply that struggles a
  little (the USB hub gave dips of 6–7 mV while charging), each load step
  takes some charging current. Near full, the charger chip might take that
  as "full" and stop early, at about 4.1 V instead of 4.2 V. Not seen yet;
  the overnight logs will show it. If it happens, the fix is to skip the
  test on USB power above 4.1 V, where the level alone gives the answer.
- **The direction rule has never had to decide.** It needs 2 minutes with the
  screen unchanged, and every test so far had key presses. A long run with
  the screen off will show it working.
- **Why plugging in while running fails** is still a theory (power leaking
  backwards onto the USB 5 V wire). Measuring 5VI to GND on battery, with
  nothing plugged in, would confirm or rule it out.
- **Full, or switch off?** On USB power with a high reading, it can only tell
  them apart if it saw the change happen, or saw the battery low earlier. A
  wire from the battery's + pad to a spare input would close this gap.
- **The battery percentage** needs each Cardputer's own curve, from a full
  discharge run.
- **The fast test has run on one Cardputer only.** The first still runs
  logger 0.1.
- **Testing without someone there** needs a USB hub that really switches
  its ports' power. The hub tried only cuts the data.

### Before any of it goes into the main firmware

- Check the GSR readings with the test running. A load switching five times
  a second could show up as a small ripple. Or run the test only when not
  recording.
- On battery, the GPS draws current four times a second, which could blur a
  test that runs five times a second by a mV or two.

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
[battery logger](../../firmware/cardputer_battery/) uses the IR LED on the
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
  [FULL comes too early](#full-comes-too-early-to-fix).)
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

The main firmware's percentage comes from M5Stack's library: a straight line
from 3.30 V (0%) to 4.10 V (100%). A real LiPo battery isn't straight. It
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

## Side findings

- [docs/todo.md](../todo.md) says the library's line ends at 4.15 V. It ends
  at 4.10 V: the code subtracts 3300 but divides by 4150 − 3350.
- The device-test firmware's battery step says "On USB the charger holds the
  battery near 4.2 V". That is only true near full, or with the switch off.
  With the switch on and a half-full battery it read 3.91 V.

## Next

1. Read the two overnight logs and compare how charging ended.
2. From what they show, change when it says FULL, and stop the screen waking
   for it (see [FULL comes too early](#full-comes-too-early-to-fix)).
3. A full discharge run, to get each Cardputer's battery curve.
4. Measure 5VI on battery.
5. Put logger 0.3 on the first Cardputer, and try it with the Bio Mapping
   board fitted.
6. Only then, decide what goes into the main firmware.
