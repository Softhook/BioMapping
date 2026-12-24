// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * CSV export for GSRAnalyzer. Pure: the analyzer's series
 * state is passed in as a plain `state` object rather than read off `this`.
 * GSRAnalyzer keeps a thin instance wrapper (`exportToCSV`) that builds
 * `state` from `this.*` and delegates here.
 */
import { GSR_CONST } from '../core/constants.mjs';
import { GSRCSVParser } from './csv_parser.mjs';
import { SUB_GHZ_BANDS } from './em_fog.mjs';
import { StatsMath } from './stats_math.mjs';

export const AnalyzerExport = {
  /**
   * @param {object} state
   * @param {Array<GSRRow>} state.raw
   * @param {Array<{val:number}>} state.filtered
   * @param {Array<{val:number}>} state.tonic
   * @param {Array<{val:number}>} state.phasic
   * @param {Array<GSRPeak>} state.peaks
   * @param {Array<{time:number, label:string}>} [state.hiddenLabels] - Labels on peaks the current settings don't find.
   * @param {Array<{time:number}>} [state.hiddenExclusions] - Exclusions on peaks the current settings don't find.
   * @param {Array<{lat:number,lon:number}>|null} state.filteredGps
   * @param {boolean} state.isEnriched
   * @param {number} state.recordingStartTime
   * @param {Array<string>} [state.deviceHeaderLines] - Device metadata lines from the source file.
   * @param {number} [state.responseDelay] - Response delay (s) the walk was shown at.
   * @param {GSRParams} [params] - Filter params, echoed into a header comment for re-import.
   * @param {GSRGpsParams} [gpsParams] - GPS filter params, echoed into a header comment for re-import.
   * @returns {string}
   */
  toCSV(state, params, gpsParams) {
    const {
      raw,
      filtered,
      tonic,
      phasic,
      peaks,
      hiddenLabels = [],
      hiddenExclusions = [],
      filteredGps,
      isEnriched,
      recordingStartTime,
      deviceHeaderLines = [],
      responseDelay = 0,
    } = state;

    if (raw.length === 0) return '';

    // Guard: if analysis hasn't been run, filtered/tonic/phasic are empty
    if (filtered.length === 0 || tonic.length === 0 || phasic.length === 0) {
      return '';
    }

    const hasFilteredGps = filteredGps && filteredGps.length === raw.length;
    const motionCols = GSR_CONST.MOTION_COLUMNS;
    let hasGpsQuality = false;
    let hasGpsPositions = false;
    let hasEmFog = false;
    let hasMotion = false;
    let hasNdvi = false;
    const bandActive = SUB_GHZ_BANDS.map(() => false);
    let remaining = 5 + SUB_GHZ_BANDS.length;
    for (let i = 0; i < raw.length && remaining > 0; i++) {
      const d = raw[i];
      if (
        !hasGpsQuality &&
        (!isNaN(d.hdop) ||
          !isNaN(d.pdop) ||
          !isNaN(d.hacc) ||
          !isNaN(d.speedKts) ||
          !isNaN(d.course) ||
          d.fixType ||
          d.sats)
      ) {
        hasGpsQuality = true;
        remaining--;
      }
      if (
        !hasGpsPositions &&
        (Number.isFinite(d.lat) || Number.isFinite(d.lon))
      ) {
        hasGpsPositions = true;
        remaining--;
      }
      for (let b = 0; b < SUB_GHZ_BANDS.length; b++) {
        if (!bandActive[b] && !isNaN(d[SUB_GHZ_BANDS[b].prop])) {
          bandActive[b] = true;
          remaining--;
        }
      }
      if (!hasEmFog && !isNaN(d.em_fog)) {
        hasEmFog = true;
        remaining--;
      }
      if (
        !hasMotion &&
        motionCols.some(
          (c) => typeof d[c.field] === 'number' && !isNaN(d[c.field]),
        )
      ) {
        hasMotion = true;
        remaining--;
      }
      if (
        !hasNdvi &&
        ((typeof d.ndvi === 'number' && !isNaN(d.ndvi)) ||
          (typeof d.ndvi_50m === 'number' && !isNaN(d.ndvi_50m)))
      ) {
        hasNdvi = true;
        remaining--;
      }
    }
    const activeBands = SUB_GHZ_BANDS.filter((_, b) => bandActive[b]);
    const hasRf = activeBands.length > 0 || hasEmFog;

    // Preserve recording start time and configurations for re-import
    let csv = `# RecordingStartTime:${recordingStartTime}\n`;
    // Device metadata (calibration, band floors, device/chip IDs) carried over
    // verbatim. The integrity bracket is not: this file is no longer the
    // unmodified recording it vouched for.
    for (const line of deviceHeaderLines) csv += `${line}\n`;
    if (params) {
      csv += `# FilterParams:${JSON.stringify(params)}\n`;
    }
    if (gpsParams) {
      csv += `# GpsFilterParams:${JSON.stringify(gpsParams)}\n`;
    }
    // For the record only: the rows below are never shifted (times are when
    // each reading was taken, positions where it was taken), so a reload
    // applies the project's own delay once, not twice.
    csv += `# ResponseDelay:${responseDelay}\n`;
    csv +=
      'Time (s),Raw Conductance (uS),Filtered Conductance (uS),Tonic Baseline (uS),Phasic Response (uS),IsPeak,PeakAmplitude,PeakLabel,PeakExcluded,Latitude,Longitude';
    if (hasFilteredGps) {
      // Named "Pre-Kalman", not "Raw" — a header containing "raw" collides with
      // GSR_KEYWORDS ('raw' is a GSR-column keyword, checked before lat/lon
      // detection in parseCSV), which silently swallows the column into the
      // gsr_raw branch and makes it unrecoverable on reimport. The columns
      // hold the raw fix coordinates, before the Kalman filter.
      csv += ',Pre-Kalman Latitude,Pre-Kalman Longitude';
    }
    if (hasGpsQuality) {
      csv += ',hdop,pdop,hacc_m,fix_type,sats,speed_kts,course_deg';
    }
    if (hasGpsQuality || hasGpsPositions) {
      csv += ',is_gps_fix';
    }
    if (hasRf) {
      for (const b of activeBands) csv += `,${b.prop}`;
      if (hasEmFog) csv += ',em_fog';
    }
    if (hasMotion) {
      for (const c of motionCols) csv += `,${c.field}`;
    }
    // Environment columns (see GSRCSVParser.OSM_COLUMNS / NDVI_COLUMNS).
    const envCols = [
      ...(isEnriched ? GSRCSVParser.OSM_COLUMNS : []),
      ...(hasNdvi ? GSRCSVParser.NDVI_COLUMNS : []),
    ];
    for (const c of envCols) csv += `,${c.field}`;
    csv += '\n';
    const envCell = (c, v) => {
      if (c.kind === 'categorical') return v ? GSRCSVParser._csvEscape(v) : '';
      if (v === null || isNaN(v)) return '';
      return c.kind === 'binary' ? v.toString() : v.toFixed(c.digits);
    };

    // Build O(1) peak lookup map (avoid O(n²) .find() inside the loop)
    const peakByIndex = new Map();
    for (let pi = 0; pi < peaks.length; pi++) {
      peakByIndex.set(peaks[pi].index, peaks[pi]);
    }

    // Labels and exclusions whose peak isn't detected under the current
    // settings go on the nearest row free for them (IsPeak 0) so saving keeps
    // them; re-import reads PeakLabel / PeakExcluded on any row.
    const nearestFreeRow = (time, taken) => {
      const lo = StatsMath.findClosestTimeIndex(raw, time);
      for (let d = 0; d < raw.length; d++) {
        if (lo + d < raw.length && !taken(lo + d)) return lo + d;
        if (lo - d >= 0 && !taken(lo - d)) return lo - d;
      }
      return -1;
    };
    const hiddenLabelByRow = new Map();
    for (const { time, label } of hiddenLabels) {
      const row = nearestFreeRow(
        time,
        (i) => hiddenLabelByRow.has(i) || !!peakByIndex.get(i)?.label?.trim(),
      );
      if (row !== -1) hiddenLabelByRow.set(row, label);
    }
    const hiddenExcludedRows = new Set();
    for (const { time } of hiddenExclusions) {
      const row = nearestFreeRow(
        time,
        (i) => hiddenExcludedRows.has(i) || peakByIndex.has(i),
      );
      if (row !== -1) hiddenExcludedRows.add(row);
    }

    const fmt = (v, d) =>
      v !== null && v !== undefined && !isNaN(v) ? v.toFixed(d) : '';

    for (let i = 0; i < raw.length; i++) {
      let isPeak = 0;
      let peakAmp = '';
      let peakLabel = '';
      let peakExcluded = '';

      const peak = peakByIndex.get(i);
      if (peak) {
        isPeak = 1;
        peakAmp = peak.amplitude.toFixed(4);
        peakLabel = peak.label || '';
        peakExcluded = peak.excluded ? '1' : '0';
      } else {
        peakLabel = hiddenLabelByRow.get(i) || '';
        if (hiddenExcludedRows.has(i)) peakExcluded = '1';
      }

      let latVal = raw[i].lat;
      let lonVal = raw[i].lon;
      let rawLatVal = NaN;
      let rawLonVal = NaN;

      if (hasFilteredGps) {
        rawLatVal = latVal;
        rawLonVal = lonVal;
        latVal = filteredGps[i].lat;
        lonVal = filteredGps[i].lon;
      }

      const latStr = fmt(latVal, 7);
      const lonStr = fmt(lonVal, 7);
      const rawLatStr = fmt(rawLatVal, 7);
      const rawLonStr = fmt(rawLonVal, 7);

      csv +=
        `${raw[i].time.toFixed(3)},` +
        `${raw[i].val.toFixed(4)},` +
        `${filtered[i].val.toFixed(4)},` +
        `${tonic[i].val.toFixed(4)},` +
        `${phasic[i].val.toFixed(4)},` +
        `${isPeak},` +
        `${peakAmp},` +
        `${GSRCSVParser._csvEscape(GSRCSVParser.cleanLabel(peakLabel))},` +
        `${peakExcluded},` +
        `${latStr},` +
        `${lonStr}`;

      if (hasFilteredGps) {
        csv += `,${rawLatStr},${rawLonStr}`;
      }

      if (hasGpsQuality) {
        const r = raw[i];
        // Only genuine fix rows carry real quality metadata; leaving
        // interpolated rows blank prevents re-imported tracks from collapsing
        // the anchor-only Kalman input onto the dense interpolated grid.
        const isFix = !!r._isGpsFix;
        const hdopStr = isFix ? fmt(r.hdop, 2) : '';
        const pdopStr = isFix ? fmt(r.pdop, 2) : '';
        const haccStr = isFix ? fmt(r.hacc, 2) : '';
        const speedKtsStr = isFix ? fmt(r.speedKts, 2) : '';
        const courseStr = isFix ? fmt(r.course, 1) : '';
        const fixTypeStr = isFix ? r.fixType || 0 : '';
        const satsStr = isFix ? r.sats || 0 : '';
        csv += `,${hdopStr},${pdopStr},${haccStr},${fixTypeStr},${satsStr},${speedKtsStr},${courseStr}`;
      }
      if (hasGpsQuality || hasGpsPositions) {
        csv += `,${raw[i]._isGpsFix ? 1 : 0}`;
      }

      if (hasRf) {
        const r = raw[i];
        for (const b of activeBands)
          csv += `,${!isNaN(r[b.prop]) ? r[b.prop].toFixed(1) : ''}`;
        if (hasEmFog) csv += `,${!isNaN(r.em_fog) ? r.em_fog.toFixed(1) : ''}`;
      }

      if (hasMotion) {
        const r = raw[i];
        for (const c of motionCols) {
          const v = r[c.field];
          csv += `,${typeof v === 'number' && !isNaN(v) ? v.toFixed(c.digits) : ''}`;
        }
      }

      for (const c of envCols) csv += `,${envCell(c, raw[i][c.field])}`;
      csv += '\n';
    }
    return csv;
  },
};
