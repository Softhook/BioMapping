// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

// GSR/EDA Signal Analysis Engine with GPS coordinate parsing and interpolation
// Handles 10 Hz GSR + GPS CSV files (GPS columns empty on rows without a fix).
//
// CSV parsing lives in a dedicated pure module (csv_parser.mjs) so it can be
// tested independently; imported directly below.
import { GSR_CONST } from '../core/constants.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { AnalyzerDeconv } from './analyzer_deconv.mjs';
import { AnalyzerExport } from './analyzer_export.mjs';
import { AnalyzerStats } from './analyzer_stats.mjs';
import { AnalyzerTimeFormat } from './analyzer_time_format.mjs';
import { GSRCSVParser } from './csv_parser.mjs';
import { calcEmFog } from './em_fog.mjs';
import {
  connectedRowMask,
  detectAndRepairGsrDisconnects,
} from './gsr_disconnect_repair.mjs';
import { GsrFilter } from './gsr_filter.mjs';
import { HeartRate } from './heart_rate.mjs';
import { MovementJolts } from './movement_jolts.mjs';
import { PeakDetectors } from './peak_detectors.mjs';
import { ResponseDelay } from './response_delay.mjs';
import { ResponseDynamics } from './response_dynamics.mjs';
import { SpectralEDA } from './spectral_eda.mjs';

/**
 * Keep the closest {t, pk, diff} pairs first, each store key `t` and each
 * peak used at most once — for matching stored labels / exclusions to peaks.
 * @returns {Map<number, GSRPeak>} store key -> peak
 */
function closestOneToOne(pairs) {
  pairs.sort((a, b) => a.diff - b.diff);
  const byKey = new Map();
  const usedPeaks = new Set();
  for (const { t, pk } of pairs) {
    if (byKey.has(t) || usedPeaks.has(pk)) continue;
    byKey.set(t, pk);
    usedPeaks.add(pk);
  }
  return byKey;
}

/** Min/max of a `{ time, val }` series (`nanZero` maps NaN to 0 for EDASymp). */
function seriesMinMax(arr, nanZero = false) {
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    let v = arr[i].val;
    if (nanZero && isNaN(v)) v = 0;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  return { min: mn, max: mx };
}

export class GSRAnalyzer {
  constructor() {
    this.raw = []; // Raw signal: { time, val, lat, lon, hdop, pdop, sats, fixType, speedKts, course, hasGps }
    this.filtered = []; // Cleaned signal: { time, val }
    this.tonic = []; // Tonic component (SCL): { time, val }
    this.phasic = []; // Phasic component (SCR): { time, val }
    this.tonicZ = []; // Z-score Tonic component (SCL): { time, val }
    this.phasicZ = []; // Z-score Phasic component (SCR): { time, val }
    this.phasicStd = 1; // Standard deviation of phasic component for Z-scaling peaks
    this.peaks = []; // Detected peaks with shape metrics:
    // { time, index, amplitude, onsetIndex, onsetTime, halfRecoveryTime,
    //   riseTime, onsetSlope, decaySlope, skewnessRatio, snr,
    //   qualityScore, salienceScore, prominence, label }
    // memorableEvents (a getter below) is the curated hotspot subset of
    // this.peaks: the highest-amplitude responses, spatially spread
    // (>= MEMORABLE_EVENTS.MIN_SEPARATION_M apart) so no two crowd one spot
    // on the map. A companion view over this.peaks, not a replacement for it.
    // Rebuilt when the peaks or the smoothed path change.
    this._hotspotParams = null;
    this._hotspots = null;
    this._hotspotsPeaks = null;
    this._hotspotsPath = null;

    // Response delay (s): how far back along the route body data is placed.
    // The project sets it from the slider; see response_delay.mjs.
    // maxResponseDelay is the largest delay this walk can be shown at, which
    // bounds which peaks may be hotspots (Live is only ever shown at 0).
    this.responseDelay = 0;
    this.maxResponseDelay = ResponseDelay.MAX_S;

    // Continuous, threshold-independent arousal metrics. These resolve the
    // "thresholding dilemma" and "superposition problem" inherent to discrete
    // peak counting by integrating the phasic signal rather than gating it.
    this.peakDensity = []; // Sliding-window NS-SCR frequency: { time, val } — peaks/minute
    this.phasicAUC = []; // Sliding-window phasic integral: { time, val } — µS·s. In a
    // deconvolution/cvxEDA run this integrates the phasic DRIVER
    // (Benedek & Kaernbach's ISCR quantity); otherwise the
    // tonic-subtracted phasic response (ISCR-inspired).
    this.phasicAUCIsISCR = false; // true when phasicAUC integrated the driver (see above)
    this.arousalIndex = []; // Combined tonic+phasic z-scored blend: { time, val }
    this.triIndex = []; // Tri Index (tonic + phasic AUC + peak density) z-scored blend: { time, val }
    // EDASymp, HeartRate, and MovementJolts depend only on the raw (or
    // disconnect-repaired) signal, independent of the filter/detector sliders.
    // Computed lazily on first property access via the prototype getters below
    // so multi-file loads and background walks don't pay for them unless read.
    this._hasAnalyzed = false;
    this._rawInputVals = null;
    /** @type {Record<string, any>|null} */
    this._lazyOverrides = null;
    this._edasympCache = null;
    this._heartCache = null;
    this._movementJoltsCache = null;

    // Deconvolution state (Benedek & Kaernbach, 2010).
    this.phasicDriver = []; // Raw driver signal: { time, val }
    this.phasicClean = []; // Reconstructed clean phasic
    this.phasicDriverPeaks = []; // Driver impulse list
    this.phasicDeconvTruncated = false; // True if matching pursuit hit maxIter before converging
    this._phasicOrig = null; // Pre-deconvolution phasic backup (only set when deconvolution is on)
    this._tonicOrig = null; // Pre-cvxEDA tonic backup (cvxEDA re-estimates tonic jointly)
    // Which algorithm produced this.phasicDriver — the two are not the same
    // physical quantity. Matching pursuit's driver is amplitude-matched to the
    // phasic curve it explains (µS, sample-rate-independent). cvxEDA's driver
    // is the coefficient of the discretised Bateman ARMA's A operator, which
    // carries a built-in ~1/Δt gain (its coefficients are built from delta in
    // the denominator — see cvxeda.mjs's applyA) — confirmed empirically: at a
    // fixed input amplitude, driver scales linearly with sample rate (5/10/20
    // Hz → driver ≈ 0.81–0.84 × sampleRate). So it's a rate (µS/s), not an
    // amplitude — GSR_CONST.DRIVER_UNIT_BY_ALGORITHM carries the display unit
    // for each. Null when no driver is populated.
    this._driverAlgorithm = null;
    this._sparsedaKinetics = null; // SparsEDA band kernels, for peak rise times
    this.sparsedaStats = null;
    this.responseDynamics = [];

    this.sampleRate = 10; // In Hz, auto-detected
    this.isResistance = false; // Whether original CSV was resistance (Ohms)
    this.hasGpsData = false; // Whether raw signal contains valid GPS coordinates
    this.hasMotionData = false; // Whether raw signal contains Cardputer IMU motion columns
    // False for a GPS + RF recording, or one whose every GSR reading is 0
    // (the sensor wasn't found); see GSRCSVParser.parse().
    this.hasGsrData = true;
    // The file's "# Mode" line ("GPS + GSR", "GPS + RF", …); null if none.
    this.recordingMode = null;
    // The file's GSR calibration and bias lines; null if it has neither.
    /** @type {GSRSetup|null} */
    this.gsrSetup = null;
    this.filteredGps = [];
    this._userPeakLabels = new Map(); // Persistent time-indexed store: timestamp (sec) -> label string
    // Same idea for exclusions: timestamp (sec) -> true (excluded) / false
    // (explicitly re-included, which must beat an exclusion imported from CSV).
    this._userPeakExclusions = new Map();

    this.rfPeakIndices = new Set(); // this.raw row indices with a momentary RF
    // spike on any band — must survive map
    // simplification, see signal/rf_peaks.mjs

    // Bumped by analyze()/setPeakLabel()/setPeakExcluded() (and by
    // OSMEnricher.enrichTrack() after it finishes writing osm_* fields onto
    // `raw`). Callers that cache derived data (e.g. GSRUI's environmental
    // dashboard) key their cache on this instead of relying on being told
    // to invalidate.
    this._dataVersion = 0;
    // Bumped each time OSM enrichment rewrites the osm_* fields on the rows
    // (not on label edits, unlike _dataVersion), so the Arousal Places can
    // tell when the road and green-space details they show are out of date.
    this._osmVersion = 0;

    /** @type {ArrayLike<number>|undefined} Sample times to use when there
     * are no rows (computeResponseDynamics; set by tests). */
    this.times = undefined;

    // Set by other modules, which keep their results and caches on the
    // track's analyzer. Unset (undefined) until they first run.
    // OSM enrichment (osm/osm_enrichment.mjs, ui/ui_enrichment.mjs):
    /** @type {*} Overpass reply the track was enriched from. */
    this.osmJson = undefined;
    /** @type {*} Area that reply covers. */
    this.osmJsonBBox = undefined;
    /** @type {*} Road / park / water shapes rebuilt from osmJson. */
    this.osmGeoms = undefined;
    /** @type {Array<GSRSnapPoint>|null|undefined} One per row: the road-snapped position. */
    this.snappedGps = undefined;
    /** @type {*} */
    this._analysisSnap = undefined;
    /** @type {*} */
    this._junctionPassages = undefined;
    /** @type {boolean|undefined} NDVI sampled (osm/ndvi_sampler.mjs). */
    this.hasNdvi = undefined;
    // The smoothed GPS path's caches (gps/gps_pipeline.mjs):
    /** @type {{maxHdop: number, maxSpeed: number}|undefined} */
    this._pathParams = undefined;
    /** @type {string|undefined} */
    this._pathKey = undefined;
    /** @type {Array<GSRRow>|undefined} */
    this._pathRaw = undefined;
    /** @type {Array<GSRFix>|undefined} */
    this._pathFixes = undefined;
    /** @type {string|undefined} */
    this._filteredGpsCacheKey = undefined;
    /** @type {string|undefined} */
    this._unsnappedKey = undefined;
    /** @type {Array<GSRRow>|undefined} */
    this._unsnappedRaw = undefined;
    /** @type {Array<LatLon>|undefined} */
    this._unsnappedPath = undefined;
    // Cached IMU motion summary (gps/gps_pipeline.mjs) and graph series:
    /** @type {Array<GSRRow>|undefined} */
    this._motionRaw = undefined;
    /** @type {number|undefined} */
    this._motionLen = undefined;
    /** @type {import('../gps/motion_imu.mjs').MotionSummary|null|undefined} */
    this._motionSummary = undefined;
    /** @type {{raw: Array<GSRRow>, len: number, series: Array<{time: number, val: number}>}|null} */
    this._motionSeriesCache = null;
    // Peak object -> its index in peaks (render/renderer_markers.mjs):
    /** @type {Map<GSRPeak, number>|undefined} */
    this._peakIndexMap = undefined;
    /** @type {Array<GSRPeak>|undefined} The peaks array that map was built for. */
    this._peakIndexMapRef = undefined;

    // ── Reused per-sample series buffers (perf) ──────────────────────────────
    // analyze() reruns on every settled slider-drag frame. Rebuilding the six
    // {time,val} arrays behind .filtered/.tonic/.phasic/.tonicZ/.phasicZ/.em_fog
    // with raw.map() every call was ~50 ms of allocation + GC on a 40k-row
    // track. _ensureSeriesPool() allocates them once per loaded track (keyed on
    // this.raw identity); analyze() refills .val in place. Each fill also
    // records the curve's global Y-range, folding a re-scan out of
    // _buildDisplayCache().
    this._seriesPool = null;
    this._seriesPoolRaw = null;
    this._rawValsPool = null;
    this._seriesRange = {};
    // True while the pooled phasicZ buffer and the cached phasicAUC / arousalIndex
    // ranges still reflect a deconvolution run rather than the pristine stage 1–3
    // prefix. Set by _runDeconvolutionPipeline(); cleared the moment those are
    // rebuilt from pristine data (prefix-cache hit restore, prefix-cache miss, or
    // a fresh series pool).
    this._wasDeconv = false;
    this._rawGlobalRange = null;
    this._timelinePointsCache = null;
    // Disconnect detection output, cached alongside this.raw identity/length
    // like the series pool above; see gsr_disconnect_repair.mjs. Detection
    // itself always runs (it's a cheap O(n) pass, cached per raw load, not
    // per analyze() call) so this.gsrDisconnectSpans is available for other
    // consumers — e.g. the environmental dashboard excludes these samples
    // from its correlation stats — regardless of the repairGsrDisconnects
    // toggle. That toggle only controls whether the *main filter pipeline*
    // (stage 1 onward) is fed the straight-line-bridged values instead of
    // the pristine ones; a span's presence in this list never implies the
    // signal curves were altered.
    this._disconnectRepairCache = null;
    this.gsrDisconnectSpans = null;
    // 1 per row with a real reading, 0 inside a span (connectedRowMask);
    // null = every row counts. Each walk's own scale (its z-scores, the
    // Arousal / Tri index, the collective map's normal level) is measured
    // over these rows only, and peaks inside a span are dropped: a reading
    // with the cuffs off is not skin conductance.
    this.gsrConnectedMask = null;
    // Memoised stages 1–3 output (filter + decomposition), keyed on the four
    // params that feed it; see analyze(). Nulled whenever the series pool is
    // rebuilt (raw data changed).
    this._prefixCache = null;
    // The last prominence sweep and the values it was for; see
    // _topographicProminence().
    this._prominenceMemo = null;
    // Bumped on label/exclusion changes and parseCSV; combined with params and
    // peak signature in _lastAnalyzeMemo to skip redundant repeat analyze() calls.
    this._annotationsRev = 0;
    this._lastAnalyzeMemo = null;
  }

  /**
   * Ensure the reused per-sample series buffers exist and match the current
   * raw data. Rebuilds them — plus the raw-only display caches (raw Y-range,
   * timeline waveform sub-sample) — only when this.raw is a different array
   * than last seen, i.e. once per loaded track rather than once per analyze().
   *
   * Incremental-growth fast path: when this.raw is the SAME array that has only
   * had rows appended, the seven pooled arrays are extended in place instead of
   * reallocated and rescanned end-to-end. This is for a caller that streams
   * onto one persistent buffer; the live receiver used to, but now hands
   * analyze() a fresh trailing-window slice each call (bounded, so a clean
   * rebuild is cheap) and no longer hits this branch. Kept because it's correct
   * and self-contained — a future streaming caller would want it. Note it only
   * saves the realloc + raw rescan: the filter / decomposition / peak / metric
   * stages still re-process the whole buffer, so it never makes a long buffer
   * cheap — bounding the row count is the only thing that does.
   * @private
   */
  _ensureSeriesPool(raw, n) {
    if (
      this._seriesPoolRaw === raw &&
      this._rawValsPool &&
      this._rawValsPool.length === n
    ) {
      return;
    }

    if (
      this._seriesPoolRaw === raw &&
      this._rawValsPool &&
      this._rawValsPool.length > 0 &&
      this._rawValsPool.length < n
    ) {
      const oldN = this._rawValsPool.length;
      let mn = this._rawGlobalRange.min,
        mx = this._rawGlobalRange.max;
      for (let i = oldN; i < n; i++) {
        const v = raw[i].val;
        this._rawValsPool.push(v);
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      this._rawGlobalRange = { min: mn, max: mx };
      for (const key of ['filtered', 'tonic', 'phasic', 'tonicZ', 'phasicZ']) {
        const arr = this._seriesPool[key];
        for (let i = oldN; i < n; i++) arr.push({ time: raw[i].time, val: 0 });
      }
      const efArr = this._seriesPool.em_fog;
      let efMn = this._emFogGlobalRange ? this._emFogGlobalRange.min : Infinity;
      let efMx = this._emFogGlobalRange
        ? this._emFogGlobalRange.max
        : -Infinity;
      for (let i = oldN; i < n; i++) {
        const e = raw[i].em_fog;
        const v = e !== undefined && !isNaN(e) ? e : 0;
        efArr.push({ time: raw[i].time, val: v });
        if (v < efMn) efMn = v;
        if (v > efMx) efMx = v;
      }
      this._emFogGlobalRange = { min: efMn, max: efMx };
      // Sub-sample depends on the full length; ~300 pushes, redo it wholesale.
      const tl = [];
      const step = Math.max(1, Math.floor(n / 300));
      for (let i = 0; i < n; i += step) tl.push(raw[i]);
      this._timelinePointsCache = tl;
      // The appended rows haven't been filtered yet — the pristine prefix
      // result no longer spans the whole buffer, so stages 1–3 must re-run.
      this._prefixCache = null;
      this._lastAnalyzeMemo = null;
      this._wasDeconv = false;
      return;
    }

    const rawVals = new Array(n);
    let mn = Infinity,
      mx = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = raw[i].val;
      rawVals[i] = v;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    this._rawValsPool = rawVals;
    this._rawGlobalRange = { min: mn, max: mx };

    this._seriesPool = {};
    for (const key of ['filtered', 'tonic', 'phasic', 'tonicZ', 'phasicZ']) {
      const arr = new Array(n);
      for (let i = 0; i < n; i++) arr[i] = { time: raw[i].time, val: 0 };
      this._seriesPool[key] = arr;
    }
    const efArr = new Array(n);
    let efMn = Infinity,
      efMx = -Infinity;
    for (let i = 0; i < n; i++) {
      const e = raw[i].em_fog;
      const v = e !== undefined && !isNaN(e) ? e : 0;
      efArr[i] = { time: raw[i].time, val: v };
      if (v < efMn) efMn = v;
      if (v > efMx) efMx = v;
    }
    this._seriesPool.em_fog = efArr;
    this._emFogGlobalRange = { min: efMn, max: efMx };

    // Timeline waveform: sub-sample raw to ~300 points (depends only on raw).
    const tl = [];
    if (n > 0) {
      const step = Math.max(1, Math.floor(n / 300));
      for (let i = 0; i < n; i += step) tl.push(raw[i]);
    }
    this._timelinePointsCache = tl;
    this._prefixCache = null; // pooled prefix result is tied to this raw data
    this._deconvSolveCache = null; // ditto (keyed on the prefix's phasic array)
    this._lastAnalyzeMemo = null;
    this._wasDeconv = false; // fresh zeroed pool buffers — no deconvolution state to carry

    this._seriesPoolRaw = raw;
  }

  /**
   * Overwrite the reused series buffer for `key` from a parallel value array,
   * recording its min/max in this._seriesRange[key] in the same pass.
   * @private
   */
  _fillSeries(key, vals) {
    const arr = this._seriesPool[key];
    let mn = Infinity,
      mx = -Infinity;
    for (let i = 0; i < arr.length; i++) {
      const v = vals[i];
      arr[i].val = v;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    this[key] = arr;
    this._seriesRange[key] = { min: mn, max: mx };
  }

  /**
   * Register or update a user-assigned peak label by timestamp.
   * @param {number} time - Peak timestamp in seconds
   * @param {string} label - Text label for the peak
   */
  setPeakLabel(time, label) {
    if (time == null) return;
    const cleanLabel = GSRCSVParser.cleanLabel(label);
    const key = Number(time.toFixed(3));
    if (cleanLabel) {
      this._userPeakLabels.set(key, cleanLabel);
    } else {
      this._userPeakLabels.delete(key);
      for (const [t] of this._userPeakLabels.entries()) {
        if (Math.abs(t - time) <= 0.2) {
          this._userPeakLabels.delete(t);
        }
      }
    }
    this._dataVersion++;
    this._annotationsRev++;
  }

  /**
   * Pair each stored label with the detected peak showing it: same text,
   * within 1 s, closest pairs first, each side used at most once. Two nearby
   * peaks can carry the same text, so "any same-text peak within 1 s" would
   * credit one peak with both entries.
   * @returns {Map<number, GSRPeak>} store key -> peak
   * @private
   */
  _matchLabelEntriesToPeaks() {
    const pairs = [];
    for (const pk of this.peaks || []) {
      const text = GSRCSVParser.cleanLabel(pk.label);
      if (!text) continue;
      for (const [t, stored] of this._userPeakLabels) {
        const diff = Math.abs(pk.time - t);
        if (stored === text && diff <= 1.0) pairs.push({ t, pk, diff });
      }
    }
    return closestOneToOne(pairs);
  }

  /**
   * Set a detected peak's label from a user edit. Drops the store entry that
   * held the peak's previous text first: after re-analysis a peak can sit up
   * to 1 s from the time its label was stored under, so writing at peak.time
   * alone would leave the old text behind as a hidden, still-exported label.
   */
  relabelPeak(peak, label) {
    for (const [t, pk] of this._matchLabelEntriesToPeaks()) {
      if (pk === peak) this._userPeakLabels.delete(t);
    }
    peak.label = label;
    this.setPeakLabel(peak.time, label);
    // Labels never change curves or peaks, so when the label is already tidy
    // we keep the analysis memo current instead of forcing a full re-run.
    if (
      this._lastAnalyzeMemo &&
      this._lastAnalyzeMemo.raw === this.raw &&
      label === GSRCSVParser.cleanLabel(label)
    ) {
      this._lastAnalyzeMemo.annotationsRev = this._annotationsRev;
      this._lastAnalyzeMemo.key = this._buildAnalyzeMemoKey(
        this._hotspotParams,
      );
    }
  }

  /**
   * Stored labels with no detected peak showing them right now (e.g. the
   * peak threshold was raised past it). They are still the user's labels and
   * must be exported, or saving would silently drop them.
   * @returns {Array<{time:number, label:string}>}
   */
  hiddenPeakLabels() {
    const shown = this._matchLabelEntriesToPeaks();
    const hidden = [];
    for (const [t, text] of this._userPeakLabels) {
      if (!shown.has(t)) hidden.push({ time: t, label: text });
    }
    return hidden;
  }

  /**
   * Toggle (or set) a peak's excluded flag by index. Recorded by time in
   * _userPeakExclusions so it survives re-analysis the way labels do — an
   * index-only record was lost as soon as a slider drag hid the peak.
   */
  setPeakExcluded(idx, excluded) {
    const peak = this.peaks[idx];
    if (!peak) return;
    for (const [t, pk] of this._matchExclusionEntriesToPeaks()) {
      if (pk === peak) this._userPeakExclusions.delete(t);
    }
    peak.excluded = !!excluded;
    this._userPeakExclusions.set(Number(peak.time.toFixed(3)), !!excluded);
    this._dataVersion++;
    this._annotationsRev++;
    // Keep _hotspots intact across live exclusion toggles so excluded
    // hotspot stars dim in place instead of vanishing mid-triage (see
    // test_map_layer_ownership.js); the next analyze() re-selects them.
    if (this._hasAnalyzed && this.raw.length > 0) {
      const totalDur = this.raw[this.raw.length - 1].time - this.raw[0].time;
      this._timelinePeakPct =
        totalDur > 0
          ? this.peaks
              .filter((pk) => !pk.excluded)
              .map((pk) => pk.time / totalDur)
          : [];
      const densityWin =
        this._lastDensityWin ?? GSR_CONST.GSR_DEFAULT.peakDensityWindow;
      this.peakDensity = this.computeTemporalPeakDensity(densityWin);
      const triCfg = GSR_CONST.TRI_INDEX;
      this.triIndex = this.computeTriIndex(
        triCfg.wTonic,
        triCfg.wPhasic,
        triCfg.wDensity,
        this.phasicAUC,
        this.peakDensity,
      );
      if (this._globalRange) {
        if (this.peakDensity.length > 0) {
          this._globalRange.peakDensity = seriesMinMax(this.peakDensity);
        }
        if (this.triIndex.length > 0) {
          this._globalRange.triIndex = seriesMinMax(this.triIndex);
        }
      }
    }
    if (this._driverAlgorithm === 'sparseda') {
      this.responseDynamics = this.computeResponseDynamics();
    }
  }

  /**
   * Pair each stored exclusion decision with its detected peak: within 1 s,
   * closest pairs first, each side used at most once (as for labels).
   * @returns {Map<number, GSRPeak>} store key -> peak
   * @private
   */
  _matchExclusionEntriesToPeaks() {
    const pairs = [];
    for (const pk of this.peaks || []) {
      for (const t of this._userPeakExclusions.keys()) {
        const diff = Math.abs(pk.time - t);
        if (diff <= 1.0) pairs.push({ t, pk, diff });
      }
    }
    return closestOneToOne(pairs);
  }

  /** Apply the stored exclusion decisions to freshly detected peaks. @package */
  _assignExclusionsToPeaks() {
    if (this._userPeakExclusions.size === 0) return;
    for (const [t, pk] of this._matchExclusionEntriesToPeaks()) {
      pk.excluded = this._userPeakExclusions.get(t);
    }
  }

  /**
   * Excluded peaks not detected under the current settings. Exported so a
   * save doesn't drop them (see hiddenPeakLabels).
   * @returns {Array<{time:number}>}
   */
  hiddenPeakExclusions() {
    const shown = this._matchExclusionEntriesToPeaks();
    const hidden = [];
    for (const [t, excluded] of this._userPeakExclusions) {
      if (excluded && !shown.has(t)) hidden.push({ time: t });
    }
    return hidden;
  }

  /**
   * Assign persistent user labels to a list of detected peak objects using 1-to-1 timestamp matching.
   * @param {Array<GSRPeak>} peaks - List of detected peak objects
   * @package
   */
  _assignLabelsToPeaks(peaks) {
    if (!peaks?.length || !this._userPeakLabels?.size) return;
    const pairs = [];
    for (const pk of peaks) {
      for (const [t, label] of this._userPeakLabels) {
        if (!label) continue;
        const diff = Math.abs(pk.time - t);
        if (diff <= 1.0) pairs.push({ t, pk, diff });
      }
    }
    for (const [t, pk] of closestOneToOne(pairs)) {
      pk.label = this._userPeakLabels.get(t);
    }
  }

  /**
   * Binary search the raw data array for the index closest to a target time.
   */
  findClosestIndex(targetTime) {
    const data = this.raw;
    if (!data || data.length === 0) return -1;
    const last = data.length - 1;
    if (targetTime <= data[0].time) return 0;
    if (targetTime >= data[last].time) return last;

    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (data[mid].time < targetTime) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && targetTime - data[lo - 1].time < data[lo].time - targetTime
      ? lo - 1
      : lo;
  }

  /**
   * Position at a row: the smoothed path the map draws (filteredGps, see
   * GpsPipeline.ensureFilteredGps) where it has one, otherwise the raw row's
   * straight-line fill. Returns { lat, lon } or null.
   */
  getCoordinates(index) {
    const raw = this.raw[index];
    const filtered = this.filteredGps?.[index];
    if (filtered && !isNaN(filtered.lat) && !isNaN(filtered.lon)) {
      return { lat: filtered.lat, lon: filtered.lon };
    }
    if (raw && !isNaN(raw.lat) && !isNaN(raw.lon)) {
      return { lat: raw.lat, lon: raw.lon };
    }
    return null;
  }

  /**
   * Whether this track contains valid GPS / geographic spatial data.
   * @returns {boolean}
   */
  get hasSpatialData() {
    if (this.hasGpsData !== undefined && typeof this.hasGpsData === 'boolean') {
      return this.hasGpsData;
    }
    return !!this.raw?.some(
      (d) =>
        d.hasGps ||
        (!isNaN(d.lat) &&
          !isNaN(d.lon) &&
          (Math.abs(d.lat) > 0.0001 || Math.abs(d.lon) > 0.0001)),
    );
  }

  // Time/date formatting implementations live in AnalyzerTimeFormat
  // (analyzer_time_format.mjs); these wrappers just pass recordingStartTime.

  /** Clock time for `relativeSeconds`, e.g. "14:32:05" (relative "M:SS" fallback). */
  formatClockTime(relativeSeconds) {
    return AnalyzerTimeFormat.clockTime(
      this.recordingStartTime,
      relativeSeconds,
    );
  }

  /** Alias of formatClockTime — kept for call-site clarity. */
  formatTimeOnly(relativeSeconds) {
    return AnalyzerTimeFormat.clockTime(
      this.recordingStartTime,
      relativeSeconds,
    );
  }

  /** UK-formatted date, e.g. "30th Dec 2026" (relative clock fallback). */
  formatDateUK(relativeSeconds) {
    return AnalyzerTimeFormat.dateUK(this.recordingStartTime, relativeSeconds);
  }

  /**
   * Parse CSV string into raw time/value objects with GPS columns.
   * Interpolates GPS coordinates to reconstruct a continuous 10 Hz path.
   * Delegates all parsing to the pure GSRCSVParser (csv_parser.mjs); this
   * method only maps the parser's result back onto analyzer state.
   */
  parseCSV(csvText) {
    const result = GSRCSVParser.parse(csvText);

    this.raw = result.raw;
    this.filteredGps = [];
    this._pathKey = undefined;
    this._pathRaw = undefined;
    this._pathFixes = undefined;
    this._filteredGpsCacheKey = undefined;
    this._unsnappedKey = undefined;
    this._unsnappedRaw = undefined;
    this._unsnappedPath = undefined;
    this._hasAnalyzed = false;
    this._rawInputVals = null;
    this._lazyOverrides = null;
    this._lastAnalyzeMemo = null;
    this._annotationsRev++;
    this.isResistance = result.isResistance;
    this.recordingStartTime = result.recordingStartTime;
    this.importedFilterParams = result.importedFilterParams;
    this.importedGpsFilterParams = result.importedGpsFilterParams;
    this.bandFloors = result.bandFloors;
    this.deviceHeaderLines = result.deviceHeaderLines;
    this.sampleRate = result.sampleRate;
    this.hasRfData = result.hasRfData;
    this.rfPeakIndices = result.rfPeakIndices;
    this.hasMotionData = result.hasMotionData;
    this._motionRaw = undefined;
    this._motionLen = undefined;
    this._motionSummary = undefined;
    this._motionSeriesCache = null;
    this.hasGpsData = result.hasGpsData;
    this.hasGsrData = result.hasGsrData;
    this.recordingMode = result.recordingMode;
    this.gsrSetup = result.gsrSetup;
    this.isEnriched = result.isEnriched;
    this.integrity = result.integrity;
    this._csvWarnings = result.warnings;

    // Imported peak labels/exclusions go into the time-keyed stores, which
    // are the only record from here on: a second copy of the imported labels
    // brought back any the user later cleared.
    for (const [t, label] of result.importedPeakLabels || new Map()) {
      this.setPeakLabel(t, label);
    }
    for (const t of (result.importedPeakExcluded || new Map()).keys()) {
      this._userPeakExclusions.set(Number(t.toFixed(3)), true);
    }

    return this.raw;
  }

  /**
   * Key for skipping redundant analyze() calls when raw data, sample rate,
   * annotations, and all analysis/solver parameters match the last completed run.
   * A setting missing here would make its control do nothing:
   * tests/test_shortcut_lists_complete.js fails if one is.
   * @private
   */
  _buildAnalyzeMemoKey(params) {
    const p = params || GSR_CONST.GSR_DEFAULT;
    let peakSig = `${this.peaks?.length || 0}`;
    if (this.peaks && this.peaks.length > 0) {
      let h = 2166136261;
      for (let i = 0; i < this.peaks.length; i++) {
        const pk = this.peaks[i];
        h = Math.imul(h ^ (pk.index | 0), 16777619);
        h = Math.imul(h ^ (pk.excluded ? 1 : 0), 16777619);
        const lbl = pk.label || '';
        for (let c = 0; c < lbl.length; c++) {
          h = Math.imul(h ^ lbl.charCodeAt(c), 16777619);
        }
      }
      peakSig += `:${h >>> 0}`;
    }
    const cvx = GSR_CONST.CVXEDA;
    const scf = GSR_CONST.SCRF;
    const ps = GSR_CONST.PEAK_SHAPE;
    return [
      p.medianSize,
      p.lpfWindow,
      p.lpfMethod || 'butterworth',
      p.lpfCutoff || '',
      p.tonicWindow,
      p.tonicMethod,
      !!p.useGaitFilter,
      !!p.repairGsrDisconnects,
      p.peakThreshold,
      p.minPeakQuality,
      p.shapeMinSnr,
      p.hotspotPercentile,
      p.peakDensityWindow ?? '',
      !!p.usePeakProminence,
      !!p.useDeconvolution,
      !!p.useSparsEDA,
      !!p.useCvxEDA,
      p.deconvAlgorithm || '',
      cvx?.deltaKnotSec,
      cvx?.alpha,
      cvx?.gamma,
      scf?.deconvAlgorithm,
      scf?.maxIter,
      ps?.MIN_SNR,
      peakSig,
    ].join('|');
  }

  /**
   * Update only the hotspot percentile setting and clear cached hotspots,
   * without re-running filtering or peak detection.
   * @param {GSRParams} params
   */
  setHotspotParams(params) {
    this._hotspotParams = params;
    this._hotspots = null;
    if (this._lastAnalyzeMemo && this._lastAnalyzeMemo.raw === this.raw) {
      this._lastAnalyzeMemo.key = this._buildAnalyzeMemoKey(params);
    }
  }

  /**
   * Run the analysis pipeline with current parameter adjustments.
   *
   * @param {GSRParams} params - GSR filter/detection params (see GSRStorage.readGsrSliderValues()).
   */
  analyze(params) {
    if (this.raw.length === 0) return;

    const n = this.raw.length;
    const memo = this._lastAnalyzeMemo;
    if (
      memo &&
      memo.raw === this.raw &&
      memo.rawLen === n &&
      memo.sampleRate === this.sampleRate &&
      memo.annotationsRev === this._annotationsRev &&
      this._lazyOverrides === null &&
      this.filtered?.length === n &&
      memo.key === this._buildAnalyzeMemoKey(params)
    ) {
      if (this.hasGpsData) GpsPipeline.ensureFilteredGps(this);
      return;
    }

    this._ensureSeriesPool(this.raw, n);

    // ── Stages 1–3: median filter → low-pass → tonic/phasic decomposition ──
    // Only filter / decomposition params feed this prefix; the peak-detection /
    // hotspot / metric-window sliders don't. When none changed since the last
    // analyze(), the pooled .filtered/.tonic/.phasic arrays (and their cached
    // Y-ranges) are still correct — skip ~25 ms of filtering + decomposition on
    // a 40k-row track and reuse them. Keyed alongside this.raw identity, which
    // _ensureSeriesPool() nulls the cache on.
    const prefixKey =
      params.medianSize +
      '|' +
      params.lpfWindow +
      '|' +
      (params.lpfMethod || 'butterworth') +
      '|' +
      (params.lpfCutoff || '') +
      '|' +
      params.tonicWindow +
      '|' +
      params.tonicMethod +
      '|' +
      !!params.useGaitFilter +
      '|' +
      !!params.repairGsrDisconnects;

    // Disconnect detection always runs and is cached once per raw-data load
    // (see the constructor comment) — this.gsrDisconnectSpans is available
    // to other consumers regardless of the toggle below. repairGsrDisconnects
    // (off by default) only decides whether stage 1 is fed the straight-line-
    // bridged values in place of the pristine _rawValsPool; this.raw itself
    // is never mutated, so the "Raw" curve keeps showing what was recorded.
    if (
      !this._disconnectRepairCache ||
      this._disconnectRepairCache.raw !== this.raw ||
      this._disconnectRepairCache.vals.length !== n
    ) {
      const { vals, spans } = detectAndRepairGsrDisconnects(this.raw);
      this._disconnectRepairCache = {
        raw: this.raw,
        vals,
        spans,
        mask: connectedRowMask(n, spans),
      };
    }
    this.gsrDisconnectSpans = this._disconnectRepairCache.spans;
    this.gsrConnectedMask = this._disconnectRepairCache.mask;
    const rawInputVals = params.repairGsrDisconnects
      ? this._disconnectRepairCache.vals
      : this._rawValsPool;

    let phasicVals;
    if (this._prefixCache && this._prefixCache.key === prefixKey) {
      phasicVals = this._prefixCache.phasicVals;
      // .filtered / .tonic and their ranges are untouched between calls; the
      // phasic side may have been swapped out by a deconvolution run, so
      // restore it from the pristine prefix result.
      this.filtered = this._seriesPool.filtered;
      this.tonic = this._seriesPool.tonic;
      this.phasic = this._seriesPool.phasic;
      this._seriesRange.phasic = this._prefixCache.phasicRange;
      this.phasicStd = this._prefixCache.phasicStd;
      this.tonicZ = this._seriesPool.tonicZ;
      if (this._wasDeconv) {
        this.phasicZ = GsrFilter.standardizeSignal(
          this.phasic,
          this._seriesPool.phasicZ,
          this.gsrConnectedMask,
        );
        // cvxEDA mode replaces this.tonic with its own joint estimate; the
        // pooled buffer is left pristine, so restoring it here (plus its
        // cached range) undoes the swap on the next non-cvxEDA run.
        this._seriesRange.tonic = this._prefixCache.tonicRange;
        this._tonicOrig = null;
        this._wasDeconv = false;
      } else {
        this.phasicZ = this._seriesPool.phasicZ;
      }
    } else {
      // 1. Artifact Removal (Hampel MAD outlier rejection)
      const medWindowSize = Math.max(
        1,
        Math.round(params.medianSize * this.sampleRate),
      );
      const afterArtifact = GsrFilter.applyHampelFilter(
        rawInputVals,
        medWindowSize,
      );

      // 2. Smoothing Low-Pass (Zero-phase 4th-order Butterworth, NeuroKit-style)
      let afterSmooth = afterArtifact;
      const lpfWinSize = params.lpfWindow * this.sampleRate;
      if (lpfWinSize > 1) {
        if (params.lpfMethod === 'box') {
          afterSmooth = GsrFilter.applyZeroPhaseMovingAverage(
            afterSmooth,
            lpfWinSize,
          );
        } else {
          const bwCutoff =
            params.lpfCutoff ||
            Math.max(
              0.5,
              Math.min(this.sampleRate / 2 - 0.1, 1.0 / params.lpfWindow),
            );
          afterSmooth = GsrFilter.applyZeroPhaseButterworth(
            afterSmooth,
            bwCutoff,
            4,
            this.sampleRate,
          );
        }
      }

      // 3. Gait Filter (Zero-phase Linkwitz-Riley LR4 @ 1.0Hz)
      let afterLPF = afterSmooth;
      if (params.useGaitFilter) {
        const gf = GSR_CONST.GAIT_FILTER;
        if (gf.type === 'butterworth') {
          afterLPF = GsrFilter.applyZeroPhaseButterworth(
            afterLPF,
            gf.cutoffHz,
            gf.order,
            this.sampleRate,
          );
        } else {
          afterLPF = GsrFilter.applyZeroPhaseLinkwitzRiley(
            afterLPF,
            gf.cutoffHz,
            this.sampleRate,
          );
        }
      }

      this._fillSeries('filtered', afterLPF);

      // 3. Tonic/Phasic Decomposition
      const decomp = GsrFilter.decomposeTonicPhasic(
        afterLPF,
        this.sampleRate,
        params,
      );
      const tonicVals = decomp.tonic;
      phasicVals = decomp.phasic;

      this._fillSeries('tonic', tonicVals);
      this._fillSeries('phasic', phasicVals);

      // Compute Z-Scores and cache standard deviation of phasic values for peak scaling
      this.tonicZ = GsrFilter.standardizeSignal(
        this.tonic,
        this._seriesPool.tonicZ,
        this.gsrConnectedMask,
      );
      this.phasicZ = GsrFilter.standardizeSignal(
        this.phasic,
        this._seriesPool.phasicZ,
        this.gsrConnectedMask,
      );
      this.phasicStd = GsrFilter.maskedStats(
        phasicVals,
        this.gsrConnectedMask,
      ).std;
      // The pooled phasicZ buffer and the pristine ranges below are now rebuilt
      // from pristine data; any lingering deconvolution state is stale. (If this
      // analyze() is itself a deconvolution run, _runDeconvolutionPipeline() sets
      // the flag again straight after.)
      this._wasDeconv = false;

      // Pre-compute continuous metrics that depend only on tonic / phasic:
      const pristineAUC = this.computePhasicAUC();
      const aiCfg = GSR_CONST.AROUSAL_INDEX;
      const pristineArousal = this.computeCombinedArousalIndex(
        aiCfg.wTonic,
        aiCfg.wPhasic,
        pristineAUC,
      );

      this._prefixCache = {
        key: prefixKey,
        phasicVals,
        tonicVals,
        tonicRange: this._seriesRange.tonic,
        phasicStd: this.phasicStd,
        phasicRange: this._seriesRange.phasic,
        phasicAUC: pristineAUC,
        arousalIndex: pristineArousal,
        aucRange: seriesMinMax(pristineAUC),
        aiRange: seriesMinMax(pristineArousal),
      };
    }

    // 5. Phasic Peak Detection. Exactly one of five mutually-exclusive
    // pipelines builds this.peaks per analyze() call. Min Peak Quality applies
    // in every mode; Min SNR in every mode except prominence.
    //   - full-scan (default, no flag): the trough-to-peak amplitude criterion
    //     applied non-greedily — every local maximum that rose >= peakThreshold
    //     from its saddle onset, plus Min SNR and Min Peak Quality, one per
    //     refractory window. Keeps SCRs that ride the rising edge of a larger
    //     response (no valley → zero prominence) (see
    //     PeakDetectors.detectPeaksFullScan()).
    //   - prominence (params.usePeakProminence): one non-greedy pass — every
    //     local maximum whose topographic prominence >= peakThreshold, i.e.
    //     conductance rose that much above the level it last recovered to.
    //     Resolves shoulders in one step; the only per-peak gate is Min Peak
    //     Quality (see PeakDetectors.detectPeaksByProminence()).
    //   - deconvolution (params.useDeconvolution): one global SCR deconvolution
    //     pass that replaces this.phasic with a resolved, superposition-free
    //     reconstruction and builds peaks from its driver impulses. Morphology
    //     is fixed by the SCRF kernel.
    //   - cvxEDA / sparsEDA (params.useCvxEDA / params.useSparsEDA): the same
    //     deconvolution pipeline with a different solver (deconvAlgorithm).
    // Precedence when several flags are set: prominence > cvxEDA >
    // sparsEDA > deconvolution > full-scan (default).
    if (params.usePeakProminence) {
      this._clearDeconvState();
      this._runPeakDetector(PeakDetectors.detectPeaksByProminence, params);
    } else if (params.useCvxEDA) {
      this._runDeconvolutionPipeline(phasicVals, {
        ...params,
        deconvAlgorithm: 'cvxeda',
      });
    } else if (params.useSparsEDA) {
      this._runDeconvolutionPipeline(phasicVals, {
        ...params,
        deconvAlgorithm: 'sparseda',
      });
    } else if (params.useDeconvolution) {
      this._runDeconvolutionPipeline(phasicVals, params);
    } else {
      this._clearDeconvState();
      this._runPeakDetector(PeakDetectors.detectPeaksFullScan, params);
    }

    // 5b. Hotspots are chosen from the new peaks when first asked for (see
    // the memorableEvents getter), on the smoothed path the map draws — built
    // here if nothing has drawn this walk yet.
    this._hotspotParams = params;
    this._hotspots = null;
    if (this.hasGpsData) GpsPipeline.ensureFilteredGps(this);

    // 6. Continuous, threshold-independent arousal metrics (ISCR/AUC + combined index + EM Fog)
    const densityWin =
      params && params.peakDensityWindow != null
        ? params.peakDensityWindow
        : null;
    this._lastDensityWin = densityWin;
    this.peakDensity = this.computeTemporalPeakDensity(densityWin);

    const aiCfg = GSR_CONST.AROUSAL_INDEX;
    const triCfg = GSR_CONST.TRI_INDEX;

    if (params.useDeconvolution || params.useCvxEDA || params.useSparsEDA) {
      this.phasicAUC = this.computePhasicAUC(); // integrates the driver → sets phasicAUCIsISCR
      this.arousalIndex = this.computeCombinedArousalIndex(
        aiCfg.wTonic,
        aiCfg.wPhasic,
        this.phasicAUC,
      );
    } else {
      // Cached AUC is always the pristine phasic-response integral.
      this.phasicAUC = this._prefixCache.phasicAUC;
      this.arousalIndex = this._prefixCache.arousalIndex;
      this.phasicAUCIsISCR = false;
    }
    this.triIndex = this.computeTriIndex(
      triCfg.wTonic,
      triCfg.wPhasic,
      triCfg.wDensity,
      this.phasicAUC,
      this.peakDensity,
    );
    this._rawInputVals = rawInputVals;
    this._lazyOverrides = null;
    this._hasAnalyzed = true;
    this.em_fog = this._seriesPool.em_fog;
    this._seriesRange.em_fog = this._emFogGlobalRange;

    // 7. Build display cache for fast rendering (Y-range pyramid, timeline)
    this._buildDisplayCache();

    // Bump so any cache keyed on this analyzer's data (e.g. the environmental
    // dashboard's _cachedEnvStats) recomputes instead of trusting stale stats.
    this._dataVersion++;
    this._lastAnalyzeMemo = {
      raw: this.raw,
      rawLen: n,
      sampleRate: this.sampleRate,
      annotationsRev: this._annotationsRev,
      key: this._buildAnalyzeMemoKey(params),
    };
  }

  /**
   * Reset SCR deconvolution state when running a non-deconvolution detector.
   * @private
   */
  _clearDeconvState() {
    this.phasicDriver = [];
    this.phasicClean = [];
    this.phasicDriverPeaks = [];
    this.phasicDeconvTruncated = false;
    this._phasicOrig = null;
    this._tonicOrig = null;
    this._driverAlgorithm = null;
    this.sparsedaStats = null;
    this.responseDynamics = [];
  }

  /**
   * SparsEDA's lasso stops once a 70 s window's residual L2 norm reaches
   * epsilon. A fixed value is either too loose for a quiet sensor (stops
   * before real responses are fitted) or too tight for a noisy one (keeps
   * fitting noise as responses), so scale it to this track's noise σ̂
   * (_noiseSigma), times √N for the window's N samples at SparsEDA's 8 Hz
   * work rate, times a multiplier, clamped to [floor, cap]. The cap is the
   * top of the range the ground-truth sweep validated: real recordings (the
   * live ones especially) can measure far noisier than any synthetic track,
   * and an unclamped epsilon there drops most of a walk's responses.
   * @package
   */
  _sparsedaEpsilon(scf) {
    const floor = scf.sparsedaEpsilon;
    const mult = scf.sparsedaEpsilonNoiseMult;
    const cap = scf.sparsedaEpsilonCap;
    if (!(mult > 0)) return floor;
    const WINDOW_SAMPLES = 70 * 8; // SparsEDA window (70 s) at 8 Hz
    const eps = mult * Math.sqrt(WINDOW_SAMPLES) * this._noiseSigma();
    return Math.min(Math.max(floor, cap), Math.max(floor, eps));
  }

  /**
   * Robust white noise σ̂ (µS) left in the signal SparsEDA's input is built
   * from: 1.4826·median|Δfiltered| / √2 (differencing white noise scales its
   * σ by √2; SCRs rise over seconds, so Δ is dominated by the noise). Read
   * AFTER the gait filter: on raw, footstep ripple counts as noise and a walk
   * is judged far noisier than it is. Memoised on the raw array plus the
   * prefix key — .filtered is a pooled buffer rewritten in place, so its
   * identity says nothing about which filter settings produced it (the
   * cuffs-off mask is fixed per raw array too). 0 when unavailable.
   *
   * Only steps between two real readings count: a cuffs-off stretch reads
   * the same value every tick, and a walk with half its rows cuffs-off would
   * otherwise measure as noise-free (median step 0).
   * @private
   */
  _noiseSigma() {
    const x = this.filtered;
    const n = x?.length ?? 0;
    if (n < 10) return 0;
    const key = this._prefixCache?.key;
    const memo = this._noiseSigmaMemo;
    if (key && memo?.raw === this.raw && memo.key === key) return memo.sigma;
    const on = this.gsrConnectedMask;
    let dev = new Float64Array(n - 1);
    let m = 0;
    for (let i = 1; i < n; i++) {
      if (on && !(on[i] && on[i - 1])) continue;
      dev[m++] = Math.abs(x[i].val - x[i - 1].val);
    }
    // No two real readings side by side: fall back to every step.
    if (m === 0) {
      for (let i = 1; i < n; i++) dev[m++] = Math.abs(x[i].val - x[i - 1].val);
    }
    dev = dev.subarray(0, m).sort();
    const sigma = (1.4826 * dev[m >> 1]) / Math.SQRT2;
    this._noiseSigmaMemo = key ? { raw: this.raw, key, sigma } : null;
    return sigma;
  }

  /**
   * The canonical SCRF kernel's own peak offset: samples from kernel start to
   * kernel apex. The deconvolution pipeline (analyzer_deconv.mjs) uses it to predict where an
   * impulse's reconstructed apex should land, for resolveApex()'s search.
   *
   * Per Benedek & Kaernbach (2010) and the equivalent Ledalab/cvxEDA methods
   * the kernel shape is fixed across a whole recording, so amplitude is the
   * only free parameter per event — which is what makes superposed SCRs
   * separable. Per-peak rise/recovery/skew/FWHM are measured empirically off
   * the reconstructed curve by _detectPeaksFromCurve(), not derived here.
   */
  _kernelPeakOffset(kernel) {
    let kPeakIdx = 0;
    for (let i = 1; i < kernel.length; i++) {
      if (kernel[i] > kernel[kPeakIdx]) kPeakIdx = i;
    }
    return kPeakIdx;
  }

  /**
   * SCR Deconvolution Pipeline (Benedek & Kaernbach, 2010); delegates to
   * AnalyzerDeconv.runDeconvolutionPipeline.
   * @param {Array<number>} phasicVals
   * @param {GSRParams} params
   * @private
   */
  _runDeconvolutionPipeline(phasicVals, params) {
    AnalyzerDeconv.runDeconvolutionPipeline(this, phasicVals, params);
  }

  /**
   * Compute a continuous event-gated autonomic response speed dynamics series.
   * Delegated to the ResponseDynamics domain module.
   *
   * @returns {Array<{ time: number, val: number }>}
   */
  computeResponseDynamics() {
    const n =
      this.raw && this.raw.length > 0
        ? this.raw.length
        : this.times
          ? this.times.length
          : 0;
    return ResponseDynamics.computeSeries({
      n,
      sampleRate: this.sampleRate || 4,
      raw: this.raw,
      times: this.times,
      peaks: this.peaks,
      isSparseda: this._driverAlgorithm === 'sparseda',
    });
  }

  /**
   * Annotate detected peaks with SparsEDA response speed (from each peak's
   * measured rise time — see ResponseDynamics.REFERENCE_RISE_SEC) and band index,
   * and compute track-level summary dynamics statistics.
   * Delegated to the ResponseDynamics domain module.
   * @package
   */
  _tagSparsedaPeaksAndStats() {
    this.sparsedaStats = ResponseDynamics.tagPeaks(
      this.peaks,
      this.phasicDriverPeaks,
      this.sampleRate,
      this._sparsedaKinetics,
    );
  }

  /**
   * Build the final discrete deconvolution-mode peak list by scanning the
   * reconstructed, superposition-resolved phasicClean curve for local
   * maxima. Delegates to PeakDetectors.detectPeaksFromCurve — see that
   * function's doc comment for the algorithm and the candidateIndices param.
   * @package
   */
  _detectPeaksFromCurve(
    cleanVals,
    times,
    params,
    oldLabels,
    oldExcluded,
    candidateIndices = null,
  ) {
    return this._keepConnectedPeaks(
      PeakDetectors.detectPeaksFromCurve(
        cleanVals,
        times,
        this.sampleRate,
        params,
        oldLabels,
        oldExcluded,
        candidateIndices,
        this._peakDetectionCtx(),
      ),
    );
  }

  /**
   * Leaves out the peaks inside a sensor-disconnect stretch (the cuffs off,
   * or the jump as they go back on): those are not responses. Every detector
   * hands its peaks through here, so the graph, map, tables, places and
   * collective map never see them. With "Repair Sensor Disconnects" on, the
   * middle stretches are already bridged; the ones at either end are not.
   * @param {Array<GSRPeak>} peaks
   * @returns {Array<GSRPeak>}
   * @private
   */
  _keepConnectedPeaks(peaks) {
    const mask = this.gsrConnectedMask;
    return mask ? peaks.filter((p) => mask[p.index] === 1) : peaks;
  }

  /**
   * Bundles the analyzer state the peak_shape.mjs / peak_detectors.mjs pure
   * modules need but don't own themselves: the filtered series (noise-floor
   * estimation) and a bound reference to this._topographicProminence (not
   * the module's own implementation directly) so tests that stub
   * _topographicProminence to count sweeps still see every call made from
   * inside the detectors.
   * @private
   */
  _peakDetectionCtx() {
    return {
      filtered: this.filtered,
      topographicProminence: (v) => this._topographicProminence(v),
    };
  }

  /**
   * Pre-compute global Y-ranges
   */
  _buildDisplayCache() {
    // Global Y-range per curve — used when view covers >40 % of data.
    // raw, and the six pooled series (filtered/tonic/phasic/em_fog etc.), had
    // their range computed as a by-product of the fill loop in
    // _ensureSeriesPool() / _fillSeries(); only the threshold-dependent metric
    // curves, rebuilt fresh every analyze() by their own functions, are
    // scanned here.
    this._globalRange = {};
    if (this._rawGlobalRange) this._globalRange.raw = this._rawGlobalRange;
    for (const key of ['filtered', 'tonic', 'phasic']) {
      const r = this._seriesRange[key];
      if (r) this._globalRange[key] = r;
    }
    for (const key of ['peakDensity', 'triIndex']) {
      const arr = this[key];
      if (!arr || arr.length === 0) continue;
      this._globalRange[key] = seriesMinMax(arr);
    }
    if (this._hasAnalyzed && this.raw.length > 0) {
      Object.defineProperty(this._globalRange, 'edasymp', {
        enumerable: true,
        configurable: true,
        get: () => {
          const arr = this.edasymp;
          if (!arr || arr.length === 0) return undefined;
          if (this._lazyOverrides && 'edasymp' in this._lazyOverrides) {
            return seriesMinMax(arr, true);
          }
          return this._edasympCache?.range || seriesMinMax(arr, true);
        },
      });
    }
    if (this._wasDeconv) {
      for (const key of [
        'phasicAUC',
        'arousalIndex',
        'phasicDriver',
        'responseDynamics',
      ]) {
        const arr = this[key];
        if (!arr || arr.length === 0) continue;
        this._globalRange[key] = seriesMinMax(arr);
      }
    } else if (this._prefixCache) {
      if (this._prefixCache.aucRange)
        this._globalRange.phasicAUC = this._prefixCache.aucRange;
      if (this._prefixCache.aiRange)
        this._globalRange.arousalIndex = this._prefixCache.aiRange;
    }
    if (this._seriesRange.em_fog)
      this._globalRange.em_fog = this._seriesRange.em_fog;

    // Timeline waveform: sub-sampled from raw in _ensureSeriesPool() (raw-only).
    this._timelinePoints = this._timelinePointsCache || [];

    // Timeline peak positions as fraction of total duration (exclude excluded peaks)
    this._timelinePeakPct = [];
    if (this.peaks.length > 0 && this.raw.length > 0) {
      const totalDur = this.raw[this.raw.length - 1].time - this.raw[0].time;
      if (totalDur > 0) {
        this._timelinePeakPct = this.peaks
          .filter((pk) => !pk.excluded)
          .map((pk) => pk.time / totalDur);
      }
    }
  }

  /** Set the Response delay (s) this walk is shown at; see response_delay.mjs. */
  setResponseDelay(s) {
    this.responseDelay = ResponseDelay.normalise(s);
  }

  /** Where reading i goes: the position `responseDelay` s earlier, or null. */
  placeOf(i) {
    return ResponseDelay.placeOf(this, i);
  }

  /** The place row reading i is paired with, or −1. */
  placeRowOf(i) {
    return ResponseDelay.placeRowOf(this, i);
  }

  /** The reading place row j shows (`responseDelay` s later), or −1. */
  readingAt(j) {
    return ResponseDelay.readingAt(this, j);
  }

  /**
   * The hotspots, chosen from the current peaks on the current smoothed path
   * the first time they are asked for, and again whenever either changes.
   * They don't depend on the Response delay, so moving the slider never
   * changes which peaks are hotspots.
   */
  get memorableEvents() {
    if (
      !this._hotspots ||
      this._hotspotsPeaks !== this.peaks ||
      this._hotspotsPath !== this._pathKey
    ) {
      this._hotspots = this._selectMemorableEvents(this._hotspotParams);
      this._hotspotsPeaks = this.peaks;
      this._hotspotsPath = this._pathKey;
    }
    return this._hotspots;
  }

  set memorableEvents(events) {
    this._hotspots = events;
    this._hotspotsPeaks = this.peaks;
    this._hotspotsPath = this._pathKey;
  }

  /**
   * Build the "hotspot" subset of this.peaks — the biggest SCRs, spread out
   * on the ground so no two crowd the same spot on the map.
   *
   * Ranking is by response magnitude, descending — and magnitude means whatever
   * the active detector selected peaks by:
   *   - Prominence detector: topographic PROMINENCE. Every kept peak cleared a
   *     prominence gate, so prominence is the comparable size metric and the
   *     one that mode identifies peaks on.
   *   - Full-scan (default) and deconvolution: trough-to-peak AMPLITUDE. These
   *     select by amplitude, and a large real SCR can have near-zero
   *     topographic prominence (a crest micro-wiggle splits its apex; it rides
   *     the up-slope of a bigger later response; it sits on an elevated busy
   *     stretch). Full-scan DOES stamp a `prominence` field, but only as a
   *     reported "isolated vs part of a burst" hint — ranking by it would sink
   *     exactly the big rising-edge / compound events full-scan exists to keep.
   * salienceScore (amplitude/slope/SNR blend) is still computed per peak for
   * the peaks table but does not drive this.
   *
   * Count target is percentile-based: top HOTSPOT_PERCENTILE of active
   * (non-excluded) peaks, at least 1 — not a fixed score cutoff, which scales
   * with peak count rather than staying a small curated set. 2% was picked
   * from real-track yields; treat it as a tunable starting point.
   *
   * Spatial spacing: walking the magnitude-ranked list, a candidate is skipped
   * if it falls within MEMORABLE_EVENTS.MIN_SEPARATION_M of an already-selected
   * hotspot, measured where the peak was recorded (Response delay 0), so the
   * choice doesn't change with the slider. The biggest response in any
   * neighbourhood wins its spot. A spatially compact recording (a short loop walked repeatedly) can therefore
   * yield fewer than the percentile target — intended: better a handful of
   * distinct places than twenty markers on one corner.
   *
   * Only peaks with a place at every Response delay the walk can be shown at
   * compete (ResponseDelay.placedAtEveryDelay), and the count target is a
   * percentile of those: a hotspot can't vanish off the route while the
   * slider is dragged, and a peak with no position (GPS warm-up, after the
   * last fix) neither is one nor counts towards how many.
   *
   * @param {GSRParams} params - Analysis params (may carry hotspotPercentile).
   * @returns {Array<GSRPeak>} Selected peak objects, biggest-amplitude first.
   * @private
   */
  _selectMemorableEvents(params) {
    const ME = GSR_CONST.MEMORABLE_EVENTS;
    // Rank by the metric the active detector actually selects peaks on:
    // prominence only in prominence mode, trough-to-peak amplitude otherwise
    // (full-scan default + deconvolution). Full-scan stamps `prominence` as a
    // reported field, so keying off its mere presence would rank by it too —
    // and drop large, low-prominence SCRs (crest wiggle, rising-edge, burst
    // summits) out of the hotspot set.
    const magnitude = params?.usePeakProminence
      ? (p) => (p.prominence != null ? p.prominence : p.amplitude)
      : (p) => p.amplitude;
    const placed = [];
    for (const p of this.peaks) {
      if (p.excluded || !ResponseDelay.placedAtEveryDelay(this, p.index)) {
        continue;
      }
      placed.push({ p, coords: this.getCoordinates(p.index) });
    }
    placed.sort(
      (a, b) => magnitude(b.p) - magnitude(a.p) || a.p.time - b.p.time,
    );
    if (placed.length === 0) return [];

    const percentile =
      params && params.hotspotPercentile != null
        ? params.hotspotPercentile
        : ME.HOTSPOT_PERCENTILE;
    const targetCount = Math.max(1, Math.round(placed.length * percentile));
    const minSepM = ME.MIN_SEPARATION_M != null ? ME.MIN_SEPARATION_M : 0;

    const selected = [];
    const selectedCoords = [];
    for (const { p, coords } of placed) {
      if (selected.length >= targetCount) break;
      if (
        minSepM > 0 &&
        selectedCoords.some(
          (c) =>
            GeoUtils.haversineMeters(c.lat, c.lon, coords.lat, coords.lon) <
            minSepM,
        )
      ) {
        continue;
      }
      selected.push(p);
      selectedCoords.push(coords);
    }
    return selected;
  }

  /**
   * Snapshot the labels and exclusion flags of the current peaks, by sample,
   * so a peak that is found on the same sample again keeps them. The
   * time-keyed stores (_userPeakLabels, _userPeakExclusions) are then applied
   * once detection finishes and cover peaks that moved. Called at the top of
   * every detector (_runPeakDetector / _runDeconvolutionPipeline) before
   * this.peaks is cleared.
   *
   * Each labelled peak's store entry is moved to the peak's current time, so
   * a label follows its peak as settings change. It is moved, not copied: a
   * copy left the old entry behind as a second, hidden label that was saved
   * with the file and could attach to a neighbouring peak.
   *
   * @returns {{ oldLabels: Map<number,string>, oldExcluded: Set<number> }}
   * @package
   */
  _preserveLabelsAndExclusions() {
    const oldLabels = new Map();
    const oldExcluded = new Set();
    const storeKeyOf = new Map();
    for (const [t, pk] of this._matchLabelEntriesToPeaks()) {
      storeKeyOf.set(pk, t);
    }
    for (const pk of this.peaks) {
      if (pk.label?.trim()) {
        const oldKey = storeKeyOf.get(pk);
        if (oldKey !== undefined) this._userPeakLabels.delete(oldKey);
        this.setPeakLabel(pk.time, pk.label);
        oldLabels.set(pk.index, pk.label);
      }
      if (pk.excluded) oldExcluded.add(pk.index);
    }
    return { oldLabels, oldExcluded };
  }

  /**
   * Topographic prominence sweep — delegates to PeakDetectors. Kept as a
   * real instance method (not a bare module call at each call site) so
   * tests can stub it to count/inspect sweeps per analyze() call.
   *
   * The answer depends only on the values, and a peak-slider move leaves the
   * phasic signal as it was, so the last answer is kept and a copy handed
   * back while the values match exactly (Object.is: NaN matches NaN, 0 never
   * matches -0). The sweep sorts every sample, so this saves most of a
   * re-analysis when only a peak setting changed.
   * @private
   */
  _topographicProminence(vals) {
    const memo = this._prominenceMemo;
    if (memo && memo.vals.length === vals.length) {
      let same = true;
      for (let i = 0; i < vals.length; i++) {
        if (!Object.is(memo.vals[i], vals[i])) {
          same = false;
          break;
        }
      }
      if (same) return memo.prom.slice();
    }
    const prom = PeakDetectors.topographicProminence(vals);
    this._prominenceMemo = {
      vals: Float64Array.from(vals),
      prom: prom.slice(),
    };
    return prom;
  }

  /**
   * Run one of the phasic-only detectors over this.phasic and keep the
   * labels and exclusions of peaks found again:
   * PeakDetectors.detectPeaksFullScan (the default) or
   * PeakDetectors.detectPeaksByProminence (params.usePeakProminence). See
   * those functions' doc comments for the algorithms.
   * @param {Function} detect - one of the two PeakDetectors functions.
   * @param {GSRParams} params - Analysis params (peakThreshold, shapeMinSnr, minPeakQuality).
   * @private
   */
  _runPeakDetector(detect, params) {
    const { oldLabels, oldExcluded } = this._preserveLabelsAndExclusions();
    this.peaks = this._keepConnectedPeaks(
      detect(
        this.phasic,
        this.sampleRate,
        params,
        oldLabels,
        oldExcluded,
        this._peakDetectionCtx(),
      ),
    );
    this._assignLabelsToPeaks(this.peaks);
    this._assignExclusionsToPeaks();
  }

  /**
   * Continuous Temporal Peak Density (Non-Specific SCR Frequency), in
   * peaks/minute. Delegates to AnalyzerStats.computeTemporalPeakDensity —
   * see that function's doc comment for the KDE method.
   * @param {number|null} windowSizeSec - Spotlight time window in seconds (default: GSR_CONST.TEMPORAL_PEAK_DENSITY.windowSizeSec || 60)
   * @returns {Array<{time: number, val: number}>}
   */
  computeTemporalPeakDensity(windowSizeSec = null) {
    return AnalyzerStats.computeTemporalPeakDensity(
      this.phasic,
      this.peaks,
      windowSizeSec,
    );
  }

  /**
   * Sliding-window phasic integral, in µS·s. Delegates to
   * AnalyzerStats.computePhasicAUC, then applies its returned `isISCR` flag
   * to this.phasicAUCIsISCR (drives the UI label) — see that function's doc
   * comment for the ISCR-vs-phasic-response distinction.
   * @param {number} windowSizeSec - Temporal window width in seconds (default: 30)
   */
  computePhasicAUC(windowSizeSec = 30) {
    const { series, isISCR } = AnalyzerStats.computePhasicAUC(
      this.phasic,
      this.sampleRate,
      this._wasDeconv,
      this.phasicDriver,
      windowSizeSec,
    );
    this.phasicAUCIsISCR = isISCR;
    return series;
  }

  /**
   * Combined Arousal Index — a weighted, per-participant z-scored blend of
   * tonic baseline (SCL) and phasic AUC. Delegates to
   * AnalyzerStats.computeCombinedArousalIndex — see that function's doc
   * comment for the weighting rationale.
   * @param {number} wTonic - Weight for tonic SCL component (default: 0.3)
   * @param {number} wPhasic - Weight for phasic AUC component (default: 0.7)
   * @param {Array|null} precomputedAUC - Optional already-computed phasicAUC array
   *   (same 30 s window). When supplied by analyze(), skips the redundant
   *   computePhasicAUC(30) call.
   * @param {{first:number,last:number}|null} [range] - rows the mean/std are
   *   taken from (default: all).
   */
  computeCombinedArousalIndex(
    wTonic = 0.3,
    wPhasic = 0.7,
    precomputedAUC = null,
    range = null,
  ) {
    const auc = precomputedAUC || this.computePhasicAUC(30);
    return AnalyzerStats.computeCombinedArousalIndex(
      this.tonic,
      this.phasic,
      auc,
      wTonic,
      wPhasic,
      range,
      this.gsrConnectedMask,
    );
  }

  /**
   * Tri Index — a weighted, per-participant z-scored blend of tonic
   * baseline, phasic AUC and temporal peak density. Delegates to
   * AnalyzerStats.computeTriIndex — see that function's doc comment for the
   * default weighting.
   * @param {number} wTonic - Weight for tonic SCL component (default: 0.10)
   * @param {number} wPhasic - Weight for phasic AUC component (default: 0.45)
   * @param {number} wDensity - Weight for temporal peak density component (default: 0.45)
   * @param {Array|null} precomputedAUC - Optional already-computed phasicAUC array
   * @param {Array|null} precomputedDensity - Optional already-computed peakDensity array
   * @param {{first:number,last:number}|null} [range] - rows the mean/std are
   *   taken from (default: all).
   * @returns {Array<{time: number, val: number}>}
   */
  computeTriIndex(
    wTonic = 0.1,
    wPhasic = 0.45,
    wDensity = 0.45,
    precomputedAUC = null,
    precomputedDensity = null,
    range = null,
  ) {
    const auc = precomputedAUC || this.computePhasicAUC(30);
    const density = precomputedDensity || this.computeTemporalPeakDensity();
    return AnalyzerStats.computeTriIndex(
      this.tonic,
      this.phasic,
      auc,
      density,
      wTonic,
      wPhasic,
      wDensity,
      range,
      this.gsrConnectedMask,
    );
  }

  /**
   * Whether the heart/step ripple results are already computed for the current
   * raw/repaired signal (used to decide whether the UI stat card can show
   * immediately or fill in after first paint).
   */
  hasHeartRateReady() {
    if (this._lazyOverrides && 'heartSummary' in this._lazyOverrides) {
      return true;
    }
    const cache = this._heartCache;
    return Boolean(
      this._hasAnalyzed &&
        cache &&
        cache.raw === this.raw &&
        cache.n === this.raw.length &&
        cache.vals === this._rawInputVals,
    );
  }

  _lazyRawVals() {
    if (!this._hasAnalyzed || this.raw.length === 0) return null;
    if (this._rawInputVals) return this._rawInputVals;
    return this._rawValsPool?.length === this.raw.length
      ? this._rawValsPool
      : null;
  }

  get edasymp() {
    if (this._lazyOverrides && 'edasymp' in this._lazyOverrides) {
      return this._lazyOverrides.edasymp;
    }
    const vals = this._lazyRawVals();
    return vals ? this._computeEDASymp(vals) : [];
  }
  set edasymp(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.edasymp = val;
  }

  _ensureHeartCacheField(field, fallback) {
    if (this._lazyOverrides && field in this._lazyOverrides) {
      return this._lazyOverrides[field];
    }
    const vals = this._lazyRawVals();
    if (!vals) return fallback;
    const cache = this._computeHeartRate(vals);
    return cache ? cache[field] : fallback;
  }

  get heartRate() {
    return this._ensureHeartCacheField('heartRate', []);
  }
  set heartRate(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.heartRate = val;
  }

  get heartSummary() {
    return this._ensureHeartCacheField('heartSummary', null);
  }
  set heartSummary(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.heartSummary = val;
  }

  get stepRate() {
    return this._ensureHeartCacheField('stepRate', []);
  }
  set stepRate(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.stepRate = val;
  }

  get stepSummary() {
    return this._ensureHeartCacheField('stepSummary', null);
  }
  set stepSummary(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.stepSummary = val;
  }

  get motionSummary() {
    if (!this.hasMotionData || !this.raw || this.raw.length === 0) return null;
    return GpsPipeline.getMotion(this, this.raw);
  }

  /**
   * Per-sample dynamic acceleration `(|a| - 1 g) * 1000` in mg for the Motion
   * graph view (NaN where motion readings are missing). Cached on raw identity.
   */
  get motion() {
    if (!this.hasMotionData || !this.raw || this.raw.length === 0) return [];
    const cache = this._motionSeriesCache;
    if (cache && cache.raw === this.raw && cache.len === this.raw.length) {
      return cache.series;
    }
    const summary = GpsPipeline.getMotion(this, this.raw);
    if (!summary) return [];
    const n = this.raw.length;
    const series = new Array(n);
    for (let i = 0; i < n; i++) {
      series[i] = {
        time: this.raw[i].time,
        val: summary.valid[i] ? (summary.amagG[i] - 1) * 1000 : NaN,
      };
    }
    this._motionSeriesCache = { raw: this.raw, len: n, series };
    return series;
  }

  /**
   * Per-sample 5 s physical effort (Mean Amplitude Deviation of |a|, in mg)
   * for the Motion graph view (NaN where motion readings are missing).
   */
  get motionEffort() {
    if (!this.hasMotionData || !this.raw || this.raw.length === 0) return [];
    const cache = this._motionEffortCache;
    if (cache && cache.raw === this.raw && cache.len === this.raw.length) {
      return cache.series;
    }
    const summary = GpsPipeline.getMotion(this, this.raw);
    if (!summary?.madMg) return [];
    const n = this.raw.length;
    const series = new Array(n);
    for (let i = 0; i < n; i++) {
      series[i] = {
        time: this.raw[i].time,
        val: summary.madMg[i],
      };
    }
    this._motionEffortCache = { raw: this.raw, len: n, series };
    return series;
  }

  get movementJolts() {
    if (this._lazyOverrides && 'movementJolts' in this._lazyOverrides) {
      return this._lazyOverrides.movementJolts;
    }
    const vals = this._lazyRawVals();
    return vals ? this._computeMovementJolts(vals) : [];
  }
  set movementJolts(val) {
    if (!this._lazyOverrides) this._lazyOverrides = {};
    this._lazyOverrides.movementJolts = val;
  }

  /**
   * EDASymp (0.045–0.25 Hz spectral sympathetic index) — Posada-Quintero &
   * Chon (2016), computed by the pure SpectralEDA module (spectral_eda.mjs).
   *
   * Runs on the raw (pre-filter) µS signal so it is independent of the
   * median / low-pass / tonic / detector sliders — a standalone spectral
   * metric, not a by-product of the decomposition. It still reads
   * `rawInputVals` (the disconnect-repaired series when that toggle is on)
   * rather than the pristine pool directly: an unbridged dropout is a sharp
   * step to and from the open-circuit floor, and Welch windowing would smear
   * that broadband transient across every frequency bin in any window that
   * overlaps it, corrupting the 0.045–0.25 Hz sympathetic band for the whole
   * window, not just the dropout's own samples. Because it depends on that
   * input (and sample rate), the per-sample series is cached keyed on raw
   * identity + length + which vals array fed it, so slider drags don't
   * re-run the Welch windowing, but toggling disconnect repair does.
   * @private
   */
  _computeEDASymp(rawInputVals) {
    const n = this.raw.length;
    if (n === 0) return [];

    const cache = this._edasympCache;
    if (
      cache &&
      cache.raw === this.raw &&
      cache.n === n &&
      cache.vals === rawInputVals
    ) {
      return cache.edasymp;
    }

    const cfg = GSR_CONST.EDASYMP;
    const times = new Float64Array(n);
    for (let i = 0; i < n; i++) times[i] = this.raw[i].time;
    const series = SpectralEDA.computeSeries(
      rawInputVals,
      times,
      this.sampleRate,
      {
        windowSec: cfg.windowSec,
        hopSec: cfg.hopSec,
      },
    );
    const edasymp = SpectralEDA.mapToSamples(series, times);
    this._edasympCache = {
      raw: this.raw,
      n,
      vals: rawInputVals,
      edasymp,
      range: seriesMinMax(edasymp, true),
    };
    return edasymp;
  }
  /**
   * Pulse rate and step rate (HeartRate, heart_rate.mjs). Reads the same
   * disconnect-repaired input as EDASymp, for the same reason: a dropout's
   * step would swamp the spectrum. With the Cardputer's motion sensor, steps
   * come from it and the pulse is looked for only where the device was
   * still; without it, GPS speed decides, and the ripple is read as
   * footsteps where the walker is moving and as the pulse everywhere else.
   * Cached on raw identity + length + input array.
   * @private
   */
  _computeHeartRate(rawInputVals) {
    const n = this.raw.length;
    const cache = this._heartCache;
    if (
      cache &&
      cache.raw === this.raw &&
      cache.n === n &&
      cache.vals === rawInputVals
    ) {
      return cache;
    }
    const times = new Float64Array(n);
    const speed = new Float64Array(n);
    let anySpeed = false;
    for (let i = 0; i < n; i++) {
      const d = this.raw[i];
      times[i] = d.time;
      const kts = d.hasGps ? d.speedKts : NaN;
      speed[i] = Number.isFinite(kts) ? kts * GeoUtils.KNOTS_TO_MS : NaN;
      if (Number.isFinite(speed[i])) anySpeed = true;
    }
    const motion = this.hasMotionData
      ? GpsPipeline.getMotion(this, this.raw)
      : null;
    const r = HeartRate.analyse(rawInputVals, times, this.sampleRate, {
      speedMps: anySpeed ? speed : null,
      motion,
    });
    const heartRate = new Array(n);
    const stepRate = new Array(n);
    for (let i = 0; i < n; i++) {
      heartRate[i] = { time: times[i], val: r.bpm[i] };
      stepRate[i] = { time: times[i], val: r.steps.bpm[i] };
    }
    this._heartCache = {
      raw: this.raw,
      n,
      vals: rawInputVals,
      heartRate,
      heartSummary: r.summary,
      stepRate,
      stepSummary: r.steps.summary,
    };
    return this._heartCache;
  }

  /**
   * Movement-jolt stretches (MovementJolts, movement_jolts.mjs). Reads the same
   * input as the heart views and skips rows where the cuffs were off.
   * Cached on raw identity + length + input array.
   * @private
   */
  _computeMovementJolts(rawInputVals) {
    const n = this.raw.length;
    const cache = this._movementJoltsCache;
    if (
      cache &&
      cache.raw === this.raw &&
      cache.n === n &&
      cache.vals === rawInputVals &&
      cache.hasMotion === this.hasMotionData
    ) {
      return cache.spans;
    }
    const times = new Float64Array(n);
    for (let i = 0; i < n; i++) times[i] = this.raw[i].time;
    const motion = this.hasMotionData
      ? GpsPipeline.getMotion(this, this.raw)
      : null;
    const spans = MovementJolts.find(
      rawInputVals,
      times,
      this.sampleRate,
      this.gsrConnectedMask,
      motion,
    );
    this._movementJoltsCache = {
      raw: this.raw,
      n,
      vals: rawInputVals,
      hasMotion: this.hasMotionData,
      spans,
    };
    return spans;
  }

  /**
   * Track-level summary statistics. Delegates to AnalyzerStats.getStats.
   */
  getStats() {
    return AnalyzerStats.getStats(
      this.raw,
      this.tonic,
      this.peaks,
      this.phasicAUC,
      this.gsrDisconnectSpans || [],
    );
  }

  /**
   * Export the current analysis state as a CSV string, including a header
   * comment preserving recording start time and filter/GPS params for
   * re-import. Delegates to AnalyzerExport.toCSV.
   */
  exportToCSV(params, gpsParams) {
    return AnalyzerExport.toCSV(
      {
        raw: this.raw,
        filtered: this.filtered,
        tonic: this.tonic,
        phasic: this.phasic,
        peaks: this.peaks,
        hiddenLabels: this.hiddenPeakLabels(),
        hiddenExclusions: this.hiddenPeakExclusions(),
        filteredGps: this.filteredGps,
        isEnriched: this.isEnriched,
        recordingStartTime: this.recordingStartTime,
        deviceHeaderLines: this.deviceHeaderLines,
        responseDelay: this.responseDelay,
      },
      params,
      gpsParams,
    );
  }

  /**
   * Calculate EM Fog Index (0-100) from RSSI readings across Sub-GHz bands.
   * Delegates to em_fog.mjs — the single source of truth, also reached
   * directly by GSRCSVParser.parse() for its dynamic EM-fog fallback.
   */
  static calcEmFog(row, bandFloors = null) {
    return calcEmFog(row, bandFloors);
  }
}
