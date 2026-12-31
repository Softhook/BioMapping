# Changes for the next board revision

Changes to make the next time the board layout changes. The board files are now **rev H, drawn on 31 December 2026 but not ordered**. The boards made so far are rev G; their files are in the git history (tag `cardputer-rev-g`). Take an item off the list once a board with it has been built and works.

![Rev H, both faces](images/rev_h_board.jpg)

*Drawn by KiCad, which has no 3D shapes for the cuff socket (J2) and the GPS (U4), so only their pads show.*

## What we've decided (30 and 31 December 2026)

The next board, rev H, is a small run of five or six. We keep it very close to rev G, because rev G already measures well. **It fits the same case, and the skin sensor circuit stays as it is. It needs new firmware and one cable wire moved, for the on/off switch.**

**Four changes, all drawn:** the wiring, spacing and case checks pass (`./pcb check`, `./pcb case`).

1. **[Bigger pads under the cuff socket](#bigger-pads-under-the-cuff-socket)**, joined to the ground copper, so the tight plug is less likely to pull the socket off the board.
2. **[Clearer printing](#clearer-printing)** on the board.
3. **[The cable socket turned sideways](#move-or-turn-the-cable-socket)**, to face the EXT legs, so the wires run straight to them and stay clear of the long screw.
4. **[An on/off switch](#let-the-cardputer-switch-our-board-off)**: our board only runs while the Cardputer holds it on.

**The GPS backup circuit stays as it is on rev G:** the factory fits D1, R8 and C8, and [only the backup cell (BT1) is left empty](#leave-only-the-gps-backup-cell-empty).

**Not on this board:** everything else below. That includes the clock chip, reading the battery and any new sensors.

**Better done without a new board** (all in [docs/todo.md](../docs/todo.md)): getting the time over Wi-Fi, saving the GPS's memory to the SD card for quicker locks, and heart rate from a Bluetooth chest strap.

**Before ordering,** use the rev G boards still to be assembled:

- Cut the [EXT socket off](case/README.md#version-3-the-ext-socket-cut-off) one Cardputer, to see if the soldering gets easier.
- Hold a full-size paper copy of the new layout (`./pcb print`) against a real Cardputer: the turned cable socket sits only about 2 mm from its flat-cable socket (P1–P8).
- Write the firmware for the on/off switch, and try it on a rev G board: lift the regulator's on/off leg, add 100 kΩ from it to ground, and run a wire from it to G6.
- Write down anything that is annoying to build.

## The full list

Some of the later ideas affect each other; each item says how.

| Item | Status |
|---|---|
| [Bigger pads under the cuff socket](#bigger-pads-under-the-cuff-socket) | **Rev H:** drawn |
| [Clearer printing](#clearer-printing) | **Rev H:** drawn |
| [Leave only the GPS backup cell empty](#leave-only-the-gps-backup-cell-empty) | **Same as rev G** |
| [Move or turn the cable socket](#move-or-turn-the-cable-socket) | **Rev H:** turned sideways, drawn |
| [Let the Cardputer switch our board off](#let-the-cardputer-switch-our-board-off) | **Rev H:** drawn; needs new firmware |
| [Measure the battery with the GSR converter's spare input](#measure-the-battery-with-the-gsr-converters-spare-input) | Not on rev H |
| [Plug straight onto the Cardputer, no cable](#plug-straight-onto-the-cardputer-no-cable) | Not on rev H: try snipping two legs first |
| [A different GPS module (DAN-F10N)](#a-different-gps-module-dan-f10n) | Not on rev H: test on walks first |
| [Protection on the cuff socket](#protection-on-the-cuff-socket) | Not on rev H: low priority |
| [A clock chip that keeps time while switched off](#a-clock-chip-that-keeps-time-while-switched-off) | Not on rev H: try `Get Time` first |
| [Flip the cuff current's direction](#flip-the-cuff-currents-direction) | Not on rev H: salty paper strip test first |

## Bigger pads under the cuff socket

**Status:** drawn on rev H.

**What.** Make the copper under the two side tabs of the cuff socket (J2) about twice as big, and join it to the ground copper. The socket stays in the same place.

**Why.** The plug is very tight, and only those two tabs hold the socket down. More copper makes the pads less likely to peel off the board. On rev G each pad is also a loose island, held only by glue; joined to the ground copper, it is part of one big sheet. It doesn't stop the solder itself cracking, so a little epoxy round the socket is still worthwhile.

**As drawn:** 2.5 × 4.4 mm pads, against 1.5 × 3.4 mm on rev G (`BioMap.pretty/JST_PH_S2B-PH-SM4-TB_BigTabs.kicad_mod`). They join the ground copper all round, with ten vias (small plated holes) beside them that hold the copper down like rivets. The skin sensor wires didn't move. The checks can't show how strong the socket will be.

## Clearer printing

**Status:** drawn on rev H. It doesn't affect the circuit.

- A white box to write the device's name in, on the inner face.
- The number and the name of what it carries on every test pad, including the three between the ADC and the op-amp: GSR (TP3), 0.5V (TP4) and GND (TP5).
- The credit line says 2004 - 2027.
- "3.3V" beside C5.
- At the cable socket, each pin's number and EXT leg beside it, and "RED WIRE IS NOT 5V".

## Leave only the GPS backup cell empty

**Status:** decided. The same as rev G, so nothing changes in the layout.

**What.** The factory fits D1 (the diode that charges the backup cell), R8 (the 3.3 kΩ resistor that limits the charge) and C8 (the 1 µF capacitor on the GPS's backup pin). Only BT1, the cell itself, is left empty.

**Why.**

- The cell (Seiko MS421R) can't be bought in the UK.
- The other three parts work on rev G, which has recorded real walks with them fitted. Leaving them off follows u-blox's advice for a board with no backup (integration manual, section 4.1.3), but we haven't tried it.
- They are small and sit close to the GPS, which too much heat can damage. With them fitted, adding a backup later means soldering one part by hand, not four.
- C8 can also carry the GPS's memory over a flicker in the supply of up to about 50 ms (worked out from the datasheets, not tested).

**What it costs.** About 5p of parts per board, plus the factory's charge for loading three more kinds of part: roughly £3.50 to £7 for the whole order at JLCPCB (December 2026, check the quote).

**When ordering:** nothing to do. `./pcb fab` leaves BT1 out of the parts list and the placement file. `bom.csv` still lists it, marked `left empty`.

**Other ways to back it up:** a capacitor for a whole day would need about 2 farads, which is too big for the board. The hardware README ("Backup cell", under "Parts") explains what a cell would and wouldn't add.

## Move or turn the cable socket

**Status:** turned sideways on rev H (drawn 31 December). Moving it to the other side is not. The write-up, with pictures, is in [cable_socket_position.md](cable_socket_position.md).

**What.** Turn our cable socket (J1) so its mouth faces the EXT legs, and move it about 3 mm away from the long screw. The plug and the order of the pins stay the same.

**Why.** On rev G the plug's wires come out beside the long screw and can get trapped when the case closes.

**What we found.** While the EXT socket is there, turning it only moves the squeeze. Moving it to the other side can be built, and passed every check on a throwaway copy, but the skin sensor's data tracks then run right across the board.

**With the EXT socket cut off** (31 December), turning the cable socket sideways gives the neatest wires. It passes every check, with the same case and cable. Rev G doesn't need it: there is about 5 mm between its plug and the screw, more than we thought. See [the drawing](cable_socket_position.md#with-the-ext-socket-cut-off-31-december-2026).

## Let the Cardputer switch our board off

**Status:** drawn on rev H (31 December), and the only way that board works. How it works is in the [hardware README](README.md#how-the-cardputer-board-is-laid-out). From the battery plan in [docs/findings/cardputer_charge_detection_2026_12_11.md](../docs/findings/cardputer_charge_detection_2026_12_11.md) ("Plan: stop before the battery is flat", point 5).

**What.** Our board's regulator (U3, TLV75533) has an on/off pin, tied on rev G to its input so it is always on. On rev H it goes to the cable's pin 7 and on to the Cardputer's G6, with one resistor (R11) that holds it off. Our board only runs while the Cardputer holds G6 high.

**Why.** The Cardputer's 5 V supply to our board can't be switched off by the firmware. So on rev G the GPS and the GSR circuit stay powered whenever the power switch is on: in deep sleep, after a reset, and after the ESP32 stops because the battery is nearly flat. After that last case the GPS keeps draining the battery. Rev H switches off by itself whenever the ESP32 isn't running, and the drain while asleep roughly halves (an estimate).

**Why pin 7.** It was a second ground wire, to the same leg as pin 3. The ADC's ready line keeps pin 8 and G4, so it can still be used later. With one ground wire the skin sensor's ground error is the same (0.075 nS on 47k, worked out by `./pcb ground`).

**Keeping a ground wire round each pair.** On rev G one ground wire is twisted round the ADC pair and the other round the GPS pair. With one ground pin, split the ground wire just after the plug: one branch round each pair, both soldered to the GND leg. If only one pair gets a ground, make it the ADC pair.

**Not final:** which job goes on which cable pin is still being decided.

**What it costs:**

- **New firmware, needed before a rev H board does anything.** It must hold G6 high at start-up and wait for the board before talking to the GPS and the converter. It must also stop holding the GPS wire (G13) high in deep sleep, and let go of it before switching the board off: driving the GPS's pins without power can damage it permanently (u-blox's datasheet notes). After switching on, it must wait about 1 second before trusting the skin readings. To restart the board, it must keep it off for at least 100 ms.
- **A wire to G6 instead of ground,** so the cable still has seven wires. G6 is in the middle of the EXT socket's hidden row of legs, so it is only easy to reach once the [EXT socket is cut off](case/README.md#version-3-the-ext-socket-cut-off).
- **Rev G and rev H cables are not the same.** Don't swap them (see the README).
- **The GPS forgets its satellites every time the board is switched off,** as there is no backup cell. Each wake from sleep is a fresh start: no time until it hears a satellite, and about 25–30 s to its first position in open sky.

**Checked in M5Stack's start-up code:** with our board off, G3, G5 and G6 are low while the Cardputer starts. That can't confuse it: it recognises the Cardputer ADV by the keyboard chip on G8 and G9.

## Measure the battery with the GSR converter's spare input

**Status:** not on rev H. From [docs/findings/cardputer_charge_detection_2026_12_11.md](../docs/findings/cardputer_charge_detection_2026_12_11.md) ("Closing the gap: a wire").

**What.** The GSR converter (U2, ADS1115) has a spare input, AIN2, unused on rev G. Join it to the battery's + pad inside the Cardputer, which sits on the battery's side of the power switch, with one wire.

**Why.** The firmware can't tell a full battery from a power switch that is off, because the Cardputer's own battery reading is taken after the switch. A reading from the battery's side shows the real battery voltage all the time. The two readings match when the switch is on and differ when it is off.

**What it costs.** One more wire inside the Cardputer. The cable's 8th pin could carry it: it has no wire today, and the firmware doesn't use it. Another idea here wants that pin too, and so would the GSR converter's ready line.

**Check first:**

- The battery reaches 4.2 V, more than the converter's 3.3 V supply, so the input needs a divider of two resistors. Put the top resistor right at the battery's + pad, so the wire never carries the battery's full current.
- The battery is there even when our board is off. The divider must not feed the board through the converter's input then. Use high-value resistors, and check what the converter's datasheet allows on an input while it has no power.
- The divider drains the battery all the time. 470 kΩ + 470 kΩ draws about 4.5 µA, about 2 % of the battery a year.

## Plug straight onto the Cardputer, no cable

**Status:** not on rev H. The whole plan is in [docs/cardputer_ext_replacement.md](../docs/cardputer_ext_replacement.md).

**What.** Take the Cardputer's EXT socket off, solder an upright pin header on its pads, and let our board slot onto the pins. The cable goes, and so does its socket on our board (J1).

**Why.** Soldering the six wires to the EXT socket's legs is the hardest step in building a Bio Mapping Cardputer.

**What it costs.** It may not be less work: 14 legs to take off, pads to clean, and 12 joints to make with the header held straight. A pad can tear when the socket comes off, and a torn pad can't easily be repaired.

**Check first:** snip the two legs that cover G3 and G5 and keep the cable (see [Try this first: snip two legs](../docs/cardputer_ext_replacement.md#try-this-first-snip-two-legs)). That works with rev G. Only if it is still too fiddly is the header worth it. Then try the header on one Cardputer, and measure the pads and the gap between the boards, before drawing the new board.

## A different GPS module (DAN-F10N)

**Status:** not on rev H. From [docs/motion_sensing.md](../docs/motion_sensing.md) ("A different GPS chip: the DAN-F10N").

**What.** Swap the SAM-M10Q for u-blox's DAN-F10N, which listens on two frequencies (L1 and L5) and has its antenna built in.

**Why.** Two frequencies can tell a reflected signal from a direct one, so positions should be better between buildings, though our small ground plane may take some of that away.

**What it costs:**

- It is larger (20 × 20 × 11.6 mm), so the case gets about 5.6 mm thicker, or gains a raised square on the back.
- It wants a 70 × 70 mm ground plane. Our board gives the GPS about 48 × 50 mm, and the module would sit off-centre in it.
- It would sit where the backup cell's pads are now, so those pads would have to go.

**Check first:** carry a DAN-F10N breakout next to the Cardputer on the same walks, once on its full-size board and once on a ground plane the size of ours. If it only wins with the large ground plane, it isn't worth changing.

## Protection on the cuff socket

**Status:** not on rev H. Small, low priority. From a full review of the rev G board.

**What.** A small part that protects against static on the cuff socket's two pins (an ESD protection diode).

**Why.** Static from a person's fingers reaches the op-amp through the cuffs. Nothing has gone wrong from this so far.

**Check first:** any protection part leaks a tiny current, and the GSR reading depends on every nanoamp at the skin. A leak of 1 nA reads as about 2 nS, so choose one whose leakage is far below that.

## A clock chip that keeps time while switched off

**Status:** not on rev H. Try `Get Time` over Wi-Fi first (in [docs/todo.md](../docs/todo.md)): it does the same job with no new parts, but needs a known Wi-Fi network and a button press.

**What.** A small real-time clock chip on our board, with its own tiny power store, so the Cardputer knows the date and time the moment it is switched on. For example Micro Crystal's RV-3028-C7 (3.2 × 1.5 mm, I2C). It could join the GSR converter's I2C wires (G3 and G5), so it needs no extra pin on the cable.

**Why.** Today the time comes only from the GPS: after a switch-off there is none until the GPS hears a satellite. So a `GSR Only` recording started indoors is named `nodate` and has no start time, and the menu has no time.

**Why this can work when the GPS backup cell didn't.** The GPS draws 28 µA from its backup, which empties a coin cell in a day or two. A clock chip like the RV-3028-C7 draws well under 1 µA (about 45 nA; check this in its datasheet, which isn't in `docs/datasheets/` yet). With its switch-over to the backup turned on it draws more, about 115 nA. That is still tiny: a coin cell lasts years.

**To find out:**

- **What keeps it running while switched off.** Choices: a non-rechargeable coin cell in a holder (for example CR1220: years, but a holder stands about 3–4 mm tall, so it must go well away from the GPS), or a tiny rechargeable capacitor that the chip charges itself (no cell to change, but an 11 mF one such as Seiko's CPH3225A lasts only about a day, by our sums). The coin cell looks better.
- **Whether the factory can get it.** DigiKey UK lists the chip (about £2) and the capacitor. JLCPCB's stock looked patchy.
- **Where it fits.** There is room beside the cable socket, far from the GPS. A CR1220 holder only just fits on paper. A few wires would have to cross, which none do today.
- **That it doesn't disturb the GSR.** The converter is read about 1,000 times a second on the same two wires. The clock would only be read at start-up and set from the GPS now and then, ideally not during a recording. To test it on a rev G board, wire Pimoroni's RV3028 breakout to the pads of R6 and R7 and ground, and record a fixed resistor with and without it. Using other wires (G8 and G9) would need a bigger cable socket, and a fault there could stop the keyboard.
- **How it fits with [letting the Cardputer switch our board off](#let-the-cardputer-switch-our-board-off):** the chip must keep running from its own store while our board is off, and must not be fed through the I2C wires.
- **Firmware:** read the time at start-up, set it from GPS time, and write the source in the log. It could also hand the time to the GPS at start-up, which may help it find satellites a little sooner.

**Other ways to get the time, without a chip:** the Wi-Fi Files page runs on a phone or laptop that knows the time, so it could send the time to the Cardputer when it connects. That only helps once someone connects, but needs no board change.

## Flip the cuff current's direction

**Status:** not on rev H. Test first: only worth adding if the salty paper strip test finds real polarisation.

**What.** A small switch chip between the circuit and the cuff socket that swaps the two cuffs over every few readings, worked by one control wire from the Cardputer. The skin then gets the current one way, then the other. The amplifier and the converter still see it one way, so they stay as they are.

**Why.** A steady current in one direction can slowly build up a charge where bare metal touches the skin ("polarisation"), which pulls the reading down. Flipping the direction stops it building up. Averaging the two directions also cancels the tiny voltage the two metal cuffs make on their own, like a weak battery.

**What it costs:**

- One control pin from the Cardputer. Only the cable's 8th pin (to G4) is free, and the GSR converter's ready line is on it.
- The switch leaks a tiny current, and 1 nA reads as about 2 nS, so it must be chosen for very low leakage.
- Most of the work is firmware: flip, skip the readings just after each flip while the switch and the skin settle, then average both directions. The calibration and the resistor tests need redoing.
- Fewer readings per row are usable, so each row is slightly noisier.

**Test first:** our recordings show no sign of polarisation, but only a large one would show, and every recording is from one person (see [docs/findings/cuff_drift_2026_12_04.md](../docs/findings/cuff_drift_2026_12_04.md)). The slow rise during walks looks like the body, and flipping the current wouldn't change that. The salty paper strip test needs no new hardware and no unplugging: start a recording, close the cuffs round the ends of a strip of kitchen paper soaked in water about as salty as sweat, and leave it for an hour. With no body involved, a reading that falls from the start, fastest in the first minutes, is the cuffs polarising. The plan is in [docs/findings/cuff_salt_strip_test_plan.md](../docs/findings/cuff_salt_strip_test_plan.md). Silver/silver chloride gel electrodes, the research standard, would also cut polarisation without any board change.

**What others have done, and how it could work on a walk:** see [Flipping the current](../docs/findings/cuff_drift_2026_12_04.md#flipping-the-current-what-others-do-and-how-it-could-work-on-a-walk-21-december) in the cuff drift note. Two patents (Qualcomm, Thought Technology) flip the current through bare metal electrodes; Qualcomm's uses the same 0.5 V, flips every 100 ms and has nearly the same filter as ours. After each flip our board needs about 40 ms to settle (an estimate), mostly because of its own filter (R5 and C2).

**Not this:** a smooth AC wave, as some research meters use. That needs a wave generator, a faster converter and new firmware maths, and it measures something slightly different, so the numbers wouldn't compare with the usual research figures.

## Looked at and not needed

- **A second regulator for the GSR side.** The GPS and the 0.5 V bias share one regulator (U3), so a change in the GPS's current moves the bias very slightly. Worked out in a review of the rev G board: the biggest real step, when the GPS gets its first position, is about 1 nS on a 47k resistor, and the GPS is never woken during a recording. A second regulator wouldn't help the regulator's drift with temperature either.
- **More sensors.** A compass or a temperature sensor wouldn't improve the GPS positions. An air pressure sensor isn't wanted. A light sensor or a squeeze pad could use the GSR converter's two spare inputs, but each reading takes a little time away from the skin, so neither goes on rev H.
- **5 V further from the data pin on the cable socket.** Rev G and new cables would look the same but be wired differently. Keep checking pins 4 and 5 with a meter instead.
