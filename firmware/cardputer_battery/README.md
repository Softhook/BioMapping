# Battery logger (test firmware)

A small separate firmware for the Cardputer ADV. It shows on the screen
whether the battery is charging, turns the screen off once it knows, and
saves the battery reading to the SD card about every 10 s. There is one
file per power-on, so each Cardputer builds up its own charging and
discharging curves. Nothing here is in the main firmware yet: it is for
trying the ideas out until they are reliable. The tests behind it are in
[docs/findings/cardputer_charge_detection_2026_12_11.md](../../docs/findings/cardputer_charge_detection_2026_12_11.md).

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: one line per cycle
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## How to charge it

**Switch OFF, plug in, then switch ON.** If you plug it in while it is
already running on its battery, it doesn't charge, and a computer can't see
it either (see [Plugging in while it's on](#plugging-in-while-its-on)). The
screen then keeps saying ON BATTERY, which is true.

## The screen

It starts on CHECKING and gives its first answer after about 3 s. After a
change (plugging in, unplugging, the switch) it answers again within a few
seconds.

| Shows | Means | Screen goes off |
|---|---|---|
| **CHECKING** | Measuring, just after start-up or a change | Stays on |
| **ON BATTERY** | The battery is running it. Also shown when a cable is in but no power comes through it | After 20 s |
| **CHARGING** | USB (computer or wall plug) is powering it, and the battery is charging | After 20 s |
| **FULL** | On USB power, reading 4.08 V or more. It saw the switch on earlier, so it can't be off. Says this too early, while still charging: see [Limits](#limits) | After 20 s |
| **FULL?** | On USB power, reading high. Either full, or the switch is off: it can't tell which | After 60 s |
| **SWITCH OFF** | The reading jumped up while on USB power: the switch has just been turned off. Not charging | Stays on |
| **SWITCH OFF?** | Started on USB power reading high, but the battery was last seen low on its own, so it can't be full. Not charging | After 60 s |

The screen comes back on by itself when the answer changes (but not for
CHECKING). Below the answer:

- **Battery** — the reading in volts. Once the screen has stayed the same
  (on, or off) for 2 minutes, also which way it is going, in mV a minute.
  On a charger it should rise.
- **Dip** — how far the reading fell under the extra load (see below).
  7 mV or less means USB power; 12 mV or more means the battery.
- The log file's name and how many rows it has.
- On ON BATTERY, a reminder of how to charge.

Keys: **any key** turns the screen on (and does nothing else); **D** turns it
off. Off means the light is off and the screen's own chip is asleep.

## How it decides

The Cardputer can't ask its charger anything: the charger chip's "charging"
and "full" outputs aren't connected, and nothing senses USB power. Three
clues stand in for them.

- **The level.** The battery reading is taken on the charger's side of the
  power switch. With the switch off and USB in, it reads the charger's own
  output, about 4.15–4.16 V on both Cardputers tested, whatever the battery
  holds. With the switch on it reads the real battery (about 0.1 V higher
  while charging).
- **The dip.** Each cycle it briefly draws more current and watches the
  reading. The extra load is the IR LED on the top edge (invisible to the
  eye, and lit steadily, so remote controls ignore it) and one busy
  processor core. On battery, the battery feeds that load and the reading
  dips by about 14–15 mV. On USB power, USB feeds it and the battery isn't in
  that path, so the reading usually moves only 1–5 mV.
- **The direction.** Charging makes the reading rise, by 2–12 mV a minute
  in the tests. On battery it is flat or falls.

So:

- **Dip 7 mV or less:** USB power. Below 4.08 V that is **CHARGING**,
  otherwise **FULL** or **SWITCH OFF**.
- **Dip 12 mV or more:** **ON BATTERY**.
- **In between:** the direction decides. Rising at 1.5 mV a minute or more
  means USB power; flat or falling means the battery. The direction needs
  2 minutes of readings with the screen staying the same (the screen's own
  current shifts the reading on battery by a few mV). Until then it keeps
  its last answer. Dips land in between on a wall charger that can't quite
  keep up, and when a cable is plugged in while it is running.

It uses the middle one of the last three dips, and needs at least two.

### Cycles

A cycle is one test of 1.2 s: the extra load off for a tenth of a second,
then on for a tenth, six times over. In each tenth it reads the battery every
thousandth of a second, after skipping the first 16 thousandths while the
reading moves to its new level. (On battery, nine tenths of the dip has
arrived 12 thousandths of a second after the load comes on.) The dip is the
average "off" reading minus the average "on" reading. Because they take
turns, a battery that is slowly rising or falling doesn't count as a dip.

A cycle only counts if the "off" readings of its first and second half agree
within 15 mV: they don't when the switch or cable changes part-way through.

- Once it has an answer, a cycle starts every 10 s.
- While CHECKING, cycles run back to back (every 1.5 s), until it has an
  answer or three dips. With three dips in between and no direction yet, it
  waits at the normal pace: the direction takes minutes anyway.
- Between cycles it takes a quick reading every half second. If the reading
  has moved 30 mV or more from the last cycle (the switch, or a cable going
  in or out), a cycle starts at once and the check starts again.
- A jump **up** of 0.1 V or more while on USB power is the switch going off:
  the battery leaves, and the charger's own output is left.

## The logs

- Files go to `/sd/biomapping/`, for example `battery_0004.csv`, a new
  number each power-on. Nothing is overwritten.
- One row every 10 s (every 1.5 s while checking), about 500 KB a day. Each
  row is saved at once, so a flat battery loses nothing.
- There is no clock: `ms` counts from power-on.

To read them over USB, open the serial monitor and type:

```
list          the battery logs on the card, with their sizes
dump 4        prints battery_0004.csv
```

Or flash the main firmware and use **Wi-Fi Files**, as for the
[motion logs](../cardputer_motion/README.md#getting-the-logs-off).

### File format

```
# Battery test log
# Firmware:battery-logger 0.3 (<commit>)
# HardwareAddress:9C:CC:01:E2:91:58
# Start:reset=power on,last_battery_mv=3863
# Clock:none; ms counts from power-on
# Cycle:..., # why ..., # batt_mv ..., # dip_mv ..., # spread_mv ..., # slope_mv_min ..., # Rules:..., # usb_link ..., # screen ...
cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,usb_link,screen,used,verdict
1,568,start,4159.7,1.73,0.3,,1,1,1,checking
```

| Column | Meaning |
|---|---|
| `cycle` | Counts from 1 |
| `ms` | When the cycle started, ms from power-on |
| `why` | What started it: `start`, `timer` (every 10 s), `fast` (while checking) or `step` (the reading moved between cycles) |
| `batt_mv` | The battery reading in mV (the charger's side of the switch) |
| `dip_mv` | How far the reading fell under the extra load |
| `spread_mv` | How far apart the "off" readings of the test's first and second half were |
| `slope_mv_min` | Which way the reading is going, in mV a minute. Blank until there are 2 minutes of it |
| `usb_link` | 1 while a computer is talking to it over USB. A wall plug gives 0 |
| `screen` | 1 if the screen was on at the end of the cycle |
| `used` | 1 if the cycle counted: spread under 15 mV, and no key or screen change during it |
| `verdict` | What the screen showed: `checking`, `battery`, `charging`, `full`, `full_or_switch_off`, `switch_off` |

`last_battery_mv` in the header is the battery level it last saw on its own
battery, kept across power-offs. It is what lets it say SWITCH OFF? at
start-up.

## Plugging in while it's on

Plugged in while it is running on its battery, the Cardputer doesn't charge
and a computer can't see it. Switching off and on again fixes it. This
happened every time, on both Cardputers, on a wall charger and on a Mac.

The likely cause: when the battery runs it, a little power leaks backwards
out of the USB socket, so the socket's 5 V wire sits at about 2.5–3 V
instead of 0 V. (The Stamp module inside has its own regulator from that
wire to 3.3 V; when the 3.3 V comes from the battery side, current leaks
back through it.) USB-C chargers and computer ports only switch their 5 V on
when the wire starts at 0 V, so they never switch on. Switching off stops
the leak, the wire drops to 0 V, and the charger switches on.

Not yet confirmed. To check: with it running on battery and nothing plugged
in, measure between the **5VI** and **GND** legs of the EXT socket. About
2.5–3 V means this is the cause; about 0 V means it isn't. An old USB-A
charger (USB-A to USB-C cable) doesn't make this check, so it would probably
charge even when plugged in while running.

## Limits

- **FULL comes too early.** It says FULL once the reading passes 4.08 V on
  USB power. While charging, that is only about four-fifths full: the
  charging current lifts the reading about 0.09 V above the battery's own
  level, and the charger carries on to 4.2 V. The screen also wakes for
  this change. A fix is planned: see
  [FULL comes too early](../../docs/findings/cardputer_charge_detection_2026_12_11.md#full-comes-too-early-to-fix)
  in the findings note.
- **FULL or switch off.** On USB power with a high reading, it can only tell
  the two apart if it saw the change happen, or saw the battery low earlier.
- **The direction needs quiet.** It needs 2 minutes with the screen staying
  the same, so it only helps once the screen has gone off, or when it is
  left alone. Close to full, charging rises slowly (2.3 mV a minute at
  4.01 V on one Cardputer), so a dip in between near full could be read as
  the battery.
- **Thresholds from two Cardputers.** BioMapping-2C6C and BioMapping-9158,
  neither with the Bio Mapping board, on one Mac, a USB hub and one wall
  charger. The short test has so far been tried on BioMapping-9158 only.
- **A weak USB port comes close to the 7 mV line.** On the hub, charging
  with the screen off, the dip was 6.2–7.0 mV. Above 7 mV it keeps its last
  answer and lets the direction decide, so it should stay CHARGING, but
  this hasn't been seen yet.
- **Not the main firmware's load.** The extra load is on about 6% of the
  time (40% while checking, which lasts a few seconds), there is no GPS or
  GSR, and the screen
  is mostly off. So a discharge run here gives the shape of the curve, not
  the main firmware's run time. With the Bio Mapping board fitted, its GPS
  draws power too; note that when comparing runs.
