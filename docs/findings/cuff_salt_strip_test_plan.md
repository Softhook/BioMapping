# Cuff polarisation test on a salty paper strip: plan (21 December 2026)

**What it is for.** To find out whether the nickel finger cuffs polarise,
and by how much. The answer decides whether the switch that flips the
current (in [hardware/NEXT_REVISION.md](../../hardware/NEXT_REVISION.md)) is
worth a bench trial. Background:
[cuff_drift_2026_12_04.md](cuff_drift_2026_12_04.md) and
[cuff_polarisation_shape_test_2026_12_04.md](cuff_polarisation_shape_test_2026_12_04.md).

**Status:** plan only, not run yet.

**No unplugging.** The cuff plug stays in the Cardputer the whole time, as
in normal use.

## The idea

While current flows, a polarising contact slowly builds up a small voltage
of its own at the metal's surface. It pushes back against the current, so
the reading comes out a little low. It builds fastest when the current first
starts, then more and more slowly.

On skin this can't be seen, because the first minutes after the cuffs go on
are mixed up with other changes: the contact settling in (the reading rises)
and the body's own changes. A wet paper strip has no body, so if the reading
falls from the moment the cuffs touch it, fastest at the start, that is the
cuffs polarising.

The water is about as salty as sweat, and the strip is set so the Cardputer
reads about what it reads on your skin. Polarisation grows with the current,
so at the same reading the cuffs carry the same current as on your fingers.

**The limit:** skin isn't salt water. Polarisation happens at the metal's
surface, so the strip tests the right place, but the result is a strong hint
rather than the final word.

## What you need

- The Cardputer on its battery, not on USB (USB makes the readings noisier),
  with an SD card in.
- The finger cuffs, plugged in as usual.
- About a litre of water that has stood in the room for a few hours, so it
  is at room temperature, and half a teaspoon of salt.
- Kitchen paper and scissors.
- Two pens or pencils, for the cuffs to close round.
- A plate and a large food bag with a zip, or a tub with a lid.
- An hour and a bit, mostly waiting, in a room whose temperature stays
  steady.

## Setting up

1. Stir the salt into the water. Half a teaspoon in a litre is roughly as
   salty as sweat.
2. Cut a strip of kitchen paper about 1 cm wide and 15 cm long. That size is
   a first guess; step 4 of the recording below says how to adjust it.
3. Soak the strip in the salty water and let it drip until it stops.
4. Lay it on the plate and wrap each end round a pen. Don't put the cuffs on
   yet.
5. Keep the Cardputer away from the plate and any water.

## The recording

1. Choose `GSR Only` and start recording, with the cuffs plugged in but
   hanging free. The reading is near 0.
2. Close a cuff round each end of the strip, over the wet paper on the pen.
   The current starts the moment they touch, and the file catches it. The
   two cuffs and the pens must not touch each other or any spilled water, so
   the current can only go along the strip.
3. Put the plate in the bag and close it as far as the cuff lead allows, so
   the strip doesn't dry out.
4. Look at the reading on the screen. Anywhere from about 2,000 to 15,000 nS
   is fine; about 5,000 nS is ideal. If it is outside that range, stop the
   recording, rinse the cuffs in clean water, dry them, and start again with
   a fresh strip after 10 minutes. A longer or narrower strip reads lower; a
   shorter or wider one reads higher.
5. Leave everything alone for an hour. Don't touch the bag, the lead or the
   table. Keep the room steady: no window opening, no sunshine on the bag.
   If the heating comes on or goes off, note the time.
6. Stop the recording. Rinse the cuffs in clean water and dry them, because
   salt corrodes the metal.

Note the file's number (`Last file` on the menu). A file without a date is
fine.

**Optional, another time:** an hour on the resistor board at 200k shows how
steady the Cardputer itself is over the same time. It can't polarise, so it
is a check on the Cardputer, not on the cuffs. The short resistor recordings
so far drift far less than 1 %, so this is only needed if the strip result
is borderline. It needs one plug-in of the resistor board, best at an
extension lead rather than at the board's own socket.

## What I'll look for

Send the file with Wi-Fi Files. I'll leave out the first few seconds, while
the cuffs close round the strip, and then compare how fast the reading
changes in the first minutes with how fast it changes later.

- **Polarisation:** the reading falls from the start, fastest in the first
  minutes and then more and more slowly.
- **Drying:** a slow, steady fall that goes on all hour at about the same
  pace. The bag keeps this small.
- **Temperature:** the reading goes up and down with the room, by about 2 %
  per degree.
- **Nothing:** the reading stays put, apart from the slow drying.

## What the result decides

- **A fall of under about 1 % that is fastest at the start:** too small to
  matter. A typical skin response is about 5 % of the reading, and the
  body's own slow rise during a walk is around 25 %. The flip switch comes
  off the list for the next board, and the test is finished.
- **A few percent or more, fastest at the start:** the cuffs polarise. The
  bench trial of the switch is then worth doing (see [How to test it before
  any new
  board](cuff_drift_2026_12_04.md#how-to-test-it-before-any-new-board)); it
  ends with a check on the fingers.
- **A steady change all hour, with no faster start:** drying or temperature,
  not polarisation. If it is large, repeat with better sealing and a
  steadier room.

## Results

Not run yet.
