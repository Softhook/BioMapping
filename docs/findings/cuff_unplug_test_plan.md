# Cuff unplug-and-replug test: plan (21 December 2026)

**What it is for.** To find out whether the nickel finger cuffs polarise,
and by how much. The answer decides whether the switch that flips the
current (in [hardware/NEXT_REVISION.md](../../hardware/NEXT_REVISION.md)) is
worth a bench trial. Background:
[cuff_drift_2026_12_04.md](cuff_drift_2026_12_04.md) and
[cuff_polarisation_shape_test_2026_12_04.md](cuff_polarisation_shape_test_2026_12_04.md).

**Status:** plan only, not run yet.

**Kept as simple as possible.** Unplugging strains the cuff socket on the
board, so the whole test needs only two breaks: one on a damp sponge, one on
your fingers.

## The idea

While current flows, a polarising contact slowly builds up a small voltage
of its own that pushes back against the current, so the reading comes out a
little low. A break stops the current, and the built-up charge leaks away.
When the current comes back, the reading starts higher than before, then
sinks back over seconds to a minute as the charge builds up again. The size
of that sink is roughly how much polarisation lowers the reading.

Nothing in the Cardputer itself takes more than about a second to recover
from a plug-in, so a slow sink can only come from the cuffs or the skin.
That is why the test needs no separate check with a resistor.

## Protect the board: use an extension lead

A 2-pin JST PH extension lead, the kind sold for small LiPo batteries, goes
between the cuffs and the Cardputer. Plug it into the board once and leave
it there. The breaks then happen at the joint between the cuffs and the
lead, well away from the board, and the board's socket is never touched
during the test. The extra wire makes no difference to the reading.

Without a lead, the test still works, but each break is then an unplug at
the board.

Switching the Cardputer off would also stop the current, with no unplugging
at all. But the recording would start again only after the start-up, and
would miss the first seconds after the current comes back, which matter
most.

## What you need

- The Cardputer on its battery, not on USB (USB makes the readings noisier).
- The finger cuffs, and the extension lead if you have one.
- A kitchen sponge, tap water (not salty), and a plastic tub with a lid.
- A phone timer.
- A bit of tape to hold the joint still on the table.
- About 15 minutes for each session.

## The two sessions

Both run the same way, in `GSR Only`. A file without a date is fine. Note
each file's number (`Last file` on the menu) and which session it was.

| Time | What to do |
|---|---|
| 0:00 | Start recording, then keep still |
| 5:00 | Unplug the cuffs (at the extension lead's joint) |
| 8:00 | Plug them back in, in one firm push |
| 15:00 | Stop recording |

The first 5 minutes let the contact settle. The break is 3 minutes long,
because a longer break shows a bigger effect. The 7 minutes after it show
whether the reading sinks back.

**Session 1: the cuffs on a damp sponge.** There is no body here, so any
jump comes from the cuffs alone: the cleanest result. Wet the sponge with
tap water and squeeze it until it stops dripping. Put both cuffs round it, a
few centimetres apart, and put it in the tub with the lid on, so it doesn't
dry out. Aim for about 5,000 nS on the screen, like your skin on walks: a
wetter sponge or cuffs closer together read higher. Then don't touch the
sponge or the tub until the end.

**Session 2: your fingers.** Cuffs on your usual fingers, hand resting flat
on the table. Keep that hand still the whole time, including during the
unplug and the plug-in, which the other hand does. Between them, don't talk,
eat or look at the phone. If someone else can do the unplugging, better
still.

## What I'll look for

Send the two files with Wi-Fi Files. For each, I'll compare the level just
before the break (its last 10 seconds) with the level just after it, and
follow the next minute.

- **Polarisation:** the reading comes back higher the moment the plug goes
  in, then sinks back within about a minute.
- **No polarisation:** it comes straight back to where it was.
- **A body reaction to the handling** (fingers only): a normal response
  shape that starts 1–3 seconds after the plug goes in. Polarisation starts
  at once, so that delay tells them apart. The sponge has no reactions at
  all.

## What the result decides

- **Under about 1 %:** too small to matter. A typical skin response is about
  5 % of the reading, and the body's own slow rise during a walk is around
  25 %. The flip switch comes off the list for the next board, and the test
  is finished.
- **A few percent or more:** real polarisation. One more session on the
  sponge, with a 10-second break instead of 3 minutes, would show whether
  the jump grows with the length of the break. Then the bench trial of the
  switch is worth doing (see [How to test it before any new
  board](cuff_drift_2026_12_04.md#how-to-test-it-before-any-new-board)).
- **On the sponge but not on the fingers, or the other way round:** that
  says where the effect comes from, and needs a second look before deciding.

## Results

Not run yet.
