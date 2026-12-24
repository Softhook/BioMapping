/**
 * Shared statistical mathematics helper routines for the Bio Mapping GSR analyser.
 */
export const StatsMath = {
  /**
   * Percentile rank of `value` within a pre-sorted (ascending) array, via binary search.
   * Returns the fraction (0..1) of entries at or below `value`. Used to map a grid value to
   * a colour ratio based on where it sits in the *distribution* of the surface's values,
   * rather than a linear (value - min) / (max - min) ratio which gets dominated by a long
   * flat baseline whenever a small number of values spike far above the rest.
   *
   * @param {number} value - The value to rank.
   * @param {number[]} sortedArr - Ascending-sorted array of reference values.
   * @returns {number} Rank in [0, 1]. Returns 0.5 for empty/singleton arrays.
   */
  percentileRank(value, sortedArr) {
    const n = sortedArr ? sortedArr.length : 0;
    if (n <= 1) return 0.5;
    let lo = 0,
      hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sortedArr[mid] <= value) lo = mid + 1;
      else hi = mid;
    }
    return lo / n;
  },

  /**
   * Mean, standard deviation, variance, min and max of a numeric array.
   * `std` is the true spread and can be 0 (constant or empty input) — callers
   * that divide by it must guard against zero themselves.
   *
   * @param {ArrayLike<number>} values
   * @returns {{mean: number, std: number, variance: number, min: number, max: number}}
   */
  calculateStats(values) {
    const n = values ? values.length : 0;
    if (n === 0) return { mean: 0, std: 0, variance: 0, min: 0, max: 0 };
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = values[i];
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const mean = sum / n;
    let ss = 0;
    for (let i = 0; i < n; i++) {
      const diff = values[i] - mean;
      ss += diff * diff;
    }
    const variance = ss / n;
    const std = Math.sqrt(variance);
    return {
      mean,
      // Return the true standard deviation — callers that z-score must guard
      // against division by zero (std === 0) at the point of use.
      std,
      variance,
      min: min === Infinity ? 0 : min,
      max: max === -Infinity ? 0 : max,
    };
  },

  /**
   * Means and mean-centred sums of squares and cross-products. Centring
   * first keeps the sums accurate when the values are large but spread
   * little, where the raw n·Σxy − Σx·Σy form loses its digits to
   * cancellation.
   */
  _computeSums(x, y) {
    const n = x.length;
    let meanX = 0,
      meanY = 0;
    for (let i = 0; i < n; i++) {
      meanX += x[i];
      meanY += y[i];
    }
    meanX /= n;
    meanY /= n;
    let sxx = 0,
      syy = 0,
      sxy = 0;
    for (let i = 0; i < n; i++) {
      const dx = x[i] - meanX;
      const dy = y[i] - meanY;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    return { meanX, meanY, sxx, syy, sxy };
  },

  calculatePearsonCorrelation(x, y) {
    const n = Math.min(x.length, y.length);
    if (n === 0) return { r: 0, p: 1 };
    if (x.length !== y.length) {
      x = x.slice(0, n);
      y = y.slice(0, n);
    }
    const { sxx, syy, sxy } = this._computeSums(x, y);
    const den = Math.sqrt(sxx * syy);
    // Clamped: rounding can put a perfect correlation a hair past ±1.
    const r = den === 0 ? 0 : Math.max(-1, Math.min(1, sxy / den));
    // Two-tailed p-value from t-distribution: t = r * sqrt((n-2)/(1-r²))
    let p = 1;
    if (n > 2 && Math.abs(r) < 1) {
      const t = r * Math.sqrt((n - 2) / (1 - r * r));
      const df = n - 2;
      p = StatsMath._tTestPValue(t, df);
    } else if (n > 2) {
      p = 0; // |r| = 1: t is infinite
    }
    return { r, p };
  },

  /**
   * Autocorrelation function for lags 0..maxLag. Biased estimator: each
   * lag-k autocovariance is normalised by the lag-0 variance, so acf[0] === 1.
   * All-zero for a constant or near-empty series.
   */
  autocorrelation(values, maxLag) {
    const n = values ? values.length : 0;
    const want = Math.max(0, maxLag | 0);
    const acf = new Array(want + 1).fill(0); // lags beyond n-1 stay 0
    if (n < 2) return acf;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += values[i];
    mean /= n;
    let c0 = 0;
    for (let i = 0; i < n; i++) {
      const d = values[i] - mean;
      c0 += d * d;
    }
    if (c0 === 0) return acf;
    acf[0] = 1;
    const kMax = Math.min(want, n - 1);
    for (let k = 1; k <= kMax; k++) {
      let ck = 0;
      for (let i = 0; i < n - k; i++)
        ck += (values[i] - mean) * (values[i + k] - mean);
      acf[k] = ck / c0;
    }
    return acf;
  },

  /**
   * Variance-inflation factor for inference on the mean of, or the
   * correlation between, serially-correlated series:
   *   correlation (a ≠ b): 1 + 2 Σ_{k=1..K} (1 - k/n) ρa(k) ρb(k)   (Pyper & Peterman 1998)
   *   single mean (a === b): 1 + 2 Σ_{k=1..K} (1 - k/n) ρ(k)       (Bartlett 1935)
   * The single-mean sum is linear in ρ, not ρ²; squaring it roughly halves
   * the inflation for a smooth EDA series and so overstates n_eff.
   * Lags are summed to n/5 and stopped at the first lag where both ACFs sit
   * inside the ±2/√n white-noise band. Never below 1. Expects a.length === b.length.
   */
  _varianceInflationFactor(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 8) return 1;
    const kMax = Math.max(1, Math.floor(n / 5));
    // Lag-by-lag rather than autocorrelation(a, kMax) up front: the white-noise
    // break below then actually saves the O(n) work for every skipped lag, so
    // a series that decorrelates by lag ~40 costs O(n·40), not O(n·n/5). Result
    // is identical to the array form.
    let ma = 0,
      mb = 0;
    for (let i = 0; i < n; i++) {
      ma += a[i];
      mb += b[i];
    }
    ma /= n;
    mb /= n;
    let c0a = 0,
      c0b = 0;
    for (let i = 0; i < n; i++) {
      const da = a[i] - ma,
        db = b[i] - mb;
      c0a += da * da;
      c0b += db * db;
    }
    if (c0a === 0 || c0b === 0) return 1;
    const noise = 2 / Math.sqrt(n);
    let sum = 0;
    for (let k = 1; k <= kMax; k++) {
      let cka = 0,
        ckb = 0;
      for (let i = 0; i < n - k; i++) {
        cka += (a[i] - ma) * (a[i + k] - ma);
        ckb += (b[i] - mb) * (b[i + k] - mb);
      }
      const ra = cka / c0a,
        rb = ckb / c0b;
      if (Math.abs(ra) < noise && Math.abs(rb) < noise) break;
      sum += (1 - k / n) * (a === b ? ra : ra * rb);
    }
    return Math.max(1, 1 + 2 * sum);
  },

  /**
   * Effective sample size of a serially-correlated series for inference on
   * its mean: n / variance-inflation factor, clamped to [2, n]; returned
   * unchanged for n < 8 or a non-autocorrelated series.
   */
  effectiveSampleSize(values) {
    const n = values ? values.length : 0;
    if (n < 8) return n;
    return Math.max(
      2,
      Math.min(n, n / this._varianceInflationFactor(values, values)),
    );
  },

  /**
   * Effective pair count for a Pearson correlation between two
   * serially-correlated series (Pyper & Peterman 1998). r is still estimated
   * from all n points; only its significance test uses this. Clamped to
   * [2, n]; returned unchanged for n < 8.
   */
  correlationEffectiveN(x, y) {
    const n = Math.min(x ? x.length : 0, y ? y.length : 0);
    if (n < 8) return n;
    return Math.max(2, Math.min(n, n / this._varianceInflationFactor(x, y)));
  },

  /**
   * Pearson r whose two-tailed p-value is corrected for serial
   * autocorrelation via the effective pair count (correlationEffectiveN).
   * The point estimate r is unchanged. Returns { r, p, n, nEff }.
   *
   * @param {number} [nCovariates=0] - covariates already partialled out of
   *   x and y (each costs one degree of freedom: df = nEff - 2 - nCovariates)
   */
  calculateAutocorrCorrelation(x, y, nCovariates = 0) {
    const n = Math.min(x ? x.length : 0, y ? y.length : 0);
    const { r } = this.calculatePearsonCorrelation(x, y);
    const nEff = this.correlationEffectiveN(x, y);
    let p = 1;
    if (nEff - nCovariates > 3 && Math.abs(r) < 1) {
      const df = nEff - 2 - nCovariates;
      const t = r * Math.sqrt(df / (1 - r * r));
      p = StatsMath._tTestPValue(t, df);
    } else if (nEff - nCovariates > 3) {
      p = 0; // |r| = 1: t is infinite
    }
    return { r, p, n, nEff };
  },

  /**
   * Partial correlation r_{xy·z} between x and y controlling for covariate z
   * (e.g. environmental feature x and physiological arousal y controlling for
   * walking speed z). Residualises x and y on z via OLS linear regression and
   * correlates the residuals with autocorrelation correction (Pyper & Peterman 1998).
   *
   * @param {number[]} x - Predictor variable (e.g. environmental feature)
   * @param {number[]} y - Response variable (e.g. baseline or momentary arousal)
   * @param {number[]} z - Covariate to partial out (e.g. walking speed in m/s)
   * @returns {{ r: number, p: number, n: number, nEff: number, rawR: number }}
   */
  partialCorrelation(x, y, z) {
    const n = Math.min(x ? x.length : 0, y ? y.length : 0, z ? z.length : 0);
    if (n < 4) return { r: 0, p: 1, n, nEff: n, rawR: 0 };

    const statZ = this.calculateStats(z.slice(0, n));
    const raw = this.calculateAutocorrCorrelation(x.slice(0, n), y.slice(0, n));
    if (!(statZ.variance > 1e-12)) {
      // Covariate has negligible variance (stationary or constant speed) — cannot residualise
      return { r: raw.r, p: raw.p, n, nEff: raw.nEff, rawR: raw.r };
    }

    const xSlice = x.slice(0, n);
    const ySlice = y.slice(0, n);
    const zSlice = z.slice(0, n);

    const { resX, resY } = this.residualisePair(xSlice, ySlice, zSlice);

    // One covariate (z) partialled out → one fewer degree of freedom.
    const resCorr = this.calculateAutocorrCorrelation(resX, resY, 1);
    return {
      r: resCorr.r,
      p: resCorr.p,
      n,
      nEff: resCorr.nEff,
      rawR: raw.r,
    };
  },

  /**
   * Regress `x` and `y` independently onto covariate `z` via OLS and return
   * their linear residuals `{ resX, resY }`.
   * @param {number[]} x
   * @param {number[]} y
   * @param {number[]} z
   * @returns {{ resX: number[], resY: number[] }}
   */
  residualisePair(x, y, z) {
    const n = Math.min(x.length, y.length, z.length);
    const regX = this.calculateLinearRegression(z, x);
    const regY = this.calculateLinearRegression(z, y);
    const resX = new Array(n);
    const resY = new Array(n);
    for (let i = 0; i < n; i++) {
      resX[i] = x[i] - (regX.m * z[i] + regX.c);
      resY[i] = y[i] - (regY.m * z[i] + regY.c);
    }
    return { resX, resY };
  },

  /**
   * Binary search a time-ordered row array for the index closest to `targetTime`.
   * Returns -1 for an empty array; clamps out-of-range targets to 0 or length - 1.
   */
  findClosestTimeIndex(rows, targetTime) {
    if (!rows || rows.length === 0) return -1;
    const last = rows.length - 1;
    if (targetTime <= rows[0].time) return 0;
    if (targetTime >= rows[last].time) return last;

    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].time < targetTime) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && targetTime - rows[lo - 1].time < rows[lo].time - targetTime
      ? lo - 1
      : lo;
  },

  /**
   * Compute one walk's Fisher-z meta-analysis entry ({ r, z, v }) or null when
   * it lacks enough effective variation/samples to contribute.
   */
  _metaGroupEntry(g, minPerGroup = 10) {
    const n = Math.min(g.x ? g.x.length : 0, g.y ? g.y.length : 0);
    if (n < minPerGroup) return null;
    const x = g.x.slice(0, n),
      y = g.y.slice(0, n);
    if (
      !(this.calculateStats(x).variance > 0) ||
      !(this.calculateStats(y).variance > 0)
    )
      return null;
    const { r } = this.calculatePearsonCorrelation(x, y);
    if (!isFinite(r)) return null;
    const nCov = Math.max(0, g.nCovariates || 0);
    const nEff = this.correlationEffectiveN(x, y) - nCov;
    // A walk whose predictor barely varies, or varies as one slow ramp, has
    // an effective pair count near the Fisher-z floor of 3 — it can't give an
    // independent read of the effect, so drop it rather than let a
    // high-leverage r_i in on a near-singular weight.
    if (nEff < 4) return null;
    const rc = Math.max(-0.9999, Math.min(0.9999, r));
    return { r, z: Math.atanh(rc), v: 1 / (nEff - 3) };
  },

  /**
   * Pool precomputed Fisher-z group entries via DerSimonian–Laird random
   * effects with modified Knapp–Hartung standard error.
   */
  _poolMetaEntries(entries) {
    const k = entries.length;
    if (k < 3) {
      let sumR = 0;
      for (const e of entries) sumR += e.r;
      return { r: k ? sumR / k : 0, p: 1, k, tau2: NaN, i2: NaN };
    }

    // Fixed-effect (inverse-variance) pooled z, then Cochran's Q.
    let sw = 0,
      swz = 0,
      sw2 = 0;
    for (const e of entries) {
      const w = 1 / e.v;
      sw += w;
      swz += w * e.z;
      sw2 += w * w;
    }
    const zFixed = swz / sw;
    let Q = 0;
    for (const e of entries) Q += (1 / e.v) * (e.z - zFixed) ** 2;

    // DerSimonian–Laird between-walk variance, and Higgins & Thompson's I² —
    // the share of Q not explained by each walk's own sampling error alone.
    const df = k - 1;
    const C = sw - sw2 / sw;
    const tau2 = C > 0 ? Math.max(0, (Q - df) / C) : 0;
    const i2 = Q > 0 ? Math.max(0, (Q - df) / Q) * 100 : 0;

    // Random-effects pooled z with tau^2 folded into every weight.
    let swr = 0,
      swrz = 0;
    for (const e of entries) {
      const w = 1 / (e.v + tau2);
      swr += w;
      swrz += w * e.z;
    }
    const zRE = swrz / swr;

    // Weighted residual dispersion for the Knapp–Hartung scale.
    let hk = 0;
    for (const e of entries) hk += (1 / (e.v + tau2)) * (e.z - zRE) ** 2;
    // Modified Knapp–Hartung: the KH standard error can only widen, never
    // narrow, the plain random-effects interval (the standard safeguard
    // against its occasional anti-conservative case). When every walk gave
    // the same z, seHK is 0 and the random-effects SE stands alone — each
    // walk's own sampling error still bounds the certainty.
    const seRE = Math.sqrt(1 / swr);
    const seHK = Math.sqrt(hk / (df * swr));
    const se = Math.max(seRE, seHK);
    const t = zRE / se;
    return { r: Math.tanh(zRE), p: StatsMath._tTestPValue(t, df), k, tau2, i2 };
  },

  /**
   * Random-effects meta-analysis of a Pearson correlation across independent
   * groups (e.g. separate walks). For each group: r_i = Pearson(x_i, y_i),
   * Fisher-z z_i = atanh(r_i) with variance 1/(nEff_i - 3), where nEff_i is
   * the autocorrelation-adjusted effective pair count — so a long, slowly
   * varying walk contributes its real information, not one point per second.
   * Groups are pooled by inverse variance; between-walk heterogeneity is the
   * DerSimonian–Laird tau^2; the test statistic uses the modified
   * Knapp–Hartung standard error (t on k-1 df), which keeps the false-positive
   * rate near nominal for the small group counts a walk collection has.
   *
   * A group whose x and y are residuals after partialling out covariates
   * (e.g. walking speed) sets `nCovariates`: each costs one degree of
   * freedom, so its Fisher-z variance is 1/(nEff - 3 - nCovariates) — the
   * same adjustment calculateAutocorrCorrelation makes for a single walk.
   *
   * @param {{x:number[], y:number[], nCovariates?:number}[]} groups
   * @param {number} [minPerGroup=10] minimum usable samples for a group to count
   * @returns {{r:number, p:number, k:number, tau2:number, i2:number}} r = tanh(pooled z)
   *   (typical per-group effect), k = groups that contributed. `i2` is the
   *   percentage of total across-walk variation attributable to real
   *   between-walk heterogeneity rather than each walk's own sampling noise
   *   (Higgins & Thompson 2002: 0% = walks agree, up to 100% = they actively
   *   disagree in direction/magnitude) — a null pooled `r` with a *high* `i2`
   *   means "walks don't agree with each other", not "nothing is happening
   *   in any of them". `tau2` is the underlying DerSimonian–Laird variance
   *   it's derived from. Both are `NaN` when k < 3 (too few groups to assess
   *   heterogeneity at all).
   */
  metaCorrelation(groups, minPerGroup = 10) {
    const entries = [];
    for (const g of groups || []) {
      const entry = this._metaGroupEntry(g, minPerGroup);
      if (entry) entries.push(entry);
    }
    return this._poolMetaEntries(entries);
  },

  /**
   * Benjamini–Hochberg false-discovery-rate adjustment. Returns q-values in
   * the input order; non-finite inputs pass through as NaN and are excluded
   * from the ranking (so a family with some untestable cells still adjusts
   * correctly over the cells that were tested).
   */
  benjaminiHochberg(pValues) {
    const q = new Array(pValues.length).fill(NaN);
    const idx = [];
    for (let i = 0; i < pValues.length; i++) {
      if (typeof pValues[i] === 'number' && isFinite(pValues[i])) idx.push(i);
    }
    const m = idx.length;
    if (m === 0) return q;
    idx.sort((a, b) => pValues[a] - pValues[b]);
    let running = 1;
    for (let k = m - 1; k >= 0; k--) {
      const i = idx[k];
      running = Math.min(running, (pValues[i] * m) / (k + 1));
      q[i] = Math.min(1, running);
    }
    return q;
  },

  /**
   * Welch's unequal-variance two-sample t-test. With useEffectiveN each
   * group's count is replaced by its autocorrelation-adjusted effective size
   * (effectiveSampleSize), so comparing two stretches of a fast physiological
   * signal isn't hugely over-powered. Pass effN = { a, b } to supply those
   * effective sizes directly — e.g. a sum of per-recording estimates, so the
   * autocorrelation isn't measured across the joins between concatenated
   * recordings. Returns { t, df, p, meanA, meanB, nA, nB }.
   */
  welchTTest(sampleA, sampleB, useEffectiveN = false, effN = null) {
    const rawA = sampleA ? sampleA.length : 0;
    const rawB = sampleB ? sampleB.length : 0;
    if (rawA < 2 || rawB < 2) {
      return { t: 0, df: 0, p: 1, meanA: NaN, meanB: NaN, nA: rawA, nB: rawB };
    }
    const meanOf = (arr) => {
      let s = 0;
      for (let i = 0; i < arr.length; i++) s += arr[i];
      return s / arr.length;
    };
    const sampleVarOf = (arr, m) => {
      let s = 0;
      for (let i = 0; i < arr.length; i++) {
        const d = arr[i] - m;
        s += d * d;
      }
      return s / (arr.length - 1);
    };
    const mA = meanOf(sampleA),
      mB = meanOf(sampleB);
    const vA = sampleVarOf(sampleA, mA),
      vB = sampleVarOf(sampleB, mB);
    let nA, nB;
    if (effN && Number.isFinite(effN.a) && Number.isFinite(effN.b)) {
      nA = Math.max(2, Math.min(rawA, effN.a));
      nB = Math.max(2, Math.min(rawB, effN.b));
    } else {
      nA = useEffectiveN ? this.effectiveSampleSize(sampleA) : rawA;
      nB = useEffectiveN ? this.effectiveSampleSize(sampleB) : rawB;
    }
    const seA = vA / nA,
      seB = vB / nB;
    const se = Math.sqrt(seA + seB);
    if (!(se > 0))
      return { t: 0, df: nA + nB - 2, p: 1, meanA: mA, meanB: mB, nA, nB };
    const t = (mA - mB) / se;
    const df = (seA + seB) ** 2 / (seA ** 2 / (nA - 1) + seB ** 2 / (nB - 1));
    const p = StatsMath._tTestPValue(t, df);
    return { t, df, p, meanA: mA, meanB: mB, nA, nB };
  },

  calculateLinearRegression(x, y) {
    const n = x.length;
    if (n === 0) return { m: 0, c: 0, r2: 0 };
    const { meanX, meanY, sxx, sxy } = this._computeSums(x, y);
    const m = sxx === 0 ? 0 : sxy / sxx;
    const c = meanY - m * meanX;

    let ssTot = 0;
    let ssRes = 0;
    for (let i = 0; i < n; i++) {
      const pred = m * x[i] + c;
      const dev = y[i] - meanY;
      const res = y[i] - pred;
      ssTot += dev * dev;
      ssRes += res * res;
    }
    // A constant y has no variance to explain: 0, not a perfect fit.
    // Clamped: rounding can put an orthogonal fit a hair below 0.
    const r2 = ssTot === 0 ? 0 : Math.max(0, Math.min(1, 1 - ssRes / ssTot));

    return { m, c, r2 };
  },

  /**
   * Two-tailed critical t for a (1 - alpha) confidence interval on `df`
   * degrees of freedom (non-integer df allowed, e.g. from an effective N).
   * Bisection on _tTestPValue; returns 1.96-ish for large df.
   */
  tCritical(df, alpha = 0.05) {
    if (!(df > 0)) return NaN;
    let lo = 0;
    let hi = 1;
    while (StatsMath._tTestPValue(hi, df) > alpha && hi < 1e6) hi *= 2;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (StatsMath._tTestPValue(mid, df) > alpha) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  },

  _tTestPValue(t, df) {
    const x = df / (df + t * t);
    const a = df / 2;
    const b = 0.5;
    const betaReg = StatsMath._regIncompleteBeta(x, a, b);
    return betaReg;
  },

  _regIncompleteBeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    // The continued fraction only converges for x < (a+1)/(a+b+2) (Numerical
    // Recipes §6.4); above that use I_x(a,b) = 1 - I_{1-x}(b,a). A t-test's
    // x = df/(df+t²) sits near 1 for small t, where the unconverged fraction
    // gave p ≈ 0.001 for t ≈ 0.
    if (x > (a + 1) / (a + b + 2)) {
      return 1 - StatsMath._regIncompleteBeta(1 - x, b, a);
    }
    const maxIter = 200;
    const eps = 1e-12;
    const front = Math.exp(
      a * Math.log(x) +
        b * Math.log(1 - x) -
        Math.log(a) -
        StatsMath._logBeta(a, b),
    );
    let f = 1;
    let c = 1;
    let d = 1 - ((a + b) * x) / (a + 1);
    if (Math.abs(d) < eps) d = eps;
    d = 1 / d;
    f = d;
    for (let m = 1; m <= maxIter; m++) {
      const m2 = 2 * m;
      let d1 = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
      d = 1 + d1 * d;
      if (Math.abs(d) < eps) d = eps;
      c = 1 + d1 / c;
      if (Math.abs(c) < eps) c = eps;
      d = 1 / d;
      f *= d * c;
      d1 = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
      d = 1 + d1 * d;
      if (Math.abs(d) < eps) d = eps;
      c = 1 + d1 / c;
      if (Math.abs(c) < eps) c = eps;
      d = 1 / d;
      const del = d * c;
      f *= del;
      if (Math.abs(del - 1) < eps) break;
    }
    return front * f;
  },

  _logBeta(a, b) {
    // Always via log-gamma. An earlier small-parameter (a<1||b<1) branch
    // computed the gamma ratio in linear space; with b fixed at 0.5 that
    // branch was always taken, and for the large `a` the environmental
    // dashboard produces (a = df/2, df = n-2, n in the hundreds/thousands)
    // Math.pow(a, a-0.5) overflows to Infinity, so every p-value came back
    // NaN. _logGamma (Lanczos) stays finite for all a, b > 0.
    return (
      StatsMath._logGamma(a) +
      StatsMath._logGamma(b) -
      StatsMath._logGamma(a + b)
    );
  },

  _logGamma(z) {
    const x = z;
    let sum = 1.000000000190015;
    const coeffs = [
      76.18009172947146, -86.50532032941678, 24.01409824083091,
      -1.231739572450155, 1.208650973866179e-3, -5.395239384953e-6,
    ];
    let y = x;
    let tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    for (let i = 0; i < 6; i++) {
      sum += coeffs[i] / ++y;
    }
    return -tmp + Math.log((2.5066282746310007 * sum) / x);
  },

  /**
   * A random number source that gives the same numbers every time for the
   * same seed (mulberry32), for results that must not change from one run
   * or redraw to the next. Returns a function giving numbers in [0, 1).
   */
  seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },
};
