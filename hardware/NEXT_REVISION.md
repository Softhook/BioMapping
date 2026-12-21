# Changes for the next board revision

Changes to make the next time the board layout changes. Today's Cardputer board is rev G. Nothing on this list has been done yet. Take an item off the list once it is in the board.

## Leave out the GPS backup cell and its parts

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
