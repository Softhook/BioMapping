# Do the finger cuffs drift? (4 December 2026)

## The short version

- The Grove finger cuffs are bare nickel-plated metal with no gel. Research
  describes two kinds of drift for bare metal on skin: **settling** in the
  first minutes after the cuffs go on, and **polarisation**, a slow sinking
  of the reading while a steady current flows.
- **Settling shows up in our recordings, but it is short:** about 1–2
  minutes after the cuffs go on, then the reading stays put.
- **No sign of polarisation, but only a large one could be seen.** It
  depends on the wearer (sweatier hands draw more current), and every
  recording so far is from one person. Response shapes can't reveal it
  either: see
  [cuff_polarisation_shape_test_2026_12_04.md](cuff_polarisation_shape_test_2026_12_04.md).
  An unplug-and-replug test would.
- **We can't say how big any polarisation is.** A steady polarisation would
  just make every reading a bit lower, which looks the same as slightly
  drier skin. One that grows during a walk could hide under the body's
  rise. So from these recordings it could be anywhere from none to tens of
  percent. The unplug-and-replug test would give a real number: the size of
  the jump when the plug goes back in.
- **The slow rise during walks is not drift.** The slow level usually climbs
  by about a third over the first 15 minutes, but it doesn't have either
  drift shape. It starts late, it differs a lot from walk to walk, and some
  walks stay flat for half an hour. It is most likely the body (warmth,
  effort, weather), not the cuffs.
- **The raised start of walks is not the cuffs settling.** The app follows
  the smooth settling climb as part of the slow level, and doesn't show it as
  arousal. Walks that start "aroused" have extra quick reactions in their
  first minutes. That points to a real body reaction to starting out:
  putting the cuffs on and setting off.
- **For the software:** the quick reactions and peaks need no change. There
  is no cuff drift to remove from the slow level. Leaving out the first 2–3
  minutes after the cuffs go on would cover both the settling and the
  start reaction.

## What drift looks like in the research

**Settling.** Bare metal has no gel to wet the skin, so at first the contact
is poor. As sweat builds up under the metal, the contact improves. The
reading starts low, climbs quickly, then levels off and stays there. In the
example in Tronstad et al. (2022, Figure 8a), dry silver on the wrist climbs
from about 1.5 to 5 µS and levels off after about 6 minutes. One wrist study
needed about 27 minutes before readings were stable. Gel electrodes do the
opposite: they start high and sink to a steady level. The usual advice is to
put electrodes on 5–10 minutes before recording.

**Polarisation.** A steady current through bare metal makes the metal act a
little like a battery that pushes back. The reading sinks slowly for as long
as the current flows. Plain metals such as steel are worse than silver
chloride, and switching the current back and forth (AC) almost removes it.
I found no measurements of its size on real skin. The one study with numbers
is a computer model, and it puts the effect under 1% an hour.

**What both have in common:** they come from the metal, so they should look
the same on every walk, and they are tied to the moment the cuffs go on.
That is how to tell them apart from changes in the body.

## What our recordings show

All the walks in `tracks/` with skin readings were used, with copies removed
(`*_processed*.csv`, the two shorter live files from 10 and 13 September,
and `biomap_025.csv`, which is the same walk as `Newhaven.csv`). That leaves
36 walks. The "floor" below is the lowest tenth of the readings in each
minute, so quick reactions don't lift it.

### The electronics

The four 220 kΩ resistor recordings (`biomap_0012 220_nodate.csv`,
`biomap_0014_nodate 220.csv`, `biomap_2026-11-22_10-12-02 220.csv`,
`biomap_2026-11-22_10-37-12 220.csv`) each move by about 2 nS on 4,536 nS
(0.05 %) over 2–3 minutes. The device isn't drifting. None of them runs
for 10 minutes, so a longer test would settle this completely.

### Settling: yes, but quick

In four walks the cuffs went on after recording had started: `biomap_009`,
`biomap_019`, `biomap_123` and the live recording from 10 September at
16:02. Each time the reading started low, climbed fast and went flat within
1–2 minutes. In `biomap_123` the floor went 2.4 → 5.3 → 6.4 µS in under two
minutes, then stayed at about 6.2 µS.

This is the textbook settling shape, only much faster than on the wrist.
That fits: fingertips sweat far more than wrists, so the metal wets quickly.

In about half of the other walks the first 20 seconds also read lower than
minutes 2–3. The cuffs had only just gone on when recording began.

### Polarisation: no sign

The slow level hardly ever sinks during a walk. At 15 minutes, 17 of 22
walks were clearly higher than at the start, and only 1 was lower.

That only rules out polarisation bigger than the body's own rise. Walks
that start at a higher reading (more current) do rise less over the first
15 minutes. That fits polarisation, but it also fits there being less room
to rise when you start out warm, and these recordings can't tell the two
apart. None of the walks sinks, even the ones with the most current. All
of them are from one person at 3–9 µS, and a wearer with sweatier hands
would draw more current. The follow-up
([cuff_polarisation_shape_test_2026_12_04.md](cuff_polarisation_shape_test_2026_12_04.md))
shows that response shapes can't detect polarisation of a size that
matters, and describes an unplug-and-replug test that can.

### The slow rise during walks: not drift

Compared with minute 2, the median floor is about 6% higher at minute 5,
21% at minute 10 and 30% at minute 15. Settling would put most of the rise
in the first few minutes. Here only about a quarter of it happens by minute
5, and only 4 of 21 walks had more than half of it done by then.

It also differs a lot between walks. `biomap_039` and `biomap_116` stay
nearly flat, `biomap_059` keeps climbing for an hour, and `biomap_029` and
`biomap_032b` double or triple.

`biomap_019` is the clearest case. The cuffs went on after 36 minutes, the
reading settled within about 2 minutes, and then it stayed flat (7–8 µS)
through 30 minutes of walking at 4–5 km/h. If the cuffs caused a slow
creep, this walk would show it too.

One more sign: the quick reactions don't get bigger as the slow level
climbs. If the contact kept improving over the walk, they would.

### The raised start of walks: a body reaction, not settling

Earlier work on the school walks (`visualiser/tests/manual/school_strip/`)
found that the first 45 seconds look aroused in about 7 of 10 recordings,
and that cutting off the first 3 minutes removes this. The question here is
whether the settling causes it. The checks used the app's own analysis with
the default settings. A "raised start" means quick-reaction strength (phasic
z) averages above 0.5 over the first 45 seconds. 28 walks had the cuffs on
from the start and lasted at least 8 minutes.

- **Starting low and climbing doesn't predict a raised start.** 10 of the 19
  walks with a raised start began low and climbed, and so did 5 of the 9
  without one. That's about half in both groups.
- **The steepest settling climbs show no raised start.** `biomap_111` starts
  at a third of its later level, `biomap_123` (cuffs on mid-recording) at
  under a third, and `biomap_032b` at half. None of them looks aroused at
  the start. The app's slow level follows a smooth climb.
- **Raised starts come with extra quick reactions.** These walks have about
  14 reactions a minute in their first 3 minutes, against about 12 later
  on. Every walk whose reading was highest at the start and then fell has a
  raised start.
- **The cuffs going on can itself cause a reaction.** In `biomap_019` the
  reading jumps and falls back within 2 minutes of the cuffs going on. That
  is a reaction shape, not a climb, and it is the strongest raised start of
  all.

So the raised start is the body reacting to the start: putting the cuffs on,
pressing the buttons, setting off. These recordings can't tell those apart.

## What this means for the software

- **Quick reactions and peaks:** nothing to change. The app already removes
  the slow level before looking for reactions, and the slow rise doesn't
  make reactions look bigger.
- **The slow level (tonic):** it isn't drift, but it isn't a clean place
  measure either. Over a walk it mostly follows time
  (see `collective_map_comparison.md`).
- **Don't remove a trend line from each walk.** It would also remove real
  body changes. On the school walks it made a fake pattern near the start
  and end of the route.
- **Optional:** leave out the first 2–3 minutes after the cuffs go on, or
  put the cuffs on and wait a couple of minutes before setting off. This
  covers both the settling and the start reaction.

## Outside the software

- The board already uses a 0.5 V constant voltage, which is the research
  standard.
- Silver/silver chloride electrodes with gel are the usual research choice
  and drift less. They need only a lead with a JST PH plug, no board change.
- Switching the current back and forth (AC) would remove polarisation, but
  it needs a board change. Rev G has nothing that can flip the current.

## Tests still worth doing

- **Sponge test:** put the cuffs on a damp paper towel or sponge with tap
  water (salt water reads above the device's range) for 20 minutes. Then
  unplug the cuffs for 2 minutes, leave them in place, and plug back in. A
  jump up followed by a slow sink would be polarisation. There's no body
  involved, so this shows the cuffs on their own.
- **A 10-minute recording on a fixed resistor.**
- **Sit-still test:** cuffs on, sit for 20 minutes, then walk. A rise while
  sitting points to the cuffs. A rise only while walking points to the body.

## Sources

- Tronstad C, Amini M, Bach DR, Martinsen ØG (2022). Current trends and
  opportunities in the methodology of electrodermal activity measurement.
  *Physiological Measurement*.
  [Accepted manuscript](https://discovery.ucl.ac.uk/id/eprint/10143525/1/Tronstad+et+al_2022_Physiol._Meas.pdf).
  Settling (section 3.3, Figure 8a), the 27-minute wrist study (Anusha et
  al. 2018), the 5–10 minute advice, warmth and humidity.
- Bari, Aldosky and Martinsen (2026). Electrodermal activity
  measurements: a review of artifacts. *Physiological Measurement*.
  [Article](https://iopscience.iop.org/article/10.1088/1361-6579/ae7bae).
  Polarisation, steel compared with silver chloride, settling time.
- Boucsein W et al. (2012). Publication recommendations for electrodermal
  measurements. *Psychophysiology* 49, 1017–1034.
  [Article](https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/j.1469-8986.2012.01384.x).
  The 0.5 V standard, polarisation under constant voltage.
- Computational comparison of AC and DC excitation for long-term EDA
  recording across electrode materials (2026, *IEEE Sensors Journal*).
  [Author manuscript](https://pmc.ncbi.nlm.nih.gov/articles/PMC13441226/).
  A computer model only, with no recordings on real skin.
