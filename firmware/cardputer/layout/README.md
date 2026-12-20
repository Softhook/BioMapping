# Screen layout editor

A page on your computer for the Cardputer's menus and recording screens (GPS + GSR and GSR Only, normal and Large Interface). You can move things about and change text sizes, then save the result to [`screens.json`](screens.json). Recording screens use the Cardputer's own letters and are checked pixel by pixel against its code. Menu settings and device details are examples, not readings from a device.

**The firmware uses the layout in `screens.json`.** Every firmware build remakes `screen_layout_values.h` from it (`pio_make_header.py`, run by `platformio.ini`), so after saving, build and flash to see the change on the device. Don't save another layout while the build is running. The editor and build check that the items needed by the firmware are present and have the right kind; missing items are reported by name.

## Start it

In Terminal:

```
cd ~/Documents/GitHub/BioMapping
python3 firmware/cardputer/layout/editor.py
```

It opens in your browser. To stop it, press Ctrl+C in the terminal. It needs nothing installed, but build the Cardputer firmware once first (`pio run` in `firmware/cardputer`), because the editor takes the letters from the screen library that this downloads.

## Using it

- In **Navigate** mode, use the arrow keys to move through menus and change options, Enter to select, and Esc to go back. You can also use the on-screen buttons. Enter starts a sample recording; hold Enter for two seconds to stop it, or hold Esc to stop and return to the menu. This is a preview: it doesn't change device settings or start hardware. Actions outside the simulated route are labelled as not simulated.
- Choose **Edit layout**, or click an item on the screen or in the list, to edit it. Choose **Preview** to try the device again. Form fields keep their usual keyboard controls; choose **Preview** to return keyboard control to the device.
- Choose a screen on the left, and what is happening along the top: main menu, Options, Recording, Finger cuffs off, SD card error, and so on.
- Menu edits apply to all three list menus in the chosen interface size. In the normal interface, the selected row's height also sets the spacing between rows. The menu header, footer, arrows, status line, calibration wizard and other screens are not editable here.
- Shared layout rules are marked **↔** and explained in the Selected panel. The normal screens share graph, zoom, top-left, reading, time, recording square, cuffs warning, SD error and bottom-control slots. Large Interface's time/message and all armed/stop bars are linked too. A rule may link all fields or only specific fields, such as text geometry while each interface keeps its own font size.
- Drag a selected item to move it. Drag a box's corners or edges to resize it. Recording squares show one **Square size** field and keep their width and height linked when typed or dragged, so their 1:1 shape cannot drift.
- The large GSR Only screen's recording square has its own position and size, separate from the time. Select it from the item list even when not recording; the editor switches to a state where it is visible. The editor warns if it overlaps the time or reading.
- The arrow keys move the selected item 1 pixel, or 10 with Shift. Hold Option while dragging to turn off snapping. `+` and `−` change the text size. ⌘Z undoes, ⌘S saves.
- The preview label shows the Cardputer's real **240 × 135 pixels, 16:9** canvas. **Check longest text** shows the widest each changing text gets ("1:02:03", "45210 nS"), so you can check it still fits. **Fit** adjusts the preview zoom to the available space.
- For text, **Down** is the middle of the capital letters. **Lined up by its** sets what **Across** measures: the text's left end, middle or right end. When the text is wider than **Gets smaller if wider than**, the Cardputer uses the next size down, as far as the normal size.
- On the normal screens, the skin reading has two positions across: one while recording (to make room for the red square), one when not.
- On the large GSR Only screen, a left-aligned reading gets smaller when the time or recording square is on the same row and there is not enough room. Moving them to another row leaves the reading at its chosen size.
- A dot (•) next to a screen or item means it has been changed from the original layout. **Back to the original layout** puts one item back.
- If an older layout is missing new items, the editor asks you to save them before building the firmware; it keeps your other positions and unfamiliar screens or items.

## How do I know it matches the Cardputer?

```
cd ~/Documents/GitHub/BioMapping
node firmware/cardputer/layout/check/check.mjs
open firmware/cardputer/layout/check/build/report.html
```

This tests safe file replacement and builds the Cardputer's real recording-screen code for the Mac. It draws every recording screen in every state, with normal and longest texts (64 pictures), and compares each one with the editor, pixel by pixel. To show that it would notice a change, it moves one thing by a single pixel. It also opens the editor in Chrome: it checks the pictures, edits and saves a layout, and steps through the menu preview (into a scratch file, never `screens.json`). The pictures, side by side with any differences in pink, are in `check/build/report.html`. Menu previews are not part of the pixel comparison.

The command fails if its Chrome checks cannot run. On a machine where those checks are intentionally unavailable, use `--skip-browser`; the report then makes the omission explicit.

All 64 pictures are checked with the saved layout, with every position and size changed, and with the large reading or recording square moved to another row. The dark half of the retry blink is checked too.

The check needs SDL2 (`brew install sdl2`), Google Chrome, and the visualiser's packages (`npm install` in `visualiser/`).

## What is here

- `editor.py`: the small web server, reachable only from this computer. It reads the letters and loads and saves `screens.json`.
- `web/gfx.js`: copies of the screen library's drawing routines, so every pixel lands where it does on the Cardputer.
- `web/screens.js`: what is on each screen and how it is drawn, step by step as in `src/screen_cardputer.cpp` and `core/biomap_screen.c`, with each position and size taken from the layout. Where the firmware puts things today is in `DEFAULTS`.
- `web/menus.js`: the list-menu preview and its shared editable layout. The corresponding device drawing is in `src/menu_cardputer.cpp`.
- `web/editor.html`, `web/editor.css`, `web/editor.js`: the page, its responsive controls, and interaction logic.
- `web/overlay.js`: the editing outlines, handles, and alignment guides.
- `rules.json`: the shared slots enforced in the editor and by `make_header.py`.
- `check/`: the check (above). `reference.cpp` runs the real screen code on the Mac.

If the firmware's recording screens change, `web/screens.js` has to change with them. The check shows where they no longer match. When firmware adds or removes a layout item, also update the required items in `make_header.py`.
