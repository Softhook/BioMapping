/**
 * Multi-track Spatial Aggregation for Collective Map Surface.
 * A pure spatial concern: no GSR analysis logic.
 */

import { GSR_CONST } from '../core/constants.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { MarchingSquares } from '../render/marching_squares.mjs';
import { StatsMath } from '../signal/stats_math.mjs';
import { GSRSpatialClustering } from './spatial_clustering.mjs';
import { SpatialGrid } from './spatial_grid.mjs';

const isTriIndex = (s) => s === 'tri_index' || s === 'triIndex';

/**
 * O(N) running-sum moving average over `{ val }` series entries. Rows that
 * `mask` marks 0 (no real reading) are left out like missing values.
 */
function getSmoothArray(arr, winSize, mask = null) {
  if (!arr || arr.length === 0) return new Float64Array(0);
  const result = new Float64Array(arr.length);
  const half = Math.floor(winSize / 2);
  let sum = 0;
  let count = 0;
  const valAt = (j) => (mask && !mask[j] ? null : arr[j] ? arr[j].val : null);

  for (let j = 0; j < Math.min(arr.length, half); j++) {
    const v = valAt(j);
    if (v !== null && !isNaN(v)) {
      sum += v;
      count++;
    }
  }

  for (let j = 0; j < arr.length; j++) {
    const rightIdx = j + half;
    if (rightIdx < arr.length) {
      const v = valAt(rightIdx);
      if (v !== null && !isNaN(v)) {
        sum += v;
        count++;
      }
    }
    const leftIdx = j - half - 1;
    if (leftIdx >= 0) {
      const v = valAt(leftIdx);
      if (v !== null && !isNaN(v)) {
        sum -= v;
        count--;
      }
    }
    result[j] = count > 0 ? sum / count : 0;
  }
  return result;
}

export class GSRCollectiveManager {
  constructor() {
    this.tracks = []; // { id, name, color, enabled, analyzer, filterParams }
  }

  addTrack(track) {
    // Give a track without a layerGroup field one, so GSRMapManager can
    // always rely on it being present (null = owns nothing).
    if (track && track.layerGroup === undefined) track.layerGroup = null;
    this.tracks.push(track);
  }

  removeTrack(id) {
    this.tracks = this.tracks.filter((t) => t.id !== id);
  }

  getTrack(id) {
    return this.tracks.find((t) => t.id === id);
  }

  getActiveTracks() {
    return this.tracks.filter((t) => t.enabled);
  }

  /**
   * Tight bounding box enclosing all enabled paths (with 10 % padding).
   */
  getBounds() {
    const active = this.getActiveTracks();
    if (active.length === 0) return null;

    let minLat = Infinity,
      maxLat = -Infinity;
    let minLon = Infinity,
      maxLon = -Infinity;
    let hasCoords = false;

    for (const t of active) {
      const data = t.analyzer.raw;
      for (let i = 0; i < data.length; i++) {
        const coords = t.analyzer.getCoordinates(i);
        if (coords) {
          if (coords.lat < minLat) minLat = coords.lat;
          if (coords.lat > maxLat) maxLat = coords.lat;
          if (coords.lon < minLon) minLon = coords.lon;
          if (coords.lon > maxLon) maxLon = coords.lon;
          hasCoords = true;
        }
      }
    }
    if (!hasCoords) return null;

    const latSpan = maxLat - minLat;
    const lonSpan = maxLon - minLon;
    const latPad = latSpan > 0 ? latSpan * 0.1 : 0.001;
    const lonPad = lonSpan > 0 ? lonSpan * 0.1 : 0.001;
    return {
      minLat: minLat - latPad,
      maxLat: maxLat + latPad,
      minLon: minLon - lonPad,
      maxLon: maxLon + lonPad,
    };
  }

  /**
   * Upsamples a 2D value grid (e.g. the coarse gridResolution×gridResolution
   * surface generateContourSurface interpolates) to a higher target
   * resolution, for smoother Marching Squares tracing than the raw grid
   * would allow. Bicubic where a cell's full 4x4 neighbourhood is valid
   * (non-null) data; bilinear (weighted by whichever corners are valid) as a
   * fallback at masked/boundary cells, where a full bicubic neighbourhood
   * isn't available.
   *
   * The `sumWt > 1e-6` threshold below (rather than e.g. requiring majority
   * coverage) matters for the shape of the resulting mask boundary: since
   * bilinear weights vary continuously across a cell, a stricter threshold
   * would cut through that gradient unevenly and produce a visibly ragged
   * boundary at the edge of the valid-data region, rather than a smooth one.
   */
  static upsampleGrid(srcGrid, targetRows, targetCols) {
    const rows = srcGrid.length;
    const cols = srcGrid[0].length;
    const upsampled = Array.from({ length: targetRows }, () =>
      new Array(targetCols).fill(null),
    );

    function cubicInterpolate(p0, p1, p2, p3, t) {
      return (
        0.5 *
        ((-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
          (-p0 + p2) * t +
          2 * p1)
      );
    }

    for (let r = 0; r < targetRows; r++) {
      const srcR = (r / (targetRows - 1)) * (rows - 1);
      const r0 = Math.floor(srcR);
      const dr = srcR - r0;

      for (let c = 0; c < targetCols; c++) {
        const srcC = (c / (targetCols - 1)) * (cols - 1);
        const c0 = Math.floor(srcC);
        const dc = srcC - c0;

        // Check if we can perform bicubic interpolation (4x4 neighbourhood must be fully in-bounds and non-null)
        let useBicubic = false;
        if (r0 - 1 >= 0 && r0 + 2 < rows && c0 - 1 >= 0 && c0 + 2 < cols) {
          useBicubic = true;
          for (let i = -1; i <= 2; i++) {
            for (let j = -1; j <= 2; j++) {
              const val = srcGrid[r0 + i][c0 + j];
              if (val === null || isNaN(val)) {
                useBicubic = false;
                break;
              }
            }
            if (!useBicubic) break;
          }
        }

        if (useBicubic) {
          const row0 = srcGrid[r0 - 1];
          const row1 = srcGrid[r0];
          const row2 = srcGrid[r0 + 1];
          const row3 = srcGrid[r0 + 2];
          const cm1 = c0 - 1;
          const cp1 = c0 + 1;
          const cp2 = c0 + 2;

          upsampled[r][c] = cubicInterpolate(
            cubicInterpolate(row0[cm1], row0[c0], row0[cp1], row0[cp2], dc),
            cubicInterpolate(row1[cm1], row1[c0], row1[cp1], row1[cp2], dc),
            cubicInterpolate(row2[cm1], row2[c0], row2[cp1], row2[cp2], dc),
            cubicInterpolate(row3[cm1], row3[c0], row3[cp1], row3[cp2], dc),
            dr,
          );
        } else {
          // Bilinear fallback for boundary/masked cells
          const r1 = Math.min(rows - 1, r0 + 1);
          const c1 = Math.min(cols - 1, c0 + 1);

          const v00 = srcGrid[r0][c0];
          const v01 = srcGrid[r0][c1];
          const v10 = srcGrid[r1][c0];
          const v11 = srcGrid[r1][c1];

          let sumVal = 0;
          let sumWt = 0;

          const w00 = (1 - dr) * (1 - dc);
          const w01 = (1 - dr) * dc;
          const w10 = dr * (1 - dc);
          const w11 = dr * dc;

          if (v00 !== null && !isNaN(v00)) {
            sumVal += v00 * w00;
            sumWt += w00;
          }
          if (v01 !== null && !isNaN(v01)) {
            sumVal += v01 * w01;
            sumWt += w01;
          }
          if (v10 !== null && !isNaN(v10)) {
            sumVal += v10 * w10;
            sumWt += w10;
          }
          if (v11 !== null && !isNaN(v11)) {
            sumVal += v11 * w11;
            sumWt += w11;
          }

          if (sumWt > 1e-6) {
            upsampled[r][c] = sumVal / sumWt;
          } else {
            upsampled[r][c] = null;
          }
        }
      }
    }
    return upsampled;
  }

  /**
   * Interpolate path values into a grid and extract topographic contour isolines.
   * Uses IDW (Inverse Distance Weighting) for continuous metrics or Gaussian kernel density for peaks.
   */
  generateContourSurface(contourParams) {
    const params = this._resolveContourParams(contourParams);
    const {
      gridResolution,
      isolationRadius,
      contourCount,
      blurIterations,
      upsampledResolution,
    } = params;

    const boundsResult = this._resolveBoundsAndTracks(isolationRadius);
    if (!boundsResult) return [];
    const { bounds, active } = boundsResult;

    const { points, peaks, trackPointRanges, peaksRefAmplitude, peakSigma } =
      this._collectContourPoints(active, params);
    if (points.length === 0) return [];

    const gridCtx = this._buildContourGrid(
      bounds,
      gridResolution,
      points,
      isolationRadius,
    );
    const { rows, cols } = gridCtx;

    const { upsampledCoverageRatioGrid } = this._computeCoverageField(
      params,
      trackPointRanges,
      points,
      gridCtx,
    );

    const filled = this._computeValueGrid(
      params,
      points,
      trackPointRanges,
      peaks,
      peaksRefAmplitude,
      peakSigma,
      gridCtx,
    );
    if (filled.minVal === Infinity || filled.maxVal === -Infinity) return [];

    let { grid, minVal, maxVal } = this._blurContourGrid(
      filled.grid,
      rows,
      cols,
      blurIterations,
    );
    if (minVal === Infinity || maxVal === -Infinity) return [];
    if (Math.abs(maxVal - minVal) < 1e-9) maxVal = minVal + 0.1;

    const { contours, upsampledGrid, sortedVals } = this._extractContours(
      grid,
      rows,
      cols,
      bounds,
      gridResolution,
      upsampledResolution,
      contourCount,
      minVal,
      maxVal,
    );

    return {
      contours,
      grid,
      upsampledGrid,
      minVal,
      maxVal,
      bounds,
      sortedVals,
      upsampledCoverageRatioGrid,
    };
  }

  /**
   * Resolves contourParams against GSR_CONST.COLLECTIVE defaults. Split out of
   * generateContourSurface() as its own step — see that method's manifest
   * comment for why the rest is staged this way.
   */
  _resolveContourParams(contourParams) {
    const p = contourParams || {};
    const C = GSR_CONST.COLLECTIVE;
    // Only a missing key falls back, so 0 / false / '' are kept as given.
    const pick = (key, fallback) => (p[key] !== undefined ? p[key] : fallback);

    return {
      gridResolution: pick('gridResolution', C.gridResolution),
      isolationRadius: pick('isolationRadius', C.isolationRadius),
      topographySource: pick('topographySource', 'phasic'),
      contourCount: pick('contourCount', C.contourCount),
      idwExponent: pick('idwExponent', C.idwExponent),
      coverageWeighting: pick('coverageWeighting', C.coverageWeighting),
      // Defaults to true — the "Standardise arousal range" checkbox ships
      // checked (see index.html), so a caller that omits it gets the same
      // behaviour as the UI.
      useNormalization: pick('normalizeZScore', true),
      blurIterations: pick('blurIterations', C.blurIterations),
      upsampledResolution: pick('upsampledResolution', C.upsampledResolution),
      softening: pick('softening', C.softening),
      temporalSmoothingWindow: pick(
        'temporalSmoothingWindow',
        C.temporalSmoothingWindow,
      ),
      alpha: pick('peakPreservation', C.peakPreservation),
      priorWalkers: pick('priorWalkers', C.priorWalkers),
    };
  }

  /**
   * Resolves the isolationRadius-expanded bounding box and active-track list, or
   * null if either is empty (both original early-return paths returned `[]`).
   */
  _resolveBoundsAndTracks(isolationRadius) {
    let bounds = this.getBounds();
    if (!bounds) return null;

    // Expand bounds by the isolationRadius buffer (with a 20% margin) to ensure that the
    // contour surface interpolator is not chopped off at the grid margins.
    bounds = GeoUtils.expandBounds(bounds, isolationRadius * 1.2);

    const active = this.getActiveTracks();
    if (active.length === 0) return null;

    return { bounds, active };
  }

  /**
   * Downsamples each active track to lat/lon/val sample points (plus a
   * per-track [start,end) range for the coverage field) and its non-excluded
   * peaks, applying temporal smoothing and per-track standardisation per
   * `params`. Also derives the peak reference amplitude/sigma used by the
   * 'peaks' topography source.
   */
  _collectContourPoints(active, params) {
    const { temporalSmoothingWindow, useNormalization, topographySource } =
      params;

    // Adaptive downsampling — target ~20k points for ~30 ms loop
    let totalRawPoints = 0;
    active.forEach((t) => {
      totalRawPoints += t.analyzer.raw.length;
    });
    const globalStride = Math.max(
      1,
      Math.round(totalRawPoints / GSR_CONST.CONTOUR_MAX_POINTS),
    );

    const points = [];
    const peaks = [];
    // [start, end) index ranges into `points` for each track, used below to compute the
    // coverage field per-track (see "Coverage field" block) without re-deriving track
    // boundaries — a track contributed no points is simply omitted.
    const trackPointRanges = [];

    const isPeaks = topographySource === 'peaks';

    // Raw-scale series (GSR signal, Phasic AUC, Peak Density) are standardised
    // per track when "Normalise Tracks" is on, so one participant's baseline
    // range can't dominate the shared surface. phasic/tonic have precomputed
    // *Z series and the arousal/tri indices arrive already standardised, so
    // they don't route through here. Standardisation is linear and so commutes
    // with the moving-average smooth below — we take {mean, std} once here and
    // apply (v - mean) / std at sample time, avoiding a full standardised copy
    // of the series.
    //
    // Each walk's normal level (the mean/std it is measured against) comes
    // from the part of the walk with a GPS position: rows before the first
    // fix or after the last can't be placed on the map, so they don't set the
    // baseline for the rows that can. `range` is that part ({first, last});
    // null means the whole walk has a position (the precomputed series apply).
    // It is a fact about the walk, taken where each reading was recorded, so
    // it doesn't change with the Response delay.
    //
    // Rows the walk's gsrConnectedMask marks 0 (the cuffs off) are not
    // readings: they set no normal level and put no point on the surface,
    // the same rule the environmental statistics follow. Example: a walk
    // that stood 30 min at its start with the cuffs off adds nothing there.
    const perTrackNorm = (raw, range, mask) => {
      if (!useNormalization || !raw || raw.length === 0) return null;
      const r0 = range ? range.first : 0;
      const r1 = range ? range.last + 1 : raw.length;
      const vals = [];
      for (let i = r0; i < r1; i++) if (!mask || mask[i]) vals.push(raw[i].val);
      // No connected row in range: fall back to every row there.
      if (vals.length === 0)
        for (let i = r0; i < r1; i++) vals.push(raw[i].val);
      const s = StatsMath.calculateStats(vals);
      return { mean: s.mean, std: s.std || 1 };
    };
    const gpsRange = (a) => {
      const n = a.raw.length;
      let first = 0;
      while (first < n && !a.getCoordinates(first)) first++;
      let last = n - 1;
      while (last > first && !a.getCoordinates(last)) last--;
      if (first >= n || (first === 0 && last === n - 1)) return null;
      return { first, last };
    };

    for (const t of active) {
      const rawData = t.analyzer.raw;
      const Fs = t.analyzer.sampleRate || 10.0;
      const windowSize = Math.round(Fs * temporalSmoothingWindow);
      const doSmoothing = windowSize > 1;
      const baseFsStep = Math.max(1, Math.round(Fs));
      const step = baseFsStep * globalStride;

      const trackStartIdx = points.length;
      const range = gpsRange(t.analyzer);
      const mask = t.analyzer.gsrConnectedMask || null;

      // Readings and peaks are placed through the Response delay (placeOf:
      // where the walker was that many seconds earlier). The coverage points
      // in peaks mode are the route itself, so they stay where they are.
      if (isPeaks) {
        // Peaks mode only uses lat/lon for corridor masking and coverage calculation.
        // Skipping all continuous series smoothing drops ~90% of prep overhead.
        for (let i = 0; i < rawData.length; i += step) {
          if (mask && !mask[i]) continue;
          const coords = t.analyzer.getCoordinates(i);
          if (coords) {
            points.push({
              lat: coords.lat,
              lon: coords.lon,
              val: 0,
            });
          }
        }
      } else {
        // Continuous topography: resolve and smooth ONLY the active metric.
        // `norm` is set (to { mean, std }) only for the raw-scale sources that
        // need per-track standardisation; it is applied after smoothing below.
        let activeSeries;
        let norm = null;
        const a = t.analyzer;
        if (topographySource === 'tonic') {
          if (useNormalization && range) {
            activeSeries = a.tonic || [];
            norm = perTrackNorm(activeSeries, range, mask);
          } else {
            activeSeries = useNormalization ? a.tonicZ || [] : a.tonic || [];
          }
        } else if (topographySource === 'auc') {
          activeSeries = a.phasicAUC || [];
          norm = perTrackNorm(activeSeries, range, mask);
        } else if (topographySource === 'gsr') {
          activeSeries = a.filtered || [];
          norm = perTrackNorm(activeSeries, range, mask);
        } else if (topographySource === 'peak_density') {
          activeSeries = a.peakDensity || [];
          norm = perTrackNorm(activeSeries, range, mask);
        } else if (topographySource === 'arousal_index') {
          const cfg = GSR_CONST.AROUSAL_INDEX;
          activeSeries =
            range && a.phasicAUC?.length
              ? a.computeCombinedArousalIndex(
                  cfg.wTonic,
                  cfg.wPhasic,
                  a.phasicAUC,
                  range,
                )
              : a.arousalIndex || [];
        } else if (isTriIndex(topographySource)) {
          const cfg = GSR_CONST.TRI_INDEX;
          activeSeries =
            range && a.phasicAUC?.length && a.peakDensity?.length
              ? a.computeTriIndex(
                  cfg.wTonic,
                  cfg.wPhasic,
                  cfg.wDensity,
                  a.phasicAUC,
                  a.peakDensity,
                  range,
                )
              : a.triIndex || [];
        } else if (useNormalization && range) {
          activeSeries = a.phasic || [];
          norm = perTrackNorm(activeSeries, range, mask);
        } else {
          activeSeries = useNormalization ? a.phasicZ || [] : a.phasic || [];
        }

        const smoothVals = doSmoothing
          ? getSmoothArray(activeSeries, windowSize, mask)
          : null;

        for (let i = 0; i < rawData.length; i += step) {
          if (mask && !mask[i]) continue;
          const coords = t.analyzer.placeOf(i);
          if (coords) {
            let v = doSmoothing
              ? smoothVals[i]
              : activeSeries[i]
                ? activeSeries[i].val
                : 0;
            if (norm) v = (v - norm.mean) / norm.std;
            points.push({ lat: coords.lat, lon: coords.lon, val: v });
          }
        }
      }

      if (points.length > trackStartIdx) {
        trackPointRanges.push({ start: trackStartIdx, end: points.length });
      }

      // If normalising, scale peak amplitudes by the cached standard deviation of the participant's phasic values.
      // This is a standard psychophysiological normalisation (SCR amplitude in units of background variance).
      const phasicStd = !useNormalization
        ? 1
        : range
          ? perTrackNorm(t.analyzer.phasic || [], range, mask)?.std || 1
          : t.analyzer.phasicStd || 1;

      t.analyzer.peaks.forEach((pk) => {
        if (pk.excluded) return;
        const coords = t.analyzer.placeOf(pk.index);
        if (coords) {
          const amplitude = useNormalization
            ? pk.amplitude / phasicStd
            : pk.amplitude;
          peaks.push({ lat: coords.lat, lon: coords.lon, amplitude });
        }
      });
    }

    // Reference (mean) amplitude across all active peaks, for the same clamped
    // relative-severity weighting used by the cluster blobs (spatial_clustering.mjs
    // GSRSpatialClustering.relativeAmplitudeWeight) — see PEAK_KDE in constants.mjs for why
    // this needs to be shared rather than reimplemented here.
    let peaksRefAmplitude = 0;
    if (peaks.length > 0) {
      let sum = 0;
      for (const pk of peaks) sum += pk.amplitude || 0;
      peaksRefAmplitude = sum / peaks.length;
    }
    const peakSigma = GSR_CONST.PEAK_KDE.sigma;

    return { points, peaks, trackPointRanges, peaksRefAmplitude, peakSigma };
  }

  /**
   * Builds the empty value grid, its lat/lon <-> row/col geometry helpers, and
   * the boundary ("near any sampled track point") mask that gates every later
   * stage's cell writes.
   */
  _buildContourGrid(bounds, gridResolution, points, isolationRadius) {
    const rows = gridResolution;
    const cols = gridResolution;
    const grid = Array.from({ length: rows }, () => new Array(cols).fill(null));

    const latMid = (bounds.minLat + bounds.maxLat) / 2;
    const scale = GeoUtils.getGeodesicScale(latMid);
    const { degToMeterLat: DEG_TO_M_LAT, degToMeterLon: DEG_TO_M_LON } = scale;
    const getDistanceMeters = (lat1, lon1, lat2, lon2) =>
      GeoUtils.distanceMeters(lat1, lon1, lat2, lon2, scale);

    const gridLatOf = (r) =>
      bounds.minLat + (r / (rows - 1)) * (bounds.maxLat - bounds.minLat);
    const gridLonOf = (c) =>
      bounds.minLon + (c / (cols - 1)) * (bounds.maxLon - bounds.minLon);
    // Window (in grid rows/cols) that could possibly fall within `meters` of
    // a point at (lat, lon) — delegates to shared SpatialGrid.computeCellWindow.
    const cellWindowFor = (lat, lon, meters) =>
      SpatialGrid.computeCellWindow(
        lat,
        lon,
        meters,
        bounds,
        rows,
        cols,
        DEG_TO_M_LAT,
        DEG_TO_M_LON,
      );

    // Boundary mask — is this cell within isolationRadius of ANY (sampled)
    // walk-track point? Splat each sampled point onto its own small window
    // of nearby cells instead of, per cell, scanning every sampled point
    // with an early break — same "is any point near" answer (see below),
    // computed without the O(rows*cols*sampledPoints) worst case (a cell
    // far from every track — which happens for most of the grid outside a
    // track's own corridor — used to scan the ENTIRE sampled point set
    // before concluding "not near").
    //
    // Equivalence: the original's fallback `minTrackDist > isolationRadius`
    // check only ever runs when `!isNearTrack` — i.e. no sampled point was
    // within isolationRadius — which by construction already means every
    // sampled distance exceeded isolationRadius, so minTrackDist (their min)
    // must exceed it too. The fallback condition is therefore always true
    // exactly when isNearTrack is false, making the mask equivalent to
    // "was any sampled point within isolationRadius of this cell" — which is
    // what the splat below computes directly. Verified empirically against
    // the original cell-major scan on real tracks, not just by this
    // derivation (see tests/test_collective_manager.js).
    const checkStep = Math.max(
      1,
      Math.floor(points.length / (rows * cols * 2)),
    );
    const nearTrack = new Uint8Array(rows * cols);
    for (let i = 0; i < points.length; i += checkStep) {
      const p = points[i];
      const w = cellWindowFor(p.lat, p.lon, isolationRadius);
      for (let r = w.rMin; r <= w.rMax; r++) {
        const gridLat = gridLatOf(r);
        const rowOff = r * cols;
        for (let c = w.cMin; c <= w.cMax; c++) {
          const idx = rowOff + c;
          if (nearTrack[idx]) continue;
          const dist = getDistanceMeters(gridLat, gridLonOf(c), p.lat, p.lon);
          if (dist <= isolationRadius) nearTrack[idx] = 1;
        }
      }
    }

    return {
      rows,
      cols,
      grid,
      getDistanceMeters,
      gridLatOf,
      gridLonOf,
      cellWindowFor,
      nearTrack,
    };
  }

  /**
   * How many distinct participant tracks actually passed near each cell,
   * percentile-ranked — see the "Coverage field" comment below for why. Gated
   * on coverageWeighting > 0; returns nulls when the slider is off.
   */
  _computeCoverageField(params, trackPointRanges, points, gridCtx) {
    const {
      coverageWeighting,
      isolationRadius,
      upsampledResolution,
      gridResolution,
    } = params;
    const {
      rows,
      cols,
      cellWindowFor,
      gridLatOf,
      gridLonOf,
      getDistanceMeters,
      nearTrack,
    } = gridCtx;

    // Coverage field — how many distinct participant tracks actually passed near each cell,
    // used by renderContours() (map/manager/collective.mjs) to checkerboard cells whose reading is backed by
    // little evidence (see the coverageWeighting param above). This answers a different
    // question than the value grid below: not "what's the arousal here" but "how much do we
    // actually know about this spot." Gated on coverageWeighting > 0 so leaving the slider
    // off costs nothing (same style as the topographySource !== 'peaks' gate below).
    //
    // Per-track max, not per-sample sum: a track that lingered at one spot for ten minutes at
    // 10Hz would otherwise dump thousands of correlated samples into one cell and look like
    // "heavy coverage" when it's really one person standing still. Splatting each track's own
    // samples with `max` first (so a track contributes at most its single closest approach to
    // a cell, regardless of how long it dwelled there or how many samples fell nearby), then
    // summing those per-track maxima across tracks, turns this into "how many distinct people
    // came near this spot" rather than "how many samples landed near this spot."
    let upsampledCoverageRatioGrid = null;
    if (coverageWeighting > 0) {
      const coverageRadius = isolationRadius * 1.5; // same spatial scale as the IDW/envelope radius below
      const coverageSigma = coverageRadius / 3;
      const twoCovSigmaSq = 2 * coverageSigma * coverageSigma;
      const coverageGrid = new Float64Array(rows * cols);
      const trackMaxArr = new Float64Array(rows * cols); // reused scratch, reset per track below

      for (const range of trackPointRanges) {
        let touchedMinR = rows,
          touchedMaxR = -1,
          touchedMinC = cols,
          touchedMaxC = -1;
        for (let pi = range.start; pi < range.end; pi++) {
          const p = points[pi];
          const w = cellWindowFor(p.lat, p.lon, coverageRadius);
          if (w.rMin < touchedMinR) touchedMinR = w.rMin;
          if (w.rMax > touchedMaxR) touchedMaxR = w.rMax;
          if (w.cMin < touchedMinC) touchedMinC = w.cMin;
          if (w.cMax > touchedMaxC) touchedMaxC = w.cMax;
          for (let r = w.rMin; r <= w.rMax; r++) {
            const gridLat = gridLatOf(r);
            const rowOff = r * cols;
            for (let c = w.cMin; c <= w.cMax; c++) {
              const d = getDistanceMeters(gridLat, gridLonOf(c), p.lat, p.lon);
              if (d > coverageRadius) continue;
              const decay = Math.exp(-(d * d) / twoCovSigmaSq);
              const idx = rowOff + c;
              if (decay > trackMaxArr[idx]) trackMaxArr[idx] = decay;
            }
          }
        }
        // Fold this track's max-decay field into the running total, then reset only the
        // cells it touched (cheaper than clearing the whole scratch array every track).
        if (touchedMaxR >= touchedMinR) {
          for (let r = touchedMinR; r <= touchedMaxR; r++) {
            const rowOff = r * cols;
            for (let c = touchedMinC; c <= touchedMaxC; c++) {
              const idx = rowOff + c;
              if (trackMaxArr[idx] > 0) {
                coverageGrid[idx] += trackMaxArr[idx];
                trackMaxArr[idx] = 0;
              }
            }
          }
        }
      }

      // Percentile rank, not a fixed headcount threshold — deliberately relative to how
      // covered the REST of this loaded dataset is, not an absolute "3 people is confident"
      // rule. Matches the percentile-based contour levels further down for the same reason:
      // it self-scales whether the collective has 2 tracks or 200, rather than needing a
      // tuned constant that's meaningful for one dataset size and useless for another.
      const sortedCoverageVals = [];
      for (let idx = 0; idx < rows * cols; idx++) {
        if (nearTrack[idx]) sortedCoverageVals.push(coverageGrid[idx]);
      }
      sortedCoverageVals.sort((a, b) => a - b);

      const coverageRatioGrid = Array.from({ length: rows }, () =>
        new Array(cols).fill(null),
      );
      for (let r = 0; r < rows; r++) {
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const idx = rowOff + c;
          if (!nearTrack[idx]) continue;
          coverageRatioGrid[r][c] = StatsMath.percentileRank(
            coverageGrid[idx],
            sortedCoverageVals,
          );
        }
      }
      upsampledCoverageRatioGrid =
        upsampledResolution > gridResolution
          ? GSRCollectiveManager.upsampleGrid(
              coverageRatioGrid,
              upsampledResolution,
              upsampledResolution,
            )
          : coverageRatioGrid;
    }

    return { upsampledCoverageRatioGrid };
  }

  /**
   * IDW-interpolates (or, for the 'peaks' source, KDE-splats) `points`/`peaks`
   * into `gridCtx.grid`, tracking the resulting min/max. The IDW splat and the
   * cell-fill loop stay one step: the splat's scratch arrays are read nowhere
   * else.
   *
   * One vote per walk: each walk's IDW mean is taken per cell first, then the
   * walks are averaged, so a walker who lingered (hundreds of samples) counts
   * the same as one who passed by. For centred sources (z-scored, or the
   * always-standardised arousal/tri indices) the average is also shrunk
   * towards 0 — each walker's own usual level — as if `priorWalkers` extra
   * "typical" walks had passed: sum / (n + priorWalkers). A cell seen by one
   * walker then can't look as extreme as one where many agree. On the London
   * walks this kept the split-half agreement (0.55 vs 0.53) while removing the
   * correlation with foot traffic that scrambled data showed — see
   * docs/findings/collective_map_comparison.md.
   */
  _computeValueGrid(
    params,
    points,
    trackPointRanges,
    peaks,
    peaksRefAmplitude,
    peakSigma,
    gridCtx,
  ) {
    const {
      topographySource,
      isolationRadius,
      idwExponent,
      softening,
      alpha,
      useNormalization,
      priorWalkers,
    } = params;
    // Shrinking towards 0 only means "towards typical" when 0 is each walk's
    // own mean; raw µS values (Normalise Tracks off) are averaged unshrunk.
    const isCentred =
      useNormalization ||
      topographySource === 'arousal_index' ||
      isTriIndex(topographySource);
    const prior = isCentred ? priorWalkers : 0;
    const {
      rows,
      cols,
      gridLatOf,
      gridLonOf,
      getDistanceMeters,
      nearTrack,
      cellWindowFor,
    } = gridCtx;
    const grid = gridCtx.grid;

    let minVal = Infinity,
      maxVal = -Infinity;

    // Continuous (non-peak) topography sources: raw phasic/tonic, or the
    // threshold-independent Phasic AUC / Combined Arousal Index. Same splat
    // restructuring as the boundary mask above — point-major instead of
    // cell-major — for the identical reason: the vast majority of (cell, point)
    // pairs are beyond isolationRadius*1.5 and get discarded after computing a
    // distance for nothing. Measured: this was the dominant cost of
    // generateContourSurface() on a real 5-track collective fixture (up to
    // CONTOUR_MAX_POINTS=20,000 points x gridResolution^2 cells, unindexed).
    // Per-walk scratch (reset over each walk's touched window, as in the
    // coverage field above), folded into one vote per walk per cell.
    let voteSum;
    let voteCount;
    let localMaxArr;
    if (topographySource !== 'peaks') {
      const sumWeightedVal = new Float64Array(rows * cols);
      const sumWeight = new Float64Array(rows * cols);
      const exactMatchVal = new Float64Array(rows * cols);
      const hasExactMatch = new Uint8Array(rows * cols);
      voteSum = new Float64Array(rows * cols);
      voteCount = new Float64Array(rows * cols);
      localMaxArr = new Float64Array(rows * cols).fill(-Infinity);
      const idwRadius = isolationRadius * 1.5;
      // Envelope (local-max) contributions are distance-decayed with the same Gaussian
      // shape as the "Peak Arousal Hotspots" KDE, sigma tied to idwRadius so it reaches
      // ~0 near the cutoff. Without this, a raw (non-decayed) max would stay flat right
      // out to idwRadius and then hard-cut off — since the IDW mean term *does* decay
      // continuously with distance, blending a flat plateau against it produces a dip
      // right at the crowded source point (where many low-value samples pull the mean
      // down) and a ring of falsely elevated value at the plateau's edge. Decaying the
      // envelope the same way keeps its peak exactly at the source point and lets both
      // terms fall off together.
      const envelopeSigma = idwRadius / 3;
      const twoEnvSigmaSq = 2 * envelopeSigma * envelopeSigma;
      // The envelope decays each value toward a floor, not toward 0: with
      // z-scored (or z-blended) sources half the values are negative, and
      // val·exp(−d²) of a negative val RISES toward 0 with distance, so the
      // max would pick the farthest low point and lift every trough. The
      // floor is min(0, lowest value) — exactly 0 for non-negative sources.
      let envFloor = 0;
      for (let i = 0; i < points.length; i++) {
        if (points[i].val < envFloor) envFloor = points[i].val;
      }
      for (const range of trackPointRanges) {
        let touchedMinR = rows,
          touchedMaxR = -1,
          touchedMinC = cols,
          touchedMaxC = -1;
        for (let i = range.start; i < range.end; i++) {
          const p = points[i];
          // Every point carries the already-resolved active-metric value in .val
          // (the branch above picks the series for `topographySource` once per
          // track); this loop is gated out entirely for 'peaks'.
          const pointVal = p.val;
          const w = cellWindowFor(p.lat, p.lon, idwRadius);
          if (w.rMin < touchedMinR) touchedMinR = w.rMin;
          if (w.rMax > touchedMaxR) touchedMaxR = w.rMax;
          if (w.cMin < touchedMinC) touchedMinC = w.cMin;
          if (w.cMax > touchedMaxC) touchedMaxC = w.cMax;
          for (let r = w.rMin; r <= w.rMax; r++) {
            const gridLat = gridLatOf(r);
            const rowOff = r * cols;
            for (let c = w.cMin; c <= w.cMax; c++) {
              const idx = rowOff + c;
              if (!nearTrack[idx] || hasExactMatch[idx]) continue;
              const d = getDistanceMeters(gridLat, gridLonOf(c), p.lat, p.lon);
              if (softening === 0 && d < 1e-3) {
                exactMatchVal[idx] = pointVal;
                if (pointVal > localMaxArr[idx]) localMaxArr[idx] = pointVal;
                hasExactMatch[idx] = 1;
                continue;
              }
              if (d <= idwRadius) {
                const wt = 1.0 / (d + softening) ** idwExponent;
                sumWeightedVal[idx] += wt * pointVal;
                sumWeight[idx] += wt;
                const envelopeVal =
                  envFloor +
                  (pointVal - envFloor) * Math.exp(-(d * d) / twoEnvSigmaSq);
                if (envelopeVal > localMaxArr[idx])
                  localMaxArr[idx] = envelopeVal;
              }
            }
          }
        }
        // Fold this walk's own mean into the cell's votes, then clear only
        // the cells it touched.
        for (let r = touchedMinR; r <= touchedMaxR; r++) {
          const rowOff = r * cols;
          for (let c = touchedMinC; c <= touchedMaxC; c++) {
            const idx = rowOff + c;
            if (hasExactMatch[idx]) {
              voteSum[idx] += exactMatchVal[idx];
              voteCount[idx]++;
            } else if (sumWeight[idx] > 0) {
              voteSum[idx] += sumWeightedVal[idx] / sumWeight[idx];
              voteCount[idx]++;
            }
            sumWeightedVal[idx] = 0;
            sumWeight[idx] = 0;
            hasExactMatch[idx] = 0;
          }
        }
      }
    }

    let peakDensityGrid = null;
    if (topographySource === 'peaks' && peaks.length > 0) {
      // Splat each peak only over its 4σ window (exp(-8) ≈ 3.35e-4 at the edge),
      // avoiding an O(rows * cols * peaks) full-grid scan.
      peakDensityGrid = new Float64Array(rows * cols);
      const peakCutoff = 4 * peakSigma;
      const twoPeakSigmaSq = 2 * peakSigma * peakSigma;
      for (const pk of peaks) {
        const weight = GSRSpatialClustering.relativeAmplitudeWeight(
          pk.amplitude,
          peaksRefAmplitude,
        );
        const w = cellWindowFor(pk.lat, pk.lon, peakCutoff);
        for (let r = w.rMin; r <= w.rMax; r++) {
          const gLat = gridLatOf(r);
          const rOff = r * cols;
          for (let c = w.cMin; c <= w.cMax; c++) {
            const idx = rOff + c;
            if (!nearTrack[idx]) continue;
            const d = getDistanceMeters(gLat, gridLonOf(c), pk.lat, pk.lon);
            if (d <= peakCutoff) {
              peakDensityGrid[idx] +=
                weight * Math.exp(-(d * d) / twoPeakSigmaSq);
            }
          }
        }
      }
    }

    for (let r = 0; r < rows; r++) {
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const idx = rowOff + c;
        if (!nearTrack[idx]) {
          grid[r][c] = null;
          continue;
        }

        if (topographySource === 'peaks') {
          grid[r][c] = peakDensityGrid ? peakDensityGrid[idx] : 0;
        } else if (voteCount[idx] > 0) {
          const walkerMean = voteSum[idx] / (voteCount[idx] + prior);
          // Blend the smooth IDW mean with the local peak envelope (the highest single
          // value recorded nearby) so a lone transient spike survives the merge instead
          // of being averaged down toward its calmer neighbourhood — pure IDW mean was
          // the main reason isolated peaks disappeared from the surface entirely.
          grid[r][c] = (1 - alpha) * walkerMean + alpha * localMaxArr[idx];
        } else {
          grid[r][c] = null;
        }

        const val = grid[r][c];
        if (val !== null && !isNaN(val)) {
          if (val < minVal) minVal = val;
          if (val > maxVal) maxVal = val;
        }
      }
    }

    return { grid, minVal, maxVal };
  }

  /**
   * Masked tent-kernel blur (smooths single-cell grid-quantisation noise
   * before contour extraction), then recomputes min/max from the blurred
   * grid — a weighted average can only pull values toward their neighbours,
   * never past the original extremes, but the returned range (and the
   * percentile levels in _extractContours, which read straight from `grid`)
   * must match what's actually drawn.
   */
  _blurContourGrid(grid, rows, cols, blurIterations) {
    let currentGrid = grid;
    for (let iter = 0; iter < blurIterations; iter++) {
      const blurred = Array.from({ length: rows }, () =>
        new Array(cols).fill(null),
      );
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (
            currentGrid[r][c] === null ||
            !Number.isFinite(currentGrid[r][c])
          ) {
            blurred[r][c] = currentGrid[r][c];
            continue;
          }
          let sum = 0,
            weight = 0;
          for (let dr = -1; dr <= 1; dr++) {
            const rr = r + dr;
            if (rr < 0 || rr >= rows) continue;
            for (let dc = -1; dc <= 1; dc++) {
              const cc = c + dc;
              if (cc < 0 || cc >= cols) continue;
              const v = currentGrid[rr][cc];
              if (v === null || !Number.isFinite(v)) continue;
              // Tent-shaped 3x3 kernel ([1,2,1;2,4,2;1,2,1]/16 when all 9 neighbours are
              // valid) — a mild blur that reduces single-cell noise without washing out
              // real hotspot shape spanning multiple cells.
              const w = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
              sum += v * w;
              weight += w;
            }
          }
          blurred[r][c] = weight > 0 ? sum / weight : currentGrid[r][c];
        }
      }
      currentGrid = blurred;
    }
    grid = currentGrid;

    let minVal = Infinity,
      maxVal = -Infinity;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v !== null && !isNaN(v)) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
      }
    }

    return { grid, minVal, maxVal };
  }

  /**
   * Bicubic-upsamples the blurred grid, builds percentile-based contour
   * levels, and traces them all in one MarchingSquares pass. `minVal`/`maxVal`
   * are passed in (not re-derived from the grid) because the caller may have
   * already nudged `maxVal` off a near-zero range — see generateContourSurface().
   */
  _extractContours(
    grid,
    rows,
    cols,
    bounds,
    gridResolution,
    upsampledResolution,
    contourCount,
    minVal,
    maxVal,
  ) {
    // Bicubic-upsample the blurred grid to upsampledResolution×upsampledResolution
    const upsampledGrid =
      upsampledResolution > gridResolution
        ? GSRCollectiveManager.upsampleGrid(
            grid,
            upsampledResolution,
            upsampledResolution,
          )
        : grid;
    const upsampledRows = upsampledGrid.length;
    const upsampledCols = upsampledGrid[0].length;

    // Collect every valid (non-masked) grid value to build percentile-based contour levels.
    // Equal-interval levels (old behaviour: minVal + k * (maxVal-minVal)/(n+1)) waste most of
    // their resolution on the flat low-arousal majority whenever a handful of hotspots pull
    // maxVal far above the rest of the surface — nine of ten lines end up bunched on top of
    // each other describing baseline, and the actual peak area gets one or two lines total.
    // Percentile levels instead guarantee the levels are spread across where the data's
    // *distribution* actually varies, regardless of the raw magnitude spread.
    const sortedVals = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const v = grid[r][c];
        if (v !== null && !isNaN(v)) sortedVals.push(v);
      }
    }
    sortedVals.sort((a, b) => a - b);

    const contours = [];
    const seenLevels = new Set();
    const valRange = maxVal - minVal;

    // Collect all unique levels first, then call
    // MarchingSquares.getContourLinesMulti() once (single O(R×C) grid pass)
    // instead of K separate getContourLines() calls (K × O(R×C)). The dedup +
    // fallback logic below is identical to the previous loop.
    const levelEntries = []; // [{ level, ratio }]
    for (let k = 1; k <= contourCount; k++) {
      const percentile = k / (contourCount + 1);
      const idx = Math.min(
        sortedVals.length - 1,
        Math.max(0, Math.round(percentile * (sortedVals.length - 1))),
      );
      let level = sortedVals.length > 0 ? sortedVals[idx] : minVal;
      let ratio = percentile;

      let levelKey = level.toFixed(6);
      if (seenLevels.has(levelKey) && valRange > 1e-9) {
        // Fall back to a linear step across the value range if percentile rank hit a flat baseline plateau
        level = minVal + (k / (contourCount + 1)) * valRange;
        levelKey = level.toFixed(6);
        if (sortedVals.length > 1) {
          ratio = StatsMath.percentileRank(level, sortedVals);
        }
      }

      if (seenLevels.has(levelKey)) continue;
      seenLevels.add(levelKey);
      levelEntries.push({ level, ratio });
    }

    // Single grid traversal for all levels on the upsampled high-resolution grid.
    const sortedLevels = levelEntries.map((e) => e.level).sort((a, b) => a - b);
    const multiResult = MarchingSquares.getContourLinesMulti(
      upsampledGrid,
      upsampledRows,
      upsampledCols,
      bounds,
      sortedLevels,
    );

    for (const { level, ratio } of levelEntries) {
      const segments = multiResult.get(level) || [];
      if (segments.length > 0) {
        contours.push({ level, ratio, segments });
      }
    }

    return { contours, upsampledGrid, sortedVals };
  }
}
