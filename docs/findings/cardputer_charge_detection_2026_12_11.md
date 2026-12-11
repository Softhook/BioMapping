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
- **Two clues work instead, in software alone:**
  - **The level.** The battery reading is taken on the charger's side of the
    switch. With the switch off and USB in, it reads the charger's own
    output, about 4.15 V, whatever the battery holds. With the switch on it
    reads the real battery.
  - **The dip.** Make the Cardputer draw a little more current for a moment
    and watch the battery reading. On battery it dips by 14–19 mV
    (thousandths of a volt). On USB power, from a computer or a wall plug, it
    moves only 2–7 mV, because USB is feeding the load, not the battery.
- **Together they give a clear answer** in almost every case: on battery,
  charging, or switch off. A test firmware now shows this on the screen and
  logs it ([firmware/cardputer_battery/](../../firmware/cardputer_battery/)).
- **One gap remains:** on USB power with a high reading, a full battery and
  a switch that is off look the same. The firmware can only tell them apart
  if it saw the switch go off, or saw the battery low earlier.
- **A surprise:** plugged in while it is already running on its battery,
  the Cardputer doesn't charge at all, and a computer can't see it.
  Switching off and on again fixes it. So the way to charge is: **switch
  off, plug in, switch on.**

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
charge, then falls off quickly at the end. At 3.70 V the screen says 50%,
but a typical LiPo has only about 10–15% left. While charging, the reading
is also about 0.1 V high, so the percentage reads high too.

The battery logger is there to measure each Cardputer's own curve: charge
it full, unplug it, and let it run until it switches itself off. The share
of the run left at each voltage is the percentage at that voltage.

## Side findings

- [docs/todo.md](../todo.md) says the library's line ends at 4.15 V. It ends
  at 4.10 V: the code subtracts 3300 but divides by 4150 − 3350.
- The device-test firmware's battery step says "On USB the charger holds the
  battery near 4.2 V". That is only true near full, or with the switch off.
  With the switch on and a half-full battery it read 3.91 V.

## Next

- Measure 5VI on battery, to confirm why plugging in while it's on doesn't
  charge.
- A full discharge run with the battery logger, then a full charge, to get
  this Cardputer's two curves.
- Try the logger on a second Cardputer, to see whether its switch-off level
  and dips match.
- Only then, decide what goes into the main firmware.
