// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Orchestrates the global SCR deconvolution pipelines (Matching Pursuit,
 * SparsEDA, and cvxEDA) for GSRAnalyzer.
 */
import { GSR_CONST } from '../core/constants.mjs';
import { CvxedaCache } from './cvxeda_cache.mjs';
import { SCRDeconvolution } from './deconvolution.mjs';
import { GsrFilter } from './gsr_filter.mjs';

/** @import { GSRAnalyzer } from './analyzer.mjs' */

export const AnalyzerDeconv = {
  /**
   * SCR Deconvolution Pipeline (Benedek & Kaernbach, 2010).
   *
   * Runs ONE global nonnegative deconvolution over the entire phasic trace
   * (not a per-peak local window) against a canonical bi-exponential SCRF
   * kernel, recovering a sparse "driver" signal whose impulses each
   * correspond to one SCR — superposed/overlapping responses that a
   * trough-to-peak detector undercounts become separable because each
   * impulse only has to explain the residual left after every other impulse
   * already placed has been subtracted out.
   *
   * A single global pass (rather than deconvolving a window around each
   * already-detected peak) is what the published method does, and it avoids
   * double-counting: overlapping per-peak windows can each explain the same
   * physical SCR. One pass plus one global minimum-gap sweep over the driver
   * rules that out, matching the ~0.5 s minimum-separation constraint from the
   * sparse-EDA-deconvolution literature.
   *
   * Known limitation of the base method (Benedek & Kaernbach 2010 note it):
   * nonnegative/matching-pursuit deconvolution can explain residual noise as a
   * spurious small-amplitude SCR. Mitigated here by (a) the same amplitude
   * threshold as the non-deconvolution path and (b) requiring each impulse to
   * match a genuine local rise in the original phasic signal, not just a
   * driver-domain artefact — not eliminated the way a regularised convex
   * solver (e.g. cvxEDA) would.
   *
   * Amplitude accuracy: MP's per-atom amplitude is exact for isolated SCRs but
   * overestimates energy where adjacent kernel copies overlap, since each new
   * atom's residual is contaminated by prior atoms' tails. The rescaling step
   * below corrects it: all impulse amplitudes are multiplied by one factor
   * that runs from 1 (every impulse isolated) towards
   * sum(phasicVals)/sum(cleanVals) as impulses crowd together, so aggregate
   * energy — and therefore phasicAUC, arousalIndex and exported amplitudes —
   * is at the right scale. The factor is uniform, so per-peak ordering is
   * preserved.
   *
   * @param {GSRAnalyzer} analyzer - The analyser whose state this run updates.
   * @param {Array<number>} phasicVals - Tonic-subtracted phasic values (>= 0).
   * @param {GSRParams} params - Analysis parameters (peakThreshold, minPeakQuality, shapeMinSnr).
   */
  runDeconvolutionPipeline(analyzer, phasicVals, params) {
    const n = phasicVals.length;
    analyzer.phasicDriver = [];
    analyzer.phasicClean = [];
    analyzer.phasicDriverPeaks = [];
    analyzer.sparsedaStats = null;
    analyzer.responseDynamics = [];
    analyzer._wasDeconv = true;
    if (n === 0) {
      analyzer.peaks = [];
      return;
    }

    const { oldLabels, oldExcluded } = analyzer._preserveLabelsAndExclusions();

    const scf = GSR_CONST.SCRF;
    const times = analyzer.phasic.map((d) => d.time);
    const phasicArr = new Float64Array(phasicVals);

    // Opt-in cvxEDA convex optimization algorithm (Greco et al., 2016)
    const algorithm = params.deconvAlgorithm || scf.deconvAlgorithm;
    if (algorithm === 'cvxeda') {
      analyzer._driverAlgorithm = 'cvxeda';
      // cvxEDA models tonic and phasic jointly, so it is fed the full filtered
      // skin-conductance signal (tonic still present), NOT the EMA
      // tonic-subtracted phasic the matching-pursuit path uses. Its B-spline
      // tonic estimate then replaces analyzer.tonic for the rest of this run
      // (the pooled buffer is left pristine; the prefix-cache restore in
      // analyze() swaps the EMA tonic back on the next non-cvxEDA call).
      const scVals = new Float64Array(n);
      for (let i = 0; i < n; i++) scVals[i] = analyzer.filtered[i].val;

      // Every cvxEDA knob comes from the CVXEDA config block — there are no
      // per-recording sliders for these (as with SCRF's deconvolution
      // constants). Bateman taus default to the reference tau0=2.0 / tau1=0.7,
      // not SCRF's fixed-kernel pair. Resolved to local consts (not inlined
      // below) so the kernel built for apex-resolution further down uses the
      // exact same taus the solve itself used.
      const cvxCfg = GSR_CONST.CVXEDA;
      const { tauSlow, tauFast } = cvxCfg;
      const res = CvxedaCache.decompose(scVals, analyzer.sampleRate, {
        tauSlow,
        tauFast,
        alpha: cvxCfg.alpha,
        gamma: cvxCfg.gamma,
        maxIter: cvxCfg.maxIter,
      });
      const cleanVals = res.phasic;

      // Joint tonic estimate → analyzer.tonic (fresh array; pool stays pristine).
      analyzer._tonicOrig = analyzer.tonic;
      const tonicClean = new Array(n);
      let toMn = Infinity,
        toMx = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = res.tonic[i];
        tonicClean[i] = { time: times[i], val: v };
        if (v < toMn) toMn = v;
        if (v > toMx) toMx = v;
      }
      analyzer.tonic = tonicClean;
      analyzer._seriesRange.tonic = { min: toMn, max: toMx };
      analyzer.tonicZ = GsrFilter.standardizeSignal(
        analyzer.tonic,
        null,
        analyzer.gsrConnectedMask,
      );

      analyzer.phasicDriver = new Array(n);
      for (let i = 0; i < n; i++) {
        analyzer.phasicDriver[i] = { time: times[i], val: res.driver[i] };
      }
      analyzer.phasicDriverPeaks = [];
      // cvx-prefixed overrides let this driver-domain candidate scan be tuned
      // independently of the matching-pursuit path below, which shares the
      // same scf.impulseThreshold/minImpulseGapSec keys for its own (differently-
      // scaled) driver — unset, these fall back to the exact prior behaviour.
      const thresh = scf.cvxImpulseThreshold ?? scf.impulseThreshold;
      const minGap = Math.max(
        1,
        Math.round(
          (scf.cvxMinImpulseGapSec ?? scf.minImpulseGapSec) *
            analyzer.sampleRate,
        ),
      );
      let lastPIdx = -minGap;
      for (let i = 1; i < n - 1; i++) {
        if (
          res.driver[i] >= thresh &&
          res.driver[i] >= res.driver[i - 1] &&
          res.driver[i] >= res.driver[i + 1]
        ) {
          if (i - lastPIdx >= minGap) {
            analyzer.phasicDriverPeaks.push({
              index: i,
              time: times[i],
              amplitude: res.driver[i],
            });
            lastPIdx = i;
          }
        }
      }

      // Candidate apex positions for discrete peak detection come from the
      // sparse DRIVER (p = A·q), not a blind scan of the smooth reconstructed
      // curve (r = M·q) below — mirrors Ledalab's CDA approach (Benedek &
      // Kaernbach 2010a) of detecting SCRs in the deconvolved driver itself.
      // cvxEDA's L1 penalty drives sparsity via an optimisation constraint,
      // not a hard threshold, so small residual driver values between real
      // events still convolve through the Bateman kernel into faint ripple on
      // the reconstructed curve; a local-maximum scan of that curve (as the
      // matching-pursuit path below uses, fine there because MP's atoms are
      // cleanly separated) mistakes some of that ripple for extra events.
      // Scanning the driver's own local maxima first skips the ripple by
      // construction (see docs/eda_decomposition_analysis.md §3.E for the
      // measured effect: precision 69.4%→94.7%+ when NeuroKit2's independent
      // cvxEDA port is driven by an absolute-threshold driver-style picker
      // instead of the smoothed-curve default).
      //
      // A driver sample is each event's ARMA-model onset-ish position, not
      // its apex (same as the matching-pursuit driver below) — the true
      // apex sits roughly one kernel-peak-offset later in the reconstructed
      // curve, found by resolveApex()'s own search-window logic just below,
      // reused here rather than duplicated.
      const cvxKernel = SCRDeconvolution.buildSCRFKernel(
        analyzer.sampleRate,
        tauSlow,
        tauFast,
        scf.kernelSec || 5.0,
      );
      const cvxKPeakIdx = analyzer._kernelPeakOffset(cvxKernel);
      const cvxApexSearchHalfWin = Math.max(
        1,
        Math.round((scf.cvxApexSearchHalfWinSec ?? 0.5) * analyzer.sampleRate),
      );
      const cvxCandidateIndices = analyzer.phasicDriverPeaks.map(
        ({ index }) => {
          const predicted = Math.min(n - 1, index + cvxKPeakIdx);
          const lo = Math.max(0, index, predicted - cvxApexSearchHalfWin);
          const hi = Math.min(n - 1, predicted + cvxApexSearchHalfWin);
          let bestIdx = Math.max(index, predicted),
            bestVal = cleanVals[bestIdx] || 0;
          for (let j = lo; j <= hi; j++) {
            if (cleanVals[j] > bestVal) {
              bestVal = cleanVals[j];
              bestIdx = j;
            }
          }
          return bestIdx;
        },
      );

      // cvxEDA solves the convex problem to a residual tolerance; a run that
      // hits its iteration cap first is flagged the same way a truncated
      // matching-pursuit run is (drives the same "results may be undercounted"
      // UI warning).
      analyzer.phasicDeconvTruncated = !res.converged;
      analyzer.phasicClean = new Array(n);
      for (let i = 0; i < n; i++) {
        analyzer.phasicClean[i] = { time: times[i], val: cleanVals[i] };
      }
      analyzer._phasicOrig = analyzer.phasic;
      analyzer.phasic = analyzer.phasicClean;
      analyzer.phasicZ = GsrFilter.standardizeSignal(
        analyzer.phasic,
        analyzer._seriesPool?.phasicZ,
        analyzer.gsrConnectedMask,
      );
      analyzer.phasicStd = GsrFilter.maskedStats(
        cleanVals,
        analyzer.gsrConnectedMask,
      ).std;
      let phMn = Infinity,
        phMx = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = cleanVals[i];
        if (v < phMn) phMn = v;
        if (v > phMx) phMx = v;
      }
      analyzer._seriesRange.phasic = { min: phMn, max: phMx };
      analyzer.peaks = analyzer._detectPeaksFromCurve(
        cleanVals,
        times,
        params,
        oldLabels,
        oldExcluded,
        cvxCandidateIndices,
      );
      analyzer._assignLabelsToPeaks(analyzer.peaks);
      analyzer._assignExclusionsToPeaks();
      return;
    }

    analyzer._driverAlgorithm =
      algorithm === 'sparseda' ? 'sparseda' : 'matching_pursuit';
    // Both SparsEDA and Matching Pursuit operate on the tonic-subtracted phasic
    // signal (phasicArr), leaving analyzer.tonic as the smooth, physiological lower-envelope
    // baseline (with floor repositioning) computed by GsrFilter.decomposeTonicPhasic.
    // This avoids SparsEDA's unconstrained sliding-window polynomial baseline, which on
    // real continuous data suffers from boundary drift and rides above signal troughs.
    const deconvInput = phasicArr;
    const deconvOpts =
      algorithm === 'sparseda'
        ? {
            maxIter: scf.sparsedaKmax ?? 120,
            epsilon: analyzer._sparsedaEpsilon(scf),
            dminSec: scf.sparsedaDminSec ?? 0.25,
            rho: scf.sparsedaRho ?? 0.0,
            // Input is the tonic-subtracted phasic (floor 0), not raw SC.
            zeroBaseline: true,
            algorithm: algorithm,
          }
        : {
            tauSlow: scf.tauSlow,
            tauFast: scf.tauFast,
            kernelSec: scf.kernelSec,
            maxIter: scf.maxIter,
            lr: scf.lr,
            convTol: scf.convTol,
            minImpulseGapSec: scf.minImpulseGapSec,
            algorithm: algorithm,
          };
    // The solve depends only on the phasic input and the solver options, not
    // on any peak-detection slider (threshold, SNR, quality, hotspots), so
    // reuse it while those are all that changed. phasicVals is the prefix
    // cache's array, so its identity changes exactly when filtering or
    // decomposition does. Nothing below mutates `result` (every downstream
    // array or impulse object is a fresh copy).
    const solveKey = `${analyzer.sampleRate}|${JSON.stringify(deconvOpts)}`;
    const sc = analyzer._deconvSolveCache;
    const result =
      sc && sc.input === phasicVals && sc.key === solveKey
        ? sc.result
        : SCRDeconvolution.deconvolve(
            deconvInput,
            analyzer.sampleRate,
            deconvOpts,
          );
    analyzer._deconvSolveCache = { input: phasicVals, key: solveKey, result };

    // Diagnostic: whether the selected deconvolution path converged before
    // exhausting its iteration budget. A truncated run means real SCRs may
    // have been left unmodelled with no visible sign in the results — check
    // this if peak counts look low for a long/busy recording.
    analyzer.phasicDeconvTruncated = !result.converged;

    analyzer.phasicDriver = new Array(n);
    for (let i = 0; i < n; i++) {
      analyzer.phasicDriver[i] = { time: times[i], val: result.driver[i] };
    }
    let reconstructionImpulses;
    let cleanValsRaw;
    if (algorithm === 'sparseda') {
      const impulseLogMap = new Map();
      if (Array.isArray(result.impulseLog)) {
        for (const logEntry of result.impulseLog) {
          impulseLogMap.set(
            logEntry.trueIndex ?? logEntry.clampedIndex,
            logEntry,
          );
        }
      }
      analyzer.phasicDriverPeaks = [];
      for (let i = 0; i < n; i++) {
        if (result.driver[i] > 0) {
          const meta = impulseLogMap.get(i);
          analyzer.phasicDriverPeaks.push({
            index: i,
            time: times[i],
            amplitude: result.driver[i],
            height: meta ? meta.height : result.driver[i],
            onsetSec: meta ? meta.onsetSec : i / analyzer.sampleRate,
            bandAmps: meta ? meta.bandAmps : null,
            bandIdx: meta ? meta.bandIdx : 2,
            durationScale: meta ? meta.durationScale : 1.0,
            scaleFactor: meta ? meta.scaleFactor : 1.0,
            speedLabel: meta ? meta.speedLabel : 'Typical',
          });
        }
      }
      analyzer._sparsedaKinetics = result.bandKernels
        ? {
            bandKernels: result.bandKernels,
            workRate: result.workRate,
            signal: deconvInput,
          }
        : null;
      reconstructionImpulses = analyzer.phasicDriverPeaks.map(
        ({ index, amplitude }) => ({ index, amplitude }),
      );
      cleanValsRaw =
        result.clean && result.clean.length === n
          ? new Float64Array(result.clean)
          : SCRDeconvolution.reconstructPhasic(
              reconstructionImpulses,
              n,
              result.kernel,
            );
    } else {
      // Global impulse detection: minImpulseGapSec is enforced exactly once,
      // across the whole track, so no two accepted impulses can be closer than
      // that regardless of how many original peaks would once have generated
      // overlapping local windows around them.
      const rawImpulses = SCRDeconvolution.detectImpulses(
        result.driver,
        analyzer.sampleRate,
        scf.impulseThreshold,
        scf.minImpulseGapSec,
      );

      const kPeakIdx = analyzer._kernelPeakOffset(result.kernel);

      // Map each clamped driver-array position back to the individual
      // matching-pursuit atom(s) that were combined into it — usually exactly
      // one, but multiple whenever two+ atoms independently clamp to the same
      // position, which in practice only happens right at the recording
      // boundary (see deconvolve()'s clampedImpIdx comment). rawImpulses
      // below (from detectImpulses(), which only sees the already-collapsed
      // `driver` array) only knows the CLAMPED position; resolving/
      // reconstructing a boundary impulse from that clamped position instead
      // of its true (possibly negative) one reproduces a mistimed, reshaped
      // bump — verified empirically (see deconvolve()'s impulseLog doc
      // comment: true apex at sample 4 reconstructed at sample ~kPeakIdx=12).
      const logByClampedIndex = new Map();
      for (const entry of result.impulseLog) {
        if (!logByClampedIndex.has(entry.clampedIndex))
          logByClampedIndex.set(entry.clampedIndex, []);
        logByClampedIndex.get(entry.clampedIndex).push(entry);
      }
      // For the apex-prediction sanity check below, use the single largest
      // contributor's true position when multiple atoms share a clamped slot
      // — a coarse "is there really a rise near here" gate doesn't need every
      // contributor, just the dominant one's true position.
      const dominantTrueIndex = (clampedIndex) => {
        const entries = logByClampedIndex.get(clampedIndex);
        if (!entries || entries.length === 0) return clampedIndex; // shouldn't happen; safe fallback
        let best = entries[0];
        for (const e of entries) if (e.amplitude > best.amplitude) best = e;
        return best.trueIndex;
      };

      // imp.index from detectImpulses() is the driver-domain ONSET position, not
      // the SCR's apex: deconvolve() places each impulse at maxIdx - kPeakIdx so
      // that convolving it with the kernel puts the bump's own peak back at
      // maxIdx, i.e. the true apex is imp.index + kPeakIdx.
      //
      // Resolve the true apex by searching the *original* phasic signal near the
      // kernel-predicted position — the canonical kernel is only an approximation
      // of any real SCR, so the actual maximum can sit a little either side of
      // kPeakIdx samples after onset. The ±0.5 s window is deliberate; ±0.75 s
      // was tried and slightly hurt both apex accuracy and raw-detector
      // agreement (it snaps onto neighbouring peaks). resolveApex() here only
      // gates which raw impulses feed the reconstruction; the final peak
      // positions come from _detectPeaksFromCurve() scanning the reconstructed
      // curve.
      const apexSearchHalfWin = Math.max(
        1,
        Math.round(0.5 * analyzer.sampleRate),
      );
      const resolveApex = (onsetIdx) => {
        const predicted = Math.min(n - 1, onsetIdx + kPeakIdx);
        // Clamp the search window's lower bound to onsetIdx itself, not just
        // predicted-halfWin: near the end of a recording, `predicted` gets
        // clamped down to n-1, which can pull predicted-halfWin below onsetIdx
        // — without this, the search could return an apex earlier than its own
        // onset, which is physically nonsensical and breaks anything iterating
        // the [onsetIndex, index] range (e.g. the graph's shaded-region draw).
        const lo = Math.max(0, onsetIdx, predicted - apexSearchHalfWin);
        const hi = Math.min(n - 1, predicted + apexSearchHalfWin);
        let bestIdx = Math.max(onsetIdx, predicted),
          bestVal = phasicVals[bestIdx] || 0;
        for (let i = lo; i <= hi; i++) {
          if (phasicVals[i] > bestVal) {
            bestVal = phasicVals[i];
            bestIdx = i;
          }
        }
        return { apexIdx: bestIdx, apexVal: bestVal };
      };

      // Gate which raw impulses feed the reconstruction: the same amplitude
      // threshold (peakThreshold), plus a check that each impulse matches a
      // genuine local rise in the *original* signal at its resolved apex, not
      // just a driver-domain artefact (mitigates noise-detected-as-SCR). This is
      // the only pre-reconstruction filter — SNR and quality judge individual
      // reported events, not whether a piece of signal is real, so they run
      // later against the peaks built from the reconstructed curve, matching the
      // raw detectors' order (amplitude gates candidacy; SNR/quality filter
      // the finished peak objects). resolveApex() is predicted from the TRUE
      // (possibly negative) onset via dominantTrueIndex(), not imp.index's
      // clamped position — a boundary impulse's clamp shift (up to kPeakIdx
      // samples) would otherwise push the real apex outside the search window.
      const threshold = params.peakThreshold;
      const minApexVal = scf.minApexVal ?? 0.001;
      const impulses = rawImpulses
        .map((imp) => ({ imp, ...resolveApex(dominantTrueIndex(imp.index)) }))
        .filter(
          ({ imp, apexVal }) =>
            imp.amplitude >= threshold && apexVal >= minApexVal,
        );
      analyzer.phasicDriverPeaks = impulses.map(({ imp }) => imp);

      // Reconstruct the clean, superposition-resolved phasic signal from every
      // impulse that passed the gate above, at each atom's TRUE (possibly
      // negative) onset position — reconstructPhasic() treats impulse "index"
      // as the ONSET position (the kernel is convolved starting there), not
      // the apex, and needs the true position to correctly reproduce only the
      // visible tail of a kernel whose modelled onset predates t=0 (see that
      // function's doc comment). Falls back to the clamped position/amplitude
      // if a gated impulse's clamped index has no logged entry (shouldn't
      // happen — every driver-array impulse originates from an impulseLog
      // entry — but degrades safely rather than dropping the impulse).
      reconstructionImpulses = [];
      for (const { imp } of impulses) {
        const entries = logByClampedIndex.get(imp.index);
        if (entries && entries.length > 0) {
          for (const e of entries)
            reconstructionImpulses.push({
              index: e.trueIndex,
              amplitude: e.amplitude,
            });
        } else {
          reconstructionImpulses.push({
            index: imp.index,
            amplitude: imp.amplitude,
          });
        }
      }
      // Always rebuild from the GATED set. deconvolve() also returns its own
      // `clean`, but that is every matching-pursuit atom, including the ones
      // the gate above just rejected — using it would make the gate a no-op
      // and break the rescaling invariant below.
      cleanValsRaw = SCRDeconvolution.reconstructPhasic(
        reconstructionImpulses,
        n,
        result.kernel,
      );
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // CRITICAL: the rescaling below must operate on the EXACT SAME impulse set
    // that cleanValsRaw was reconstructed from.  If any filtering, merging, or
    // amplitude adjustment is inserted between reconstructPhasic() here and the
    // rescaling block below, the scale factor will be calibrated against a
    // different signal than the one it's applied to — silently corrupting all
    // downstream amplitudes, phasicAUC, arousalIndex, and CSV exports.
    //
    // The three arrays rescaled below (reconstructionImpulses, phasicDriverPeaks,
    // phasicDriver) are all derived from the SAME gated impulse set (the
    // `impulses` variable above), keeping the per-atom log entries, the summed
    // driver-domain peaks, and the driver display array mutually consistent.
    // ═══════════════════════════════════════════════════════════════════════════

    // Post-hoc amplitude rescaling — corrects MP overestimation from GENUINE
    // atom crowding (many accepted impulses packed close enough that their
    // kernel footprints compete for the same residual, biasing the greedy
    // per-atom fit), not a blanket correction applied everywhere regardless
    // of whether that crowding exists.
    //
    // Ground-truth testing (visualiser/tests/manual/neurokit_compare/
    // check_ground_truth.js, 2026-09-11) found the OLD unconditional version
    // of this correction — scale = sum(phasicVals) / sum(cleanValsRaw),
    // applied uniformly regardless of track density — shrank amplitude by
    // ~30-35% even on isolated, well-separated synthetic SCRs where a direct
    // per-atom check (comparing each accepted impulse's pre-rescale amplitude
    // against the known true amplitude) showed the raw matching-pursuit fit
    // was already accurate to within 1-2%. The old correction wasn't reacting
    // to overlap at all: sum(cleanValsRaw) is a plain sum over a purely
    // additive reconstruction, which is invariant to how much its components
    // overlap in time (summation is linear) — so the old ratio was actually
    // measuring a CONSTANT mismatch between the fixed SCRF kernel's own
    // area-to-peak ratio and whatever true-signal area-to-peak ratio the
    // track happens to have, unrelated to crowding, and it fired just as hard
    // on isolated single SCRs as on genuinely dense ones.
    //
    // Fix: weight the raw ratio by how densely accepted impulses are actually
    // packed on THIS track (atomDensity below, 0 = every impulse isolated by
    // more than one kernel length, 1 = impulses packed back-to-back), so an
    // isolated-SCR track is left at its own accurate per-atom fit
    // (rescaleAmplitudes -> 1.0) while a genuinely busy/overlapping track
    // keeps most of the original correction (rescaleAmplitudes -> raw ratio),
    // matching what real BioMapping recordings need (checked against
    // biomap_019/027/053/059: atom density 0.68-0.85, so real tracks keep
    // ~70-80% of the original correction) without over-punishing the common
    // case of well-separated genuine responses.
    //
    // Guard: if cleanValsRaw sums to zero (no impulses passed the gate, e.g.
    // a recording with no detectable SCRs), skip the rescaling to avoid ÷0.
    const shouldRescale = result.applyRescale !== false;
    let rescaleAmplitudes = 1.0;
    if (shouldRescale) {
      let sumClean = 0,
        sumPhasic = 0;
      for (let i = 0; i < n; i++) {
        sumClean += cleanValsRaw[i];
        sumPhasic += phasicVals[i];
      }
      if (sumClean > 0) {
        const rawRescale = sumPhasic / sumClean;
        const kernelSamples = scf.kernelSec * analyzer.sampleRate;
        const sortedIdx = reconstructionImpulses
          .map((imp) => imp.index)
          .sort((a, b) => a - b);
        let overlapWeight = 0;
        for (let k = 1; k < sortedIdx.length; k++) {
          const gap = sortedIdx[k] - sortedIdx[k - 1];
          if (gap < kernelSamples) overlapWeight += 1 - gap / kernelSamples;
        }
        const atomDensity =
          sortedIdx.length > 1 ? overlapWeight / (sortedIdx.length - 1) : 0;
        rescaleAmplitudes = 1.0 + atomDensity * (rawRescale - 1.0);
      }
    }
    // Apply the scale to every impulse so cleanVals, phasicDriver values, and
    // the impulse amplitudes stored on phasicDriverPeaks are all consistent.
    let cleanVals;
    if (Math.abs(rescaleAmplitudes - 1.0) < 1e-9) {
      // No inflation detected (isolated SCRs or empty reconstruction) — skip
      // the second reconstruction pass to save time.
      cleanVals = cleanValsRaw;
    } else {
      for (const imp of reconstructionImpulses)
        imp.amplitude *= rescaleAmplitudes;
      for (const imp of analyzer.phasicDriverPeaks)
        imp.amplitude *= rescaleAmplitudes;
      // Rescale the driver array in-place so phasicDriver display is consistent.
      for (let i = 0; i < n; i++)
        analyzer.phasicDriver[i].val *= rescaleAmplitudes;
      cleanVals = new Float64Array(n);
      for (let i = 0; i < n; i++)
        cleanVals[i] = cleanValsRaw[i] * rescaleAmplitudes;
    }
    analyzer.phasicClean = new Array(n);
    for (let i = 0; i < n; i++) {
      analyzer.phasicClean[i] = { time: times[i], val: cleanVals[i] };
    }
    analyzer._phasicOrig = analyzer.phasic;
    analyzer.phasic = analyzer.phasicClean;
    analyzer.phasicZ = GsrFilter.standardizeSignal(
      analyzer.phasic,
      analyzer._seriesPool?.phasicZ,
      analyzer.gsrConnectedMask,
    );
    analyzer.phasicStd = GsrFilter.maskedStats(
      cleanVals,
      analyzer.gsrConnectedMask,
    ).std;
    // analyzer.phasic is now the reconstructed curve, not the pooled pristine one
    // _fillSeries() ranged in analyze() — refresh its cached Y-range so
    // _buildDisplayCache() (and the plot's global-range fast path) match what
    // deconvolution mode actually draws.
    let phMn = Infinity,
      phMx = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = cleanVals[i];
      if (v < phMn) phMn = v;
      if (v > phMx) phMx = v;
    }
    analyzer._seriesRange.phasic = { min: phMn, max: phMx };

    // Build the final, displayed peak list by scanning the reconstructed
    // curve directly (both matching pursuit and SparsEDA). SparsEDA used to
    // map each driver atom to one apex via a kernel-offset window, copied
    // from the cvxEDA branch — but there the indirection filters L1 ripple,
    // whereas this curve is literally a sum of non-negative atoms, so every
    // local maximum on it is atom-supported already. Where responses overlap,
    // several atoms' windows landed on the same neighbour and a visible peak
    // between them got no candidate at all. Ground truth: the direct scan
    // recovers +2-3% of responses at unchanged precision.
    analyzer.peaks = analyzer._detectPeaksFromCurve(
      cleanVals,
      times,
      params,
      oldLabels,
      oldExcluded,
      null,
    );
    analyzer._assignExclusionsToPeaks(); // before computeResponseDynamics(), which skips excluded peaks
    if (algorithm === 'sparseda') {
      analyzer._tagSparsedaPeaksAndStats();
      analyzer.responseDynamics = analyzer.computeResponseDynamics();
    }
    analyzer._assignLabelsToPeaks(analyzer.peaks);
  },
};
