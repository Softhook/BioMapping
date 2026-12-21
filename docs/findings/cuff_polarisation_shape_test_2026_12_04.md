# Can response shapes reveal cuff polarisation? (4 December 2026)

Follow-up to [cuff_drift_2026_12_04.md](cuff_drift_2026_12_04.md).

## The question

The finger cuffs are bare nickel-plated metal with a steady 0.5 V across
them. Bare metal can **polarise**: it slowly builds up a voltage that pushes
back against the current, so the reading comes out lower than it should.
The first write-up found no sign of this, but only because the slow level
didn't sink. A small effect could hide under the body's own slow rise.

The idea tested here: a skin conductance response has a well-known shape
(a quick rise, then a slower fall back to where it started). Polarisation
should change that shape. So comparing the shape of your responses (early
and late in a walk, at high and low readings, and against a textbook
response) should show whether polarisation is happening.

## The short version

- **Bottom line: no polarisation is visible, but we can't put a number on
  it.** A steady polarisation would just make every reading a bit lower,
  which looks the same as slightly drier skin, so walk recordings can't
  show it. From the recordings so far it could be anywhere from none to tens
  of percent. The unplug-and-replug test below would measure it.
- **The idea is right in principle, but the effect is far too small to
  see.** Polarisation does change the shape: a polarised contact makes a
  response sag a little during its fall and dip slightly below where it
  started. But a response only raises the current by a few percent for a
  few seconds, so the contact has little to push back against. Polarisation
  that lowers the whole reading by 10–20% changes the average response
  shape by only 1–5% of the response's height.
- **Your own responses vary far more than that.** Split your walks into two
  random halves and the two average shapes differ by about 15% of the
  response height, and sometimes 30%. So the shape test can only notice
  polarisation that lowers the reading by more than about half, which would
  be very large.
- **Nothing in your response shapes changes over a walk.** Early and late
  responses are within normal variation of each other.
- **What does show polarisation is a big, sudden change in the current.**
  The best example is plugging the cuffs in while they are already on your
  fingers. Then the contact has the full current to push back against, and
  the effect shows at full size: the reading starts high and sinks over the
  next seconds to a minute. This is why the research guidelines test for
  polarisation by reversing or interrupting the current.
- **Next step:** an unplug-and-replug test with the cuffs left on (described
  below). It needs no new hardware.

## Background: what polarisation does to the signal

A polarising metal contact behaves like a resistor with a capacitor across
it, sitting between the device and your skin. The capacitor stores charge
as current flows. This has two effects:

1. **Slow changes are pulled down.** For anything slower than the
   capacitor's charging time, the contact acts as an extra resistance. The
   whole reading comes out lower, by a share that grows with the current. A
   wearer with sweatier hands draws more current from the fixed 0.5 V, so
   they get a bigger effect.
2. **Fast changes slip through, then sag.** A sudden increase in skin
   conductance passes through at first, because the capacitor hasn't
   charged yet. As it charges, the contact pushes back and the reading
   sags. When the skin conductance falls again, the charged contact pushes
   the reading slightly below where it started. It then creeps back.

So a polarised contact would make responses fall back a little faster and
dip slightly below their starting level. How big this is depends on two
things: how much the contact lowers the reading overall, and how much the
current changes. Responses change the current by only a few percent.

What the research says (see Sources for how fully each was read):

- Electrode polarisation opposes the applied voltage and lowers the
  measured conductance. Silver/silver chloride electrodes reduce it, and AC
  measurement almost removes it (Tronstad et al. 2022; Bari et al. 2026;
  Boucsein et al. 2012).
- The recovery part of a response is the part most exposed to polarisation
  in DC recording. The recommended test is to reverse the electrodes: a
  short-lived change after reversal means polarisation (Fowles et al. 1981).
- A single response is one hump: a steep rise and a slow recovery (Benedek
  & Kaernbach 2010, citing Boucsein). But the shape varies a lot between
  people and within the same person (Benedek & Kaernbach 2010). The
  recovery itself has a fast and a slow part (Edelberg 1970).
- I found no study that measures how much polarisation changes response
  shapes.

## Method

**Recordings:** 28 walks from `tracks/` with skin readings, recorded at 10
readings a second, at least 8 minutes with the cuffs on, copies removed.
Typical readings per walk: 3.6–10.8 µS.

**Responses:** the app's own peak detector, with default settings and
smoothing at 0. A response was kept if it was the biggest within 10 s
before its start and 40 s after its peak. It also had to rise in 0.3–5 s,
have the cuffs on throughout, and sit outside any "Movement" jolt stretch.
It had to be at least 0.05 µS tall and at least 1% of the reading. That
left **655 responses**.

**Average shape:** each response was cut out from 10 s before its peak to
40 s after. It was measured from its starting level and divided by its
height, so 0 is where it started and 1 is its peak. Then all 655 were
averaged. Random wander cancels out in the average, while anything that
happens after every response (such as a polarisation dip) remains.

**Positive control:** simulated polarisation of known size was added to the
same walks, using the resistor-plus-capacitor model above. The polarisation
size was set as a share of the walk's typical skin resistance. The
charging time was set to 5, 20, 60 or 300 s, since the real value for
nickel cuffs is unknown. One version also made the polarisation grow
steadily over each walk, as a slowly worsening contact would. Then the same
measurements were run again. This shows what a real effect of each size
would look like in the same data.

The simulation was checked: it lowers the reading by exactly the expected
share (9.0% for an expected 9.1%, and 66.7% for 66.7%).

**Natural variation:** the walks were split into two random halves 500
times, and the two average shapes compared each time. That shows how much
the average shape wobbles by chance alone.

## Results

**The average response:** it falls to 58% of its height after 2 s, 44%
after 5 s, 32% after 10 s and about 17% after 20–40 s. It never dips below
its starting level on average. The lowest point after the peak is still
12% above the start.

**One response with very strong simulated polarisation**
(`biomap_032b.csv`, 1,595 s): a response 13.5% the size of the reading.
Polarisation that lowers the whole reading by two thirds leaves the
response at 12.6% of the reading. It adds a sag of about 2% of the reading
10 s after the peak, and then recovers. The shape hardly changes even with
a huge effect.

**Size of the shape change caused by simulated polarisation**, as the
largest change in the average shape within 40 s of the peak (in fractions
of the response height):

| Polarisation lowers the reading by | 9% | 20% | 33% | 50% | 75% |
|---|---|---|---|---|---|
| charging time 5 s | 0.02 | 0.05 | 0.09 | 0.14 | 0.28 |
| charging time 20 s | 0.01 | 0.02 | 0.05 | 0.08 | 0.15 |
| charging time 60 s | 0.01 | 0.02 | 0.04 | 0.05 | 0.07 |
| charging time 300 s | 0.02 | 0.04 | 0.06 | 0.09 | 0.13 |

**Natural wobble** between two random halves of your walks: typically
**0.15**, and up to **0.33** in 1 of 20 splits. Polarisation would need to
lower the reading by more than about half before its effect on the shape
stood out from this. Even then, only with the shortest charging times.

**Early against late in each walk:** the average shapes of the first and
last thirds differ by 0.17. With the early and late labels shuffled at
random, differences up to 0.32 happen by chance. So there is no change in
shape over a walk. Polarisation that grows over the walk would add 0.06 if
it reached 20% by the end, 0.14 at 50%, and only stands out (0.75) at
about 75%.

**Higher against lower readings:** within walks, responses that start at a
higher reading show a lower tail in 14 of 15 walks. But textbook
responses added to the same walks with no polarisation show the same
pattern (21 of 28). It comes from where responses happen to fall in the
signal, not from the cuffs. Across walks, the walk's typical reading and
its response tail are unrelated (0.07).

## Why the shape test is so weak

Polarisation reacts to the current. A response raises the current by a few
percent (about 5% of the reading for a typical response here, and 3–9% for
the middle half) for a few seconds. The
contact can only push back against that small, short change. So the shape
change is roughly the polarisation share multiplied by a small catch-up
fraction. For polarisation that lowers the reading by 20%, with a charging
time of about 20 s and a response lasting about 5 s, that is a few percent
of the response height. That matches the simulation.

To see a change that small against a wobble of 0.15, the wobble would have
to shrink about five-fold. That needs about 25 times as many responses, or
some 700 walks. Even then, natural changes in your responses (warmth,
mood, pace) could still be mistaken for it.

## What would work: interrupt the current

A big, sudden change in current gives the contact the whole current to
push back against. Plugging the cuffs in while they are already on is the
clearest case. A polarised contact then shows its full effect: the reading
starts high and sinks over seconds to a minute. The size of the sink is
roughly how much polarisation lowers the reading.

In the recordings so far, the only moments where the cuffs lost and
regained contact happened while they were still being put on (`biomap_009`,
`biomap_123`). The contact was still forming, so they can't be used.

### Proposed test (no new hardware)

1. Cuffs on, sit still with the hand resting, and start recording. Wait 5
   minutes so the contact has settled.
2. Unplug the cuff plug from the device for 60 seconds, leaving the cuffs on
   your fingers, then plug it back in. Ideally someone else does this, so
   your hand doesn't move.
3. Wait 4 minutes. Repeat twice more. Then do the same with a 10-second
   and a 3-minute unplug. A longer break lets more of the stored charge
   leak away, so the effect should be bigger.
4. Repeat on a damp sponge with tap water at about 3, 8 and 25–30 µS. With
   no body involved, this also covers people with sweatier hands than
   yours.

**How to read it:**

- **Polarisation:** right after the plug goes back in, the reading starts
  above where it was and sinks back within about a minute. It starts the
  moment the plug goes in, and it is bigger after longer breaks.
- **No polarisation:** the reading comes straight back to where it was.
- **A body reaction to the handling:** a normal response shape that starts
  1–3 s after the plug goes in. That delay tells it apart from
  polarisation. The sponge has no reactions at all.

A short script can measure the jump and how fast it fades from the
recording.

A simpler version, with only two breaks (one on a damp sponge, one on the
fingers), is the plan in [cuff_unplug_test_plan.md](cuff_unplug_test_plan.md).

## Limitations

- All recordings are from one person, so the results only hold at your
  readings (3.6–10.8 µS per walk).
- The resistor-plus-capacitor model is the simplest model of a
  polarising contact. Real contacts behave more like many capacitors with
  different charging times. That spreads the effect across time scales but
  doesn't make it bigger, so the conclusion stands.
- I also tried comparing against textbook-shaped responses added to quiet
  stretches of your walks. It wasn't usable as a reference: quiet
  stretches tend to come after activity, on a slowly falling background,
  so the textbook responses ended below their start. It was used only to
  check the "higher reading" pattern above.
- The analysis scripts were one-off and are not in the repo. They used the
  app's own analyser (`GSRAnalyzer`, default settings).

## Sources

- Tronstad C, Amini M, Bach DR, Martinsen ØG (2022). Current trends and
  opportunities in the methodology of electrodermal activity measurement.
  *Physiological Measurement*.
  [Accepted manuscript](https://discovery.ucl.ac.uk/id/eprint/10143525/1/Tronstad+et+al_2022_Physiol._Meas.pdf).
  Read in full.
- Bari, Aldosky and Martinsen (2026). Electrodermal activity measurements:
  a review of artifacts. *Physiological Measurement*.
  [Article](https://iopscience.iop.org/article/10.1088/1361-6579/ae7bae).
  The first part was read directly; the polarisation and drift points came
  from a summary of the rest.
- Boucsein W et al. (2012). Publication recommendations for electrodermal
  measurements. *Psychophysiology* 49, 1017–1034.
  [Article](https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/j.1469-8986.2012.01384.x).
  Known from search summaries only. The full text couldn't be opened.
- Fowles DC et al. (1981). Publication recommendations for electrodermal
  measurements. *Psychophysiology* 18, 232–239.
  [Article](https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/j.1469-8986.1981.tb03024.x).
  The reversal test and the recovery limb points are from search summaries.
  The full text couldn't be opened.
- Benedek M, Kaernbach C (2010). Decomposition of skin conductance data by
  means of nonnegative deconvolution. *Psychophysiology*. Response shape
  and how much it varies, from search summaries only.
- Edelberg R (1970). The information content of the recovery limb of the
  electrodermal response. *Psychophysiology*.
  [Abstract](https://onlinelibrary.wiley.com/doi/10.1111/j.1469-8986.1970.tb02242.x).
  From a search summary.
