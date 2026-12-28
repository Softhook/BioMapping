/**
 * GSRMapManager — colour-coded path segment rendering (one link of the class
 * chain in map/map.mjs).
 *
 * _renderPathSegments() splits the drawPoints into constant-colour runs (by
 * metric bucket, breaking at GPS gaps) and draws each as an L.polyline;
 * _overlapRadiusMetres() / _refreshPathOnZoom() drive the overlap-aware
 * recolour where the walk retraces itself and the strokes visually merge. The
 * pooling maths it calls lives in ../path_overlap.mjs (PathOverlap).
 */

import { AppState } from '../../core/app_state.mjs';
import { GSR_CONST } from '../../core/constants.mjs';
import { GeoUtils } from '../../gps/geo_utils.mjs';
import { GpsPipeline } from '../../gps/gps_pipeline.mjs';
import { ResponseDelay } from '../../signal/response_delay.mjs';
import { ColorSpreads } from '../color_spreads.mjs';
import { MapColors } from '../map_colors.mjs';
import { PathOverlap } from '../path_overlap.mjs';
import {
  attachPolylineUnitMercator,
  isUserMovingMap,
  precomputeUnitMercator,
} from '../smooth_wheel_zoom.mjs';
import { GSRMapRfFluid } from './rf_fluid.mjs';

/**
 * GSRMapManager: the whole class chain, for calls to methods that later links define.
 * @import { GSRMapManager } from '../map.mjs'
 */

// Electrodermal skin metrics that shift by Response delay live in
// MapColors.BODY_METRICS (shared with the 3D globe and 3D exporters).
const BODY_METRICS = MapColors.BODY_METRICS;

// How long after a zoom settles the overlap recolour waits (see
// _schedulePathRefreshOnZoom).
const PATH_REFRESH_DELAY_MS = 250;

// Where each drawPoints array breaks for a physically impossible jump (see
// GpsPipeline.isImpossibleJump): out[i] is 1 when point i must not be joined
// to point i - 1. drawPoints arrays are cached and never changed once built
// (see _getOrBuildDrawPoints), so this is worked out once per array rather
// than on every redraw.
const jumpBreaks = new WeakMap();
function jumpBreaksOf(drawPoints) {
  let out = jumpBreaks.get(drawPoints);
  if (out && out.length === drawPoints.length) return out;
  out = new Uint8Array(drawPoints.length);
  for (let i = 1; i < drawPoints.length; i++) {
    const a = drawPoints[i - 1];
    const b = drawPoints[i];
    const distM = GeoUtils.haversineMeters(a.lat, a.lon, b.lat, b.lon);
    if (GpsPipeline.isImpossibleJump(distM, b.time - a.time)) out[i] = 1;
  }
  jumpBreaks.set(drawPoints, out);
  return out;
}

const cachedLatLngs = new WeakMap();
function latLngArrayOf(drawPoints) {
  let out = cachedLatLngs.get(drawPoints);
  if (out && out.length === drawPoints.length) return out;
  const hasLatLng =
    typeof L !== 'undefined' &&
    typeof L.LatLng === 'function' &&
    typeof L.latLng === 'function';
  out = new Array(drawPoints.length);
  for (let i = 0; i < drawPoints.length; i++) {
    const p = drawPoints[i];
    out[i] = hasLatLng ? L.latLng(p.lat, p.lon) : [p.lat, p.lon];
  }
  cachedLatLngs.set(drawPoints, out);
  return out;
}

export class GSRMapPath extends GSRMapRfFluid {
  /**
   * The ground distance (metres) that the rendered track stroke spans at the
   * map's current zoom — i.e. the centre-line gap at which two strokes of
   * `trackWeight` px just touch. This is the "same spot" radius for
   * overlap-aware colour, so it scales with the width slider and the zoom.
   * Capped at GSR_CONST.PATH_OVERLAP.maxRadiusM; returns 0 (⇒ pooling skipped)
   * when the map isn't ready, the path is too short, or the projection maths
   * can't run.
   * @private
   */
  _overlapRadiusMetres(drawPoints, trackWeight) {
    if (!this.map || !Array.isArray(drawPoints) || drawPoints.length < 4)
      return 0;
    const OV = GSR_CONST.PATH_OVERLAP;
    const w = trackWeight > 0 ? trackWeight : 5;
    const factor = OV.widthFactor;
    const mid = drawPoints[drawPoints.length >> 1];
    try {
      const a = L.latLng(mid.lat, mid.lon);
      const ap = this.map.latLngToLayerPoint(a);
      const b = this.map.layerPointToLatLng(L.point(ap.x + 1, ap.y));
      const mPerPx = a.distanceTo(b);
      if (!(mPerPx > 0)) return 0;
      const cap = OV.maxRadiusM;
      return Math.min(w * mPerPx * factor, cap);
    } catch (_e) {
      return 0;
    }
  }

  /**
   * zoomend hook: runs _refreshPathOnZoom once the user has stopped zooming.
   * The check and any redraw block the page for tens of ms (several times
   * that on a phone), so doing it the moment each zoom ends stalls the start
   * of the next pinch or scroll. Instead it waits PATH_REFRESH_DELAY_MS,
   * starts over if another zoom ends first, and waits again while fingers or
   * a zoom are still on the map. Cancelled by _cancelPathRefreshOnZoom
   * (zoomstart). The recolour only touches spots where the walk retraces
   * itself, so landing a moment after the zoom goes unnoticed.
   */
  _schedulePathRefreshOnZoom() {
    this._cancelPathRefreshOnZoom();
    this._pathRefreshTimer = setTimeout(() => {
      this._pathRefreshTimer = null;
      if (this.map && isUserMovingMap(this.map)) {
        this._schedulePathRefreshOnZoom();
      } else {
        this._refreshPathOnZoom();
      }
    }, PATH_REFRESH_DELAY_MS);
  }

  /** */
  _cancelPathRefreshOnZoom() {
    clearTimeout(this._pathRefreshTimer);
    this._pathRefreshTimer = null;
  }

  /**
   * zoomend hook. The overlap-aware path colour keys off the stroke's
   * on-screen width in metres, which changes with zoom — but re-rendering the
   * path on every zoom step visibly jerks. So this only rebuilds when the
   * overlap outcome would actually change: it recomputes the cheap pooled
   * fingerprint (two linear passes, no Leaflet work) at the new zoom and bails
   * unless it differs from the last render's. Also no-ops in collective view,
   * before the first render, when the path provably never retraces itself, and
   * when the zoom level is unchanged. Called via _schedulePathRefreshOnZoom.
   */
  _refreshPathOnZoom() {
    try {
      if (!this.map || typeof AppState.analyzer === 'undefined') return;
      // Only Single view draws one walk's path (Collective and Street draw
      // their own layers).
      if (AppState.viewMode !== 'single') return;
      if (this._pathHasRetrace === false) return;
      if (!this._lastDrawPoints || this._lastDrawPoints.length === 0) return;
      if (this._lastPathIsCategorical) return;
      if (!AppState.analyzer || typeof this._lastPathGetVal !== 'function')
        return;
      if (typeof this.map.getZoom !== 'function') return;
      const z = this.map.getZoom();
      if (z === this._lastPathZoom) return;

      // Would the overlap colouring actually change at this zoom? Only the
      // visual radius moved — the path points and metric are unchanged.
      const radiusM = this._overlapRadiusMetres(
        this._lastDrawPoints,
        this._lastPathTrackWeight,
      );
      const vals =
        this._lastPathVals?.length === this._lastDrawPoints.length
          ? this._lastPathVals
          : undefined;
      let acc = null;
      if (radiusM > 0) {
        acc = PathOverlap.pooledAccessor(
          this._lastDrawPoints,
          this._lastPathGetVal,
          { radiusM, revisitGapS: GSR_CONST.PATH_OVERLAP.revisitGapS, vals },
        );
      }
      const sig = acc ? acc.sig | 0 : 0;
      if (sig === this._lastPathOverlapSig) {
        this._lastPathZoom = z; // accept the new zoom, nothing to redraw
        return;
      }

      this._lastPathZoom = z;
      const params = AppState.activeTrack?.gpsFilterParams;
      // Hand the overlap pooling and cached vals just computed to the
      // re-render, which would otherwise redo them for the same points, metric
      // and radius — the costliest step of the redraw that ends every zoom.
      this._zoomOverlapHandoff = {
        drawPoints: this._lastDrawPoints,
        radiusM,
        acc,
        vals,
        skipLegend: true,
      };
      try {
        /** @type {GSRMapManager} */ (
          /** @type {unknown} */ (this)
        ).refreshPath(AppState.analyzer, params);
      } finally {
        this._zoomOverlapHandoff = null;
      }
    } catch (_e) {
      /* a zoom must never break — worst case the overlap colour lags a step */
    }
  }

  _renderPathSegments(drawPoints, trackWeight, analyzer, track) {
    const metric = this.activeColoringMetric || 'gsr';
    const key = this._getMetricKey(metric);
    // 'roadClass' is categorical, 'inPark' is 0/1 binary, and 'responseDynamics'
    // is discrete event-gated (0 = resting, >0 = speed multiplier).
    const isCategorical = MapColors.isDiscreteMetric(metric);
    const needsUnique = isCategorical;

    // Phasic/Tonic/Peak Density/Phasic AUC/Arousal Index live in per-sample
    // analyzer arrays, not on the (cached) drawPoint objects — see
    // MapColors.SERIES_FIELD. Everything else (raw GSR, OSM and NDVI fields)
    // is read from the walk's own rows: a drawPoint is a copy of its row, and
    // retrieving spatial data writes to the rows after the copies are made.
    const derivedSeriesKey = MapColors.SERIES_FIELD[metric];
    const derivedSeries =
      derivedSeriesKey && analyzer ? analyzer[derivedSeriesKey] : null;
    const isBody = BODY_METRICS.has(metric);
    let getVal = derivedSeries
      ? (p) => (derivedSeries[p.origIdx] ? derivedSeries[p.origIdx].val : null)
      : (p) => (analyzer?.raw?.[p.origIdx] ?? p)[key];
    if (isBody && analyzer?.readingAt) {
      // Body data: the reading this place shows (null where the recording
      // ended before its response could arrive).
      const readingAt = ResponseDelay.readingLookup(analyzer);
      const series = derivedSeries || analyzer.raw;
      // A reading taken with the cuffs off is no reading either: grey, and
      // kept out of the colour scale, so it can't squeeze the real walk into
      // a few colours.
      const connected = analyzer.gsrConnectedMask;
      getVal = (p) => {
        const r = readingAt(p.origIdx);
        if (r < 0 || (connected && !connected[r])) return null;
        return series[r] ? series[r].val : 0;
      };
    } else if (metric === 'hdopQuality') {
      // Lost-fix sentinels (HDOP 99.9 / 100) are no reading: draw them grey
      // and keep them out of overlap averaging and the colour scale.
      getVal = (p) => {
        const v = p[key];
        return MapColors.isNoDataValue(metric, v) ? null : v;
      };
    }

    // Every point's value, looked up once: the passes below all read it.
    // Reuse cached vals when handed off from _refreshPathOnZoom().
    const handoff = this._zoomOverlapHandoff;
    const n = drawPoints.length;
    let vals;
    if (handoff?.drawPoints === drawPoints && handoff.vals?.length === n) {
      vals = handoff.vals;
    } else {
      vals = new Array(n);
      for (let i = 0; i < n; i++) vals[i] = getVal(drawPoints[i]);
    }

    // Overlap-aware colour: where the walk retraces itself AND the two strokes
    // visually merge at this zoom, colour that spot by the mean of the active
    // metric across the overlap rather than last-visit-wins. The "same spot"
    // radius is the stroke's on-screen width in metres, so it tracks both the
    // width slider and the zoom (see _refreshPathOnZoom). Skipped for
    // categorical metrics — averaging category codes is meaningless.
    let pooledVals = vals;
    let hasRetrace = false;
    let overlapSig = 0;
    if (!isCategorical) {
      const OV = GSR_CONST.PATH_OVERLAP;
      const gapS = OV.revisitGapS;
      const maxR = OV.maxRadiusM;
      const radiusM = this._overlapRadiusMetres(drawPoints, trackWeight);
      if (radiusM > 0) {
        const pooledAt =
          handoff?.drawPoints === drawPoints && handoff.radiusM === radiusM
            ? handoff.acc
            : PathOverlap.pooledAccessor(drawPoints, getVal, {
                radiusM,
                revisitGapS: gapS,
                vals,
              });
        if (pooledAt) {
          pooledVals = pooledAt.valuesFor(drawPoints, vals);
          hasRetrace = true;
          overlapSig = pooledAt.sig | 0;
        }
      }
      // If nothing pooled at the current radius, is a retrace even geometrically
      // possible at any zoom? Probe once at the max radius so _refreshPathOnZoom
      // can skip re-rendering this (common) case for free. A radius already at
      // the cap that found nothing has already answered "no".
      if (!hasRetrace) {
        hasRetrace =
          !(radiusM > 0 && radiusM >= maxR) &&
          PathOverlap.retraces(drawPoints, {
            radiusM: maxR,
            revisitGapS: gapS,
          });
      }
    }
    this._pathHasRetrace = hasRetrace;
    this._lastPathOverlapSig = overlapSig;
    this._lastPathTrackWeight = trackWeight;
    this._lastPathGetVal = getVal;
    this._lastPathVals = vals;
    this._lastPathIsCategorical = isCategorical;
    this._lastPathZoom =
      this.map && typeof this.map.getZoom === 'function'
        ? this.map.getZoom()
        : null;

    // The colour scale (and legend) covers every reading of the walk, also
    // those RDP Simplification dropped: the 3D wall shows them all, and
    // simplifying the line must not change its colours.
    const everyPoint = GpsPipeline.withDroppedPositions(drawPoints, analyzer);
    const scaleVals = everyPoint === drawPoints ? vals : everyPoint.map(getVal);

    // ── Single pass for min/max ──
    // Uses the RAW value, not the pooled one, so the colour scale (and legend)
    // stay fixed to the real data range — pooling only recolours the
    // overlapping segments, it never rescales the whole path.
    let minVal = Infinity,
      maxVal = -Infinity;
    const seen = needsUnique ? new Set() : null;

    for (const v of scaleVals) {
      if (v === undefined || v === null) continue;

      if (!isCategorical && !MapColors.isNoDataValue(metric, v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }

      if (needsUnique) seen.add(v);
    }

    if (!isCategorical) {
      if (minVal === Infinity) {
        minVal = 0;
        maxVal = 1;
      }
      if (maxVal === minVal) maxVal = minVal + 1;
    }

    // How the readings share out the colours (null = equal steps, min to max).
    const scale = MapColors.CHOICE_METRICS.has(metric)
      ? ColorSpreads.scaleFor(this.spread, scaleVals)
      : null;

    // Store for legend
    this._legendMinVal = minVal;
    this._legendMaxVal = maxVal;
    this._legendScale = scale;
    this._legendUniqueVals = needsUnique ? seen : null;

    // Pre-compute color LUT for continuous metrics
    const range = maxVal - minVal;
    const COLOR_BUCKETS = 30;
    const colorLut = isCategorical
      ? null
      : MapColors.getColorLut(metric, minVal, maxVal, this.gradient);
    // Colour bucket of the stretch from point i to point i + 1.
    // When a valid segment begins on a boundary point whose own value is
    // missing (null/NaN, joined from a grey no-reading stretch), use the
    // valid endpoint instead of coercing null to 0 or producing NaN.
    const bucketOf = (i) => {
      const a = pooledVals[i];
      const bVal = pooledVals[i + 1];
      const aMissing = a == null || (typeof a === 'number' && Number.isNaN(a));
      const bMissing =
        bVal == null || (typeof bVal === 'number' && Number.isNaN(bVal));
      const mid = aMissing ? bVal : bMissing ? a : (a + bVal) / 2;
      const b = scale
        ? scale.ratio(mid) * COLOR_BUCKETS
        : (mid - minVal) * (COLOR_BUCKETS / range);
      return b < 0 ? 0 : b >= COLOR_BUCKETS ? COLOR_BUCKETS - 1 : b | 0;
    };

    // Segments are runs of drawPoints, as inclusive [start, end] index pairs.
    // Break the polyline only at physically impossible jumps (see
    // jumpBreaksOf). Blanked gaps and adjacent far-apart anchors both reach
    // here as neighbouring points, so this is the one place that stops a
    // straight line being drawn across them. Merely noisy or snap-offset
    // fixes are deliberately kept connected.
    const breaks = jumpBreaksOf(drawPoints);
    const segments = [];
    let segStart = 0;
    for (let i = 1; i < n; i++) {
      if (breaks[i]) {
        segments.push(segStart, i - 1);
        segStart = i;
      }
    }
    if (n > 0) segments.push(segStart, n - 1);

    // Split off stretches with no reading (body metrics where cuffs were off
    // or recording ended before response delay, and non-body derived series
    // such as motionEffort / emFog where sensor readings were dropped or absent);
    // the point where one ends starts the next, so the line stays joined.
    const splitMissing = MapColors.marksNoReading(metric);
    const isMissingVal = (v) =>
      v == null || (typeof v === 'number' && Number.isNaN(v));
    if (splitMissing) {
      const split = [];
      for (let s = 0; s < segments.length; s += 2) {
        const e = segments[s + 1];
        let cur = segments[s];
        for (let i = cur + 1; i <= e; i++) {
          if (isMissingVal(vals[i]) !== isMissingVal(vals[i - 1])) {
            split.push(cur, i - 1);
            cur = i - 1;
          }
        }
        split.push(cur, e);
      }
      segments.length = 0;
      segments.push(...split);
    }

    const allLatLngs = latLngArrayOf(drawPoints);
    const preUv = precomputeUnitMercator(this.map, drawPoints);
    const latlngsOf = (from, to) => allLatLngs.slice(from, to + 1);
    const addPoly = (poly) => {
      this._attachTrackLayer(track, poly, 'path', true);
    };

    for (let s = 0; s < segments.length; s += 2) {
      const segFirst = segments[s];
      const segLast = segments[s + 1];
      if (segLast - segFirst < 1) continue;

      if (splitMissing && isMissingVal(vals[segLast])) {
        const poly = L.polyline(latlngsOf(segFirst, segLast), {
          color: MapColors.NO_READING,
          weight: trackWeight,
          opacity: 0.95,
        });
        attachPolylineUnitMercator(poly, preUv, segFirst, segLast);
        addPoly(poly);
        continue;
      }

      let batchStart = segFirst;

      while (batchStart < segLast) {
        const startVal = pooledVals[batchStart];
        const startBucket = isCategorical ? 0 : bucketOf(batchStart);

        let batchEnd = batchStart + 1;
        while (batchEnd < segLast) {
          if (isCategorical) {
            if (pooledVals[batchEnd] !== startVal) break;
          } else if (bucketOf(batchEnd) !== startBucket) {
            break;
          }
          batchEnd++;
        }

        if (metric === 'responseDynamics' && (!startVal || startVal <= 0)) {
          batchStart = batchEnd;
          continue;
        }

        const color = isCategorical
          ? MapColors.getColorForMetric(metric, startVal, minVal, maxVal)
          : colorLut[bucketOf((batchStart + batchEnd) >> 1)];

        const poly = L.polyline(latlngsOf(batchStart, batchEnd), {
          color,
          weight: trackWeight,
          opacity: 0.95,
        });
        attachPolylineUnitMercator(poly, preUv, batchStart, batchEnd);
        addPoly(poly);

        batchStart = batchEnd;
      }
    }

    // Update legend with current metric and data range
    if (!handoff?.skipLegend) {
      this.updateLegend();
    }
  }
}
