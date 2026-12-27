/**
 * Accelerometer + gyroscope signal extraction for Cardputer recordings
 * (docs/motion_sensing.md, docs/findings/motion_walk_2026_11_29.md).
 *
 * Turns the six 10 Hz averages (`ax_mg, ay_mg, az_mg, gx_dps, gy_dps, gz_dps`)
 * into four physical quantities the GPS filter, track builder, and step
 * display can use:
 *
 *   1. Horizontal turning rate (`yawRateRadS`, anticlockwise from above):
 *      low-pass-smoothed gravity gives "up", and projecting the gyroscope onto
 *      that axis isolates left/right turning regardless of how the device is
 *      held (screen down, screen up, or tilted). Fast flips/handling are
 *      flagged (and padded by ±FLIP_PAD_S) via `turnValid = 0` so they never
 *      twist the track.
 *   2. Stillness (`isStill`): 1 s spread of `|a|` below 15 mg — right for 99 %
 *      of seconds on the real walk test, and catches stops immediately without
 *      waiting for GPS Doppler to settle.
 *   3. Walking steps & cadence (`steps`, `cadenceHz`, `isMoving`): band-pass
 *      filtered `|a|` (0.6–3.0 Hz) with parabolic sub-row peak timing, filtered
 *      to genuine walking bouts (at least MIN_WALK_STEPS consecutive steps,
 *      ignoring bumps during device flips).
 *   4. Self-calibrated walking speed (`speedMs`): step length learnt from
 *      good-GPS walking stretches (median of GPS speed / cadence), falling
 *      back to 0.72 m when there are too few good fixes.
 *
 * Standalone — no DOM, no Leaflet, no p5.
 */

import { GsrFilter } from '../signal/gsr_filter.mjs';
import { GeoUtils } from './geo_utils.mjs';

const DEG = Math.PI / 180;

/**
 * @typedef {object} MotionSummary
 * @property {Uint8Array} valid - 1 where motion readings are usable
 * @property {Uint8Array} turnValid - 1 where valid and not being flipped/handled
 * @property {Float64Array} amagG - total acceleration magnitude |a| in g
 * @property {Float64Array} yawRateRadS - horizontal turn rate, rad/s (anticlockwise from above)
 * @property {Float64Array} perpRateDps - angular rate perpendicular to gravity, deg/s
 * @property {Uint8Array} isStill - 1 when held still (1 s |a| std < STILL_STD_G)
 * @property {Uint8Array} isMoving - 1 during steady walking bouts
 * @property {Float64Array} cadenceHz - walking step frequency, steps/s (0 when not stepping)
 * @property {Array<{index: number, time: number, heightG: number}>} steps
 * @property {number} stepLengthM - calibrated (or default) step length, metres
 * @property {boolean} stepLengthCalibrated
 * @property {number} yawBiasDps - estimated gyro yaw zero-rate bias subtracted from yawRateRadS (deg/s)
 * @property {Float64Array} speedMs - IMU speed estimate (0 when still, cadence*stepLength when walking, NaN otherwise)
 * @property {Float64Array} madMg - 5 s Mean Amplitude Deviation of |a| in mg (physical effort, NaN where invalid)
 * @property {number} sampleRate
 */

export const MotionImu = {
  /** Low-pass cut-off (Hz) separating steady gravity from walking bounce. */
  GRAVITY_CUTOFF_HZ: 0.3,
  /** Low-pass cut-off (Hz) smoothing stride-cadence hand/body yaw sway while preserving turns. */
  YAW_CUTOFF_HZ: 0.7,
  /** Minimum valid motion rows needed before a recording is treated as motion-bearing. */
  MIN_VALID_ROWS: 10,
  /** Sliding window (s) for the stillness standard-deviation check. */
  STILL_WINDOW_S: 1.0,
  /** Sliding window (s) for Mean Amplitude Deviation (MAD) physical effort. */
  MAD_WINDOW_S: 5.0,
  /** 1 s std of |a| (in g) below which the device counts as still (15 mg at 10 Hz rows). */
  STILL_STD_G: 0.015,
  /** Walking-step band-pass edges (Hz). */
  STEP_LO_HZ: 0.6,
  STEP_HI_HZ: 3.0,
  /** Minimum band-passed step peak height (g) for 10 Hz averaged rows. */
  STEP_MIN_G: 0.08,
  /** Shortest plausible gap between steps (s) — 200 steps/min ceiling. */
  STEP_MIN_GAP_S: 0.3,
  /** Longest gap between steps (s) that still counts as continuous walking. */
  STEP_MAX_GAP_S: 1.0,
  /** Minimum consecutive steps to count as a walking bout (filters out isolated knocks/pickups). */
  MIN_WALK_STEPS: 3,
  /** Default step length (m) when GPS cannot calibrate it. */
  DEFAULT_STEP_LENGTH_M: 0.72,
  /** Plausible human walking step-length bounds (m) for self-calibration. */
  MIN_STEP_LENGTH_M: 0.4,
  MAX_STEP_LENGTH_M: 1.2,
  /** Minimum good-GPS walking rows needed to trust the self-calibrated step length. */
  MIN_CAL_SAMPLES: 15,
  /** Off-vertical turn rate (deg/s) above which the device is being flipped/handled. */
  FLIP_PERP_DPS: 80,
  /** Horizontal turn rate (deg/s) above which the device is being spun in-hand, not walked. */
  MAX_WALK_YAW_DPS: 180,
  /** Minimum magnitude (g) of the 0.3 Hz smoothed gravity vector; drops below this mid-flip. */
  MIN_GRAVITY_MAG_G: 0.7,
  /** Padding (s) either side of a flip/handling row to exclude 0.3 Hz gravity-filter transients. */
  FLIP_PAD_S: 0.5,
  /** Minimum fraction of valid turn samples in a fix interval to use gyro rotation. */
  MIN_TURN_VALID_FRAC: 0.7,
  /** Weight given to non-still, non-stepping rows (fidgeting/shuffling) in gap moving time. */
  NEITHER_MOVE_WEIGHT: 0.15,
  /** In weak GPS signal, a fix this long (s) from any walking step counts as standing (_noStepMask). */
  STAND_NO_STEP_S: 2.0,
  /** hAcc (m) above which the signal is weak enough for that rule. */
  STAND_MIN_HACC_M: 3.0,
  /** Doppler speed (m/s) from which that rule stops applying: a bus or train takes no steps either. */
  STAND_MAX_SPEED_MS: 1.0,
  /** Minimum straight good-GPS windows needed to estimate gyro yaw zero-rate bias. */
  MIN_YAW_BIAS_SAMPLES: 30,
  /** Maximum plausible BMI270 gyro yaw zero-rate bias (deg/s). */
  MAX_YAW_BIAS_DPS: 5.0,

  /**
   * Extract horizontal turning, stillness, steps and speed from a track's
   * 10 Hz raw rows. Returns null when the track has no usable motion data.
   *
   * @param {Array<GSRRow>} raw
   * @param {number} [sampleRate=10]
   * @returns {MotionSummary|null}
   */
  analyze(raw, sampleRate = 10) {
    const n = raw ? raw.length : 0;
    if (n < this.MIN_VALID_ROWS) return null;

    const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 10;
    const unpacked = this._unpackAndFill(raw);
    if (!unpacked) return null;

    const { ax, ay, az, gx, gy, gz, valid } = unpacked;
    const amagG = new Float64Array(n);
    for (let k = 0; k < n; k++) amagG[k] = Math.hypot(ax[k], ay[k], az[k]);

    const { yawRateRadS, perpRateDps, turnValid } = this._computeYaw(
      ax,
      ay,
      az,
      gx,
      gy,
      gz,
      valid,
      fs,
    );
    const yawBiasDps = this._calibrateYawBias(raw, yawRateRadS, turnValid);
    if (yawBiasDps !== 0) {
      const biasRadS = yawBiasDps * DEG;
      for (let k = 0; k < n; k++) {
        if (turnValid[k]) yawRateRadS[k] -= biasRadS;
      }
    }
    const isStill = this._computeStillness(amagG, valid, fs);
    const madMg = this._computeMad(amagG, valid, fs);
    const rawSteps = this._detectSteps(amagG, raw, valid, turnValid, fs);
    const { steps, cadenceHz, isMoving } = this._buildWalkBouts(
      rawSteps,
      valid,
      isStill,
      n,
    );
    const { stepLengthM, calibrated } = this._calibrateStepLength(
      raw,
      cadenceHz,
      isMoving,
    );

    const speedMs = new Float64Array(n);
    speedMs.fill(NaN);
    for (let k = 0; k < n; k++) {
      if (!valid[k]) continue;
      if (isStill[k]) {
        speedMs[k] = 0;
      } else if (isMoving[k] && cadenceHz[k] > 0) {
        speedMs[k] = cadenceHz[k] * stepLengthM;
      }
    }

    return {
      valid,
      turnValid,
      amagG,
      yawRateRadS,
      perpRateDps,
      isStill,
      isMoving,
      cadenceHz,
      steps,
      stepLengthM,
      stepLengthCalibrated: calibrated,
      yawBiasDps,
      speedMs,
      madMg,
      sampleRate: fs,
    };
  },

  /**
   * Unpack motion columns into typed arrays (accel in g, gyro in deg/s).
   * Rows with empty motion cells (the sensor's memory overflowed during a
   * hold-up; docs/csv_schema.md "Motion Columns") stay invalid: those
   * readings are lost, so nothing is copied in. Their accel is filled only so
   * the gravity and step filters run on without a jump: a straight line
   * between the valid rows either side, or the nearest valid row's value at
   * the start or end of the recording. Gyro stays 0.
   * @private
   */
  _unpackAndFill(raw) {
    const n = raw.length;
    const ax = new Float64Array(n);
    const ay = new Float64Array(n);
    const az = new Float64Array(n);
    const gx = new Float64Array(n);
    const gy = new Float64Array(n);
    const gz = new Float64Array(n);
    const valid = new Uint8Array(n);

    let rawValidCount = 0;
    for (let i = 0; i < n; i++) {
      const r = raw[i];
      if (
        Number.isFinite(r.ax_mg) &&
        Number.isFinite(r.ay_mg) &&
        Number.isFinite(r.az_mg) &&
        Number.isFinite(r.gx_dps) &&
        Number.isFinite(r.gy_dps) &&
        Number.isFinite(r.gz_dps)
      ) {
        ax[i] = r.ax_mg * 0.001;
        ay[i] = r.ay_mg * 0.001;
        az[i] = r.az_mg * 0.001;
        gx[i] = r.gx_dps;
        gy[i] = r.gy_dps;
        gz[i] = r.gz_dps;
        valid[i] = 1;
        rawValidCount++;
      }
    }
    if (rawValidCount < this.MIN_VALID_ROWS) return null;

    // Linearly bridge interior gaps (and hold endpoints at edges) so the
    // 0.3 Hz gravity filter and 0.6–3.0 Hz step band-pass see no step jump.
    this._bridgeGaps([ax, ay, az], valid);
    return { ax, ay, az, gx, gy, gz, valid };
  },

  /**
   * Fill masked-out (`!mask[i]`) spans in-place across one or more parallel
   * typed arrays: linear interpolation for interior gaps, nearest valid value
   * for leading/trailing spans.
   * @private
   */
  _bridgeGaps(arrays, mask) {
    const n = mask.length;
    let i = 0;
    while (i < n) {
      if (mask[i]) {
        i++;
        continue;
      }
      const gapStart = i;
      while (i < n && !mask[i]) i++;
      const gapEnd = i;
      if (gapStart > 0 && gapEnd < n) {
        const a0 = gapStart - 1;
        const span = gapEnd - a0;
        for (const arr of arrays) {
          const v0 = arr[a0];
          const dv = arr[gapEnd] - v0;
          for (let k = gapStart; k < gapEnd; k++) {
            arr[k] = v0 + ((k - a0) / span) * dv;
          }
        }
      } else {
        const src = gapStart > 0 ? gapStart - 1 : gapEnd < n ? gapEnd : -1;
        if (src >= 0) {
          for (const arr of arrays) {
            const v = arr[src];
            for (let k = gapStart; k < gapEnd; k++) arr[k] = v;
          }
        }
      }
    }
  },

  /**
   * Project gyro onto the 0.3 Hz low-pass gravity ("up") vector for horizontal
   * turning (rad/s, anticlockwise from above), and mask out flips/handling
   * with ±FLIP_PAD_S padding so filter transients never leak fake yaw.
   * @private
   */
  _computeYaw(ax, ay, az, gx, gy, gz, valid, fs) {
    const n = ax.length;
    const uxRaw = GsrFilter.applyZeroPhaseButterworth(
      ax,
      this.GRAVITY_CUTOFF_HZ,
      2,
      fs,
    );
    const uyRaw = GsrFilter.applyZeroPhaseButterworth(
      ay,
      this.GRAVITY_CUTOFF_HZ,
      2,
      fs,
    );
    const uzRaw = GsrFilter.applyZeroPhaseButterworth(
      az,
      this.GRAVITY_CUTOFF_HZ,
      2,
      fs,
    );

    const yawRateRadS = new Float64Array(n);
    const perpRateDps = new Float64Array(n);
    const turnValid = new Uint8Array(n);
    const flipMask = new Uint8Array(n);

    for (let k = 0; k < n; k++) {
      if (!valid[k]) continue;
      const mag = Math.hypot(uxRaw[k], uyRaw[k], uzRaw[k]);
      if (!(mag > 0.2)) {
        flipMask[k] = 1;
        continue;
      }
      const ux = uxRaw[k] / mag;
      const uy = uyRaw[k] / mag;
      const uz = uzRaw[k] / mag;
      const yawDps = gx[k] * ux + gy[k] * uy + gz[k] * uz;
      const perp = Math.hypot(
        gx[k] - yawDps * ux,
        gy[k] - yawDps * uy,
        gz[k] - yawDps * uz,
      );
      perpRateDps[k] = perp;
      if (
        mag < this.MIN_GRAVITY_MAG_G ||
        perp > this.FLIP_PERP_DPS ||
        Math.abs(yawDps) > this.MAX_WALK_YAW_DPS
      ) {
        flipMask[k] = 1;
      } else {
        yawRateRadS[k] = yawDps * DEG;
        turnValid[k] = 1;
      }
    }

    const flipPad = Math.max(1, Math.round(this.FLIP_PAD_S * fs));
    for (let k = 0; k < n; k++) {
      if (!flipMask[k]) continue;
      const lo = Math.max(0, k - flipPad);
      const hi = Math.min(n - 1, k + flipPad);
      for (let j = lo; j <= hi; j++) {
        turnValid[j] = 0;
        yawRateRadS[j] = 0;
      }
    }

    // Zero-phase low-pass filter on yawRateRadS to remove stride-frequency
    // (~0.9–1.0 Hz) body/hand yaw sway while preserving real walking turns and
    // their full angle integral. Bridge invalid/flip spans linearly first so
    // masked zeros never smear into valid neighbours.
    let validTurnCount = 0;
    for (let k = 0; k < n; k++) {
      if (turnValid[k]) validTurnCount++;
    }
    if (
      validTurnCount >= 5 &&
      this.YAW_CUTOFF_HZ > 0 &&
      this.YAW_CUTOFF_HZ < fs * 0.45
    ) {
      const bridged = new Float64Array(yawRateRadS);
      this._bridgeGaps([bridged], turnValid);
      const smoothed = GsrFilter.applyZeroPhaseButterworth(
        bridged,
        this.YAW_CUTOFF_HZ,
        2,
        fs,
      );
      for (let k = 0; k < n; k++) {
        yawRateRadS[k] = turnValid[k] ? smoothed[k] : 0;
      }
    }

    return { yawRateRadS, perpRateDps, turnValid };
  },

  /** True when a GPS fix has good enough hAcc or HDOP for IMU calibration. */
  _hasGoodGpsQuality(r) {
    const hasHacc = GeoUtils.isKnownHacc(r.hacc);
    if (hasHacc) return r.hacc <= 6.0;
    return Number.isFinite(r.hdop) && r.hdop > 0 && r.hdop <= 2.5;
  },

  /**
   * Estimate persistent gyro yaw zero-rate bias (deg/s) by comparing
   * integrated IMU yaw against GPS course changes over straight, steady,
   * good-GPS ~1 s walking windows. Returns 0 when too few windows exist.
   * @private
   */
  _calibrateYawBias(raw, yawRateRadS, turnValid) {
    const goodFixes = [];
    for (let k = 0; k < raw.length; k++) {
      const r = raw[k];
      if (!r._isGpsFix) continue;
      if (!Number.isFinite(r.speedKts) || !Number.isFinite(r.course)) continue;
      const speedMs = r.speedKts * GeoUtils.KNOTS_TO_MS;
      if (speedMs < 0.8 || speedMs > 3.5) continue;
      if (!this._hasGoodGpsQuality(r)) continue;
      goodFixes.push(k);
    }
    if (goodFixes.length < 2) return 0;

    const errs = [];
    let j = 0;
    for (let i = 0; i < goodFixes.length; i++) {
      const idx0 = goodFixes[i];
      const t0 = raw[idx0].time;
      while (j < goodFixes.length && raw[goodFixes[j]].time - t0 < 0.9) j++;
      if (j >= goodFixes.length) break;
      const idx1 = goodFixes[j];
      const dt = raw[idx1].time - t0;
      if (dt > 1.5) continue;

      let dCourse = raw[idx1].course - raw[idx0].course;
      while (dCourse > 180) dCourse -= 360;
      while (dCourse < -180) dCourse += 360;
      if (Math.abs(dCourse) >= 5) continue;

      let allValid = true;
      let imuDeg = 0;
      for (let k = idx0 + 1; k <= idx1; k++) {
        if (!turnValid[k]) {
          allValid = false;
          break;
        }
        const stepDt = Math.max(0, raw[k].time - raw[k - 1].time);
        imuDeg += (yawRateRadS[k] / DEG) * stepDt;
      }
      if (!allValid) continue;

      const gpsAnticlockDeg = -dCourse;
      errs.push((imuDeg - gpsAnticlockDeg) / dt);
    }

    if (errs.length < this.MIN_YAW_BIAS_SAMPLES) return 0;
    errs.sort((a, b) => a - b);
    const bias = errs[errs.length >> 1];
    return Math.max(
      -this.MAX_YAW_BIAS_DPS,
      Math.min(this.MAX_YAW_BIAS_DPS, bias),
    );
  },

  /**
   * Stillness mask: centred 1 s sliding standard deviation of |a| < STILL_STD_G.
   * @private
   */
  _computeStillness(amagG, valid, fs) {
    const n = amagG.length;
    const isStill = new Uint8Array(n);
    const halfWin = Math.max(1, Math.round((this.STILL_WINDOW_S * fs) / 2));
    const pref = new Float64Array(n + 1);
    const pref2 = new Float64Array(n + 1);
    const prefValid = new Int32Array(n + 1);
    for (let k = 0; k < n; k++) {
      // Shift around 1 g before squaring so prefix sums stay small on long walks.
      const v = valid[k] ? amagG[k] - 1 : 0;
      pref[k + 1] = pref[k] + v;
      pref2[k + 1] = pref2[k] + v * v;
      prefValid[k + 1] = prefValid[k] + valid[k];
    }
    for (let k = 0; k < n; k++) {
      if (!valid[k]) continue;
      const lo = Math.max(0, k - halfWin);
      const hi = Math.min(n, k + halfWin + 1);
      const cnt = prefValid[hi] - prefValid[lo];
      if (cnt < 3) continue;
      const mean = (pref[hi] - pref[lo]) / cnt;
      const variance = Math.max(0, (pref2[hi] - pref2[lo]) / cnt - mean * mean);
      if (Math.sqrt(variance) < this.STILL_STD_G) isStill[k] = 1;
    }
    return isStill;
  },

  /**
   * Physical effort (Mean Amplitude Deviation, Vähä-Ypyä et al. 2015):
   * centred MAD_WINDOW_S sliding mean of `||a| - localMean(|a|)|`, in mg.
   * Immune to gravity and per-axis accelerometer offset (~1.027 g at rest).
   * @private
   */
  _computeMad(amagG, valid, fs) {
    const n = amagG.length;
    const madMg = new Float64Array(n);
    madMg.fill(NaN);
    const halfWin = Math.max(1, Math.round((this.MAD_WINDOW_S * fs) / 2));
    const pref = new Float64Array(n + 1);
    const prefValid = new Int32Array(n + 1);
    for (let k = 0; k < n; k++) {
      pref[k + 1] = pref[k] + (valid[k] ? amagG[k] : 0);
      prefValid[k + 1] = prefValid[k] + valid[k];
    }
    for (let k = 0; k < n; k++) {
      if (!valid[k]) continue;
      const lo = Math.max(0, k - halfWin);
      const hi = Math.min(n, k + halfWin + 1);
      const cnt = prefValid[hi] - prefValid[lo];
      if (cnt < 3) continue;
      const mean = (pref[hi] - pref[lo]) / cnt;
      let devSum = 0;
      for (let j = lo; j < hi; j++) {
        if (valid[j]) devSum += Math.abs(amagG[j] - mean);
      }
      madMg[k] = (devSum / cnt) * 1000;
    }
    return madMg;
  },

  /**
   * Detect candidate step peaks from |a| using a zero-phase [0.6, 3.0] Hz
   * band-pass and parabolic sub-row peak interpolation. Peaks during device
   * flips (`!turnValid`) are ignored so picking up / flipping the Cardputer
   * doesn't register as footsteps.
   * @private
   */
  _detectSteps(amagG, raw, valid, turnValid, fs) {
    const n = amagG.length;
    if (n < 5) return [];
    const lpHi = GsrFilter.applyZeroPhaseButterworth(
      amagG,
      this.STEP_HI_HZ,
      2,
      fs,
    );
    const lpLo = GsrFilter.applyZeroPhaseButterworth(
      lpHi,
      this.STEP_LO_HZ,
      2,
      fs,
    );
    const band = new Float64Array(n);
    for (let k = 0; k < n; k++) band[k] = lpHi[k] - lpLo[k];

    const minDist = Math.max(1, Math.floor(this.STEP_MIN_GAP_S * fs));
    const candidates = [];
    for (let k = 1; k < n - 1; k++) {
      if (!valid[k] || !turnValid[k]) continue;
      const y = band[k];
      if (y >= this.STEP_MIN_G && y >= band[k - 1] && y > band[k + 1]) {
        candidates.push(k);
      }
    }

    // Greedy non-maximum suppression by peak height within minDist samples
    // (matches scipy.signal.find_peaks distance behaviour: peaks must be at
    // least minDist samples apart, so block minDist - 1 on each side).
    const order = candidates.slice().sort((a, b) => band[b] - band[a]);
    const blocked = new Uint8Array(n);
    const pad = minDist - 1;
    const kept = [];
    for (const idx of order) {
      if (blocked[idx]) continue;
      kept.push(idx);
      const lo = Math.max(0, idx - pad);
      const hi = Math.min(n - 1, idx + pad);
      for (let j = lo; j <= hi; j++) blocked[j] = 1;
    }
    kept.sort((a, b) => a - b);

    const steps = new Array(kept.length);
    for (let s = 0; s < kept.length; s++) {
      const k = kept[s];
      const yL = band[k - 1];
      const y0 = band[k];
      const yR = band[k + 1];
      const denom = yL - 2 * y0 + yR;
      let delta = 0;
      if (Math.abs(denom) > 1e-12) {
        delta = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
      }
      let peakTime = raw[k].time;
      if (delta > 0 && k + 1 < n) {
        peakTime += delta * (raw[k + 1].time - raw[k].time);
      } else if (delta < 0 && k - 1 >= 0) {
        peakTime += delta * (raw[k].time - raw[k - 1].time);
      }
      steps[s] = { index: k, time: peakTime, heightG: y0 };
    }
    return steps;
  },

  /**
   * Group candidate step peaks into genuine walking bouts (at least
   * MIN_WALK_STEPS consecutive steps spaced within [STEP_MIN_GAP_S,
   * STEP_MAX_GAP_S]). Drops isolated knocks or pickup bumps.
   * @private
   */
  _buildWalkBouts(rawSteps, valid, isStill, n) {
    const cadenceHz = new Float64Array(n);
    const isMoving = new Uint8Array(n);
    const keptSteps = [];

    let start = 0;
    while (start < rawSteps.length) {
      let end = start + 1;
      while (end < rawSteps.length) {
        const dt = rawSteps[end].time - rawSteps[end - 1].time;
        if (dt < this.STEP_MIN_GAP_S || dt > this.STEP_MAX_GAP_S) break;
        end++;
      }
      if (end - start >= this.MIN_WALK_STEPS) {
        for (let s = start; s < end; s++) keptSteps.push(rawSteps[s]);
        for (let s = start + 1; s < end; s++) {
          const dt = rawSteps[s].time - rawSteps[s - 1].time;
          const cad = 1 / dt;
          const a = rawSteps[s - 1].index;
          const b = rawSteps[s].index;
          for (let k = a; k <= b; k++) {
            if (valid[k] && !isStill[k]) {
              cadenceHz[k] = cad;
              isMoving[k] = 1;
            }
          }
        }
      }
      start = end;
    }

    return { steps: keptSteps, cadenceHz, isMoving };
  },

  /**
   * Learn the walker's step length from stretches where GPS quality is good
   * and walking steps are steady. Falls back to DEFAULT_STEP_LENGTH_M.
   * @private
   */
  _calibrateStepLength(raw, cadenceHz, isMoving) {
    const ratios = [];
    for (let k = 0; k < raw.length; k++) {
      if (!isMoving[k] || !(cadenceHz[k] >= 1.0)) continue;
      const r = raw[k];
      if (!r._isGpsFix) continue;
      if (!Number.isFinite(r.speedKts)) continue;
      const speedMs = r.speedKts * GeoUtils.KNOTS_TO_MS;
      if (speedMs < 0.6 || speedMs > 3.0) continue;
      if (!this._hasGoodGpsQuality(r)) continue;
      const len = speedMs / cadenceHz[k];
      if (len >= this.MIN_STEP_LENGTH_M && len <= this.MAX_STEP_LENGTH_M) {
        ratios.push(len);
      }
    }
    if (ratios.length < this.MIN_CAL_SAMPLES) {
      return { stepLengthM: this.DEFAULT_STEP_LENGTH_M, calibrated: false };
    }
    ratios.sort((a, b) => a - b);
    return {
      stepLengthM: ratios[ratios.length >> 1],
      calibrated: true,
    };
  },

  /**
   * Integrate horizontal yaw change (radians, anticlockwise from above) across
   * raw rows `(idxA, idxB]`. Invalid/flipped rows contribute 0 (never scaled
   * up from valid rows, so a brief flip doesn't magnify a real turn).
   *
   * @param {MotionSummary} motion
   * @param {Array<GSRRow>} raw
   * @param {number} idxA
   * @param {number} idxB
   */
  integrateYaw(motion, raw, idxA, idxB) {
    if (!motion || idxB <= idxA) {
      return { dTheta: 0, valid: false, validFrac: 0 };
    }
    let dTheta = 0;
    let totalDt = 0;
    let validDt = 0;
    for (let k = idxA + 1; k <= idxB; k++) {
      const dt = Math.max(0, raw[k].time - raw[k - 1].time);
      totalDt += dt;
      if (motion.turnValid[k]) {
        dTheta += motion.yawRateRadS[k] * dt;
        validDt += dt;
      }
    }
    const validFrac = totalDt > 0 ? validDt / totalDt : 0;
    if (validFrac < this.MIN_TURN_VALID_FRAC) {
      return { dTheta: 0, valid: false, validFrac };
    }
    return { dTheta, valid: true, validFrac };
  },

  /**
   * Estimate effective moving time (s) across raw rows `(idxA, idxB]`:
   * walking-bout rows count 1.0, still rows count 0, and non-still/non-walking
   * rows (shuffling, handling) count `NEITHER_MOVE_WEIGHT`. Returns NaN when
   * fewer than `MIN_TURN_VALID_FRAC` of the span has valid motion readings.
   */
  integrateMoveTime(motion, raw, idxA, idxB) {
    if (!motion || idxB <= idxA) return NaN;
    let totalDt = 0;
    let validDt = 0;
    let moveDt = 0;
    for (let k = idxA + 1; k <= idxB; k++) {
      const dt = Math.max(0, raw[k].time - raw[k - 1].time);
      totalDt += dt;
      if (motion.valid[k]) {
        validDt += dt;
        if (motion.isMoving[k]) moveDt += dt;
        else if (!motion.isStill[k]) moveDt += this.NEITHER_MOVE_WEIGHT * dt;
      }
    }
    if (!(totalDt > 0) || validDt / totalDt < this.MIN_TURN_VALID_FRAC) {
      return NaN;
    }
    return moveDt;
  },

  /**
   * Rows with no walking step within STAND_NO_STEP_S either side (1 = none).
   * Steps can't be seen where readings are missing or the device is being
   * turned over (`!turnValid`), so a row is 0 unless at least
   * MIN_TURN_VALID_FRAC of that time could have shown one.
   * @private
   */
  _noStepMask(motion) {
    const n = motion.turnValid.length;
    const pad = Math.round(this.STAND_NO_STEP_S * motion.sampleRate);
    const steps = new Int32Array(n + 1);
    const seen = new Int32Array(n + 1);
    for (const step of motion.steps) steps[step.index + 1] = 1;
    for (let k = 0; k < n; k++) {
      steps[k + 1] += steps[k];
      seen[k + 1] = seen[k] + motion.turnValid[k];
    }
    const mask = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const lo = Math.max(0, k - pad);
      const hi = Math.min(n, k + pad + 1);
      if (
        steps[hi] === steps[lo] &&
        seen[hi] - seen[lo] >= this.MIN_TURN_VALID_FRAC * (hi - lo)
      ) {
        mask[k] = 1;
      }
    }
    return mask;
  },

  /**
   * Attach per-fix IMU quantities (`dTheta`, `imuMoveDt`, `imuStill`,
   * `imuMoving`) to a list of fixes from `GpsPipeline.collectFixes`.
   * Returns a new array; input is untouched.
   *
   * `imuStill` is set while the device is held still (`motion.isStill`), and
   * also, in weak signal only, while the walker takes no steps: in a shop the
   * hands keep moving, so the device is rarely still, and the GPS wander
   * would be drawn as walking.
   *
   * @param {Array<GSRFix>} fixes
   * @param {Array<GSRRow>} raw
   * @param {MotionSummary|null} motion
   * @returns {Array<GSRFix>}
   */
  enrichFixes(fixes, raw, motion) {
    if (!motion || !fixes || fixes.length === 0) return fixes;
    const noStep = this._noStepMask(motion);
    const out = new Array(fixes.length);
    for (let i = 0; i < fixes.length; i++) {
      const f = fixes[i];
      const idx = f.origIdx;
      let dTheta = 0;
      let imuMoveDt = NaN;
      if (i > 0) {
        const prevIdx = fixes[i - 1].origIdx;
        const turn = this.integrateYaw(motion, raw, prevIdx, idx);
        if (turn.valid) dTheta = turn.dTheta;
        imuMoveDt = this.integrateMoveTime(motion, raw, prevIdx, idx);
      }
      const standing =
        noStep[idx] === 1 &&
        GeoUtils.isKnownHacc(f.hacc) &&
        f.hacc > this.STAND_MIN_HACC_M &&
        f.speedKts * GeoUtils.KNOTS_TO_MS < this.STAND_MAX_SPEED_MS;
      out[i] = {
        ...f,
        dTheta,
        imuMoveDt,
        imuStill: motion.isStill[idx] === 1 || standing,
        imuMoving: motion.isMoving[idx] === 1,
      };
    }
    return out;
  },
};
