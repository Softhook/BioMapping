# Motion sensor and the GPS path: open questions

**Written:** 2026-12-08 · **Scope:** how the visualiser uses the Cardputer's
motion sensor when it draws the GPS path
([`gps_cv_kalman.mjs`](../../visualiser/src/gps/gps_cv_kalman.mjs),
[`gps_pipeline.mjs`](../../visualiser/src/gps/gps_pipeline.mjs),
[`motion_imu.mjs`](../../visualiser/src/gps/motion_imu.mjs); how it works
is in [`gps_filtering_pipeline.md`](../gps_filtering_pipeline.md) §3.2).

**Data so far:** only two walks have GPS and motion recorded together:
biomap_0041 (6 minutes, with turns) and biomap_0042 (3 minutes, nearly
straight, two stops). Every result below rests on those two. Come back to
this page once there are more.

**To update the numbers:** from `visualiser/`, run

    node tests/manual/motion_gap_holdout.js

It finds every walk in `tracks/` that has motion and GPS, and measures each
question below. Then go through the questions and see whether the answer
has changed.

## Why there's no simple right answer

To judge a drawn path you need to know where the walker really was. We
don't: the only record of the route is the GPS itself.

So the check script does the next best thing. It hides stretches of GPS
(2 to 30 seconds), lets the app rebuild them, and measures how far the
rebuilt path is from the GPS points it hid. That's fair for walking. But
while you stand still, the GPS point wanders a few metres on its own. A
rebuild that wanders along with it scores better, even though it's drawing
movement that didn't happen. Keep that in mind wherever stops are
involved.

## How to read the check script

For each walk, and then for all walks together, it prints a table. Each
cell is two distances in metres: the typical one (median) and the worst
1 in 10. Smaller is better. The four columns are four ways of rebuilding
the hidden GPS:

- **GPS only**: the motion sensor ignored.
- **app**: what the app does now.
- **old stop rule**: the app, but with the gap fill from before
  question 1 below was changed.
- **filter only**: the motion sensor used inside the filter, but not to
  fill gaps.

For all walks together it also splits the hidden points into "standing
still" (as the motion sensor sees it) and the rest.

Last, for each walk, it reports how far the GPS chip's direction reading
runs behind the gyro (question 3), with a check line worked out from the
GPS positions, which should come out near 0.

## The questions

### 1. A stop inside a GPS gap: draw it still, or let it slide?

**Decided: hold it still.** When the GPS drops out (for example inside a
shop), the motion sensor draws the path until the GPS comes back. The
drawn path then has to join up with the GPS again, so the app bends it by
whatever it's off. It used to spread that bend evenly over the whole gap,
so a stop inside the gap slid along. Now it leaves out the time the motion
sensor says you were standing still, so the stop stays in one place.

**Why:** when the accelerometer says still, you're not moving. The errors
the bend corrects (step length, direction) build up while you walk, so
that's where it belongs. And it matches what the app does when the GPS is
there: a stop is pinned to one dot.

**Evidence so far:**

- A made-up walk with a 40-second stop inside a 60-second gap: the stop
  used to slide 3.8 m; now it stays put. The test "a stop inside a long GPS
  gap stays in one place" in `tests/gps/test_motion_imu_kalman.js` checks this.
- Your recorded walks draw exactly the same path as before, because none
  has a GPS dropout while standing still.
- In the check script, the new rule scores a little worse than the old
  one. On 30-second gaps the worst 1 in 10 goes from 3.0 m to 3.2 m.
  Typical points are the same. That's probably the GPS drift during stops
  (see above), which the old rule follows. Part of it is real, though: if
  the GPS drifted during the stop, the new rule has to make up the
  difference in the walking just before and after, so those parts bend a
  little more.

**What would change the decision:** with many more walks, if the "not
standing still" table gets clearly worse with the new rule than with the
old one (more than about half a metre on the worst 1 in 10), the cost in
the walking parts is bigger than it looks today. The better test is a walk
that goes indoors, where the GPS drops out, and stands still for a minute
somewhere you can find on the map (a shop counter, a doorway). Note the
time. Whichever rule puts the stop nearer that spot is right.

**To switch back:** in `gps_pipeline.mjs`, set `IMU_BRIDGE_MIN_UNSTILL_S`
to `Infinity`. The gap fill then spreads the bend over all of the time
again.

### 2. Does the motion sensor help inside the filter?

**Kept for now, but no effect measured.** Inside the Kalman filter the
motion sensor does two things: the gyro's turning bends the predicted
direction between fixes, and a "speed is zero" reading is added while the
device is held still.

**Evidence so far:** the "filter only" column scores the same as "GPS
only" at every gap length. On walk 0041 it moves the path by at most 6 cm.
The reason is that every fix also carries the chip's own speed and
direction reading (Doppler), four times a second, so the filter already
knows the direction. The tests that show the gyro helping
(`tests/gps/test_motion_imu_kalman.js`) use made-up GPS at one fix a second
with no Doppler, which isn't what the device records.

**Where it might still help:** where the signal is bad (tall buildings),
the filter throws some fixes away, and the gyro could keep the direction
right meanwhile. None of the two walks had that: the filter threw away
no fixes.

**What would change the decision:** after a few walks with bad signal, if
"filter only" still matches "GPS only", remove the gyro turning and the
standing-still reading from the filter to keep it simpler. If it does
better, keep them.

### 3. The GPS chip's direction reading runs about 0.6 s late

**Not acted on yet.** On walk 0041 the chip's direction reading changes
about 0.6 s after the gyro sees the turn. The GPS positions themselves are
on time (the check line comes out at 0.1 s). So at every corner the gyro
says "turning now" and the direction reading says "not yet".

**Evidence so far:** one walk with turns (0042 is too straight to
measure). Shifting the direction reading 0.6 s earlier helped only a
little: about 5–10 % on the worst points of short gaps.

**What would change the decision:** if several walks with turns all give
about the same delay (within 0.2 s or so), add a fixed shift of that size
to the chip's speed and direction before the filter uses them, and re-run
the check script. This is "method 3" in
[`motion_sensing.md`](../motion_sensing.md#3-keep-the-gps-and-motion-clocks-lined-up).

### 4. Walking speed from steps, inside the filter

**Removed.** The filter used to take a walking speed from steps × step
length, but only on fixes with no Doppler speed. Every fix has one, so it
never ran. Walking speed from steps is still used to fill GPS gaps.

**Revisit if** recordings ever arrive without the chip's speed on every
fix, for example from a different GPS chip.

### 5. Escalators and moving walkways

**Not acted on.** If you stand still on something that moves you slowly
(under about 1 m/s), the motion sensor says "still" while the GPS says
"moving". The filter's "speed is zero" reading then pulls the speed down,
and below about 0.5 m/s a ride of more than 5 seconds could be pinned as
one stop. Probably
rare on these walks. **Revisit if** a walk shows it.

**Update 2026-12-27:** in weak signal, taking no steps now also counts as
"still" (question 6), so an escalator indoors is a little more likely to be
drawn as standing. In a made-up 30-second ride at 0.5 m/s the drawn path was
about 2 m worse.

### 6. Shops: false bursts and drift while you stand

**Done 2026-12-27.** Two things went wrong in shops: the GPS drifted while
you stood with busy hands, and after a dropout it could come back for just a
second, far away. The app now ignores brief bursts in a dropout, and in weak
signal it treats "no steps" as standing. The rules and numbers are in
[`gps_filtering_pipeline.md`](../gps_filtering_pipeline.md) §3.1 and §3.2.

**Tried and left out:** averaging the GPS error over longer than 3 seconds.
It looked better when known GPS errors (from a device left lying still for
hours) were added to good walks. But walks along the same street didn't
agree any better with it, and with the false speeds from a real shop stop it
made no difference.

**Revisit if** a shop visit is still drawn wandering, or a real short
moment of good GPS goes missing from a drawn path.

## Walks that would help

- More ordinary walks with GPS and motion: every question needs them.
- Walks with plenty of corners (question 3).
- A walk among tall buildings, where the signal is bad (question 2).
- A walk that goes indoors and stands still somewhere you can find on the
  map, with the time noted (question 1).
