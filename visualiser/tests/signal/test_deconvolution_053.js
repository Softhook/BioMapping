/**
 * SCR Deconvolution — real-world regression suite using biomap_053.csv.
 *
 * Track 053 is the reference "hard case" for this feature: a busy 920s
 * walking recording with a known gait-synchronized ~2Hz motion artifact, and
 * compound peaks that are easy to get wrong (missed, marked several times on
 * one hump, or swallowed by a neighbour). test_all_pipelines.js already
 * exercises deconvolution against track 048 as part of the general pipeline
 * suite; this file pins down real-world behavior on the busier, harder track,
 * not just on synthetic or lighter-weight fixtures.
 *
 * Every check runs on the demo walk (in git, so it runs everywhere) and,
 * when tracks/ is here, on walk 053.
 *
 * Run: node --test tests/signal/test_deconvolution_053.js
 */

const path = require('node:path');
const test = require('node:test');
const {
  readDemoWalk,
  readLocalTrack,
  skipUnlessTrack,
} = require('../support/local_track.js');
const { assertTally } = require('../support/asserts.js');

global.window = global;
global.GSR_CONST = require('../../src/core/constants.mjs').GSR_CONST;

const { loadModule } = require('../support/load_module.js');
const { GeoUtils } = require('../../src/gps/geo_utils.mjs');

loadModule(path.join(__dirname, '../../src/signal/gsr_filter.mjs'));
loadModule(path.join(__dirname, '../../src/signal/deconvolution.mjs'));
loadModule(path.join(__dirname, '../../src/signal/csv_parser.mjs'));
loadModule(path.join(__dirname, '../../src/signal/analyzer.mjs'));
const { GSRAnalyzer } = global;

let passed = 0,
  failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('  FAIL:', msg);
  }
}
function assertEq(a, b, msg) {
  if (a === b) {
    passed++;
  } else {
    failed++;
    console.error(
      '  FAIL:',
      msg,
      `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`,
    );
  }
}
/** Every check below, on one walk. */
function checkWalk(walk, csvText) {
  passed = 0;
  failed = 0;

  function analyzeTrack(decon) {
    const a = new GSRAnalyzer();
    a.parseCSV(csvText);
    a.analyze({
      ...global.GSR_CONST.GSR_DEFAULT,
      tonicMethod: 'percentile',
      tonicWindow: 15,
      peakThreshold: 0.02,
      minPeakQuality: 0.0,
      shapeMinSnr: 0,
      useDeconvolution: decon,
    });
    return a;
  }

  console.log('\n── Non-deconvolution baseline ──');
  const off = analyzeTrack(false);
  console.log(
    `  ${off.peaks.length} peaks, duration ${(off.raw[off.raw.length - 1].time - off.raw[0].time).toFixed(0)}s`,
  );
  assert(off.peaks.length > 0, `Non-deconvolution finds peaks on ${walk}`);
  assert(
    off.phasicDriver.length === 0 && off.phasicClean.length === 0,
    'Non-deconvolution leaves driver/clean state empty',
  );

  console.log('\n── Deconvolution pipeline ──');
  const on = analyzeTrack(true);
  console.log(
    `  ${on.phasicDriverPeaks.length} driver impulses -> ${on.peaks.length} detected peaks`,
  );
  console.log(
    `  Rate: ${(on.peaks.length / ((on.raw[on.raw.length - 1].time - on.raw[0].time) / 60)).toFixed(2)} peaks/min`,
  );

  assert(
    !on.phasicDeconvTruncated,
    `Matching pursuit converges within maxIter on ${walk} (not truncated)`,
  );
  assertEq(
    on.phasicDriver.length,
    off.raw.length,
    'phasicDriver populated at full track length',
  );
  assertEq(
    on.phasicClean.length,
    off.raw.length,
    'phasicClean populated at full track length',
  );

  // Physiologically plausible rate: even a busy/high-arousal walking track
  // shouldn't produce an implausible NS-SCR rate. Explaining the same SCR from
  // several overlapping windows would give ~92/min on this track.
  const durationMin = (on.raw[on.raw.length - 1].time - on.raw[0].time) / 60;
  const rate = on.peaks.length / durationMin;
  assert(
    rate > 1 && rate < 40,
    `Peak rate is physiologically plausible: ${rate.toFixed(2)}/min (want 1–40)`,
  );

  // No amplitude-threshold violations.
  const belowThreshold = on.peaks.filter((p) => p.amplitude < 0.02);
  assertEq(
    belowThreshold.length,
    0,
    `All peaks respect peakThreshold (${belowThreshold.length} violations)`,
  );

  // No two peaks closer than the module's own minImpulseGapSec.
  const sortedTimes = on.peaks.map((p) => p.time).sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < sortedTimes.length; i++)
    minGap = Math.min(minGap, sortedTimes[i] - sortedTimes[i - 1]);
  assert(
    minGap >= global.GSR_CONST.SCRF.minImpulseGapSec - 1e-9,
    `No near-duplicate peaks: min gap = ${minGap.toFixed(3)}s (>= ${global.GSR_CONST.SCRF.minImpulseGapSec}s)`,
  );

  // Peak markers land at (or very near) the true local maximum of the
  // *reconstructed* phasicClean curve — that is the signal peaks are
  // actually measured from. phasicOrig would be the wrong check: after
  // amplitude rescaling (see _runDeconvolutionPipeline) cleanVals is
  // legitimately lower than phasicOrig at many positions, so
  // trueMax(phasicOrig) > p.value would flag correct behaviour as a failure.
  {
    const cleanVals = on.phasic.map((d) => d.val); // == phasicClean after decon pipeline
    const halfWin = Math.round(0.5 * on.sampleRate);
    let offApex = 0,
      maxDiff = 0;
    for (const p of on.peaks) {
      const lo = Math.max(0, p.index - halfWin),
        hi = Math.min(cleanVals.length - 1, p.index + halfWin);
      let trueMax = -Infinity;
      for (let i = lo; i <= hi; i++)
        if (cleanVals[i] > trueMax) trueMax = cleanVals[i];
      // Flag a peak as "off" only if the window's true max exceeds the detected
      // peak value by more than 50% of the peak's own amplitude AND by more
      // than 0.05µS.  This tells an onset mistaken for an apex (a marker at
      // near-baseline, differing by a full SCR amplitude) from normal
      // reconstructed-signal behaviour where a slightly taller neighbouring
      // bump or post-reconstruction plateau can sit just inside the ±0.5s
      // window without representing a misplacement.
      const diffThreshold = Math.max(0.05, p.amplitude * 0.5);
      if (trueMax > p.value + diffThreshold) {
        offApex++;
        maxDiff = Math.max(maxDiff, trueMax - p.value);
      }
    }
    const offApexRate = offApex / on.peaks.length;
    console.log(
      `  Peak markers off true local max: ${offApex}/${on.peaks.length} (${(offApexRate * 100).toFixed(1)}%), max diff ${maxDiff.toFixed(4)}uS`,
    );
    // Rate guard: catches onsets mistaken for apexes (markers at near-baseline,
    // ~100% off) without requiring the absolute max-diff to be tight — after
    // amplitude rescaling, cleanVals peaks can legitimately sit below phasicOrig
    // and a broader bump's apex may sit just outside the ±0.5s window.
    assert(
      offApexRate < 0.15,
      `Peak markers mostly land at true local maxima: ${(offApexRate * 100).toFixed(1)}% off (want <15%)`,
    );
  }

  // Onset markers reflect the real (possibly still-elevated) signal value, not
  // a hardcoded 0, which would break the graph's onset-connector line for
  // overlapping SCRs. _detectPeaksFromCurve() scans the reconstructed
  // phasicClean curve directly (on.phasic, after the deconvolution pipeline
  // runs), so onsetValue should match THAT curve at onsetIndex — the same curve
  // index/time/value all come from — not the pre-deconvolution original
  // (_phasicOrig).
  {
    const cleanVals = on.phasic.map((d) => d.val);
    let mismatches = 0;
    for (const p of on.peaks) {
      const expected = cleanVals[p.onsetIndex] || 0;
      if (Math.abs(p.onsetValue - expected) > 1e-9) mismatches++;
    }
    assertEq(
      mismatches,
      0,
      'onsetValue matches the reconstructed curve value at onsetIndex (not hardcoded 0)',
    );
  }

  // Agreement-rate check: for peaks the non-deconvolution shape-based detector
  // finds with no nearby ambiguity (>=3s from its own next-nearest peak),
  // deconvolution should find a matching peak nearby most of the time.
  //
  // Some misses are expected: a small peak barely above the threshold, 2-5s
  // from a much larger one, can be counted as part of the larger peak's decay
  // tail (the kernel is 10s long — see GSR_CONST.SCRF.kernelSec's doc comment).
  // That is what modelling overlapping responses should do. Swallowing
  // genuinely large second peaks is not: merging neighbours that eagerly drops
  // agreement to ~62% on this track.
  {
    const offTimes = off.peaks.map((p) => p.time).sort((a, b) => a - b);
    const isolated = off.peaks.filter((p) => {
      const idx = offTimes.indexOf(p.time);
      const gapPrev = idx > 0 ? p.time - offTimes[idx - 1] : Infinity;
      const gapNext =
        idx < offTimes.length - 1 ? offTimes[idx + 1] - p.time : Infinity;
      return Math.min(gapPrev, gapNext) >= 3.0;
    });
    let matched = 0;
    for (const p of isolated) {
      let bestDist = Infinity;
      for (const q of on.peaks)
        bestDist = Math.min(bestDist, Math.abs(q.time - p.time));
      if (bestDist <= 1.5) matched++;
    }
    const rate = isolated.length > 0 ? matched / isolated.length : 1;
    console.log(
      `  Agreement on isolated (unambiguous) peaks: ${matched}/${isolated.length} (${(rate * 100).toFixed(1)}%)`,
    );
    assert(
      isolated.length >= 20,
      `Enough isolated peaks on ${walk} to make the agreement check meaningful (${isolated.length})`,
    );
    // Measured: 79% on walk 053, 90% on the demo walk. The 70% floor leaves room
    // for legitimate tuning shifts, while merging neighbours too eagerly (~62%)
    // still fails.
    assert(
      rate >= 0.7,
      `Deconvolution agrees with the default detector on >=70% of unambiguous isolated peaks (got ${(rate * 100).toFixed(1)}%)`,
    );
  }

  // Memorable-event ("hotspot") selection on real track data — biggest SCRs,
  // spatially spread. Amplitude-ranked, count target = top 2% of active peaks,
  // and no two hotspots closer than MEMORABLE_EVENTS.MIN_SEPARATION_M.
  {
    const badField = on.peaks.some(
      (p) =>
        p.salienceScore === undefined ||
        !isFinite(p.salienceScore) ||
        p.salienceScore < 0 ||
        p.salienceScore > 1,
    );
    assertEq(
      badField,
      false,
      `Every peak on ${walk} has a valid salienceScore in [0,1]`,
    );
    assert(
      on.memorableEvents.length > 0,
      `${walk} (a busy, eventful real recording) has at least one memorable event`,
    );
    const targetCount = Math.max(1, Math.round(on.peaks.length * 0.02));
    // Spacing can push the count below the percentile target, never above it.
    assert(
      on.memorableEvents.length <= targetCount,
      `memorableEvents is at most the top 2% of peaks (target ${targetCount}, got ${on.memorableEvents.length})`,
    );
    const allValid = on.memorableEvents.every(
      (p) => on.peaks.includes(p) && !p.excluded,
    );
    assert(
      allValid,
      'Every memorableEvents entry is a real, non-excluded peak',
    );
    let sortedDescending = true;
    for (let i = 1; i < on.memorableEvents.length; i++) {
      if (
        on.memorableEvents[i].amplitude >
        on.memorableEvents[i - 1].amplitude + 1e-9
      ) {
        sortedDescending = false;
        break;
      }
    }
    assert(
      sortedDescending,
      'memorableEvents is sorted by descending amplitude',
    );
    // Spatial spacing: every pair of hotspots with coordinates is at least
    // MIN_SEPARATION_M apart.
    const minSep = global.GSR_CONST.MEMORABLE_EVENTS.MIN_SEPARATION_M;
    const coords = on.memorableEvents
      .map((p) => on.getCoordinates(p.index))
      .filter(Boolean);
    let minPair = Infinity;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        minPair = Math.min(
          minPair,
          GeoUtils.haversineMeters(
            coords[i].lat,
            coords[i].lon,
            coords[j].lat,
            coords[j].lon,
          ),
        );
      }
    }
    assert(
      coords.length < 2 || minPair >= minSep - 1e-6,
      `no two hotspots closer than ${minSep} m (closest pair ${isFinite(minPair) ? minPair.toFixed(1) : 'n/a'} m)`,
    );
    console.log(
      `  Memorable events: ${on.memorableEvents.length}/${on.peaks.length}, closest pair ${isFinite(minPair) ? `${minPair.toFixed(0)}m` : 'n/a'}`,
    );
  }

  // Toggle-sequence state leakage guard, specifically on real track data.
  {
    const toggler = new GSRAnalyzer();
    toggler.parseCSV(csvText);
    const paramsOff = {
      ...global.GSR_CONST.GSR_DEFAULT,
      tonicMethod: 'percentile',
      tonicWindow: 15,
      peakThreshold: 0.02,
      minPeakQuality: 0.0,
      shapeMinSnr: 0,
      useDeconvolution: false,
    };
    const paramsOn = { ...paramsOff, useDeconvolution: true };
    toggler.analyze(paramsOff);
    toggler.analyze(paramsOn);
    toggler.analyze(paramsOff);
    assertEq(
      toggler.phasicDriver.length,
      0,
      'Toggling back off clears phasicDriver on real track data',
    );
    assertEq(
      toggler.phasicClean.length,
      0,
      'Toggling back off clears phasicClean on real track data',
    );
    assertEq(
      toggler._phasicOrig,
      null,
      'Toggling back off clears _phasicOrig on real track data',
    );
    assertEq(
      toggler.peaks.length,
      off.peaks.length,
      'Toggling back off reproduces the exact non-deconvolution peak count',
    );
  }

  console.log(`\n${'='.repeat(60)}`);
  console.log(
    `${walk} deconvolution regression suite: ${passed} passed, ${failed} failed`,
  );
  console.log(`${'='.repeat(60)}`);
  assertTally(passed, failed);
}

test('deconvolution on the demo walk (in git, so this runs everywhere)', () =>
  checkWalk('the demo walk', readDemoWalk()));

test(
  'deconvolution on walk 053',
  { skip: skipUnlessTrack('biomap_053.csv') },
  () => checkWalk('walk 053', readLocalTrack('biomap_053.csv')),
);
