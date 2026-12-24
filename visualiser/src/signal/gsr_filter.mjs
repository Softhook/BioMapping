/**
 * GSR/EDA Signal Filter Pipeline — standalone pure functions.
 * Kept apart from GSRAnalyzer (analyzer.mjs) so they can be tested
 * independently of the analysis engine.
 *
 * All functions operate on plain Float64Array-compatible arrays.
 */

import { StatsMath } from './stats_math.mjs';

export const GsrFilter = {
  /**
   * Create a sliding sorted window optionally pre-seeded with `initial`.
   * Returns `{ window, insert, remove }` where `insert`/`remove` keep the
   * window sorted via binary search — O(log n + n) per op (splice dominates).
   *
   * @param {Array<number>|null} [initial] - Optional initial elements
   * @returns {{ window: Array<number>, insert: Function, remove: Function }}
   */
  createSortedWindow(initial = null) {
    const win = initial ? [...initial].sort((a, b) => a - b) : [];

    function lowerBound(val) {
      let lo = 0;
      let hi = win.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (win[mid] < val) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }

    function insert(val) {
      win.splice(lowerBound(val), 0, val);
    }

    function remove(val) {
      const idx = lowerBound(val);
      if (idx < win.length && win[idx] === val) win.splice(idx, 1);
    }

    return { window: win, insert, remove };
  },

  _makeSortedWindow(arr, half) {
    return this.createSortedWindow(
      arr.slice(0, Math.min(half, arr.length - 1) + 1),
    );
  },

  applyMedianFilter(arr, windowSize) {
    return this.applyPercentileFilter(arr, windowSize, 0.5);
  },

  /**
   * Hampel filter (Median Absolute Deviation outlier rejection).
   * Unlike a standard median filter which blunts genuine peak heights and
   * creates staircase/plateau artifacts, the Hampel filter evaluates whether
   * each sample deviates by more than nSigma * 1.4826 * MAD from the local median.
   * Only detected outlier samples are replaced with the local median; legitimate
   * samples (including sharp SCR peak tops) remain completely untouched.
   *
   * @param {Array<number>} arr         - Source data array
   * @param {number} windowSize         - Window length in samples
   * @param {number} [nSigma=3.0]       - Number of standard deviations threshold
   * @returns {Array<number>}
   */
  applyHampelFilter(arr, windowSize, nSigma = 3.0) {
    const n = arr.length;
    if (!windowSize || isNaN(windowSize) || windowSize <= 1 || n === 0)
      return [...arr];
    const half = Math.floor(windowSize / 2);
    const result = new Array(n);

    // Sliding sorted window for O(log W + W) median tracking
    const {
      window: sortedWindow,
      insert: insertSorted,
      remove: removeSorted,
    } = this._makeSortedWindow(arr, half);

    // Reusable array for computing local MAD
    const diffs = [];

    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const leftOut = i - 1 - half;
        if (leftOut >= 0) removeSorted(arr[leftOut]);
        const rightIn = i + half;
        if (rightIn < n) insertSorted(arr[rightIn]);
      }

      const wLen = sortedWindow.length;
      const med = sortedWindow[Math.floor(wLen * 0.5)];

      // Window bounds in original array
      const start = Math.max(0, i - half);
      const end = Math.min(n - 1, i + half);
      const curLen = end - start + 1;

      // Compute MAD: median(|arr[j] - med|)
      diffs.length = curLen;
      for (let j = 0; j < curLen; j++) {
        diffs[j] = Math.abs(arr[start + j] - med);
      }
      diffs.sort((a, b) => a - b);
      const mad = diffs[Math.floor(curLen * 0.5)];
      const scale = 1.4826 * mad;
      const threshold = Math.max(nSigma * scale, 1e-5);

      const xi = arr[i];
      if (Math.abs(xi - med) > threshold) {
        result[i] = med;
      } else {
        result[i] = xi;
      }
    }
    return result;
  },

  /**
   * Sliding window percentile filter — used for tonic baseline estimation.
   */
  applyPercentileFilter(arr, windowSize, percentile) {
    const n = arr.length;
    if (!windowSize || isNaN(windowSize) || windowSize <= 1 || n === 0)
      return [...arr];
    const result = new Array(n);
    const half = Math.floor(windowSize / 2);
    const {
      window: sortedWindow,
      insert: insertSorted,
      remove: removeSorted,
    } = this._makeSortedWindow(arr, half);

    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const leftOut = i - 1 - half;
        if (leftOut >= 0) removeSorted(arr[leftOut]);
        const rightIn = i + half;
        if (rightIn < n) insertSorted(arr[rightIn]);
      }
      const targetIdx = Math.floor(sortedWindow.length * percentile);
      result[i] = sortedWindow[targetIdx];
    }
    return result;
  },

  /**
   * Zero-phase triangular moving average spanning `windowSize` samples in
   * total: a centred box of (windowSize + 1) / 2 samples, run forward and
   * then over the reversed result. Each centred box pass is already
   * lag-free; the second pass turns the box into a triangle (smoother
   * roll-off). The box width is halved so the triangle's full span — not
   * each pass — equals `windowSize`; before, each pass used the full width
   * and a "5-sample" window actually spread over 9. Fractional widths are
   * supported (end samples weighted by the fraction); edges renormalise
   * over the samples that exist.
   */
  applyZeroPhaseMovingAverage(arr, windowSize) {
    if (!windowSize || isNaN(windowSize) || windowSize <= 1) return [...arr];
    const n = arr.length;
    if (n === 0) return [];
    const passWidth = (windowSize + 1) / 2;

    const singlePass = (data) => {
      const res = new Array(n);
      const r = (passWidth - 1) / 2;
      const m = Math.floor(r);
      const f = r - m;
      const oneMinusF = 1.0 - f;

      const getVal = (idx) => (idx >= 0 && idx < n ? data[idx] : 0.0);
      const getInd = (idx) => (idx >= 0 && idx < n ? 1.0 : 0.0);

      // Initial sum and count at i = 0
      let sum = 0.0;
      let count = 0.0;
      for (let j = -m; j <= m; j++) {
        if (j >= 0 && j < n) {
          sum += data[j];
          count += 1.0;
        }
      }

      const rightIdx = m + 1;
      if (rightIdx >= 0 && rightIdx < n) {
        sum += data[rightIdx] * f;
        count += f;
      }

      res[0] = count > 0 ? sum / count : data[0];

      // Slide window
      for (let i = 0; i < n - 1; i++) {
        sum +=
          oneMinusF * (getVal(i + m + 1) - getVal(i - m)) +
          f * (getVal(i + m + 2) - getVal(i - m - 1));

        count +=
          oneMinusF * (getInd(i + m + 1) - getInd(i - m)) +
          f * (getInd(i + m + 2) - getInd(i - m - 1));

        res[i + 1] = count > 0 ? sum / count : data[i + 1];
      }

      return res;
    };

    const forward = singlePass(arr);
    const backward = singlePass(forward.reverse());
    return backward.reverse();
  },

  /**
   * Zero-phase Butterworth low-pass — a bilinear-transform IIR design (RBJ
   * cookbook biquad cascade, run forward then time-reversed to cancel
   * phase), the same filter family NeuroKit2 (3Hz cutoff) and BioSPPy (5Hz)
   * use for their own EDA "cleaning" stage. `useGaitFilter` (see the caller
   * in analyzer.mjs) swaps this in for the plain box average, on by default:
   * unlike the box average's broad, gradual rolloff, an order-4
   * Butterworth's much steeper transition band suppresses the ~1.4-2.0Hz
   * walking-gait artefact (verified via a real-track GPS-speed correlation
   * test, see tests/manual/gait_isolation/check_gait_benefit_all_tracks.js)
   * while passing genuine SCR amplitude through nearly untouched
   * (ground-truth tested: ~1-3% amplitude error at 0.8Hz vs the box
   * filter's ~10-28%).
   *
   * The trade-off, and why this is still a toggle rather than an
   * unconditional replacement of the box filter: the same steep rolloff
   * that spares SCR amplitude also lets more general sensor noise through
   * near the cutoff than the box filter's broad attenuation does, which
   * costs precision on a recording with no walking to reject in the first
   * place (ground-truth tested on stationary-recording scenarios: 10-15x
   * more noise-driven false peaks than the box filter at the same nominal
   * cutoff — see
   * visualiser/tests/manual/neurokit_compare/check_filter_alternatives.js).
   * A short box pass after this filter only trims that noise cost slightly,
   * at the price of giving back the amplitude accuracy this filter exists
   * for, so it is not cascaded on automatically. Turn `useGaitFilter` off
   * for a seated/stationary recording.
   *
   * @param {ArrayLike<number> & Iterable<number>} arr - Source data array
   * @param {number} cutoffHz          - Low-pass cutoff frequency in Hz
   * @param {number} order             - Filter order, MUST be even (cascaded
   *                                      as order/2 second-order sections)
   * @param {number} sampleRate        - Sample rate in Hz
   * @returns {Array<number>}
   */
  applyZeroPhaseButterworth(arr, cutoffHz, order, sampleRate) {
    const n = arr.length;
    if (n === 0) return [];
    if (!cutoffHz || !sampleRate || n < 5) return [...arr];
    // At or above Nyquist there is nothing for a low-pass to remove, and the
    // biquad design below goes unstable (a 1 Hz gait filter on a 1.5 Hz file
    // turned the whole signal to NaN).
    if (cutoffHz >= sampleRate / 2) return [...arr];

    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const cosw0 = Math.cos(w0),
      sinw0 = Math.sin(w0);
    const sections = [];
    for (let k = 1; k <= order / 2; k++) {
      const Q = 1 / (2 * Math.cos(((2 * k - 1) * Math.PI) / (2 * order)));
      const alpha = sinw0 / (2 * Q);
      const a0 = 1 + alpha;
      sections.push({
        b0: (1 - cosw0) / 2 / a0,
        b1: (1 - cosw0) / a0,
        b2: (1 - cosw0) / 2 / a0,
        a1: (-2 * cosw0) / a0,
        a2: (1 - alpha) / a0,
      });
    }

    const runCascade = (x) => {
      let y = x;
      for (const { b0, b1, b2, a1, a2 } of sections) {
        const len = y.length;
        const out = new Array(len);
        let x1 = y[0],
          x2 = y[0],
          y1 = y[0],
          y2 = y[0];
        for (let i = 0; i < len; i++) {
          const xi = y[i];
          const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
          out[i] = yi;
          x2 = x1;
          x1 = xi;
          y2 = y1;
          y1 = yi;
        }
        y = out;
      }
      return y;
    };

    // Mirror-pad by ~3 cutoff-periods so the biquad cascade's start-up
    // transient settles before it reaches real data — scipy.signal.filtfilt's
    // default padding convention for the same reason.
    const pad = Math.min(
      n - 1,
      Math.max(1, Math.round((3 * sampleRate) / cutoffHz)),
    );
    const padded = new Array(n + 2 * pad);
    for (let i = 0; i < pad; i++)
      padded[i] = 2 * arr[0] - arr[Math.min(pad - i, n - 1)];
    for (let i = 0; i < n; i++) padded[pad + i] = arr[i];
    for (let i = 0; i < pad; i++)
      padded[pad + n + i] = 2 * arr[n - 1] - arr[Math.max(n - 2 - i, 0)];

    const forward = runCascade(padded);
    const backward = runCascade(forward.slice().reverse()).reverse();
    return backward.slice(pad, pad + n);
  },

  /**
   * Zero-phase 4th-order Linkwitz-Riley low-pass filter (LR4).
   *
   * Formed by cascading two identical 2nd-order Butterworth filters (each
   * Q = 1/sqrt(2) ≈ 0.7071) forward and backward (zero-phase filtfilt).
   *
   * Why LR4 instead of Butterworth order 4 for gait rejection:
   * A standard 4th-order Butterworth filter factors into two biquad stages with
   * Q1 = 0.5412 and Q2 = 1.3065. The high Q in section 2 causes underdamped
   * resonant peaking and transient ringing on noise spikes, which inflates
   * false-positive peak counts on quiet or clean recordings.
   *
   * Linkwitz-Riley 4 cascades two maximally-flat sections (Q = 0.7071 each)
   * — much less step overshoot and ringing than a single Butterworth-4.
   * (Butterworth-4's overall magnitude is still flat; its high-Q section
   * shows up as time-domain ringing, not a resonant peak in |H|.)
   *
   * Because each Butterworth-2 pass runs forward AND backward, the applied
   * magnitude is |H_BW2(f)|^4 = 1 / (1 + (f/fc)^4)^2: 0.25 amplitude (-12 dB)
   * AT cutoffHz, not the -6 dB of a single causal LR4, with a zero-phase
   * asymptotic roll-off of -48 dB/octave (-160 dB/decade). At the default
   * 1.0 Hz: ~0.89 amplitude at 0.5 Hz, ~0.04 (-27 dB) at 1.4 Hz, ~0.004
   * (-49 dB) at 2 Hz — enough to remove walking-gait (1.4-2.0 Hz) artefact
   * while keeping most SCR energy, which sits well below 0.5 Hz.
   *
   * @param {Array<number>} arr        - Source data array
   * @param {number} cutoffHz          - Low-pass cutoff frequency in Hz
   * @param {number} sampleRate        - Sample rate in Hz
   * @returns {Array<number>}
   */
  applyZeroPhaseLinkwitzRiley(arr, cutoffHz, sampleRate) {
    const pass1 = this.applyZeroPhaseButterworth(arr, cutoffHz, 2, sampleRate);
    return this.applyZeroPhaseButterworth(pass1, cutoffHz, 2, sampleRate);
  },

  /**
   * Zero-phase exponential moving average (forward + backward).
   * Alpha = 2 / (windowSize + 1) per EMA convention.
   *
   * Both passes are seeded from a robust (10th-percentile) estimate of the
   * baseline over ~one time constant of samples at the near end, not the bare
   * first/last sample. Seeding with arr[0] / arr[n-1] lets an opening or
   * closing SCR (or artifact) bias the result for ~1/alpha samples — tens of
   * seconds at tonic settings — whereas a low-percentile seed starts on the
   * between-SCR floor.
   */
  applyZeroPhaseEMA(arr, alpha) {
    const n = arr.length;
    if (n === 0) return [];

    const seedWin = Math.min(n, Math.max(1, Math.round(1 / alpha)));
    const seedFloor = (lo, hi) => {
      const s = arr.slice(lo, hi).sort((a, b) => a - b);
      return s[Math.floor(0.1 * (s.length - 1))];
    };

    const forward = new Array(n);
    forward[0] = seedFloor(0, seedWin);
    for (let i = 1; i < n; i++) {
      forward[i] = alpha * arr[i] + (1 - alpha) * forward[i - 1];
    }

    const backward = new Array(n);
    backward[n - 1] =
      alpha * forward[n - 1] + (1 - alpha) * seedFloor(n - seedWin, n);
    for (let i = n - 2; i >= 0; i--) {
      backward[i] = alpha * forward[i] + (1 - alpha) * backward[i + 1];
    }

    return backward;
  },

  /**
   * Mean and standard deviation of `values` over the rows `mask` marks 1
   * (all rows when mask is null) — e.g. only the rows with the cuffs on
   * (GSRAnalyzer.gsrConnectedMask).
   * @param {ArrayLike<number>} values
   * @param {Uint8Array|null} [mask]
   */
  maskedStats(values, mask = null) {
    if (!mask) return StatsMath.calculateStats(values);
    const n = values.length;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        sum += values[i];
        count++;
      }
    }
    if (count === 0) return { mean: 0, std: 0, variance: 0 };
    const mean = sum / count;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      if (mask[i]) {
        const d = values[i] - mean;
        sumSq += d * d;
      }
    }
    const variance = sumSq / count;
    return { mean, variance, std: Math.sqrt(variance) };
  },

  /**
   * Standardizes a signal array of { time, val } objects using Z-score.
   * The mean and std come from the rows `mask` marks 1 (all rows when null);
   * every row is scored.
   */
  standardizeSignal(signal, out = null, mask = null) {
    const n = signal.length;
    let stats;
    if (n === 0) {
      stats = { mean: 0, std: 0 };
    } else {
      let sum = 0;
      let count = 0;
      for (let i = 0; i < n; i++) {
        if (!mask || mask[i]) {
          sum += signal[i].val;
          count++;
        }
      }
      if (count === 0) {
        stats = { mean: 0, std: 0 };
      } else {
        const mean = sum / count;
        let sumSq = 0;
        for (let i = 0; i < n; i++) {
          if (!mask || mask[i]) {
            const d = signal[i].val - mean;
            sumSq += d * d;
          }
        }
        stats = { mean, std: Math.sqrt(sumSq / count) };
      }
    }
    // A constant signal has std 0; dividing by 1 instead z-scores it to all zeros.
    const safeStd = stats.std || 1;
    // Reuse the caller's {time,val} array when one of the right length is
    // passed (analyzer.mjs pools tonicZ/phasicZ across analyze() calls) rather
    // than allocating a fresh n-object array every call.
    if (out && out.length === n) {
      for (let i = 0; i < n; i++) {
        out[i].time = signal[i].time;
        out[i].val = (signal[i].val - stats.mean) / safeStd;
      }
      return out;
    }
    return signal.map((d) => ({
      time: d.time,
      val: (d.val - stats.mean) / safeStd,
    }));
  },

  /**
   * Two-pass monotonic-deque running minimum: result[i] = min(vals[j]) for j
   * in [i - halfWin, i + halfWin], in O(n) regardless of halfWin.
   *
   * Factored out of decomposeTonicPhasic's local-floor envelope correction,
   * which was carrying this deque machinery inline.
   *
   * @param {Array<number>} vals
   * @param {number} halfWin
   * @returns {Array<number>}
   */
  _slidingWindowMin(vals, halfWin) {
    const n = vals.length;
    const bwd = new Array(n);
    const dq1 = [];
    for (let i = 0; i < n; i++) {
      if (dq1.length > 0 && dq1[0] < i - halfWin) dq1.shift();
      while (dq1.length > 0 && vals[dq1[dq1.length - 1]] >= vals[i]) dq1.pop();
      dq1.push(i);
      bwd[i] = vals[dq1[0]];
    }
    const result = new Array(n);
    const dq2 = [];
    for (let i = n - 1; i >= 0; i--) {
      if (dq2.length > 0 && dq2[0] > i + halfWin) dq2.shift();
      while (dq2.length > 0 && vals[dq2[dq2.length - 1]] >= vals[i]) dq2.pop();
      dq2.push(i);
      result[i] = Math.min(bwd[i], vals[dq2[0]]);
    }
    return result;
  },

  /**
   * Decomposes a filtered/smoothed signal into Tonic and Phasic components.
   * Reuses the exact same logic and local-floor envelope correction from the analyzer.
   *
   * @param {Array<number>} afterLPF - Low-pass filtered signal
   * @param {number} sampleRate     - Sample rate in Hz
   * @param {Object} params         - Parameters: { tonicMethod, tonicWindow }
   * @returns {{ tonic: Array<number>, phasic: Array<number> }}
   */
  decomposeTonicPhasic(afterLPF, sampleRate, params = {}) {
    const n = afterLPF.length;
    if (n === 0) return { tonic: [], phasic: [] };

    let tonicVals = [];
    let phasicVals = [];

    const method = params.tonicMethod || 'lpf';
    const windowSec =
      params.tonicWindow !== undefined ? params.tonicWindow : 45;
    const tonicWinSize = Math.max(5, Math.round(windowSec * sampleRate));

    if (method === 'median') {
      tonicVals = this.applyMedianFilter(afterLPF, tonicWinSize);
    } else if (method === 'percentile') {
      tonicVals = this.applyPercentileFilter(afterLPF, tonicWinSize, 0.1);
    } else {
      // 'lpf' / 'ema' (also the fallback for any unrecognised method)
      const alpha = 2.0 / (tonicWinSize + 1);
      tonicVals = this.applyZeroPhaseEMA(afterLPF, alpha);
    }

    // Reposition the tonic onto the local floor: for each sample, subtract the
    // minimum of (signal - tonic) over a ±6 s window, lightly smoothed. This
    // guarantees the tonic never rides above the signal, so no SCR ever has
    // its lower flank clipped away by the phasic = max(0, signal - tonic) step.
    // Runs for every method — on the sliding-window / EMA tonics it does the
    // heavy lifting, since they otherwise sit well above the signal.
    {
      // Phasic = Filtered - Tonic (Initial Subtraction)
      phasicVals = afterLPF.map((v, i) => v - tonicVals[i]);

      const floorHalf = Math.max(1, Math.round(6 * sampleRate)); // ±6 s
      const localOffsets = this._slidingWindowMin(phasicVals, floorHalf);

      // Light smoothing on offset curve: a ±4 s triangle (reach stays
      // inside the ±6 s floor window, so the no-clip guarantee above holds).
      const smoothOffsets = this.applyZeroPhaseMovingAverage(
        localOffsets,
        2 * Math.round(4 * sampleRate) - 1,
      );
      for (let i = 0; i < n; i++) {
        tonicVals[i] += smoothOffsets[i];
      }
    }

    // Recompute phasic from the (possibly repositioned) tonic, clamp to >=0
    phasicVals = afterLPF.map((v, i) => Math.max(0, v - tonicVals[i]));

    return { tonic: tonicVals, phasic: phasicVals };
  },
};
