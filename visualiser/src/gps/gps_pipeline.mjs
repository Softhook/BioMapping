/**
 * GPS pipeline — the stages between a walk's raw rows and the points drawn
 * on the map (docs/gps_filtering_pipeline.md):
 *
 *   collectFixes     → the real GPS fixes, trimmed to the fields used here
 *   filterFixes      → HDOP + fix-type gates, Kalman filter + smoother
 *                      (gps_cv_kalman.mjs), then the optional road-snap pull
 *   reconstructFilteredGps → back onto the 10 Hz sample grid (Hermite
 *                      curves between fixes, gaps left blank only where the
 *                      jump is impossible)
 *   buildDrawPoints + applyRDP → display thinning
 *
 * ensureFilteredGps runs the first three and leaves the smoothed path on
 * the analyzer (analyzer.filteredGps). The map (map/manager/process.mjs) and
 * every analysis that needs positions call it, so they all use the path the
 * map draws; the map then adds buildDrawPoints + applyRDP and caches those.
 */
import { GeoUtils } from './geo_utils.mjs';
import { GpsCvKalman } from './gps_cv_kalman.mjs';
import { MotionImu } from './motion_imu.mjs';

/** @import { GSRAnalyzer } from '../signal/analyzer.mjs' */

// Absolute distance ceiling for a "plausible" gap, regardless of how much
// time it spans — guards a long gap between two points that happen to be
// close together but were actually reached by a real detour (e.g. a
// building walk-through), not a straight line.
const GPS_GAP_MAX_DIST_M = 100;

// How much more speed a snap-corrected gap is allowed to imply before it's
// blanked/broken, relative to the plain maxSpeed ceiling. A jump between two
// anchors that were both confidently pulled onto mapped road geometry is
// more trustworthy than the same jump in raw GPS — at a junction the HMM
// matcher can snap adjacent fixes onto two different nearby ways, and the
// resulting straight-line distance overstates how implausible the move
// actually was. Still bounded by GPS_GAP_MAX_DIST_M either way.
const SNAP_GAP_SPEED_MULTIPLIER = 4;

// A jump is "impossible" (not merely a bad fix or a road-snap misplacement)
// only when it needs more than this speed AND covers more than the minimum
// distance. Deliberately far looser than the user's maxSpeed: multipath and
// snap errors are tens of metres and must stay on the line, not be cut out.
const IMPOSSIBLE_JUMP_SPEED_MS = 20;
const IMPOSSIBLE_JUMP_MIN_DIST_M = 50;

// Cubic Hermite tangent overshoot guard: clamps each endpoint's velocity-
// derived tangent (deg/sec) to at most this multiple of the segment's own
// *average* velocity (chord length / segment duration), not the raw chord
// length — comparing a deg/sec tangent straight against a bare-degrees
// chord is a unit mismatch that only cancels out for ~1s segments; at
// shorter anchor spacing it barely restrains the tangent, letting the
// curve's local speed spike well above what either endpoint measured.
const HERMITE_TANGENT_CLAMP_K = 1.0;

// Minimum time gap (s) between adjacent GPS anchors before we use the 10 Hz
// IMU gyro+step dead-reckoning bridge instead of cubic Hermite interpolation.
const IMU_BRIDGE_MIN_GAP_S = 0.5;
// Minimum fraction of rows in a gap with valid (non-flipped) gyro readings
// required to use the IMU dead-reckoning bridge.
const IMU_BRIDGE_MIN_VALID_FRAC = 0.8;
// Below this much time (s) not held still across a gap, the bridge spreads
// its end-point correction over all of the gap's time instead (see
// _buildImuBridgeSegment).
const IMU_BRIDGE_MIN_UNSTILL_S = 0.5;
// Maximum chip-reported horizontal accuracy (m) accepted by the hAcc gate.
// Real walking fixes are typically 1–15 m; because u-blox hAcc understates
// real error by ~3× (docs/gps_filtering_pipeline.md §5), fixes above 30 m
// (typically 30–120 m indoor multipath bursts and cold-start re-acquisitions)
// are ~90–350+ m off even when HDOP looks low. The 99.9 "unknown" sentinel is
// kept (see GeoUtils.isKnownHacc).
const GPS_MAX_HACC_M = 30.0;
// Brief bursts of reception during a dropout, typically a second or two inside
// a shop (dropBriefBursts): a run of fixes shorter than BURST_MAX_S with no
// fixes for BURST_GAP_S on both sides. Hiding GPS on real walks, skipping a
// burst of up to 8.5 s beat keeping it, except an honest 5 m one in a gap of
// 2 minutes.
const BURST_MAX_S = 10;
const BURST_GAP_S = 5;
// Such a burst is only kept when it claims at least this accuracy (m) ...
const BURST_KEEP_HACC_M = 3.0;
// ... and is no further from the last fix than the steps taken since, plus
// this many times its claimed accuracy (which understates the real error by
// about 3x, see GPS_MAX_HACC_M).
const BURST_REACH_HACC_MULT = 3;
// Decay constant (s) for blending endpoint speeds onto non-still, non-walking
// rows inside an IMU dead-reckoning bridge: carries speed across brief missed
// steps near a GPS anchor without inventing phantom walking minutes into an
// indoor stop.
const IMU_BRIDGE_FALLBACK_DECAY_S = 2.0;

// withDroppedPositions() results by the drawn route they were made from. The
// map makes a new route array whenever the path or its simplification changes.
const droppedBack = new WeakMap();

export const GpsPipeline = {
  /**
   * Return (and cache on `analyzer`) the extracted IMU motion summary for
   * `data`, or null when the track carries no usable motion columns.
   */
  getMotion(analyzer, data) {
    if (!data || data.length === 0) return null;
    if (analyzer && analyzer.hasMotionData === false) return null;
    if (
      analyzer &&
      analyzer._motionRaw === data &&
      analyzer._motionLen === data.length
    ) {
      return analyzer._motionSummary;
    }
    const summary = MotionImu.analyze(data, analyzer?.sampleRate || 10);
    if (analyzer) {
      analyzer._motionRaw = data;
      analyzer._motionLen = data.length;
      analyzer._motionSummary = summary;
    }
    return summary;
  },

  /**
   * Build fill-in points across a multi-second GPS gap using 10 Hz gyroscope
   * yaw integration + IMU speed dead-reckoning, bent to land exactly on `cB`
   * while preserving corners and stops inside the gap. The end-point error
   * is spread over the gap's time, skipping rows where the motion sensor
   * says the device was held still, so a stop inside the gap stays in one
   * place. (Spreading it by distance walked instead did worse on real walks:
   * rows that are neither clear walking nor clear stillness only have a
   * guessed speed.) When nearly the whole gap is still (under
   * IMU_BRIDGE_MIN_UNSTILL_S of other time) it is spread over all of it.
   * Returns null when the motion data is incomplete or no initial heading is
   * available (caller falls back to Hermite / lerp).
   */
  _buildImuBridgeSegment(
    data,
    motion,
    idxA,
    idxB,
    cA,
    cB,
    timeGap,
    maxBridgeSpeed = Infinity,
  ) {
    if (!motion || idxB - idxA <= 1 || timeGap < IMU_BRIDGE_MIN_GAP_S) {
      return null;
    }
    let validCount = 0;
    const steps = idxB - idxA;
    for (let i = idxA + 1; i <= idxB; i++) {
      if (motion.turnValid[i]) validCount++;
    }
    if (validCount / steps < IMU_BRIDGE_MIN_VALID_FRAC) return null;

    const scale = GeoUtils.getGeodesicScale((cA.lat + cB.lat) / 2);
    const targetE = (cB.lon - cA.lon) * scale.degToMeterLon;
    const targetN = (cB.lat - cA.lat) * scale.degToMeterLat;
    const chordM = Math.hypot(targetE, targetN);

    const spdA =
      Number.isFinite(cA.velE) && Number.isFinite(cA.velN)
        ? Math.hypot(cA.velE, cA.velN)
        : NaN;
    const spdB =
      Number.isFinite(cB.velE) && Number.isFinite(cB.velN)
        ? Math.hypot(cB.velE, cB.velN)
        : NaN;

    const fallbackSpdA = Number.isFinite(spdA) ? spdA : chordM / timeGap;
    const fallbackSpdB = Number.isFinite(spdB) ? spdB : chordM / timeGap;

    // Integrate in an arbitrary local frame (starting at heading 0) first;
    // then rotate by the known entry heading (when moving at cA) or align the
    // dead-reckoned displacement vector with the cA->cB chord (when starting
    // from a stop so turns inside the gap still orient the shape properly).
    const rawE = new Float64Array(steps);
    const rawN = new Float64Array(steps);
    const unstill = new Float64Array(steps);
    let e = 0;
    let n = 0;
    let unstillS = 0;
    let relTheta = 0;
    for (let k = 0; k < steps; k++) {
      const i = idxA + 1 + k;
      const dt = Math.max(0, data[i].time - data[i - 1].time);
      const dYaw = motion.turnValid[i] ? motion.yawRateRadS[i] * dt : 0;
      const thetaMid = relTheta + 0.5 * dYaw;
      let spd;
      if (Number.isFinite(motion.speedMs[i])) {
        spd = motion.speedMs[i];
      } else if (motion.valid[i]) {
        const dtFromA = data[i].time - data[idxA].time;
        const dtToB = data[idxB].time - data[i].time;
        const wA = Math.exp(-dtFromA / IMU_BRIDGE_FALLBACK_DECAY_S);
        const wB = Math.exp(-dtToB / IMU_BRIDGE_FALLBACK_DECAY_S);
        const wSum = wA + wB;
        const blend =
          wSum > 0 ? (wA * fallbackSpdA + wB * fallbackSpdB) / wSum : 0;
        spd = blend * Math.min(1, wSum);
      } else {
        const tFrac = (data[i].time - data[idxA].time) / timeGap;
        spd = fallbackSpdA + tFrac * (fallbackSpdB - fallbackSpdA);
      }
      e += spd * dt * Math.cos(thetaMid);
      n += spd * dt * Math.sin(thetaMid);
      if (!motion.isStill[i]) unstillS += dt;
      relTheta += dYaw;
      rawE[k] = e;
      rawN[k] = n;
      unstill[k] = unstillS;
    }

    let theta0;
    if (spdA >= 0.4) {
      theta0 = Math.atan2(cA.velN, cA.velE);
    } else if (chordM >= 0.5) {
      const rawDist = Math.hypot(e, n);
      theta0 =
        rawDist >= 0.5
          ? Math.atan2(targetN, targetE) - Math.atan2(n, e)
          : Math.atan2(targetN, targetE);
    } else {
      return null;
    }

    const c0 = Math.cos(theta0);
    const s0 = Math.sin(theta0);
    const endE = c0 * e - s0 * n;
    const endN = s0 * e + c0 * n;

    // Spread the end-point error along the bridge (see above) so it starts
    // at cA and ends at cB while keeping the dead-reckoned shape.
    const errE = targetE - endE;
    const errN = targetN - endN;
    const errDist = Math.hypot(errE, errN);
    const skipStill =
      unstillS >= IMU_BRIDGE_MIN_UNSTILL_S &&
      errDist / unstillS <= maxBridgeSpeed;
    const pts = new Array(steps - 1);
    for (let k = 0; k < steps - 1; k++) {
      const i = idxA + 1 + k;
      const ratio = skipStill
        ? unstill[k] / unstillS
        : (data[i].time - data[idxA].time) / timeGap;
      const rotE = c0 * rawE[k] - s0 * rawN[k];
      const rotN = s0 * rawE[k] + c0 * rawN[k];
      pts[k] = {
        lat: cA.lat + (rotN + ratio * errN) / scale.degToMeterLat,
        lon: cA.lon + (rotE + ratio * errE) / scale.degToMeterLon,
      };
    }
    return pts;
  },
  /**
   * Velocity vector (degrees/sec) from the filter's smoothed east/north
   * velocity (m/s, GpsCvKalman's velE/velN), or null when the point has none
   * (fewer than 2 fixes, so the filter never ran).
   */
  _velocityDegPerSec(velE, velN, scale) {
    if (!Number.isFinite(velE) || !Number.isFinite(velN)) return null;
    return {
      vLat: velN / scale.degToMeterLat,
      vLon: velE / scale.degToMeterLon,
    };
  },

  /**
   * Clamp a tangent vector's magnitude (deg/sec) to at most K * the chord's
   * own average velocity (chordMagDeg / dtTotal) — the overshoot guard.
   */
  _clampHermiteTangent(v, chordMagDeg, dtTotal) {
    const mag = Math.hypot(v.vLat, v.vLon);
    const limit = (HERMITE_TANGENT_CLAMP_K * chordMagDeg) / dtTotal;
    if (mag <= limit || mag === 0) return v;
    const scale = limit / mag;
    return { vLat: v.vLat * scale, vLon: v.vLon * scale };
  },

  /**
   * Position at parameter t∈[0,1] along a cubic Hermite curve from cA to cB,
   * using velocity-derived tangents m0/m1 (degrees/sec) scaled by the
   * segment duration dtTotal (sec).
   */
  _hermitePoint(cA, cB, m0, m1, dtTotal, t) {
    const t2 = t * t,
      t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    return {
      lat:
        h00 * cA.lat +
        h10 * dtTotal * m0.vLat +
        h01 * cB.lat +
        h11 * dtTotal * m1.vLat,
      lon:
        h00 * cA.lon +
        h10 * dtTotal * m0.vLon +
        h01 * cB.lon +
        h11 * dtTotal * m1.vLon,
    };
  },

  /**
   * Build the candidate cubic Hermite fill-in points for one anchor-to-anchor
   * segment (idxA, idxB exclusive of both ends). Returns an array indexed
   * from i = idxA+1..idxB-1.
   */
  _buildHermiteSegment(data, idxA, idxB, cA, cB, v0, v1, chordMagDeg, timeGap) {
    const m0 = GpsPipeline._clampHermiteTangent(v0, chordMagDeg, timeGap);
    const m1 = GpsPipeline._clampHermiteTangent(v1, chordMagDeg, timeGap);
    const pts = [];
    for (let i = idxA + 1; i < idxB; i++) {
      const t = (data[i].time - data[idxA].time) / timeGap;
      pts.push(GpsPipeline._hermitePoint(cA, cB, m0, m1, timeGap, t));
    }
    return pts;
  },

  /**
   * Whether every consecutive pair in a candidate fill-in segment (IMU
   * dead-reckoning bridge or cubic Hermite curve, anchors included) is itself
   * a plausible gap. A curve whose endpoint tangents undershoot the chord's
   * average velocity has to speed up mid-segment to still land on cB — this
   * catches that local overshoot even though both anchors, and the chord as a
   * whole, look fine.
   */
  _segmentIsPlausible(
    data,
    idxA,
    idxB,
    cA,
    pts,
    cB,
    maxSpeed,
    speedMultiplier = 1,
  ) {
    let prevLat = cA.lat,
      prevLon = cA.lon,
      prevTime = data[idxA].time;
    for (let i = idxA + 1; i < idxB; i++) {
      const p = pts[i - idxA - 1];
      const dt = data[i].time - prevTime;
      const distM = GeoUtils.haversineMeters(prevLat, prevLon, p.lat, p.lon);
      if (!GpsPipeline.isPlausibleGap(distM, dt, maxSpeed, speedMultiplier))
        return false;
      prevLat = p.lat;
      prevLon = p.lon;
      prevTime = data[i].time;
    }
    const distM = GeoUtils.haversineMeters(prevLat, prevLon, cB.lat, cB.lon);
    return GpsPipeline.isPlausibleGap(
      distM,
      data[idxB].time - prevTime,
      maxSpeed,
      speedMultiplier,
    );
  },

  /**
   * Is a step between two points something a walk at up to maxSpeed could
   * plausibly make? Used to check each step of a fill-in curve
   * (_segmentIsPlausible); the looser isImpossibleJump decides where
   * the path is actually broken.
   *
   * @param {number} distM - straight-line distance between the two points (m)
   * @param {number} dt - time between them (s)
   * @param {number} maxSpeed - plausible speed ceiling (m/s)
   * @param {number} [speedMultiplier=1] - relax the speed ceiling by this
   *   factor (see SNAP_GAP_SPEED_MULTIPLIER) — the absolute distance cap
   *   still applies regardless.
   */
  isPlausibleGap(distM, dt, maxSpeed, speedMultiplier = 1) {
    const impliedSpeedMs = dt > 0 ? distM / dt : Infinity;
    return (
      impliedSpeedMs <= maxSpeed * speedMultiplier &&
      distM <= GPS_GAP_MAX_DIST_M
    );
  },

  /**
   * Is the jump between two consecutive draw points physically impossible
   * for any real track (e.g. 500 m in a second)? Used only to break the
   * rendered polyline; far looser than isPlausibleGap so noisy-but-real
   * data (bad reception, snap-to-road offsets) is never cut.
   */
  isImpossibleJump(distM, dt) {
    if (distM <= IMPOSSIBLE_JUMP_MIN_DIST_M) return false;
    const speedMs = dt > 0 ? distM / dt : Infinity;
    return speedMs > IMPOSSIBLE_JUMP_SPEED_MS;
  },

  /**
   * Speed-ceiling multiplier for the gap between two raw-data rows, keyed by
   * whether both ends were confidently pulled onto mapped road geometry
   * (see SNAP_GAP_SPEED_MULTIPLIER above). `snappedGps` is analyzer.snappedGps
   * — an array indexed by raw row, each entry `{ alpha, ... }`, or null when
   * road-snap isn't enabled.
   */
  gapSpeedMultiplier(snappedGps, origIdxA, origIdxB) {
    if (!snappedGps) return 1;
    const sgA = snappedGps[origIdxA];
    const sgB = snappedGps[origIdxB];
    return sgA?.alpha > 0 && sgB?.alpha > 0 ? SNAP_GAP_SPEED_MULTIPLIER : 1;
  },

  /**
   * The real GPS fixes in `data` (not the rows between them), as small
   * objects carrying only the fields the filter stages read plus `origIdx`,
   * the raw row index. Copying the whole ~29-field CSV row here was ~35–40 %
   * of the pipeline's cost on a large walk; drawPoints are
   * built from the raw rows separately, so nothing downstream misses them.
   */
  collectFixes(data) {
    const pts = [];
    for (let i = 0; i < data.length; i++) {
      const d = data[i];
      if (d._isGpsFix && !isNaN(d.lat) && !isNaN(d.lon)) {
        pts.push({
          lat: d.lat,
          lon: d.lon,
          time: d.time,
          hdop: d.hdop,
          pdop: d.pdop,
          hacc: d.hacc,
          speedKts: d.speedKts,
          course: d.course,
          fixType: d.fixType,
          origIdx: i,
        });
      }
    }
    return pts;
  },

  /**
   * Clean the fixes from collectFixes: HDOP, fix-type and hAcc gates →
   * brief bursts dropped (with motion data) → Kalman filter + smoother →
   * road-snap pull. Returns a new array.
   *
   * The road snap comes after the filter on purpose. Snapped positions fed
   * into the filter would be treated as measurements, so a wrong snap (e.g.
   * onto a parallel street) could drag the filter off and make it reject the
   * good fixes that follow. Applied afterwards it is only a gentle pull on
   * the finished estimate.
   *
   * @param {Array<object>} fixes - from collectFixes
   * @param {{maxHdop:number, maxSpeed:number}} p
   * @param {object|null} [snappedGps] - analyzer.snappedGps
   * @param {Array<GSRRow>|null} [raw] - full 10 Hz rows (required when `motion` is supplied)
   * @param {import('./motion_imu.mjs').MotionSummary|null} [motion] - extracted IMU summary
   */
  filterFixes(
    fixes,
    { maxHdop, maxSpeed },
    snappedGps = null,
    raw = null,
    motion = null,
  ) {
    let pts = GpsPipeline.applyHdopGate(fixes, maxHdop);
    pts = GpsPipeline.applyFixTypeGate(pts);
    pts = GpsPipeline.applyHaccGate(pts);
    if (motion && raw) {
      pts = GpsPipeline.dropBriefBursts(pts, raw, motion);
      pts = MotionImu.enrichFixes(pts, raw, motion);
    }
    pts = GpsCvKalman.apply(pts, { maxSpeed });
    if (snappedGps) pts = GpsPipeline.applySnapCorrection(pts, snappedGps);
    return pts;
  },

  /**
   * HDOP gate: rejects GPS anchors with poor satellite geometry.
   * Points without HDOP data are always kept.
   */
  applyHdopGate(pts, maxHdop = 3.0) {
    return pts.filter((d) => isNaN(d.hdop) || d.hdop <= maxHdop);
  },

  /**
   * Fix-type gate: rejects "no fix" (type 1).
   * Points without fix_type (value 0) are kept.
   */
  applyFixTypeGate(pts, minFixType = 2) {
    if (minFixType < 2) return pts;
    return pts.filter(
      (d) => d.fixType == null || d.fixType === 0 || d.fixType >= minFixType,
    );
  },

  /**
   * Horizontal-accuracy gate: rejects fixes whose receiver-reported hAcc
   * exceeds `maxHacc` metres (e.g. indoor multipath bursts reporting 50–120 m
   * while HDOP still looks low). Fixes with missing/unknown hAcc (NaN, <= 0,
   * or the firmware's 99.9 sentinel) are kept.
   */
  applyHaccGate(pts, maxHacc = GPS_MAX_HACC_M) {
    return pts.filter(
      (d) => !GeoUtils.isKnownHacc(d.hacc) || d.hacc <= maxHacc,
    );
  },

  /**
   * Drop brief bursts of reception in the middle of a GPS dropout. Indoors
   * the chip can get a position for a second or two that is far off, and
   * after a long gap the Kalman filter's outlier gate is wide open: its
   * uncertainty grows with the time that has passed, not with the steps
   * taken, so it follows the burst out and back. Without the burst the steps
   * and gyro draw the whole gap, which on real walks lands closer than a
   * weak burst in the middle of it does.
   *
   * A burst is kept when its best fix claims BURST_KEEP_HACC_M or better and
   * the steps since the last fix could have reached it, or when motion
   * readings are missing around it. Fixes at the very start and end of the
   * walk are always kept: there is nothing on the other side to draw from.
   *
   * @param {Array<GSRFix>} pts
   * @param {Array<GSRRow>} raw
   * @param {import('./motion_imu.mjs').MotionSummary} motion
   */
  dropBriefBursts(pts, raw, motion) {
    const out = [];
    let start = 0;
    while (start < pts.length) {
      let end = start + 1;
      while (
        end < pts.length &&
        pts[end].time - pts[end - 1].time < BURST_GAP_S
      ) {
        end++;
      }
      const run = pts.slice(start, end);
      const last = out[out.length - 1];
      const next = pts[end];
      const isBurst =
        last &&
        next &&
        run[run.length - 1].time - run[0].time < BURST_MAX_S &&
        run[0].time - last.time >= BURST_GAP_S;
      if (
        !isBurst ||
        GpsPipeline._burstIsUsable(run, last, next, raw, motion)
      ) {
        for (const pt of run) out.push(pt);
      }
      start = end;
    }
    return out;
  },

  /** Whether a brief burst between fixes `last` and `next` is worth keeping (dropBriefBursts). */
  _burstIsUsable(run, last, next, raw, motion) {
    const moveTime = MotionImu.integrateMoveTime(
      motion,
      raw,
      last.origIdx,
      next.origIdx,
    );
    if (!Number.isFinite(moveTime)) return true;
    let best = null;
    for (const pt of run) {
      if (GeoUtils.isKnownHacc(pt.hacc) && !(best && best.hacc <= pt.hacc)) {
        best = pt;
      }
    }
    if (!best || best.hacc > BURST_KEEP_HACC_M) return false;
    const steps = motion.steps.filter(
      (s) => s.index > last.origIdx && s.index <= best.origIdx,
    ).length;
    const reachM =
      steps * motion.stepLengthM + BURST_REACH_HACC_MULT * best.hacc;
    return (
      GeoUtils.haversineMeters(last.lat, last.lon, best.lat, best.lon) <= reachM
    );
  },

  /**
   * Pull each fix towards its road-snapped position by the snap's weight
   * `alpha` (0 = raw, 1 = on the road). Runs after the Kalman filter — see
   * filterFixes.
   */
  applySnapCorrection(gpsPoints, snappedGps) {
    if (!snappedGps) return gpsPoints;
    const result = [];
    for (const pt of gpsPoints) {
      const sg = snappedGps[pt.origIdx];
      if (
        sg &&
        !isNaN(sg.alpha) &&
        sg.alpha > 0 &&
        !isNaN(sg.roadLat) &&
        !isNaN(sg.roadLon)
      ) {
        result.push({
          ...pt,
          lat: sg.alpha * sg.roadLat + (1 - sg.alpha) * pt.lat,
          lon: sg.alpha * sg.roadLon + (1 - sg.alpha) * pt.lon,
        });
      } else {
        result.push(pt);
      }
    }
    return result;
  },

  /**
   * Fill the rows strictly between two GPS anchors `(idxA, idxB)` into
   * `filteredGps`, choosing the best plausible curve:
   *   1. 10 Hz IMU gyro + step dead-reckoning bridge (across gaps >= 0.5 s)
   *   2. Cubic Hermite through the Kalman-smoothed endpoint velocities
   *   3. Straight-line time interpolation when neither curve is available or
   *      locally plausible.
   */
  _fillSegment(
    filteredGps,
    data,
    motion,
    idxA,
    idxB,
    cA,
    cB,
    timeGap,
    maxSpeed,
    gapSpeedMult,
    anySnapped = false,
  ) {
    // Across a multi-second GPS gap (dropout or slower GPS rate), prefer
    // 10 Hz gyro + step dead-reckoning when motion data is available so
    // corners and stops inside the gap are preserved instead of cut across.
    let curvePts = GpsPipeline._buildImuBridgeSegment(
      data,
      motion,
      idxA,
      idxB,
      cA,
      cB,
      timeGap,
      maxSpeed * gapSpeedMult,
    );
    if (
      curvePts &&
      !GpsPipeline._segmentIsPlausible(
        data,
        idxA,
        idxB,
        cA,
        curvePts,
        cB,
        maxSpeed,
        gapSpeedMult,
      )
    ) {
      curvePts = null;
    }

    if (!curvePts) {
      // Cubic Hermite through the two anchors' velocities, as smoothed
      // by the Kalman filter — a straight chord ignores heading entirely
      // and cuts corners; the Hermite tangents bend the fill-in points to
      // follow the direction of travel at each end. The filter's velocity
      // rather than the chip's raw Doppler so the fill-in follows the same
      // motion as the drawn fixes, and so fixes without a Doppler reading
      // still get one; on the u-blox walks the two were indistinguishable
      // (docs/findings/gps_filter_review.md §5). Plain lerp when either anchor
      // has none.
      const scale = GeoUtils.getGeodesicScale((cA.lat + cB.lat) / 2);
      const v0 = GpsPipeline._velocityDegPerSec(cA.velE, cA.velN, scale);
      const v1 = GpsPipeline._velocityDegPerSec(cB.velE, cB.velN, scale);
      const chordMagDeg = Math.hypot(cB.lat - cA.lat, cB.lon - cA.lon);

      // When road-snapping shifted either anchor, its pre-snap Kalman velocity
      // can point opposite to the snapped chord (> 90° off), which makes a
      // cubic Hermite curve hook back on itself. Fall back to a straight line.
      let tangentsOk = true;
      if (anySnapped && v0 && v1 && chordMagDeg > 0) {
        const chordE = (cB.lon - cA.lon) * scale.degToMeterLon;
        const chordN = (cB.lat - cA.lat) * scale.degToMeterLat;
        const dot0 = cA.velE * chordE + cA.velN * chordN;
        const dot1 = cB.velE * chordE + cB.velN * chordN;
        if (dot0 < 0 || dot1 < 0) tangentsOk = false;
      }

      curvePts =
        tangentsOk && v0 && v1 && chordMagDeg > 0
          ? GpsPipeline._buildHermiteSegment(
              data,
              idxA,
              idxB,
              cA,
              cB,
              v0,
              v1,
              chordMagDeg,
              timeGap,
            )
          : null;
      // A curve whose endpoint tangents are much slower than the chord's
      // own average velocity has to speed up through the middle to still land
      // on cB at t=1 — which can push a local sub-step past maxSpeed even
      // though both anchors and the chord average are fine. The plain lerp
      // can never do that (its fastest sub-step is always the chord average),
      // so fall back to it rather than hand the renderer a locally-implausible
      // curve.
      if (
        curvePts &&
        !GpsPipeline._segmentIsPlausible(
          data,
          idxA,
          idxB,
          cA,
          curvePts,
          cB,
          maxSpeed,
          gapSpeedMult,
        )
      ) {
        curvePts = null;
      }
    }

    if (curvePts) {
      for (let i = idxA + 1; i < idxB; i++) {
        filteredGps[i] = curvePts[i - idxA - 1];
      }
      return;
    }

    // By time, like the Hermite fill-in above and the parser's own fill-in
    // (rows are not always evenly spaced).
    for (let i = idxA + 1; i < idxB; i++) {
      const ratio =
        timeGap > 0
          ? (data[i].time - data[idxA].time) / timeGap
          : (i - idxA) / (idxB - idxA);
      filteredGps[i] = {
        lat: cA.lat + ratio * (cB.lat - cA.lat),
        lon: cA.lon + ratio * (cB.lon - cA.lon),
      };
    }
  },

  /**
   * Reconstruct full 10 Hz filtered GPS path.
   *
   * @param {number} [maxSpeed] - plausible speed ceiling (m/s), the same
   *   value that scales the Kalman filter's acceleration noise. A curved
   *   fill-in between two fixes that would move faster than this falls back
   *   to a straight line; where the path is broken altogether is decided by
   *   isImpossibleJump alone.
   */
  reconstructFilteredGps(
    analyzer,
    data,
    gpsPoints,
    maxSpeed = 3.0,
    motion = null,
  ) {
    const filteredGps = new Array(data.length);
    if (gpsPoints.length === 0) {
      for (let i = 0; i < data.length; i++)
        filteredGps[i] = { lat: NaN, lon: NaN };
      analyzer.filteredGps = filteredGps;
      return;
    }

    let sorted = true;
    for (let i = 1; i < gpsPoints.length; i++) {
      if (gpsPoints[i].origIdx < gpsPoints[i - 1].origIdx) {
        sorted = false;
        break;
      }
    }
    const pts = sorted
      ? gpsPoints
      : [...gpsPoints].sort((a, b) => a.origIdx - b.origIdx);

    // No position before the first fix: those rows are not drawn or used.
    for (let i = 0; i < pts[0].origIdx; i++)
      filteredGps[i] = { lat: NaN, lon: NaN };

    // Interpolate between valid points, leaving only physically impossible
    // jumps as NaN (see isImpossibleJump). Anything less — a brisk walk, a
    // noisy fix, a snap offset — is real data and stays connected.
    for (let k = 0; k < pts.length - 1; k++) {
      const cA = pts[k];
      const cB = pts[k + 1];
      const idxA = cA.origIdx;
      const idxB = cB.origIdx;
      filteredGps[idxA] = { lat: cA.lat, lon: cA.lon };
      const timeGap = data[idxB].time - data[idxA].time;
      const gapDistM = GeoUtils.haversineMeters(cA.lat, cA.lon, cB.lat, cB.lon);
      const gapSpeedMult = GpsPipeline.gapSpeedMultiplier(
        analyzer.snappedGps,
        idxA,
        idxB,
      );
      const anySnapped = !!(
        analyzer.snappedGps?.[idxA]?.alpha > 0 ||
        analyzer.snappedGps?.[idxB]?.alpha > 0
      );
      if (GpsPipeline.isImpossibleJump(gapDistM, timeGap)) {
        for (let i = idxA + 1; i < idxB; i++) {
          filteredGps[i] = { lat: NaN, lon: NaN };
        }
      } else {
        GpsPipeline._fillSegment(
          filteredGps,
          data,
          motion,
          idxA,
          idxB,
          cA,
          cB,
          timeGap,
          maxSpeed,
          gapSpeedMult,
          anySnapped,
        );
      }
    }

    // The last fix itself; no position after it (those rows are not drawn
    // or used, like the rows before the first fix).
    const lastCoord = pts[pts.length - 1];
    const lastIdx = lastCoord.origIdx;
    filteredGps[lastIdx] = { lat: lastCoord.lat, lon: lastCoord.lon };
    for (let i = lastIdx + 1; i < data.length; i++)
      filteredGps[i] = { lat: NaN, lon: NaN };

    analyzer.filteredGps = filteredGps;
  },

  /**
   * Cached version of reconstructFilteredGps.
   */
  reconstructFilteredGpsCached(
    analyzer,
    data,
    gpsPoints,
    maxSpeed = 3.0,
    motion = null,
    { preserveBlankRows = false } = {},
  ) {
    const n = gpsPoints.length;
    if (n === 0) {
      // A no-fix result is also cacheable, but must not leave an older path
      // behind when the analyzer is reused for different raw data. When raw
      // positions existed and all fixes were rejected, preserve a blank
      // per-row array so export does not fall back to raw coordinates.
      const key = preserveBlankRows ? `rejected|${data.length}` : 'empty';
      if (analyzer._filteredGpsCacheKey !== key) {
        if (preserveBlankRows) {
          GpsPipeline.reconstructFilteredGps(
            analyzer,
            data,
            gpsPoints,
            maxSpeed,
            motion,
          );
        } else {
          analyzer.filteredGps = [];
        }
        analyzer._filteredGpsCacheKey = key;
      }
      return;
    }
    // O(n) rolling hash over every point so a mid-track edit that leaves the
    // first/mid/last points untouched still invalidates the cache (a plain
    // first/mid/last sample missed exactly that case).
    let hash = 0;
    for (let i = 0; i < n; i++) {
      const p = gpsPoints[i];
      hash = (Math.imul(hash, 31) + p.origIdx) | 0;
      hash = (Math.imul(hash, 31) + Math.round(p.lat * 1e7)) | 0;
      hash = (Math.imul(hash, 31) + Math.round(p.lon * 1e7)) | 0;
    }
    const key = `${hash}|${n}|${maxSpeed}|${motion ? 1 : 0}`;
    if (analyzer._filteredGpsCacheKey === key) return;

    GpsPipeline.reconstructFilteredGps(
      analyzer,
      data,
      gpsPoints,
      maxSpeed,
      motion,
    );
    analyzer._filteredGpsCacheKey = key;
  },

  /**
   * Fingerprint of road-snap data, so cached paths are rebuilt when OSM
   * enrichment produces different snap results. O(n) rolling hash over every
   * entry's weight (alpha) and road point (to ~1 cm), the three things
   * filterFixes() reads, so a re-snap anywhere along the walk is noticed,
   * even one onto another road at the same distance.
   */
  snapFingerprint(snappedGps) {
    if (!snappedGps) return 'nosnap';
    const keys = Object.keys(snappedGps);
    const n = keys.length;
    if (n === 0) return 'nosnap';
    const q = (v, scale) => (Number.isFinite(v) ? Math.round(v * scale) : -1);
    let hash = 0;
    for (const key of keys) {
      const sg = snappedGps[key];
      hash = (Math.imul(hash, 31) + Number(key)) | 0;
      hash = (Math.imul(hash, 31) + q(sg?.alpha, 1e3)) | 0;
      hash = (Math.imul(hash, 31) + q(sg?.roadLat, 1e7)) | 0;
      hash = (Math.imul(hash, 31) + q(sg?.roadLon, 1e7)) | 0;
    }
    return `${n}|${hash}`;
  },

  /** The GPS settings the smoothed path depends on, with their defaults. */
  _pathParams(params = {}) {
    const maxSpeed =
      typeof params.maxSpeed === 'number' &&
      !isNaN(params.maxSpeed) &&
      params.maxSpeed > 0
        ? params.maxSpeed
        : 3.0;
    return { maxHdop: params.maxHdop || 3.0, maxSpeed };
  },

  /**
   * Make sure analyzer.filteredGps holds the smoothed path for these GPS
   * settings — the path the map draws — and return the filtered fixes.
   * The map and every analysis that needs positions (via
   * analyzer.getCoordinates) go through here, so they all use the same path
   * even when the map has never drawn this track. Skips the work when the
   * rows, settings and road-snap data are unchanged.
   *
   * @param {GSRAnalyzer} analyzer
   * @param {{maxHdop?: number, maxSpeed?: number}} [params] - the track's
   *   gpsFilterParams; when omitted, the settings the path was last built
   *   with (normally the map's), so a caller without them can't replace the
   *   drawn path with a default-settings one
   * @returns {Array<object>} the filtered fixes ([] when the track has none)
   */
  ensureFilteredGps(analyzer, params) {
    if (!analyzer) return [];
    const data = analyzer.raw;
    if (!data || data.length === 0) {
      analyzer.filteredGps = [];
      analyzer._filteredGpsCacheKey = 'empty';
      analyzer._pathKey = undefined;
      analyzer._pathRaw = undefined;
      analyzer._pathFixes = [];
      return [];
    }
    const { maxHdop, maxSpeed } = GpsPipeline._pathParams(
      params || analyzer._pathParams,
    );
    // Remembered so unsnappedPath() can rebuild the same path without snap.
    analyzer._pathParams = { maxHdop, maxSpeed };
    const key = `${maxHdop}|${maxSpeed}|${GpsPipeline.snapFingerprint(analyzer.snappedGps)}|${data.length}`;
    if (analyzer._pathKey === key && analyzer._pathRaw === data) {
      return analyzer._pathFixes;
    }

    const fixes = GpsPipeline.collectFixes(data);
    const motion = GpsPipeline.getMotion(analyzer, data);
    let gpsPoints = [];
    if (fixes.length > 0) {
      gpsPoints = GpsPipeline.filterFixes(
        fixes,
        { maxHdop, maxSpeed },
        analyzer.snappedGps,
        data,
        motion,
      );
    }
    // Back onto the 10 Hz grid (analyzer.filteredGps), including empty
    // results that clear a path left by the previously loaded recording.
    GpsPipeline.reconstructFilteredGpsCached(
      analyzer,
      data,
      gpsPoints,
      maxSpeed,
      motion,
      { preserveBlankRows: fixes.length > 0 },
    );
    analyzer._pathKey = key;
    analyzer._pathRaw = data;
    analyzer._pathFixes = gpsPoints;
    return gpsPoints;
  },

  /**
   * The smoothed path WITHOUT the road-snap pull, one {lat, lon} per row —
   * the input for OSM map-matching and enrichment. Enrichment produces the
   * snap itself, so handing it the snapped path would make it re-match its
   * own earlier snap and entrench any wrong one. Same GPS settings as the
   * drawn path (the last ensureFilteredGps call, defaults if none); the same
   * array as filteredGps when there is no snap.
   *
   * @param {GSRAnalyzer} analyzer
   * @returns {Array<{lat: number, lon: number}>} empty when there are no fixes
   */
  unsnappedPath(analyzer) {
    const params = analyzer._pathParams || GpsPipeline._pathParams();
    if (!analyzer.snappedGps) {
      GpsPipeline.ensureFilteredGps(analyzer, params);
      return analyzer.filteredGps || [];
    }
    const data = analyzer.raw;
    const key = `${params.maxHdop}|${params.maxSpeed}|${data.length}`;
    if (analyzer._unsnappedKey === key && analyzer._unsnappedRaw === data) {
      return analyzer._unsnappedPath;
    }
    let path = [];
    const fixes = GpsPipeline.collectFixes(data);
    const motion = GpsPipeline.getMotion(analyzer, data);
    if (fixes.length > 0) {
      const scratch = { snappedGps: null };
      GpsPipeline.reconstructFilteredGps(
        scratch,
        data,
        GpsPipeline.filterFixes(fixes, params, null, data, motion),
        params.maxSpeed,
        motion,
      );
      path = scratch.filteredGps;
    }
    analyzer._unsnappedKey = key;
    analyzer._unsnappedRaw = data;
    analyzer._unsnappedPath = path;
    return path;
  },

  /**
   * Pick the positions [0, count) that survive display decimation: every `step`-th
   * position, always the last, plus any position whose origIdx is in forceIndexSet.
   * Shared by downsampleForDisplay() (operates on built point objects) and
   * buildDrawPoints() (operates on the raw valid-index list) so the stride /
   * trailing-point / forced-merge rule lives in exactly one place.
   *
   * @param {number} count - number of candidate positions
   * @param {number} step - decimation stride (1 = keep everything)
   * @param {(pos: number) => number} origIdxAt - maps a position to its raw row index
   * @param {Set<number>} [forceIndexSet] - raw row indices that must survive the stride
   * @returns {number[]} chosen positions, ascending by origIdx
   */
  _pickDownsampleIndices(count, step, origIdxAt, forceIndexSet) {
    const picked = [];
    const hasForced = !!(forceIndexSet && forceIndexSet.size > 0);
    const included = hasForced ? new Set() : null;

    for (let i = 0; i < count; i += step) {
      picked.push(i);
      if (hasForced) included.add(i);
    }
    if (count > 0 && (count - 1) % step !== 0) {
      picked.push(count - 1);
      if (hasForced) included.add(count - 1);
    }

    if (hasForced) {
      let addedForced = false;
      for (let i = 0; i < count; i++) {
        if (included.has(i)) continue;
        if (forceIndexSet.has(origIdxAt(i))) {
          picked.push(i);
          addedForced = true;
        }
      }
      if (addedForced) picked.sort((a, b) => origIdxAt(a) - origIdxAt(b));
    }

    return picked;
  },

  /**
   * Downsample already-built point objects for Leaflet display.
   *
   * The map uses buildDrawPoints() instead — the fused variant that builds
   * and decimates in one pass from raw rows. This form, for a full point
   * array already in hand, is the reference the tests check it against.
   *
   * @param {Set<number>} [forceIndexSet] - analyzer.raw row indices (matched
   *   against each point's .origIdx) that must survive the stride even when
   *   they'd otherwise be skipped — see detectRfPeakIndices() in signal/rf_peaks.mjs.
   */
  downsampleForDisplay(gpsPoints, sampleRate, doDownsample, forceIndexSet) {
    const step = doDownsample ? Math.max(1, Math.round(sampleRate)) : 1;
    const positions = GpsPipeline._pickDownsampleIndices(
      gpsPoints.length,
      step,
      (i) => gpsPoints[i].origIdx,
      forceIndexSet,
    );
    return positions.map((i) => ({ ...gpsPoints[i] }));
  },

  /**
   * Build drawPoints directly from raw data and the 10 Hz filteredGps array,
   * selecting downsampled indices first so only surviving points are constructed
   * with the full field set. Equivalent to building all valid points and then
   * calling downsampleForDisplay(), but avoids allocating and copying thousands
   * of full-width objects that are immediately thrown away.
   *
   * @param {Array<object>} data - raw CSV row objects
   * @param {Array<{lat: number, lon: number}>} filteredGps - reconstructed GPS coords
   * @param {number} sampleRate - decimation rate (caller supplies the fallback, e.g. `analyzer.sampleRate || 10.0`)
   * @param {boolean} doDownsample - whether downsampling is active
   * @param {Set<number>} [forceIndexSet] - indices forced to survive downsampling (RF peaks)
   * @returns {Array<object>} drawPoints
   */
  buildDrawPoints(data, filteredGps, sampleRate, doDownsample, forceIndexSet) {
    if (!data || data.length === 0 || !filteredGps || filteredGps.length === 0)
      return [];

    const validIndices = [];
    for (let i = 0; i < data.length; i++) {
      const fg = filteredGps[i];
      if (fg && !isNaN(fg.lat) && !isNaN(fg.lon)) validIndices.push(i);
    }
    const totalValid = validIndices.length;
    if (totalValid === 0) return [];

    const step = doDownsample ? Math.max(1, Math.round(sampleRate)) : 1;
    const positions = GpsPipeline._pickDownsampleIndices(
      totalValid,
      step,
      (i) => validIndices[i],
      forceIndexSet,
    );

    const draw = new Array(positions.length);
    for (let j = 0; j < positions.length; j++) {
      const rawIdx = validIndices[positions[j]];
      const fg = filteredGps[rawIdx];
      draw[j] = {
        ...data[rawIdx],
        lat: fg.lat,
        lon: fg.lon,
        origIdx: rawIdx,
        // isRfPeak is tagged on the point (not looked up by origIdx downstream)
        // so it survives collective mode's concatenation of multiple tracks'
        // drawPoints, where origIdx collides across tracks — see
        // RFFluidRenderer._precalculateSpatialFans().
        isRfPeak: !!forceIndexSet?.has(rawIdx),
      };
    }

    return draw;
  },

  /**
   * Ramer-Douglas-Peucker (RDP) trajectory simplification.
   * Reduces point count while preserving the overall shape.
   *
   * @param {Set<number>} [forceIndexSet] - analyzer.raw row indices (matched
   *   against each point's .origIdx) that must never be dropped, regardless
   *   of perpendicular distance — see detectRfPeakIndices() in signal/rf_peaks.mjs.
   *   Plain RDP only reasons about geometric shape, so a momentary RF spike
   *   sitting on an otherwise-straight segment would normally fall below
   *   tolerance and vanish.
   */
  applyRDP(points, tolerance, forceIndexSet) {
    if (
      !tolerance ||
      isNaN(tolerance) ||
      tolerance <= 0.001 ||
      points.length < 3
    )
      return points;
    const n = points.length;

    // keep mask: keep[i] is 1 if point i is kept, 0 if dropped.
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;

    const rdpRecurse = (startIdx, endIdx) => {
      if (endIdx <= startIdx + 1) return;

      let maxDist = 0;
      let index = -1;

      const s = points[startIdx];
      const e = points[endIdx];
      for (let i = startIdx + 1; i < endIdx; i++) {
        const p = points[i];
        const dist = GeoUtils.distanceToSegmentMeters(
          p.lat,
          p.lon,
          s.lat,
          s.lon,
          e.lat,
          e.lon,
        );
        if (dist > maxDist) {
          maxDist = dist;
          index = i;
        }
      }

      if (maxDist > tolerance) {
        keep[index] = 1;
        rdpRecurse(startIdx, index);
        rdpRecurse(index, endIdx);
      }
    };

    if (!forceIndexSet || forceIndexSet.size === 0) {
      rdpRecurse(0, n - 1);
    } else {
      // Split into segments at forced vertices so they are guaranteed to survive
      const boundaryIdxs = [0];
      for (let i = 1; i < n - 1; i++) {
        if (forceIndexSet.has(points[i].origIdx)) {
          boundaryIdxs.push(i);
          keep[i] = 1;
        }
      }
      boundaryIdxs.push(n - 1);

      for (let s = 0; s < boundaryIdxs.length - 1; s++) {
        rdpRecurse(boundaryIdxs[s], boundaryIdxs[s + 1]);
      }
    }

    // Build the final array of kept points in a single pass
    const result = [];
    for (let i = 0; i < n; i++) {
      if (keep[i] === 1) {
        result.push(points[i]);
      }
    }
    return result;
  },

  /**
   * Every position of the walk along the route applyRDP() simplified: those it
   * dropped come back, each at the nearest spot on the straight line drawn in
   * their place. For the 3D wall, whose height and colour change all along a
   * line the flat map draws from its two ends, for the colour scale the two
   * share, and for placing photos and voice notes.
   *
   * @param {Array<any>} points - the drawn route
   * @param {GSRAnalyzer} analyzer - the walk it was drawn from
   * @returns {Array<any>} `points` itself when nothing was dropped
   */
  withDroppedPositions(points, analyzer) {
    const path = analyzer?.filteredGps;
    if (!path?.length || !points?.length) return points;
    const cached = droppedBack.get(points);
    if (cached) return cached;

    const all = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      for (let row = a.origIdx + 1; row < b.origIdx; row++) {
        const p = path[row];
        if (!p || Number.isNaN(p.lat) || Number.isNaN(p.lon)) continue;
        const { lat, lon } = GeoUtils.projectPointToSegment(
          p.lat,
          p.lon,
          a.lat,
          a.lon,
          b.lat,
          b.lon,
        );
        all.push({ ...analyzer.raw[row], lat, lon, origIdx: row });
      }
      all.push(b);
    }
    const out = all.length === points.length ? points : all;
    droppedBack.set(points, out);
    return out;
  },
};
