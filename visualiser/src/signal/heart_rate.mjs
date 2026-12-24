/**
 * HeartRate — finds the heartbeat, or the footsteps, that show up as a
 * tiny ripple in the GSR.
 *
 * With fingers in the cuffs each heartbeat nudges the reading by about
 * 1–3 nS (on a reading of thousands of nS), at the pulse rate plus an exact
 * double of it. See docs/findings/gsr_pulse_observation_2026_11_21.md. When walking,
 * the footsteps make a much bigger ripple at about the same rate (95–115 a
 * minute), so the two are read as opposites: where the GPS says the walker
 * is moving, the rhythm is read as steps; everywhere else (indoors with no
 * GPS fix, or standing still) as the pulse. Without GPS speed walking can't
 * be ruled out, and the summary says how much of the pulse time had none.
 *
 * Steps:
 *   1. Keep only the fast part of the signal: Butterworth high-pass at
 *      0.7 Hz (4th order, zero-phase), then a 3 Hz low-pass.
 *   2. Remove anything locked to the device's 1-second tick. Some boards
 *      dip by ~2.5 nS once a second (see the doc above), which would read
 *      as a perfect 60 a minute. For each row position within the second,
 *      the average over the surrounding 20 s is subtracted. A pulse that
 *      isn't exactly 60 a minute drifts through the positions and averages
 *      away, so it survives.
 *   3. Every second, take a 16 s window: Hann window, FFT, and divide the
 *      power by its own running median over ±0.35 Hz. A sloping background
 *      (slow sweat changes leaking through the high-pass) then reads about
 *      1 everywhere, and only a real peak stands out.
 *   4. Score each rate from 45 to 132 a minute by its peak plus half its
 *      double, and follow the best path through time with a penalty for
 *      jumping (Viterbi), so the rate can't hop about from window to
 *      window. This is done twice: once over the still windows (pulse) and
 *      once over the moving ones (steps), so neither leaks into the other.
 *   5. "Found" over the ±10 s around a window needs all three: the typical
 *      peak is at least 6 times its background, at least 80 % of the
 *      windows' own strongest peak sits within 4 a minute of the path, and
 *      the path moves by no more than 10 a minute. Found stretches shorter
 *      than 15 s are dropped. On the test resistor recordings this finds
 *      nothing, except one with strong mains hum from another device's
 *      supply. Windows where the fast ripple barely moves (no skin contact)
 *      are not looked at.
 *   6. Beats (or steps): within found stretches, the highest point of the
 *      wave in each beat, at least 0.6 of a beat apart, timed to a fraction
 *      of a row by fitting a parabola through the top three rows.
 *
 * The beat marks show when the fingertip reading peaks, which is some time
 * after the heart beats; only the rate is meaningful, not the exact timing.
 * Steps faster than 132 a minute (running) are not looked for.
 *
 * Pure module — no DOM, no AppState.
 */
import { GsrFilter } from './gsr_filter.mjs';
import { SpectralEDA } from './spectral_eda.mjs';

export const HeartRate = {
  HIGHPASS_HZ: 0.7,
  LOWPASS_HZ: 3.0,
  WINDOW_SEC: 16,
  HOP_SEC: 1,
  NFFT: 1024,
  MIN_BPM: 45,
  MAX_BPM: 132,
  WHITEN_HZ: 0.35,
  JUMP_PENALTY: 0.4, // log-score lost per 1/min of change between windows
  MAX_JUMP_BPM: 15, // biggest change allowed between neighbouring windows
  CLOCK_AVG_SEC: 10, // ± seconds for the 1-second-tick average
  // Minimum z-score on the 3..Nyquist Hz harmonics of the 1-second slot
  // profile to treat the recording as having a sharp hardware dip. Checked
  // over the whole recording (catches faint steady dips) and in overlapping
  // 60 s chunks (catches dips that slipped phase or sit inside a short stop).
  CLOCK_DIP_MIN_Z: 3.5,
  CLOCK_DIP_CHUNK_SEC: 60,
  CLOCK_DIP_CHUNK_MIN_Z: 4.0,
  FOUND_HALF_SEC: 10,
  FOUND_MIN_SNR: 6,
  FOUND_MIN_AGREE: 0.8,
  FOUND_AGREE_BPM: 4,
  FOUND_MAX_SPREAD_BPM: 10,
  FOUND_MIN_RUN_SEC: 15,
  MOVING_MPS: 0.6,
  MIN_SAMPLE_RATE: 6, // below this the pulse (≈1.3 Hz) and its double can't both be seen
  // Smallest typical swing of the fast ripple (µS) a window must have to be
  // looked at: 0.05 nS, half the 0.1 nS steps the recordings are stored in.
  // A real pulse moves the reading by about 1–3 nS.
  MIN_PULSE_SD: 0.00005,
  // Warn that the rate may be footsteps when at least this share of the
  // found time had no GPS speed: enough to move the typical rate.
  FOOTSTEP_WARN_SHARE: 0.2,
  // Motion-sensor window rules (Cardputer IMU): a window trusts the sensor
  // when at least half its rows are valid, and is treated as still (eligible
  // for pulse detection) when at least 60% of those valid rows are still
  // (`motion.isStill`). That skips walking, shuffling, and continuous handling
  // while still tolerating a brief wrist shift when sitting still with the
  // device in hand.
  MOTION_MIN_VALID_FRAC: 0.5,
  MOTION_STILL_FRAC: 0.6,
  // Plausible walking step intervals (0.3–1.0 s = 60–200 steps/min) and
  // smoothing half-window (±3 s median) for the motion-sensor step curve.
  MOTION_STEP_MIN_GAP_S: 0.3,
  MOTION_STEP_MAX_GAP_S: 1.0,
  MOTION_STEP_SMOOTH_HALF_S: 3.0,

  /**
   * Fast part of the signal (the "fast ripple"), in the input's units.
   * Only runs `removeClockLocked` when a sharp once-a-second hardware dip is
   * actually present (checked on the high-passed signal before the 3 Hz
   * low-pass), so clean boards (e.g. Rev G) don't erase a real 60/min pulse.
   * @param {ArrayLike<number>} vals
   * @param {number} fs
   * @returns {Float64Array}
   */
  pulseWave(vals, fs) {
    let x = SpectralEDA.sosfiltfilt(
      SpectralEDA.butterHighpassSos(4, HeartRate.HIGHPASS_HZ, fs),
      Float64Array.from(vals),
    );
    const hasDip = HeartRate.hasClockLockedDip(x, fs);
    if (fs / 2 > HeartRate.LOWPASS_HZ + 0.2) {
      x = Float64Array.from(
        GsrFilter.applyZeroPhaseButterworth(x, HeartRate.LOWPASS_HZ, 4, fs),
      );
    }
    return hasDip ? HeartRate.removeClockLocked(x, fs) : x;
  },

  /**
   * Whether the high-passed signal carries a sharp once-a-second hardware dip
   * locked to the device's 1-second tick (such as the prototype's GPS/tick
   * dip). Checks overlapping `CLOCK_DIP_CHUNK_SEC` chunks so a mid-recording
   * phase slip or long walking stretch cannot hide a dip during stops. A real
   * 60/min heartbeat puts its energy at 1–2 Hz, whereas a 1–2 sample device
   * dip rings strongly at 3–5 Hz.
   * @param {Float64Array} x - high-passed signal (before 3 Hz low-pass)
   * @param {number} fs
   * @returns {boolean}
   */
  hasClockLockedDip(x, fs) {
    const P = Math.round(fs);
    if (Math.abs(P - fs) > 0.01 || P < 6) return false;
    const n = x.length;
    if (n < P * 10) return false;

    const maxH = Math.floor(P / 2);
    const abs = new Float64Array(n);
    const sum = new Float64Array(P);
    const cnt = new Float64Array(P);
    const slot = new Float64Array(P);

    const checkSpan = (start, len, minZ) => {
      for (let i = 0; i < len; i++) abs[i] = Math.abs(x[start + i]);
      const sig = HeartRate._median(abs.subarray(0, len)) * 1.4826;
      if (!(sig >= HeartRate.MIN_PULSE_SD)) return false;
      const lim = 4 * sig;
      sum.fill(0);
      cnt.fill(0);
      for (let i = 0; i < len; i++) {
        const v = x[start + i];
        const k = i % P;
        sum[k] += v > lim ? lim : v < -lim ? -lim : v;
        cnt[k]++;
      }
      let mean = 0;
      for (let k = 0; k < P; k++) {
        slot[k] = cnt[k] > 0 ? sum[k] / cnt[k] : 0;
        mean += slot[k];
      }
      mean /= P;
      for (let k = 0; k < P; k++) slot[k] -= mean;

      const se = sig / Math.sqrt(len);
      for (let h = 3; h <= maxH; h++) {
        let re = 0;
        let im = 0;
        for (let k = 0; k < P; k++) {
          const ang = (2 * Math.PI * h * k) / P;
          re += slot[k] * Math.cos(ang);
          im -= slot[k] * Math.sin(ang);
        }
        if (Math.hypot(re, im) / P / se >= minZ) return true;
      }
      return false;
    };

    if (checkSpan(0, n, HeartRate.CLOCK_DIP_MIN_Z)) return true;

    const chunkLen = Math.round(HeartRate.CLOCK_DIP_CHUNK_SEC * P);
    if (n <= chunkLen) return false;
    const step = Math.max(P * 10, chunkLen >> 1);
    for (let s = 0; s + chunkLen <= n; s += step) {
      if (checkSpan(s, chunkLen, HeartRate.CLOCK_DIP_CHUNK_MIN_Z)) return true;
    }
    if ((n - chunkLen) % step !== 0) {
      if (checkSpan(n - chunkLen, chunkLen, HeartRate.CLOCK_DIP_CHUNK_MIN_Z))
        return true;
    }
    return false;
  },

  /**
   * Subtract the average shape at each row position within the second,
   * over ±CLOCK_AVG_SEC. Only when there is a whole number of rows a
   * second; otherwise returns the input unchanged.
   * @param {Float64Array} x
   * @param {number} fs
   * @returns {Float64Array}
   */
  removeClockLocked(x, fs) {
    const P = Math.round(fs);
    if (Math.abs(P - fs) > 0.01 || P < 4) return x;
    const n = x.length;
    const half = Math.round(HeartRate.CLOCK_AVG_SEC * fs);
    const out = new Float64Array(n);
    const sum = new Float64Array(P);
    const cnt = new Float64Array(P);
    let tot = 0;
    let tc = 0;
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - half);
      const b = Math.min(n, i + half + 1);
      while (hi < b) {
        sum[hi % P] += x[hi];
        cnt[hi % P]++;
        tot += x[hi];
        tc++;
        hi++;
      }
      while (lo < a) {
        sum[lo % P] -= x[lo];
        cnt[lo % P]--;
        tot -= x[lo];
        tc--;
        lo++;
      }
      const k = i % P;
      out[i] = x[i] - (sum[k] / cnt[k] - tot / tc);
    }
    return out;
  },

  /**
   * Per-window analysis: the followed pulse rate and how clearly it shows.
   * @param {Float64Array} x - fast ripple
   * @param {number} fs
   * @param {(start:number, end:number) => boolean} [skip] - windows it
   *   returns true for (samples [start, end)) aren't analysed and read as
   *   "no pulse".
   * @returns {Array<{centre:number, bpm:number, snr:number, ownPeakBpm:number, skipped:boolean}>}
   *   centre = window-centre sample index (fractional)
   */
  analyseWindows(x, fs, skip) {
    const H = HeartRate;
    const n = x.length;
    const W = Math.round(H.WINDOW_SEC * fs);
    const hop = Math.max(1, Math.round(H.HOP_SEC * fs));
    if (n < W) return [];
    const nfft = Math.max(H.NFFT, 1 << Math.ceil(Math.log2(W)));
    const df = fs / nfft;
    const half = nfft >> 1;
    const kmin = Math.ceil(0.5 / df);
    const kmax = Math.min(half - 1, Math.floor((fs / 2 - 0.05) / df));
    const wh = Math.max(1, Math.round(H.WHITEN_HZ / df));

    // One state per 1/min, MIN_BPM..MAX_BPM; each takes its best FFT bin.
    const nStates = H.MAX_BPM - H.MIN_BPM + 1;
    const stateLo = new Int32Array(nStates);
    const stateHi = new Int32Array(nStates);
    for (let s = 0; s < nStates; s++) {
      const bpm = H.MIN_BPM + s;
      stateLo[s] = Math.max(kmin, Math.round((bpm - 0.5) / 60 / df));
      stateHi[s] = Math.min(kmax, Math.round((bpm + 0.5) / 60 / df));
    }

    const hann = new Float64Array(W);
    for (let i = 0; i < W; i++)
      hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / W);
    const re = new Float64Array(nfft);
    const im = new Float64Array(nfft);
    const P = new Float64Array(half);
    const Pw = new Float64Array(half);
    const absDev = new Float64Array(W);
    const medBuf = new Float64Array(wh + 2);
    const BG_STEP = 4;
    const nBg = Math.floor((kmax - kmin) / BG_STEP) + 1;
    const bg = new Float64Array(nBg);

    // Every skipped window reads the same (nothing below writes to a
    // frame's arrays), so they share one set.
    const skippedScore = new Float64Array(nStates).fill(1);
    const skippedZeros = new Float32Array(nStates);
    /** @param {number} centre */
    const skippedFrame = (centre) => ({
      centre,
      skipped: true,
      score: skippedScore,
      bin: stateLo,
      peak: skippedZeros,
      off: skippedZeros,
    });
    const frames = [];
    for (let s0 = 0; s0 + W <= n; s0 += hop) {
      const centre = s0 + (W - 1) / 2;
      if (skip?.(s0, s0 + W)) {
        frames.push(skippedFrame(centre));
        continue;
      }
      let mean = 0;
      for (let i = 0; i < W; i++) mean += x[s0 + i];
      mean /= W;
      for (let i = 0; i < W; i++) absDev[i] = Math.abs(x[s0 + i] - mean);
      const sig = HeartRate._median(absDev) * 1.4826;
      // Too flat to hold a pulse: no skin contact (the reading sticks at one
      // value) or a disconnect bridged with a straight line. What is left is
      // rounding error, which the 1-second-tick step shapes into a false
      // 120 a minute.
      if (sig < H.MIN_PULSE_SD) {
        frames.push(skippedFrame(centre));
        continue;
      }
      // Clip at 4 robust SDs so one jump or twitch can't swamp the window.
      const lim = 4 * sig;
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < W; i++) {
        const v = x[s0 + i] - mean;
        re[i] = (v > lim ? lim : v < -lim ? -lim : v) * hann[i];
      }
      SpectralEDA._fftInPlace(re, im);
      for (let k = 0; k < half; k++) P[k] = re[k] * re[k] + im[k] * im[k];
      // Background = running median, worked out every BG_STEP bins and
      // joined by straight lines (it changes slowly, and this is the slow
      // part of the whole analysis).
      if (!onlyPlainNumbers(P.subarray(kmin, kmax + 1))) {
        for (let k0 = kmin; k0 <= kmax; k0 += BG_STEP) {
          let m = 0;
          const a = Math.max(kmin, k0 - wh);
          const b = Math.min(kmax, k0 + wh);
          for (let j = a; j <= b; j += 2) medBuf[m++] = P[j];
          bg[(k0 - kmin) / BG_STEP] = HeartRate._median(medBuf.subarray(0, m));
        }
      } else {
        runningMedians(P, kmin, kmax, wh, BG_STEP, bg, medBuf);
      }
      Pw.fill(0);
      for (let k = kmin; k <= kmax; k++) {
        const u = (k - kmin) / BG_STEP;
        const i0 = Math.floor(u);
        const i1 = Math.min(i0 + 1, nBg - 1);
        const m = bg[i0] + (bg[i1] - bg[i0]) * (u - i0);
        Pw[k] = m > 0 ? P[k] / m : 0;
      }
      const score = new Float64Array(nStates);
      const bin = new Int32Array(nStates);
      const peak = new Float32Array(nStates);
      const off = new Float32Array(nStates);
      for (let s = 0; s < nStates; s++) {
        let best = -1;
        let bk = stateLo[s];
        for (let k = stateLo[s]; k <= stateHi[s]; k++) {
          const v = Pw[k] + (2 * k <= kmax ? 0.5 * Pw[2 * k] : 0);
          if (v > best) {
            best = v;
            bk = k;
          }
        }
        score[s] = best;
        bin[s] = bk;
        peak[s] = Math.max(Pw[bk - 1], Pw[bk], Pw[bk + 1]);
        // Where the peak really sits between bins: a parabola through
        // the bin and its two neighbours.
        const den = Pw[bk - 1] - 2 * Pw[bk] + Pw[bk + 1];
        off[s] =
          den < 0
            ? Math.max(
                -0.5,
                Math.min(0.5, (0.5 * (Pw[bk - 1] - Pw[bk + 1])) / den),
              )
            : 0;
      }
      frames.push({ centre, skipped: false, score, bin, peak, off });
    }

    // Viterbi: best path through the states with a penalty per 1/min of change.
    const F = frames.length;
    const jumpCost = new Float64Array(H.MAX_JUMP_BPM + 1);
    for (let d = 0; d <= H.MAX_JUMP_BPM; d++) jumpCost[d] = H.JUMP_PENALTY * d;
    const back = new Array(F);
    let cost = new Float64Array(nStates);
    let nextCost = new Float64Array(nStates);
    for (let s = 0; s < nStates; s++)
      cost[s] = Math.log(frames[0].score[s] + 1e-9);
    for (let f = 1; f < F; f++) {
      const bk = new Int16Array(nStates);
      for (let j = 0; j < nStates; j++) {
        let best = -Infinity;
        let bi = j;
        const a = Math.max(0, j - H.MAX_JUMP_BPM);
        const b = Math.min(nStates - 1, j + H.MAX_JUMP_BPM);
        for (let i = a; i <= b; i++) {
          const c = cost[i] - jumpCost[i < j ? j - i : i - j];
          if (c > best) {
            best = c;
            bi = i;
          }
        }
        nextCost[j] = best + Math.log(frames[f].score[j] + 1e-9);
        bk[j] = bi;
      }
      const tmp = cost;
      cost = nextCost;
      nextCost = tmp;
      back[f] = bk;
    }
    const path = new Int32Array(F);
    let j = 0;
    for (let s = 1; s < nStates; s++) if (cost[s] > cost[j]) j = s;
    path[F - 1] = j;
    for (let f = F - 1; f > 0; f--) path[f - 1] = back[f][path[f]];

    return frames.map((fr, f) => {
      const k = fr.bin[path[f]];
      const pk = fr.peak[path[f]];
      let own = 0;
      for (let s = 1; s < nStates; s++)
        if (fr.score[s] > fr.score[own]) own = s;
      return {
        centre: fr.centre,
        bpm: (k + fr.off[path[f]]) * df * 60,
        snr: pk,
        ownPeakBpm: fr.skipped ? NaN : fr.bin[own] * df * 60,
        skipped: fr.skipped,
      };
    });
  },

  /**
   * Which windows count as "pulse found" (see step 5 in the header).
   * @param {ReturnType<typeof HeartRate.analyseWindows>} win
   * @param {number} fs
   * @returns {boolean[]}
   */
  foundWindows(win, fs) {
    const H = HeartRate;
    const hopSec = Math.max(1, Math.round(H.HOP_SEC * fs)) / fs;
    const h = Math.max(1, Math.round(H.FOUND_HALF_SEC / hopSec));
    const snrs = [];
    const ok = win.map((_, i) => {
      if (win[i].skipped) return false;
      const a = Math.max(0, i - h);
      const b = Math.min(win.length - 1, i + h);
      snrs.length = 0;
      let agree = 0;
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = a; k <= b; k++) {
        const w = win[k];
        snrs.push(w.snr);
        if (Math.abs(w.ownPeakBpm - w.bpm) < H.FOUND_AGREE_BPM) agree++;
        if (w.bpm < lo) lo = w.bpm;
        if (w.bpm > hi) hi = w.bpm;
      }
      return (
        H._median(snrs) >= H.FOUND_MIN_SNR &&
        agree / (b - a + 1) >= H.FOUND_MIN_AGREE &&
        hi - lo <= H.FOUND_MAX_SPREAD_BPM
      );
    });
    const minRun = Math.round(H.FOUND_MIN_RUN_SEC / hopSec);
    let st = -1;
    for (let i = 0; i <= ok.length; i++) {
      if (ok[i] && st < 0) st = i;
      if (!ok[i] && st >= 0) {
        if (i - st < minRun) for (let k = st; k < i; k++) ok[k] = false;
        st = -1;
      }
    }
    return ok;
  },

  /**
   * Beats: the top of the fast ripple once per beat inside found stretches.
   * @param {Float64Array} x - fast ripple
   * @param {Float64Array} bpm - per-sample pulse rate, NaN where not found
   * @returns {number[]} fractional sample indices
   */
  findBeats(x, bpm, fs) {
    const out = [];
    const n = x.length;
    let i = 1;
    while (i < n - 1) {
      if (!Number.isFinite(bpm[i])) {
        i++;
        continue;
      }
      // One found stretch: [s, e).
      const s = i;
      while (i < n && Number.isFinite(bpm[i])) i++;
      const e = i;
      let lastIdx = -Infinity;
      for (let k = Math.max(1, s); k < Math.min(n - 1, e); k++) {
        if (!(x[k] > x[k - 1] && x[k] >= x[k + 1])) continue;
        const period = (60 / bpm[k]) * fs;
        const half = Math.max(1, Math.floor(period * 0.5));
        // Must be the highest point within half a beat either side.
        let isTop = true;
        for (let j = Math.max(s, k - half); j <= Math.min(e - 1, k + half); j++)
          if (x[j] > x[k]) {
            isTop = false;
            break;
          }
        if (!isTop) continue;
        const a = x[k - 1];
        const b = x[k];
        const c = x[k + 1];
        const den = a - 2 * b + c;
        const frac =
          den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
        const pos = k + frac;
        if (pos - lastIdx < period * 0.6) continue;
        out.push(pos);
        lastIdx = pos;
      }
    }
    return out;
  },

  /**
   * Per-sample rate and beats from analysed windows (steps 5 and 6).
   * @param {Float64Array} x - fast ripple
   * @param {ArrayLike<number>} times
   * @param {number} fs
   * @param {ReturnType<typeof HeartRate.analyseWindows>} win
   * @returns {{bpm: Float64Array, beats: Array<{index:number,time:number,bpm:number}>,
   *   found: boolean[], typical: number, foundSec: number}}
   * @private
   */
  _rhythm(x, times, fs, win) {
    const H = HeartRate;
    const n = x.length;
    const found = H.foundWindows(win, fs);

    // Per sample: a straight line between neighbouring found windows'
    // rates; the first and last half-hop of a found stretch hold its end value.
    const bpm = new Float64Array(n).fill(NaN);
    const hop = Math.max(1, Math.round(H.HOP_SEC * fs));
    const foundRates = [];
    for (let f = 0; f < win.length; f++) {
      if (!found[f]) continue;
      foundRates.push(win[f].bpm);
      const c = win[f].centre;
      const next = f + 1 < win.length && found[f + 1] ? win[f + 1] : null;
      const prevFound = f > 0 && found[f - 1];
      const a = Math.max(0, Math.ceil(prevFound ? c : c - hop / 2));
      const b = Math.min(n - 1, Math.floor(next ? next.centre : c + hop / 2));
      for (let i = a; i <= b; i++) {
        bpm[i] = next
          ? win[f].bpm +
            ((win[f + 1].bpm - win[f].bpm) * (i - c)) / (next.centre - c)
          : win[f].bpm;
      }
    }

    const beatIdx = H.findBeats(x, bpm, fs);
    const beats = beatIdx.map((pos) => {
      const i0 = Math.floor(pos);
      const t =
        i0 + 1 < n
          ? times[i0] + (pos - i0) * (times[i0 + 1] - times[i0])
          : times[i0];
      return { index: i0, time: t };
    });
    return {
      bpm,
      beats,
      found,
      typical: foundRates.length ? H._median(foundRates) : NaN,
      foundSec: (foundRates.length * hop) / fs,
    };
  },

  /**
   * Whole pipeline.
   * @param {ArrayLike<number>} vals - GSR in µS
   * @param {ArrayLike<number>} times - seconds
   * @param {number} fs - rows a second
   * @param {{speedMps?: ArrayLike<number>|null, motion?: import('../gps/motion_imu.mjs').MotionSummary|null}} [opts] -
   *   `speedMps`: per-sample GPS speed, NaN where unknown; windows whose median
   *   known speed is over MOVING_MPS are read as steps, all others as pulse.
   *   `motion`: Cardputer accelerometer/gyro summary (MotionImu.analyze); when
   *   present, real accelerometer steps drive `steps` (rate, beats, summary) and
   *   directly separate walking from still windows for the pulse finder even
   *   indoors without GPS.
   * @returns {{
   *   pulse: Float64Array, bpm: Float64Array, beats: Array<{index:number,time:number}>,
   *   summary: {bpm:number, foundSec:number, totalSec:number, movingSec:number, noSpeedSec:number},
   *   steps: {bpm: Float64Array, beats: Array<{index:number,time:number}>,
   *     summary: {bpm:number, foundSec:number, totalSec?:number, stepCount?:number, source?:'motion'|'gsr'}}
   * }}
   *   bpm/beats/summary are the pulse; noSpeedSec = pulse time with no GPS
   *   speed (or motion data) to show the walker was still. steps = footsteps
   *   from the motion sensor when present, else from the GSR ripple where GPS
   *   says the walker is moving.
   */
  analyse(vals, times, fs, opts = {}) {
    const H = HeartRate;
    const n = vals.length;
    const motion =
      opts.motion && opts.motion.valid?.length === n ? opts.motion : null;
    const motionSteps = motion ? H._motionSteps(motion, times, fs) : null;
    const noSteps = () => ({
      bpm: new Float64Array(n).fill(NaN),
      beats: [],
      summary: { bpm: NaN, foundSec: 0 },
    });
    const empty = {
      pulse: new Float64Array(n),
      bpm: new Float64Array(n).fill(NaN),
      beats: [],
      summary: {
        bpm: NaN,
        foundSec: 0,
        totalSec: n / (fs || 1),
        movingSec: motionSteps ? motionSteps.summary.foundSec : 0,
        noSpeedSec: 0,
      },
      steps: motionSteps || noSteps(),
    };
    if (
      !(fs >= H.MIN_SAMPLE_RATE) ||
      n < Math.round((H.WINDOW_SEC + H.FOUND_MIN_RUN_SEC) * fs)
    )
      return empty;

    const x = H.pulseWave(vals, fs);
    const speed =
      opts.speedMps && opts.speedMps.length === n ? opts.speedMps : null;
    // Whether the walker is moving (not still) over samples [a, b): prefer the
    // motion sensor when at least half the window has valid accelerometer data
    // (works indoors with no GPS) and require the device to actually be still
    // (`motion.isStill`) rather than merely "not in a walking bout" so device
    // handling, fidgeting, and shuffling are skipped too. Fall back to GPS
    // speed when motion data is absent. Prefix sums keep each query O(1).
    let motionValidPref = null;
    let motionStillPref = null;
    if (motion) {
      motionValidPref = new Int32Array(n + 1);
      motionStillPref = new Int32Array(n + 1);
      for (let i = 0; i < n; i++) {
        const v = motion.valid[i] ? 1 : 0;
        motionValidPref[i + 1] = motionValidPref[i] + v;
        motionStillPref[i + 1] =
          motionStillPref[i] + (v && motion.isStill[i] ? 1 : 0);
      }
    }
    const movingMemo = new Map();
    const motionWindowStats = (a, b) => {
      if (!motionValidPref) return { hasMotion: false, moving: false };
      const validCnt = motionValidPref[b] - motionValidPref[a];
      const stillCnt = motionStillPref[b] - motionStillPref[a];
      const hasMotion = validCnt >= (b - a) * H.MOTION_MIN_VALID_FRAC;
      return {
        hasMotion,
        moving: hasMotion && stillCnt / validCnt < H.MOTION_STILL_FRAC,
      };
    };
    const isMoving = (a, b) => {
      let m = movingMemo.get(a);
      if (m === undefined) {
        const mw = motionWindowStats(a, b);
        if (mw.hasMotion) {
          m = mw.moving;
        } else if (speed) {
          const known = [];
          for (let i = a; i < b; i++)
            if (Number.isFinite(speed[i])) known.push(speed[i]);
          m = known.length > 0 && H._median(known) > H.MOVING_MPS;
        } else {
          m = false;
        }
        movingMemo.set(a, m);
      }
      return m;
    };
    const win = H.analyseWindows(x, fs, motion || speed ? isMoving : undefined);
    if (win.length === 0) return { ...empty, pulse: x };
    const pulse = H._rhythm(x, times, fs, win);
    let movingCount = 0;
    for (const m of movingMemo.values()) if (m) movingCount++;
    const steps = motionSteps
      ? null
      : movingCount
        ? H._rhythm(
            x,
            times,
            fs,
            H.analyseWindows(x, fs, (a, b) => !isMoving(a, b)),
          )
        : null;

    // Pulse windows with neither motion data nor GPS speed: walking can't be
    // ruled out there, and footsteps beat at about the same rate as a pulse.
    const hop = Math.max(1, Math.round(H.HOP_SEC * fs));
    const W = Math.round(H.WINDOW_SEC * fs);
    let noSpeedCount = 0;
    for (let f = 0; f < win.length; f++) {
      if (!pulse.found[f]) continue;
      const s0 = Math.round(win[f].centre - (W - 1) / 2);
      let known = motionWindowStats(s0, s0 + W).hasMotion;
      if (!known && speed) {
        for (let i = s0; i < s0 + W && !known; i++)
          if (Number.isFinite(speed[i])) known = true;
      }
      if (!known) noSpeedCount++;
    }
    const hopSec = hop / fs;
    const totalSec = win.length * hopSec;
    return {
      pulse: x,
      bpm: pulse.bpm,
      beats: pulse.beats,
      summary: {
        bpm: pulse.typical,
        foundSec: pulse.foundSec,
        totalSec,
        movingSec: movingCount * hopSec,
        noSpeedSec: noSpeedCount * hopSec,
      },
      steps: motionSteps
        ? motionSteps
        : steps
          ? {
              bpm: steps.bpm,
              beats: steps.beats,
              summary: { bpm: steps.typical, foundSec: steps.foundSec },
            }
          : noSteps(),
    };
  },

  /**
   * Build the step rate curve (steps/min), step beats, and summary directly
   * from the Cardputer's accelerometer steps (`MotionImu.analyze`).
   * Smooths step intervals with a ±3 s centred median (same window as
   * `draw_route.py`) so the graph reads as a steady pace curve.
   * @param {import('../gps/motion_imu.mjs').MotionSummary} motion
   * @param {ArrayLike<number>} times
   * @param {number} fs
   * @private
   */
  _motionSteps(motion, times, fs) {
    const H = HeartRate;
    const n = times.length;
    const bpm = new Float64Array(n).fill(NaN);
    const rawSteps = motion.steps || [];

    // Valid walking step intervals (60–200 steps/min).
    const intervals = [];
    for (let s = 1; s < rawSteps.length; s++) {
      const dt = rawSteps[s].time - rawSteps[s - 1].time;
      if (dt >= H.MOTION_STEP_MIN_GAP_S && dt <= H.MOTION_STEP_MAX_GAP_S) {
        intervals.push({
          a: rawSteps[s - 1].index,
          b: rawSteps[s].index,
          midTime: 0.5 * (rawSteps[s - 1].time + rawSteps[s].time),
          rate: 60 / dt,
        });
      }
    }

    const winHalfS = H.MOTION_STEP_SMOOTH_HALF_S;
    const allRates = [];
    let lo = 0;
    let hi = 0;
    const buf = [];
    for (let k = 0; k < intervals.length; k++) {
      const tMid = intervals[k].midTime;
      while (lo < intervals.length && intervals[lo].midTime < tMid - winHalfS)
        lo++;
      while (hi < intervals.length && intervals[hi].midTime <= tMid + winHalfS)
        hi++;
      buf.length = 0;
      for (let j = lo; j < hi; j++) buf.push(intervals[j].rate);
      const smoothed = H._median(buf);
      const { a, b } = intervals[k];
      for (let i = a; i <= b; i++) {
        if (motion.valid[i] && !motion.isStill[i]) bpm[i] = smoothed;
      }
      allRates.push(smoothed);
    }

    let foundRows = 0;
    for (let i = 0; i < n; i++) if (Number.isFinite(bpm[i])) foundRows++;
    const foundSec = fs > 0 ? foundRows / fs : 0;
    const totalSec = fs > 0 ? n / fs : 0;
    const typical = allRates.length > 0 ? H._median(allRates) : NaN;
    const beats = rawSteps.map((s) => ({ index: s.index, time: s.time }));

    return {
      bpm,
      beats,
      summary: {
        bpm: typical,
        foundSec,
        totalSec,
        stepCount: rawSteps.length,
        source: /** @type {'motion'} */ ('motion'),
      },
    };
  },

  /**
   * Whether to warn that the typical rate may be footsteps: enough of the
   * found time had no GPS speed to show the walker was still.
   * @param {{foundSec:number, noSpeedSec:number}|null|undefined} summary
   */
  mayBeFootsteps(summary) {
    return (
      !!summary &&
      summary.foundSec > 0 &&
      summary.noSpeedSec >= HeartRate.FOOTSTEP_WARN_SHARE * summary.foundSec
    );
  },

  /**
   * Median. Reorders the array in place: it is only put in order around its
   * middle (see selectInPlace), which finds the same middle value several
   * times faster than sorting it all.
   * @param {number[]|Float64Array} a
   * @private
   */
  _median(a) {
    const n = a.length;
    if (n === 0) return 0;
    const m = n >> 1;
    if (onlyPlainNumbers(a)) {
      const upper = selectInPlace(a, m);
      if (n % 2) return upper;
      // a[0..m-1] now hold the m smallest values; the largest of them is the
      // lower middle value.
      let lower = a[0];
      for (let i = 1; i < m; i++) if (a[i] > lower) lower = a[i];
      return 0.5 * (lower + upper);
    }
    if (ArrayBuffer.isView(a)) a.sort();
    else a.sort((p, q) => p - q);
    return n % 2 ? a[m] : 0.5 * (a[m - 1] + a[m]);
  },

  /** The window background's running medians, here for the tests. @private */
  _runningMedians: runningMedians,
};

/**
 * Put the k-th smallest value of `a` at a[k], with every value before it no
 * larger and every value after it no smaller (Wirth's selection; the rest
 * stays unsorted). Returns a[k].
 * @param {number[]|Float64Array} a
 * @param {number} k
 */
function selectInPlace(a, k) {
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const pivot = a[k];
    let i = lo;
    let j = hi;
    do {
      while (a[i] < pivot) i++;
      while (pivot < a[j]) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    } while (i <= j);
    if (j < k) lo = i;
    if (k < i) hi = j;
  }
  return a[k];
}

/**
 * Medians of P over every other bin of [k0 - wh, k0 + wh] (kept inside
 * kmin..kmax), for k0 = kmin, kmin + step, ... up to kmax, into out[0], out[1], ...
 *
 * Neighbouring stretches share most of their bins, so one sorted list is
 * slid along: the bins that drop off the low end are taken out and the new
 * ones at the high end put in. A sorted list holds the same values in the
 * same order however it was built, so each median is exactly the one that
 * sorting the stretch afresh gives. P must hold no NaN or -0 (see
 * onlyPlainNumbers).
 * @param {Float64Array} P
 * @param {number} kmin
 * @param {number} kmax
 * @param {number} wh
 * @param {number} step
 * @param {Float64Array} out
 * @param {Float64Array} sorted - scratch, at least wh + 1 long
 */
function runningMedians(P, kmin, kmax, wh, step, out, sorted) {
  let count = 0;
  let first = 0; // first and last bin held in `sorted`
  let last = -1;
  for (let k0 = kmin, w = 0; k0 <= kmax; k0 += step, w++) {
    const a = Math.max(kmin, k0 - wh);
    const b = Math.min(kmax, k0 + wh);
    const end = b - ((b - a) & 1); // last of a, a + 2, ... not past b
    if (count === 0 || ((a - first) & 1) !== 0 || a > last) {
      // Start again: the first stretch, or the every-other-bin pattern has
      // moved over by one (when the low end stops being held at kmin).
      count = 0;
      for (let j = a; j <= end; j += 2) sorted[count++] = P[j];
      sorted.subarray(0, count).sort();
    } else {
      for (let j = first; j < a; j += 2)
        count = removeSorted(sorted, count, P[j]);
      for (let j = last + 2; j <= end; j += 2)
        count = insertSorted(sorted, count, P[j]);
    }
    first = a;
    last = end;
    const m = count >> 1;
    out[w] = count % 2 ? sorted[m] : 0.5 * (sorted[m - 1] + sorted[m]);
  }
}

/**
 * Take one copy of v out of sorted[0..count-1]; returns the new count.
 * @param {Float64Array} sorted
 * @param {number} count
 * @param {number} v - a value the list holds
 */
function removeSorted(sorted, count, v) {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo + 1; i < count; i++) sorted[i - 1] = sorted[i];
  return count - 1;
}

/**
 * Put v into sorted[0..count-1], keeping it in order; returns the new count.
 * @param {Float64Array} sorted
 * @param {number} count
 * @param {number} v
 */
function insertSorted(sorted, count, v) {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  for (let i = count; i > lo; i--) sorted[i] = sorted[i - 1];
  sorted[lo] = v;
  return count + 1;
}

/**
 * Whether every value is a number other than NaN and -0. Those two (and
 * non-numbers in a plain array) are where sorting and a select by `<` can
 * disagree (a typed array's sort puts NaN last and -0 before 0), so arrays
 * holding any of them are sorted in full, as before.
 * @param {number[]|Float64Array} a
 */
function onlyPlainNumbers(a) {
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (typeof v !== 'number' || Number.isNaN(v) || (v === 0 && 1 / v < 0))
      return false;
  }
  return true;
}
