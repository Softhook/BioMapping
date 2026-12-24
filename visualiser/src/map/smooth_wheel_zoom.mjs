/**
 * Smooth, continuous scroll-wheel / trackpad zoom for a Leaflet map.
 *
 * Leaflet's built-in scrollWheelZoom collects wheel events for a short pause,
 * then animates one discrete jump, and drops any scrolling that arrives while
 * that jump is still animating — so zooming feels like stepping. This handler
 * instead keeps a target zoom that every wheel event nudges, and eases the map
 * towards it on each animation frame, keeping the point under the cursor fixed.
 *
 * It drives the map the same way flyTo() does (_moveStart → per-frame _move →
 * _moveEnd), so tiles, vector layers, markers and image overlays follow via
 * the 'zoom'/'move' events, and zoomend/moveend fire once when the zoom settles
 * rather than on every step. Layers that only re-anchor on 'zoomanim' need a
 * 'zoom' listener as well (see RFFluidRenderer._bindEvents).
 *
 * Sub-pixel positioning: Leaflet rounds the map's pixel origin, and each tile
 * level's offset, to whole CSS pixels. At rest that keeps tiles crisp, but
 * mid-zoom it shakes the whole picture by up to half a pixel in a random
 * direction every frame — most visible on a Retina screen, and in the slow
 * tail of the ease where the real per-frame motion is smaller than the noise.
 * So while zooming:
 *  - the rounding remainder is carried by a fractional map-pane position
 *    (making Leaflet's rounding a no-op);
 *  - tile levels and markers skip their rounding (see patchLeaflet), and
 *    latLngToLayerPoint returns exact positions for tooltips and overlays;
 *  - the container carries ZOOMING_CLASS, under which styles.css gives
 *    markers, tooltips and popups their own GPU layer. Exact positions alone
 *    aren't enough: the browser still snaps text (hotspot stars, labels) to
 *    whole pixels on every repaint unless the element has a layer of its own.
 * When the zoom settles, the pane snaps back to whole pixels once.
 *
 * Canvas-drawn layers (vector paths and circles, the RF overlay) are drawn at
 * rest and then stretched mid-zoom, until they redraw when it settles (the
 * vector canvas also redraws every MID_ZOOM_REDRAW_DELTA of zoom on the way).
 * Any sub-pixel error in the drawing or in where the stretch starts from is
 * multiplied by the zoom's scale (~3 px after three levels), and the redraw
 * snaps it back: a visible jump just as the map comes to rest. So on these
 * maps they draw from exact points (exactLayerPoint, and the vector patches
 * in patchLeaflet); DOM markers still round at rest so their text stays crisp.
 *
 * Anything else that moves the map ends a zoom still gliding first, so the two
 * never fight over the map's position: a new view, flyTo, the zoom buttons or
 * a pinch (all go through map._stop), a pan, a resize or a popup auto-pan
 * (panBy / _rawPanBy), and pressing on the map to drag or click.
 *
 * Build the map with SMOOTH_ZOOM_MAP_OPTIONS spread into its options, then call
 * enableSmoothWheelZoom(map).
 */

/**
 * Leaflet map options the handler needs: the built-in wheel zoom off (it would
 * fight this one), and no zoomSnap — with one, the next pan or setView would
 * round the free zoom level and jump.
 */
export const SMOOTH_ZOOM_MAP_OPTIONS = Object.freeze({
  scrollWheelZoom: false,
  zoomSnap: 0,
});

/** Class on the map container while a zoom glides (see styles.css). */
export const ZOOMING_CLASS = 'leaflet-smooth-zooming';

// Zoom levels per pixel of wheel travel. A trackpad pinch arrives as a wheel
// event with ctrlKey set and small deltas, so it gets a faster rate.
const WHEEL_RATE = 1 / 300;
const PINCH_RATE = 1 / 100;
// deltaMode 1 = lines, 2 = pages (e.g. Firefox with some mice); 0 = pixels.
const LINE_PX = 16;
// Largest zoom change a single wheel event can request (tames fast mouse wheels).
const MAX_STEP = 1;
// Fraction of the remaining distance covered per 60 Hz frame (higher =
// snappier); scaled by the real frame time so 120 Hz screens ease the same.
const EASE = 0.3;
const FRAME_MS = 1000 / 60;
const SETTLE_EPSILON = 0.005;
// A zoom with less than this left to go is settling (the last ~130 ms)…
const SETTLING_DELTA = 0.08;
// …unless it has come this far since it last was not: a slow, steady scroll
// always has little left to go.
const SETTLING_MAX = 0.16;
// Redraw the vector canvas mid-zoom once its stretch reaches this many zoom
// levels, no more often than an adaptive time floor allows, so slower devices
// back off by themselves instead of dropping frames.
const MID_ZOOM_REDRAW_DELTA = 0.35;
const MID_ZOOM_MIN_MS = 60;
// Map methods that move it without the handler's involvement. Each one ends a
// gliding zoom before it runs.
const INTERRUPTING_METHODS = ['_stop', 'panBy', '_rawPanBy'];

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Wheel travel in pixels. Raw deltas rather than L.DomEvent.getWheelDelta,
// which divides by a platform/devicePixelRatio fudge factor (3–6x smaller on
// a Mac).
function wheelPixels(e, map) {
  if (e.deltaMode === 1) return e.deltaY * LINE_PX;
  if (e.deltaMode === 2) return e.deltaY * map.getSize().y;
  return e.deltaY;
}

const smoothMaps = new WeakSet(); // maps with this handler
const zoomingMaps = new WeakSet(); // …of those, the ones gliding right now

const settlingMaps = new WeakSet(); // …and of those, the ones about to stop

const pressedMaps = new WeakMap(); // map -> Set of pointer ids down on it

/**
 * True while a wheel/trackpad zoom on `map` is still moving. App code wants
 * the broader isUserMovingMap; this narrower check is for the tests.
 */
export function isWheelZooming(map) {
  return zoomingMaps.has(map);
}

/**
 * True in the last moments of a wheel/trackpad zoom, its 'zoomend' included.
 * For things that rearrange themselves as the map zooms: what they start now
 * would still be moving once the map has stopped.
 */
export function isZoomSettling(map) {
  return settlingMaps.has(map);
}

/**
 * True while the user is moving `map`: a finger or mouse button is down on
 * it (dragging, pinching), a wheel zoom is gliding, or Leaflet is animating
 * the zoom (e.g. finishing a pinch). For code that moves the map on its own,
 * such as the live view following the walker, so it can wait its turn.
 */
export function isUserMovingMap(map) {
  return (
    zoomingMaps.has(map) ||
    pressedMaps.get(map)?.size > 0 ||
    Boolean(map._animatingZoom)
  );
}

// latLngToLayerPoint without Leaflet's rounding.
function exactLatLngToLayerPoint(latlng) {
  return this.project(L.latLng(latlng))._subtract(this.getPixelOrigin());
}

/**
 * Layer point of `latlng` for drawing into a canvas: exact on a smooth-zoom
 * map (see the canvas note at the top), Leaflet's rounded one elsewhere.
 */
export function exactLayerPoint(map, latlng) {
  return smoothMaps.has(map)
    ? exactLatLngToLayerPoint.call(map, latlng)
    : map.latLngToLayerPoint(latlng);
}

// Run `fn` with map.latLngToLayerPoint exact, for Leaflet code that calls it
// directly. Mid-zoom it already is (see start()).
function withExactLayerPoints(map, fn) {
  if (!smoothMaps.has(map) || Object.hasOwn(map, 'latLngToLayerPoint')) {
    return fn();
  }
  map.latLngToLayerPoint = exactLatLngToLayerPoint;
  try {
    return fn();
  } finally {
    delete map.latLngToLayerPoint;
  }
}

const unitMercatorCache = new WeakMap();

function buildUnitRings(crs, latlngs) {
  const rings = [];
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  const proj = crs.projection;
  const trans = crs.transformation;

  function walk(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return;
    if (arr[0] instanceof L.LatLng) {
      const len = arr.length;
      const uv = new Float64Array(len * 2);
      for (let i = 0; i < len; i++) {
        const pt = trans.transform(proj.project(arr[i]), 1);
        const u = pt.x;
        const v = pt.y;
        uv[i * 2] = u;
        uv[i * 2 + 1] = v;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      rings.push(uv);
    } else {
      for (let i = 0; i < arr.length; i++) walk(arr[i]);
    }
  }
  walk(latlngs);
  return { crs, latlngs, rings, minU, minV, maxU, maxV };
}

/**
 * Project `drawPoints` once to scale-1 CRS coordinates and cache by array
 * identity so path rebuilds can attach zero-copy views to each polyline.
 */
export function precomputeUnitMercator(map, drawPoints) {
  const crs = map?.options?.crs;
  if (
    !crs?.projection ||
    !crs?.transformation ||
    !Array.isArray(drawPoints) ||
    drawPoints.length === 0
  ) {
    return null;
  }
  const cached = unitMercatorCache.get(drawPoints);
  if (cached && cached.crs === crs && cached.len === drawPoints.length) {
    return cached;
  }
  const n = drawPoints.length;
  const uv = new Float64Array(n * 2);
  const proj = crs.projection;
  const trans = crs.transformation;
  for (let i = 0; i < n; i++) {
    const dp = drawPoints[i];
    const pt = trans.transform(proj.project(L.latLng(dp.lat, dp.lon)), 1);
    uv[i * 2] = pt.x;
    uv[i * 2 + 1] = pt.y;
  }
  const entry = { crs, len: n, uv };
  unitMercatorCache.set(drawPoints, entry);
  return entry;
}

/**
 * Attach a precomputed scale-1 coordinate slice `[from .. to]` onto a
 * newly constructed `L.Polyline` so its first `_project()` skips trig.
 */
export function attachPolylineUnitMercator(poly, precomputed, from, to) {
  if (!poly || !precomputed || !poly._latlngs) return;
  const uv = precomputed.uv;
  const start = from * 2;
  const end = (to + 1) * 2;
  if (start < 0 || end > uv.length || start >= end) return;
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  for (let i = start; i < end; i += 2) {
    const u = uv[i];
    const v = uv[i + 1];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  poly._unitCache = {
    crs: precomputed.crs,
    latlngs: poly._latlngs,
    rings: [uv.subarray(start, end)],
    minU,
    minV,
    maxU,
    maxV,
  };
}

let leafletPatched = false;

/**
 * Leaflet-wide changes. None alters a map at rest, and only the last touches
 * maps without this handler (it corrects Leaflet's own zoom animation too):
 *  - markers and tile levels skip their whole-pixel rounding, which would
 *    otherwise shake them against the exact vector canvas mid-zoom (a marker's
 *    latLngToLayerPoint is only exact mid-zoom, so it is still whole at rest;
 *    a tile level's translate only picks up a fraction when it is stretched
 *    between zoom levels, where the tiles are resampled anyway);
 *  - vector paths and circles project to exact points (see the canvas note),
 *    and polylines/polygons keep their scale-1 projected coordinates and only
 *    build their screen points when they are on screen;
 *  - the vector canvas is stretched from the corner it was actually drawn
 *    at, keeps its pixel buffer when its size hasn't changed, and redraws
 *    mid-zoom once the stretch reaches MID_ZOOM_REDRAW_DELTA.
 */
function patchLeaflet() {
  if (leafletPatched || !L.GridLayer) return;
  leafletPatched = true;
  const polyProto = /** @type {*} */ (L.Polyline.prototype);
  const origPolylineProject = polyProto._project;
  const origSetLatLngs = polyProto._setLatLngs;
  const origAddLatLng = polyProto.addLatLng;
  const origPolyClip = polyProto._clipPoints;
  const origPolygonClip = /** @type {*} */ (L.Polygon?.prototype)?._clipPoints;

  L.Polyline.include({
    _setLatLngs(latlngs) {
      this._unitCache = null;
      return origSetLatLngs.call(this, latlngs);
    },
    addLatLng(latlng, latlngs) {
      this._unitCache = null;
      return origAddLatLng.call(this, latlng, latlngs);
    },
    _project() {
      const map = this._map;
      const crs = map?.options?.crs;
      const zoom = typeof map?.getZoom === 'function' ? map.getZoom() : NaN;
      const scale =
        crs?.projection && crs?.transformation && Number.isFinite(zoom)
          ? crs.scale(zoom)
          : 0;
      if (!(scale > 0)) {
        return withExactLayerPoints(map, () => origPolylineProject.call(this));
      }
      let cache = this._unitCache;
      if (!cache || cache.crs !== crs || cache.latlngs !== this._latlngs) {
        cache = buildUnitRings(crs, this._latlngs);
        this._unitCache = cache;
      }
      if (!cache.rings.length || !this._bounds?.isValid?.()) {
        this._rings = [];
        this._rawPxBounds = new L.Bounds();
        this._pxBounds = undefined;
        return;
      }
      const origin = map.getPixelOrigin();
      const ox = origin.x;
      const oy = origin.y;
      const exact =
        smoothMaps.has(map) || Object.hasOwn(map, 'latLngToLayerPoint');
      const minX = exact
        ? scale * cache.minU - ox
        : Math.round(scale * cache.minU) - ox;
      const maxX = exact
        ? scale * cache.maxU - ox
        : Math.round(scale * cache.maxU) - ox;
      const minY = exact
        ? scale * cache.minV - oy
        : Math.round(scale * cache.minV) - oy;
      const maxY = exact
        ? scale * cache.maxV - oy
        : Math.round(scale * cache.maxV) - oy;
      this._rawPxBounds = new L.Bounds(
        new L.Point(minX, minY),
        new L.Point(maxX, maxY),
      );
      this._updateBounds();
      this._projParams = { scale, ox, oy, exact };
      this._rings = null;
    },
    _materializeRings() {
      if (this._rings !== null || !this._unitCache || !this._projParams) return;
      const { scale, ox, oy, exact } = this._projParams;
      const unitRings = this._unitCache.rings;
      const out = new Array(unitRings.length);
      for (let r = 0; r < unitRings.length; r++) {
        const uv = unitRings[r];
        const len = uv.length >> 1;
        const ring = new Array(len);
        if (exact) {
          for (let i = 0; i < len; i++) {
            ring[i] = new L.Point(
              scale * uv[i * 2] - ox,
              scale * uv[i * 2 + 1] - oy,
            );
          }
        } else {
          for (let i = 0; i < len; i++) {
            ring[i] = new L.Point(
              Math.round(scale * uv[i * 2]) - ox,
              Math.round(scale * uv[i * 2 + 1]) - oy,
            );
          }
        }
        out[r] = ring;
      }
      this._rings = out;
    },
    _clipPoints() {
      const bounds = this._renderer?._bounds;
      if (!this._pxBounds || !bounds || !this._pxBounds.intersects(bounds)) {
        this._parts = [];
        return;
      }
      if (this._rings === null) this._materializeRings();
      return origPolyClip.call(this);
    },
  });

  if (L.Polygon && origPolygonClip) {
    L.Polygon.include({
      _clipPoints() {
        let bounds = this._renderer?._bounds;
        if (bounds) {
          const w = this.options.weight || 0;
          if (w) {
            const p = new L.Point(w, w);
            bounds = new L.Bounds(bounds.min.subtract(p), bounds.max.add(p));
          }
        }
        if (!this._pxBounds || !bounds || !this._pxBounds.intersects(bounds)) {
          this._parts = [];
          return;
        }
        if (this._rings === null) this._materializeRings();
        return origPolygonClip.call(this);
      },
    });
  }

  for (const Layer of [L.CircleMarker, L.Circle]) {
    // Leaflet internals: not in its type declarations.
    const project = /** @type {*} */ (Layer.prototype)._project;
    Layer.include({
      _project() {
        return withExactLayerPoints(this._map, () => project.call(this));
      },
    });
  }
  L.Marker.include({
    update() {
      if (this._icon && this._map) {
        this._setPos(this._map.latLngToLayerPoint(this._latlng));
      }
      return this;
    },
  });
  L.GridLayer.include({
    _setZoomTransform(level, center, zoom) {
      const scale = this._map.getZoomScale(zoom, level.zoom);
      const translate = level.origin
        .multiplyBy(scale)
        .subtract(this._map._getNewPixelOrigin(center, zoom));
      L.DomUtil.setTransform(level.el, translate, scale);
    },
  });
  const rendererProto = /** @type {*} */ (L.Renderer.prototype);
  const rendererUpdate = rendererProto._update;
  const rendererOnZoomEnd = rendererProto._onZoomEnd;
  const rendererReset = rendererProto._reset;
  L.Renderer.include({
    _onZoomEnd() {
      rendererOnZoomEnd.call(this);
      if (this._map) {
        const origin = this._map.getPixelOrigin();
        this._projectedZoom = this._map.getZoom();
        this._projectedOriginX = origin.x;
        this._projectedOriginY = origin.y;
      }
    },
    _reset() {
      this._inReset = true;
      try {
        rendererReset.call(this);
      } finally {
        this._inReset = false;
      }
      if (this._map) {
        const origin = this._map.getPixelOrigin();
        this._projectedZoom = this._map.getZoom();
        this._projectedOriginX = origin.x;
        this._projectedOriginY = origin.y;
      }
    },
    _update() {
      rendererUpdate.call(this);
      const map = this._map;
      const origin = map.getPixelOrigin();
      // World pixel (at this._zoom) of the canvas's top-left corner.
      this._drawnTopLeft = this._bounds.min.add(origin);
      // Leaflet only re-projects vector layers on zoomend/viewreset. If a
      // flyTo() animation is interrupted mid-flight (e.g. by a drag, panTo, or
      // scrub auto-pan calling _stop()), zoomend never fires even though
      // flyTo()'s _move() frames already changed map._zoom and _pixelOrigin —
      // so the next moveend redraws the canvas with stale layer coordinates,
      // shifting the entire track off the streets until a zoom or track switch.
      // Re-project whenever zoom or pixelOrigin drifted since the last pass.
      if (!this._postponeUpdatePaths && !this._inReset) {
        const zoom = map.getZoom();
        if (
          this._projectedZoom !== zoom ||
          this._projectedOriginX !== origin.x ||
          this._projectedOriginY !== origin.y
        ) {
          this._onZoomEnd();
        }
      }
    },
    _updateTransform(center, zoom) {
      const scale = this._map.getZoomScale(zoom, this._zoom);
      const offset = this._drawnTopLeft
        .multiplyBy(scale)
        .subtract(this._map._getNewPixelOrigin(center, zoom));
      L.DomUtil.setTransform(this._container, offset, scale);
    },
  });
  if (L.Canvas) {
    L.Canvas.include({
      _update() {
        if (this._map._animatingZoom && this._bounds) return;
        /** @type {*} */ (L.Renderer.prototype)._update.call(this);
        const b = this._bounds;
        const container = this._container;
        const size = b.getSize();
        const m = L.Browser.retina ? 2 : 1;
        const w = m * size.x;
        const h = m * size.y;
        L.DomUtil.setPosition(container, b.min);
        if (typeof this._ctx?.setTransform === 'function') {
          if (container.width !== w || container.height !== h) {
            container.width = w;
            container.height = h;
            container.style.width = `${size.x}px`;
            container.style.height = `${size.y}px`;
          }
          this._ctx.setTransform(m, 0, 0, m, -m * b.min.x, -m * b.min.y);
        } else {
          container.width = w;
          container.height = h;
          container.style.width = `${size.x}px`;
          container.style.height = `${size.y}px`;
          if (L.Browser.retina && this._ctx?.scale) this._ctx.scale(2, 2);
          if (this._ctx?.translate) this._ctx.translate(-b.min.x, -b.min.y);
        }
        this.fire('update');
      },
      _onZoom() {
        const map = this._map;
        const zoom = map.getZoom();
        if (
          smoothMaps.has(map) &&
          !map._animatingZoom &&
          this._bounds &&
          Math.abs(zoom - this._zoom) >= MID_ZOOM_REDRAW_DELTA
        ) {
          const now = performance.now();
          const minGap = Math.max(
            MID_ZOOM_MIN_MS,
            (this._lastMidZoomMs || 0) * 4,
          );
          if (now - (this._lastMidZoomAt || 0) >= minGap) {
            if (this._redrawRequest) {
              L.Util.cancelAnimFrame(this._redrawRequest);
              this._redrawRequest = null;
            }
            this._onZoomEnd();
            this._update();
            const done = performance.now();
            this._lastMidZoomAt = done;
            this._lastMidZoomMs = done - now;
            return;
          }
        }
        this._updateTransform(map.getCenter(), zoom);
      },
    });
  }
}

export function enableSmoothWheelZoom(map) {
  if (smoothMaps.has(map)) return;
  patchLeaflet();
  smoothMaps.add(map);
  const container = map.getContainer();
  let targetZoom = null; // null when no zoom is gliding
  let anchor = null; // container point under the cursor…
  let anchorLatLng = null; // …and the map position pinned to it
  let lastTime = 0;
  let frame = null;
  let busyZoom = NaN; // the last zoom on the way that was not settling

  // Move to `zoom` with anchorLatLng exactly under `anchor`. Solving from the
  // pinned lat/lng each frame (rather than nudging the previous centre) keeps
  // errors from piling up.
  function glideTo(zoom) {
    if (
      Math.abs(targetZoom - zoom) < SETTLING_DELTA &&
      Math.abs(zoom - busyZoom) < SETTLING_MAX
    ) {
      settlingMaps.add(map);
    } else {
      settlingMaps.delete(map);
      busyZoom = zoom;
    }
    const halfSize = map.getSize().divideBy(2);
    const centerPx = map
      .project(anchorLatLng, zoom)
      .subtract(anchor.subtract(halfSize));
    // Offset the pane by the fraction that makes the pixel origin _move
    // computes come out whole, so its rounding shifts nothing. (Which whole
    // pixel the pane sits near doesn't matter: the origin moves with it.)
    const base = L.DomUtil.getPosition(map._mapPane).round();
    const rawOrigin = centerPx.subtract(halfSize).add(base);
    L.DomUtil.setPosition(
      map._mapPane,
      base.add(rawOrigin.round().subtract(rawOrigin)),
    );
    // Tagged like Leaflet's own flyTo frames: tile layers only load a new
    // level when the zoom crosses one, rather than re-laying out every frame.
    map._move(map.unproject(centerPx, zoom), zoom, { flyTo: true });
  }

  // Put the pane back on whole pixels, keeping the pixel origin (and so every
  // layer position) as it is: the picture moves by under half a pixel. Keeps
  // whatever view the map has, so an interrupting pan isn't undone.
  function snapToPixels() {
    const panePos = L.DomUtil.getPosition(map._mapPane).round();
    L.DomUtil.setPosition(map._mapPane, panePos);
    const centerPx = map
      .getPixelOrigin()
      .add(map.getSize().divideBy(2))
      .subtract(panePos);
    map._move(map.unproject(centerPx));
    // _move only fires 'zoom' when the zoom changed; the snap keeps the zoom,
    // so fire it ourselves or tiles and markers stay on the fractional spot.
    map.fire('zoom');
  }

  function start() {
    map._stop(); // cancel any flyTo or pan animation
    targetZoom = map.getZoom();
    zoomingMaps.add(map);
    container.classList.add(ZOOMING_CLASS);
    // Exact for the length of the zoom, so markers, tooltips and overlays
    // glide too.
    map.latLngToLayerPoint = exactLatLngToLayerPoint;
    anchor = null;
    map._moveStart(true, false);
    lastTime = performance.now() - FRAME_MS;
    frame = requestAnimationFrame(step);
  }

  function finish() {
    if (targetZoom === null) return;
    cancelAnimationFrame(frame);
    frame = null;
    targetZoom = null;
    zoomingMaps.delete(map);
    container.classList.remove(ZOOMING_CLASS);
    delete map.latLngToLayerPoint; // back to Leaflet's rounded version
    snapToPixels();
    map._moveEnd(true);
    settlingMaps.delete(map);
  }

  function step(now) {
    const zoom = map.getZoom();
    const diff = targetZoom - zoom;
    if (Math.abs(diff) < SETTLE_EPSILON) {
      glideTo(targetZoom);
      finish();
      return;
    }
    const dt = clamp(now - lastTime, 0, 4 * FRAME_MS);
    lastTime = now;
    const ease = 1 - (1 - EASE) ** (dt / FRAME_MS);
    glideTo(zoom + diff * ease);
    frame = requestAnimationFrame(step);
  }

  function isInsideScrollablePopup(target) {
    let el = /** @type {HTMLElement|null} */ (
      target && typeof target.closest === 'function' ? target : null
    );
    const popup = el?.closest?.('.leaflet-popup');
    if (!popup) return false;
    const getStyle = el.ownerDocument?.defaultView?.getComputedStyle;
    while (el && el !== popup.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1) {
        if (el.tagName === 'TEXTAREA') return true;
        const overflowY = getStyle ? getStyle(el).overflowY : '';
        if (
          overflowY === 'auto' ||
          overflowY === 'scroll' ||
          overflowY === 'overlay'
        ) {
          return true;
        }
      }
      el = el.parentElement;
    }
    return false;
  }

  function onWheel(e) {
    if (isInsideScrollablePopup(e.target)) return;
    e.preventDefault();
    // Leave the map alone while Leaflet animates a zoom or the user drags it.
    if (map._animatingZoom || map.dragging?.moving()) return;
    const delta = -wheelPixels(e, map);
    if (!delta) return;
    if (targetZoom === null) start();

    // Re-pin only when the cursor has really moved, so a steady scroll keeps
    // one fixed point rather than re-reading it every event.
    const point = map.mouseEventToContainerPoint(e);
    if (!anchor || point.distanceTo(anchor) > 1) {
      anchor = point;
      anchorLatLng = map.containerPointToLatLng(anchor);
    }
    const rate = e.ctrlKey ? PINCH_RATE : WHEEL_RATE;
    targetZoom = clamp(
      targetZoom + clamp(delta * rate, -MAX_STEP, MAX_STEP),
      map.getMinZoom(),
      map.getMaxZoom(),
    );
  }

  for (const name of INTERRUPTING_METHODS) {
    const leafletMethod = map[name];
    map[name] = function (...args) {
      finish();
      return leafletMethod.apply(this, args);
    };
  }

  // Pointers down on the map (see isUserMovingMap). Released anywhere: a
  // finger can slide off the map before it lifts.
  const pressed = new Set();
  pressedMaps.set(map, pressed);
  // Pressing ends a gliding zoom — in the capture phase, so it has settled
  // before Leaflet's drag handler records where the map starts from.
  function onPointerDown(e) {
    pressed.add(e.pointerId);
    finish();
  }
  function onPointerUp(e) {
    pressed.delete(e.pointerId);
  }
  function clearPressed() {
    pressed.clear();
  }

  const capture = { capture: true };
  const doc = container.ownerDocument;
  const win = doc?.defaultView;
  container.addEventListener('wheel', onWheel, { passive: false });
  container.addEventListener('pointerdown', onPointerDown, capture);
  container.addEventListener('contextmenu', clearPressed, capture);
  doc.addEventListener('pointerup', onPointerUp, capture);
  doc.addEventListener('pointercancel', onPointerUp, capture);
  win?.addEventListener('blur', clearPressed);
  map.on('unload', () => {
    finish();
    container.removeEventListener('wheel', onWheel);
    container.removeEventListener('pointerdown', onPointerDown, capture);
    container.removeEventListener('contextmenu', clearPressed, capture);
    doc.removeEventListener('pointerup', onPointerUp, capture);
    doc.removeEventListener('pointercancel', onPointerUp, capture);
    win?.removeEventListener('blur', clearPressed);
    for (const name of INTERRUPTING_METHODS) delete map[name];
    smoothMaps.delete(map);
    pressedMaps.delete(map);
  });
}
