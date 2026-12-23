/**
 * RFFluidRenderer — Pre-Calculated Spatial Ray-Casted RF Fluid Overlay for Leaflet
 *
 * Renders static 3-frequency (815, 868, 915 MHz) RSSI spatial fields as a fluid-like
 * background layer filling street canyons between OpenStreetMap building geometries.
 *
 * Native Leaflet GPU Hardware Acceleration & Layer Stacking:
 * Uses a dedicated Leaflet map pane ('rfFluidPane', zIndex 220) so the RF fluid field
 * sits safely BEHIND the GSR path tracks (400), peak markers (600), clusters, and labels.
 *
 * - Map Panning: 100% GPU accelerated by Leaflet's pane transform (0ms CPU usage).
 * - Map Zooming: 100% GPU scaled in lockstep with base map tiles during zoom gestures.
 * - Zoom End: Redrawn at crisp resolution.
 */

import { exactLayerPoint } from '../map/smooth_wheel_zoom.mjs';
import { calcEmFog } from '../signal/em_fog.mjs';
import { SpatialGrid } from '../spatial/spatial_grid.mjs';
import {
  bandHasActiveSignal,
  normDbm,
  recordedBandFloor,
} from './rf_signal_utils.mjs';

const RF_GRADIENT_STOPS = [
  [0.0, 1.0],
  [0.4, 0.75],
  [0.8, 0.3],
  [1.0, 0.0],
];

export class RFFluidRenderer {
  constructor(map, options = {}) {
    this.map = map;
    this.options = Object.assign(
      {
        opacity: 0.85, // High opacity as requested for vibrant, punchy fluid overlay
        radiusMeters: 35, // refined street canyon propagation radius in world meters
        numRays: 24, // number of radial rays cast per node
        mode: 'triband', // 'triband', '815', '868', '915', 'fog'
        visible: true,
        gain: 1.25, // Contrast/brightness gain boost
        autoRange: true, // Adaptive RSSI dynamic range normalization per band
      },
      options,
    );

    this.canvas = null;
    this.ctx = null;
    this.drawPoints = [];
    this.osmGeomsRef = null;
    this.buildingPolygons = []; // combined across all tracks in the last setData(For Tracks) call
    this.cachedNodes = []; // combined across all tracks in the last setData(For Tracks) call
    this.rssiStats = null;
    this._currentBounds = null;
    this._canvasTopLeftLayer = { x: 0, y: 0 };
    this.enabled = true;

    // Per-track fan-cast cache. Key is whatever id setDataForTracks()
    // was called with (a track id, or '__single__' via the setData() wrapper).
    // Each entry holds the expensive-to-compute nodes/buildingPolygons for one
    // track, plus the inputs that produced them — a track whose drawPoints/
    // osmGeoms references and radius/rayCount are unchanged since the last call
    // reuses its entry instead of re-running _precalculateSpatialFans().
    this._trackCache = new Map();
    this._lastTracksData = null;
    // setDataForTracks() data that arrived while hidden, still to build.
    this._buildWhenShown = false;
    this._lastRenderedViewKey = null;

    this._initCanvas();
    this._bindEvents();
  }

  _initCanvas() {
    if (!this.map || typeof L === 'undefined') return;

    // Create a dedicated Leaflet map pane positioned between base tiles (200) and overlay vectors (400)
    if (!this.map.getPane('rfFluidPane')) {
      const pane = this.map.createPane('rfFluidPane');
      pane.style.zIndex = '220';
      pane.style.pointerEvents = 'none';
    }

    // Add leaflet-zoom-animated class so Leaflet GPU scales canvas in lockstep with base map tiles
    this.canvas = L.DomUtil.create(
      'canvas',
      'leaflet-zoom-animated rf-fluid-layer',
    );
    this.canvas.style.position = 'absolute';
    this.canvas.style.pointerEvents = 'none';

    const rfPane = this.map.getPane('rfFluidPane');
    if (rfPane) {
      rfPane.appendChild(this.canvas);
    }
    this.ctx = this.canvas.getContext('2d');
    this.resizeCanvas();
  }

  _viewportKey() {
    if (!this.map || typeof this.map.getBounds !== 'function') return null;
    const b = this.map.getBounds();
    const z = typeof this.map.getZoom === 'function' ? this.map.getZoom() : '';
    const s =
      typeof this.map.getSize === 'function' ? this.map.getSize() : null;
    const sw = b?.getSouthWest?.();
    const ne = b?.getNorthEast?.();
    if (!sw || !ne) return null;
    return `${z}|${sw.lat}|${sw.lng}|${ne.lat}|${ne.lng}|${s?.x ?? ''}|${s?.y ?? ''}`;
  }

  _bindEvents() {
    if (!this.map || typeof this.map.on !== 'function') return;

    // Keep the canvas scaled in lockstep with the map: 'zoomanim' for
    // Leaflet's animated zoom (scaled straight to where it will land), 'zoom'
    // for per-frame zooms (smooth wheel zoom, flyTo, touch pinch).
    this.map.on('zoomanim', (e) => {
      if (!this.options.visible) return;
      this._scaleCanvas(e.zoom, (nw) =>
        this.map._latLngToNewLayerPoint(nw, e.zoom, e.center),
      );
    });
    this.map.on('zoom', () => {
      if (!this.options.visible) return;
      this._scaleCanvas(this.map.getZoom(), (nw) =>
        exactLayerPoint(this.map, nw),
      );
    });

    // On zoom end or move end, re-anchor canvas and crisp redraw (skip when
    // hidden, or when moveend immediately follows zoomend for the same view).
    this.map.on('moveend zoomend resize viewreset', () => {
      if (!this.options.visible) return;
      const viewKey = this._viewportKey();
      if (viewKey && viewKey === this._lastRenderedViewKey) return;
      this.resizeCanvas();
      this.redraw();
      if (viewKey) this._lastRenderedViewKey = viewKey;
    });
  }

  // Stretch the canvas (drawn at _canvasZoom) to `zoom`, with its NW corner at
  // the layer point `toLayerPoint` gives.
  _scaleCanvas(zoom, toLayerPoint) {
    if (!this.map || !this.canvas || !this._currentBounds) return;
    const offset = toLayerPoint(this._currentBounds.getNorthWest());
    const scale = this.map.getZoomScale(zoom, this._canvasZoom);
    L.DomUtil.setTransform(this.canvas, offset, scale);
  }

  resizeCanvas() {
    if (!this.map || !this.canvas) return;

    // Pad bounds so canvas covers slightly beyond visible map viewport
    const bounds = this.map.getBounds().pad(0.5);
    this._currentBounds = bounds;
    this._canvasZoom = this.map.getZoom();

    const nw = bounds.getNorthWest();
    const se = bounds.getSouthEast();

    const topLeft = exactLayerPoint(this.map, nw);
    const bottomRight = exactLayerPoint(this.map, se);

    const w = Math.max(10, Math.round(Math.abs(bottomRight.x - topLeft.x)));
    const h = Math.max(10, Math.round(Math.abs(bottomRight.y - topLeft.y)));

    L.DomUtil.setPosition(this.canvas, topLeft);
    L.DomUtil.setTransform(this.canvas, topLeft, 1);

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    // Setting the pixel size reallocates the canvas, so only when it changes.
    // The on-screen size is always set: a browser zoom changes
    // devicePixelRatio and the map's size together, which can leave the
    // pixel count the same while the on-screen size must change.
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    this._canvasTopLeftLayer = topLeft;

    if (this.ctx) {
      this.ctx.resetTransform();
      this.ctx.scale(dpr, dpr);
    }
  }

  /**
   * Set RF sample data & building geometries for a single logical track (or the
   * whole dataset, in single-track view). Thin wrapper around setDataForTracks()
   * using one fixed pseudo-id, so single-track view gets the same fan-cast
   * reuse fast path as collective view.
   */
  setData(drawPoints, osmGeoms) {
    this.drawPoints = drawPoints || [];
    this.osmGeomsRef = osmGeoms;
    this.setDataForTracks([{ id: '__single__', drawPoints, osmGeoms }]);
  }

  /**
   * Set RF sample data & building geometries for potentially several tracks at
   * once (collective view). Fan-casting (_precalculateSpatialFans) is the
   * expensive step — O(points x rays x building segments) — so it only re-runs
   * for a track whose drawPoints/osmGeoms reference (or radius/ray count)
   * actually changed since the last call; unchanged tracks reuse their cached
   * nodes. The combine step (concatenate per-track nodes/buildings, recompute
   * rssiStats, redraw) is cheap and always runs.
   *
   * While the overlay is hidden (it starts hidden) nothing is built: the
   * data is kept and setVisible(true) builds it, so ordinary map redraws
   * don't pay for fans nobody sees.
   *
   * @param {Array<{id: *, drawPoints: Array, osmGeoms: Object}>} tracksData
   */
  setDataForTracks(tracksData) {
    tracksData = tracksData || [];
    this._lastTracksData = tracksData;
    if (!this.options.visible) {
      this._buildWhenShown = true;
      return;
    }
    this._buildWhenShown = false;

    const radiusMeters = this.options.radiusMeters || 120;
    const numRays = this.options.numRays || 24;

    const activeIds = new Set();
    const combinedNodes = [];
    const combinedBuildingPolygons = [];

    for (let i = 0; i < tracksData.length; i++) {
      const t = tracksData[i];
      if (!t || t.id === undefined || t.id === null) continue;
      activeIds.add(t.id);

      const cached = this._trackCache.get(t.id);
      const reusable =
        cached &&
        cached.drawPointsRef === t.drawPoints &&
        cached.osmGeomsRef === t.osmGeoms &&
        cached.radiusMeters === radiusMeters &&
        cached.numRays === numRays;

      const entry = reusable
        ? cached
        : this._buildTrackEntry(
            t.drawPoints,
            t.osmGeoms,
            radiusMeters,
            numRays,
          );
      if (!reusable) this._trackCache.set(t.id, entry);

      if (entry.nodes.length > 0) combinedNodes.push(...entry.nodes);
      if (entry.buildingPolygons.length > 0)
        combinedBuildingPolygons.push(...entry.buildingPolygons);
    }

    // Drop cache entries for tracks no longer present in this call — bounds
    // cache growth as tracks are added/removed over a session (mirrors the
    // "invalidated by that track's own data changing" scope from the plan;
    // a track that's gone is trivially "changed").
    for (const key of this._trackCache.keys()) {
      if (!activeIds.has(key)) this._trackCache.delete(key);
    }

    this.cachedNodes = combinedNodes;
    this.buildingPolygons = combinedBuildingPolygons;
    this._calculateRssiStats();
    this._lastRenderedViewKey = null;
    this.redraw();
  }

  /**
   * Blank the canvas immediately without touching the per-track fan cache.
   * clearMap()/clearCollectiveLayers() (map/manager/) call this at the START of every
   * render pass as a "definitely no orphaned RF fluid" safety net, immediately
   * followed by a real setData()/setDataForTracks() call later in the same pass
   * — using setData([], null) here instead would prune every track's cached fan
   * geometry via that empty call's own bookkeeping, forcing a full recompute on
   * every single re-render and defeating the cache this method exists to keep.
   */
  clear() {
    this.cachedNodes = [];
    this.buildingPolygons = [];
    this._lastTracksData = null;
    // Blank until the next setData(): data passed while hidden isn't built
    // on showing any more.
    this._buildWhenShown = false;
    this._lastRenderedViewKey = null;
    this.redraw();
  }

  /**
   * Build one track's worth of building segments + fan-cast nodes. Pure
   * function of its arguments (radiusMeters/numRays are read from options by
   * the caller so cache-key comparisons and the actual computation always
   * agree) — no instance state is read or written here.
   */
  _buildTrackEntry(drawPoints, osmGeoms, radiusMeters, numRays) {
    const buildingPolygons = [];
    const buildingSegmentsGeo = [];

    if (osmGeoms) {
      const allWays = (osmGeoms.ways || []).concat(osmGeoms.relations || []);
      allWays.forEach((geom) => {
        if (!geom.tags?.building) return;
        if (
          geom.type === 'way' &&
          geom.coordinates &&
          geom.coordinates.length > 2
        ) {
          buildingPolygons.push(geom.coordinates);
        } else if (geom.type === 'relation' && geom.outerWays) {
          geom.outerWays.forEach((way) => {
            if (way.coordinates && way.coordinates.length > 2) {
              buildingPolygons.push(way.coordinates);
            }
          });
        }
      });
    }

    // Build building line segments in Geographic Coordinates (lat/lon)
    for (let b = 0; b < buildingPolygons.length; b++) {
      const ring = buildingPolygons[b];
      for (let i = 0; i < ring.length - 1; i++) {
        buildingSegmentsGeo.push({ p1: ring[i], p2: ring[i + 1] });
      }
      if (ring.length > 2) {
        buildingSegmentsGeo.push({ p1: ring[ring.length - 1], p2: ring[0] });
      }
    }

    const nodes = this._precalculateSpatialFans(
      drawPoints,
      buildingSegmentsGeo,
      radiusMeters,
      numRays,
    );

    return {
      drawPointsRef: drawPoints,
      osmGeomsRef: osmGeoms,
      radiusMeters,
      numRays,
      nodes,
      buildingPolygons,
    };
  }

  /**
   * Bucket building segments into a uniform lat/lon grid so per-node lookups
   * (see _queryNearbySegments) only scan segments near that node instead of
   * every segment in the track's OSM data. Correctness doesn't depend on the
   * chosen cell size — any positive size still yields a grid whose queried
   * cell range fully covers a query bbox's overlapping segments, since a
   * segment is inserted into every cell its own bbox spans. Cell size only
   * affects how many segments land in the queried range (perf, not output).
   */
  // Delegates its bucket mechanics to the shared SpatialGrid (spatial_grid.mjs)
  // — see that file's doc comment for why this and osm_enrichment.mjs's
  // buildSpatialIndex keep separate padding/dedup policies on top of it
  // instead of merging into one shared query method.
  _buildSegmentGrid(buildingSegmentsGeo, cellSizeLat, cellSizeLon) {
    const spatialGrid = new SpatialGrid(cellSizeLat, cellSizeLon);
    for (let s = 0; s < buildingSegmentsGeo.length; s++) {
      const seg = buildingSegmentsGeo[s];
      spatialGrid.insert(
        {
          minLat: Math.min(seg.p1.lat, seg.p2.lat),
          maxLat: Math.max(seg.p1.lat, seg.p2.lat),
          minLon: Math.min(seg.p1.lon, seg.p2.lon),
          maxLon: Math.max(seg.p1.lon, seg.p2.lon),
        },
        seg,
      );
    }
    return spatialGrid;
  }

  /**
   * Gather every segment whose grid cell overlaps bbox, deduped via a
   * per-query stamp on each segment (cheaper than a Set for the common case
   * of a segment appearing in several queried cells). queryId must be unique
   * per call site invocation (a fresh counter per _precalculateSpatialFans
   * call, since segment objects — and any stale stamp on them — are rebuilt
   * fresh each call in _buildTrackEntry). No cell-size params — the
   * SpatialGrid instance already carries its own.
   */
  _queryNearbySegments(spatialGrid, bbox, queryId) {
    const raw = spatialGrid.queryBBoxRaw(bbox);
    const candidates = [];
    for (let i = 0; i < raw.length; i++) {
      const seg = raw[i];
      if (seg._gridQueryId === queryId) continue;
      seg._gridQueryId = queryId;
      candidates.push(seg);
    }
    return candidates;
  }

  /**
   * Pre-compute radial propagation fan polygons in geographic lat/lon coordinates
   * for one track's drawPoints against one track's building segments.
   * Downsamples nodes spatially (min separation scaled to radiusMeters, see
   * minSpatialDistMeters below) to keep node count optimal and prevent
   * screen-blend oversaturation from near-duplicate overlapping fans.
   * Pure function — returns the nodes array rather than writing this.cachedNodes,
   * so per-track results can be cached and combined by setDataForTracks().
   */
  _precalculateSpatialFans(
    drawPoints,
    buildingSegmentsGeo,
    radiusMeters,
    numRays,
  ) {
    const nodes = [];
    if (!drawPoints || drawPoints.length === 0) return nodes;

    numRays = numRays || this.options.numRays || 24;
    radiusMeters = radiusMeters || this.options.radiusMeters || 120;
    const metersPerDegLat = 111320;

    // Grid-index the building segments once per call (perf-routes doc §2.1)
    // instead of linearly re-scanning all of them for every node below. Cell
    // size is sized off radiusMeters/numRays' own scale, using the first
    // valid point's latitude as a representative cosLat for the lon cell
    // size — see _buildSegmentGrid's doc for why the exact size doesn't
    // affect correctness, only lookup cost.
    let segmentGrid = null;
    let gridCellSizeLat = 0;
    let gridCellSizeLon = 0;
    let gridQueryCounter = 0;
    if (buildingSegmentsGeo.length > 0) {
      let refLat = null;
      for (let i = 0; i < drawPoints.length; i++) {
        const p = drawPoints[i];
        if (p && !isNaN(p.lat)) {
          refLat = p.lat;
          break;
        }
      }
      if (refLat === null) refLat = 0;
      const refCosLat = Math.max(0.1, Math.cos((refLat * Math.PI) / 180.0));
      gridCellSizeLat = radiusMeters / metersPerDegLat;
      gridCellSizeLon = radiusMeters / (metersPerDegLat * refCosLat);
      segmentGrid = this._buildSegmentGrid(
        buildingSegmentsGeo,
        gridCellSizeLat,
        gridCellSizeLon,
      );
    }

    // Spatial node downsampling: ensure a minimum separation in world space,
    // scaled to the fan radius rather than a fixed 6m. A fixed distance meant
    // GPS-sampled tracks (often ~0.1-3m apart depending on sample rate/pace)
    // kept nodes far closer together than their own radiusMeters warranted,
    // so thousands of heavily-overlapping fans stacked via screen-blend
    // saturated to solid white along the whole path (reported bug: exported
    // RF field showed as a flat white shape/halo hugging the track).
    // `screen()` compositing saturates fast — screen(0.5,0.5) is already
    // 0.75 — so a spacing that still leaves fans overlapping by, say, 80% of
    // their radius (an earlier 0.4x attempt) isn't nearly enough; it just
    // shrinks the saturated area rather than removing the saturation. 1.2x
    // radiusMeters spacing keeps immediate neighbors overlapping by a modest,
    // visually-continuous amount while `distance > 2x spacing == diameter`
    // for next-nearest neighbors, so no point ever has more than ~2 fans
    // stacked on top of each other — real signal-strength variation along
    // the route still shows (a genuinely strong source can still saturate
    // its own immediate neighborhood), but uniform full-route whiteout from
    // pure sampling redundancy is gone.
    const minSpatialDistMeters = Math.max(4.0, radiusMeters * 1.2);
    let lastLat = null,
      lastLon = null;

    for (let i = 0; i < drawPoints.length; i++) {
      const pt = drawPoints[i];
      if (!pt || isNaN(pt.lat) || isNaN(pt.lon)) continue;

      const lat = pt.lat;
      const lon = pt.lon;

      // A momentary RF spike (pt.isRfPeak, see signal/rf_peaks.mjs)
      // always gets its own node — otherwise this spatial dedup silently erases
      // exactly the brief emissions this renderer exists to show, and multi-track
      // collective sessions revisiting the same spot make that far more likely.
      if (lastLat !== null && !pt.isRfPeak) {
        const dLatM = (lat - lastLat) * metersPerDegLat;
        const dLonM =
          (lon - lastLon) * metersPerDegLat * Math.cos((lat * Math.PI) / 180.0);
        if (
          dLatM * dLatM + dLonM * dLonM <
          minSpatialDistMeters * minSpatialDistMeters
        ) {
          continue; // Skip points too close in geographic space
        }
      }
      lastLat = lat;
      lastLon = lon;

      const cosLat = Math.cos((lat * Math.PI) / 180.0);
      const metersPerDegLon = metersPerDegLat * Math.max(0.1, cosLat);

      const dLatMax = radiusMeters / metersPerDegLat;
      const dLonMax = radiusMeters / metersPerDegLon;

      const origin = { lat, lon };
      const fanGeo = [];

      // Spatial bounding box filter for candidate building segments
      const nearbySegments = [];
      const nodeBbox = {
        minLat: lat - dLatMax * 1.2,
        maxLat: lat + dLatMax * 1.2,
        minLon: lon - dLonMax * 1.2,
        maxLon: lon + dLonMax * 1.2,
      };

      // Grid-indexed candidate gathering (perf-routes doc §2.1) replaces a
      // full linear scan of buildingSegmentsGeo here — the exact bbox test
      // below is unchanged, so nearbySegments is the identical set (just
      // possibly in a different order, which doesn't matter: the ray/segment
      // loop below only takes a min over intersecting segments).
      const gridCandidates = segmentGrid
        ? this._queryNearbySegments(segmentGrid, nodeBbox, ++gridQueryCounter)
        : buildingSegmentsGeo;
      for (let s = 0; s < gridCandidates.length; s++) {
        const seg = gridCandidates[s];
        if (
          Math.min(seg.p1.lat, seg.p2.lat) <= nodeBbox.maxLat &&
          Math.max(seg.p1.lat, seg.p2.lat) >= nodeBbox.minLat &&
          Math.min(seg.p1.lon, seg.p2.lon) <= nodeBbox.maxLon &&
          Math.max(seg.p1.lon, seg.p2.lon) >= nodeBbox.minLon
        ) {
          nearbySegments.push(seg);
        }
      }

      // Cast spatial rays
      for (let r = 0; r < numRays; r++) {
        const angle = (r / numRays) * Math.PI * 2;
        const dirGeo = {
          dLon: Math.cos(angle) * dLonMax,
          dLat: Math.sin(angle) * dLatMax,
        };

        let closestT = 1.0;

        for (let s = 0; s < nearbySegments.length; s++) {
          const seg = nearbySegments[s];
          const t = this._raySegmentIntersectionGeo(
            origin,
            dirGeo,
            seg.p1,
            seg.p2,
          );
          if (t !== null && t < closestT) {
            closestT = t;
          }
        }

        fanGeo.push({
          lat: lat + dirGeo.dLat * closestT,
          lon: lon + dirGeo.dLon * closestT,
        });
      }

      // Extract RSSI readings & RF presence flags
      const has815 = pt.rssi_815 !== undefined && !isNaN(pt.rssi_815);
      const has868 = pt.rssi_868 !== undefined && !isNaN(pt.rssi_868);
      const has915 = pt.rssi_915 !== undefined && !isNaN(pt.rssi_915);
      const emFogMissing = pt.em_fog === undefined || isNaN(pt.em_fog);
      let fog = emFogMissing ? 0 : pt.em_fog;
      if (emFogMissing) {
        const fallback = calcEmFog(pt);
        if (!isNaN(fallback)) fog = fallback;
      }
      const hasFog = fog > 0;

      const r815 = has815 ? pt.rssi_815 : -91.5;
      const r868 = has868 ? pt.rssi_868 : -91.5;
      const r915 = has915 ? pt.rssi_915 : -91.5;
      const hasRf = has815 || has868 || has915 || hasFog;

      nodes.push({
        lat,
        lon,
        r815,
        r868,
        r915,
        fog,
        hasRf,
        has815,
        has868,
        has915,
        hasFog,
        floors: pt.bandFloors || null,
        fanGeo,
      });
    }

    return nodes;
  }

  /**
   * Calculate adaptive noise floor and peak RSSI per band across loaded nodes
   */
  _calculateRssiStats() {
    let min815 = Infinity,
      max815 = -Infinity;
    let min868 = Infinity,
      max868 = -Infinity;
    let min915 = Infinity,
      max915 = -Infinity;

    for (let i = 0; i < this.cachedNodes.length; i++) {
      const node = this.cachedNodes[i];
      if (node.has815 && !isNaN(node.r815)) {
        if (node.r815 < min815) min815 = node.r815;
        if (node.r815 > max815) max815 = node.r815;
      }
      if (node.has868 && !isNaN(node.r868)) {
        if (node.r868 < min868) min868 = node.r868;
        if (node.r868 > max868) max868 = node.r868;
      }
      if (node.has915 && !isNaN(node.r915)) {
        if (node.r915 < min915) min915 = node.r915;
        if (node.r915 > max915) max915 = node.r915;
      }
    }

    const calcBandStats = (minVal, maxVal) => {
      const floor = isFinite(minVal) ? minVal : -91.5;
      const peak = isFinite(maxVal) ? maxVal : -91.5;
      return { floor, peak, hasActiveSignal: bandHasActiveSignal(floor, peak) };
    };

    this.rssiStats = {
      815: calcBandStats(min815, max815),
      868: calcBandStats(min868, max868),
      915: calcBandStats(min915, max915),
    };
  }

  /**
   * Thresholded RSSI Normalizer (rf_signal_utils.normDbm): 0.0 at or below
   * the greater of -90 dBm and floor + 3 dB, then a 0..1 ramp up to the peak.
   */
  _normDbm(val, bandKey, floors = null) {
    if (val === undefined || isNaN(val)) return 0.0;
    const stats =
      this.options.autoRange && this.rssiStats?.[bandKey]
        ? this.rssiStats[bandKey]
        : { floor: -91.5, peak: -60.0, hasActiveSignal: false };
    // The point's own track's calibrated floor when its file recorded one
    // (collective view mixes devices); otherwise the pooled quietest reading.
    const recorded = this.options.autoRange
      ? recordedBandFloor(floors, bandKey)
      : null;
    const floor = recorded ?? stats.floor;
    const active =
      recorded !== null
        ? bandHasActiveSignal(recorded, stats.peak)
        : stats.hasActiveSignal;

    return normDbm(val, floor, stats.peak, active, this.options.gain || 1.15);
  }

  setMode(mode) {
    this.options.mode = mode;
    this._lastRenderedViewKey = null;
    this.redraw();
  }

  setOpacity(opacity) {
    this.options.opacity = opacity;
    this._lastRenderedViewKey = null;
    this.redraw();
  }

  setRadius(radius) {
    this.options.radiusMeters = radius;
    // Re-run the last setData(For Tracks) call — every per-track cache entry's
    // radiusMeters check in setDataForTracks() will now mismatch the new value,
    // so this naturally recomputes fans for every active track without needing
    // to manually clear _trackCache first.
    this.setDataForTracks(this._lastTracksData || []);
  }

  setVisible(visible) {
    this._lastRenderedViewKey = null;
    this.options.visible = visible;
    if (this.canvas) {
      this.canvas.style.display = visible ? 'block' : 'none';
    }
    if (!visible) return;
    this.resizeCanvas();
    // Data that arrived while hidden is built now (see setDataForTracks).
    if (this._buildWhenShown) this.setDataForTracks(this._lastTracksData);
    else this.redraw();
  }

  /**
   * Ray-segment intersection in Geographic (lat/lon) Space
   */
  _raySegmentIntersectionGeo(origin, dirGeo, segP1, segP2) {
    const ox = origin.lon,
      oy = origin.lat;
    const dx = dirGeo.dLon,
      dy = dirGeo.dLat;
    const x1 = segP1.lon,
      y1 = segP1.lat;
    const x2 = segP2.lon,
      y2 = segP2.lat;

    const sx = x2 - x1;
    const sy = y2 - y1;

    const denom = dx * sy - dy * sx;
    if (Math.abs(denom) < 1e-12) return null; // Parallel

    const t = ((x1 - ox) * sy - (y1 - oy) * sx) / denom;
    const u = ((x1 - ox) * dy - (y1 - oy) * dx) / denom;

    if (t > 0 && u >= 0 && u <= 1) {
      return t; // Distance fraction [0, 1]
    }
    return null;
  }

  /** @private Project a node's precomputed fan geometry and track max pixel radius. */
  _projectNodeFan(node, originPx, toPx) {
    const rayPoints = new Array(node.fanGeo.length);
    let maxPxRadius = 10;
    for (let r = 0; r < node.fanGeo.length; r++) {
      const pxPt = toPx(node.fanGeo[r]);
      rayPoints[r] = pxPt;
      const dx = pxPt.x - originPx.x;
      const dy = pxPt.y - originPx.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > maxPxRadius * maxPxRadius) {
        maxPxRadius = Math.sqrt(distSq);
      }
    }
    return { rayPoints, maxPxRadius };
  }

  /**
   * Crisp Redraw Loop
   * Projects pre-computed geographic fan points to container pixels using Leaflet layer points.
   */
  redraw() {
    if (!this.ctx || !this.canvas || !this.options.visible || !this.map) return;

    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (!this.cachedNodes || this.cachedNodes.length === 0) return;

    const bounds = this.map.getBounds().pad(0.3);
    const visibleNodes = [];

    const originLayerOffset = this._canvasTopLeftLayer || { x: 0, y: 0 };

    for (let i = 0; i < this.cachedNodes.length; i++) {
      const node = this.cachedNodes[i];
      if (!node.hasRf) continue;
      if (!bounds.contains([node.lat, node.lon])) continue;

      const layerPt = exactLayerPoint(this.map, [node.lat, node.lon]);
      const canvasPt = {
        x: layerPt.x - originLayerOffset.x,
        y: layerPt.y - originLayerOffset.y,
      };

      visibleNodes.push({
        node,
        originPx: canvasPt,
      });
    }

    if (visibleNodes.length === 0) return;

    // Viewport-Clipped Building Footprints: project ONLY buildings inside active view
    const screenBuildingPolys = [];
    for (let b = 0; b < this.buildingPolygons.length; b++) {
      const ring = this.buildingPolygons[b];
      let inBounds = false;
      for (let i = 0; i < ring.length; i++) {
        if (bounds.contains([ring[i].lat, ring[i].lon])) {
          inBounds = true;
          break;
        }
      }
      if (!inBounds) continue;

      const pts = [];
      for (let i = 0; i < ring.length; i++) {
        const lpt = exactLayerPoint(this.map, [ring[i].lat, ring[i].lon]);
        pts.push({
          x: lpt.x - originLayerOffset.x,
          y: lpt.y - originLayerOffset.y,
        });
      }
      screenBuildingPolys.push(pts);
    }

    // Configure canvas opacity and screen composite mode
    this.ctx.save();
    this.ctx.globalAlpha = this.options.opacity;
    this.ctx.globalCompositeOperation = 'screen';

    const mode = this.options.mode;

    // Draw pre-calculated propagation fans
    for (let p = 0; p < visibleNodes.length; p++) {
      const { node, originPx } = visibleNodes[p];

      const { rayPoints, maxPxRadius } = this._projectNodeFan(
        node,
        originPx,
        (ptGeo) => {
          const lpt = exactLayerPoint(this.map, [ptGeo.lat, ptGeo.lon]);
          return {
            x: lpt.x - originLayerOffset.x,
            y: lpt.y - originLayerOffset.y,
          };
        },
      );

      // Multi-Spectral Color based on Mode
      let rVal = 0,
        gVal = 0,
        bVal = 0;
      let alpha = 0.0;

      if (mode === 'triband') {
        const n815 = node.has815
          ? this._normDbm(node.r815, 815, node.floors)
          : 0;
        const n868 = node.has868
          ? this._normDbm(node.r868, 868, node.floors)
          : 0;
        const n915 = node.has915
          ? this._normDbm(node.r915, 915, node.floors)
          : 0;

        // Pure orthogonal additive multi-spectral RGB synthesis:
        // 815 MHz (LTE Edge)   -> Pure Red   (255, 0, 0)
        // 868 MHz (Grid Smart) -> Pure Green (0, 255, 0)
        // 915 MHz (ISM SubGHz) -> Pure Blue  (0, 0, 255)
        rVal = Math.round(n815 * 255);
        gVal = Math.round(n868 * 255);
        bVal = Math.round(n915 * 255);

        rVal = Math.min(255, rVal);
        gVal = Math.min(255, gVal);
        bVal = Math.min(255, bVal);

        const maxN = Math.max(n815, n868, n915);
        alpha = Math.min(1.0, maxN * 0.95);
      } else if (mode === '815') {
        const n = node.has815 ? this._normDbm(node.r815, 815, node.floors) : 0;
        rVal = 255;
        gVal = 0;
        bVal = 0;
        alpha = Math.min(1.0, n * 0.95);
      } else if (mode === '868') {
        const n = node.has868 ? this._normDbm(node.r868, 868, node.floors) : 0;
        rVal = 0;
        gVal = 255;
        bVal = 0;
        alpha = Math.min(1.0, n * 0.95);
      } else if (mode === '915') {
        const n = node.has915 ? this._normDbm(node.r915, 915, node.floors) : 0;
        rVal = 0;
        gVal = 0;
        bVal = 255;
        alpha = Math.min(1.0, n * 0.95);
      } else if (mode === 'fog') {
        if (!node.hasFog || node.fog <= 0) {
          alpha = 0;
        } else {
          const n = Math.min(1, Math.max(0, node.fog / 100.0));
          rVal = Math.round(n * 255);
          gVal = 0;
          bVal = Math.round((1 - n) * 255);
          alpha = n > 0.05 ? Math.min(1.0, n * 0.95) : 0.0;
        }
      }

      if (alpha <= 0) continue;

      const grad = this.ctx.createRadialGradient(
        originPx.x,
        originPx.y,
        0,
        originPx.x,
        originPx.y,
        maxPxRadius,
      );
      for (const [offset, weight] of RF_GRADIENT_STOPS) {
        grad.addColorStop(
          offset,
          `rgba(${rVal}, ${gVal}, ${bVal}, ${alpha * weight})`,
        );
      }

      // Fill pre-computed ray polygon
      this.ctx.beginPath();
      this.ctx.moveTo(rayPoints[0].x, rayPoints[0].y);
      for (let r = 1; r < rayPoints.length; r++) {
        this.ctx.lineTo(rayPoints[r].x, rayPoints[r].y);
      }
      this.ctx.closePath();

      this.ctx.fillStyle = grad;
      this.ctx.fill();
    }

    // Clip out Building Footprints so zero fluid bleeds inside buildings
    if (screenBuildingPolys.length > 0) {
      this.ctx.globalCompositeOperation = 'destination-out';
      this.ctx.fillStyle = 'rgba(0, 0, 0, 1)';

      for (let b = 0; b < screenBuildingPolys.length; b++) {
        const pts = screenBuildingPolys[b];
        if (pts.length < 3) continue;
        this.ctx.beginPath();
        this.ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          this.ctx.lineTo(pts[i].x, pts[i].y);
        }
        this.ctx.closePath();
        this.ctx.fill();
      }
    }

    this.ctx.restore();
  }

  /**
   * Export pre-calculated ray fans and building footprint clip mask as Illustrator-compatible SVG elements.
   * @param {Function} project Mercator projection function converting {lat, lon} or [lat, lon] to SVG canvas (x, y)
   * @param {number} targetW SVG canvas width in pixels
   * @param {number} targetH SVG canvas height in pixels
   * @returns {{ defs: string[], polygons: string[] }} SVG defs and polygon markup strings
   */
  exportToSvgElements(project, targetW = 2000, targetH = 2000) {
    const result = {
      defs: [],
      layers: { 815: [], 868: [], 915: [], fog: [] },
      polygons: [],
    };
    if (!this.cachedNodes || this.cachedNodes.length === 0) return result;
    if (!this.cachedNodes.some((n) => n.hasRf)) return result;

    const mode = this.options.mode;
    const globalOpacity =
      this.options.opacity !== undefined ? this.options.opacity : 0.85;
    const defs = [];
    const layers = { 815: [], 868: [], 915: [], fog: [] };
    const polygons = [];

    const addGradientAndPoly = (
      gradId,
      rVal,
      gVal,
      bVal,
      alpha,
      ptsStr,
      effectiveRadius,
      originPx,
      targetLayerKey,
    ) => {
      const stops = RF_GRADIENT_STOPS.map(
        ([offset, weight]) =>
          `  <stop offset="${Math.round(offset * 100)}%" stop-color="rgb(${rVal},${gVal},${bVal})" stop-opacity="${weight === 0 ? '0' : (alpha * weight * globalOpacity).toFixed(3)}" />`,
      ).join('\n');
      const gradStr =
        `<radialGradient id="${gradId}" cx="${originPx.x.toFixed(2)}" cy="${originPx.y.toFixed(2)}" r="${effectiveRadius.toFixed(2)}" gradientUnits="userSpaceOnUse">\n` +
        `${stops}\n` +
        `</radialGradient>`;

      defs.push(gradStr);
      const polyStr = `<polygon points="${ptsStr}" fill="url(#${gradId})" />`;
      polygons.push(polyStr);
      if (layers[targetLayerKey]) {
        layers[targetLayerKey].push(polyStr);
      }
    };

    for (let i = 0; i < this.cachedNodes.length; i++) {
      const node = this.cachedNodes[i];
      if (!node.hasRf || !node.fanGeo || node.fanGeo.length === 0) continue;

      const originPx = project({ lat: node.lat, lon: node.lon });
      if (isNaN(originPx.x) || isNaN(originPx.y)) continue;

      const { rayPoints, maxPxRadius: effectiveRadius } = this._projectNodeFan(
        node,
        originPx,
        (ptGeo) => project({ lat: ptGeo.lat, lon: ptGeo.lon }),
      );

      if (rayPoints.length < 3) continue;
      const ptsStr = rayPoints
        .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
        .join(' ');

      // Separate exports for individual frequency channels
      const process815 = mode === 'triband' || mode === '815';
      const process868 = mode === 'triband' || mode === '868';
      const process915 = mode === 'triband' || mode === '915';
      const processFog = mode === 'fog';

      if (process815 && node.has815) {
        const n815 = this._normDbm(node.r815, 815, node.floors);
        const alpha815 = Math.min(1.0, n815 * 0.95);
        if (alpha815 > 0) {
          addGradientAndPoly(
            `rfGrad_815_node_${i}`,
            255,
            0,
            0,
            alpha815,
            ptsStr,
            effectiveRadius,
            originPx,
            '815',
          );
        }
      }

      if (process868 && node.has868) {
        const n868 = this._normDbm(node.r868, 868, node.floors);
        const alpha868 = Math.min(1.0, n868 * 0.95);
        if (alpha868 > 0) {
          addGradientAndPoly(
            `rfGrad_868_node_${i}`,
            0,
            255,
            0,
            alpha868,
            ptsStr,
            effectiveRadius,
            originPx,
            '868',
          );
        }
      }

      if (process915 && node.has915) {
        const n915 = this._normDbm(node.r915, 915, node.floors);
        const alpha915 = Math.min(1.0, n915 * 0.95);
        if (alpha915 > 0) {
          addGradientAndPoly(
            `rfGrad_915_node_${i}`,
            0,
            0,
            255,
            alpha915,
            ptsStr,
            effectiveRadius,
            originPx,
            '915',
          );
        }
      }

      if (processFog && node.hasFog && node.fog > 0) {
        const nFog = Math.min(1, Math.max(0, node.fog / 100.0));
        const alphaFog = nFog > 0.05 ? Math.min(1.0, nFog * 0.95) : 0.0;
        if (alphaFog > 0) {
          const rVal = Math.round(nFog * 255);
          const bVal = Math.round((1 - nFog) * 255);
          addGradientAndPoly(
            `rfGrad_fog_node_${i}`,
            rVal,
            0,
            bVal,
            alphaFog,
            ptsStr,
            effectiveRadius,
            originPx,
            'fog',
          );
        }
      }
    }

    // Building Footprint Clip Mask Definition
    if (this.buildingPolygons && this.buildingPolygons.length > 0) {
      const maskPolys = [];
      for (let b = 0; b < this.buildingPolygons.length; b++) {
        const ring = this.buildingPolygons[b];
        if (!ring || ring.length < 3) continue;
        const pts = ring.map((ll) => project({ lat: ll.lat, lon: ll.lon }));
        const ptsStr = pts
          .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
          .join(' ');
        maskPolys.push(`    <polygon points="${ptsStr}" fill="#000000" />`);
      }

      if (maskPolys.length > 0) {
        const maskStr =
          `<mask id="rfBuildingMask" maskUnits="userSpaceOnUse">\n` +
          `  <rect x="0" y="0" width="${targetW}" height="${targetH}" fill="#ffffff" />\n` +
          maskPolys.join('\n') +
          '\n' +
          `</mask>`;
        defs.push(maskStr);
      }
    }

    result.defs = defs;
    result.layers = layers;
    result.polygons = polygons;
    return result;
  }
}
