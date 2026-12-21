# Cuff unplug-and-replug test: plan (21 December 2026)

**What it is for.** To find out whether the nickel finger cuffs polarise,
and by how much. The answer decides whether the switch that flips the
current (in [hardware/NEXT_REVISION.md](../../hardware/NEXT_REVISION.md)) is
worth a bench trial. Background:
[cuff_drift_2026_12_04.md](cuff_drift_2026_12_04.md) and
[cuff_polarisation_shape_test_2026_12_04.md](cuff_polarisation_shape_test_2026_12_04.md).

**Status:** plan only, not run yet.

## The idea

While current flows, a polarising contact slowly builds up a small voltage
of its own that pushes back against the current, so the reading comes out a
little low. Unplugging stops the current, and the built-up charge leaks
away. When the plug goes back in, the reading starts higher than before,
then sinks back over seconds to a minute as the charge builds up again. The
size of that sink is roughly how much polarisation lowers the reading. A
longer break lets more charge leak away, so the jump should be bigger after
a longer break.

## What you need

- The Cardputer, running on its battery, not on USB (USB makes the readings
  noisier), with an SD card in.
- The finger cuffs.
- The resistor board from the Resistor Test, set to 200k (about 5,000 nS,
  like your skin on walks) and later 30k (about 33,000 nS).
- A kitchen sponge, tap water (not salty: salt water reads above the
  Cardputer's range), and a plastic tub with a lid.
- A phone timer.
- A bit of tape.
- About 1½ hours in three sittings. The finger session needs a quiet room at
  a steady temperature.

## Before each session

- Use `GSR Only`. No GPS is needed, and a file without a date is fine.
- Write down the file's number (`Last file` on the menu goes up by one) and
  what the session was.
- Tape the cuff lead to the table close to the Cardputer, so pulling the
  plug can't tug the cuffs.
- To unplug, hold the Cardputer still with one hand and pull the plug
  straight out by its body, not by the wire. To plug in, push it fully home
  in one go.
- The file marks every unplug by itself: the reading drops below 100 nS,
  which the app treats as cuffs off. So the times don't need writing down.

## The timetable

The same for every session. Set phone alarms for each time.

| Time | What to do | Break |
|---|---|---|
| 0:00 | Start recording | |
| 5:00 | Unplug | |
| 6:00 | Plug in | 1 minute |
| 10:00 | Unplug | |
| 11:00 | Plug in | 1 minute |
| 15:00 | Unplug | |
| 15:10 | Plug in | 10 seconds |
| 19:00 | Unplug | |
| 22:00 | Plug in | 3 minutes |
| 26:00 | Stop recording | |

The first 5 minutes let the contact settle. Every plug-in is followed by 4
minutes of quiet. The breaks have different lengths, so each one can be
found in the file by its length alone.

## Session 1: the resistor (the check on the Cardputer itself)

A resistor can't polarise. So this shows what the Cardputer itself does
after a plug-in: the converter may need up to a few tenths of a second to
pick its range, and anything after that should be flat.

- Plug the resistor board into the cuff socket, set to 200k, and run the
  timetable. Unplug and plug in the board's lead the same way as the cuffs.
- Expect the reading to come straight back to the same value every time.
- If you also do the sweaty-hands sponge level (session 2), run the
  timetable once more at 30k.

## Session 2: the cuffs on a damp sponge

There is no body here, so any jump comes from the cuffs alone. This is the
cleanest result.

1. Wet the sponge with tap water and squeeze it until it stops dripping.
2. Put both cuffs round the sponge, a few centimetres apart. Put it in the
   tub with the lid on, so it doesn't dry out during the half-hour.
3. Plug in and look at the reading on the `GSR Only` screen. Aim for about
   5,000 nS. A wetter sponge or cuffs closer together read higher; a drier
   sponge or cuffs further apart read lower. The exact way you set it up
   doesn't matter, as long as nothing moves for half an hour.
4. Start recording and run the timetable. Don't touch the sponge or the tub.
5. If there is time, repeat at about 25,000–30,000 nS (sweaty hands) and
   about 2,000–3,000 nS (dry hands). Polarisation grows with the current, so
   the high level matters most.

## Session 3: your fingers

1. Cuffs on your usual fingers. Sit comfortably with the hand resting flat
   on the table.
2. Start recording straight away: the timetable's first 5 minutes are the
   settling time.
3. Keep the cuffed hand still the whole time, including while you unplug
   with the other hand. Between alarms, don't talk, eat or look at the
   phone.
4. If someone else can do the unplugging, even better: then you don't know
   exactly when it comes, which keeps down any body reaction to it.
5. If the result shows something, repeat it on another day. Best of all,
   also on someone with sweatier hands than yours.

## What I'll look for

Send the files with Wi-Fi Files. A short script will then measure, for every
plug-in:

- the level just before the unplug (the middle value of its last 10
  seconds);
- the level from just after the plug-in, leaving out the first few tenths of
  a second, which belong to the Cardputer (the resistor session shows how
  long that is);
- how the reading changes over the next minute, and how this differs between
  the 10-second, 1-minute and 3-minute breaks.

How to read it:

- **Polarisation:** the reading comes back higher the moment the plug goes
  in, sinks back within about a minute, and the jump is bigger after 3
  minutes than after 10 seconds. It shows on the sponge and the fingers, not
  on the resistor.
- **No polarisation:** the reading comes straight back to where it was, as
  with the resistor.
- **A body reaction to the handling** (fingers only): a normal response
  shape that starts 1–3 seconds after the plug goes in. Polarisation starts
  at once, so that delay tells them apart.

## What the result decides

- **Under about 1 %:** too small to matter. A typical skin response is about
  5 % of the reading, and the body's own slow rise during a walk is around
  25 %. The flip switch comes off the list for the next board.
- **A few percent or more, bigger after longer breaks:** real polarisation.
  The bench trial of the switch is worth doing (see "How to test it before
  any new board" in
  [cuff_drift_2026_12_04.md](cuff_drift_2026_12_04.md#how-to-test-it-before-any-new-board)).
- **On the sponge but not on the fingers, or the other way round:** that
  says where the effect comes from, and needs a second look before deciding.

## Results

Not run yet.
