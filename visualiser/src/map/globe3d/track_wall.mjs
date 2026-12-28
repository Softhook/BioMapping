/**
 * BioMapping 2.0 — 3D Globe track wall & ground path renderer
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * Collaborator owned by GSRGlobeBase (./globe3d_base.mjs): caches the
 * 30-bucket Cesium colour LUT, thins high-density walks down to
 * WALL_MAX_SEGMENTS without losing turns/peaks/gaps, and builds the batched
 * Cesium.WallGeometry primitive (plus optional clamped ground path and
 * per-segment replay reveal records).
 */

import { ResponseDynamics } from '../../signal/response_dynamics.mjs';
import { ColorSpreads } from '../color_spreads.mjs';
import { MapColors } from '../map_colors.mjs';

/**
 * Metrics whose values are an arousal magnitude and so make sense as a wall
 * height. Anything outside this set (raw GSR aside) colours the wall but can't
 * drive its extrusion — the embedded host keeps height on a fixed arousal
 * series (heightMetric) while colour follows whatever the 2D view is showing.
 *
 * EDASymp (0.045–0.25 Hz spectral band power) is a positive continuous arousal
 * magnitude, so it belongs here too: without it the wall falls back to the
 * spiky phasic series, and a smooth EDASymp colour gradient gets a jagged
 * phasic-scr silhouette that looks nothing like the 2D graph. Its µS² values
 * are ~100× smaller than the µS-scale series, so the extrusion is subtle at
 * the default scale — raise the extrusion slider to exaggerate it.
 */
export const HEIGHT_CAPABLE_METRICS = new Set([
  'gsr',
  'phasic',
  'tonic',
  'arousalIndex',
  'triIndex',
  'peakDensity',
  'phasicAUC',
  'edasymp',
]);

// The arousal wall is thinned to at most this many segments before it is built
// (see GlobeTrackWall.decimate): a walk can carry >10k display points and at
// the zoom that frames the whole track they are tens of points per pixel.
// Override per instance with options.wallMaxSegments (Infinity disables thinning).
export const WALL_MAX_SEGMENTS = 2500;

// The colour bucket of a stretch with no reading (MapColors.NO_READING).
const GAP = -2;

export class GlobeTrackWall {
  constructor(globe) {
    this.globe = globe;
    this._cesiumColorLut = null;
    this._cesiumColorLutKey = null;
  }

  /**
   * A Cesium.Color[] mirror of MapColors.getColorLut(metric, min, max) — the
   * same 30 bucket-midpoint colours the 2D map uses, parsed to Cesium.Color
   * once and cached by (metric, range, gradient) so a wall rebuild parses ≤ 30 CSS
   * strings instead of one per segment.
   */
  getCesiumColorLut(metric, minVal, maxVal, gradient) {
    const key = `${metric}|${minVal.toFixed(4)}|${maxVal.toFixed(4)}|${gradient}`;
    if (this._cesiumColorLutKey === key && this._cesiumColorLut)
      return this._cesiumColorLut;
    const hexLut = MapColors.getColorLut(metric, minVal, maxVal, gradient);
    this._cesiumColorLut = hexLut.map((hex) =>
      Cesium.Color.fromCssColorString(hex).withAlpha(0.85),
    );
    this._cesiumColorLutKey = key;
    return this._cesiumColorLut;
  }

  /**
   * Thin `drawPoints` for the wall build only (`currentDrawPoints` stays
   * full-resolution and still drives hover / camera / scrub). Always keeps the
   * endpoints, both points either side of a >15 s time gap, and RF-peak points;
   * between those it keeps a point when the path turns (~>4°), the colour bucket
   * changes, or the extruded height moves >1.5 m — and forces a keep at least
   * every `maxStride` points and every 10 s so a long straight flat run can't
   * blow the budget or fake a time gap. Returns a subset of the SAME point
   * objects. No-op below the budget.
   */
  decimate(drawPoints, colorSeries, heightAt, bucketOf, minVal) {
    const n = drawPoints.length;
    const budget = this.globe.wallMaxSegments || WALL_MAX_SEGMENTS;
    if (!(n > budget + 1)) return drawPoints;

    const maxStride = Math.max(2, Math.ceil((n - 1) / budget));
    const out = [drawPoints[0]];
    let kept = 0;
    let keptBucket = bucketOf(colorSeries[drawPoints[0].origIdx] ?? minVal);
    let keptH = heightAt(drawPoints[0].origIdx);

    for (let i = 1; i < n - 1; i++) {
      const p = drawPoints[i];
      const stride = i - kept;
      const gapBefore = p.time - drawPoints[i - 1].time > 15.0;
      const gapAfter = drawPoints[i + 1].time - p.time > 15.0;

      let keep =
        p.isRfPeak ||
        gapBefore ||
        gapAfter ||
        stride >= maxStride ||
        p.time - drawPoints[kept].time > 10.0;

      if (!keep && stride >= 2) {
        const b = bucketOf(colorSeries[p.origIdx] ?? minVal);
        const h = heightAt(p.origIdx);
        if (b !== keptBucket || Math.abs(h - keptH) > 1.5) {
          keep = true;
        } else {
          const a = drawPoints[kept];
          const c = drawPoints[i + 1];
          const x1 = p.lon - a.lon,
            y1 = p.lat - a.lat;
          const x2 = c.lon - p.lon,
            y2 = c.lat - p.lat;
          if (Math.abs(Math.atan2(x1 * y2 - y1 * x2, x1 * x2 + y1 * y2)) > 0.07)
            keep = true; // ~4°
        }
      }

      if (keep) {
        out.push(p);
        kept = i;
        keptBucket = bucketOf(colorSeries[p.origIdx] ?? minVal);
        keptH = heightAt(p.origIdx);
      }
    }
    out.push(drawPoints[n - 1]);
    return out;
  }

  /**
   * Build the extruded arousal wall and the clamped ground polyline.
   *
   * The wall is one batched GPU Primitive. Cost is dominated by Cesium's
   * geometry pipeline (WallGeometry.createGeometry + combineGeometry), so
   * three things keep it small:
   *   1. the display points are thinned to WALL_MAX_SEGMENTS, keeping every
   *      point that changes the wall's shape / height / colour (a walk has
   *      >10k points; at the zoom that frames the whole track that's tens of
   *      points per pixel);
   *   2. consecutive segments in the same 30-bucket colour band merge into one
   *      multi-vertex WallGeometry (a smooth track → tens of instances);
   *   3. the geometry is flat/unlit (POSITION-only vertex format — no normals),
   *      matching the appearance, so createGeometry skips normal computation.
   * Colour comes from a bounded Cesium.Color LUT; positions are one
   * fromDegreesArray call.
   *
   * During the replay tour (`globe._replay` set, see globe3d/replay_tour.mjs)
   * the merge in (2) is skipped: every segment is its own instance, built
   * hidden, and recorded in `globe._replaySegs` (time span, endpoints, heights,
   * colour) so the tour can switch each one on as the replay clock passes it.
   * The ground path is left out — only the walked-so-far wall is shown.
   */
  render(analyzer, drawPoints) {
    const globe = this.globe;
    if (drawPoints.length < 2) return;
    const replay = Boolean(globe._replay);
    if (replay) globe._replaySegs = [];

    const metric = globe.activeColoringMetric;
    // Colour follows the (possibly host-driven) metric; height follows a fixed
    // arousal-magnitude series so a non-magnitude colour metric still extrudes.
    const discrete = MapColors.isDiscreteMetric(metric);
    const rawSeries = globe._getMetricSeries(analyzer, metric);
    const heightMetric = globe._heightMetric();
    const heightSeries =
      heightMetric === metric
        ? rawSeries
        : globe._getMetricSeries(analyzer, heightMetric);

    const heightAt = (idx) =>
      globe.baseHeight +
      Math.max(0, heightSeries[idx] ?? 0) * globe.extrusionScale;

    // The series the wall colour buckets read, the per-bucket colour lookup, and
    // the bucketing function. For categorical/binary OSM metrics (`roadClass`,
    // `inPark`) `colorSeries` is a dense array of category indices (missing → 0,
    // the grey "no data" bucket) so the merge/decimation machinery below works
    // unchanged; `bucketOf` is the identity and `colorOf` resolves the category
    // colour. For continuous metrics these are the raw numeric series, the 30-
    // bucket LUT, and the standard min/max bucketing — normalised against the
    // host's 2D legend range when the host supplies one.
    let colorSeries;
    let colorOf;
    let bucketOf;
    let minVal = 0;

    if (discrete) {
      if (metric === 'responseDynamics') {
        const bandColors = ResponseDynamics.BANDS.map((b) => b.color);
        const colors = [
          Cesium.Color.TRANSPARENT,
          ...bandColors.map((c) =>
            Cesium.Color.fromCssColorString(c).withAlpha(0.85),
          ),
        ];
        const indexOf = (v) => ResponseDynamics.getBucketIndex(v);
        colorSeries = new Array(rawSeries.length);
        for (let i = 0; i < rawSeries.length; i++)
          colorSeries[i] = indexOf(rawSeries[i]);
        colorOf = (k) => colors[k] || colors[0];
        bucketOf = (v) => (v == null ? 0 : v);
      } else {
        const NO_DATA = 0;
        const catIndex = new Map();
        const colors = [
          Cesium.Color.fromCssColorString('#666666').withAlpha(0.85),
        ];
        const indexOf = (v) => {
          if (v === null || v === undefined || v === '') return NO_DATA;
          let i = catIndex.get(v);
          if (i === undefined) {
            i = catIndex.size + 1; // 0 is reserved for "no data"
            catIndex.set(v, i);
            const cssColor = MapColors.getColorForMetric(metric, v, 0, 1);
            colors[i] =
              Cesium.Color.fromCssColorString(cssColor).withAlpha(0.85);
          }
          return i;
        };
        colorSeries = new Array(rawSeries.length);
        for (let i = 0; i < rawSeries.length; i++)
          colorSeries[i] = indexOf(rawSeries[i]);
        colorOf = (k) => colors[k] || colors[0];
        bucketOf = (v) => (v == null ? NO_DATA : v);
      }
    } else {
      // Colour normalisation range: the host's legend range when it owns it
      // (2D view is the source of truth), otherwise computed over drawn points.
      minVal = Infinity;
      let maxVal = -Infinity;

      if (globe.externalColorRange) {
        minVal = globe.externalColorRange.min;
        maxVal = globe.externalColorRange.max;
      } else {
        for (let i = 0; i < drawPoints.length; i++) {
          const idx = drawPoints[i].origIdx;
          const v = rawSeries[idx];
          if (!MapColors.isNoDataValue(metric, v)) {
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
          }
        }
      }

      if (!isFinite(minVal) || !isFinite(maxVal) || minVal === maxVal) {
        minVal = 0;
        maxVal = 1;
      }

      const NB = 30; // colour-bucket count — matches MapColors.getColorLut()
      const range = maxVal - minVal;
      const { scale, gradient } = globe.externalColorRange ?? {};
      const ratioOf = ColorSpreads.ratioOf(scale, minVal, maxVal);
      const colorLut = this.getCesiumColorLut(metric, minVal, maxVal, gradient);
      bucketOf = (v) =>
        range > 1e-9
          ? Math.max(0, Math.min(NB - 1, Math.floor(ratioOf(v) * NB)))
          : NB >> 1;
      colorOf = (k) => colorLut[k] || colorLut[0];
      colorSeries = rawSeries;
    }

    // Gaps are NaN from here on, and get a colour of their own.
    if (MapColors.marksNoReading(metric)) {
      const readingBucketOf = bucketOf;
      const readingColorOf = colorOf;
      let grey;
      colorSeries = colorSeries.map((v, i) =>
        MapColors.isNoDataValue(metric, rawSeries[i]) ? NaN : v,
      );
      bucketOf = (v) => (Number.isNaN(v) ? GAP : readingBucketOf(v));
      colorOf = (k) => {
        if (k !== GAP) return readingColorOf(k);
        grey ??= Cesium.Color.fromCssColorString(
          MapColors.NO_READING,
        ).withAlpha(0.85);
        return grey;
      };
    }

    // Thin the path for the wall only (currentDrawPoints stays full-resolution
    // for hover / camera / scrub). Keeps corners, colour-bucket changes and
    // >1.5 m height steps; drops straight, flat, same-colour runs.
    const wallPts = this.decimate(
      drawPoints,
      colorSeries,
      heightAt,
      bucketOf,
      minVal,
    );

    // One fromDegreesArray for the whole thinned path — positions[i] ↔ wallPts[i].
    const flat = new Array(wallPts.length * 2);
    for (let i = 0; i < wallPts.length; i++) {
      flat[i * 2] = wallPts[i].lon;
      flat[i * 2 + 1] = wallPts[i].lat;
    }
    const positions = Cesium.Cartesian3.fromDegreesArray(flat);

    const wallInstances = [];
    const wantGround = globe.showGroundPath && !replay;
    const groundPositions = wantGround ? [] : null;

    // Current merge run: same colour bucket, contiguous in time.
    let runPos = null; // Cartesian3[]
    let runMax = null; // number[] (max wall heights, per vertex)
    let runBucket = -1;
    let runSeg = null; // replay only: the single segment this run holds
    let instanceSeq = 0;

    const flushRun = () => {
      if (!runPos || runPos.length < 2) {
        runPos = runMax = null;
        return;
      }
      if (metric === 'responseDynamics' && runBucket === 0) {
        runPos = runMax = null;
        return;
      }
      const id = `biomap-wall-${instanceSeq++}`;
      const attributes = {
        color: Cesium.ColorGeometryInstanceAttribute.fromColor(
          colorOf(runBucket),
        ),
      };
      if (replay)
        attributes.show = new Cesium.ShowGeometryInstanceAttribute(false);
      try {
        wallInstances.push(
          new Cesium.GeometryInstance({
            geometry: new Cesium.WallGeometry({
              positions: runPos,
              minimumHeights: new Array(runPos.length).fill(0.0),
              maximumHeights: runMax,
              // POSITION-only: the appearance is flat/unlit, so normals would be
              // computed and uploaded for nothing.
              vertexFormat:
                Cesium.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
            }),
            attributes,
            id,
          }),
        );
        if (replay && runSeg)
          globe._replaySegs.push({ ...runSeg, id, color: colorOf(runBucket) });
      } catch (_err) {
        // Skip a degenerate run (coincident points) cleanly.
      }
      runPos = runMax = null;
    };

    for (let i = 0; i < wallPts.length - 1; i++) {
      const p1 = wallPts[i];
      const p2 = wallPts[i + 1];

      // Time gap (paused / lost fix > 15 s) breaks both the wall run and the
      // ground line.
      if (Math.abs(p2.time - p1.time) > 15.0) {
        flushRun();
        continue;
      }

      const v1 = colorSeries[p1.origIdx] ?? minVal;
      const v2 = colorSeries[p2.origIdx] ?? minVal;
      // Discrete metrics carry an integer category index — bucket by the
      // leading point's category (each wall segment already sits within one
      // category because decimate() keeps every category change).
      // A segment into a gap belongs to the gap, one out of it to the reading
      // it leads to, as on the 2D path.
      let bucket;
      if (Number.isNaN(v2)) bucket = GAP;
      else if (Number.isNaN(v1)) bucket = bucketOf(v2);
      else bucket = discrete ? v1 : bucketOf((v1 + v2) / 2);
      const h1 = heightAt(p1.origIdx);
      const h2 = heightAt(p2.origIdx);

      if (groundPositions) {
        groundPositions.push(positions[i]);
        if (i === wallPts.length - 2) groundPositions.push(positions[i + 1]);
      }

      if (!replay && runPos && bucket === runBucket) {
        // extend the current run — positions[i] is already its last vertex
        runPos.push(positions[i + 1]);
        runMax.push(h2);
      } else {
        flushRun();
        runPos = [positions[i], positions[i + 1]];
        runMax = [h1, h2];
        runBucket = bucket;
        if (replay) {
          runSeg = {
            t0: p1.time,
            t1: p2.time,
            a: { lat: p1.lat, lon: p1.lon },
            b: { lat: p2.lat, lon: p2.lon },
            h1,
            h2,
          };
        }
      }
    }
    flushRun();

    if (wallInstances.length > 0) {
      globe.wallPrimitive = new Cesium.Primitive({
        geometryInstances: wallInstances,
        appearance: new Cesium.PerInstanceColorAppearance({
          // Plain colours, unlit (scene lighting is off).
          flat: true,
          closed: false,
          // The ground shows through a little.
          renderState: { blending: Cesium.BlendingState.ALPHA_BLEND },
          // Where two parts overlap, the nearer one hides the other, so their
          // colours never mix. `translucent` turns that off for a replay: wall
          // that has faded must not hide what is behind it. The pieces are then
          // laid over each other in walk order, the newest on top.
          translucent: replay,
        }),
        // Always async: geometry is compiled off the main thread so a slider drag
        // doesn't stall the paint (matches buildings.mjs).
        asynchronous: true,
      });
      globe.viewer.scene.primitives.add(globe.wallPrimitive);
    }

    // Ground outline track
    if (groundPositions && groundPositions.length >= 2) {
      const groundEntity = globe.viewer.entities.add({
        name: 'Biomap Ground Path',
        polyline: {
          positions: groundPositions,
          // Track Width slider (gpsTrackWeight) — the 3D counterpart of the 2D
          // L.polyline weight in _renderPathSegments (map/manager/path.mjs).
          width: globe.trackWidth || 3.0,
          material: new Cesium.PolylineGlowMaterialProperty({
            glowPower: 0.25,
            color: Cesium.Color.WHITE.withAlpha(0.7),
          }),
          clampToGround: true,
        },
      });
      globe.trackEntities.push(groundEntity);
    }
  }
}
