/**
 * Live map — the live receiver's follow-map (Leaflet). Paints the walker's
 * trail one per-fix segment at a time — drawn only once the active metric's
 * tonic/phasic value has settled (never repainted) — reconciles peak/hotspot
 * markers against the live analyser's sliding window, and handles offline
 * tile caching + map visibility.
 *
 * The shell (live_view.mjs) owns the analyser, the view state (liveGsrView),
 * device-class detection and the FAB (closeFabMenu); the graph renderer
 * (live_graph.mjs) owns drawGraph. This file reads those through the
 * Controllers registry (core/controllers.mjs) to avoid mutual-import cycles.
 *
 * Reads:
 *   LiveState, LIVE_SETTLE_TAIL_S   src/live/live_state.mjs (leaf)
 *   MapColors, GpsPipeline, GSRMapMarkers, GSRBasemap   src/map/, src/gps/
 *   latLngToTileCoords, buildTileUrl, normalizeTileCacheUrl   src/live/live_tile_cache.mjs
 *   liveGsrView, liveAnalyzer, isCompactLayout, closeFabMenu   Controllers.liveView
 *   drawGraph                 src/live/live_graph.mjs
 */

import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { GSRBasemap } from '../map/basemap.mjs';
import { MapColors } from '../map/map_colors.mjs';
import { GSRMapMarkers } from '../map/map_markers.mjs';
import {
  enableSmoothWheelZoom,
  isUserMovingMap,
  SMOOTH_ZOOM_MAP_OPTIONS,
} from '../map/smooth_wheel_zoom.mjs';
import { drawGraph } from './live_graph.mjs';
import { LIVE_SETTLE_TAIL_S, LiveState } from './live_state.mjs';
import {
  buildTileUrl,
  latLngToTileCoords,
  normalizeTileCacheUrl,
} from './live_tile_cache.mjs';

// The saved-walk default (GSR_CONST.GPS_DEFAULT.maxHdop), so Live keeps the
// same fixes a recorded walk would. The firmware logs every fix; this is the
// only HDOP gate (docs/csv_schema.md "HDOP Gate Design").
export const LIVE_MAX_HDOP = GSR_CONST.GPS_DEFAULT.maxHdop;

// ==========================================================================
// Leaflet map wrapper — the same CartoDB "light_all" tile layer and init
// options as GSRMapBase.initMap() (map/map_base.mjs).
// ==========================================================================
export let liveMap = null;
export let liveLastLatLng = null;
let liveMapCenteredOnFix = false;
export let liveMarker = null;
export let gsrMin = Infinity,
  gsrMax = -Infinity;
let tonicMin = Infinity,
  tonicMax = -Infinity;

// Tonic/phasic colouring is DEFERRED: the zero-phase decomposition
// (decomposeTonicPhasic) needs a ±6s look-ahead, so a sample's value isn't
// trustworthy until LIVE_SETTLE_TAIL_S after it arrives. Rather than drawing
// the newest tail in a provisional colour and repainting it later (the
// jarring "pop" this replaces), updateLiveMap() queues each segment and
// flushSettledSegments() draws it — already correctly coloured — once its
// value has settled. A drawn segment never changes colour.
// phasicMin is fixed at 0 (phasic is already clamped >= 0 in
// decomposeTonicPhasic — 0 is a meaningful "at baseline" reference point,
// unlike gsrMin/gsrMax/tonicMin which have no natural floor) so only the
// ceiling needs to track the session's peak.
export let phasicMax = 0;

// FIFO of undrawn segments awaiting a settled tonic/phasic value. Each entry
// captures its geometry at arrival time ({ prevLatLng, latlng, pkt }) so a
// mid-queue gap is still broken correctly when the segment is drawn later.
export const pendingSegments = [];

// Hard cap on the deferred-segment backlog. flushSettledSegments() runs from
// feedLiveAnalyzer() (every packet through the warmup, then once per
// LIVE_ANALYZE_MIN_INTERVAL_MS), draining each entry once its value has
// settled. If analyse() stalls for a long stretch the queue could grow; past
// the cap the oldest undrawn segment is simply dropped (a short visual gap,
// the same outcome resetSession() and an abrupt end accept).
export const PENDING_SEGMENTS_MAX = 1200; // ~6 min at STREAM_INTERVAL_S

// Every segment drawn this session — {pkt, line} pairs, so switching the
// active metric (FAB chip tap / #liveGraphView dropdown change) can
// immediately repaint the WHOLE track via recolorAllTrackSegments(). Grows
// for the life of a session like LiveState.packets already does;
// resetSession() clears it.
export const allTrackSegments = [];

function _appendTrackSegment(fromLatLng, toLatLng, color, pkt) {
  const weight = Controllers.liveView.isCompactLayout()
    ? LIVE_TRACK_WEIGHT_MOBILE
    : LIVE_TRACK_WEIGHT_DESKTOP;
  const line = L.polyline([fromLatLng, toLatLng], { color, weight }).addTo(
    liveMap,
  );
  allTrackSegments.push({ pkt, line });
}

// Draws each queued segment whose tonic/phasic value has settled, in FIFO
// order, with the active metric's final colour. Reads liveGsrView.graphView
// on every call, so a mid-session metric switch is honoured by future draws
// with no extra bookkeeping — recolorAllTrackSegments() (below) handles the
// immediate repaint of segments already on the map when the switch happens.
// 'signal' (raw) needs no settling at all, so any queued segment (left over
// from a tonic/phasic stretch) is drawn immediately.
export function flushSettledSegments() {
  const metric = Controllers.liveView.liveGsrView.graphView;
  const lastPkt = LiveState.packets[LiveState.packets.length - 1];
  if (!lastPkt) return;
  while (pendingSegments.length > 0) {
    const e = pendingSegments[0];
    const val = metric === 'signal' ? e.pkt.gsrRaw : e.pkt[metric];
    if (metric !== 'signal') {
      if (val === undefined) break; // not computed yet (outside the analyse window)
      if (lastPkt.timestamp - e.pkt.timestamp < LIVE_SETTLE_TAIL_S) break; // not settled yet
    }
    if (!Number.isFinite(val)) {
      pendingSegments.shift();
      continue;
    }
    let color;
    if (metric === 'tonic') {
      tonicMin = Math.min(tonicMin, val);
      tonicMax = Math.max(tonicMax, val);
      color = MapColors.getColorForValue(val, tonicMin, tonicMax);
    } else if (metric === 'phasic') {
      phasicMax = Math.max(phasicMax, val);
      color = MapColors.getColorForValue(val, 0, phasicMax);
    } else {
      color = MapColors.getColorForValue(val, gsrMin, gsrMax);
    }
    _appendTrackSegment(e.prevLatLng, e.latlng, color, e.pkt);
    pendingSegments.shift();
  }
}

// Immediate full repaint of the WHOLE session's track, run once whenever the
// active metric changes (FAB chip tap / #liveGraphView dropdown change) —
// see setLiveGraphMetric(). Without this, switching metric would only ever
// affect segments drawn AFTER the switch; a walk already a few minutes in
// would stay in the old metric's colours until re-recorded. Recomputes the
// running min/max from every value that's already settled before painting
// (two passes) so every segment in this one repaint is coloured against the
// same range — a single running-max update mid-loop would make early
// segments and late segments in the same pass use different scales. A
// segment whose target metric hasn't been computed yet keeps its current
// colour; the undrawn queue is flushed (for signal) or left to settle (for
// tonic/phasic).
export function recolorAllTrackSegments() {
  const metric = Controllers.liveView.liveGsrView.graphView;
  if (metric === 'signal') {
    for (const { pkt, line } of allTrackSegments) {
      if (!Number.isFinite(pkt.gsrRaw)) continue;
      line.setStyle({
        color: MapColors.getColorForValue(pkt.gsrRaw, gsrMin, gsrMax),
      });
    }
    // Any segments deferred during a tonic/phasic stretch are final for
    // signal immediately — draw them so the trail catches up to the dot.
    flushSettledSegments();
    return;
  }
  let lo = metric === 'tonic' ? tonicMin : 0;
  let hi = metric === 'tonic' ? tonicMax : phasicMax;
  for (const { pkt } of allTrackSegments) {
    const v = pkt[metric];
    if (!Number.isFinite(v)) continue;
    if (metric === 'tonic' && v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (metric === 'tonic') {
    tonicMin = lo;
    tonicMax = hi;
  } else {
    phasicMax = hi;
  }
  for (const { pkt, line } of allTrackSegments) {
    const v = pkt[metric];
    if (!Number.isFinite(v)) continue;
    line.setStyle({ color: MapColors.getColorForValue(v, lo, hi) });
  }
}

let isCachingTiles = false;

/** Cache Map saves the area on screen: off with no map showing, and while it
 * is already saving. */
function syncCacheMapBtnState() {
  const cacheBtn = /** @type {HTMLButtonElement|null} */ (
    document.getElementById('cacheMapBtn')
  );
  if (!cacheBtn) return;
  const appEl = document.getElementById('app');
  const mapHidden = !appEl || appEl.classList.contains('no-map');
  cacheBtn.disabled = isCachingTiles || !liveMap || mapHidden;
}

// Offline tile caching — the L.TileLayer.cache subclass and the
// normalizeTileCacheUrl / buildTileUrl / latLngToTileCoords helpers live in
// src/live/live_tile_cache.mjs (loaded before this file, after Leaflet).
export async function cacheCurrentMapArea() {
  if (!liveMap) return;
  const bounds = liveMap.getBounds();
  const currentZoom = Math.round(liveMap.getZoom());
  const startZoom = Math.min(currentZoom, 18);
  const maxZoom = Math.min(startZoom + 3, 18);

  const cacheMapBtn = /** @type {HTMLButtonElement} */ (
    document.getElementById('cacheMapBtn')
  );
  const originalText = cacheMapBtn.textContent;
  const restoreBtn = () => {
    isCachingTiles = false;
    cacheMapBtn.textContent = originalText;
    syncCacheMapBtnState();
  };
  isCachingTiles = true;
  cacheMapBtn.disabled = true;
  cacheMapBtn.textContent = 'Caching...';

  let tileLayerInstance = null;
  liveMap.eachLayer((layer) => {
    if (layer instanceof L.TileLayer) {
      tileLayerInstance = layer;
    }
  });

  if (!tileLayerInstance) {
    restoreBtn();
    return;
  }

  const tileUrls = [];

  for (let z = startZoom; z <= maxZoom; z++) {
    const minTile = latLngToTileCoords(bounds.getNorthWest(), z);
    const maxTile = latLngToTileCoords(bounds.getSouthEast(), z);

    const numTiles = 2 ** z;
    const clampTile = (v) => Math.max(0, Math.min(numTiles - 1, v));
    const minX = clampTile(minTile.x);
    const maxX = clampTile(maxTile.x);
    const minY = clampTile(Math.min(minTile.y, maxTile.y));
    const maxY = clampTile(Math.max(minTile.y, maxTile.y));

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const url = buildTileUrl(tileLayerInstance._url, x, y, z);
        const cacheUrl = normalizeTileCacheUrl(url);
        tileUrls.push({ url, cacheUrl });
      }
    }
  }

  const totalTiles = tileUrls.length;
  if (totalTiles === 0) {
    restoreBtn();
    GSRNotices.warn('No tiles to cache in the current view.');
    return;
  }

  if (totalTiles > 300) {
    const proceed = await GSRNotices.dialog({
      title: 'Cache this map area?',
      message: `Caching the current view at zoom levels ${currentZoom} to ${maxZoom} will download ${totalTiles} tiles.`,
      buttons: [{ label: 'Download', value: 'download', style: 'primary' }],
      dismissLabel: 'Cancel',
      tone: 'info',
    });
    if (proceed !== 'download') {
      restoreBtn();
      return;
    }
  }

  let newlyDownloaded = 0,
    alreadyCached = 0;
  try {
    const cache = await caches.open('leaflet-map-tiles');

    const batchSize = 10;
    for (let i = 0; i < tileUrls.length; i += batchSize) {
      const batch = tileUrls.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (tile) => {
          try {
            // Re-caching an already-cached area is a real, expected flow (the
            // location picker exists precisely so this can be run ahead of a
            // trip) — skip tiles already on disk instead of re-downloading
            // the whole view every time.
            if (await cache.match(tile.cacheUrl)) {
              alreadyCached++;
              return;
            }
            const response = await fetch(tile.url);
            if (response.ok) {
              await cache.put(tile.cacheUrl, response);
              newlyDownloaded++;
            }
          } catch (err) {
            console.warn('Failed to cache tile:', tile.url, err);
          }
        }),
      );
      cacheMapBtn.textContent = `Caching (${Math.round(((newlyDownloaded + alreadyCached) / totalTiles) * 100)}%)`;
    }

    cacheMapBtn.textContent = 'Cached!';
    setTimeout(restoreBtn, 2000);

    GSRNotices.dialog({
      title: 'Map area ready offline',
      message: `${newlyDownloaded + alreadyCached} of ${totalTiles} tiles (${newlyDownloaded} downloaded, ${alreadyCached} already cached).`,
      tone: 'info',
      dismissLabel: null,
      buttons: [{ label: 'OK', value: true, style: 'primary' }],
    });
  } catch (err) {
    console.error('Map caching failed:', err);
    GSRNotices.report(`Failed to cache map area: ${err.message}`);
    restoreBtn();
  }
}

function initLiveMap() {
  liveMapCenteredOnFix = false;
  liveMap = L.map('liveMap', {
    zoomControl: true,
    ...SMOOTH_ZOOM_MAP_OPTIONS,
    preferCanvas: true,
    // Keeps canvas peak dots above the trail (see map_markers).
    renderer: GSRMapMarkers.createMapRenderer(L),
    zoomDelta: 0.25,
    maxZoom: 22,
  }).setView([0, 0], 2);
  enableSmoothWheelZoom(liveMap);
  if (liveMap.attributionControl) {
    liveMap.attributionControl.setPrefix(false);
  }
  // CARTO basemap URL + key resolution shared via GSRBasemap
  // (src/map/basemap.mjs) — same source of truth as the 2D map and 3D globe.
  L.tileLayer
    .cache(GSRBasemap.cartoTileUrl('light_all'), GSRBasemap.tileOptions())
    .addTo(liveMap);

  // Enable the Cache Map button (respecting visibility and in-flight downloads)
  syncCacheMapBtnState();

  if (typeof liveMap.on === 'function') {
    liveMap.on('click dragstart', () => Controllers.liveView.closeFabMenu());
  }
}

// ==========================================================================
// Peak / hotspot markers on the live follow-map — the SAME Leaflet icons the
// main visualiser's map uses (GSRMapMarkers in src/map/map_markers.mjs), so the
// live map and the analysis map can't drift apart visually: peaks are small
// dots, hotspots (memorableEvents) are stars. Live stays on skin time (no
// Response delay), so each marker sits where its peak was recorded.
//
// Unlike the main map (one render per analysed track), the live analyser
// re-runs on a sliding window, so markers are reconciled incrementally: a Map
// keyed by peak.time keeps existing markers (no flicker on every analyze())
// and only adds/removes the delta as the window slides. Markers in the
// unsettled tail (LIVE_SETTLE_TAIL_S) are withheld, matching the graph's own
// peak-marker suppression.
// ==========================================================================
export const liveMapPeakMarkers = new Map();
export const liveMapHotspotMarkers = new Map();

function _removeLiveMapLayer(layer) {
  if (!layer) return;
  if (typeof layer.remove === 'function') layer.remove();
  else if (liveMap && typeof liveMap.removeLayer === 'function')
    liveMap.removeLayer(layer);
}

function clearLiveMapMarkers() {
  liveMapPeakMarkers.forEach(_removeLiveMapLayer);
  liveMapHotspotMarkers.forEach(_removeLiveMapLayer);
  liveMapPeakMarkers.clear();
  liveMapHotspotMarkers.clear();
}

// A new session's resetSession() (live_view.mjs) needs to reset this module's
// own position/range state — an imported `let` binding is a read-only live
// binding outside its own module, so this module exports resetLiveMapSession()
// to reassign its own state.
export function resetLiveMapSession() {
  if (liveMap) {
    for (const { line } of allTrackSegments) {
      _removeLiveMapLayer(line);
    }
    if (liveMarker) {
      _removeLiveMapLayer(liveMarker);
      liveMarker = null;
    }
  }
  // A pending entry's pkt.tonic/pkt.phasic only ever gets set by a
  // feedLiveAnalyzer() that still has that packet in LiveState.packets —
  // once packets is reset, any leftover entry from the old session would
  // never settle, wedging flushSettledSegments()'s FIFO on it forever.
  pendingSegments.length = 0;
  allTrackSegments.length = 0;
  clearLiveMapMarkers();
  liveLastLatLng = null;
  liveMapCenteredOnFix = false;
  gsrMin = Infinity;
  gsrMax = -Infinity;
  tonicMin = Infinity;
  tonicMax = -Infinity;
  phasicMax = 0;
  lastLivePanAt = 0;
}

// Reconcile one marker layer (peaks or hotspots) against the wanted set.
// `buildLayer(latlng)` makes the map layer for one peak.
function _syncLiveMapMarkerSet(markerMap, peaks, buildLayer) {
  const A = Controllers.liveView.liveAnalyzer;
  if (!A || !liveMap) return;
  const lastPkt = LiveState.packets[LiveState.packets.length - 1];
  const settledBefore = lastPkt
    ? lastPkt.timestamp - LIVE_SETTLE_TAIL_S
    : Infinity;

  const wanted = new Map();
  if (peaks) {
    for (const peak of peaks) {
      if (peak.excluded || peak.time > settledBefore) continue;
      wanted.set(peak.time, peak);
    }
  }

  // Drop markers whose peak left the window / was excluded / fell back into
  // the unsettled tail.
  for (const [key, marker] of markerMap) {
    if (!wanted.has(key)) {
      _removeLiveMapLayer(marker);
      markerMap.delete(key);
    }
  }
  // Add the new ones (skip any without GPS — a live packet can lack a fix).
  for (const [key, peak] of wanted) {
    if (markerMap.has(key)) continue;
    const coords = A.getCoordinates(peak.index);
    if (!coords) continue;
    const marker = buildLayer([coords.lat, coords.lon]);
    marker.addTo(liveMap);
    markerMap.set(key, marker);
  }
}

export function renderLiveMapMarkers() {
  if (!liveMap) return;
  if (
    !Controllers.liveView.liveAnalyzer?.raw ||
    Controllers.liveView.liveAnalyzer.raw.length === 0
  ) {
    clearLiveMapMarkers();
    return;
  }
  _syncLiveMapMarkerSet(
    liveMapPeakMarkers,
    Controllers.liveView.liveGsrView.showPeaks
      ? Controllers.liveView.liveAnalyzer.peaks
      : null,
    (latlng) => GSRMapMarkers.buildPeakDot(L, latlng),
  );
  _syncLiveMapMarkerSet(
    liveMapHotspotMarkers,
    Controllers.liveView.liveGsrView.showHotspots
      ? Controllers.liveView.liveAnalyzer.memorableEvents
      : null,
    (latlng) => L.marker(latlng, { icon: GSRMapMarkers.buildHotspotIcon(L) }),
  );
}

// Map visibility is a manual toggle (toggleMapBtn / showMap / hideMap below),
// not something GPS packets turn on — so an area can be panned to and cached
// before there's any GPS reception at all.
export function showMap() {
  document.getElementById('app').classList.remove('no-map');
  if (!liveMap) {
    initLiveMap();
  } else {
    liveMap.invalidateSize();
  }
  syncCacheMapBtnState();
  if (liveMap && liveLastLatLng && !liveMapCenteredOnFix) {
    liveMap.setView(liveLastLatLng, LIVE_ZOOM);
    liveMapCenteredOnFix = true;
  }
  drawGraph();
  renderLiveMapMarkers();
}

export function hideMap() {
  document.getElementById('app').classList.add('no-map');
  syncCacheMapBtnState();
  drawGraph();
}

// Meters/pixel at this zoom is small enough that a ~2min stretch of a
// typical walking pace (packets every STREAM_INTERVAL_S, ~0.3-0.4m apart)
// fills a comfortable chunk of a phone screen while the per-segment color
// stays legible — zoom 17's wider view diluted color detail across a much
// longer, less relevant stretch of the walk.
export const LIVE_ZOOM = 18;

// Polyline stroke width on the live follow-map. Mobile screens (coarse pointer /
// phone viewports) draw twice as thick (6px vs desktop's 3px) for outdoor
// readability on high-DPI displays.
const LIVE_TRACK_WEIGHT_DESKTOP = 3;
const LIVE_TRACK_WEIGHT_MOBILE = 6;

// Recentre the follow-map on the walker at most this often. panTo() with
// animation re-renders every track polyline on every frame of the tween, so
// firing it per packet (~3/s) against a session-long pile of segments was a
// near-continuous full-layer redraw. The walker's dot still moves every
// packet (liveMarker.setLatLng below) — only the map's recentre lags, by at
// most this interval, which at walking pace is a few metres of drift.
const LIVE_PAN_MIN_INTERVAL_MS = 900;
let lastLivePanAt = 0;

export function updateLiveMap(pkt) {
  if (!pkt.valid || !Number.isFinite(pkt.lat) || !Number.isFinite(pkt.lon))
    return;
  const gated = GpsPipeline.applyFixTypeGate(
    GpsPipeline.applyHdopGate([pkt], LIVE_MAX_HDOP),
    2,
  );
  if (gated.length === 0) return;

  /** @type {L.LatLngTuple} */
  const latlng = [pkt.lat, pkt.lon];

  if (liveMap) {
    // Raw GSR range is tracked regardless of metric — 'signal' colouring (the
    // no-delay default) needs it immediately, and a mid-session switch back
    // to signal recolours the whole trail against it. Ignore non-finite
    // values so a single corrupted BLE packet never poisons gsrMin/gsrMax.
    if (Number.isFinite(pkt.gsrRaw)) {
      gsrMin = Math.min(gsrMin, pkt.gsrRaw);
      gsrMax = Math.max(gsrMax, pkt.gsrRaw);
    }

    if (!liveMapCenteredOnFix) {
      liveMap.setView(latlng, LIVE_ZOOM);
      liveMapCenteredOnFix = true;
    }

    const metric = Controllers.liveView.liveGsrView.graphView;
    if (metric === 'signal') {
      // Raw GSR is final the instant a fix arrives — draw the segment now.
      if (liveLastLatLng && !pkt.gap && Number.isFinite(pkt.gsrRaw)) {
        _appendTrackSegment(
          liveLastLatLng,
          latlng,
          MapColors.getColorForValue(pkt.gsrRaw, gsrMin, gsrMax),
          pkt,
        );
      }
    } else if (liveLastLatLng && !pkt.gap) {
      // Tonic/phasic aren't trustworthy until settled — queue the segment
      // (geometry captured now) for flushSettledSegments() to draw once its
      // value has settled. A gap fix queues nothing (it only advances the
      // anchor), so the trail breaks there rather than bridging the gap.
      pendingSegments.push({ prevLatLng: liveLastLatLng, latlng, pkt });
      if (pendingSegments.length > PENDING_SEGMENTS_MAX)
        pendingSegments.shift();
    }

    // "You are here" marker — fixed neutral styling, independent of the
    // active metric, so the dot never implies a data value (the trail is the
    // data; the dot is just you).
    if (!liveMarker) {
      liveMarker = L.circleMarker(latlng, {
        radius: 7,
        color: '#1d7ff2',
        weight: 3,
        fillColor: '#ffffff',
        fillOpacity: 1,
      }).addTo(liveMap);
    } else {
      liveMarker.setLatLng(latlng);
    }

    // Hold the recentre while the user is dragging or zooming the map (the
    // pan animation would fight their fingers); the next packet after they
    // let go catches up.
    const nowMs = Date.now();
    if (
      nowMs - lastLivePanAt >= LIVE_PAN_MIN_INTERVAL_MS &&
      !isUserMovingMap(liveMap)
    ) {
      lastLivePanAt = nowMs;
      liveMap.panTo(latlng, { animate: true, duration: 0.3 });
    }
  }
  liveLastLatLng = latlng;
}
