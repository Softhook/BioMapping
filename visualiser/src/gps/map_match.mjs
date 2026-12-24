/**
 * HMM-Viterbi Map Matcher — global sequence map matching.
 *
 * Based on: Newson & Krumm 2009, "Hidden Markov Map Matching Through
 * Noise and Sparseness", ACM SIGSPATIAL GIS.
 *
 * Rather than snapping each GPS fix independently (greedy), this considers
 * the entire sequence at once.  For each GPS fix, up to MAX_CANDS candidate
 * road segments within MATCH_RADIUS are identified.  The Viterbi algorithm
 * then finds the globally most-likely path through those candidates by
 * maximising emission × transition probabilities in log-space.
 *
 * Emission probability:
 *   Gaussian centred on the road segment.  A fix 4 m from the road is far
 *   more likely than one 25 m away.
 *   log p(z | r) = −0.5·(d/σ)² − log(σ√2π)
 *
 * Transition probability:
 *   Exponential penalty on the discrepancy between the straight-line GPS
 *   distance and the route distance between two candidate positions.
 *   Staying on the same road = tiny discrepancy = high probability.
 *   Jumping to a parallel street = large discrepancy (the route would need
 *   to go around the block) = low probability.  Added to it: how far the
 *   step between the two snap points differs, as a vector, from the GPS
 *   step (_stepMismatchM).  Distance alone can't tell a snap point that
 *   stands still, or steps back as far as the walker stepped forward, from
 *   one that follows the walker; the step's direction can.
 *   log p(rⱼ | rᵢ) = −(|d_GPS − d_route| + |Δgps − Δsnap|) / β − log β
 *
 * The combination of these two probabilities across the full sequence means:
 *   • One noisy GPS fix near a side street won't pull the path off the
 *     main road if all other fixes are clearly on the main road.
 *   • Genuine turns are detected correctly because the sequence of
 *     emission probabilities shifts to the new road after the turn.
 *
 * Design notes (pedestrian use):
 *   • d_route is the shortest walk through the path network built from the
 *     ways near the track (_buildGraph): ways join wherever they share a node,
 *     at their ends or part-way along, as OSM junctions do.  Shared nodes
 *     are found by coordinate (Junctions.nodeKey), since OSM puts a
 *     junction's ways on the same node.  A way end left dangling within
 *     JOIN_GAP_M of another way's node is joined to it too.
 *   • Routes longer than the GPS step plus a margin aren't searched for
 *     (see _routeLimitM): they count as no route (DISCONNECTED_PENALTY_M).
 *   • MAX_GAP_S expects raw[i].time in seconds (not milliseconds or ISO
 *     strings).  If timestamps are in a different unit the chain-breaking
 *     threshold will be wrong.
 */
import { GSR_CONST } from '../core/constants.mjs';
import { SpatialGrid } from '../spatial/spatial_grid.mjs';
import { BuildingAvoidance } from './building_avoidance.mjs';
import { GeoUtils } from './geo_utils.mjs';
import { Junctions } from './junctions.mjs';

export const MapMatcher = {
  /** GPS position error std dev (metres).  Newson & Krumm use 4.07 m. */
  SIGMA_M: 4.07,

  /** Exponential transition rate parameter (metres).
   *  Larger β → more tolerant of route-vs-GPS distance mismatches.
   *  3–5 m works well for walking-speed tracks. */
  BETA_M: 3.0,

  /** Route-distance penalty (metres) applied when no route joins two
   *  candidates within the search limit.  With β = 3.0 this adds ≈ −334
   *  log-units, making such transitions effectively impossible. */
  DISCONNECTED_PENALTY_M: 1000,

  /** A way end this close (m) to another way's node is treated as joined to
   *  it: paths are sometimes drawn up to a road without sharing its node. */
  JOIN_GAP_M: 5,

  /** Walking-speed limit on a snapped step (see _allowedStepM): the chip's
   *  own Doppler speed plus this margin (m/s)... */
  SPEED_MARGIN_MS: 1.0,

  /** ...plus this much distance (m), for corners and the 3 m thinning. */
  SPEED_SLACK_M: 5,

  /** Extra distance (m) searched beyond the GPS step and both candidates'
   *  distance from their fixes (see _routeLimitM). */
  ROUTE_SLACK_M: 20,

  /** Maximum candidate segments per GPS fix. Each segment of a way counts
   *  separately, so a finely drawn way can take several places; with 10, a
   *  nearby road was left out at about a quarter of points on the real
   *  walks. 20 lets it in at little cost (docs/gps_filtering_pipeline.md §3.3). */
  MAX_CANDS: 20,

  /** Candidate search radius (metres). */
  MATCH_RADIUS: 50,

  /** Time gap (seconds) between consecutive eval points above which the
   *  Viterbi transition is broken (sequence restarts from emission only),
   *  provided the walker also moved more than MAX_GAP_MOVE_M across it. */
  MAX_GAP_S: 30,

  /** A long gap only breaks the chain when the walker moved this far (m)
   *  across it.  Eval points are thinned to one per 3 m, so a walker
   *  standing still for 30 s leaves a long gap with no movement; restarting
   *  there let the match flip to another road at every pause.  (GPS dropouts
   *  are bridged in the smoothed path, so they don't leave gaps here.) */
  MAX_GAP_MOVE_M: 30,

  /** Minimum fix separation (m) for a bearing to be trusted. */
  MIN_CHORD_M: 6,

  /** Max consecutive points in an A → B → A excursion that can be collapsed
   *  back onto road A when the raw GPS itself didn't detour out and back. */
  SPUR_MAX_RUN_LEN: 2,

  /** Max sideways deviation (m) of raw GPS from the straight line between the
   *  bracketing points on road A for an A → B → A hop to count as a snap tail
   *  rather than a genuine side-street excursion. */
  SPUR_MAX_RAW_DEVIATION_M: 6.0,

  /** Max extra distance (m) from the raw fix to road A compared to road B
   *  when collapsing an A → B → A spur hop back onto road A. */
  SPUR_MAX_EXTRA_DIST_M: 8.0,

  /** Gyroscope turn-mismatch dead zone (deg): absorbs normal wrist/body sway
   *  and gentle road curvature before penalising a candidate transition. */
  GYRO_TURN_DEAD_DEG: 25,

  /** Gyroscope turn-mismatch Gaussian scale (deg). */
  GYRO_TURN_SIGMA_DEG: 25,

  /** Cap on the gyroscope turn log-penalty so a casual wrist twist can never
   *  override a clear sequence of GPS fixes. */
  GYRO_TURN_MAX_PENALTY: 6.0,

  /** Minimum fraction of samples between two eval points with valid (non-
   *  flipped) gyro readings required to apply the gyro turn transition term. */
  GYRO_MIN_VALID_FRAC: 0.8,

  /** Maximum time span (s) over which to integrate gyro yaw for a transition:
   *  longer intervals are pauses where bias drift and standing-around body
   *  turns accumulate. */
  GYRO_MAX_SPAN_S: 10,

  /**
   * Run HMM-Viterbi map matching over a sequence of GPS evaluation points.
   *
   * @param {Array}  evalPoints  — [{idx, lat, lon, nearby}] where nearby is the
   *                               spatial-index query result for that point.
   * @param {Array}  raw         — full raw data array (used for .time values).
   * @param {number} [matchRadius] - override for MATCH_RADIUS (candidate search
   *                               radius in metres).
   * @param {import('./motion_imu.mjs').MotionSummary|null} [motion] - optional
   *                               IMU motion summary (gyro yaw, stillness, speed).
   * @param {number|null} [pullRadius] - optional snap-pull roll-off radius (m);
   *                               defaults to `matchRadius`. Passing a smaller
   *                               `pullRadius` than `matchRadius` keeps full
   *                               HMM route continuity, building avoidance, and
   *                               junction detection while only gently pulling
   *                               points close to roads.
   * @returns {Map<number, GSRSnapPoint>}  Map from raw-array index to snapped position:
   *   { lat, lon, roadLat, roadLon, alpha, wayId, dist }
   */
  match(evalPoints, raw, matchRadius, motion = null, pullRadius = null) {
    const searchRadius = matchRadius != null ? matchRadius : this.MATCH_RADIUS;
    const alphaRadius = pullRadius != null ? pullRadius : searchRadius;
    const n = evalPoints.length;
    if (n === 0) return new Map();

    const allCands = this._collectAllCandidates(
      evalPoints,
      raw,
      searchRadius,
      motion,
    );
    const graph = this._buildGraph(allCands, evalPoints);
    const { V, B } = this._viterbiForward(
      evalPoints,
      raw,
      allCands,
      graph,
      motion,
    );
    const path = this._viterbiBacktrace(V, B, allCands);
    this._collapseSpurHops(evalPoints, path, allCands);
    return this._buildResultsMap(
      evalPoints,
      path,
      allCands,
      alphaRadius,
      raw,
      motion,
    );
  },

  /**
   * 1. Build candidate road segment lists for each evaluation point.
   */
  _collectAllCandidates(evalPoints, raw, radius, motion = null) {
    const n = evalPoints.length;
    const allCands = new Array(n);
    for (let i = 0; i < n; i++) {
      const pt = evalPoints[i];
      const rawPt = raw[pt.idx] || {};
      let speedMs = !isNaN(rawPt.speedKts)
        ? rawPt.speedKts * GeoUtils.KNOTS_TO_MS
        : NaN;
      // When the IMU says the device is held still, suppress the heading term
      // even if GPS wander spans several metres and fakes a chord bearing.
      if (motion?.valid?.[pt.idx] && motion.isStill?.[pt.idx] === 1) {
        speedMs = 0;
      } else if (isNaN(speedMs) && Number.isFinite(motion?.speedMs?.[pt.idx])) {
        speedMs = motion.speedMs[pt.idx];
      }
      // Prefer the heading implied by the fixes either side over the
      // reported course: it's available wherever there is movement and isn't
      // hostage to a stale or missing RMC course field.
      const chord = this._chordBearingDeg(evalPoints, i);
      const courseDeg = !isNaN(chord)
        ? chord
        : !isNaN(rawPt.course)
          ? rawPt.course
          : NaN;
      // Only stand in for a missing speed: a reported near-zero speed must
      // still suppress the heading term (wander while stationary can span
      // several metres and would otherwise fake a direction).
      if (!isNaN(chord) && isNaN(speedMs)) speedMs = 1;
      allCands[i] = this._getCandidates(
        pt.lat,
        pt.lon,
        pt.nearby,
        radius,
        speedMs,
        courseDeg,
      );
    }
    return allCands;
  },

  /**
   * 2. Viterbi forward pass (log-probabilities) across the sequence.
   * V[t] = Float64Array of log-probs for each candidate at time t.
   * B[t] = Int32Array of backpointers into allCands[t-1].
   */
  _viterbiForward(evalPoints, raw, allCands, graph, motion = null) {
    const n = evalPoints.length;
    const V = new Array(n);
    const B = new Array(n);

    // Initialise from first point using emission only.
    const c0 = allCands[0];
    V[0] = new Float64Array(c0.length);
    for (let j = 0; j < c0.length; j++) {
      V[0][j] = this._logEmit(c0[j].dist, c0[j].bearingDiffRad);
    }
    B[0] = null;

    for (let t = 1; t < n; t++) {
      const prevCands = allCands[t - 1];
      const currCands = allCands[t];
      const vPrev = V[t - 1];

      if (currCands.length === 0) {
        V[t] = new Float64Array(0);
        B[t] = null;
        continue;
      }

      const gLat1 = evalPoints[t - 1].lat;
      const gLon1 = evalPoints[t - 1].lon;
      const gLat2 = evalPoints[t].lat;
      const gLon2 = evalPoints[t].lon;
      const dGPS = GeoUtils.haversineMeters(gLat1, gLon1, gLat2, gLon2);

      // A long time gap across which the walker also moved far breaks the
      // Markov chain: the transition can't be judged across it.
      const tPrev = raw[evalPoints[t - 1].idx]?.time || 0;
      const tCurr = raw[evalPoints[t].idx]?.time || 0;
      const broken =
        (tCurr - tPrev > this.MAX_GAP_S && dGPS > this.MAX_GAP_MOVE_M) ||
        prevCands.length === 0;

      const vCurr = new Float64Array(currCands.length);
      const bCurr = new Int32Array(currCands.length).fill(-1);
      // Network distances from each previous candidate, searched on first use.
      const limit = this._routeLimitM(dGPS, prevCands, currCands);
      const routes = new Array(prevCands.length);
      const allowedM = this._allowedStepM(
        raw,
        evalPoints[t - 1].idx,
        evalPoints[t].idx,
        motion,
      );
      const gyroTurnCWRad = this._integratedGyroTurnCWRad(
        raw,
        evalPoints[t - 1].idx,
        evalPoints[t].idx,
        motion,
      );

      for (let j = 0; j < currCands.length; j++) {
        const logE = this._logEmit(
          currCands[j].dist,
          currCands[j].bearingDiffRad,
        );

        if (broken) {
          // No valid transition — initialise from emission alone.
          vCurr[j] = logE;
          bCurr[j] = -1;
          continue;
        }

        let bestScore = -Infinity;
        let bestPrev = -1;

        for (let i = 0; i < prevCands.length; i++) {
          if (!isFinite(vPrev[i])) continue;
          const prevC = prevCands[i];
          const currC = currCands[j];
          const sameSeg =
            prevC.wayId === currC.wayId && prevC.segIdx === currC.segIdx;
          let dRoute;
          if (sameSeg) {
            dRoute = GeoUtils.haversineMeters(
              prevC.snapLat,
              prevC.snapLon,
              currC.snapLat,
              currC.snapLon,
            );
          } else {
            if (!routes[i]) routes[i] = this._routesFrom(graph, prevC, limit);
            dRoute = this._routeDist(prevC, currC, routes[i]);
          }
          const logT =
            this._logTrans(
              dGPS,
              dRoute,
              this._stepMismatchM(prevC, currC, gLat1, gLon1, gLat2, gLon2),
              allowedM,
            ) - this._gyroTurnPenalty(prevC, currC, gyroTurnCWRad);
          const score = vPrev[i] + logT;
          if (score > bestScore) {
            bestScore = score;
            bestPrev = i;
          }
        }

        // If no valid predecessor was found (all vPrev[i] were non-finite
        // or prevCands was empty), restart from emission alone. bestPrev
        // stays −1 so the backtrace detects the broken chain correctly.
        vCurr[j] = (bestPrev >= 0 ? bestScore : 0) + logE;
        bCurr[j] = bestPrev;
      }

      V[t] = vCurr;
      B[t] = bCurr;
    }

    return { V, B };
  },

  /**
   * 3. Backtrace through backpointers to find the most probable sequence.
   */
  _viterbiBacktrace(V, B, allCands) {
    const n = V.length;
    const path = new Int32Array(n).fill(-1);

    path[n - 1] = this._argmax(V[n - 1]);

    for (let t = n - 2; t >= 0; t--) {
      const nextIdx = path[t + 1];
      const bArr = B[t + 1];

      // Safeguard against indexing errors and check if chain is broken
      if (
        nextIdx < 0 ||
        bArr === null ||
        nextIdx >= bArr.length ||
        bArr[nextIdx] < 0 ||
        allCands[t + 1].length === 0
      ) {
        path[t] = this._argmax(V[t]);
      } else {
        path[t] = bArr[nextIdx];
      }
    }

    return path;
  },

  /**
   * Collapse 1–2 point A → B → A out-and-back hops back onto road A when the
   * raw GPS itself walked straight past (didn't actually detour out and back)
   * and road A is still a close candidate. Prevents little snap tails onto
   * driveways, parallel footpaths, or side streets while leaving real turns
   * (A → link → C) and genuine side-street detours untouched.
   */
  _collapseSpurHops(evalPoints, path, allCands) {
    const n = path.length;
    if (n < 3) return;
    const wayAt = (t) =>
      path[t] >= 0 ? (allCands[t][path[t]]?.wayId ?? null) : null;

    let t = 1;
    while (t < n - 1) {
      const mainWay = wayAt(t - 1);
      const curWay = wayAt(t);
      if (mainWay == null || curWay == null || curWay === mainWay) {
        t++;
        continue;
      }
      // Find end of this short excursion off mainWay.
      let e = t;
      while (
        e + 1 < n - 1 &&
        e - t + 1 < this.SPUR_MAX_RUN_LEN &&
        wayAt(e + 1) != null &&
        wayAt(e + 1) !== mainWay
      ) {
        e++;
      }
      if (wayAt(e + 1) !== mainWay) {
        t++;
        continue;
      }

      // Check every point in [t..e]: road A must be a close candidate AND the
      // raw GPS must lie near the straight line between the bracketing fixes.
      const pBefore = evalPoints[t - 1];
      const pAfter = evalPoints[e + 1];
      const replacements = [];
      let canCollapse = true;
      for (let k = t; k <= e; k++) {
        const pt = evalPoints[k];
        const rawDevM = GeoUtils.distanceToSegmentMeters(
          pt.lat,
          pt.lon,
          pBefore.lat,
          pBefore.lon,
          pAfter.lat,
          pAfter.lon,
        );
        if (rawDevM > this.SPUR_MAX_RAW_DEVIATION_M) {
          canCollapse = false;
          break;
        }
        const curDist = allCands[k][path[k]].dist;
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let ci = 0; ci < allCands[k].length; ci++) {
          const c = allCands[k][ci];
          if (c.wayId === mainWay && c.dist < bestDist) {
            bestDist = c.dist;
            bestIdx = ci;
          }
        }
        if (bestIdx < 0 || bestDist - curDist > this.SPUR_MAX_EXTRA_DIST_M) {
          canCollapse = false;
          break;
        }
        replacements.push(bestIdx);
      }

      if (canCollapse) {
        for (let k = t; k <= e; k++) path[k] = replacements[k - t];
      }
      t = e + 1;
    }
  },

  /**
   * 4. Build result map (raw-array index → snapped position), then push
   *    skirting/drifting points outside OSM building footprints while leaving
   *    genuine indoor visits and mapped building passages alone.
   */
  _buildResultsMap(
    evalPoints,
    path,
    allCands,
    radius,
    raw = [],
    motion = null,
  ) {
    const n = evalPoints.length;
    const results = new Map();
    const entries = new Array(n);

    for (let t = 0; t < n; t++) {
      const pt = evalPoints[t];
      const ci = path[t];
      const cands = allCands[t];

      if (ci < 0 || cands.length === 0) {
        // No suitable road nearby — pass through the raw GPS fix unchanged.
        const res = {
          lat: pt.lat,
          lon: pt.lon,
          roadLat: pt.lat,
          roadLon: pt.lon,
          alpha: 0,
          wayId: null,
          dist: Infinity,
        };
        results.set(pt.idx, res);
        entries[t] = { pt, cand: null, res };
        continue;
      }

      const cand = cands[ci];
      const alpha = this._snapAlpha(cand.dist, radius);
      const res = {
        lat: alpha * cand.snapLat + (1 - alpha) * pt.lat,
        lon: alpha * cand.snapLon + (1 - alpha) * pt.lon,
        roadLat: cand.snapLat,
        roadLon: cand.snapLon,
        alpha,
        wayId: cand.wayId,
        dist: cand.dist,
      };
      if (cand.isPassage) res.passage = true;
      results.set(pt.idx, res);
      entries[t] = { pt, cand, res };
    }

    BuildingAvoidance.avoidBuildings(entries, raw, motion);
    return results;
  },

  // ─── Internal helpers ────────────────────────────────────────────────────

  /** Index of the largest value in v (first on ties); −1 if none beats −∞. */
  _argmax(v) {
    let best = -1;
    let bestV = -Infinity;
    for (let j = 0; j < v.length; j++) {
      if (v[j] > bestV) {
        bestV = v[j];
        best = j;
      }
    }
    return best;
  },

  /**
   * Bearing (deg) of travel around eval point i, from the nearest fix at
   * least MIN_CHORD_M behind to the nearest at least MIN_CHORD_M ahead
   * (looking ≤ 8 fixes each way).  NaN when the walker hasn't moved enough.
   */
  _chordBearingDeg(pts, i) {
    const far = (dir) => {
      for (let k = 1; k <= 8; k++) {
        const j = i + dir * k;
        if (j < 0 || j >= pts.length) break;
        if (
          GeoUtils.haversineMeters(
            pts[i].lat,
            pts[i].lon,
            pts[j].lat,
            pts[j].lon,
          ) >= this.MIN_CHORD_M
        ) {
          return pts[j];
        }
      }
      return null;
    };
    const a = far(-1) || pts[i];
    const b = far(1) || pts[i];
    if (
      a === b ||
      GeoUtils.haversineMeters(a.lat, a.lon, b.lat, b.lon) < this.MIN_CHORD_M
    ) {
      return NaN;
    }
    return GeoUtils.bearingDeg(a.lat, a.lon, b.lat, b.lon);
  },

  /**
   * True when OSM says this road's pavements are mapped as their own ways
   * (sidewalk=separate, or sidewalk:left/right/both=separate) and it has no
   * other pavement — so a walker is never in its carriageway except to cross,
   * and crossings are mapped as ways too.
   */
  _pavementsMappedSeparately(tags) {
    const side = (k) => {
      const v = tags[`sidewalk:${k}`] ?? tags['sidewalk:both'];
      if (v != null) return v;
      const s = tags.sidewalk;
      if (s === 'separate') return 'separate';
      if (s === 'both' || s === 'yes' || s === k) return 'yes';
      return 'no';
    };
    const left = side('left');
    const right = side('right');
    return (
      (left === 'separate' || right === 'separate') &&
      left !== 'yes' &&
      right !== 'yes'
    );
  },

  /** True when `geom` is a routable OSM highway way with at least 2 coords. */
  _isRoutableRoad(geom) {
    return (
      geom.type === 'way' &&
      !!geom.tags?.highway &&
      !Junctions.NON_ROAD_HIGHWAY.has(geom.tags.highway) &&
      geom.coordinates?.length >= 2
    );
  },

  /**
   * Find and rank candidate road segments for a GPS fix.
   * Projects the fix onto every segment of every highway way within
   * radiusM metres and returns up to MAX_CANDS, sorted by effective
   * distance (nearest road-class-adjusted segment first).
   */
  _getCandidates(lat, lon, nearby, radiusM, speedMs, courseDeg) {
    const candidates = [];
    const { SPEED_GATE, HEADING_W } = GSR_CONST.SNAP;
    const courseRad =
      !isNaN(speedMs) && speedMs >= SPEED_GATE && !isNaN(courseDeg)
        ? (courseDeg * Math.PI) / 180
        : NaN;

    for (const geom of nearby) {
      if (!this._isRoutableRoad(geom)) continue;
      // A walker beside this road is on one of its mapped pavements, not in
      // the carriageway.  It stays in the path network (_buildGraph) for routing.
      if (this._pavementsMappedSeparately(geom.tags)) continue;

      const classPenalty = this._ROAD_CLASS_PENALTY[geom.tags.highway] || 0;
      const coords = geom.coordinates;

      for (let i = 0; i < coords.length - 1; i++) {
        const a = coords[i],
          b = coords[i + 1];
        const proj = GeoUtils.projectPointToSegment(
          lat,
          lon,
          a.lat,
          a.lon,
          b.lat,
          b.lon,
        );
        const dist = proj.distance;

        if (dist > radiusM) continue;

        let effDist = dist + classPenalty;
        let bearingDiffRad = NaN;
        const segBearing = GeoUtils.bearingRad(a.lat, a.lon, b.lat, b.lon);
        let alignedBearingRad = NaN;

        // While moving, rank segments running across the walker's course lower,
        // and resolve which direction along the segment the walker is heading
        // (only when course is within 60° of the segment so near-90° noise
        // cannot randomly flip the signed direction by 180°).
        if (!isNaN(courseRad)) {
          const diffFwd = this._angularDiff(courseRad, segBearing);
          const diffRev = this._angularDiff(courseRad, segBearing + Math.PI);
          if (diffFwd <= diffRev) {
            bearingDiffRad = diffFwd;
            if (diffFwd < Math.PI / 3) alignedBearingRad = segBearing;
          } else {
            bearingDiffRad = diffRev;
            if (diffRev < Math.PI / 3) alignedBearingRad = segBearing + Math.PI;
          }
          // Up to HEADING_W × 25 m for a segment at right angles.
          effDist += HEADING_W * (bearingDiffRad / Math.PI) * 25;
        }

        candidates.push({
          wayId: geom.id,
          segIdx: i,
          snapLat: proj.lat,
          snapLon: proj.lon,
          dist,
          effDist,
          coords: coords,
          segBearing,
          alignedBearingRad,
          bearingDiffRad,
          isPassage: BuildingAvoidance.isBuildingPassage(geom.tags),
        });
      }
    }

    candidates.sort((a, b) => a.effDist - b.effDist);
    return candidates.slice(0, this.MAX_CANDS);
  },

  /**
   * Log emission probability for a candidate.
   * Gaussian centred on the perpendicular distance from the GPS fix to the
   * road segment (Newson & Krumm 2009 §3.1), plus a heading-mismatch penalty so a
   * side road crossed at right angles can't win at a junction.
   */
  _logEmit(dist, bearingDiffRad) {
    const s = this.SIGMA_M;
    return (
      -0.5 * (dist / s) * (dist / s) -
      Math.log(s * Math.sqrt(2 * Math.PI)) -
      this._headingPenalty(bearingDiffRad)
    );
  },

  /**
   * Capped quadratic log-penalty beyond a dead zone (used by both the road
   * heading and gyroscope turn terms).
   */
  _cappedDeadZonePenalty(errRad, deadDeg, sigmaDeg, cap) {
    const dead = (deadDeg * Math.PI) / 180;
    const sigma = (sigmaDeg * Math.PI) / 180;
    const excess = Math.max(0, errRad - dead) / sigma;
    return Math.min(cap, 0.5 * excess * excess);
  },

  /**
   * Log-penalty for travelling across a segment rather than along it.
   * Without this, passing a side-road junction lets the path dip onto the
   * side road whenever the fix is momentarily closer to it than to the main
   * road, even though the course never changed.  A dead zone absorbs course
   * noise and curved geometry; the cap keeps a wrong course from vetoing an
   * otherwise obvious road.  NaN (stationary / no course) → no penalty.
   */
  _headingPenalty(bearingDiffRad) {
    if (isNaN(bearingDiffRad)) return 0;
    const cfg = GSR_CONST.SNAP;
    return this._cappedDeadZonePenalty(
      bearingDiffRad,
      cfg.HEADING_DEAD_DEG,
      cfg.HEADING_SIGMA_DEG,
      cfg.HEADING_MAX_PENALTY,
    );
  },

  /**
   * Log transition probability (Newson & Krumm 2009): exponential in the
   * mismatch between the GPS step and the walk through the path network,
   * plus the step mismatch (see _stepMismatchM), plus how far the walk
   * through the network goes beyond what walking speed allows (allowedM,
   * see _allowedStepM).  dRoute = Infinity (no route found) takes
   * DISCONNECTED_PENALTY_M.
   */
  _logTrans(dGPS, dRoute, stepM = 0, allowedM = Infinity) {
    const dt =
      dRoute === Infinity
        ? this.DISCONNECTED_PENALTY_M
        : Math.abs(dGPS - dRoute) + Math.max(0, dRoute - allowedM);
    const beta = this.BETA_M;
    return -((dt + stepM) / beta) - Math.log(beta);
  },

  /**
   * Furthest (m) a walker plausibly went between raw rows i0 and i1: the
   * chip's mean Doppler speed over those rows, plus SPEED_MARGIN_MS, times
   * the time between them, plus SPEED_SLACK_M.  Doppler speed comes from the
   * signal's frequency, not the position, so it stays sound where buildings
   * throw the positions out; a snapped step that runs far ahead of it is the
   * matcher swapping paths, not the walker moving.  Rows without a speed
   * fall back to the default Max Speed.
   */
  _allowedStepM(raw, i0, i1, motion = null) {
    const dt = (raw[i1]?.time ?? 0) - (raw[i0]?.time ?? 0);
    if (!(dt > 0)) return Infinity;
    let sum = 0;
    let n = 0;
    let imuSum = 0;
    let imuN = 0;
    let movingDt = 0;
    let hasImuStill = false;
    for (let i = i0; i <= i1; i++) {
      const still = !!(motion?.valid?.[i] && motion.isStill?.[i] === 1);
      const kts = raw[i]?.speedKts;
      if (!still && Number.isFinite(kts) && kts >= 0) {
        sum += kts * GeoUtils.KNOTS_TO_MS;
        n++;
      }
      if (motion?.valid?.[i]) {
        hasImuStill = true;
        const sp = motion.speedMs?.[i];
        if (!still && Number.isFinite(sp) && sp >= 0) {
          imuSum += sp;
          imuN++;
        }
      }
      if (i > i0) {
        const stepDt = Math.max(
          0,
          (raw[i]?.time ?? 0) - (raw[i - 1]?.time ?? 0),
        );
        if (!still) movingDt += stepDt;
      }
    }
    const activeDt = hasImuStill ? movingDt : dt;
    if (activeDt <= 0) return this.SPEED_SLACK_M;
    let speed;
    if (n > 0 && imuN > 0) {
      speed = 0.5 * (sum / n + imuSum / imuN);
    } else if (n > 0) {
      speed = sum / n;
    } else if (imuN > 0) {
      speed = imuSum / imuN;
    } else {
      speed = GSR_CONST.GPS_DEFAULT.maxSpeed;
    }
    return (speed + this.SPEED_MARGIN_MS) * activeDt + this.SPEED_SLACK_M;
  },

  /**
   * Integrate horizontal gyroscope turn angle (radians, clockwise-positive to
   * match compass bearings) across raw rows `(i0, i1]`, or NaN when IMU data
   * is absent, the span exceeds GYRO_MAX_SPAN_S (long pause), or too many
   * samples were flagged as device handling/flips.
   */
  _integratedGyroTurnCWRad(raw, i0, i1, motion) {
    if (!motion?.yawRateRadS || !motion?.turnValid || i1 <= i0) return NaN;
    const spanS = (raw[i1]?.time ?? 0) - (raw[i0]?.time ?? 0);
    if (!(spanS > 0) || spanS > this.GYRO_MAX_SPAN_S) return NaN;
    const steps = i1 - i0;
    let validCount = 0;
    let ccwRad = 0;
    for (let k = i0 + 1; k <= i1; k++) {
      if (motion.turnValid[k]) {
        validCount++;
        const dt = Math.max(0, (raw[k]?.time ?? 0) - (raw[k - 1]?.time ?? 0));
        ccwRad += motion.yawRateRadS[k] * dt;
      }
    }
    if (validCount / steps < this.GYRO_MIN_VALID_FRAC) return NaN;
    return -ccwRad; // yawRateRadS is anticlockwise; compass bearings are clockwise
  },

  /**
   * Log-penalty for transitioning from candidate `c1` to `c2` when the road
   * bearing change disagrees with the gyroscope's measured turn angle
   * `gyroTurnCWRad`. Uses a dead zone and cap so normal wrist sway never
   * overrides a clear GPS sequence. Returns 0 when gyro data is unavailable.
   */
  _gyroTurnPenalty(c1, c2, gyroTurnCWRad) {
    if (isNaN(gyroTurnCWRad)) return 0;
    let errRad;
    if (c1.wayId === c2.wayId && c1.segIdx === c2.segIdx) {
      errRad = this._angularDiff(gyroTurnCWRad, 0);
    } else if (
      Number.isFinite(c1.alignedBearingRad) &&
      Number.isFinite(c2.alignedBearingRad)
    ) {
      errRad = this._angularDiff(
        c2.alignedBearingRad - c1.alignedBearingRad,
        gyroTurnCWRad,
      );
    } else if (
      Number.isFinite(c1.segBearing) &&
      Number.isFinite(c2.segBearing)
    ) {
      // Undirected fallback when course is unknown: compare modulo π.
      const d1 = c2.segBearing - c1.segBearing;
      errRad = Math.min(
        this._angularDiff(d1, gyroTurnCWRad),
        this._angularDiff(d1 + Math.PI, gyroTurnCWRad),
      );
    } else {
      return 0;
    }

    return this._cappedDeadZonePenalty(
      errRad,
      this.GYRO_TURN_DEAD_DEG,
      this.GYRO_TURN_SIGMA_DEG,
      this.GYRO_TURN_MAX_PENALTY,
    );
  },

  /**
   * How far (m) the step from c1's snap point to c2's differs, as a vector,
   * from the GPS step between the two fixes.  0 when the snap moves exactly
   * as the walker did (e.g. a road parallel to the walk at a constant
   * offset).  A snap point held at a corner while the walker carries on, or
   * stepping sideways onto another road, costs the distance it falls out of
   * step.  Flat-earth metres: steps are a few metres long.
   */
  _stepMismatchM(c1, c2, gLat1, gLon1, gLat2, gLon2) {
    const { degToMeterLat: my, degToMeterLon: mx } =
      GeoUtils.getGeodesicScale(gLat1);
    const dx = (gLon2 - gLon1 - (c2.snapLon - c1.snapLon)) * mx;
    const dy = (gLat2 - gLat1 - (c2.snapLat - c1.snapLat)) * my;
    return Math.hypot(dx, dy);
  },

  /**
   * Path network of every way that appears as a candidate or near an eval
   * point (a road skipped as a candidate still links the paths around it): one graph node
   * per distinct coordinate (Junctions.nodeKey), so ways that share a node —
   * at their ends or part-way along — are joined there.  A dangling way end
   * is also joined to the nearest node of another way within JOIN_GAP_M.
   * @returns {Map<string, {lat:number, lon:number, edges:Array<{key:string, m:number}>, ways:Set}>}
   */
  _buildGraph(allCands, evalPoints = []) {
    const ways = new Map();
    for (const cands of allCands) {
      for (const c of cands)
        if (!ways.has(c.wayId)) ways.set(c.wayId, c.coords);
    }
    for (const pt of evalPoints) {
      for (const geom of pt.nearby || []) {
        if (this._isRoutableRoad(geom) && !ways.has(geom.id)) {
          ways.set(geom.id, geom.coordinates);
        }
      }
    }
    const nodes = new Map();
    // Graph node for point p (created on first use), noted as on way id.
    const nodeOn = (p, id) => {
      const key = Junctions.nodeKey(p.lat, p.lon);
      let n = nodes.get(key);
      if (!n) {
        n = { lat: p.lat, lon: p.lon, edges: [], ways: new Set() };
        nodes.set(key, n);
      }
      n.ways.add(id);
      return key;
    };
    const link = (ka, kb, m) => {
      nodes.get(ka).edges.push({ key: kb, m });
      nodes.get(kb).edges.push({ key: ka, m });
    };
    for (const [id, coords] of ways) {
      let prev = nodeOn(coords[0], id);
      for (let i = 1; i < coords.length; i++) {
        const key = nodeOn(coords[i], id);
        if (key !== prev) {
          const a = coords[i - 1];
          const b = coords[i];
          link(prev, key, GeoUtils.haversineMeters(a.lat, a.lon, b.lat, b.lon));
        }
        prev = key;
      }
    }

    // Grid of nodes (cells ≈ 11 m tall, ≥ JOIN_GAP_M wide at UK latitudes)
    // so each dangling end only checks its neighbourhood.
    const grid = new SpatialGrid(0.0001);
    for (const [key, n] of nodes) {
      grid.insertPoint(n.lat, n.lon, key);
    }
    for (const [id, coords] of ways) {
      for (const p of [coords[0], coords[coords.length - 1]]) {
        const key = Junctions.nodeKey(p.lat, p.lon);
        const n = nodes.get(key);
        if (n.ways.size > 1) continue;
        let best = null;
        let bestM = this.JOIN_GAP_M;
        for (const k2 of grid.getNearby(p.lat, p.lon)) {
          const n2 = nodes.get(k2);
          if (n2.ways.has(id)) continue;
          const m = GeoUtils.haversineMeters(p.lat, p.lon, n2.lat, n2.lon);
          if (m <= bestM) {
            bestM = m;
            best = k2;
          }
        }
        if (best) link(key, best, bestM);
      }
    }
    return nodes;
  },

  /**
   * How far to search the network for routes between two steps' candidates:
   * the GPS step, plus the furthest either step's candidates sit from their
   * fix (the route runs between snap points, not fixes), plus ROUTE_SLACK_M.
   */
  _routeLimitM(dGPS, prevCands, currCands) {
    let far = 0;
    for (const c of prevCands) far = Math.max(far, c.dist);
    let far2 = 0;
    for (const c of currCands) far2 = Math.max(far2, c.dist);
    return dGPS + far + far2 + this.ROUTE_SLACK_M;
  },

  /** Cached endpoint node keys and haversine distances to `c`'s snap point. */
  _segEndMeta(c) {
    if (!c._segEndMeta) {
      const a = c.coords[c.segIdx];
      const b = c.coords[c.segIdx + 1];
      c._segEndMeta = {
        keyA: Junctions.nodeKey(a.lat, a.lon),
        keyB: Junctions.nodeKey(b.lat, b.lon),
        distA: GeoUtils.haversineMeters(c.snapLat, c.snapLon, a.lat, a.lon),
        distB: GeoUtils.haversineMeters(c.snapLat, c.snapLon, b.lat, b.lon),
      };
    }
    return c._segEndMeta;
  },

  /**
   * Network distance (m) from candidate c's snap point to every node within
   * limitM (Dijkstra).  The search starts at both ends of c's segment.
   * @returns {Map<string, number>}
   */
  _routesFrom(graph, c, limitM) {
    const done = new Map();
    const open = new Map();
    const meta = this._segEndMeta(c);
    open.set(meta.keyA, meta.distA);
    if (!(open.get(meta.keyB) <= meta.distB)) open.set(meta.keyB, meta.distB);
    while (open.size > 0) {
      let key = null;
      let m = Infinity;
      for (const [k, v] of open) {
        if (v < m) {
          m = v;
          key = k;
        }
      }
      open.delete(key);
      if (m > limitM) break;
      done.set(key, m);
      for (const e of graph.get(key)?.edges || []) {
        if (done.has(e.key)) continue;
        const next = m + e.m;
        if (!(open.get(e.key) <= next)) open.set(e.key, next);
      }
    }
    return done;
  },

  /** The two end points of candidate c's segment. */
  _segEnds(c) {
    return [c.coords[c.segIdx], c.coords[c.segIdx + 1]];
  },

  /**
   * Walking distance (m) from c1's snap point to c2's, given c1's network
   * distances (_routesFrom).  Two snaps on the same segment are a straight
   * step.  Infinity when no route was found within the search limit.
   */
  _routeDist(c1, c2, routes) {
    if (c1.wayId === c2.wayId && c1.segIdx === c2.segIdx) {
      return GeoUtils.haversineMeters(
        c1.snapLat,
        c1.snapLon,
        c2.snapLat,
        c2.snapLon,
      );
    }
    let best = Infinity;
    const meta = this._segEndMeta(c2);
    const mA = routes.get(meta.keyA);
    if (mA !== undefined) best = mA + meta.distA;
    const mB = routes.get(meta.keyB);
    if (mB !== undefined) {
      const dB = mB + meta.distB;
      if (dB < best) best = dB;
    }
    return best;
  },

  /**
   * Snap blend weight α ∈ [0, 1]:
   *   α = 1.0  when d = 0 (fix is right on the road)
   *   α = 0.0  when d ≥ radiusM (fix is at or beyond the search boundary)
   * Cosine roll-off in between (smooth, no discontinuity).
   */
  _snapAlpha(dist, radiusM) {
    if (dist <= 0) return 1.0;
    if (dist >= radiusM) return 0.0;
    return 0.5 * (1 + Math.cos((Math.PI * dist) / radiusM));
  },

  _angularDiff(a, b) {
    // Reduce to [0, 2π) first: course is [0, 2π) but atan2 bearings are
    // (−π, π], so |a − b| alone can exceed 2π and fold to a negative angle.
    const TWO_PI = 2 * Math.PI;
    let d = (((a - b) % TWO_PI) + TWO_PI) % TWO_PI;
    if (d > Math.PI) d = TWO_PI - d;
    return d;
  },

  // ─── Building avoidance (delegated to BuildingAvoidance) ─────────────────

  _pointInBuilding(lat, lon, geom) {
    return BuildingAvoidance.pointInBuilding(lat, lon, geom);
  },

  _avoidBuildings(entries, raw, motion = null) {
    return BuildingAvoidance.avoidBuildings(entries, raw, motion);
  },

  /**
   * Road-class score adjustment (metres).
   * Negative values boost pedestrian infrastructure; positive values
   * penalise high-speed roads that a pedestrian is unlikely to be on.
   */
  _ROAD_CLASS_PENALTY: {
    motorway: 20,
    trunk: 15,
    primary: 10,
    secondary: 5,
    tertiary: 3,
    residential: 0,
    unclassified: 0,
    living_street: 0,
    service: 0,
    track: -2,
    cycleway: -3,
    pedestrian: -5,
    steps: -2,
    bridleway: -2,
    footway: -8,
    path: -8,
  },
};
