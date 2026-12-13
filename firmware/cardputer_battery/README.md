# Battery logger (test firmware)

A small separate firmware for the Cardputer ADV. It shows on the screen
whether the battery is charging, turns the screen off once it knows, and
saves the battery reading to the SD card about every 10 s. There is one
file per power-on, so each Cardputer builds up its own charging and
discharging curves. It is for trying ideas out before they go into the main
firmware. The main firmware now has the same battery check on its menu
(and Options > Battery Log writes the same kind of file); this logger runs
the check all the time, on every screen state. The tests behind it are in
[docs/findings/cardputer_charge_detection_2026_12_11.md](../../docs/findings/cardputer_charge_detection_2026_12_11.md).

## Build and flash

From this folder:

```
pio run -t upload
pio device monitor      # optional: one line per cycle
```

(If `pio` isn't found: `~/.platformio/penv/bin/pio`.)

To go back to Bio Mapping, flash the main firmware again from `../cardputer/`.

## The code

The first three files are shared with the main firmware: they live in
`../cardputer/src/`, and this logger builds them from there
(`platformio.ini`), so both always use the same copy. `src/main.cpp` is the
only file of its own.

- `../cardputer/src/battery_rules.c` / `.h`: how each battery test's
  results become an answer (on battery, charging, full, switch off). Plain
  C with no Cardputer code in it, so it can be tested on a computer. Its
  "start again after a break" step is only used by the main firmware.
- `../cardputer/src/load_test.cpp` / `.h`: the battery test itself: the
  extra load switched off and on, and the readings taken.
- `../cardputer/src/battery_icon.cpp` / `.h`: the battery pictures and the
  header icon.
- `src/main.cpp`: when to test, the screen, the keys, the SD log and the
  USB commands.

The rules have a test that runs on the computer: `./run_tests.sh` from
`firmware/` runs it with the rest (`tests/test_battery_rules.c`).

## How to charge it

**Switch OFF, plug in, then switch ON.** If you plug it in while it is
already running on its battery, it doesn't charge, and a computer can't see
it either (see [Plugging in while it's on](#plugging-in-while-its-on)). The
screen then keeps saying ON BATTERY, which is true.

## The screen

The battery indicator is what the main firmware shows too; the rest of the
screen is for testing.

- **At start-up**, a big battery in the middle with a plain message, for
  3 s after the first answer (about 3 s after switching on). Any key skips
  it.
- **Then**, a header bar as in the main firmware, with a small battery at
  the top right, and the message in words below it.

| Battery picture | Top right | Message | When | Screen goes off |
|---|---|---|---|---|
| Grey outline | | Checking battery | The first few seconds, and after a change | Stays on |
| White, filled to its level | `63%` | On battery (start-up: Ready, with the percentage across the battery) | Running on its battery | After 20 s |
| Red | `12%` | Battery low: charge it soon | On its battery, under 20% (back to white from 23%) | After 20 s |
| Green, filling up over and over | `Charging` | Charging: leave it plugged in | Plugged in, charging, until the charger stops | After 20 s |
| Full and green | `100%` | Full: ready to use | Plugged in, charger finished. Also when it can't tell full from switch off (battery last seen nearly full); if it is really charging, a steady rise turns it into Charging after about 15 minutes | After 20 s (60 s if it can't tell) |
| Red cross | `Turn on` | Not charging: turn the switch ON | Plugged in with the switch off | Stays on if it saw the switch go off, otherwise 60 s |

The percentage is M5Stack's straight line, 3.30 V = 0% to 4.10 V = 100%,
the same number the main firmware shows now. A real battery isn't a
straight line: each Cardputer's own curve needs a discharge run.

The screen comes back on by itself when the answer changes, but not for
"checking", not between charging and full, and not when a steady rise turns
FULL? into CHARGING (nothing needs doing then).

Below the message, in grey, for testing:

- **Battery** — the reading in volts. Once the screen has stayed the same
  (on, or off) for 2 minutes, also which way it is going, in mV a minute.
  On a charger it should rise.
- **Dip** — how far the reading fell under the extra load (see below).
  7 mV or less means USB power; 12 mV or more means the battery.
- The log file's name and how many rows it has.

Keys: **any key** turns the screen on (and does nothing else); **D** turns it
off. Off means the light is off and the screen's own chip is asleep.

## How it decides

The Cardputer can't ask its charger anything: the charger chip's "charging"
and "full" outputs aren't connected, and nothing senses USB power. Three
clues stand in for them.

- **The level.** The battery reading is taken on the charger's side of the
  power switch. With the switch off and USB in, it reads the charger's own
  output, whatever the battery holds: usually a steady 4.15–4.16 V, but once
  a jumpy 4.28–4.30 V. With the switch on it reads the real battery (up to
  0.1 V higher while charging).
- **The dip.** Each cycle it briefly draws more current and watches the
  reading. The extra load is the IR LED on the top edge (invisible to the
  eye, and lit steadily, so remote controls ignore it) and one busy
  processor core. On battery, the battery feeds that load and the reading
  dips by about 14–15 mV. On USB power, USB feeds it and the battery isn't in
  that path, so the reading usually moves only 1–5 mV.
- **The direction.** Charging makes the reading rise, by 2–12 mV a minute
  in the tests. On battery it is flat or falls.

So:

- **Dip 7 mV or less:** USB power. Below 4.08 V that is **CHARGING**.
  At 4.08 V or more, see [The end of a charge](#the-end-of-a-charge).
- **Dip 12 mV or more:** **ON BATTERY**.
- **In between:** the direction decides. Rising at 1.5 mV a minute or more
  means USB power; falling at 1.5 mV a minute or more means the battery.
  Flat keeps the answer it already has. With no answer yet (at start-up,
  or after a change), in between means the battery straight away: on
  BioMapping-2C6C the battery dip is only 9–10 mV with the screen on, and
  waiting for a direction would leave it checking for 2 minutes. If it is
  really charging, the rise turns it to USB power. The direction needs 2
  minutes of readings with the screen
  staying the same (the screen's own current shifts the reading by a few
  mV). Until then it keeps its last answer. Dips land in between on a wall
  charger that can't quite keep up (7–9.5 mV near the end of a charge), and
  when a cable is plugged in while it is running.

### The end of a charge

On USB power at 4.08 V or more, it needs to know the switch is on: it saw
the battery charging below 4.08 V, saw it run on its battery, saw the
switch go on (see [Cycles](#cycles)), or saw a steady rise (below). If not,
it says **FULL?**, or **SWITCH OFF?** when the battery was last seen below
3.95 V. (Charging lifts the reading about 0.09 V above the battery's own
level, so a battery last seen just under 4.0 V can read 4.08 V while
charging with the switch on; the line sits low enough to leave room for
that.)

**A steady rise.** Switched on already plugged in and nearly full, it
starts on FULL?. With the switch off the reading stays flat, so a steady
rise means a battery is there and charging: it then says **CHARGING** and
follows the charge as below. It takes the average reading of each 5
minutes. If that goes up 2 mV or more twice in a row (so 15 minutes at the
soonest), and the readings move smoothly (on average under 2 mV from one
test to the next), it is charging.

- Charging, the reading rose 25 mV in 10 minutes at 4.09–4.12 V and still
  6 mV at 4.19 V. Played back from the two overnight charges, started at
  any point up to 30–40 minutes before the charger stopped, it said
  CHARGING after 15–40 minutes, then FULL when the charger stopped. In the
  last 30–40 minutes it stays on FULL?, which is nearly true by then.
- Not charging, it stays put: switched off, the reading wandered under
  4 mV in 7 minutes; in the 8–9 hours after each overnight charge it never
  said CHARGING.
- The smoothness check is for the jumpy 4.28 V switch-off reading: its
  averages rise 2 mV twice in a row by chance now and then. Made up from
  the real jumpy readings, 12 of 40 nights said CHARGING without the check,
  none with it. Charging, the readings moved 0.2–1.5 mV a test; jumpy,
  2.4–4.6 mV.
- The screen turning on or off starts the watch again, as its current
  shifts the reading by a few mV.

With the switch on, it says **CHARGING** and follows the reading until the
charger stops. On two Cardputers charged overnight, the reading crept up to
about 4.2 V, under 1 mV a minute for the last hour. When the charger
stopped, the reading fell about 10 mV within 5 minutes and stayed down.
Before that, it never fell more than 4.7 mV below its highest point. So it
says **FULL** when either:

- the reading has fallen 7 mV or more below its highest point, and that
  point was 4.15 V or more; or
- the reading hasn't climbed 3 mV in 30 minutes (the charger isn't
  charging: switched on already full). Near the end, charging still
  climbed 3 mV every 10–12 minutes.

It uses the middle one of the last three readings for this, so one odd
reading can't trigger it. Played back over the two overnight logs, it said
FULL 0.3 and 1.9 minutes after each charger stopped.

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
  in or out), a cycle starts at once and the check starts again. If that
  cycle then finds no such move, the quick readings rest for a minute: with
  the switch off, some USB ports give a jumpy 4.28 V, and every quick
  reading would start another cycle. The 10 s cycles still catch a change.
- A jump **up** of 0.1 V or more is the switch going off with USB in: the
  battery leaves, and the charger's own output is left. A battery can't
  rise that much by itself, so this holds even when the last answer was
  the battery (plugged in and switched off within a few seconds). A jump
  **down** of 0.1 V or more is the switch going on: a battery is back.
- A smaller move, 30 mV or more, with USB power both before and after it,
  is also the switch: charging moves the reading 12 mV a minute at most,
  and unplugging leaves the battery feeding it (a big dip). Near full the
  switch moves the reading only 30–90 mV, as the switch-off level is
  4.15–4.16 V (or a jumpy 4.28 V) and a full battery reads about 4.19 V. It
  compares the last level before the move with the level once it has an
  answer again, a few seconds later. If the switch was known to be on, it
  went off (**SWITCH OFF**); if it was thought off, it went on
  (**CHARGING**). If it wasn't known either way, it still isn't. Switched
  off and on again within a few seconds, the level comes back where it was,
  and nothing changes.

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

For checking the battery pictures without plugging in and out:

```
show 3        forces picture 3 on the normal screen (0 checking, 1 on battery,
              2 low, 3 charging, 4 full, 5 turn on)
start 3       the same on the big start-up view
show off      back to the real state
shot          sends a copy of the screen (240 x 135, RGB565, high byte first)
```

Or flash the main firmware and use **Wi-Fi Files**, as for the
[motion logs](../cardputer_motion/README.md#getting-the-logs-off).

### File format

```
# Battery test log
# Firmware:battery-logger 0.7 (<commit>)
# HardwareAddress:70:AF:09:DF:2C:6C
# Start:reset=USB,last_battery_mv=4092,forgotten=1
# Clock:none; ms counts from power-on
# Cycle:..., # why ..., # batt_mv ..., # dip_mv ..., # spread_mv ..., # slope_mv_min ..., # top_mv ..., # Rules:..., # usb_link ..., # screen ..., # readings ...
cycle,ms,why,batt_mv,dip_mv,spread_mv,slope_mv_min,top_mv,usb_link,screen,used,verdict,readings
1,496,start,4191.1,1.67,0.0,,,1,1,1,checking,76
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
| `top_mv` | The highest reading of this charge, followed on USB power with the switch on from 4.08 V. Blank otherwise. FULL comes 7 mV below it |
| `usb_link` | 1 while a computer is talking to it over USB. A wall plug gives 0 |
| `screen` | 1 if the screen was on at the end of the cycle |
| `used` | 1 if the cycle counted: spread under 15 mV, at least 20 readings in every half, and no key or screen change during it |
| `verdict` | What the screen showed: `checking`, `battery`, `charging`, `full`, `full_or_switch_off`, `switch_off` |
| `readings` | The fewest readings any half of the test got: about 80 when nothing else runs. Fewer when other work between readings takes the time (in the main firmware, the start-up animation's frames) |

`last_battery_mv` in the header is the battery level it last saw with the
switch on (on its battery, charging or full), kept across power-offs. It is
what lets it say SWITCH OFF? at start-up. While charging the reading is up
to 0.1 V above the battery's own level, so this can only make it say FULL?
where SWITCH OFF? would have been right, never the other way round.

After a start-up by USB (`reset=USB`: a flash) it is forgotten, and
`forgotten=1`. Another firmware may have run since it was saved, and charged
the battery, and a level from before that made it say SWITCH OFF? with the
switch on and the battery full. The price: just after a flash with the
switch off, it says FULL? instead of SWITCH OFF?, until it next sees the
battery.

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

- **The end-of-charge rule comes from two charges.** One night, two
  Cardputers, one wall charger. A charger that stops and starts, or a
  weaker supply, may look different.
- **Switched on already full, it says CHARGING for 30 minutes** before
  FULL, because it waits to see that the reading isn't climbing.
- **FULL or switch off.** On USB power with a high reading, it can only tell
  the two apart if it saw the change happen, saw the battery low earlier,
  or sees a steady rise (15 minutes at the soonest, and not in the last
  30–40 minutes of a charge).
- **The steady rise is tested on played-back logs only.** The longest
  saved stretch with the switch off on USB is 7 minutes; a switch-off
  reading that creeps up over hours (a charger warming up, say) hasn't been
  ruled out. It would show CHARGING, then FULL within about 30 minutes.
  A switch moved in the first second after start-up isn't seen: there is
  no reading from before it yet.
- **Switched off at the very end of a charge,** the reading moves only about
  25 mV, under the 30 mV that counts as the switch. It says FULL a few
  minutes later, which is nearly true.
- **The direction needs quiet.** It needs 2 minutes with the screen staying
  the same, so it only helps once the screen has gone off, or when it is
  left alone. Close to full, charging rises under 1 mV a minute, too slowly
  to count; there a dip in between keeps the answer it had. (Logger 0.3
  wrongly said ON BATTERY twice like this, on a wall charger near 4.16 V.)
- **Thresholds from two Cardputers.** BioMapping-2C6C and BioMapping-9158,
  neither with the Bio Mapping board, on one Mac, a USB hub and one wall
  charger. The short test ran for a whole charge on BioMapping-9158 only;
  BioMapping-2C6C ran logger 0.1 that night.
- **A weak USB port comes close to the 7 mV line.** On the hub, charging
  with the screen off, the dip was 6.2–7.0 mV. Above 7 mV it keeps its last
  answer unless the reading is clearly falling, so it should stay
  CHARGING, but this hasn't been seen yet on the hub.
- **The dip lines hold at 240 MHz only.** At 80 MHz, the main firmware's
  menu speed, the battery dip was about 3 mV smaller (Test 9 in the
  findings note). The logger always runs at 240 MHz; the main firmware
  switches to 240 MHz for each test.
- **Tests run without long breaks.** The rules compare each test with the
  last one. Here that is never more than 10 s ago. The main firmware has
  long breaks (a walk, Wi-Fi Files), so there the rules start again after
  each one (`battery_rules_restart()`).
- **Not the main firmware's load.** The extra load is on about 6% of the
  time (40% while checking, which lasts a few seconds), there is no GPS or
  GSR, and the screen
  is mostly off. So a discharge run here gives the shape of the curve, not
  the main firmware's run time. With the Bio Mapping board fitted, its GPS
  draws power too; note that when comparing runs.
