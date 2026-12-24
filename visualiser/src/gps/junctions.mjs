/**
 * Junction graph + passage classification — pure, no DOM.
 *
 * A junction here is a node where a walker either had a CHOICE (three or more
 * road-ends meet) or the road's CHARACTER changes (highway class, surface or
 * lit status differs between the way they arrive on and the way they leave on).
 *
 * Overpass geometry carries no node ids, so nodes are identified by
 * coordinate (OSM stores 7 dp, so a 6 dp key is an exact match with slack),
 * seeing mid-way T-junctions where a joining way's end coincides with a vertex
 * of the through way.
 *
 * Powers the junction-response analysis (did they turn or carry on, and what
 * did GSR do either side?) and supplies `nodeKey` to the map matcher.
 */
import { SpatialGrid } from '../spatial/spatial_grid.mjs';
import { GeoUtils } from './geo_utils.mjs';

const wrapAngleDeg = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/**
 * @typedef {{nodes: Map<string, *>, wayNodes: Map<*, string[]>}} JunctionIndex
 *   Junction nodes and each way's node ids (Junctions.buildIndex).
 */

export const Junctions = {
  /** A fix must be within this of a junction node to count as passing it. */
  PASS_RADIUS_M: 15,
  /** Distance travelled either side of the node used to measure bearings. */
  ARM_M: 25,
  /** Minimum arm length (m) for a bearing to be trusted. */
  MIN_ARM_M: 15,
  /** |turn| at or below this is "straight". */
  STRAIGHT_MAX_DEG: 25,
  /** |turn| at or above this is a "turn"; between the two is ambiguous. */
  TURN_MIN_DEG: 40,
  /** |turn| at or above this is a "reverse" (walked back the way they came). */
  REVERSE_MIN_DEG: 135,
  /** A fix further than this (m) from its matched way is off the network and
   *  says nothing about which road the walker was on. */
  MAX_WAY_DIST_M: 20,
  /** Passages within this many metres of track of each other are one decision
   *  (wide crossroads, dual-carriageway intersections, pedestrian crossing islands,
   *  and parallel pavements each carry multiple nodes for the same intersection).
   *  Merged within 15–20 m so multi-node crossroads do not collide and get
   *  dropped under window clipping. */
  MERGE_M: 20,
  /** Maximum diameter/span (m) of a single crossroads cluster along the track.
   *  Prevents chaining along a whole street if nodes are closely spaced. */
  MAX_CLUSTER_SPAN_M: 25,
  /** Highway tags that are non-thoroughfares and must not create fake junctions. */
  NON_ROAD_HIGHWAY: new Set([
    'bus_stop',
    'platform',
    'street_lamp',
    'traffic_signals',
    'crossing',
    'stop',
    'give_way',
    'milestone',
    'speed_camera',
    'passing_place',
    'turning_circle',
    'turning_loop',
    'mini_roundabout',
    'motorway_junction',
    'elevator',
    'emergency_bay',
    'rest_area',
    'services',
    'proposed',
    'construction',
    'planned',
    'razed',
    'dismantled',
    'abandoned',
  ]),
  /** footway=* values that are the pavement/crossing furniture of a road, not
   *  routes in their own right.  Mapped as separate ways, they add degree-3
   *  nodes all along a street (spurs, crossing connectors) that are not
   *  decisions.  They are left out of the junction index; a walker snapped to
   *  one is matched to nearby road nodes instead (see classifyPassages). */
  PEDESTRIAN_ADJUNCT_FOOTWAY: new Set(['sidewalk', 'crossing']),
  /** Fixes near one node are one visit until the track gets further than this
   *  (m) from it.  Loitering at a crossing — waiting for a signal, GPS wander —
   *  stays inside this and is one passage, not several. */
  VISIT_LEAVE_M: 30,
  /** Minimum distance (m) a mid-block control fix must be from any candidate junction node. */
  CONTROL_MIN_NODE_DIST_M: 30,
  /** Minimum distance (m of track) a control fix must be from any detected junction passage. */
  CONTROL_MIN_PASSAGE_DIST_M: 30,
  /** Minimum distance (m of track) between consecutive control samples along the same road. */
  CONTROL_SPACING_M: 25,
  /** Search radius (s) either side of a GPS junction passage to locate the physical gyro turn. */
  GYRO_TURN_SEARCH_S: 8,
  /** Minimum peak horizontal turn rate (deg/s) for a gyro turn to anchor a junction. */
  GYRO_TURN_PEAK_MIN_DPS: 15,
  /** Turn-rate threshold (deg/s) marking the start and end of a gyro turn. */
  GYRO_TURN_ONSET_DPS: 5,
  /** Maximum brief pause (s) inside a turn (e.g. checking traffic) to bridge across. */
  GYRO_TURN_GAP_S: 1.5,
  /** Minimum integrated gyro turn angle (deg) in the junction's direction to trust it. */
  GYRO_TURN_MIN_DEG: 20,

  nodeKey(lat, lon) {
    if (
      lat == null ||
      lon == null ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon)
    ) {
      return '';
    }
    return `${lat.toFixed(6)},${lon.toFixed(6)}`;
  },

  /** True for a sidewalk / crossing way (see PEDESTRIAN_ADJUNCT_FOOTWAY). */
  isPedestrianAdjunct(way) {
    const t = way?.tags;
    return (
      t?.highway === 'footway' && this.PEDESTRIAN_ADJUNCT_FOOTWAY.has(t.footway)
    );
  },

  /** Car-park internals (service=parking_aisle) are not places a walker
   *  chooses a route, so they never create junction nodes. */
  isParkingAisle(way) {
    return way?.tags?.service === 'parking_aisle';
  },

  /** Cumulative track distance (m) at each fix. */
  _cumulative(pts) {
    const cum = new Array(pts.length).fill(0);
    for (let k = 1; k < pts.length; k++) {
      cum[k] =
        cum[k - 1] +
        GeoUtils.haversineMeters(
          pts[k - 1].lat,
          pts[k - 1].lon,
          pts[k].lat,
          pts[k].lon,
        );
    }
    return cum;
  },

  /**
   * Signed deflection (deg) between the leg pts[a]→pts[b] and the leg
   * pts[c]→pts[d], on snapped positions and (when every fix carries them) raw
   * ones.  `raw` is null when any raw position is missing.
   * @returns {{turn:number, raw:number|null}}
   */
  _deflection(pts, a, b, c, d) {
    const pa = pts[a];
    const pb = pts[b];
    const pc = pts[c];
    const pd = pts[d];
    const turn = wrapAngleDeg(
      GeoUtils.bearingDeg(pc.lat, pc.lon, pd.lat, pd.lon) -
        GeoUtils.bearingDeg(pa.lat, pa.lon, pb.lat, pb.lon),
    );
    if (
      pa.rawLat == null ||
      pa.rawLon == null ||
      pb.rawLat == null ||
      pb.rawLon == null ||
      pc.rawLat == null ||
      pc.rawLon == null ||
      pd.rawLat == null ||
      pd.rawLon == null
    ) {
      return { turn, raw: null };
    }
    return {
      turn,
      raw: wrapAngleDeg(
        GeoUtils.bearingDeg(pc.rawLat, pc.rawLon, pd.rawLat, pd.rawLon) -
          GeoUtils.bearingDeg(pa.rawLat, pa.rawLon, pb.rawLat, pb.rawLon),
      ),
    };
  },

  /**
   * Coarse lat/lon grid over junction nodes for radius queries.  Cells are
   * 0.001° (≥ 55 m wide at UK latitudes), so a 3×3 block covers any radius up
   * to ~30 m; callers still apply their own exact distance test.
   * @returns {{near: (lat: number, lon: number) => Array<*>}}
   */
  _nodeGrid(nodes) {
    const grid = new SpatialGrid(0.001);
    for (const n of nodes.values()) {
      grid.insertPoint(n.lat, n.lon, n);
    }
    return {
      near: (lat, lon) => grid.getNearby(lat, lon),
    };
  },

  /** True when the two ways share at least one vertex. */
  waysShareNode(coordsA, coordsB) {
    if (!coordsA || !coordsB) return false;
    const keys = new Set(
      coordsA.map((c) => this.nodeKey(c?.lat, c?.lon)).filter(Boolean),
    );
    return coordsB.some((c) => {
      const k = this.nodeKey(c?.lat, c?.lon);
      return k !== '' && keys.has(k);
    });
  },

  /** Highway class / surface / lit — what a walker perceives as "the road". */
  characterOf(way) {
    const t = way?.tags || {};
    return `${t.highway || ''}|${t.surface || ''}|${t.lit || ''}`;
  },

  /**
   * Index every node shared by two or more ways, or touched by a way end
   * (a candidate junction).  `degree` counts road-ends: a through vertex adds
   * 2, a way end adds 1, so a side road joining a through road gives 3.
   *
   * @param {Array} ways Overpass ways ({id, tags, coordinates})
   * @returns {JunctionIndex}
   */
  buildIndex(ways) {
    const nodes = new Map();
    for (const w of ways) {
      if (
        w.type !== 'way' ||
        !w.tags?.highway ||
        this.NON_ROAD_HIGHWAY.has(w.tags.highway) ||
        this.isPedestrianAdjunct(w) ||
        this.isParkingAisle(w) ||
        !w.coordinates ||
        w.coordinates.length < 2
      ) {
        continue;
      }
      const last = w.coordinates.length - 1;
      w.coordinates.forEach((c, i) => {
        const key = this.nodeKey(c.lat, c.lon);
        let n = nodes.get(key);
        if (!n) {
          n = { key, lat: c.lat, lon: c.lon, degree: 0, ways: new Map() };
          nodes.set(key, n);
        }
        n.degree += i === 0 || i === last ? 1 : 2;
        n.ways.set(w.id, w);
      });
    }
    // A node touched by a single way can't be a junction.
    const wayNodes = new Map();
    for (const [key, n] of nodes) {
      if (n.ways.size < 2) {
        nodes.delete(key);
        continue;
      }
      for (const id of n.ways.keys()) {
        if (!wayNodes.has(id)) wayNodes.set(id, []);
        wayNodes.get(id).push(key);
      }
    }

    // 2D Junction clustering: group junction nodes connected along any way within MERGE_M,
    // bounded by MAX_CLUSTER_SPAN_M to prevent runaway single-linkage chaining along a street.
    const clusters = new Map();
    for (const key of nodes.keys()) {
      clusters.set(key, new Set([key]));
    }

    const pairs = [];
    for (const nodeKeys of wayNodes.values()) {
      for (let a = 0; a < nodeKeys.length; a++) {
        const nA = nodes.get(nodeKeys[a]);
        if (!nA) continue;
        for (let b = a + 1; b < nodeKeys.length; b++) {
          const nB = nodes.get(nodeKeys[b]);
          if (!nB) continue;
          const d = GeoUtils.haversineMeters(nA.lat, nA.lon, nB.lat, nB.lon);
          if (d <= this.MERGE_M) {
            pairs.push({ keyA: nodeKeys[a], keyB: nodeKeys[b], d });
          }
        }
      }
    }

    pairs.sort((p1, p2) => p1.d - p2.d);

    for (const { keyA, keyB } of pairs) {
      const cA = clusters.get(keyA);
      const cB = clusters.get(keyB);
      if (!cA || !cB || cA === cB) continue;

      let canMerge = true;
      for (const u of cA) {
        const nU = nodes.get(u);
        if (!nU) continue;
        for (const v of cB) {
          const nV = nodes.get(v);
          if (!nV) continue;
          if (
            GeoUtils.haversineMeters(nU.lat, nU.lon, nV.lat, nV.lon) >
            this.MAX_CLUSTER_SPAN_M
          ) {
            canMerge = false;
            break;
          }
        }
        if (!canMerge) break;
      }

      if (canMerge) {
        for (const v of cB) {
          cA.add(v);
          clusters.set(v, cA);
        }
      }
    }

    // Assign canonical clusterKey, clusterSize, clusterWays, and clusterDegree to each node
    const uniqueClusters = new Set(clusters.values());
    for (const compSet of uniqueClusters) {
      const comp = [...compSet].sort();
      const canonical = comp[0];
      const clusterWays = new Map();
      let maxDegree = 0;
      for (const k of comp) {
        const nd = nodes.get(k);
        if (nd) {
          if (nd.degree > maxDegree) maxDegree = nd.degree;
          for (const [wid, wobj] of nd.ways) {
            clusterWays.set(wid, wobj);
          }
        }
      }
      for (const k of comp) {
        const nd = nodes.get(k);
        if (nd) {
          nd.clusterKey = canonical;
          nd.clusterWays = clusterWays;
          nd.clusterDegree = maxDegree;
        }
      }
    }

    return { nodes, wayNodes };
  },

  /**
   * Matched fixes for classifyPassages: one entry per raw row that snapped to a
   * way.  Shared by the junction analysis and the map debug layer so both see
   * identical input.
   *
   * @param {Array<{time:number,lat:number,lon:number}>} raw
   * @param {Array<{lat:number,lon:number,wayId:*,dist?:number}|null>} snapped
   */
  buildPts(raw, snapped) {
    const pts = [];
    for (let i = 0; i < raw.length; i++) {
      const sg = snapped[i];
      const rawPt = raw[i];
      if (sg && !isNaN(sg.lat) && !isNaN(sg.lon) && sg.wayId != null) {
        pts.push({
          idx: i,
          time: rawPt.time,
          lat: sg.lat,
          lon: sg.lon,
          wayId: sg.wayId,
          dist: sg.dist ?? 0,
          rawLat: rawPt.lat,
          rawLon: rawPt.lon,
        });
      }
    }
    return pts;
  },

  /**
   * Classify every junction the matched track passes.
   *
   * @param {Array<{idx:number,time:number,lat:number,lon:number,wayId:*,dist?:number,rawLat?:number,rawLon?:number}>} pts
   *   matched fixes in time order (snapped position + way).  When rawLat/rawLon
   *   are given, a passage is only turn/straight/reverse if snapped and raw agree.
   * @param {Array} ways Overpass ways covering the track.
   * @param {{includeControl?: boolean, index?: JunctionIndex, motion?: import('./motion_imu.mjs').MotionSummary|null, raw?: Array<{time:number}>|null}} [opts] - index: a buildIndex result to reuse
   * @returns {Array<object>} one entry per passage, time-ordered:
   *   {key, lat, lon, i, idx, time, iBefore, iAfter, kind, degree, decision,
   *    turnAngleDeg, rawTurnAngleDeg, inWay, outWay, inClass, outClass}
   *   kind: 'choice' | 'change' | 'choice+change' | 'control'
   *   decision: 'straight' | 'turn' | 'reverse' | 'ambiguous' | 'control'
   */
  classifyPassages(pts, ways, opts = {}) {
    const { nodes, wayNodes } = opts.index || this.buildIndex(ways);
    const R = this.PASS_RADIUS_M;
    const cum = this._cumulative(pts);

    // 1. Candidate (node, fix) pairs.  A fix on a road/path only checks the
    // nodes of its own way.  A fix on a sidewalk/crossing — which is not in
    // the index — checks every road node within reach, since that is the only
    // way a pavement walker can be seen passing a side street.
    const wayMap = new Map();
    for (const w of ways) if (w?.id != null) wayMap.set(w.id, w);
    const grid = this._nodeGrid(nodes);
    const byNode = new Map();
    pts.forEach((p, i) => {
      if (!this._onWay(p)) return;
      const addNode = (n) => {
        const d = GeoUtils.haversineMeters(p.lat, p.lon, n.lat, n.lon);
        if (d > R) return;
        let list = byNode.get(n.key);
        if (!list) {
          list = [];
          byNode.set(n.key, list);
        }
        list.push({ i, d });
      };
      if (this.isPedestrianAdjunct(wayMap.get(p.wayId))) {
        for (const n of grid.near(p.lat, p.lon)) addNode(n);
      } else {
        const keys = wayNodes.get(p.wayId);
        if (!keys) return;
        for (const k of keys) addNode(nodes.get(k));
      }
    });

    // 2. Split each node's hits into separate visits, keep the closest fix.
    const passages = [];
    for (const [key, hits] of byNode) {
      const n = nodes.get(key);
      let run = [hits[0]];
      const flush = () => {
        // Closest fix first; if its arms are unusable (mid-wobble, too short)
        // fall back to the next closest rather than losing the visit.
        for (const h of [...run].sort((a, b) => a.d - b.d)) {
          const p = this._passage(pts, n, h.i, cum, wayMap);
          if (p) {
            passages.push(p);
            break;
          }
        }
      };
      for (let h = 1; h < hits.length; h++) {
        let farthest = 0;
        for (let k = hits[h - 1].i + 1; k < hits[h].i; k++) {
          farthest = Math.max(
            farthest,
            GeoUtils.haversineMeters(pts[k].lat, pts[k].lon, n.lat, n.lon),
          );
        }
        if (farthest > this.VISIT_LEAVE_M) {
          flush();
          run = [];
        }
        run.push(hits[h]);
      }
      flush();
    }
    let juncs = this._mergeNearby(
      passages.sort((a, b) => a.i - b.i),
      cum,
      pts,
    );
    if (opts.motion && opts.raw) {
      juncs = this.refineTurnTimingWithGyro(juncs, pts, opts.raw, opts.motion);
    }
    if (opts.includeControl) {
      const controls = this.findControlPassages(pts, ways, juncs, cum, {
        nodes,
        wayNodes,
        grid,
        wayMap,
      });
      return [...juncs, ...controls].sort((a, b) => a.i - b.i);
    }
    return juncs;
  },

  /**
   * Refine turn/reverse junction passage timing using the Cardputer gyroscope
   * (`motion.yawRateRadS`, anticlockwise from above). GPS snapping places a
   * passage at the closest fix to the OSM intersection node, which can be
   * several seconds off the physical corner; the gyro pinpoints the exact turn
   * onset (`timeEnter`), peak (`time`), and completion (`timeExit`) to 0.1 s.
   *
   * Straight, ambiguous, and control passages — and turns where the gyro was
   * invalid (e.g. device flipped mid-corner) or saw no clear turn — are left
   * unchanged.
   *
   * @param {Array<any>} passages
   * @param {Array<any>} pts
   * @param {Array<{time:number}>} raw
   * @param {import('./motion_imu.mjs').MotionSummary|null|undefined} motion
   * @returns {Array<any>}
   */
  refineTurnTimingWithGyro(passages, pts, raw, motion) {
    if (
      !passages?.length ||
      !raw?.length ||
      !motion?.yawRateRadS ||
      !motion?.turnValid ||
      motion.yawRateRadS.length !== raw.length
    ) {
      return passages;
    }
    const n = raw.length;
    const RAD_TO_DEG = 180 / Math.PI;
    const DEG_TO_RAD = Math.PI / 180;
    const peakMinRad = this.GYRO_TURN_PEAK_MIN_DPS * DEG_TO_RAD;
    const onsetRad = this.GYRO_TURN_ONSET_DPS * DEG_TO_RAD;

    const findIdxAtOrAfter = (t) => {
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (raw[mid].time < t) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    return passages.map((p, idxP) => {
      const isReverse = p.decision === 'reverse';
      if (
        (p.decision !== 'turn' && !isReverse) ||
        !Number.isFinite(p.turnAngleDeg) ||
        (!isReverse && p.turnAngleDeg === 0)
      ) {
        return p;
      }
      const tEnter = p.timeEnter ?? p.time;
      const tExit = p.timeExit ?? p.time;
      const prev = idxP > 0 ? passages[idxP - 1] : null;
      const next = idxP + 1 < passages.length ? passages[idxP + 1] : null;
      const prevMid = prev
        ? 0.5 * ((prev.timeExit ?? prev.time) + tEnter)
        : -Infinity;
      const nextMid = next
        ? 0.5 * (tExit + (next.timeEnter ?? next.time))
        : Infinity;
      const armStart =
        p.iBefore != null && pts?.[p.iBefore] ? pts[p.iBefore].time : -Infinity;
      const armEnd =
        p.iAfter != null && pts?.[p.iAfter] ? pts[p.iAfter].time : Infinity;
      const loTime = Math.max(
        armStart,
        prevMid,
        tEnter - this.GYRO_TURN_SEARCH_S,
      );
      const hiTime = Math.min(armEnd, nextMid, tExit + this.GYRO_TURN_SEARCH_S);
      if (
        !(hiTime > loTime) ||
        raw[n - 1].time < loTime ||
        raw[0].time > hiTime
      ) {
        return p;
      }

      const kLo = findIdxAtOrAfter(loTime);
      let kHi = findIdxAtOrAfter(hiTime);
      if (raw[kHi].time > hiTime) kHi--;
      if (kHi < kLo) return p;

      // turnAngleDeg is clockwise-positive (bearing change); yawRateRadS is
      // anticlockwise-positive. For a ~180° U-turn ('reverse'), GPS bearing
      // wraps at ±180° so its sign is arbitrary — accept whichever turn
      // direction has the strongest physical gyro peak.
      let expectedSign = isReverse ? 0 : -Math.sign(p.turnAngleDeg);
      let kPeak = -1;
      let peakSigned = 0;
      for (let k = kLo; k <= kHi; k++) {
        if (!motion.turnValid[k]) continue;
        const rate = motion.yawRateRadS[k];
        const s = isReverse ? Math.abs(rate) : expectedSign * rate;
        if (s > peakSigned) {
          peakSigned = s;
          kPeak = k;
        }
      }
      if (kPeak < 0 || peakSigned < peakMinRad) return p;
      if (isReverse) expectedSign = Math.sign(motion.yawRateRadS[kPeak]);

      // Walk outward from kPeak, bridging brief pauses (e.g. checking traffic
      // mid-corner) up to GYRO_TURN_GAP_S as long as the walker doesn't turn
      // strongly back the opposite way.
      const walkBound = (dir, limit) => {
        let bound = kPeak;
        let lastActive = kPeak;
        for (let k = kPeak + dir; dir < 0 ? k >= limit : k <= limit; k += dir) {
          if (!motion.turnValid[k]) break;
          const s = expectedSign * motion.yawRateRadS[k];
          if (s >= onsetRad) {
            bound = k;
            lastActive = k;
          } else if (
            s <= -onsetRad ||
            Math.abs(raw[k].time - raw[lastActive].time) > this.GYRO_TURN_GAP_S
          ) {
            break;
          }
        }
        return bound;
      };
      const kStart = walkBound(-1, kLo);
      const kEnd = walkBound(1, kHi);

      let integratedDeg = 0;
      for (let k = kStart; k <= kEnd; k++) {
        if (!motion.turnValid[k]) continue;
        const dt =
          k > 0
            ? Math.max(0, raw[k].time - raw[k - 1].time)
            : k + 1 < n
              ? Math.max(0, raw[k + 1].time - raw[k].time)
              : 0;
        integratedDeg += expectedSign * motion.yawRateRadS[k] * dt * RAD_TO_DEG;
      }
      if (integratedDeg < this.GYRO_TURN_MIN_DEG) return p;

      return {
        ...p,
        time: raw[kPeak].time,
        timeEnter: raw[kStart].time,
        timeExit: raw[kEnd].time,
        idx: kPeak,
        gyroTurnTimed: true,
        gyroTurnDeg: -expectedSign * integratedDeg,
      };
    });
  },

  /**
   * Walk along `pts` from `i` in direction `dir` (-1 or +1) up to `ARM_M`
   * (optionally stopping if `wayId` changes), returning the arm endpoint index
   * if it reaches at least `MIN_ARM_M`, else -1.
   * @private
   */
  _arm(pts, cum, i, dir, sameWay = false) {
    let j = i;
    const targetWay = pts[i].wayId;
    while (
      j + dir >= 0 &&
      j + dir < pts.length &&
      Math.abs(cum[j + dir] - cum[i]) < this.ARM_M
    ) {
      if (sameWay && pts[j + dir].wayId !== targetWay) break;
      j += dir;
    }
    return Math.abs(cum[j] - cum[i]) >= this.MIN_ARM_M ? j : -1;
  },

  /**
   * Identify mid-block control passages along straight road segments away from any junction.
   *
   * @param {Array} pts matched fixes in time order
   * @param {Array} ways Overpass ways covering the track
   * @param {Array} juncPassages already classified junction passages
   * @param {number[]} [cum] cumulative track distance array (optional, computed if missing)
   * @param {{nodes: Map<*, *>, wayNodes?: *, grid?: *, wayMap?: Map<*, *>}|null} [cache] pre-built index
   * @returns {Array<object>} control passages
   */
  findControlPassages(pts, ways, juncPassages = [], cum = null, cache = null) {
    if (!pts || pts.length < 2) return [];
    cum ??= this._cumulative(pts);

    const { nodes } = cache || this.buildIndex(ways);
    const grid = cache?.grid || this._nodeGrid(nodes);
    let wayMap = cache?.wayMap;
    if (!wayMap) {
      wayMap = new Map();
      for (const w of ways) {
        if (w?.id != null) wayMap.set(w.id, w);
      }
    }

    const juncBounds = juncPassages.map((jp) => [
      jp.iBefore != null ? cum[jp.iBefore] : cum[jp.i],
      jp.iAfter != null ? cum[jp.iAfter] : cum[jp.i],
    ]);
    const minJuncDist = this.CONTROL_MIN_PASSAGE_DIST_M;
    const candidates = [];

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!this._onWay(p)) continue;
      const w = wayMap.get(p.wayId);
      if (!w) continue;

      // 1. Distance along track from the nearest junction passage or cluster extent
      const ci = cum[i];
      let juncDist = Infinity;
      let tooCloseToJunc = false;
      for (let j = 0; j < juncBounds.length; j++) {
        const [jMin, jMax] = juncBounds[j];
        const d = Math.max(jMin - ci, ci - jMax, 0);
        if (d < minJuncDist) {
          tooCloseToJunc = true;
          break;
        }
        if (d < juncDist) juncDist = d;
      }
      if (tooCloseToJunc) continue;

      // 2. Spatial distance from any candidate junction node
      let tooCloseToNode = false;
      for (const n of grid.near(p.lat, p.lon)) {
        if (
          GeoUtils.haversineMeters(p.lat, p.lon, n.lat, n.lon) <
          this.CONTROL_MIN_NODE_DIST_M
        ) {
          tooCloseToNode = true;
          break;
        }
      }
      if (tooCloseToNode) continue;

      // 3. Arms before and after must stay on this way and be straight
      const iBefore = this._arm(pts, cum, i, -1, true);
      const iAfter = this._arm(pts, cum, i, 1, true);
      if (iBefore < 0 || iAfter < 0) continue;

      const { turn, raw: rawTurn } = this._deflection(
        pts,
        iBefore,
        i,
        i,
        iAfter,
      );
      if (this._label(turn) !== 'straight') continue;
      if (rawTurn != null && this._label(rawTurn) !== 'straight') continue;

      const charStr = this.characterOf(w);
      candidates.push({
        juncDist,
        passage: {
          key: `ctrl_${p.wayId}_${p.time}`,
          lat: p.lat,
          lon: p.lon,
          i,
          idx: p.idx,
          time: p.time,
          iBefore,
          iAfter,
          kind: 'control',
          degree: 2,
          decision: 'control',
          turnAngleDeg: turn,
          rawTurnAngleDeg: rawTurn,
          inWay: p.wayId,
          outWay: p.wayId,
          inClass: charStr,
          outClass: charStr,
        },
      });
    }

    // Farthest from a junction first; ties keep track order.
    const byIsolation = candidates
      .map((c, k) => ({ ...c, k }))
      .sort((a, b) => b.juncDist - a.juncDist || a.k - b.k);
    const accepted = [];
    for (const c of byIsolation) {
      const at = cum[c.passage.i];
      if (
        accepted.some((a) => Math.abs(cum[a.i] - at) < this.CONTROL_SPACING_M)
      ) {
        continue;
      }
      accepted.push(c.passage);
    }
    return accepted.sort((a, b) => a.i - b.i);
  },

  /**
   * Collapse passages within MERGE_M of track into one unified junction.
   * Wide crossroads, dual-carriageway intersections, pedestrian crossing islands,
   * and parallel pavements produce multiple candidate nodes along the path within 15–20 m.
   * Grouping them avoids self-collision under window clipping and preserves
   * the overall crossing decision.
   */
  _mergeNearby(sorted, cum, pts = null) {
    if (!sorted || sorted.length === 0) return [];

    const rank = (p) =>
      (p.kind === 'choice+change' ? 1e3 : 0) +
      (p.decision === 'turn' ? 500 : 0) +
      (p.degree ?? 0);

    const clusters = [];
    let currentCluster = [sorted[0]];

    for (let k = 1; k < sorted.length; k++) {
      const p = sorted[k];
      const prev = sorted[k - 1];
      const clusterStart = currentCluster[0];
      const gapToPrev = cum[p.i] - cum[prev.i];
      const spanFromStart = cum[p.i] - cum[clusterStart.i];

      if (
        gapToPrev <= this.MERGE_M &&
        spanFromStart <= this.MAX_CLUSTER_SPAN_M
      ) {
        currentCluster.push(p);
      } else {
        clusters.push(currentCluster);
        currentCluster = [p];
      }
    }
    clusters.push(currentCluster);

    return clusters.map((cluster) => {
      if (cluster.length === 1) {
        const p = cluster[0];
        return {
          ...p,
          timeEnter: p.time,
          timeExit: p.time,
          clusterSpanM: 0,
          mergedCount: 1,
        };
      }

      // Representative passage is the richest/most definitive node in the cluster
      const best = cluster.reduce((a, b) => (rank(b) > rank(a) ? b : a));

      const canonicalKey = [...new Set(cluster.map((p) => p.key))].sort()[0];

      // Span approach and exit arms across the entire crossroads cluster
      const iBefore = Math.min(...cluster.map((p) => p.iBefore));
      const iAfter = Math.max(...cluster.map((p) => p.iAfter));
      const maxDegree = Math.max(...cluster.map((p) => p.degree ?? 0));
      const hasChoice = cluster.some((p) => p.kind?.includes('choice'));
      const hasChange = cluster.some((p) => p.kind?.includes('change'));
      const kind =
        hasChoice && hasChange
          ? 'choice+change'
          : hasChoice
            ? 'choice'
            : 'change';

      // Overall trajectory deflection across the whole multi-node crossroads
      const first = cluster[0];
      const last = cluster[cluster.length - 1];
      let clusterTurnAngle = null;
      let clusterDecision = null;
      let clusterRawTurnAngle = null;
      if (pts?.[iBefore] && pts[iAfter] && pts[first.i] && pts[last.i]) {
        const d = this._deflection(pts, iBefore, first.i, last.i, iAfter);
        clusterTurnAngle = d.turn;
        clusterRawTurnAngle = d.raw;
        clusterDecision = this._label(d.turn);
      }

      // The overall path through the crossroads decides. A single node's arms
      // overlap the rest of the cluster, so a jog between staggered nodes reads
      // as a turn at one node even when the walker carried straight on; the
      // per-node labels are only a fallback when the overall angle can't be measured.
      let decision = best.decision;
      if (clusterDecision != null) {
        decision = clusterDecision;
      } else if (cluster.some((p) => p.decision === 'turn')) {
        decision = 'turn';
      } else if (cluster.some((p) => p.decision === 'reverse')) {
        decision = 'reverse';
      } else if (cluster.some((p) => p.decision === 'straight')) {
        decision = 'straight';
      }

      if (
        clusterRawTurnAngle != null &&
        this._label(clusterRawTurnAngle) !== decision
      ) {
        decision = 'ambiguous';
      }

      const turnPassages = cluster.filter((p) => p.decision === 'turn');
      const turnPassage =
        turnPassages.length > 0
          ? turnPassages.reduce((a, b) =>
              Math.abs(b.turnAngleDeg ?? 0) > Math.abs(a.turnAngleDeg ?? 0)
                ? b
                : a,
            )
          : null;
      const turnAngleDeg =
        clusterTurnAngle ??
        (turnPassage ? turnPassage.turnAngleDeg : best.turnAngleDeg);
      const rawTurnAngleDeg =
        clusterRawTurnAngle != null
          ? clusterRawTurnAngle
          : turnPassage
            ? turnPassage.rawTurnAngleDeg
            : best.rawTurnAngleDeg;

      // Temporal anchor: anchor time to the entrance of the crossroads cluster
      // so the "before" approach window is strictly prior to entering the junction.
      const timeEnter = first.time;
      const timeExit = last.time;
      const clusterSpanM = cum[last.i] - cum[first.i];

      return {
        ...best,
        key: canonicalKey,
        time: timeEnter,
        timeEnter,
        timeExit,
        clusterSpanM,
        degree: maxDegree,
        kind,
        decision,
        turnAngleDeg,
        rawTurnAngleDeg,
        inWay: first.inWay,
        outWay: last.outWay,
        inClass: first.inClass,
        outClass: last.outClass,
        iBefore,
        iAfter,
        mergedCount: cluster.length,
      };
    });
  },

  _onWay(p) {
    return p.wayId != null && !(p.dist > this.MAX_WAY_DIST_M);
  },

  _label(turnDeg) {
    const abs = Math.abs(turnDeg);
    if (abs <= this.STRAIGHT_MAX_DEG) return 'straight';
    if (abs >= this.REVERSE_MIN_DEG) return 'reverse';
    if (abs >= this.TURN_MIN_DEG) return 'turn';
    return 'ambiguous';
  },

  /** Build one passage at fix index i of node n, or null if not a real one. */
  _passage(pts, n, i, cum, wayMap = null) {
    const iBefore = this._arm(pts, cum, i, -1, false);
    const iAfter = this._arm(pts, cum, i, 1, false);
    if (iBefore < 0 || iAfter < 0) return null;

    // The walker's dominant way over an arm: preferably one meeting at this
    // node, else (a pavement walker, whose sidewalk is not in the index)
    // whatever way they were on.
    const dominantWay = (from, to) => {
      const waysMap = n.clusterWays || n.ways;
      const tally = (accept) => {
        const counts = new Map();
        for (let k = from; k <= to; k++) {
          const w = this._onWay(pts[k]) ? pts[k].wayId : null;
          if (w != null && accept(w)) counts.set(w, (counts.get(w) || 0) + 1);
        }
        let best = null;
        let bc = 0;
        for (const [w, c] of counts) {
          if (c > bc) {
            best = w;
            bc = c;
          }
        }
        return best;
      };
      return tally((w) => waysMap.has(w)) ?? tally(() => true);
    };
    const inWay = dominantWay(iBefore, i);
    const outWay = dominantWay(i, iAfter);
    if (inWay == null || outWay == null) return null;

    const waysMap = n.clusterWays || n.ways;
    const wayOf = (id) => waysMap.get(id) || wayMap?.get(id);
    const inClass = this.characterOf(wayOf(inWay));
    const outClass = this.characterOf(wayOf(outWay));
    const choice = (n.clusterDegree ?? n.degree) >= 3;
    const change = inClass !== outClass;
    if (!choice && !change) return null;

    // Snapping can add or hide a corner, so when the raw fixes are supplied
    // the walker only counts as having turned (or not) if both agree.
    const { turn, raw: rawTurn } = this._deflection(pts, iBefore, i, i, iAfter);
    let decision = this._label(turn);
    if (rawTurn != null && this._label(rawTurn) !== decision) {
      decision = 'ambiguous';
    }

    return {
      key: n.clusterKey || n.key,
      nodeKey: n.key,
      clusterKey: n.clusterKey || n.key,
      lat: n.lat,
      lon: n.lon,
      i,
      idx: pts[i].idx,
      time: pts[i].time,
      iBefore,
      iAfter,
      kind: choice && change ? 'choice+change' : choice ? 'choice' : 'change',
      degree: n.clusterDegree ?? n.degree,
      decision,
      turnAngleDeg: turn,
      rawTurnAngleDeg: rawTurn,
      inWay,
      outWay,
      inClass,
      outClass,
    };
  },
};
