# Battery logger (test firmware)

A small separate firmware for the Cardputer ADV. It shows on the screen
whether the battery is charging, turns the screen off once it knows, and
saves the battery reading to the SD card about every 20 s. There is one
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

It starts on CHECKING and gives its first answer after about a minute.
After a change (plugging in, unplugging, the switch) it needs about a minute
again.

| Shows | Means | Screen goes off |
|---|---|---|
| **CHECKING** | Measuring. About a minute after start-up or after a big change | Stays on |
| **ON BATTERY** | The battery is running it. Also shown when a cable is in but no power comes through it | After 20 s |
| **CHARGING** | USB (computer or wall plug) is powering it, and the battery is charging | After 20 s |
| **FULL** | On USB power, and nearly or fully charged. It saw the switch on earlier, so it can't be off | After 20 s |
| **FULL?** | On USB power, reading high. Either full, or the switch is off: it can't tell which | After 60 s |
| **SWITCH OFF** | The reading jumped up while on USB power: the switch has just been turned off. Not charging | Stays on |
| **SWITCH OFF?** | Started on USB power reading high, but the battery was last seen low on its own, so it can't be full. Not charging | After 60 s |

The screen comes back on by itself when the answer changes (but not for
CHECKING). Below the answer:

- **Battery** — the reading in volts, and after 5 minutes how much it has
  risen or fallen over the last 10 minutes. On a charger it should rise.
- **Dip** — how far the reading fell under the extra load (see below). From
  10 mV up means the battery is feeding it.
- The log file's name and how many rows it has.
- On ON BATTERY, a reminder of how to charge.

Keys: **any key** turns the screen on (and does nothing else); **D** turns it
off.

## How it decides

The Cardputer can't ask its charger anything: the charger chip's "charging"
and "full" outputs aren't connected, and nothing senses USB power. Two clues
stand in for them.

- **The level.** The battery reading is taken on the charger's side of the
  power switch. With the switch off and USB in, it reads the charger's own
  output, about 4.15 V on the Cardputer tested, whatever the battery holds.
  With the switch on it reads the real battery (about 0.1 V higher while
  charging).
- **The dip.** In each 20 s cycle it briefly draws more current and watches
  the reading. The extra load is the IR LED on the top edge (invisible to the
  eye, and lit steadily, so remote controls ignore it) and one busy
  processor core. On battery, the battery feeds that load and the reading
  dips by 14–19 mV. On USB power, USB feeds it and the battery isn't in that
  path, so the reading moves only 2–7 mV.

So: a big dip means **ON BATTERY**. A small dip means USB power: below
4.08 V it is **CHARGING**, otherwise **FULL** or **SWITCH OFF**. A jump of
0.1 V or more between cycles means the switch or the cable changed, and it
checks again.

Each cycle tries the IR LED alone, the busy core alone, then both, and logs
all three dips. Only "both" is used to decide. On battery the IR LED gave
about 12 mV and the core about 4 mV, so the LED does most of the work.

## The logs

- Files go to `/sd/biomapping/`, for example `battery_0004.csv`, a new
  number each power-on. Nothing is overwritten.
- One row every 20 s, about 250 KB a day. Each row is saved at once, so a
  flat battery loses nothing.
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
# Firmware:battery-logger 0.1 (<commit>)
# HardwareAddress:70:AF:09:DF:2C:6C
# Start:reset=power on,last_battery_mv=3844
# Clock:none; ms counts from power-on
# Cycle:..., # batt_mv ..., # dip_*_mv ..., # Rules:..., # usb_link ..., # screen ...
cycle,ms,batt_mv,dip_ir_mv,dip_cpu_mv,dip_both_mv,usb_link,screen,disturbed,verdict
1,494,4150.2,2.67,0.40,2.68,1,1,0,checking
```

| Column | Meaning |
|---|---|
| `cycle` | Counts from 1 |
| `ms` | When the cycle started, ms from power-on |
| `batt_mv` | The battery reading in mV (the charger's side of the switch) |
| `dip_ir_mv`, `dip_cpu_mv`, `dip_both_mv` | How far the reading fell under each load |
| `usb_link` | 1 while a computer is talking to it over USB. A wall plug gives 0 |
| `screen` | 1 if the screen was on at the end of the cycle |
| `disturbed` | 1 if a key or the screen changed during the cycle. Its dips aren't used |
| `verdict` | What the screen showed: `checking`, `battery`, `charging`, `full`, `full_or_switch_off`, `switch_off` |

`last_battery_mv` in the header is the battery level it last saw on its own
battery, kept across power-offs. It is what lets it say SWITCH OFF? at
start-up.

## Plugging in while it's on

Plugged in while it is running on its battery, the Cardputer doesn't charge
and a computer can't see it. Switching off and on again fixes it. This
happened every time, on a wall charger and on a Mac.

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

- **About a minute behind.** Each answer needs two clean cycles.
- **FULL or switch off.** On USB power with a high reading, it can only tell
  the two apart if it saw the change happen, or saw the battery low earlier.
- **Set on one Cardputer.** The thresholds (10 mV dip, 4.08 V) come from
  BioMapping-2C6C. Another Cardputer may read its charger's output a little
  higher or lower; check its FULL? reading with the switch off.
- **Not the main firmware's load.** The extra load is on about a third of
  the time, there is no GPS or GSR, and the screen is mostly off. So a
  discharge run here gives the shape of the curve, not the main firmware's
  run time. With the Bio Mapping board fitted, its GPS draws power too;
  note that when comparing runs.
