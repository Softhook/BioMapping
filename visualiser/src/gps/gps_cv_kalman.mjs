/**
 * Constant-velocity Kalman filter + Rauch-Tung-Striebel smoother for GPS
 * tracks — the app's GPS filter (docs/gps_filtering_pipeline.md §3.2).
 *
 * Model (Bar-Shalom, Li & Kirubarajan, "Estimation with Applications to
 * Tracking and Navigation", §6.2 — continuous white-noise acceleration):
 *   state      x = [e, n, vE, vN] in metres / m·s⁻¹ on a local flat
 *              east/north plane around the first fix
 *   transition F = [I  dt·I; 0  I]
 *   process    Q = q·[dt³/3·I  dt²/2·I; dt²/2·I  dt·I]   (q in m²/s³)
 *   measured   position fix (per-fix noise from hAcc / DOP —
 *              measurementVarianceM2) and the chip's Doppler speed +
 *              course as a velocity vector.
 *
 * On Cardputer recordings the motion sensor adds two things (motion_imu.mjs
 * attaches them to each fix):
 *   - turning: the gyro's turn since the previous fix (dTheta) rotates the
 *     predicted velocity, and the position follows the matching arc, so F
 *     becomes [I  B; 0  R] (_fillF). With no turn it is the F above. The
 *     smoother uses the same F.
 *   - stillness: while the device is held still, a tight zero velocity
 *     (ZUPT_SIGMA_MS) is applied after the Doppler reading. It passes the
 *     same gate, so on a smooth bus ride, where Doppler says moving, it is
 *     rejected.
 *
 * The chip logs 4 fixes a second, already smoothed by its own navigation
 * filter, so neighbouring fixes share most of their error. Treating each as
 * independent makes the filter far too sure of itself: it then gates out the
 * chip's own corrections and has to restart. Each fix's noise is therefore
 * scaled by NOISE_CORR_S / (spacing to the previous fix), so one
 * NOISE_CORR_S-long run of fixes carries the weight of one independent fix —
 * the usual variance-inflation treatment of time-correlated measurement
 * noise. 3 s was chosen on the real walks, scored by distance to the nearest
 * mapped street: it removed every restart spike on the u-blox tracks.
 *
 * Each measurement passes a χ² innovation gate (2 DOF, 99.73 %) before it is
 * used; a rejected one is simply skipped, the standard treatment. Because the
 * prediction carries velocity, a multipath jump sideways of the direction of
 * travel stands out even when its own reported speed looks plausible, and a
 * signal gap needs no special handling — the prediction walks on at the last
 * speed and its uncertainty grows as dt³.
 *
 * When every position fix for RESET_AFTER_S has been rejected, the filter
 * has lost the track (a real jump it cannot explain), so it restarts — from
 * the first of those rejected fixes, so the jump is drawn where it happened
 * rather than RESET_AFTER_S late. A signal gap longer than RESET_GAP_S
 * starts a new stretch of rejected fixes, so a lone bad fix before a gap is
 * never where the track restarts. The wait is in seconds, not fixes: a
 * multipath burst off buildings lasts seconds, and restarting after a few
 * fixes drew the whole burst (docs/findings/gps_filter_review.md §1). A stretch still
 * running when the walk ends cannot be waited out, so there RESET_AT_END_S
 * of rejected fixes is enough: a jump in the walk's last seconds is followed
 * to the end, while a moment of bad signal as it ends is still skipped. The
 * smoother runs separately on each stretch between restarts.
 *
 * Stops are pinned before filtering: the fixes of a stop are all moved to
 * its mean position. The chip's own position drifts several metres over a
 * long stop while its speed stays near zero, and the filter alone reads that
 * slow drift as slow movement (biomap_032b: a 3½-minute stop drew a 10 m
 * loop). Treating the zero speed as a tight velocity measurement instead
 * still left a 4 m line. The stop rule follows the receiver's own "static
 * hold" (u-blox M10 integration manual §2.2.5), done here afterwards so the
 * dot is the mean of the whole stop rather than wherever the stop began, and
 * the raw recording keeps its wander:
 *   - a stop starts when the Doppler speed is ≤ STOP_SPEED_KTS, and only
 *     ends when it rises above STOP_EXIT_KTS (2×, as the chip does) — so a
 *     shuffle does not split one stop into two dots;
 *   - it also ends when the fixes move more than STOP_MOVE_M within
 *     STOP_MOVE_WINDOW_S (walking off slower than the chip's speed shows:
 *     032b's first 30 s), cut back to where that movement began, or a fix
 *     strays STOP_MAX_DIST_M from the stop's mean (a safety net);
 *   - only stops lasting STOP_MIN_S are pinned (the chip's "wait" stage), so
 *     slow walking is never pinned in short steps.
 * Values chosen on the u-blox walks: none changed the street distance;
 * exiting at 3× pinned real walking, 1.5 m / 5 s split real stops.
 * With the motion sensor, a fix taken during walking steps never counts as
 * stopped, and one taken while the device is held still counts as stopped
 * up to STOP_EXIT_KTS, or with no speed at all. Without it, fixes without a
 * speed are never pinned.
 */

import { GeoUtils } from './geo_utils.mjs';

const DEG = Math.PI / 180;

export const GpsCvKalman = {
  /** Position variance (m²) at DOP 1, for fixes without an hAcc reading. */
  DOP_BASE_VARIANCE_M2: 10,
  /** Acceleration noise density (m²/s³) at walking pace (maxSpeed 3 m/s). */
  ACCEL_PSD_WALK: 0.5,
  /** 1σ error of the chip's Doppler speed (m/s). */
  SPEED_SIGMA_MS: 0.3,
  /** 1σ error of the chip's course (rad) once moving. */
  COURSE_SIGMA_RAD: 15 * DEG,
  /** Below this speed (m/s) the course is noise: only "about this slow" is used. */
  COURSE_MIN_SPEED_MS: 0.6,
  /** 1σ velocity uncertainty (m/s) at the start when no Doppler is available. */
  INIT_SPEED_SIGMA_MS: 3.0,
  /** 1σ velocity error (m/s) for an IMU zero-velocity update (ZUPT) while still. */
  ZUPT_SIGMA_MS: 0.15,
  /** χ² threshold, 2 DOF at 99.73 % (the 3σ equivalent). */
  GATE_CHI2: 11.83,
  /** Time (s) of nothing but rejected position fixes after which the filter restarts. */
  RESET_AFTER_S: 10,
  /** A gap (s) between two rejected fixes after which they count as separate stretches. */
  RESET_GAP_S: 1,
  /** As RESET_AFTER_S, for a stretch still running when the walk ends. */
  RESET_AT_END_S: 2,
  /** Time (s) over which consecutive fixes' errors count as one — see header. */
  NOISE_CORR_S: 3,
  /** Doppler speed (knots, ≈ 0.26 m/s) at or below which a fix counts as stopped. */
  STOP_SPEED_KTS: 0.5,
  /** Shortest stop (s, first to last fix) that is pinned to one position. */
  STOP_MIN_S: 5,
  /** Once stopped, the speed (knots) the chip must exceed to end the stop. */
  STOP_EXIT_KTS: 1.0,
  /** A fix further than this (m) from the stop's mean position ends the stop. */
  STOP_MAX_DIST_M: 10,
  /** Moving more than STOP_MOVE_M (m) within STOP_MOVE_WINDOW_S (s) ends a stop. */
  STOP_MOVE_M: 2,
  STOP_MOVE_WINDOW_S: 5,
  /** Minimum GPS gap (s) before IMU moving-time scales the Kalman prediction. */
  IMU_GAP_MIN_S: 10.0,
  /** Floor on effective moving time (s) for an IMU-scaled gap prediction (leaves ~13 m 1σ room for normal GPS drift). */
  IMU_GAP_MIN_EFF_DT_S: 10.0,
  /** Firmware sentinel for "no $PUBX,00 hAcc received yet" (metres). */
  HACC_UNKNOWN_SENTINEL: 99.9,

  /**
   * DOP to use for a fix: pdop (the chip's figure from all constellations,
   * via GSA) over hdop, else `fallbackDefault`. Values ≥ 50 (e.g. the 99.9
   * "unknown" sentinel) are ignored.
   */
  _preferredDop(pt, fallbackDefault) {
    if (!isNaN(pt.pdop) && pt.pdop > 0 && pt.pdop < 50.0) return pt.pdop;
    if (!isNaN(pt.hdop) && pt.hdop > 0 && pt.hdop < 50.0) return pt.hdop;
    return fallbackDefault;
  },

  /**
   * Whether `hacc` is a real horizontal accuracy reading in metres (positive,
   * finite, and not the firmware's 99.9 "unknown" sentinel). Real poor indoor
   * fixes routinely report 50–120+ m and must NOT be treated as unknown.
   */
  isKnownHacc(hacc) {
    return (
      Number.isFinite(hacc) &&
      hacc > 0 &&
      Math.abs(hacc - this.HACC_UNKNOWN_SENTINEL) > 0.05
    );
  },

  /**
   * One fix's own position noise variance (m²): the u-blox M10Q's hAcc
   * ($PUBX,00) squared when present, since DOP (satellite geometry) can look
   * fine while multipath drives the real error up (HDOP 1.2 but hAcc 15 m in
   * an urban canyon, or HDOP 1.8 but hAcc 74 m indoors). Without it — before
   * the first $PUBX,00 of a walk (sentinel 99.9) — DOP_BASE_VARIANCE_M2 scaled
   * by DOP², the DOP clamped to [0.5, 10]: below 0.5 is unrealistically
   * optimistic, above 10 the HDOP gate has already dropped the fix.
   *
   * @param {{hacc?: number, pdop?: number, hdop?: number}} pt - point with optional hacc/pdop/hdop fields
   */
  measurementVarianceM2(pt) {
    if (this.isKnownHacc(pt.hacc)) {
      return pt.hacc * pt.hacc;
    }
    const h = Math.max(0.5, Math.min(10.0, this._preferredDop(pt, 1.0)));
    return this.DOP_BASE_VARIANCE_M2 * h * h;
  },

  /**
   * Position noise variance (m², per axis) for fix i as the filter uses it:
   * measurementVarianceM2, scaled up when fixes come faster than one per
   * NOISE_CORR_S.
   */
  positionVarianceM2(points, i) {
    const r = this.measurementVarianceM2(points[i]);
    if (i === 0) return r;
    const dt = points[i].time - points[i - 1].time;
    return r * Math.max(1, this.NOISE_CORR_S / Math.max(dt, 0.01));
  },

  /**
   * Smooth a GPS track: returns a new array of `{ ...pt, lat, lon, velE,
   * velN }` (velE/velN the smoothed east/north velocity, m/s), one per input
   * point, input untouched (fewer than 2 points come back as is).
   *
   * @param {Array<{lat:number, lon:number, time:number}>} points
   * @param {{maxSpeed?:number}} [opts] - maxSpeed scales the acceleration
   *   noise as (maxSpeed/3)² (run/bike turn and speed up harder than a walk).
   */
  apply(points, opts = {}) {
    return this.run(points, opts).points;
  },

  /**
   * As apply(), plus counts of what the gate and restart logic did — for
   * tests and diagnostics.
   *
   * @returns {{points:Array, posRejected:number, velRejected:number,
   *   velUsed:number, zuptUsed:number, zuptRejected:number, resets:number,
   *   stopsPinned:number}}
   */
  run(points, { maxSpeed = 3.0 } = {}) {
    const n = points ? points.length : 0;
    const stats = {
      posRejected: 0,
      velRejected: 0,
      velUsed: 0,
      zuptUsed: 0,
      zuptRejected: 0,
      resets: 0,
      stopsPinned: 0,
    };
    if (n < 2) return { points, ...stats };
    points = this._pinStops(points, stats);

    const q = this.ACCEL_PSD_WALK * (maxSpeed / 3.0) ** 2;
    const lat0 = points[0].lat;
    const lon0 = points[0].lon;
    const { degToMeterLat: mLat, degToMeterLon: mLon } =
      GeoUtils.getGeodesicScale(lat0);

    // Per step: filtered state/covariance, and the prediction that led to it
    // (the smoother needs both). dThetas holds the gyro yaw rotation (rad,
    // anticlockwise) for each transition so the backward RTS pass uses the
    // exact same linear time-varying F_k as the forward pass.
    const xf = new Float64Array(4 * n);
    const Pf = new Float64Array(16 * n);
    const xp = new Float64Array(4 * n);
    const Pp = new Float64Array(16 * n);
    const dts = new Float64Array(n);
    const dThetas = new Float64Array(n);
    const segStarts = [0];

    const x = new Float64Array(4);
    const P = new Float64Array(16);
    let rejectRun = 0; // consecutive rejected position fixes
    let rejectIdx = 0; // the first of them
    let velUsedSinceReject = 0; // Doppler counts since rejectIdx
    let velRejectedSinceReject = 0;
    let zuptUsedSinceReject = 0;
    let zuptRejectedSinceReject = 0;

    // i === n is one step past the last fix: the end of the walk, where a
    // stretch of rejected fixes that is still running can restart too.
    for (let i = 0; i <= n; i++) {
      // The rejected fixes themselves must span RESET_AFTER_S (and a gap
      // breaks the stretch, below): otherwise one bad fix followed by a
      // signal gap would restart the track on that bad fix. At the end of
      // the walk there are no later fixes to wait for, so RESET_AT_END_S is
      // enough there.
      const rejectedS =
        rejectRun > 0 ? points[i - 1].time - points[rejectIdx].time : 0;
      const restart =
        i === 0 ||
        (rejectRun > 0 &&
          rejectedS >= (i === n ? this.RESET_AT_END_S : this.RESET_AFTER_S));
      if (i === n && !restart) break;
      if (restart && i > 0) {
        // Run again from the first rejected fix (see header), undoing the
        // counts of the stretch being replayed.
        stats.posRejected -= rejectRun;
        stats.velUsed -= velUsedSinceReject;
        stats.velRejected -= velRejectedSinceReject;
        stats.zuptUsed -= zuptUsedSinceReject;
        stats.zuptRejected -= zuptRejectedSinceReject;
        i = rejectIdx;
      }
      const pt = points[i];
      const e = (pt.lon - lon0) * mLon;
      const nn = (pt.lat - lat0) * mLat;

      if (restart) {
        if (i > 0) {
          segStarts.push(i);
          stats.resets++;
        }
        this._init(x, P, e, nn, this.measurementVarianceM2(pt));
        rejectRun = 0;
        xp.set(x, 4 * i);
        Pp.set(P, 16 * i);
      } else {
        const rawDt = Math.max(0, pt.time - points[i - 1].time);
        // Across a multi-second GPS dropout (e.g. indoors), scale the
        // prediction step by the motion sensor's effective moving time when
        // available so standing still inside a building does not inflate
        // position/velocity uncertainty by rawDt³ and let a bogus indoor
        // multipath burst pass the χ² gate. Stored in dts[i] so the RTS
        // smoother uses the exact same transition F and Pp.
        const dt =
          rawDt > this.IMU_GAP_MIN_S && Number.isFinite(pt.imuMoveDt)
            ? Math.max(this.IMU_GAP_MIN_EFF_DT_S, Math.min(rawDt, pt.imuMoveDt))
            : rawDt;
        const dTheta = Number.isFinite(pt.dTheta) ? pt.dTheta : 0;
        dts[i] = dt;
        dThetas[i] = dTheta;
        this._predict(x, P, dt, q, dTheta);
        xp.set(x, 4 * i);
        Pp.set(P, 16 * i);

        const r = this.positionVarianceM2(points, i);
        if (this._update(x, P, 0, e, nn, r, 0, r)) {
          rejectRun = 0;
        } else {
          if (rejectRun === 0 || rawDt > this.RESET_GAP_S) {
            rejectRun = 0;
            rejectIdx = i;
            velUsedSinceReject = 0;
            velRejectedSinceReject = 0;
            zuptUsedSinceReject = 0;
            zuptRejectedSinceReject = 0;
          }
          stats.posRejected++;
          rejectRun++;
        }
      }

      const v = this._dopplerVelocity(pt);
      if (v) {
        if (this._update(x, P, 2, v.vE, v.vN, v.rEE, v.rEN, v.rNN)) {
          stats.velUsed++;
          velUsedSinceReject++;
        } else {
          stats.velRejected++;
          velRejectedSinceReject++;
        }
      }

      // IMU zero-velocity update (ZUPT): when the accelerometer says the
      // device is held still, apply a tight gated [0, 0] velocity reading.
      // Because it passes the χ² gate, smooth vehicle travel (bus/train)
      // rejects it automatically while genuine standing stops lock in place.
      if (pt.imuStill === true) {
        const sz2 = this.ZUPT_SIGMA_MS ** 2;
        if (this._update(x, P, 2, 0, 0, sz2, 0, sz2)) {
          stats.zuptUsed++;
          zuptUsedSinceReject++;
        } else {
          stats.zuptRejected++;
          zuptRejectedSinceReject++;
        }
      }

      xf.set(x, 4 * i);
      Pf.set(P, 16 * i);
    }

    // RTS backward pass, one restart-free stretch at a time.
    const xs = new Float64Array(xf);
    segStarts.push(n);
    for (let s = 0; s < segStarts.length - 1; s++) {
      this._smooth(
        xs,
        xf,
        Pf,
        xp,
        Pp,
        dts,
        dThetas,
        segStarts[s],
        segStarts[s + 1],
      );
    }

    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = {
        ...points[i],
        lat: lat0 + xs[4 * i + 1] / mLat,
        lon: lon0 + xs[4 * i] / mLon,
        velE: xs[4 * i + 2],
        velN: xs[4 * i + 3],
      };
    }
    return { points: out, ...stats };
  },

  /**
   * Copy of `points` with every stop (see header) moved to its mean
   * position; returns `points` itself when there is none.
   */
  _pinStops(points, stats) {
    const scale = GeoUtils.getGeodesicScale(points[0].lat);
    let out = points;
    let i = 0;
    while (i < points.length) {
      if (!this._isStopped(points[i], this.STOP_SPEED_KTS)) {
        i++;
        continue;
      }
      const { end, next } = this._stopEnd(points, i, scale);
      if (end > i && points[end - 1].time - points[i].time >= this.STOP_MIN_S) {
        let lat = 0;
        let lon = 0;
        for (let k = i; k < end; k++) {
          lat += points[k].lat;
          lon += points[k].lon;
        }
        lat /= end - i;
        lon /= end - i;
        if (out === points) out = points.slice();
        for (let k = i; k < end; k++) out[k] = { ...points[k], lat, lon };
        stats.stopsPinned++;
      }
      i = next;
    }
    return out;
  },

  /**
   * For a stop starting at fix `start`: `end` is one past its last fix and
   * `next` is where the search for the next stop resumes. The stop lasts
   * until the speed clearly rises (or goes missing), a fix strays from the
   * stop's mean, or the fixes move steadily — walking off slower than the
   * chip's speed shows — in which case it ends where that movement began.
   */
  _stopEnd(points, start, { degToMeterLat: mLat, degToMeterLon: mLon }) {
    let sumLat = points[start].lat;
    let sumLon = points[start].lon;
    let w = start; // first fix within STOP_MOVE_WINDOW_S of fix j
    let j = start + 1;
    for (; j < points.length; j++) {
      const pt = points[j];
      if (!this._isStopped(pt, this.STOP_EXIT_KTS)) break;
      const m = j - start;
      const away = Math.hypot(
        (pt.lon - sumLon / m) * mLon,
        (pt.lat - sumLat / m) * mLat,
      );
      if (away > this.STOP_MAX_DIST_M) break;
      while (pt.time - points[w].time > this.STOP_MOVE_WINDOW_S) w++;
      const moved = Math.hypot(
        (pt.lon - points[w].lon) * mLon,
        (pt.lat - points[w].lat) * mLat,
      );
      if (moved > this.STOP_MOVE_M) return { end: w, next: j };
      sumLat += pt.lat;
      sumLon += pt.lon;
    }
    return { end: j, next: j };
  },

  /** Whether a fix counts as stopped (GPS Doppler below speedThreshold, refined by IMU when present). */
  _isStopped(pt, speedThreshold) {
    if (pt.imuMoving === true) return false;
    if (
      pt.imuStill === true &&
      (!hasSpeed(pt) || pt.speedKts <= this.STOP_EXIT_KTS)
    ) {
      return true;
    }
    return hasSpeed(pt) && pt.speedKts <= speedThreshold;
  },

  /**
   * Build the 4×4 transition matrix F(dt, dTheta) into `out`:
   *   [ I_2  B(dt, dTheta) ]
   *   [  0   R(dTheta)     ]
   * where R rotates velocity anticlockwise by dTheta and B = ∫_0^dt R(ωs) ds.
   * At dTheta = 0 this reduces identically to [I  dt·I; 0  I].
   */
  _fillF(out, dt, dTheta) {
    let c = 1;
    let s = 0;
    let b0 = dt;
    let b1 = 0;
    if (Math.abs(dTheta) > MIN_YAW_RAD) {
      c = Math.cos(dTheta);
      s = Math.sin(dTheta);
      b0 = (dt * s) / dTheta;
      b1 = (dt * (1 - c)) / dTheta;
    }
    out[0] = 1;
    out[1] = 0;
    out[2] = b0;
    out[3] = -b1;
    out[4] = 0;
    out[5] = 1;
    out[6] = b1;
    out[7] = b0;
    out[8] = 0;
    out[9] = 0;
    out[10] = c;
    out[11] = -s;
    out[12] = 0;
    out[13] = 0;
    out[14] = s;
    out[15] = c;
  },

  /**
   * Start (or restart) the track at (e, n) with position variance r and an
   * unknown velocity; the fix's own Doppler reading, if any, is applied
   * straight after as a normal update.
   */
  _init(x, P, e, nn, r) {
    P.fill(0);
    x[0] = e;
    x[1] = nn;
    x[2] = 0;
    x[3] = 0;
    P[0] = r;
    P[5] = r;
    const s2 = this.INIT_SPEED_SIGMA_MS ** 2;
    P[10] = s2;
    P[15] = s2;
  },

  /** x ← F·x, P ← F·P·Fᵀ + Q (white-noise acceleration, with optional gyro yaw rotation dTheta). */
  _predict(x, P, dt, q, dTheta = 0) {
    if (Math.abs(dTheta) <= MIN_YAW_RAD) {
      x[0] += dt * x[2];
      x[1] += dt * x[3];
      // F·P·Fᵀ with F = [I dt·I; 0 I] and P = [A B; Bᵀ D] in 2×2 blocks
      // (pos-pos, pos-vel, vel-vel) is [A + dt(B+Bᵀ) + dt²D, B + dt·D; Bᵀ + dt·D, D].
      const P0 = _P0;
      P0.set(P);
      for (let a = 0; a < 2; a++) {
        for (let b = 0; b < 2; b++) {
          const D = P0[(a + 2) * 4 + b + 2];
          P[a * 4 + b] =
            P0[a * 4 + b] +
            dt * (P0[a * 4 + b + 2] + P0[(a + 2) * 4 + b]) +
            dt * dt * D;
          P[a * 4 + b + 2] = P0[a * 4 + b + 2] + dt * D;
          P[(a + 2) * 4 + b] = P0[(a + 2) * 4 + b] + dt * D;
        }
      }
    } else {
      const F = _F;
      this._fillF(F, dt, dTheta);
      const x0 = x[0],
        x1 = x[1],
        x2 = x[2],
        x3 = x[3];
      x[0] = x0 + F[2] * x2 + F[3] * x3;
      x[1] = x1 + F[6] * x2 + F[7] * x3;
      x[2] = F[10] * x2 + F[11] * x3;
      x[3] = F[14] * x2 + F[15] * x3;

      const FP = _FP;
      for (let r = 0; r < 4; r++) {
        const ro = r * 4;
        for (let c = 0; c < 4; c++) {
          FP[ro + c] =
            F[ro] * P[c] +
            F[ro + 1] * P[4 + c] +
            F[ro + 2] * P[8 + c] +
            F[ro + 3] * P[12 + c];
        }
      }
      for (let r = 0; r < 4; r++) {
        const ro = r * 4;
        for (let c = 0; c < 4; c++) {
          const co = c * 4;
          P[ro + c] =
            FP[ro] * F[co] +
            FP[ro + 1] * F[co + 1] +
            FP[ro + 2] * F[co + 2] +
            FP[ro + 3] * F[co + 3];
        }
      }
    }
    const qpp = (q * dt * dt * dt) / 3;
    const qpv = (q * dt * dt) / 2;
    const qvv = q * dt;
    P[0] += qpp;
    P[5] += qpp;
    P[2] += qpv;
    P[8] += qpv;
    P[7] += qpv;
    P[13] += qpv;
    P[10] += qvv;
    P[15] += qvv;
  },

  /**
   * Gated update with a 2-D measurement of state elements (k, k+1) — k = 0
   * for position, 2 for velocity — with noise covariance [[rA, rB],[rB, rC]].
   * Returns false (state untouched) when the innovation fails the χ² gate.
   */
  _update(x, P, k, z0, z1, rA, rB, rC) {
    const y0 = z0 - x[k];
    const y1 = z1 - x[k + 1];
    const s00 = P[k * 4 + k] + rA;
    const s01 = P[k * 4 + k + 1] + rB;
    const s11 = P[(k + 1) * 4 + k + 1] + rC;
    const det = s00 * s11 - s01 * s01;
    if (!(det > 0)) return false;
    const i00 = s11 / det;
    const i01 = -s01 / det;
    const i11 = s00 / det;
    const nis = y0 * (i00 * y0 + i01 * y1) + y1 * (i01 * y0 + i11 * y1);
    if (!(nis < this.GATE_CHI2)) return false;

    // K = P·Hᵀ·S⁻¹ (4×2); PHt[r] = [P[r][k], P[r][k+1]].
    const K = _K;
    for (let r = 0; r < 4; r++) {
      const p0 = P[r * 4 + k];
      const p1 = P[r * 4 + k + 1];
      K[r * 2] = p0 * i00 + p1 * i01;
      K[r * 2 + 1] = p0 * i01 + p1 * i11;
    }
    for (let r = 0; r < 4; r++) x[r] += K[r * 2] * y0 + K[r * 2 + 1] * y1;

    // P ← P − K·H·P, then re-symmetrise against round-off.
    const HP = _HP;
    for (let c = 0; c < 4; c++) {
      HP[c] = P[k * 4 + c];
      HP[4 + c] = P[(k + 1) * 4 + c];
    }
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        P[r * 4 + c] -= K[r * 2] * HP[c] + K[r * 2 + 1] * HP[4 + c];
      }
    }
    for (let r = 0; r < 4; r++) {
      for (let c = r + 1; c < 4; c++) {
        const m = 0.5 * (P[r * 4 + c] + P[c * 4 + r]);
        P[r * 4 + c] = m;
        P[c * 4 + r] = m;
      }
    }
    return true;
  },

  /**
   * The chip's Doppler speed + course as an east/north velocity with its
   * noise covariance, or null when the fix carries no usable speed. The
   * error is SPEED_SIGMA along the direction of travel and speed ×
   * COURSE_SIGMA across it. Below COURSE_MIN_SPEED the course is
   * meaningless, so the measurement becomes "velocity ≈ 0, give or take the
   * reported speed" — which is what holds a stop still.
   */
  _dopplerVelocity(pt) {
    if (!hasSpeed(pt)) return null;
    const s = pt.speedKts * GeoUtils.KNOTS_TO_MS;
    const sa2 = this.SPEED_SIGMA_MS ** 2;
    if (s < this.COURSE_MIN_SPEED_MS) {
      const r = sa2 + s * s;
      return { vE: 0, vN: 0, rEE: r, rEN: 0, rNN: r };
    }
    if (!Number.isFinite(pt.course)) return null;
    const c = pt.course * DEG; // clockwise from north
    return velocityMeasurement(
      s,
      Math.sin(c),
      Math.cos(c),
      this.SPEED_SIGMA_MS,
      s * this.COURSE_SIGMA_RAD,
    );
  },

  /**
   * RTS smoother over steps [start, end): x̂ₖ = xfₖ + Cₖ·(x̂ₖ₊₁ − xpₖ₊₁),
   * Cₖ = Pfₖ·Fₖ₊₁ᵀ·Ppₖ₊₁⁻¹. Only the mean is needed, so the smoothed covariance
   * is not propagated.
   */
  _smooth(xs, xf, Pf, xp, Pp, dts, dThetas, start, end) {
    const PfFt = _PfFt;
    const inv = _INV;
    const C = _C;
    const F = _F;
    for (let k = end - 2; k >= start; k--) {
      const dt = dts[k + 1];
      const dTheta = dThetas[k + 1];
      if (Math.abs(dTheta) <= MIN_YAW_RAD) {
        // (Pf·Fᵀ)[r][c] = Pf[r][c] + dt·Pf[r][c+2] for the position columns c < 2.
        for (let r = 0; r < 4; r++) {
          const o = 16 * k + r * 4;
          PfFt[r * 4] = Pf[o] + dt * Pf[o + 2];
          PfFt[r * 4 + 1] = Pf[o + 1] + dt * Pf[o + 3];
          PfFt[r * 4 + 2] = Pf[o + 2];
          PfFt[r * 4 + 3] = Pf[o + 3];
        }
      } else {
        this._fillF(F, dt, dTheta);
        for (let r = 0; r < 4; r++) {
          const o = 16 * k + r * 4;
          for (let c = 0; c < 4; c++) {
            const co = c * 4;
            PfFt[r * 4 + c] =
              Pf[o] * F[co] +
              Pf[o + 1] * F[co + 1] +
              Pf[o + 2] * F[co + 2] +
              Pf[o + 3] * F[co + 3];
          }
        }
      }
      if (!invert4(Pp, 16 * (k + 1), inv)) continue;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          let s = 0;
          for (let m = 0; m < 4; m++) s += PfFt[r * 4 + m] * inv[m * 4 + c];
          C[r * 4 + c] = s;
        }
      }
      const d0 = xs[4 * (k + 1)] - xp[4 * (k + 1)];
      const d1 = xs[4 * (k + 1) + 1] - xp[4 * (k + 1) + 1];
      const d2 = xs[4 * (k + 1) + 2] - xp[4 * (k + 1) + 2];
      const d3 = xs[4 * (k + 1) + 3] - xp[4 * (k + 1) + 3];
      for (let r = 0; r < 4; r++) {
        xs[4 * k + r] =
          xf[4 * k + r] +
          C[r * 4] * d0 +
          C[r * 4 + 1] * d1 +
          C[r * 4 + 2] * d2 +
          C[r * 4 + 3] * d3;
      }
    }
  },
};

// Below this yaw angle (rad), sin(θ)/θ ≈ 1 to ~1e-12, so use the plain
// constant-velocity transition matrix without trig calls.
const MIN_YAW_RAD = 1e-6;

// Scratch space for _predict, _update, _smooth and invert4, reused at every
// step: allocating them per step was most of the filter's run time.
const _P0 = new Float64Array(16);
const _F = new Float64Array(16);
const _FP = new Float64Array(16);
const _PfFt = new Float64Array(16);
const _INV = new Float64Array(16);
const _C = new Float64Array(16);
const _K = new Float64Array(8);
const _HP = new Float64Array(8);
const _AUG = new Float64Array(32);

/**
 * Build a 2-D velocity measurement along unit direction `(ue, un)` with
 * anisotropic noise covariance R = σ_along²·u·uᵀ + σ_cross²·w·wᵀ, where
 * w = (un, −ue) is perpendicular to u.
 */
function velocityMeasurement(speed, ue, un, alongSigma, crossSigma) {
  const sa2 = alongSigma * alongSigma;
  const sc2 = crossSigma * crossSigma;
  return {
    vE: speed * ue,
    vN: speed * un,
    rEE: sa2 * ue * ue + sc2 * un * un,
    rEN: (sa2 - sc2) * ue * un,
    rNN: sa2 * un * un + sc2 * ue * ue,
  };
}

/** Whether a fix carries a Doppler speed (older walks have none at stops). */
function hasSpeed(pt) {
  return Number.isFinite(pt.speedKts) && pt.speedKts >= 0;
}

/**
 * Invert the 4×4 matrix stored at src[off..off+15] into out (Gauss-Jordan
 * with partial pivoting). Returns false if it is singular. Exported for its
 * tests only.
 */
export function invert4(src, off, out) {
  const a = _AUG;
  a.fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) a[r * 8 + c] = src[off + r * 4 + c];
    a[r * 8 + 4 + r] = 1;
  }
  for (let col = 0; col < 4; col++) {
    let piv = col;
    for (let r = col + 1; r < 4; r++) {
      if (Math.abs(a[r * 8 + col]) > Math.abs(a[piv * 8 + col])) piv = r;
    }
    const pv = a[piv * 8 + col];
    if (!(Math.abs(pv) > 1e-300)) return false;
    if (piv !== col) {
      for (let c = 0; c < 8; c++) {
        const t = a[col * 8 + c];
        a[col * 8 + c] = a[piv * 8 + c];
        a[piv * 8 + c] = t;
      }
    }
    for (let c = 0; c < 8; c++) a[col * 8 + c] /= pv;
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = a[r * 8 + col];
      if (f === 0) continue;
      for (let c = 0; c < 8; c++) a[r * 8 + c] -= f * a[col * 8 + c];
    }
  }
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) out[r * 4 + c] = a[r * 8 + 4 + c];
  }
  return true;
}
