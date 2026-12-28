# EDA/SCR Detection Benchmark: BioMapping vs. NeuroKit2, Ledalab, and cvxEDA

> **Status.** Every result table was re-run on 2026-12-28 with the current code, and the
> settings below match `GSR_DEFAULT` in `visualiser/src/core/constants.mjs`.
>
> - **In short:** on clean signals the default detector finds 93 % of the known responses
>   with no false ones, and it copes with footsteps. It makes false peaks when the signal
>   has a ripple taller than its 0.045 µS limit: heavy noise, or a slow breathing wave.
>   See [Where the false peaks come from](#where-the-false-peaks-come-from).
> - **SparsEDA** (`useSparsEDA`) is now in the tables. Its noise level (epsilon) is set from
>   the walk's own noise after the gait filter, chosen on this same test suite.
> - **To spot a regression:** on all tiers with 3 seeds (45 tracks, 812 responses),
>   BioMapping's cvxEDA scores F1 0.668 and the official `cvxEDA.py` with the same peak
>   picker 0.664. The numbers were the same in September. A change in them means something broke.

## Purpose

BioMapping's skin-conductance-response (SCR) detection is validated against the two
established open-source EDA toolboxes — **NeuroKit2** (Python) and **Ledalab** (real
MATLAB-source, run via Octave) — and against the peer-reviewed **cvxEDA** convex-optimisation
decomposition, using its own upstream Python reference solver as a third check. NeuroKit2 and
Ledalab are diagnostic comparators, not the definition of correct detection: the primary
accuracy target is known injected SCR events in a synthetic ground-truth suite, scored for
recall, precision, F1, timing error, and amplitude error across clean, noisy, walking, and
closely-spaced-response scenarios. Do not change production defaults solely to increase
agreement with either comparator.

## Current Production Configuration

- **Default detector:** BioMapping Full-Scan.
- **Gait filter:** enabled by default — zero-phase 1 Hz LR4 low-pass.
- **Peak floor (`peakThreshold`):** 0.045 µS.
- **Minimum SNR (`shapeMinSnr`):** 2.5×.
- **Maximum rise time (`MAX_RISE_TIME`):** 4.0 seconds — matches the psychophysiology
  literature consensus (Boucsein 2012, Ledalab, AcqKnowledge, Dawson et al. 2017); verified at
  100% peak retention (0 dropped) against the local real recordings of September 2026 (see
  "Real-world corpus" below).
- **Minimum inter-peak gap:** 1.3 seconds.
- **Tonic baseline method:** zero-phase EMA, 45s window, with local-floor repositioning.
- **NeuroKit2 / Ledalab:** diagnostic comparators only, not production dependencies.

These values (`peakThreshold` 0.045 µS, `MAX_RISE_TIME` 4.0s) were chosen so that the clean
synthetic tests give no false peaks while small responses are still found. Do not re-tune
without re-running the suite below; a change that raises agreement with one comparator but
loses known ground-truth events fails the Decision Rule.

## Methodology

### Reference toolboxes

- **NeuroKit2** (Python) — both its default peak detector and its `cvxeda` decomposition mode
  are scored, plus a literature-tuned variant (absolute prominence floor on the cvxEDA phasic
  signal, replacing NeuroKit2's own default 10%-of-recording-max relative threshold).
- **Ledalab CDA** — run via genuine MATLAB source through Octave (no MATLAB license needed),
  both at its out-of-the-box default and with a literature-informed pre-filter/threshold tuning.
- **cvxEDA reference solver** — the upstream Python `lciti/cvxEDA.py` implementation, fetched
  live, scored with two peak-pickers: a naive scan of the smoothed reconstruction, and the
  driver-based candidate scan BioMapping's own cvxEDA detector uses.

Every comparator is scored in its best literature-tuned configuration where one exists, not
only its out-of-the-box default, so agreement/disagreement reflects a fair fight rather than an
unfair default.

### Synthetic ground-truth suite

A generator places SCR events at exactly known times and amplitudes across five difficulty
tiers, so accuracy can be measured directly rather than inferred:

1. **Canonical** — evenly-spaced, dense, compound (2.5s-paired), and low-amplitude/slow-rise
   responses under a stationary tonic baseline (12 tracks, 210 injected SCRs, 3 seeds).
2. **Poisson stochastic arrivals** — exponential inter-arrival timing with a biological
   refractory floor, alternating tight bursts and quiet stretches.
3. **Multi-burst compound clusters** — overlapping sympathetic volleys stacking on rising/decay
   limbs, randomised rise kinetics, and 0.2 Hz respiratory baseline undulation.
4. **Ambulatory walking & motion** — gait-frequency harmonics and footstep cadence tremor, with
   and without the footstep artefact itself isolated (`synth_walking_track` vs.
   `synth_walking_no_footsteps`).
5. **Semi-synthetic** — known SCRs injected onto a *real* recorded walk's own tonic drift and
   sensor noise floor (`generate_semi_synthetic.py`), rather than modelled synthetic noise.

Every tier's tonic floor carries a per-seed random-period sinusoidal undulation (thermoregulatory
drift, Boucsein 2012) so no detector can learn a single fixed baseline shape.

### Real-world corpus

`tracks/` is a local, gitignored directory of real recordings, so its size drifts as tracks are
added or removed. The results below use the 70 walks named `biomap_NNN.csv` and
`biomap_live_*.csv`, of which 62 are long enough to score. `./run.sh all` (or `corpus`/`full`)
now selects more than that: every non-empty, non-`_processed` `biomap_*.csv` file, including
short Cardputer bench recordings. The two indoor recordings are also run on their own.

### Commands

Run from `visualiser/tests/manual/neurokit_compare`.

```sh
# Full known-answer three-way detector comparison (with aggregate summary).
./check_ground_truth.sh

# Multi-seed evaluation across 3 independent noise realizations.
GROUND_TRUTH_NUM_SEEDS=3 ./check_ground_truth.sh

# Clean stationary cases only, gait filter disabled.
CLEAN_ONLY=1 BIOMAP_USE_GAIT_FILTER=0 ./check_ground_truth.sh

# One difficulty tier at a time: canonical | poisson | burst | gait (Tier 4) | semi (Tier 5) | walking_clean.
TIER=semi ./check_ground_truth.sh

# BioMapping versus NeuroKit2/Ledalab/cvxEDA diagnostic on real reference tracks (`all` = full corpus).
./run.sh
./run.sh all

# Compare NeuroKit2's prominence selection on BioMapping's own phasic curve.
./check_prominence_agreement.sh biomap_053

# Sweep existing amplitude, SNR, and quality gates against known truth.
./check_gate_sweep.sh

# Inspect Full-Scan true-versus-false peak metrics on a generated known-truth track.
node ./inspect_false_positive_metrics.js <track.csv> <ground_truth.json>
```

## Headline Results

### Tier 1 — canonical clean synthetic (12 tracks, 210 injected SCRs, 3 seeds)

Gait filter off, so that every tool gets the same signal:

| Detector | Recall | Precision | F1 | False peaks | Mean timing error | Amplitude \|r\| |
|---|---:|---:|---:|---:|---:|---:|
| **BioMapping Full-Scan** (production) | 93.3% | **100.0%** | 0.966 | **0** | **0.029s** | 0.9993 |
| **BioMapping Prominence** | **95.2%** | **100.0%** | **0.976** | **0** | 0.032s | 0.9985 |
| BioMapping Deconvolution (MP) | 93.8% | 97.0% | 0.954 | 6 | 0.037s | 0.9935 |
| BioMapping SparsEDA | 92.4% | 92.8% | 0.926 | 15 | 0.065s | 0.9948 |
| BioMapping cvxEDA (driver-based) | 88.1% | 85.3% | 0.867 | 32 | 0.283s | 0.8936 |
| cvxEDA reference solver (same peak picker) | 87.6% | 85.2% | 0.864 | 32 | 0.283s | 0.8859 |
| NeuroKit2 (default) | 83.8% | 84.2% | 0.840 | 33 | 0.035s | 0.9985 |
| NeuroKit2 (literature-tuned cvxEDA) | 94.8% | 79.3% | 0.863 | 52 | 0.220s | 0.7798 |
| Ledalab CDA (literature-tuned, real Octave) | 81.9% | 88.7% | 0.851 | 22 | 0.524s | 0.9879 |

BioMapping's own driver-based cvxEDA gives almost the same answer as the independent Python
reference solver (F1 0.867 against 0.864), so the in-browser solver is sound.

With the gait filter **on**, as the app ships, the same tracks give:

| Detector | Recall | Precision | F1 | False peaks | Mean timing error |
|---|---:|---:|---:|---:|---:|
| **Full-Scan** (production) | 93.3% | 99.0% | 0.961 | 2 | 0.153s |
| Prominence | 94.8% | 96.6% | 0.957 | 7 | 0.152s |
| SparsEDA | 90.5% | 91.3% | 0.909 | 18 | 0.106s |
| Deconvolution (MP) | 93.3% | 81.3% | 0.869 | 45 | 0.149s |
| cvxEDA | 88.1% | 76.4% | 0.819 | 57 | 0.257s |

The filter rounds the top of each response, which moves its peak by about 0.15 s, or 20 cm at
walking pace.

### Tiers 2–4 — random timing, overlapping bursts, walking

Three seeds, gait filter on. "Found" is recall. "False" is the number of peaks that match no
injected response. NeuroKit2 and Ledalab have no gait filter of their own.

| Test | True SCRs | Full-Scan (production) | SparsEDA | NeuroKit2 (default) | Ledalab (literature-tuned) |
|---|---:|---|---|---|---|
| **2 — random timing**, light noise (10 nS) | 47 | 91.5% found, 1 false | 91.5% found, 8 false | 78.7% found, 0 false | 83.0% found, 9 false |
| **2 — random timing**, heavy noise (40 nS) | 56 | 85.7% found, **59 false** | 83.9% found, 23 false | 80.4% found, 2 false | 82.1% found, 37 false |
| **3 — bursts**, with a breathing wave | 127 | 78.0% found, **343 false** | 76.4% found, 98 false | 69.3% found, 17 false | 69.3% found, 461 false |
| **4 — walking**, with footsteps | 90 | **100% found, 5 false** | 100% found, 19 false | 94.4% found, **1,154 false** | 95.6% found, 0 false, 0.516s late |

Walking is what the gait filter is for, and there the default detector does well: it finds
every response with five false peaks in 90. NeuroKit2 is built for people sitting still and
counts footsteps as responses. Ledalab with literature tuning also does well here, but places
each response about half a second late.

### Where the false peaks come from

Two things in the harder tests cause them. Both are ripples taller than the 0.045 µS limit:

- **A breathing wave.** Tier 3 adds a slow wave to the baseline, one cycle every 4–5.5 seconds
  and 0.06 µS from top to bottom. Full-Scan counts about two breaths in three as responses.
  With the wave taken out and nothing else changed, its false peaks on the three light-noise
  tracks drop from 179 to **0**, and it finds more of the real responses than NeuroKit2
  (79.0% against 64.5%). With a wave two thirds the size (0.04 µS) and our hardware's noise
  level it makes 5. (The generator has no switch for this: the wave's height was changed in a
  copy of `generate_ground_truth.py`.)
- **Heavy noise.** The 40 nS version of Tier 2 is far noisier than our hardware, which
  measures about 0.5–1.7 nS. With noise at 2 nS, Full-Scan makes no false peaks in either
  tier, as long as the wave is out.

NeuroKit2 avoids these because it ignores anything smaller than a tenth of the largest peak in
the recording. The price is that it also ignores small real responses.

Not known yet: how big the breathing ripple is on real walks. If it can pass 0.045 µS, some of
the peaks counted on those walks are breaths.

### Real stationary recordings — direct peak agreement

Two clean indoor recordings (163 NeuroKit2 default peaks, 130 NeuroKit2 cvxEDA peaks), gait
filter off. Nobody knows the true answer on a real recording, so this shows agreement, not
accuracy:

| Detector | Matches NeuroKit2 | Extra peaks NeuroKit2 doesn't report | Mean timing diff. |
|---|---:|---:|---:|
| BioMapping cvxEDA (against NeuroKit2's cvxEDA) | **100.0%** (130 / 130) | 85 | 0.035s |
| BioMapping Prominence | 98.8% (161 / 163) | 57 | 0.063s |
| BioMapping Full-Scan | 98.2% (160 / 163) | 72 | 0.053s |

### Real walks

62 local walk recordings (70 files, 8 too short to score), all by one walker:

| Comparison | Gait filter off | Gait filter on |
|---|---|---|
| BioMapping cvxEDA against the Python `cvxEDA.py` reference | **99.3%** match (5,787 / 5,826), 0.003s apart | not a like-for-like test: the reference has no filter |
| Prominence against NeuroKit2 default | 94.8% match, 4,509 extra | 91.8% match, 2,761 extra |
| Full-Scan against NeuroKit2 default | 88.9% match, 5,126 extra | 91.6% match, 3,684 extra |

The extra peaks are not proof of better detection. With the filter off, many are footsteps:
turning it on removes 1,442 of Full-Scan's. The rest are a mix of small real responses that
NeuroKit2's relative limit drops and ripple that only looks like a response.

On recordings with the cuffs off, BioMapping and Ledalab both report no peaks (checked in
September).

### Tier 5 — semi-synthetic (25 injected SCRs on a real recording's background, 1 seed)

Gait filter on:

| Detector | Recall | Precision | F1 | False peaks |
|---|---:|---:|---:|---:|
| **BioMapping cvxEDA** (driver-based) | 76.0% | **86.4%** | **0.809** | 3 |
| NeuroKit2 (default) | 72.0% | 78.3% | 0.750 | 5 |
| BioMapping Full-Scan (production) | **80.0%** | 39.2% | 0.526 | 31 |
| BioMapping Prominence | 76.0% | 38.0% | 0.507 | 31 |
| BioMapping SparsEDA | 72.0% | 32.1% | 0.444 | 38 |

Read this one with care. The generator does not remove the original person's own responses. It
cuts them down to at most 0.04 µS and leaves the slow drift in. Of Full-Scan's 31 false peaks,
30 are more than 5 seconds from any injected response, so they come from that background. They
do not line up with the person's own responses any better than chance. So this tier shows that
Full-Scan reacts to leftovers of about its own limit, but not how many false peaks it makes on
a normal recording.

### `synth_walking_no_footsteps` — walking without footstep impacts

Three seeds, 72 responses, gait filter off:

| Detector | Recall | Precision | F1 | Mean timing error |
|---|---:|---:|---:|---:|
| **BioMapping Full-Scan** (production) | **100.0%** | **100.0%** | **1.000** | 0.025s |
| NeuroKit2 (default) | 91.7% | 100.0% | 0.957 | 0.024s |
| Ledalab CDA (literature-tuned) | 95.8% | 100.0% | 0.979 | 0.513s |

### Why the defaults are what they are

- **NeuroKit2's 10%-of-recording-max relative prominence threshold** discards genuine subtle
  responses following a large spike. BioMapping's absolute floor + SNR gate doesn't have this
  failure mode, and beats NeuroKit2's rule on precision *and* recall on the clean tests. The
  cost is that any ripple taller than the floor counts (see
  [Where the false peaks come from](#where-the-false-peaks-come-from)).
- **The gait filter** is on by default because the app is for walking: it is what makes
  walking recordings usable at all (Tier 4 above). Switch it off for someone sitting still, and
  peak times and heights are slightly more accurate.
- **EMA tonic baseline (45s window)** beats sliding-median and sliding-10th-percentile on F1 for
  both production detectors under the undulating tonic floor, has the best amplitude accuracy,
  and is the only one of the three to reach 0 false positives on the canonical suite. Sliding
  median's piecewise-constant plateaus inject step artefacts as peaks enter/exit its window;
  EMA's local-floor repositioning pass (±6s running minimum) prevents baseline clipping without
  that cost.
- **`PeakShape.findOnsetIndex`'s backward walk-back** is why Full-Scan needs an absolute amplitude floor
  at all: without one, small ripples riding a slow baseline slope accumulate enough rise from a
  distant onset to pass a near-zero threshold, even with near-zero topographic prominence. A
  *hard* prominence gate isn't the fix either — real ambulatory compound bursts (e.g.
  `biomap_053`) often ride the rising shoulder of a larger subsequent peak, which drives their
  own prominence toward zero even though they're genuine.
- **BioMapping's cvxEDA detector** candidate scan operates directly on the sparse driver (analogous
  to Ledalab's CDA method) rather than the smoothed reconstruction, avoiding residual driver
  ripple between real events and reducing false peaks (80 → 32) with negligible recall impact.

## Rejected Approaches

- **Broadening the minimum peak gap to 4s** — helped only evenly-spaced synthetic data; lost
  real-track NeuroKit2 agreement (78.4% → 60.6%) and compound-response recall (11/12 → 6/12).
  Kept at 1.3s.
- **A global absolute amplitude/SNR/quality gate** tuned by sweep — no improvement over the
  existing per-detector floor/SNR gates on the synthetic suite; best in-sample candidate traded
  recall for precision worse than production already does.
- **A combined "small AND slow" post-detection rejection rule** (amplitude < 0.1 µS and onset
  slope < 0.06 µS/s) — collapsed low-amplitude/slow-rise recall to 16.7% on the scenario built
  specifically to catch that failure mode. Not promoted.
- **Prominence or quality-score floors layered on top of the existing gates** — a no-op on the
  clean synthetic suite (already at 0 FP) and a net loss of real-track agreement. Not promoted.

## Decision Rule

Prefer a change only when it improves known-answer performance across the full
suite, especially `synth_compound_noisy`, without reducing compound-response
recall. If it improves NeuroKit2 agreement but loses known events, reject it.