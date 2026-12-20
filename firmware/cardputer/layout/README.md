# Screen layout editor

A page on your computer that shows the Cardputer's recording screens (GPS + GSR and GSR Only, normal and Large Interface), drawn exactly as the Cardputer draws them, with its own letters. You can move things about and change text sizes, then save the result to [`screens.json`](screens.json).

**The Cardputer reads `screens.json`.** Every firmware build remakes `screen_layout_values.h` from it (`pio_make_header.py`, run by `platformio.ini`), so after saving, build and flash to see the change on the device. A name missing from `screens.json` stops the build with a message saying which.

## Start it

In Terminal:

```
cd ~/Documents/GitHub/BioMapping
python3 firmware/cardputer/layout/editor.py
```

It opens in your browser. To stop it, press Ctrl+C in the terminal. It needs nothing installed, but build the Cardputer firmware once first (`pio run` in `firmware/cardputer`), because the editor takes the letters from the screen library that this downloads.

## Using it

- Choose a screen on the left, and what is happening along the top: Recording, Finger cuffs off, SD card error, and so on.
- Click something to select it, then drag it. Drag a box's corners or edges to resize it.
- The arrow keys move the selected item 1 pixel, or 10 with Shift. `+` and `−` change the text size. ⌘Z undoes, ⌘S saves.
- **Longest texts** shows the widest each changing text gets ("1:02:03", "45210 nS"), so you can check they still fit.
- For text, **Down** is the middle of the capital letters. **Lined up by its** sets what **Across** measures: the text's left end, middle or right end. When the text is wider than **Gets smaller if wider than**, the Cardputer uses the next size down, as far as the normal size.
- On the normal screens, the skin reading has two positions across: one while recording (to make room for the red square), one when not.
- A dot (•) next to a screen or item means it has been changed from the original layout. **Back to the original layout** puts one item back.

## How do I know it matches the Cardputer?

```
cd ~/Documents/GitHub/BioMapping
node firmware/cardputer/layout/check/check.mjs
open firmware/cardputer/layout/check/build/report.html
```

This builds the Cardputer's real screen code for the Mac. It draws every screen in every state, with normal and longest texts (64 pictures), and compares each one with the editor, pixel by pixel. To show that it would notice a change, it moves one thing by a single pixel. It also opens the editor in Chrome: it checks that the page shows exactly these pictures, then drags, nudges, resizes, undoes and saves, as a person would (into a scratch file, never `screens.json`). The pictures, side by side with any differences in pink, are in `check/build/report.html`.

All 64 pictures are identical, with the saved layout and with a test layout that changes every position and size.

The check needs SDL2 (`brew install sdl2`), Google Chrome, and the visualiser's packages (`npm install` in `visualiser/`).

## What is here

- `editor.py`: the small web server, reachable only from this computer. It reads the letters and loads and saves `screens.json`.
- `web/gfx.js`: copies of the screen library's drawing routines, so every pixel lands where it does on the Cardputer.
- `web/screens.js`: what is on each screen and how it is drawn, step by step as in `src/screen_cardputer.cpp` and `core/biomap_screen.c`, with each position and size taken from the layout. Where the firmware puts things today is in `DEFAULTS`.
- `web/editor.html`, `web/editor.js`: the page.
- `check/`: the check (above). `reference.cpp` runs the real screen code on the Mac.

If the firmware's recording screens change, `web/screens.js` has to change with them. The check shows where they no longer match.
