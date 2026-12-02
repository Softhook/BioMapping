# Typed notes on the Cardputer

Typing a short note on the Cardputer during a walk, tied to the moment
something happened, and seeing it later in the visualiser.

**Status:** planned. Only the first part, hold to stop, is built so far
(see [Build order](#build-order)). It still needs checking on the
Cardputer.

## The short version

- **Turn it face up to start a note.** The note gets the time of that
  moment, before anything is typed.
- **Type the note.** Del deletes a letter.
- **Turn it face down to save it.** Nothing typed? Nothing is saved, so a
  quick look at the graph never leaves an empty note.
- **Esc throws the note away.** Enter also saves, without turning it
  over.
- **The note goes in the same recording file**, as one extra line.
- **The visualiser shows each note as its own marker**, on the graph and on
  the map.
- **Stopping a recording now takes a 2-second hold**, so a hand on the keys
  can't end a walk.

## Why turning it over

The Cardputer is always carried face down while recording. The GPS sits on
the back and needs to face the sky. On the test walk of 29 November
([motion_walk_2026_11_29.md](findings/motion_walk_2026_11_29.md)) it stayed within
about 10° of flat the whole way. It only turned over when Enter was pressed.

So turning it face up is already what you do when you want to look at it
or press something. That makes it a natural "I want to write something"
signal, and turning it back is a natural "done".

## How it works for the walker

1. You're walking and recording, face down. Something happens: a dog
   barks, a car passes close.
2. You turn the Cardputer face up. It beeps once. The time is saved now.
3. A note box appears along the bottom of the screen, with the graph still
   above it. You type: `dog barked at gate`.
4. You turn it face down. It plays a different beep and the note is saved
   with the time from step 2, not the time you finished typing.

Some other cases:

- **Just looking.** Turn it up, look at the graph, turn it down without
  typing. Nothing is saved.
- **Changed your mind.** Press Esc (the `` ` `` key). The note is thrown
  away and the box closes.
- **Saving without turning it over.** Press Enter. A note still has to
  start with a turn face up.
- **Not recording.** Turning it over does nothing. Notes only work while a
  recording is running.
- **Which modes.** GPS + GSR, GSR Only and GPS Only. Live Stream has no
  file on the card, so no notes there for now.

## The one rule that stops false notes

A note starts only when the Cardputer goes **from face down to face up**.

You press Enter to start a recording with the screen facing you. Without
this rule, a note box would open the moment the recording began. With it,
nothing happens until you have put it face down once.

## Telling face up from face down

The motion sensor is built in. At start-up, the M5 library the firmware
already uses looks for it on the internal wire and switches it on, so the
firmware should only have to read it. That still needs confirming on the
Cardputer (`M5.Imu.isEnabled()`). It is read about 25 times a second on the main loop. The keyboard
is read there too, and they share the same wire, so reading both from one
place means they never get in each other's way. The GSR sensor has a wire
of its own and is not affected.

The test walk showed which way the sensor faces: its z reading is about
−1000 mg face down and about +1000 mg face up.

There are three zones:

| Zone | Rule (first guess) | What it does |
|---|---|---|
| Face down | Within about 60° of flat, screen down | Saves an open note |
| Face up | Within about 60° of flat, screen up | Starts a note (after being face down) |
| In between | Upright, or on its side | Nothing changes |

- **It has to stay in a zone for about 0.4 seconds** before it counts. A
  bump from a step or a quick wobble won't start a note.
- **The middle zone stops it flicking back and forth** when held at an
  awkward angle.
- **There is plenty of room.** On the test walk, 99% of 100 ms moments were
  within 21° of face down. The only times over 45° were when it was turned
  over for Enter.

These numbers are a first guess. They get checked on a real walk (see
[Checking it](#checking-it)).

**To check when building it:** the test walk read the sensor directly. The
M5 library turns the sensor's directions round for some boards. It has no
entry for the Cardputer ADV, so the signs above should hold, but check
which sign face up gives through the library before relying on it.

## The keys while a note is open

All keys go to the note box. This matters because outside a note:

- Enter stops a recording.
- Del and `` ` `` stop a recording and leave the screen.

Inside a note, they must never do that:

| Key | In the note box |
|---|---|
| Letters, numbers, punctuation, space | Typed into the note |
| Del | Deletes the last letter |
| Enter | Saves the note |
| `` ` `` (Esc) | Throws the note away |
| Arrow keys (`;` `.` `,` `/`) | Typed as ordinary characters |

- Only plain characters the screen can show are accepted.
- Up to about 120 characters. The box scrolls when the text is longer than
  fits.
- To stop the recording, close the note first (turn it face down, or press
  Esc), then hold Enter or Esc.

## Hold to stop

This is useful on its own, so it is built first.

The keys are on the same side as the screen. Carried face down, they press
against a hand or a body. Before, one tap on Enter, Del or `` ` `` stopped
the recording.

Now, while a recording runs:

- **Hold** Enter, Del or `` ` `` for **2 seconds** to stop. A red bar fills
  along the bottom of the screen. The recording stops when it is full.
- **Let go early and nothing stops.** A short tap shows
  `Hold Enter or Esc to stop` for a moment and plays a click.
- **Live Stream:** there is no file on the card, but the visualiser on the
  phone or computer records what it sends, and Esc ends the stream. So Esc
  (or Del) needs the same 2-second hold there, connected or not. The hint
  says `Hold Esc to stop`. Enter does nothing in Live Stream.
- **Not recording:** a tap still starts a recording or leaves the screen.
  Nothing is lost if that happens by accident.
- **The USB cable:** keys typed over the cable still act at once. A cable
  can't be pressed by accident, a serial monitor can't hold a key, and
  `tools/hw_test.py` depends on it.
- **The Flipper is unchanged.** Its buttons are hard to press by mistake.
- **After a hold stops the recording, the keyboard does nothing until
  every key is let go.** Otherwise a hand still on Enter would start a new
  recording as soon as another key moved.
- **The key must still be down when the 2 seconds are up.** If the
  Cardputer is busy for a moment after a tap, the let-go is still seen,
  and nothing stops.

Two more guards arrive with the later steps:

- **Face down, the stop keys do nothing at all.** You can't see the screen
  then, so any press is almost certainly an accident. A hand gripping a key
  for 2 seconds is possible, so this is a second guard.
- **No stopping while a note box is open** (see above).

The timing is in
[firmware/cardputer/src/hold_to_stop.c](../firmware/cardputer/src/hold_to_stop.c),
which has tests that run on the computer.

## How a note is saved in the file

When a note is saved, one line goes into the recording file, among the
normal rows:

```
# Note:t=123.40,dog barked at gate
```

- **`t=123.40`** is the time in the recording when it was turned face up,
  in the same seconds as the first column of every row. The visualiser
  finds the GPS position and GSR value for that moment from the rows.
- **The line starts with `#`**, so commas in the text are fine: everything
  after the first comma is the note.
- **It is written when the note is saved**, so it sits some rows after
  the moment it points back to: about ten for every second spent typing.
  The `t=` value is what counts, not where the line sits.
- **One file.** No separate notes file to lose, or to match up on the
  Wi-Fi Files page.
- **The file check still works.** The `# End` line at the bottom counts
  every line and checks every byte, note lines included. The visualiser's
  check already counts every line the same way, so nothing changes there.
- **If the recording stops while a note is open** (for example the card
  fails), the note is saved first, if it has any text.

[csv_schema.md](csv_schema.md) gets a section for the new line.

## In the visualiser

Each note is its own marker. Notes aren't attached to peaks, because a note
won't always be next to one.

- **Timing:** `t=` is the time label of the row written at that moment.
  The visualiser corrects row times (time offsets, response delay), so a
  note must follow its row: find the row with that label and use that
  row's corrected time and position, not the number on its own.
- **Graph:** a small flag at the note's time. Point at it or tap it to read
  the text.
- **Map:** a pin at the GPS position for that moment, with the same text.
  No position at that moment (GSR Only, or no fix)? Graph only.
- **Saving your work:** when the visualiser saves a processed file, the
  notes go into it as the same `# Note:` lines, so they are still there
  when it is opened again.

Right now the visualiser's CSV reader would take a `# Note:` line in the
middle of the rows as a broken row. That is the first visualiser change.

## Build order

Each firmware step ends with a short check on the Cardputer, with sound
off.

1. **Hold to stop.** *Built:* `hold_to_stop.c` with tests, the bar and hint
   on the screen, the README. Still needs checking on the Cardputer.
2. **Telling face up from face down.** A small plain-C file with tests: it
   takes tilt readings and says "face up" or "face down" using the zones
   above. The tests feed it a made-up walk with bumps and check that a bump
   never counts. A short Cardputer file reads the sensor and feeds it.
   This step also adds the "stop keys do nothing face down" guard.
3. **The note box and the note line.** A plain-C note box with tests
   (start, type, delete, save, throw away, an empty note isn't saved). A
   function in `core/biomap_format.c` writes the `# Note:` line, with tests
   for commas, a full box and stray characters. Then the main loop sends
   keys to the open note, and the session saves the line through the
   normal row path. Beeps use the existing Confirm (note started) and
   Success (note saved) sounds, and follow the Sound setting.
4. **The visualiser.** Read `# Note:` lines, show the markers on the graph
   and map, and write the notes back out when saving. Update
   [csv_schema.md](csv_schema.md).
5. **A real walk** (see below).

## Checking it

**Hold to stop (step 1), on the Cardputer:**

- Recording: tap Enter. It clicks, shows the hint, and keeps recording.
- Recording: hold Enter. The bar fills and the recording stops at 2 s.
- Recording: hold Enter for 1 s and let go. Nothing stops.
- Recording: hold Del or `` ` `` for 2 s. It stops and goes back to the
  menu.
- Not recording: one tap on Enter starts a recording straight away.
- Hold Enter until it stops, keep holding, and press another key. No new
  recording starts.
- Live Stream: tap Esc. It shows `Hold Esc to stop` and keeps streaming.
  Hold Esc for 2 s: it leaves, and Bluetooth goes off.
- `tools/hw_test.py` still passes (it sends keys over the cable).

**Notes (steps 2–4), on a walk:**

- Turn it over a few times without typing. No notes in the file.
- Write two real notes. Check that each `t=` matches the moment it was
  turned up, not when it was saved.
- Walk normally for ten minutes without touching it. No notes, and the
  recording is still running.
- Open the file in the visualiser and check the markers land in the right
  places on the graph and map.

## Still open

- **Typing while walking is slow.** If that turns out to be a problem,
  number keys could later stand for ready-made words. Not planned now.
- **Live Stream.** Notes could be sent over Bluetooth to the Live tab
  later. Not planned now.
