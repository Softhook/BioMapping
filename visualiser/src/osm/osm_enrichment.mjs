/**
 * OSM Environmental Enrichment Module for Bio Mapping
 * Handles Overpass API fetching, client-side spatial grid hashing,
 * geometry reconstruction, and coordinate-to-feature spatial math.
 */

import { GSR_CONST } from '../core/constants.mjs';
import { BuildingAvoidance } from '../gps/building_avoidance.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { Junctions } from '../gps/junctions.mjs';
import { MapMatcher } from '../gps/map_match.mjs';
import { SpatialGrid } from '../spatial/spatial_grid.mjs';
import { OverpassClient } from './overpass_client.mjs';

/** @import { GSRAnalyzer } from '../signal/analyzer.mjs' */

// -- Numerical constants ---------------------------------------------------
const CELL_SIZE_DEG = 0.001; // spatial-hash cell (~111 m of latitude)
const SENTINEL_DIST = 999; // sentinel for "no feature nearby"
// "Distance to…" metrics (major road, water, green) are measured out to this
// far; anything further is SENTINEL_DIST. The spatial index only guarantees
// finding a feature within two cells (~222 m), and beyond that whether one
// turns up depends on the direction and on how large its bounding box is —
// so without a cap a 300 m distance was kept for one second and dropped as
// "none nearby" for the next.
const DIST_CAP_M = GSR_CONST.ENRICHMENT_DEFAULT.distCap;
const DEFAULT_RADIUS_M = 50; // enrichment search radius
const DEFAULT_BBOX_BUFFER_M = 100; // bounding-box padding
// Snapping spaces evaluation points at least this far apart (m), so the
// snap weight ramps over a few metres of walking, not a few rows.
const SNAP_THIN_M = 3;

// Collective-mode enrichment fetches one shared osmJson (by reference) for
// every track covering the same bbox (ui_enrichment.mjs's union-bbox fetch), but each
// enrichTrack() call used to independently re-run reconstructGeometries() AND
// buildSpatialIndex() on it — both full-cost passes over every point/way/
// relation, repeated once per track even when the input was byte-identical
// (same object). Both WeakMaps key on object identity (not content), so
// neither ever returns a stale result for a genuinely different fetch, and
// entries are collected automatically once the track/analyzer that
// referenced them is gone. _spatialIndexCache keys on the *geoms* object
// (reconstructGeometries()'s output), not osmJson directly — since geoms
// itself is already deduped per osmJson via _geomsCache, two tracks sharing
// one osmJson resolve to the same geoms reference and therefore the same
// cached spatial index too, transitively.
const _geomsCache = new WeakMap();
const _spatialIndexCache = new WeakMap();

// -- Green-space sampling grid ---------------------------------------------
// Two concentric rings at 1/2 and the full search radius, plus the centre
// point (added separately). POINTS_PER_RING is indexed by ring number 1..N,
// so entry [0] is the centre count and never read in the ring loop.
const SAMPLING_RINGS = 2; // concentric rings (excl. centre)
const POINTS_PER_RING = [1, 8, 16]; // centre, ring 1 (½r), ring 2 (r)

// -- OSM tag sets ----------------------------------------------------------
const MAJOR_ROAD_CLASSES = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
]);
// Carriageways that carry motor traffic — the "road you're near" for an
// arousal-by-road-type analysis. A footway/path/cycleway 2 m away shouldn't
// mask a residential or primary road 15 m away, so these win the road-class
// label whenever one is within the search radius.
const VEHICULAR_ROAD_CLASSES = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
]);
const AMENITY_TYPES = new Set([
  'cafe',
  'restaurant',
  'pub',
  'fast_food',
  'bar',
  'school',
  'university',
  'hospital',
  'clinic',
  'library',
  'place_of_worship',
  'parking',
  'fuel',
]);

// A `leisure=playground` is typically rubber safety surfacing and steel
// equipment, not vegetated nature — it is deliberately NOT green space.
const GREEN_LEISURE = new Set(['park', 'garden', 'nature_reserve']);
const GREEN_LANDUSE = new Set([
  'grass',
  'forest',
  'meadow',
  'recreation_ground',
  'village_green',
  'orchard',
]);
// `natural=wetland` is BOTH blue and green: it is a water feature for
// `dist_water` (see WATER_NATURAL below) AND vegetated nature for `green_pct`
// / `in_park`. A wetland geom therefore matches both _isGreenSpace and
// _isWaterSpace, and the green / water branches of _evaluatePosition run
// independently (not else-if), so it contributes to both metrics.
const GREEN_NATURAL = new Set([
  'wood',
  'scrub',
  'grassland',
  'heath',
  'wetland',
]);

const WATER_NATURAL = new Set(['water', 'wetland']);
const WATER_WATERWAY = new Set(['river', 'canal', 'stream', 'drain', 'ditch']);
const WATER_LANDUSE = new Set(['basin', 'reservoir']);

// -- Tree canopy ---------------------------------------------------------
// "Am I under / among trees" — the other half of perceived green, distinct
// from green *spaces*. `osm_tree_density_50m` (a raw count of natural=tree
// NODES) misses almost all real canopy: woodland is polygons with no tree
// nodes inside, tree-lined streets are one natural=tree_row way. So canopy_pct
// = fraction of the sampling grid that is inside a wood/forest polygon OR
// within CANOPY_BUFFER_M of a tree_row way / tree node.
const CANOPY_NATURAL_AREA = new Set(['wood']); // polygon
const CANOPY_LANDUSE_AREA = new Set(['forest']); // polygon
const CANOPY_BUFFER_M = 10; // crown reach around a tree_row / tree node

// -- Module-level helpers --------------------------------------------------

/** True when geom represents any kind of green/natural space. */
function _isGreenSpace(geom) {
  const t = geom.tags;
  if (!t) return false;
  return (
    GREEN_LEISURE.has(t.leisure) ||
    GREEN_LANDUSE.has(t.landuse) ||
    GREEN_NATURAL.has(t.natural)
  );
}

/**
 * True when geom contributes tree canopy: a wood/forest polygon, a
 * natural=tree_row way, or a natural=tree node.
 */
function _isCanopy(geom) {
  const t = geom.tags;
  if (!t) return false;
  if (t.natural === 'tree') return geom.type === 'node';
  if (t.natural === 'tree_row') return true;
  return (
    CANOPY_NATURAL_AREA.has(t.natural) || CANOPY_LANDUSE_AREA.has(t.landuse)
  );
}

/** True when geom represents any kind of water body or waterway. */
function _isWaterSpace(geom) {
  const t = geom.tags;
  if (!t) return false;
  return (
    WATER_NATURAL.has(t.natural) ||
    WATER_WATERWAY.has(t.waterway) ||
    WATER_LANDUSE.has(t.landuse)
  );
}

const TIMELINE_FIELDS = [
  ['osm_road_class', 'roadClass', 'step', null],
  ['osm_in_park', 'inPark', 'step', NaN],
  ['osm_dist_major_road', 'distMajorRoad', 'dist', NaN],
  ['osm_green_pct_50m', 'greenSpacePct', 'lerp', NaN],
  ['osm_dist_green', 'distGreen', 'dist', NaN],
  ['osm_canopy_pct_50m', 'canopyPct', 'lerp', NaN],
  ['osm_building_density_50m', 'buildingDensity', 'step', NaN],
  ['osm_dist_water', 'distWater', 'dist', NaN],
  ['osm_tree_density_50m', 'treeDensity', 'step', NaN],
  ['osm_amenity_count_50m', 'amenityCount', 'step', NaN],
];

// Carriageway width is rarely tagged in OSM, so it's estimated from lanes.
const LANE_WIDTH_M = 3.25;

/**
 * Estimated half-width (m) of a road's carriageway: half its `width` tag
 * when present, otherwise from `lanes` (or a default: 2 for a two-way road;
 * 2 for a one-way motorway/trunk, 1 for other one-way roads — a dual
 * carriageway is mapped as two one-way ways).
 */
function _halfCarriagewayM(tags) {
  const width = parseFloat(tags.width);
  if (Number.isFinite(width) && width > 0) return width / 2;
  let lanes = parseInt(tags.lanes, 10);
  if (!(lanes > 0)) {
    const oneway =
      tags.oneway === 'yes' ||
      tags.oneway === '1' ||
      tags.junction === 'roundabout';
    const big = /^(motorway|trunk)/.test(tags.highway);
    lanes = oneway && !big ? 1 : 2;
  }
  return (lanes * LANE_WIDTH_M) / 2;
}

/** Compute lat/lon centroid of a coordinate array. */
function _centroidOf(coords) {
  let sumLat = 0,
    sumLon = 0;
  for (let i = 0; i < coords.length; i++) {
    sumLat += coords[i].lat;
    sumLon += coords[i].lon;
  }
  return { lat: sumLat / coords.length, lon: sumLon / coords.length };
}

/** Shortest distance (m) from a point to any segment of a way. */
function _minDistanceToWay(lat, lon, way) {
  const coords = way.coordinates;
  let best = Infinity;
  for (let i = 0; i < coords.length - 1; i++) {
    const d = GeoUtils.distanceToSegmentMeters(
      lat,
      lon,
      coords[i].lat,
      coords[i].lon,
      coords[i + 1].lat,
      coords[i + 1].lon,
    );
    if (d < best) best = d;
  }
  return best;
}

/** Shortest distance (m) from `(lat, lon)` to a way or multipolygon relation. */
function _minDistanceToGeom(lat, lon, geom, includeInner = false) {
  if (geom.type === 'way') {
    return geom.coordinates?.length > 1
      ? _minDistanceToWay(lat, lon, geom)
      : Infinity;
  }
  if (geom.type === 'relation') {
    let best = Infinity;
    for (const way of geom.outerWays || []) {
      if (way.coordinates?.length > 1)
        best = Math.min(best, _minDistanceToWay(lat, lon, way));
    }
    if (includeInner) {
      for (const way of geom.innerWays || []) {
        if (way.coordinates?.length > 1)
          best = Math.min(best, _minDistanceToWay(lat, lon, way));
      }
    }
    return best;
  }
  return Infinity;
}

/**
 * True for a way whose first and last node differ: an outline that does not
 * close, so it encloses nothing (a stream's centre line, or one piece of a
 * larger area). A way without node ids counts as closed.
 */
function _isOpenWay(way) {
  const n = way.nodes;
  return !!n?.length && n[0] !== n[n.length - 1];
}

// Precomputed unit-circle sampling offsets; each point is weighted by the share
// of the buffer's area its annulus covers so outer rings don't dominate the vote.
const SAMPLING_UNIT_POINTS = (() => {
  const K = SAMPLING_RINGS;
  const centreR = 0.5 / K;
  const pts = [{ sinF: 0, cosF: 0, w: centreR * centreR }];
  for (let r = 1; r <= K; r++) {
    const frac = r / K;
    const nPts = POINTS_PER_RING[r];
    const inner = (r - 0.5) / K;
    const outer = Math.min(1, (r + 0.5) / K);
    const w = (outer * outer - inner * inner) / nPts;
    for (let p = 0; p < nPts; p++) {
      const a = (p / nPts) * 2 * Math.PI;
      pts.push({
        sinF: frac * Math.sin(a),
        cosF: frac * Math.cos(a),
        w,
      });
    }
  }
  return pts;
})();

/**
 * Point-in-polygon test that handles both way and relation (multipolygon)
 * geometries. Returns true if the point lies inside the green space.
 */
function _isPointInGreenSpace(geom, lat, lon) {
  return GeoUtils.pointInOsmGeom(lat, lon, geom);
}

/**
 * Build concentric-ring sampling points around (lat, lon).
 * Returns an array of {lat, lon, w} with area weights summing to 1.
 */
function _buildSamplingGrid(lat, lon, radiusMeters) {
  const { degToMeterLat, degToMeterLon } = GeoUtils.getGeodesicScale(lat);
  const radLat = radiusMeters / degToMeterLat;
  const radLon = radiusMeters / degToMeterLon;
  const points = new Array(SAMPLING_UNIT_POINTS.length);
  for (let i = 0; i < SAMPLING_UNIT_POINTS.length; i++) {
    const u = SAMPLING_UNIT_POINTS[i];
    points[i] = {
      lat: lat + radLat * u.sinF,
      lon: lon + radLon * u.cosF,
      w: u.w,
    };
  }
  return points;
}

/**
 * Join a multipolygon relation's member ways into complete rings.
 *
 * OSM draws a large park, wood or lake as several ways that meet end to end;
 * only together do they enclose the area. Tested one at a time, a piece that
 * is one side of the park encloses nothing (or, closed across its own ends,
 * the wrong sliver). Pieces that share an end node are chained here until the
 * chain closes or runs out.
 *
 * A way that is already closed, or that joins to nothing, is returned as the
 * same object. A joined ring is a new way-like object ({type, id, nodes,
 * coordinates}) carrying the id of its first piece.
 */
function _assembleRings(ways) {
  const out = [];
  const open = [];
  for (const w of ways) {
    // An open way with every node resolved can be chained.
    const joinable = _isOpenWay(w) && w.coordinates.length === w.nodes.length;
    if (joinable) open.push(w);
    else out.push(w);
  }
  if (open.length < 2) return out.concat(open);

  const byEnd = new Map(); // end node id -> open ways ending there
  const addEnd = (id, w) => {
    const list = byEnd.get(id);
    if (list) list.push(w);
    else byEnd.set(id, [w]);
  };
  for (const w of open) {
    addEnd(w.nodes[0], w);
    addEnd(w.nodes[w.nodes.length - 1], w);
  }
  const used = new Set();
  const nextAt = (id) => (byEnd.get(id) || []).find((w) => !used.has(w));

  for (const start of open) {
    if (used.has(start)) continue;
    used.add(start);
    const nodes = start.nodes.slice();
    const coords = start.coordinates.slice();
    let pieces = 1;
    // Grow from the tail, then (after flipping the chain) from the head.
    for (let pass = 0; pass < 2; pass++) {
      for (;;) {
        if (nodes[0] === nodes[nodes.length - 1]) break; // ring closed
        const w = nextAt(nodes[nodes.length - 1]);
        if (!w) break;
        used.add(w);
        pieces++;
        const forward = w.nodes[0] === nodes[nodes.length - 1];
        const wn = forward ? w.nodes : w.nodes.slice().reverse();
        const wc = forward ? w.coordinates : w.coordinates.slice().reverse();
        // The shared end node is already in the chain.
        for (let k = 1; k < wn.length; k++) {
          nodes.push(wn[k]);
          coords.push(wc[k]);
        }
      }
      if (nodes[0] === nodes[nodes.length - 1]) break;
      nodes.reverse();
      coords.reverse();
    }
    out.push(
      pieces === 1
        ? start
        : { type: 'way', id: start.id, nodes, coordinates: coords },
    );
  }
  return out;
}

// -- Main OSMEnricher namespace ---------------------------------------------

export const OSMEnricher = {
  /* ======================================================================
     Feature classification — the single source of truth for "what counts as
     green / water", shared with manager/osm.mjs's OSM-layer overlay so the
     drawn polygons and the enrichment metrics can never disagree.
     ====================================================================== */

  isGreenSpace(geom) {
    return _isGreenSpace(geom);
  },
  isWaterSpace(geom) {
    return _isWaterSpace(geom);
  },
  isOpenWay(way) {
    return _isOpenWay(way);
  },
  // True for a carriageway a vehicle drives on (vs. a footway/path/cycleway/
  // steps a pedestrian walks). Shared with the GSR graph's context bands
  // (render/renderer_bands.mjs) so a footpath inside a park reads as park there too,
  // rather than re-deriving its own notion of "which roads count".
  isVehicularRoad(highwayClass) {
    return VEHICULAR_ROAD_CLASSES.has(highwayClass);
  },

  _buildSamplingGrid(lat, lon, radiusMeters) {
    return _buildSamplingGrid(lat, lon, radiusMeters);
  },

  /* ======================================================================
     Bounding box & query building
     ====================================================================== */

  /**
   * Returns true if (lat, lon) is a valid, plausible GPS coordinate.
   * Filters out NaN, null, (0,0) sentinel values, and obviously out-of-range readings
   * that would inflate the Overpass bounding box and cause 504 timeouts.
   */
  _isValidCoord(lat, lon) {
    if (lat == null || lon == null) return false;
    if (isNaN(lat) || isNaN(lon)) return false;
    // Reject (0,0) and near-zero — common GPS-startup sentinel
    if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) return false;
    // Valid lat/lon range
    if (lat < -90 || lat > 90) return false;
    if (lon < -180 || lon > 180) return false;
    return true;
  },

  calculateBBox(rawPoints, bufferMeters = DEFAULT_BBOX_BUFFER_M) {
    const rawBounds = GeoUtils.computeBounds(rawPoints, 0, (pt) =>
      this._isValidCoord(pt.lat, pt.lon),
    );
    if (!rawBounds) return null;
    return GeoUtils.expandBounds(rawBounds, bufferMeters);
  },

  calculateBBoxAreaKm2(bbox) {
    return GeoUtils.bboxAreaKm2(bbox);
  },

  /**
   * Stash Overpass JSON on an analyzer together with the bbox it is known to
   * cover (the fetched bbox, or the requested bbox on a cache hit). Every
   * writer of analyzer.osmJson goes through here so osmJsonFor() can tell
   * whether the in-memory copy is still wide enough for the current radius.
   */
  setAnalyzerOsmJson(analyzer, json, coveredBBox) {
    // Geometry reconstructed from a replaced JSON is stale (rebuilding it is
    // cheap — reconstructGeometries() memoises per JSON object).
    if (analyzer.osmJson !== json) analyzer.osmGeoms = null;
    analyzer.osmJson = json;
    analyzer.osmJsonBBox = json ? coveredBBox || null : null;
  },

  /**
   * The analyzer's in-memory Overpass JSON if it covers `bbox`, else null —
   * e.g. after the OSM or snap radius was raised, the JSON fetched for the
   * old, smaller buffer no longer reaches every feature within the new radius
   * of the walk's outermost points, so the caller must go back to the cache.
   */
  osmJsonFor(analyzer, bbox) {
    if (!analyzer?.osmJson) return null;
    return GeoUtils.bboxContains(analyzer.osmJsonBBox, bbox)
      ? analyzer.osmJson
      : null;
  },

  /* ======================================================================
     Overpass API
     ====================================================================== */

  async fetchOSMData(bbox, onProgress) {
    return OverpassClient.fetchOSMData(bbox, onProgress);
  },

  /* ======================================================================
     Geometry reconstruction
     ====================================================================== */

  reconstructGeometries(osmJson) {
    const cached = _geomsCache.get(osmJson);
    if (cached) return cached;

    const nodeMap = new Map();
    const wayMap = new Map(); // O(1) lookup for relation resolution
    const ways = [];
    const points = [];
    const relations = [];
    const rawWays = [];
    const rawRelations = [];

    // Bucket elements in a single pass; nodes must be indexed before ways
    // resolve coordinates, and ways before relations assemble rings.
    for (const el of osmJson.elements) {
      if (el.type === 'node') {
        nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
        if (el.tags) points.push(el);
      } else if (el.type === 'way') {
        rawWays.push(el);
      } else if (el.type === 'relation' && el.members) {
        rawRelations.push(el);
      }
    }

    for (const el of rawWays) {
      const coords = [];
      for (const nid of el.nodes) {
        const n = nodeMap.get(nid);
        if (n) coords.push(n);
      }
      el.coordinates = coords;
      ways.push(el);
      wayMap.set(el.id, el);
    }

    for (const el of rawRelations) {
      const outerWays = [],
        innerWays = [];
      for (const mem of el.members) {
        if (mem.type === 'way') {
          const way = wayMap.get(mem.ref);
          if (way && way.coordinates.length > 0) {
            (mem.role === 'inner' ? innerWays : outerWays).push(way);
          }
        }
      }
      el.outerWays = _assembleRings(outerWays);
      el.innerWays = _assembleRings(innerWays);
      relations.push(el);
    }

    const geoms = { nodeMap, ways, points, relations };
    _geomsCache.set(osmJson, geoms);
    return geoms;
  },

  /* ======================================================================
     Spatial index (grid hash)
     ====================================================================== */

  /**
   * Thin wrapper over the shared SpatialGrid (spatial_grid.mjs): computes each
   * geom's own lat/lon bbox, then inserts it padded by one extra cell in
   * every direction. Combined with getNearby()'s own 3x3-neighbourhood query
   * below, every geom within 2 cells (~222 m) of a point is returned for it —
   * comfortably past DIST_CAP_M and the search radius. Cells are widened in
   * longitude by 1/cos(latitude) so they are ~111 m both ways; a plain
   * 0.001° cell is only ~69 m wide at 51°N, which left the east–west reach
   * short of DIST_CAP_M. _evaluatePosition still does the real distance/
   * containment check on every candidate this returns, so over-inclusion
   * here only costs a bit of extra evaluation work, never a wrong result.
   */
  buildSpatialIndex(geoms) {
    const cached = _spatialIndexCache.get(geoms);
    if (cached) return cached;

    // Mid-latitude of the fetched area, for the longitude cell width.
    let minNodeLat = Infinity,
      maxNodeLat = -Infinity;
    for (const n of geoms.nodeMap?.values() || []) {
      if (n.lat < minNodeLat) minNodeLat = n.lat;
      if (n.lat > maxNodeLat) maxNodeLat = n.lat;
    }
    const midLat = minNodeLat === Infinity ? 0 : (minNodeLat + maxNodeLat) / 2;
    const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const spatialGrid = new SpatialGrid(CELL_SIZE_DEG, CELL_SIZE_DEG / cosLat);

    const insert = (geom) => {
      let minLat = Infinity,
        maxLat = -Infinity;
      let minLon = Infinity,
        maxLon = -Infinity;

      const visit = (lat, lon) => {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      };

      if (geom.type === 'node') {
        visit(geom.lat, geom.lon);
      } else if (geom.coordinates) {
        for (const pt of geom.coordinates) visit(pt.lat, pt.lon);
      } else if (geom.outerWays) {
        for (const way of geom.outerWays) {
          for (const pt of way.coordinates) visit(pt.lat, pt.lon);
        }
      }

      if (minLat === Infinity) return;
      const bbox = { minLat, maxLat, minLon, maxLon };
      // Kept on the geom so _evaluatePosition can discard far-off candidates
      // with four comparisons instead of walking their vertices.
      geom._bbox = bbox;
      spatialGrid.insert(bbox, geom, 1);
    };

    for (const p of geoms.points) insert(p);
    for (const w of geoms.ways) insert(w);
    for (const r of geoms.relations) insert(r);

    const index = {
      getNearby(lat, lon) {
        return spatialGrid.getNearby(
          lat,
          lon,
          (item) => `${item.type}_${item.id}`,
        );
      },
    };
    _spatialIndexCache.set(geoms, index);
    return index;
  },

  /* ======================================================================
     Enrichment pipeline
     ====================================================================== */

  /**
   * Select evaluation points: GPS fixes at ≥1 s intervals.
   * Always includes the last fix.
   */
  _selectEvaluationPoints(raw, gpsIndices) {
    const points = [];
    let lastT = -999;
    for (const pt of gpsIndices) {
      const t = raw[pt.idx].time;
      if (t - lastT >= 1.0) {
        points.push(pt);
        lastT = t;
      }
    }
    const last = gpsIndices[gpsIndices.length - 1];
    if (points.length > 0 && points[points.length - 1].idx !== last.idx) {
      points.push(last);
    }
    return points;
  },

  /**
   * Spatial thinning: keep only points that are at least `minDist` metres
   * from the last kept point.  Always keeps the first and last point.
   * Reduces evaluation-point density so the snap ramp spans a meaningful
   * physical distance rather than completing in a few metres.
   */
  _thinPoints(points, minDist) {
    if (points.length < 3) return points;
    const kept = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
      const prev = kept[kept.length - 1];
      const d = GeoUtils.haversineMeters(
        prev.lat,
        prev.lon,
        points[i].lat,
        points[i].lon,
      );
      if (d >= minDist) {
        kept.push(points[i]);
      }
    }
    // Always keep the last point
    const last = points[points.length - 1];
    if (kept[kept.length - 1].idx !== last.idx) {
      kept.push(last);
    }
    return kept;
  },

  /**
   * Evaluate all environmental metrics at a single (lat, lon) position.
   * Returns a metrics object.
   */
  _evaluatePosition(lat, lon, nearby, radiusMeters) {
    let minRoadDist = Infinity,
      nearestRoadClass = 'none',
      minMajorRoadDist = Infinity;
    let minVehRoadDist = Infinity,
      nearestVehRoadClass = null;
    let inPark = 0,
      minWaterDist = Infinity,
      minGreenDist = Infinity;
    let buildingCount = 0,
      treeCount = 0,
      amenityCount = 0;

    // Sampling grid — shared by green-space coverage and tree-canopy coverage
    const samplingPoints = _buildSamplingGrid(lat, lon, radiusMeters);
    let greenHits = 0,
      canopyHits = 0;

    // Nothing here looks further than DIST_CAP_M (or the search radius), so
    // a candidate whose bounding box is further off than that is skipped.
    const reachM = Math.max(DIST_CAP_M, radiusMeters);
    const { degToMeterLat, degToMeterLon } = GeoUtils.getGeodesicScale(lat);
    const reachLat = reachM / degToMeterLat;
    const reachLon = reachM / degToMeterLon;
    const buildingLat = (radiusMeters + 1) / degToMeterLat;
    const buildingLon = (radiusMeters + 1) / degToMeterLon;
    const canopyReachM = radiusMeters + CANOPY_BUFFER_M + 1;
    const canopyLat = canopyReachM / degToMeterLat;
    const canopyLon = canopyReachM / degToMeterLon;

    for (const geom of nearby) {
      const tags = geom.tags;
      if (!tags) continue;
      const bb = geom._bbox;
      if (
        bb &&
        !tags.highway &&
        (lat < bb.minLat - reachLat ||
          lat > bb.maxLat + reachLat ||
          lon < bb.minLon - reachLon ||
          lon > bb.maxLon + reachLon)
      ) {
        continue;
      }

      // -- Roads --
      if (
        geom.type === 'way' &&
        tags.highway &&
        !Junctions.NON_ROAD_HIGHWAY.has(tags.highway)
      ) {
        const d = _minDistanceToWay(lat, lon, geom);
        if (d < minRoadDist) {
          minRoadDist = d;
          nearestRoadClass = tags.highway;
        }
        if (VEHICULAR_ROAD_CLASSES.has(tags.highway) && d < minVehRoadDist) {
          minVehRoadDist = d;
          nearestVehRoadClass = tags.highway;
        }
        if (MAJOR_ROAD_CLASSES.has(tags.highway)) {
          // To the kerb, not the centre line: a walker snapped onto the centre
          // line (pavement only noted as a tag) and one on a separately
          // mapped pavement beside the same road should read about the same.
          const kerb = Math.max(0, d - _halfCarriagewayM(tags));
          if (kerb < minMajorRoadDist) minMajorRoadDist = kerb;
        }
      }

      // -- Buildings (nearest footprint edge, ways + multipolygon relations) --
      // Distance to the footprint's edge, not its centroid: a large building
      // whose wall is metres away but whose centre is far is exactly the
      // "enclosure" this metric is meant to capture. `relation["building"]`
      // multipolygons (reconstructed into outerWays) count too.
      if (
        tags.building &&
        (!bb ||
          (lat >= bb.minLat - buildingLat &&
            lat <= bb.maxLat + buildingLat &&
            lon >= bb.minLon - buildingLon &&
            lon <= bb.maxLon + buildingLon))
      ) {
        if (_minDistanceToGeom(lat, lon, geom) <= radiusMeters) buildingCount++;
      }

      // -- Water --
      if (_isWaterSpace(geom)) {
        const d = _minDistanceToGeom(lat, lon, geom);
        if (d < minWaterDist) minWaterDist = d;
      }

      // -- Trees --
      let treeDist = Infinity;
      const isTreeNode = geom.type === 'node' && tags.natural === 'tree';
      if (isTreeNode) {
        treeDist = GeoUtils.haversineMeters(lat, lon, geom.lat, geom.lon);
        if (treeDist <= radiusMeters) treeCount++;
      }

      // -- Amenities / shops / bus stops --
      if (
        tags.shop ||
        AMENITY_TYPES.has(tags.amenity) ||
        tags.highway === 'bus_stop'
      ) {
        let d = Infinity;
        if (geom.type === 'node') {
          d = GeoUtils.haversineMeters(lat, lon, geom.lat, geom.lon);
        } else if (geom.coordinates && geom.coordinates.length > 0) {
          const c = _centroidOf(geom.coordinates);
          d = GeoUtils.haversineMeters(lat, lon, c.lat, c.lon);
        }
        if (d <= radiusMeters) amenityCount++;
      }

      // -- Green space --
      if (_isGreenSpace(geom)) {
        const insideThis = _isPointInGreenSpace(geom, lat, lon);
        if (insideThis) inPark = 1;

        const gd = insideThis ? 0 : _minDistanceToGeom(lat, lon, geom, true);
        if (gd < minGreenDist) minGreenDist = gd;

        for (const sPt of samplingPoints) {
          if (!sPt._hit && _isPointInGreenSpace(geom, sPt.lat, sPt.lon)) {
            sPt._hit = true;
            greenHits += sPt.w;
          }
        }
      }

      // -- Tree canopy --
      // Fraction of the sampling grid under a wood/forest polygon, or within
      // CANOPY_BUFFER_M of a natural=tree_row way / natural=tree node.
      if (_isCanopy(geom)) {
        const isNode = geom.type === 'node';
        const isLinear = geom.tags.natural === 'tree_row';
        if (isNode) {
          const nodeDist = isTreeNode
            ? treeDist
            : GeoUtils.haversineMeters(lat, lon, geom.lat, geom.lon);
          if (nodeDist > canopyReachM) continue;
        } else if (
          bb &&
          (lat < bb.minLat - canopyLat ||
            lat > bb.maxLat + canopyLat ||
            lon < bb.minLon - canopyLon ||
            lon > bb.maxLon + canopyLon)
        ) {
          continue;
        }
        for (const sPt of samplingPoints) {
          if (sPt._canopyHit) continue;
          let hit = false;
          if (isNode) {
            hit =
              GeoUtils.haversineMeters(sPt.lat, sPt.lon, geom.lat, geom.lon) <=
              CANOPY_BUFFER_M;
          } else if (isLinear) {
            hit = _minDistanceToGeom(sPt.lat, sPt.lon, geom) <= CANOPY_BUFFER_M;
          } else {
            hit = _isPointInGreenSpace(geom, sPt.lat, sPt.lon);
          }
          if (hit) {
            sPt._canopyHit = true;
            canopyHits += sPt.w;
          }
        }
      }
    }

    // Prefer the nearest motor-traffic carriageway when one is close by
    // (within the radius, and no more than 25 m away): otherwise a park footway
    // a couple of metres off hides the residential/primary road just beyond it
    // and the road-class profile fills with 'footway'/'path' rows. A road
    // further than 25 m doesn't relabel where you are — the literal nearest way
    // stands. Exception: if you are actually on a flight of steps (within 5 m
    // and closer than any road), keep 'steps' because climbing stairs drives
    // physical-exertion GSR regardless of nearby streets.
    const onSteps = nearestRoadClass === 'steps' && minRoadDist <= 5;
    if (
      !onSteps &&
      nearestVehRoadClass &&
      minVehRoadDist <= Math.min(radiusMeters, 25)
    ) {
      nearestRoadClass = nearestVehRoadClass;
    }

    // Nothing within DIST_CAP_M → "none nearby".
    if (!(minMajorRoadDist <= DIST_CAP_M)) minMajorRoadDist = SENTINEL_DIST;
    if (!(minWaterDist <= DIST_CAP_M)) minWaterDist = SENTINEL_DIST;
    if (!(minGreenDist <= DIST_CAP_M)) minGreenDist = SENTINEL_DIST;

    // Green-space and tree-canopy coverage (float — rounding deferred to display)
    // Area-weighted (the point weights sum to 1).
    const greenPct = greenHits * 100;
    const canopyPct = canopyHits * 100;

    return {
      roadClass: nearestRoadClass,
      distMajorRoad: minMajorRoadDist,
      inPark,
      greenSpacePct: greenPct,
      distGreen: minGreenDist,
      canopyPct,
      buildingDensity: buildingCount,
      distWater: minWaterDist,
      treeDensity: treeCount,
      amenityCount,
    };
  },

  /**
   * First and last row index that has a position: from `positions`
   * (_enrichmentPositions) when given, else the raw rows with a lat/lon.
   * Rows outside it (before the first GPS fix, after the last) have no
   * position, so get no map context or snap. `first > last` when none has.
   * @private
   */
  _positionedRange(raw, positions = null) {
    if (positions) {
      return positions.length
        ? { first: positions[0].idx, last: positions[positions.length - 1].idx }
        : { first: 0, last: -1 };
    }
    const hasPos = (i) => !isNaN(raw[i]?.lat) && !isNaN(raw[i]?.lon);
    let first = 0;
    while (first < raw.length && !hasPos(first)) first++;
    let last = raw.length - 1;
    while (last >= 0 && !hasPos(last)) last--;
    return { first, last };
  },

  /**
   * Project sparse evaluation metrics onto the full 10 Hz raw timeline
   * using linear interpolation for continuous variables and step
   * interpolation for categorical variables. Only rows with a position
   * (see _positionedRange) get values; the rest are cleared to the CSV
   * parser's blanks (null road class, NaN otherwise).
   */
  _projectToTimeline(raw, computedMetrics, positions = null) {
    if (computedMetrics.length === 0) return;
    const { first: firstPos, last: lastPos } = this._positionedRange(
      raw,
      positions,
    );
    const blankTo = Math.min(firstPos, raw.length);
    for (let i = 0; i < blankTo; i++) {
      for (const [rawKey, , , blank] of TIMELINE_FIELDS) raw[i][rawKey] = blank;
    }
    for (let i = Math.max(blankTo, lastPos + 1); i < raw.length; i++) {
      for (const [rawKey, , , blank] of TIMELINE_FIELDS) raw[i][rawKey] = blank;
    }

    let segIdx = 1;
    for (let i = firstPos; i <= lastPos; i++) {
      while (
        segIdx < computedMetrics.length &&
        i >= computedMetrics[segIdx].idx
      ) {
        segIdx++;
      }
      const prev = computedMetrics[segIdx - 1];
      const next =
        computedMetrics[Math.min(segIdx, computedMetrics.length - 1)];
      const span = next.idx - prev.idx;
      // Clamped: positioned samples before the first evaluation point hold
      // its value rather than extrapolating backwards (e.g. to a negative
      // green-space %).
      const t = span > 0 ? Math.max(0, Math.min(1, (i - prev.idx) / span)) : 0;
      const p = prev.metrics;
      const n = next.metrics;

      for (const [rawKey, mKey, mode] of TIMELINE_FIELDS) {
        const a = p[mKey];
        const b = n[mKey];
        if (
          mode === 'step' ||
          (mode === 'dist' && (a === SENTINEL_DIST || b === SENTINEL_DIST))
        ) {
          raw[i][rawKey] = t >= 0.5 ? b : a;
        } else {
          raw[i][rawKey] = a + (b - a) * t;
        }
      }
    }
  },

  /**
   * Positions to map-match and enrich, one per row that has one: the smoothed
   * GPS path before any road snap (GpsPipeline.unsnappedPath), the raw row
   * where that path is blank. Not the drawn path: its road-snap pull comes
   * from an earlier enrichment, and re-matching it would entrench any wrong
   * snap (e.g. onto a parallel street) on every re-run.
   * @returns {Array<{idx: number, lat: number, lon: number}>}
   */
  _enrichmentPositions(analyzer) {
    const raw = analyzer.raw;
    const path = GpsPipeline.unsnappedPath(analyzer);
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const f = path[i];
      const p = f && !isNaN(f.lat) && !isNaN(f.lon) ? f : raw[i];
      if (
        p &&
        p.lat != null &&
        p.lon != null &&
        !isNaN(p.lat) &&
        !isNaN(p.lon)
      ) {
        out.push({ idx: i, lat: p.lat, lon: p.lon });
      }
    }
    return out;
  },

  /**
   * Enrich continuous track data series: runs spatial queries on ~1 Hz
   * GPS coordinates and projects results back to the full 10 Hz timeline.
   *
   * When snapParams.enabled is true, the track is snapped to the roads
   * (_snapTrack) before enrichment metrics are computed, so enrichment sees
   * the corrected (snapped) position — never misattributes a building
   * because of GPS multipath drift.
   *
   * @param {GSRAnalyzer} analyzer - GSRAnalyzer instance (has .raw, .getCoordinates())
   * @param {Object} osmJson      - parsed Overpass API JSON
   * @param {number} radiusMeters - search radius (default 50)
   * @param {Object} [snapParams] - { enabled: bool, ... } road snapping config
   * @param {Function} [onProgress] - optional progress callback(msg)
   */
  enrichTrack(
    analyzer,
    osmJson,
    radiusMeters = DEFAULT_RADIUS_M,
    snapParams,
    onProgress,
  ) {
    const raw = analyzer.raw;
    if (!raw || raw.length === 0) return;

    const doSnap = snapParams?.enabled;

    // Clear stale snapped positions when snapping is disabled so renderData
    // doesn't substitute from a previous enrichment run.
    if (!doSnap) {
      analyzer.snappedGps = null;
    }

    // 1. Reconstruct geometries & build spatial index
    if (onProgress) onProgress('Assembling spatial index...');
    const geoms = this.reconstructGeometries(osmJson);
    const spatialIndex = this.buildSpatialIndex(geoms);

    // Cache reconstructed geometries so drawOsmShapes doesn't rebuild them
    analyzer.osmGeoms = geoms;

    // 2. Collect GPS positions from the track
    if (onProgress) onProgress('Analyzing GPS positions...');
    const gpsIndices = this._enrichmentPositions(analyzer);
    if (gpsIndices.length === 0) {
      throw new Error('No valid GPS coordinates found in this track.');
    }

    // 3. Downsample to ~1 Hz evaluation points, each with the features
    //    near it (MapMatcher reuses them for its road candidates).
    let evalPoints = this._selectEvaluationPoints(raw, gpsIndices);
    if (doSnap) evalPoints = this._thinPoints(evalPoints, SNAP_THIN_M);
    const points = this._withNearby(evalPoints, spatialIndex);

    // Snapping matches the whole sequence at once (HMM-Viterbi), so the
    // metrics below see each point's snapped position.
    let matched = null;
    if (doSnap) {
      if (onProgress) onProgress('HMM map-matching: running Viterbi...');
      const snap = this._snapTrack(
        raw,
        points,
        gpsIndices,
        snapParams.radiusOut,
        analyzer.motionSummary || null,
      );
      analyzer.snappedGps = snap.snappedGps;
      matched = snap.matched;
    }

    const computedMetrics = [];
    for (let s = 0; s < points.length; s++) {
      if (s % 50 === 0 && onProgress) {
        onProgress(
          `Computing spatial metrics: ${s}/${points.length} positions...`,
        );
      }
      const node = points[s];
      const at = matched?.get(node.idx) || node;
      computedMetrics.push({
        idx: node.idx,
        time: raw[node.idx].time,
        metrics: this._evaluatePosition(
          at.lat,
          at.lon,
          at === node ? node.nearby : spatialIndex.getNearby(at.lat, at.lon),
          radiusMeters,
        ),
      });
    }

    // 4. Project back to full timeline
    if (onProgress) onProgress('Projecting results to full timeline...');
    this._projectToTimeline(raw, computedMetrics, gpsIndices);

    analyzer.isEnriched = true;
    // Wrote osm_* fields onto every raw sample above — bump so callers
    // caching derived data (e.g. GSRUI's environmental dashboard) recompute.
    analyzer._dataVersion = (analyzer._dataVersion || 0) + 1;
    analyzer._osmVersion = (analyzer._osmVersion || 0) + 1;
    if (onProgress) onProgress('Enrichment complete!');
  },

  /**
   * Evaluation points with the spatial-index features near each attached
   * as `nearby`.
   */
  _withNearby(evalPoints, spatialIndex) {
    return evalPoints.map((node) => ({
      ...node,
      nearby: spatialIndex.getNearby(node.lat, node.lon),
    }));
  },

  /**
   * Snap a track to the roads: match the evaluation points (_withNearby) as
   * one sequence (MapMatcher), then fill the rows between them
   * (_interpolateSnappedGps).
   * @returns {{snappedGps: Array<GSRSnapPoint>, matched: Map<number, GSRSnapPoint>}}
   *   snappedGps has one entry per raw row; matched holds the points' own.
   */
  _snapTrack(raw, points, positions, radius, motion = null) {
    const pullRadius = radius || MapMatcher.MATCH_RADIUS;
    // Keep HMM candidate search at least at the default snap radius (25 m) so
    // small pull-radius settings (e.g. 2 m) don't shatter the Viterbi chain,
    // disable building avoidance, or lose junction passages.
    const searchRadius = Math.max(
      pullRadius,
      GSR_CONST.ENRICHMENT_DEFAULT.snapRadius,
    );
    const matched = MapMatcher.match(
      points,
      raw,
      searchRadius,
      motion,
      pullRadius,
    );
    const snappedGps = Array.from({ length: raw.length }, () => ({
      lat: NaN,
      lon: NaN,
    }));
    for (const [idx, r] of matched) snappedGps[idx] = r;
    this._interpolateSnappedGps(snappedGps, raw, positions, points);
    return { snappedGps, matched };
  },

  /**
   * Fill the snapped track `sg` (one entry per raw row) between the matched rows.
   *
   * Each matched row carries a shift: how far, and which way, the snap moves
   * it (its road point minus the position the matcher was given). The rows in
   * between take the shift and the snap weight linearly from the matched rows
   * either side, applied to their own position. The snapped path is then the
   * smoothed path plus a gradually changing shift, so it cannot jump at a row
   * the matcher never looked at. Placing each in-between row on a road by
   * itself let neighbouring rows land on different points, bends or roads
   * from the matched rows beside them, and the drawn path zig-zagged.
   *
   * `positions` are the positions the matcher was given (the smoothed path);
   * a row missing from it falls back to its raw fix. The ends are held out to
   * the first/last row that has a position (see _positionedRange) and no
   * further: rows before the first GPS fix or after the last have no
   * position, so no snap either.
   */
  _interpolateSnappedGps(sg, raw, positions = null, evalPoints = null) {
    const valid = [];
    for (let i = 0; i < sg.length; i++) {
      if (!isNaN(sg[i].lat) && !isNaN(sg[i].lon)) valid.push(i);
    }
    if (valid.length === 0) return;

    const posAt = new Array(raw.length);
    if (positions) {
      for (const p of positions) {
        if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) posAt[p.idx] = p;
      }
    }
    const pos = (i) => {
      const p = posAt[i] || raw[i];
      return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? p : null;
    };

    // Reuse the buildings already attached to each matched eval point — no
    // extra spatial-index queries needed.
    const buildingsByIdx = new Map();
    if (evalPoints) {
      for (const pt of evalPoints) {
        if (!pt.nearby?.length) continue;
        const bldgs = pt.nearby.filter((g) =>
          BuildingAvoidance.isSolidBuilding(g),
        );
        if (bldgs.length > 0) buildingsByIdx.set(pt.idx, bldgs);
      }
    }

    const mergeBuildings = (ba, bb) => {
      if (!ba || !bb || ba === bb) return ba || bb || null;
      const seen = new Set(ba);
      const merged = ba.slice();
      for (const g of bb) if (!seen.has(g)) merged.push(g);
      return merged;
    };

    const shifts = valid.map((k) => {
      const e = sg[k];
      const p = pos(k) || { lat: e.roadLat, lon: e.roadLon };
      return {
        dLat: e.roadLat - p.lat,
        dLon: e.roadLon - p.lon,
        alpha: e.alpha,
        dist: e.dist,
        wayId: e.wayId,
        indoor: !!e.indoor,
        passage: !!e.passage,
      };
    });

    const place = (i, s, buildings, prevAnchor = null, nextAnchor = null) => {
      const p = pos(i);
      if (!p) {
        sg[i] = { lat: NaN, lon: NaN };
        return;
      }
      const entry = {
        lat: p.lat + s.alpha * s.dLat,
        lon: p.lon + s.alpha * s.dLon,
        roadLat: p.lat + s.dLat,
        roadLon: p.lon + s.dLon,
        alpha: s.alpha,
        dist: s.dist,
        wayId: s.wayId,
      };
      if (buildings && !s.indoor && !s.passage && s.wayId != null) {
        BuildingAvoidance.pushIfClean(
          p.lat,
          p.lon,
          entry,
          buildings,
          prevAnchor,
          nextAnchor,
        );
      }
      sg[i] = entry;
    };

    const { first: firstPos, last: lastPos } = this._positionedRange(
      raw,
      positions,
    );
    const firstBldgs = !shifts[0].indoor
      ? buildingsByIdx.get(valid[0]) || null
      : null;
    for (let i = firstPos; i < valid[0]; i++) {
      place(i, shifts[0], firstBldgs);
    }

    for (let k = 0; k < valid.length - 1; k++) {
      const a = valid[k];
      const b = valid[k + 1];
      const A = shifts[k];
      const B = shifts[k + 1];
      const segIndoor = A.indoor || B.indoor;
      const segBldgs = segIndoor
        ? null
        : mergeBuildings(buildingsByIdx.get(a), buildingsByIdx.get(b));
      for (let i = a + 1; i < b; i++) {
        const t = (i - a) / (b - a);
        const near = t < 0.5 ? A : B;
        place(
          i,
          {
            dLat: A.dLat + t * (B.dLat - A.dLat),
            dLon: A.dLon + t * (B.dLon - A.dLon),
            alpha: A.alpha + t * (B.alpha - A.alpha),
            // A row matched to no road has no distance (Infinity) to blend.
            dist:
              Number.isFinite(A.dist) && Number.isFinite(B.dist)
                ? A.dist + t * (B.dist - A.dist)
                : near.dist,
            wayId: near.wayId,
            indoor: segIndoor,
            passage: near.passage,
          },
          segBldgs,
          sg[a],
          sg[b],
        );
      }
    }

    const last = valid[valid.length - 1];
    const lastShift = shifts[shifts.length - 1];
    const lastBldgs = !lastShift.indoor
      ? buildingsByIdx.get(last) || null
      : null;
    for (let i = last + 1; i <= lastPos; i++) {
      place(i, lastShift, lastBldgs);
    }
  },

  /**
   * Fast HMM road-snapping for a track against reconstructed OSM geometries.
   * Useful when geometries are already available (e.g. from cache or OSM shapes)
   * so an enriched track can classify junction turns without a slow full re-enrichment.
   *
   * @param {GSRAnalyzer} analyzer
   * @param {{ways: Array<*>}} geoms - reconstructed OSM shapes
   * @param {number} [snapRadius=25]
   * @param {{commit?: boolean}} [opts] commit:false leaves analyzer.snappedGps
   *   and _dataVersion untouched (the map keeps showing raw positions when the
   *   user has snapping off); the result is returned only.
   * @returns {Array<GSRSnapPoint>|null}
   */
  snapTrackGps(analyzer, geoms, snapRadius = 25, opts = {}) {
    const commit = opts.commit !== false;
    const raw = analyzer?.raw;
    if (!raw || raw.length === 0 || !geoms?.ways || geoms.ways.length === 0) {
      return null;
    }

    analyzer.osmGeoms = geoms;
    const gpsIndices = this._enrichmentPositions(analyzer);
    if (gpsIndices.length === 0) return null;

    const evalPoints = this._thinPoints(
      this._selectEvaluationPoints(raw, gpsIndices),
      SNAP_THIN_M,
    );
    const { snappedGps } = this._snapTrack(
      raw,
      this._withNearby(evalPoints, this.buildSpatialIndex(geoms)),
      gpsIndices,
      snapRadius,
      analyzer.motionSummary || null,
    );
    if (commit) {
      analyzer.snappedGps = snappedGps;
      analyzer._dataVersion = (analyzer._dataVersion || 0) + 1;
    }
    return snappedGps;
  },

  /**
   * Snapped positions for analysis (junction detection). Uses the committed
   * analyzer.snappedGps when snapping is on; otherwise a private snap that is
   * cached per (raw, geoms, radius) and never reaches the map.
   */
  analysisSnap(analyzer, snapRadius = 25) {
    if (analyzer.snappedGps) return analyzer.snappedGps;
    const geoms = analyzer.osmGeoms;
    if (!geoms?.ways) return null;
    const c = analyzer._analysisSnap;
    if (
      c &&
      c.raw === analyzer.raw &&
      c.geoms === geoms &&
      c.r === snapRadius
    ) {
      return c.gps;
    }
    const gps = this.snapTrackGps(analyzer, geoms, snapRadius, {
      commit: false,
    });
    analyzer._analysisSnap = { raw: analyzer.raw, geoms, r: snapRadius, gps };
    return gps;
  },

  /**
   * Junction passages for one enriched track (control samples included), on
   * the analysis snap.  Memoised per (snap, geoms, radius) so the analysis
   * table and the map debug overlay share one classification.
   * @returns {{pts:Array, passages:Array, nodes:Map}|null} null when the track
   *   has no road geometry or too few matched fixes.
   */
  junctionPassages(analyzer, snapRadius = 25) {
    if (!analyzer?.isEnriched || !analyzer.osmGeoms?.ways) return null;
    const snapped = this.analysisSnap(analyzer, snapRadius);
    if (!snapped) return null;
    const c = analyzer._junctionPassages;
    if (c && c.snapped === snapped && c.ways === analyzer.osmGeoms.ways) {
      return c.result;
    }
    const pts = Junctions.buildPts(analyzer.raw || [], snapped);
    let result = null;
    if (pts.length >= 2) {
      const ways = analyzer.osmGeoms.ways;
      const index = Junctions.buildIndex(ways);
      const passages = Junctions.classifyPassages(pts, ways, {
        includeControl: true,
        index,
        motion: analyzer.motionSummary,
        raw: analyzer.raw,
      });
      result = { pts, passages, nodes: index.nodes };
    }
    analyzer._junctionPassages = {
      snapped,
      ways: analyzer.osmGeoms.ways,
      result,
    };
    return result;
  },
};
