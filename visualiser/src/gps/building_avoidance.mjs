/**
 * Building Avoidance — post-match geometry guard for road-snapped tracks.
 *
 * Pushes shallow edge-skirting / GPS-drift points outside solid OSM building
 * footprints onto the adjacent pavement, while leaving genuine indoor visits
 * (deep inside, or stationary dwells), open-sided structures (roofs/canopies),
 * and mapped building passages (arcades, underpasses, corridors) untouched.
 *
 * Also guards against introducing doubling-back hairpin tails when pushing
 * points along oblique point → road lines.
 */
import { GeoUtils } from './geo_utils.mjs';

/** Open-sided roofed structures people legitimately walk under. */
const OPEN_BUILDING_TYPES = new Set([
  'roof',
  'carport',
  'bridge',
  'grandstand',
  'pavilion',
  'pergola',
  'canopy',
  'ruins',
]);

export const BuildingAvoidance = {
  /** Clearance (m) placed outside a building wall when pushing a skirting
   *  track point out onto the pavement. Kept small so the track sits on the
   *  pavement beside the building rather than jumping toward the road centre. */
  MARGIN_M: 0.4,

  /** Maximum depth (m) inside a building wall that still counts as edge
   *  skirting/GPS drift. Deeper points are left alone so genuine indoor
   *  visits aren't ejected and weak matches aren't yanked across a building. */
  MAX_PUSH_DEPTH_M: 5.0,

  /** Maximum extra distance (m) building avoidance may pull a point toward
   *  the road (guards against amplifying a weak or wrong-street match). */
  MAX_PUSH_M: 6.0,

  /** Depth (m) inside a building wall that, together with a stationary dwell
   *  of INDOOR_DURATION_S, marks a genuine indoor stop (e.g. sitting near the
   *  front of a café). */
  INDOOR_DEPTH_M: 2.0,

  /** Stationary dwell time (s) inside a building (at < 0.3 m/s) that marks a
   *  genuine indoor visit rather than walking past. */
  INDOOR_DURATION_S: 15,

  /** Max average speed (m/s) across a long gap to count as a stationary
   *  indoor dwell rather than a GPS dropout while walking past. */
  DWELL_MAX_SPEED_MS: 0.3,

  /**
   * True when a highway way legitimately runs under, over, or through a
   * building (arcade, building passage, footbridge, underpass, indoor
   * corridor), so points snapped to it should not be pushed outside.
   */
  isBuildingPassage(tags) {
    if (!tags) return false;
    return (
      tags.tunnel === 'building_passage' ||
      tags.tunnel === 'yes' ||
      tags.covered === 'yes' ||
      tags.covered === 'arcade' ||
      tags.covered === 'colonnade' ||
      tags.indoor === 'yes' ||
      tags.highway === 'corridor' ||
      tags.bridge === 'yes' ||
      Number(tags.layer) < 0
    );
  },

  /** True when a way has at least 3 vertices and forms a closed ring. */
  _isClosedRing(way) {
    const coords = way?.coordinates;
    if (!coords || coords.length < 3) return false;
    const nodes = way.nodes;
    if (nodes?.length && nodes[0] !== nodes[nodes.length - 1]) return false;
    return true;
  },

  /** True when geom is a solid OSM building footprint (closed way or multipolygon). */
  isSolidBuilding(geom) {
    const b = geom?.tags?.building;
    if (!b || b === 'no' || OPEN_BUILDING_TYPES.has(b)) return false;
    if (geom.type === 'way') return this._isClosedRing(geom);
    if (geom.type === 'relation') return (geom.outerWays?.length || 0) > 0;
    return false;
  },

  /**
   * True when `(lat, lon)` lies inside a solid building footprint (handling
   * both simple ways and multipolygon relations whose inner rings are open
   * courtyards).
   */
  pointInBuilding(lat, lon, geom) {
    const bb = geom._bbox;
    if (
      bb &&
      (lat < bb.minLat || lat > bb.maxLat || lon < bb.minLon || lon > bb.maxLon)
    ) {
      return false;
    }
    if (geom.type === 'way') {
      return (
        this._isClosedRing(geom) &&
        GeoUtils.pointInPolygon(lat, lon, geom.coordinates)
      );
    }
    if (geom.type === 'relation' && geom.outerWays) {
      for (const way of geom.outerWays) {
        if (!this._isClosedRing(way)) continue;
        if (GeoUtils.pointInPolygon(lat, lon, way.coordinates)) {
          if (geom.innerWays) {
            let inCourtyard = false;
            for (const iway of geom.innerWays) {
              if (!this._isClosedRing(iway)) continue;
              if (GeoUtils.pointInPolygon(lat, lon, iway.coordinates)) {
                inCourtyard = true;
                break;
              }
            }
            if (inCourtyard) continue;
          }
          return true;
        }
      }
    }
    return false;
  },

  /** First solid building in `nearby` that contains `(lat, lon)`, or null. */
  _findContainingBuilding(lat, lon, nearby) {
    if (!nearby) return null;
    for (const geom of nearby) {
      if (this.isSolidBuilding(geom) && this.pointInBuilding(lat, lon, geom)) {
        return geom;
      }
    }
    return null;
  },

  /** Invoke `fn(a, b)` for every non-degenerate edge of a building's rings. */
  _forEachEdge(geom, fn) {
    const visitRing = (coords) => {
      const n = coords.length;
      if (n < 2) return;
      for (let i = 0; i < n; i++) {
        const a = coords[i];
        const b = coords[(i + 1) % n];
        if (a.lat === b.lat && a.lon === b.lon) continue;
        fn(a, b);
      }
    };
    if (geom.type === 'way' && this._isClosedRing(geom)) {
      visitRing(geom.coordinates);
    } else if (geom.type === 'relation') {
      for (const w of geom.outerWays || []) {
        if (this._isClosedRing(w)) visitRing(w.coordinates);
      }
      for (const w of geom.innerWays || []) {
        if (this._isClosedRing(w)) visitRing(w.coordinates);
      }
    }
  },

  /** Shortest distance (m) from `(lat, lon)` to a building's walls. */
  _distanceToWall(lat, lon, geom) {
    let best = Infinity;
    this._forEachEdge(geom, (a, b) => {
      const d = GeoUtils.distanceToSegmentMeters(
        lat,
        lon,
        a.lat,
        a.lon,
        b.lat,
        b.lon,
      );
      if (d < best) best = d;
    });
    return best;
  },

  /**
   * Largest parameter s ∈ [minAlpha, 1] where the straight segment from
   * `p = (pLat, pLon)` (s = 0) to `road = (rLat, rLon)` (s = 1) crosses any
   * wall of `bldg`. Falls back to a short binary search if a vertex/collinear
   * edge hides the analytic intersection.
   */
  _segmentExitAlpha(pLat, pLon, rLat, rLon, minAlpha, bldg) {
    const rx = rLon - pLon;
    const ry = rLat - pLat;
    let bestS = -1;
    const EPS = 1e-9;

    this._forEachEdge(bldg, (a, b) => {
      const ex = b.lon - a.lon;
      const ey = b.lat - a.lat;
      const denom = rx * ey - ry * ex;
      if (Math.abs(denom) < 1e-18) return;
      const dx = a.lon - pLon;
      const dy = a.lat - pLat;
      const s = (dx * ey - dy * ex) / denom;
      const u = (dx * ry - dy * rx) / denom;
      if (s >= minAlpha - EPS && s <= 1 + EPS && u >= -EPS && u <= 1 + EPS) {
        const clamped = Math.max(minAlpha, Math.min(1, s));
        if (clamped > bestS) bestS = clamped;
      }
    });

    if (bestS >= 0) return bestS;

    // Fallback: P(minAlpha) is inside and P(1) is outside, so bisect.
    let lo = minAlpha;
    let hi = 1.0;
    for (let k = 0; k < 12; k++) {
      const mid = 0.5 * (lo + hi);
      if (this.pointInBuilding(pLat + mid * ry, pLon + mid * rx, bldg)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return hi;
  },

  /**
   * Compute a candidate outside-building position for a road-matched snap
   * result `res` without mutating it. Returns `{ alpha, lat, lon }` when the
   * point can be cleanly pulled onto the pavement, or `null` otherwise.
   *
   * Only increases `alpha` along the existing `p → road` line so the point
   * clears the building wall by MARGIN_M (staying on the pavement beside the
   * building rather than snapping to the road centreline). Never mutates
   * `roadLat`/`roadLon`, never pulls more than MAX_PUSH_M, and only pushes
   * shallow overlaps (≤ MAX_PUSH_DEPTH_M).
   */
  computePush(pLat, pLon, res, nearby, precomputed = null) {
    if (!res || !nearby || nearby.length === 0) return null;
    const bldg =
      precomputed?.bldg ||
      this._findContainingBuilding(res.lat, res.lon, nearby);
    if (!bldg) return null;

    const rLat = res.roadLat;
    const rLon = res.roadLon;
    // Only pull when the matched road point itself is outside this building;
    // never move roadLat/roadLon off the road geometry.
    if (this.pointInBuilding(rLat, rLon, bldg)) return null;

    const depthM =
      precomputed?.depthM ?? this._distanceToWall(res.lat, res.lon, bldg);
    if (depthM > this.MAX_PUSH_DEPTH_M) return null;

    const segLenM = GeoUtils.haversineMeters(pLat, pLon, rLat, rLon);
    if (!(segLenM > 1e-3)) return null;

    const sExit = this._segmentExitAlpha(
      pLat,
      pLon,
      rLat,
      rLon,
      res.alpha,
      bldg,
    );
    const marginAlpha = this.MARGIN_M / segLenM;
    let nextAlpha = Math.min(1.0, sExit + marginAlpha);
    if (nextAlpha <= res.alpha) return null;

    // Guard against amplifying a weak / wrong-street match across a building.
    if ((nextAlpha - res.alpha) * segLenM > this.MAX_PUSH_M) {
      return null;
    }

    let finalLat = pLat + nextAlpha * (rLat - pLat);
    let finalLon = pLon + nextAlpha * (rLon - pLon);
    // If the margin stepped into a neighbouring building across a tight gap,
    // stop just outside the wall instead of jumping to the road centreline.
    if (this._findContainingBuilding(finalLat, finalLon, nearby)) {
      nextAlpha = Math.min(1.0, sExit + 0.05 / segLenM);
      finalLat = pLat + nextAlpha * (rLat - pLat);
      finalLon = pLon + nextAlpha * (rLon - pLon);
      if (this._findContainingBuilding(finalLat, finalLon, nearby)) {
        return null;
      }
    }

    return { alpha: nextAlpha, lat: finalLat, lon: finalLon };
  },

  /**
   * Push a single road-matched snap entry outside a solid building in `nearby`
   * onto the pavement, mutating `res` in place unless doing so would introduce
   * a hairpin reversal between `prevAnchor` and `nextAnchor`.
   *
   * @returns {boolean} true if `res` was moved
   */
  pushIfClean(pLat, pLon, res, nearby, prevAnchor = null, nextAnchor = null) {
    const push = this.computePush(pLat, pLon, res, nearby);
    if (!push) return false;
    if (
      prevAnchor &&
      nextAnchor &&
      this.isHairpinTurn(prevAnchor, push, nextAnchor, res)
    ) {
      return false;
    }
    res.alpha = push.alpha;
    res.lat = push.lat;
    res.lon = push.lon;
    return true;
  },

  /**
   * Cosine of the turning angle at `mid` along `prev → mid → next` (+1 =
   * straight ahead, 0 = 90° corner, −1 = 180° hairpin reversal), or NaN when
   * either leg is shorter than 0.5 m.
   */
  _turnCos(prev, mid, next) {
    const { degToMeterLat: my, degToMeterLon: mx } = GeoUtils.getGeodesicScale(
      mid.lat,
    );
    const ax = (mid.lon - prev.lon) * mx;
    const ay = (mid.lat - prev.lat) * my;
    const bx = (next.lon - mid.lon) * mx;
    const by = (next.lat - mid.lat) * my;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 0.5 || lb < 0.5) return NaN;
    return (ax * bx + ay * by) / (la * lb);
  },

  /**
   * True when changing a turn's cosine from `cosBefore` to `cosAfter` creates
   * a new > 120° hairpin reversal or sharpens an existing bend into a tighter
   * doubling-back tail.
   */
  _isHairpinChange(cosBefore, cosAfter) {
    if (!(cosAfter < -0.5)) return false; // ≤ 120° turn is fine (incl. 90° corners)
    return (
      isNaN(cosBefore) || cosBefore >= -0.25 || cosAfter < cosBefore - 0.15
    );
  },

  /**
   * True when moving `midBefore` to `midAfter` between `prev` and `next`
   * creates a new > 120° hairpin reversal or sharpens an existing bend into
   * a tighter doubling-back tail.
   */
  isHairpinTurn(prev, midAfter, next, midBefore) {
    return this._isHairpinChange(
      this._turnCos(prev, midBefore, next),
      this._turnCos(prev, midAfter, next),
    );
  },

  /**
   * True when pushing `entries[rStart..rEnd]` to `pushed` would introduce a
   * sharp (> 120°) hairpin reversal / doubling-back tail at any point in or
   * immediately bordering the run that was not already a reversal before.
   */
  _introducesHairpin(entries, rStart, rEnd, pushed) {
    const n = entries.length;
    const before = (k) => entries[k].res;
    const after = (k) =>
      k >= rStart && k <= rEnd ? pushed[k - rStart] : entries[k].res;
    const lo = Math.max(1, rStart - 1);
    const hi = Math.min(n - 2, rEnd + 1);
    for (let k = lo; k <= hi; k++) {
      const cosBefore = this._turnCos(before(k - 1), before(k), before(k + 1));
      const cosAfter = this._turnCos(after(k - 1), after(k), after(k + 1));
      if (this._isHairpinChange(cosBefore, cosAfter)) {
        return true;
      }
    }
    return false;
  },

  /**
   * Find which matched entries fall inside a solid building footprint and
   * measure each one's depth from the nearest wall.
   */
  _collectInsideInfo(entries) {
    const n = entries.length;
    const insideInfo = new Array(n).fill(null);
    for (let t = 0; t < n; t++) {
      const { pt, cand, res } = entries[t];
      if (!cand || res.wayId == null || cand.isPassage) continue;
      const nearby = pt.nearby;
      if (!nearby || nearby.length === 0) continue;
      const bldg = this._findContainingBuilding(res.lat, res.lon, nearby);
      if (bldg) {
        insideInfo[t] = {
          bldg,
          depthM: this._distanceToWall(res.lat, res.lon, bldg),
        };
      }
    }
    return insideInfo;
  },

  /**
   * True when the indoor run `entries[rStart..rEnd]` includes a stationary
   * dwell of at least `INDOOR_DURATION_S`, detected either from a low-speed
   * GPS gap or from IMU stillness across the run's raw rows.
   */
  _hasStationaryDwell(entries, rStart, rEnd, raw, motion) {
    const n = entries.length;
    const lastRawTime = raw.length > 0 ? (raw[raw.length - 1]?.time ?? 0) : 0;

    for (let k = rStart; k <= rEnd; k++) {
      const curPt = entries[k].pt;
      const curTime = raw[curPt.idx]?.time ?? 0;
      if (k + 1 < n) {
        const nextPt = entries[k + 1].pt;
        const dwellS = Math.max(
          0,
          (raw[nextPt.idx]?.time ?? curTime) - curTime,
        );
        if (dwellS >= this.INDOOR_DURATION_S) {
          const stepM = GeoUtils.haversineMeters(
            curPt.lat,
            curPt.lon,
            nextPt.lat,
            nextPt.lon,
          );
          // A real stop inside moves very little over the gap; a GPS dropout
          // while walking past covers walking-speed distance.
          if (stepM / dwellS < this.DWELL_MAX_SPEED_MS) return true;
        }
      } else if (lastRawTime - curTime >= this.INDOOR_DURATION_S) {
        return true;
      }
    }

    // When IMU stillness is available, also count sustained stillness across
    // the run's raw rows as a real indoor stop (even if GPS drifted while
    // sitting inside a café).
    if (motion?.isStill && raw.length > 0) {
      const iStart = entries[rStart].pt.idx;
      const rawEnd = rEnd + 1 < n ? entries[rEnd + 1].pt.idx : raw.length - 1;
      const iEnd = Math.min(rawEnd, raw.length - 1, motion.isStill.length - 1);
      let stillS = 0;
      for (let k = iStart + 1; k <= iEnd; k++) {
        if ((!motion.valid || motion.valid[k]) && motion.isStill[k] === 1) {
          stillS += Math.max(0, (raw[k]?.time ?? 0) - (raw[k - 1]?.time ?? 0));
        }
      }
      if (stillS >= this.INDOOR_DURATION_S) return true;
    }

    return false;
  },

  /**
   * Post-pass over matched evaluation points: push shallow edge-skirting
   * points outside OSM building footprints onto the pavement, while leaving
   * genuine indoor visits (deep inside, or a stationary indoor dwell) and
   * mapped building passages untouched.
   */
  avoidBuildings(entries, raw, motion = null) {
    const n = entries.length;
    const insideInfo = this._collectInsideInfo(entries);

    let t = 0;
    while (t < n) {
      if (!insideInfo[t]) {
        t++;
        continue;
      }
      const rStart = t;
      let maxDepthM = insideInfo[t].depthM;
      while (t + 1 < n && insideInfo[t + 1]) {
        t++;
        if (insideInfo[t].depthM > maxDepthM) maxDepthM = insideInfo[t].depthM;
      }
      const rEnd = t;
      t++;

      // Leave the whole run inside when it goes deeper than edge-skirting
      // (> MAX_PUSH_DEPTH_M) or includes a stationary dwell indoors (catches
      // someone sitting still in a café, which 3 m thinning collapses into a
      // single evaluation point).
      const isIndoorVisit =
        maxDepthM > this.MAX_PUSH_DEPTH_M ||
        (maxDepthM >= this.INDOOR_DEPTH_M &&
          this._hasStationaryDwell(entries, rStart, rEnd, raw, motion));

      if (isIndoorVisit) {
        for (let k = rStart; k <= rEnd; k++) entries[k].res.indoor = true;
        continue;
      }

      // Compute pushes for the entire run first (all-or-nothing): never leave
      // a single stranded point inside a building between two pushed points,
      // and never commit a push that introduces a doubling-back hairpin tail.
      const pushed = [];
      let allClean = true;
      for (let k = rStart; k <= rEnd; k++) {
        const { pt, res } = entries[k];
        const p = this.computePush(
          pt.lat,
          pt.lon,
          res,
          pt.nearby,
          insideInfo[k],
        );
        if (!p) {
          allClean = false;
          break;
        }
        pushed.push(p);
      }

      if (!allClean || this._introducesHairpin(entries, rStart, rEnd, pushed)) {
        for (let k = rStart; k <= rEnd; k++) entries[k].res.indoor = true;
        continue;
      }

      for (let k = rStart; k <= rEnd; k++) {
        const res = entries[k].res;
        const p = pushed[k - rStart];
        res.alpha = p.alpha;
        res.lat = p.lat;
        res.lon = p.lon;
      }
    }
  },
};
