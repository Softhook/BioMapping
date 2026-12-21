# Changes for the next board revision

Changes to make the next time the board layout changes. Today's Cardputer board is rev G. Nothing on this list has been done yet. Take an item off the list once it is in the board.

Only the first item is decided. The others are ideas from earlier notes, each with what to check before choosing it. Some of them affect each other; each item says how.

| Item | Status |
|---|---|
| [Leave out the GPS backup cell and its parts](#leave-out-the-gps-backup-cell-and-its-parts) | Decided |
| [Let the Cardputer switch our board off](#let-the-cardputer-switch-our-board-off) | Idea |
| [Measure the battery with the GSR converter's spare input](#measure-the-battery-with-the-gsr-converters-spare-input) | Idea |
| [Plug straight onto the Cardputer, no cable](#plug-straight-onto-the-cardputer-no-cable) | Idea: try snipping two legs first |
| [A different GPS module (DAN-F10N)](#a-different-gps-module-dan-f10n) | Idea: test on walks first |
| [Protection on the cuff socket](#protection-on-the-cuff-socket) | Small, low priority |
| [A clock chip that keeps time while switched off](#a-clock-chip-that-keeps-time-while-switched-off) | To investigate |
| [Flip the cuff current's direction](#flip-the-cuff-currents-direction) | Test first: unplug-and-replug test |

## Leave out the GPS backup cell and its parts

**Status:** decided.

**What.** Remove four parts: BT1 (the backup cell), D1 (the diode that charges it), R8 (the 3.3 kΩ resistor that limits the charge) and C8 (the 1 µF capacitor on the GPS's backup pin). All four are there only for the backup cell. Leave the GPS's backup pin (V_BCKP, pin 3) unconnected.

**Why.** The cell (Seiko MS421R) can't be bought in the UK, so rev G boards are built with BT1 empty, and the GPS finds its position quickly enough without it. With no cell, the other three parts do nothing useful. u-blox's integration manual (section 4.1.3) says to leave the backup pin unconnected when no backup supply is used. On rev G, D1 and R8 hold it a little under 3.3 V instead, which does no harm. The hardware README ("Backup cell", under "Parts") explains what a cell would and wouldn't add.

**What it gives.** Three fewer parts to buy and place, and free space just below the GPS. A bigger GPS module would need that space (see `docs/motion_sensing.md`, "Does it fit on the Cardputer board?").

**What it costs.** No way to add a backup cell by hand later. The MS621R hand-fit in the README needs the BT1 pads, D1 and R8. If that option matters, keep the pads but mark the four parts "do not fit". That needs no layout change: the factory just leaves them empty.

**Where to change it:**

- `pcbtools/schematic.py`: the four parts (`part("D1", ...)` to `part("C8", ...)`), the schematic drawing of them, and the GPS's pin 3, which should no longer join `GPS_BCKP`.
- `pcbtools/boards/cardputer.py`: their positions and their tracks (the "backup cell" tracks). The same in `pcbtools/boards/flipper.py` if the Flipper board is ever ordered again.
- `pcbtools/fab.py`: the factory notes still mention the backup cell's oven limit and its supplier.
- `pcbtools/case.py`: BT1's height in the list of part heights.
- `README.md` (in this folder): the "GPS half" paragraph, the list of the module's own circuit, the C8 paragraph, "Backup cell" under "Parts", and the oven limits.
- `BUILD_COSTS.md`: the BT1 row in the parts table and the backup cell note for the assembler.
- Then run `./pcb layout cardputer` and `./pcb check`, and change `REV` in `pcbtools/boards/cardputer.py`.

## Let the Cardputer switch our board off

**Status:** idea, not decided. From the battery plan in [docs/findings/cardputer_charge_detection_2026_12_11.md](../docs/findings/cardputer_charge_detection_2026_12_11.md) ("Plan: stop before the battery is flat", point 5).

**What.** Our board's regulator (U3, TLV75533) has an on/off pin, tied on rev G to its input so it is always on. Wire it instead to the cable's 8th pin and on to the Cardputer's G4, with a resistor that holds it off. Then our board only runs while the ESP32 holds it on.

**Why.** The Cardputer's 5 V supply to our board can't be switched off by the firmware. So today the GPS and the GSR circuit stay powered whenever the power switch is on: in deep sleep, after a reset, and after the ESP32 stops because the battery is nearly flat. After that last case the GPS keeps draining the battery. With this change our board switches off by itself whenever the ESP32 isn't running, and the drain while asleep roughly halves.

**What it costs:**

- The 8th pin carries the GSR converter's ready line today. The firmware doesn't use it, but this change takes it away. Test pad TP8 can stay on the ready line.
- G4 is in the middle of the EXT socket's hidden row of legs, the hardest place to solder a wire. [Plugging straight onto the Cardputer](#plug-straight-onto-the-cardputer-no-cable) would make it easy.
- With no backup cell, the GPS forgets its satellites every time the board is switched off. Each wake from sleep would then be a fresh start: no time until it hears a satellite, and about 25–30 s to its first position in open sky.
- The firmware needs to switch the board on at start-up and wait for it before talking to the GPS and the converter.

**Check first:** on a rev G board it can be tried by hand: lift the regulator's on/off leg, add the resistor, and run a wire to G4.

## Measure the battery with the GSR converter's spare input

**Status:** idea, not decided. From [docs/findings/cardputer_charge_detection_2026_12_11.md](../docs/findings/cardputer_charge_detection_2026_12_11.md) ("Closing the gap: a wire").

**What.** The GSR converter (U2, ADS1115) has a spare input, AIN2, unused on rev G. Join it to the battery's + pad inside the Cardputer, which sits on the battery's side of the power switch, with one wire.

**Why.** The firmware can't tell a full battery from a power switch that is off, because the Cardputer's own battery reading is taken after the switch. A reading from the battery's side shows the real battery voltage all the time. The two readings match when the switch is on and differ when it is off.

**What it costs.** One more wire inside the Cardputer. The cable's eight pins are all in use, so it needs a larger cable socket, or the header if the cable goes.

**Check first:**

- The battery reaches 4.2 V, more than the converter's 3.3 V supply, so the input needs a divider of two resistors. Put the top resistor right at the battery's + pad, so the wire never carries the battery's full current.
- The battery is there even when our board is off. The divider must not feed the board through the converter's input then. Use high-value resistors, and check what the converter's datasheet allows on an input while it has no power.
- The divider drains the battery all the time. 470 kΩ + 470 kΩ draws about 4.5 µA, about 2 % of the battery a year.

## Plug straight onto the Cardputer, no cable

**Status:** idea, not decided. The whole plan is in [docs/cardputer_ext_replacement.md](../docs/cardputer_ext_replacement.md).

**What.** Take the Cardputer's EXT socket off, solder an upright pin header on its pads, and let our board slot onto the pins. The cable goes, and so does its socket on our board (J1).

**Why.** Soldering the six wires to the EXT socket's legs is the hardest step in building a Bio Mapping Cardputer.

**What it costs.** It may not be less work: 14 legs to take off, pads to clean, and 12 joints to make with the header held straight. A pad can tear when the socket comes off, and a torn pad can't easily be repaired.

**Check first:** snip the two legs that cover G3 and G5 and keep the cable (see [Try this first: snip two legs](../docs/cardputer_ext_replacement.md#try-this-first-snip-two-legs)). That works with rev G. Only if it is still too fiddly is the header worth it. Then try the header on one Cardputer, and measure the pads and the gap between the boards, before drawing the new board.

## A different GPS module (DAN-F10N)

**Status:** idea, not decided. From [docs/motion_sensing.md](../docs/motion_sensing.md) ("A different GPS chip: the DAN-F10N").

**What.** Swap the SAM-M10Q for u-blox's DAN-F10N, which listens on two frequencies (L1 and L5) and has its antenna built in.

**Why.** Two frequencies can tell a reflected signal from a direct one, so positions should be better between buildings, though our small ground plane may take some of that away.

**What it costs:**

- It is larger (20 × 20 × 11.6 mm), so the case gets about 5.6 mm thicker, or gains a raised square on the back.
- It wants a 70 × 70 mm ground plane. Our board gives the GPS about 48 × 50 mm, and the module would sit off-centre in it.
- It would sit where the backup cell's pads are now, so [leaving out the backup cell](#leave-out-the-gps-backup-cell-and-its-parts) helps here.

**Check first:** carry a DAN-F10N breakout next to the Cardputer on the same walks, once on its full-size board and once on a ground plane the size of ours. If it only wins with the large ground plane, it isn't worth changing.

## Protection on the cuff socket

**Status:** small, low priority. From a full review of the rev G board.

**What.** A small part that protects against static on the cuff socket's two pins (an ESD protection diode).

**Why.** Static from a person's fingers reaches the op-amp through the cuffs. Nothing has gone wrong from this so far.

**Check first:** any protection part leaks a tiny current, and the GSR reading depends on every nanoamp at the skin. A leak of 1 nA reads as about 2 nS, so choose one whose leakage is far below that.

## A clock chip that keeps time while switched off

**Status:** to investigate.

**What.** A small real-time clock chip on our board, with its own tiny power store, so the Cardputer knows the date and time the moment it is switched on. For example Micro Crystal's RV-3028-C7 (3.2 × 1.5 mm, I2C). It could join the GSR converter's I2C wires (G3 and G5), so it needs no extra pin on the cable.

**Why.** Today the time comes only from the GPS: after a switch-off there is none until the GPS hears a satellite. So a `GSR Only` recording started indoors is named `nodate` and has no start time, and the menu has no time.

**Why this can work when the GPS backup cell didn't.** The GPS draws 28 µA from its backup, which empties a coin cell in a day or two. A clock chip like the RV-3028-C7 draws well under 1 µA (about 45 nA; check this in its datasheet, which isn't in `docs/datasheets/` yet). So a small store lasts weeks, and a coin cell years.

**To find out:**

- **What keeps it running while switched off.** Choices: a non-rechargeable coin cell in a holder (for example CR1220: years, but a holder stands about 3–4 mm tall, so it must go well away from the GPS), or a small rechargeable capacitor that the chip charges itself (no cell to buy or change, but it lasts days to weeks, depending on its size).
- **Whether it can be bought in the UK** and by the factory, the chip and its power store both. The GPS backup cell couldn't.
- **Where it fits** on the board, and whether a coin cell holder clears the case.
- **That it doesn't disturb the GSR.** The converter is read about 1,000 times a second on the same two wires. The clock would only be read at start-up and set from the GPS now and then, ideally not during a recording. A 47k test recording with the chip fitted would show whether it adds noise.
- **How it fits with [letting the Cardputer switch our board off](#let-the-cardputer-switch-our-board-off):** the chip must keep running from its own store while our board is off, and must not be fed through the I2C wires.
- **Firmware:** read the time at start-up, set it from GPS time, and write the source in the log. It could also hand the time to the GPS at start-up, which may help it find satellites a little sooner.

**Other ways to get the time, without a chip:** the Wi-Fi Files page runs on a phone or laptop that knows the time, so it could send the time to the Cardputer when it connects. That only helps once someone connects, but needs no board change.

## Flip the cuff current's direction

**Status:** test first. Only worth adding if the unplug-and-replug test finds real polarisation.

**What.** A small switch chip between the circuit and the cuff socket that swaps the two cuffs over every few readings, worked by one control wire from the Cardputer. The skin then gets the current one way, then the other. The amplifier and the converter still see it one way, so they stay as they are.

**Why.** A steady current in one direction can slowly build up a charge where bare metal touches the skin ("polarisation"), which pulls the reading down. Flipping the direction stops it building up. Averaging the two directions also cancels the tiny voltage the two metal cuffs make on their own, like a weak battery.

**What it costs:**

- One control pin from the Cardputer. All eight cable pins are in use, and G4 is also wanted for [letting the Cardputer switch our board off](#let-the-cardputer-switch-our-board-off).
- The switch leaks a tiny current, and 1 nA reads as about 2 nS, so it must be chosen for very low leakage.
- Most of the work is firmware: flip, skip the readings just after each flip while the switch and the skin settle, then average both directions. The calibration and the resistor tests need redoing.
- Fewer readings per row are usable, so each row is slightly noisier.

**Test first:** our recordings show no sign of polarisation, but only a large one would show, and every recording is from one person (see [docs/findings/cuff_drift_2026_12_04.md](../docs/findings/cuff_drift_2026_12_04.md)). The slow rise during walks looks like the body, and flipping the current wouldn't change that. The unplug-and-replug test needs no new hardware: leave the cuffs on, unplug the cuff plug for a minute, and plug it back in. With polarisation, the reading comes back higher than before and sinks back within about a minute. The steps are in [Proposed test (no new hardware)](../docs/findings/cuff_polarisation_shape_test_2026_12_04.md#proposed-test-no-new-hardware). They include a damp sponge at higher readings, standing in for people with sweatier hands, because polarisation grows with the current. Silver/silver chloride gel electrodes, the research standard, would also cut polarisation without any board change.

**What others have done, and how it could work on a walk:** see [Flipping the current](../docs/findings/cuff_drift_2026_12_04.md#flipping-the-current-what-others-do-and-how-it-could-work-on-a-walk-21-december) in the cuff drift note. Two patents (Qualcomm, Thought Technology) flip the current through bare metal electrodes; Qualcomm's uses the same 0.5 V, flips every 100 ms and has nearly the same filter as ours. After each flip our board needs about 40 ms to settle (an estimate), mostly because of its own filter (R5 and C2).

**Not this:** a smooth AC wave, as some research meters use. That needs a wave generator, a faster converter and new firmware maths, and it measures something slightly different, so the numbers wouldn't compare with the usual research figures.

## Looked at and not needed

- **A second regulator for the GSR side.** The GPS and the 0.5 V bias share one regulator (U3), so a change in the GPS's current moves the bias very slightly. Worked out in a review of the rev G board: the biggest real step, when the GPS gets its first position, is about 1 nS on a 47k resistor, and the GPS is never woken during a recording. A second regulator wouldn't help the regulator's drift with temperature either.
