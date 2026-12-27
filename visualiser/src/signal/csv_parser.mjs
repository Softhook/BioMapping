/**
 * CSV parsing engine for the GSR track visualiser — 10 Hz GSR + GPS CSV
 * files (GPS columns empty on rows without a fix) with optional RF/OSM columns.
 *
 * Kept apart from GSRAnalyzer (analyzer.mjs) so the parser can be tested
 * independently of the analysis engine. parse() is stateless and returns a
 * plain result object; the dynamic EM-fog fallback uses em_fog.mjs's
 * calcEmFog (also the source GSRAnalyzer.calcEmFog delegates to).
 *
 * Dependencies: GSR_CONST (constants.mjs) for column-keyword and unit-conversion thresholds; em_fog.mjs's calcEmFog.
 *
 * Standalone — no DOM, no Leaflet, no p5.
 */

import { GSR_CONST } from '../core/constants.mjs';
import { calcEmFog, SUB_GHZ_BANDS } from './em_fog.mjs';
import { detectAndRepairGsrDisconnects } from './gsr_disconnect_repair.mjs';
import { GsrFilter } from './gsr_filter.mjs';
import { detectRfPeakIndices } from './rf_peaks.mjs';

/**
 * Complete a settings object embedded in a CSV (`# FilterParams:` /
 * `# GpsFilterParams:`) from the shipped defaults. A file exported before a
 * setting existed lacks that key; left missing, it would silently hit a
 * detector's internal fallback on import and then inherit whatever the
 * previously open track had on its slider when the user switches to it.
 * Keys the defaults don't know are kept; null/undefined values fall back.
 *
 * @param {*} parsed    - JSON.parse output (anything)
 * @param {object} defaults
 * @returns {object|null} null when `parsed` isn't a plain object
 */
function withDefaults(parsed, defaults) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const out = { ...defaults };
  for (const [k, v] of Object.entries(parsed)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

export const GSRCSVParser = {
  // A lasting offset (docs/findings/time_offsets_review.md, finding 12) smaller than
  // this is left alone.
  OFF_TIME_S: 0.5,
  // How far either side of a row (s) its "settled" clock offset is judged
  // over: a catch-up burst shorter than this is left as it is; an offset that
  // lasts longer is a lasting one and is corrected.
  SETTLE_WINDOW_S: 30,
  // A lasting offset is only judged with at least this much (s) on each side.
  // Nearer the start there is no correction (the start is the reference);
  // nearer the end the last judged correction carries on.
  SETTLE_MIN_S: 5,
  // The walk's starting offset is judged over this much (s) of its start.
  // Kept short so that a hold-up early in the walk can't pass for the start:
  // at most half of it can come after one.
  START_S: 10,

  /**
   * Rebuilds when each row was really recorded, for devices that write
   * tick_dt_ms. The device labels each row one tick (0.1 s) after the last,
   * even when its main loop was held up. tick_dt_ms records the real time
   * between ticks, so the real times can be rebuilt. A row missing from the
   * file (the label jumps a tick) counts as one normal tick.
   *
   * Each row's offset (real time − label) is compared with the walk's
   * starting offset (the median over the first START_S; every file
   * starts with a start-up delay that shifts the whole walk equally, which is
   * harmless). The start is the reference because a hold-up only ever puts
   * the device behind, so everything before the first one is on time.
   *
   * Where the offset has settled at a new level (the median over
   * SETTLE_WINDOW_S either side has moved by more than OFF_TIME_S), the device
   * fell behind and never caught up: those rows' times are corrected by that
   * amount (only forwards). A correction never shrinks by a whole tick from
   * one row to the next, so rows stay in order.
   *
   * The rows of a quick catch-up burst after a hold-up keep their labels:
   * a second or two slightly off, which doesn't matter.
   * @param {Array<{time:number}>} rows - in file order; times corrected in place
   * @param {number[]} tickDts - each row's tick_dt_ms (NaN if blank)
   * @returns {Array<{row:{time:number}, byS:number}>} where each lasting correction
   *   starts, for the notice.
   */
  _fixDeviceTimes(rows, tickDts) {
    const n = rows.length;
    const corrected = [];
    if (n < 2) return corrected;
    const steps = [];
    for (let i = 1; i < n; i++) {
      const d = rows[i].time - rows[i - 1].time;
      if (d > 0) steps.push(d);
    }
    if (!steps.length) return corrected;
    steps.sort((x, y) => x - y);
    const tick = steps[steps.length >> 1];
    const err = new Float64Array(n);
    let real = 0;
    for (let i = 0; i < n; i++) {
      const label = rows[i].time - rows[0].time;
      if (i > 0) {
        const gap = rows[i].time - rows[i - 1].time;
        real += Math.max(0, Math.round(gap / tick) - 1) * tick;
        const dt = tickDts[i];
        real += Number.isFinite(dt) ? dt / 1000 : Math.min(gap, tick);
      }
      err[i] = real - label;
    }
    const W = Math.max(1, Math.round(this.SETTLE_WINDOW_S / tick));
    const startRows = Math.max(1, Math.round(this.START_S / tick));
    const first = Float64Array.from(
      err.subarray(0, Math.min(n, startRows + 1)),
    ).sort();
    const usual = first[first.length >> 1];
    const limit = this.OFF_TIME_S + 1e-6;
    let anyOff = false;
    for (let i = 0; i < n && !anyOff; i++) {
      anyOff = Math.abs(err[i] - usual) > limit;
    }
    if (!anyOff) return corrected;

    // Settled offset: the median over the window either side, kept in a
    // sorted array as the window slides. The window is the same size on both
    // sides (smaller near the ends), so the ends don't lean towards one side.
    const { window: win, insert, remove } = GsrFilter.createSortedWindow();
    const add = (j) => insert(err[j]);
    const drop = (j) => remove(err[j]);
    const hMin = Math.round(this.SETTLE_MIN_S / tick);
    let lo = 0;
    let hi = -1;
    let prevShift = 0;
    for (let i = 0; i < n; i++) {
      const h = Math.min(W, i, n - 1 - i);
      while (hi < i + h) add(++hi);
      while (lo < i - h) drop(lo++);
      while (hi > i + h) drop(hi--);
      const settled = win[win.length >> 1] - usual;
      let shift = settled > limit ? settled : 0;
      if (h < hMin) shift = i < n / 2 ? 0 : prevShift;
      // Never back in time: the label moves on one tick a row, so the
      // correction may shrink by just under a tick at most.
      shift = Math.max(shift, prevShift - 0.99 * tick);
      if (shift && Math.abs(shift - prevShift) > limit) {
        corrected.push({ row: rows[i], byS: shift });
      }
      prevShift = shift;
      if (shift) rows[i].time += shift;
    }
    return corrected;
  },

  /**
   * Rows that share a timestamp (old clock-text files label about ten rows
   * with the same whole second) are spread evenly across their own label's
   * step: up to the next label, but never further than the file's smallest
   * step (1 s for clock text). So no row leaves its own labelled second,
   * however many rows that second holds. Rows in time order; edited in place.
   */
  _spreadSharedTimes(rows) {
    const n = rows.length;
    let step = Infinity;
    for (let i = 1; i < n; i++) {
      const d = rows[i].time - rows[i - 1].time;
      if (d > 0 && d < step) step = d;
    }
    if (!Number.isFinite(step)) {
      // Every row has the same label: fall back to 10 Hz.
      for (let i = 0; i < n; i++) rows[i].time = i * 0.1;
      return;
    }
    for (let i = 0; i < n; ) {
      const t = rows[i].time;
      let end = i + 1;
      while (end < n && rows[end].time === t) end++;
      const span = end < n ? Math.min(rows[end].time - t, step) : step;
      const count = end - i;
      for (let r = 0; r < count; r++) rows[i + r].time = t + (r * span) / count;
      i = end;
    }
  },

  /**
   * Environment columns an enriched export carries, in file order: the OSM
   * metrics (GSR_CONST.OSM_METRICS), then point and 50 m NDVI. `digits` is
   * the decimals written on export; `kind` decides how a cell is read and
   * written (categorical = text, binary = 0/1 integer, else a number).
   * parse() and AnalyzerExport.toCSV() both loop over this list.
   */
  OSM_COLUMNS: GSR_CONST.OSM_METRICS.map((m) => ({
    field: m.field,
    kind: m.kind,
    digits: m.csvDigits,
  })),
  NDVI_COLUMNS: [
    { field: 'ndvi', kind: 'continuous', digits: 3 },
    { field: 'ndvi_50m', kind: 'continuous', digits: 3 },
  ],

  /**
   * Unit stated by a (lower-cased) GSR column header: 'ns' for the
   * firmware's `gsr_raw` (nanosiemens per docs/csv_schema.md) or an explicit
   * nS marker, 'us' for an explicit µS marker (the visualiser's own export
   * writes "Raw Conductance (uS)"), 'ohm' for resistance, or null when the
   * header doesn't say and the caller must guess from magnitude.
   * @param {string} header
   * @returns {'ns'|'us'|'ohm'|null}
   * @private
   */
  _gsrUnitFromHeader(header) {
    const h = (header || '').trim().toLowerCase();
    if (h.includes('resistance') || h.includes('ohm')) return 'ohm';
    if (/\((us|µs|μs)\)|microsiemens/.test(h)) return 'us';
    if (h === 'gsr_raw' || /\(ns\)|nanosiemens/.test(h)) return 'ns';
    return null;
  },

  /**
   * Parse one CSV line into fields, honoring quoted commas and escaped quotes
   * (RFC4180 double-quote escaping).
   * @param {string} line - A single CSV data/header line
   * @returns {string[]} Parsed fields
   * @private
   */
  _parseCsvLine(line) {
    if (line.indexOf('"') === -1) {
      return line.split(',');
    }
    const fields = [];
    let cur = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        fields.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    fields.push(cur);
    return fields;
  },

  /**
   * Peak-label text as stored and exported: trimmed, line breaks folded to
   * spaces. parse() splits on newlines before it handles quotes, so a label
   * with a pasted newline would otherwise split its row in the exported CSV.
   */
  cleanLabel(label) {
    return (label || '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  },

  /**
   * Escape a value for CSV output using RFC4180-style double-quote escaping.
   * @param {*} val - Value to escape (null/undefined -> '')
   * @returns {string}
   * @private
   */
  _csvEscape(val) {
    if (val === null || val === undefined) return '';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  },

  /**
   * CRC32 (reflected, polynomial 0xEDB88320 — the zlib/PNG variant) over a
   * byte sequence. Accepts a string (encoded as UTF-8, matching the bytes
   * the device wrote to the card) or a Uint8Array. Returns an unsigned
   * 32-bit integer. The same CRC the device writes (firmware/core/biomap_format.c
   * biomap_crc32_update); the Live recorder uses it for its trailer too.
   * @param {string|Uint8Array} input
   * @returns {number}
   */
  crc32(input) {
    let table = GSRCSVParser._crc32Table;
    if (!table) {
      table = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
          c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
      }
      GSRCSVParser._crc32Table = table;
    }
    const bytes =
      typeof input === 'string' ? new TextEncoder().encode(input) : input;
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
  },

  /**
   * Verify the integrity bracket the device writes around a clean recording
   * (docs/csv_schema.md "Integrity Bracket"): a "# Integrity: crc32 v1"
   * marker as the first line and a "# End rows:… bytes:… crc32:… …" trailer
   * as the last. Never throws — returns a status the UI surfaces as a tick.
   *
   * @param {string} csvText - Full file contents.
   * @param {boolean} hasMarker - Whether a "# Integrity:" line was seen.
   * @param {number} headerLineCount - Lines before the first data row
   *        (# metadata lines + the column-name line).
   * @returns {{status:('verified'|'incomplete'|'corrupt'|'none'),
   *           detail:string, overflows?:number, flushFails?:number,
   *           endTime?:(number|null)}}
   * @private
   */
  _verifyIntegrity(csvText, hasMarker, headerLineCount) {
    // The firmware's SD logger (and buildLiveCsv) only ever write bare "\n"
    // line endings and no byte-order mark. A file that has since been through
    // a text editor, a spreadsheet round-trip, or a CRLF-converting transfer
    // (email / some cloud-sync clients / copying to a Windows share) comes
    // back with "\r\n" and/or a leading UTF-8 BOM — a transport-layer rewrite
    // that leaves the actual samples untouched. Undo it before hashing so the
    // CRC / byte count / row count describe the bytes the device wrote;
    // genuine content edits still fail the check. parse() already reads the
    // data itself newline-agnostically (it splits on /\r?\n/).
    const trailerIdxBeforeNorm = csvText.lastIndexOf('\n# End ');
    if (!hasMarker && trailerIdxBeforeNorm === -1) {
      return { status: 'none', detail: 'This file carries no integrity data.' };
    }
    if (csvText.charCodeAt(0) === 0xfeff) {
      csvText = csvText.slice(1);
    }
    if (csvText.includes('\r\n')) {
      csvText = csvText.replace(/\r\n/g, '\n');
    }

    const trailerIdx = csvText.lastIndexOf('\n# End ');
    if (trailerIdx === -1) {
      return {
        status: 'incomplete',
        detail:
          'Recording did not stop cleanly — no end marker was written ' +
          '(flat battery, crash, or card removed mid-write). The rows ' +
          'that are present are still usable; the tail may be missing.',
      };
    }

    // The CRC region is every byte up to and including the '\n' that ends
    // the last data row — the device guarantees the trailer starts its own
    // line. Encode as UTF-8 so a non-ASCII device name still hashes to the
    // same bytes the Flipper wrote.
    const region = csvText.slice(0, trailerIdx + 1);
    const regionBytes = new TextEncoder().encode(region);

    let trailerEnd = csvText.indexOf('\n', trailerIdx + 1);
    if (trailerEnd === -1) trailerEnd = csvText.length;
    const trailerLine = csvText.slice(trailerIdx + 1, trailerEnd);

    const tok = (name) => {
      const m = trailerLine.match(
        new RegExp(`(?:^|\\s)${name}:([0-9a-fA-F]+)`),
      );
      return m ? m[1] : null;
    };
    const rowsTok = tok('rows'),
      bytesTok = tok('bytes'),
      crcTok = tok('crc32');
    const ovfTok = tok('overflows'),
      ffTok = tok('flush_fails'),
      endTok = tok('end_time');

    const overflows = ovfTok !== null ? parseInt(ovfTok, 10) : 0;
    const flushFails = ffTok !== null ? parseInt(ffTok, 10) : 0;
    const endTime = endTok !== null ? parseInt(endTok, 10) : null;

    const problems = [];
    if (crcTok !== null) {
      const want = parseInt(crcTok, 16) >>> 0;
      if (want !== GSRCSVParser.crc32(regionBytes))
        problems.push('checksum mismatch');
    }
    if (bytesTok !== null && parseInt(bytesTok, 10) !== regionBytes.length) {
      problems.push(
        `byte count (trailer ${parseInt(bytesTok, 10)}, file ${regionBytes.length})`,
      );
    }
    if (rowsTok !== null) {
      let newlines = 0;
      for (let i = 0; i < region.length; i++)
        if (region.charCodeAt(i) === 10) newlines++;
      const dataRows = newlines - headerLineCount;
      if (parseInt(rowsTok, 10) !== dataRows) {
        problems.push(
          `row count (trailer ${parseInt(rowsTok, 10)}, file ${dataRows})`,
        );
      }
    }

    if (problems.length > 0) {
      return {
        status: 'corrupt',
        detail:
          'File changed since the Flipper wrote it — ' +
          problems.join('; ') +
          '.',
        overflows,
        flushFails,
        endTime,
      };
    }

    let detail = 'Complete and unmodified since recording.';
    if (overflows > 0 || flushFails > 0) {
      detail +=
        ` Recording hit SD pressure (${overflows} dropped row(s), ` +
        `${flushFails} write retr${flushFails === 1 ? 'y' : 'ies'}) — ` +
        `some samples may be missing mid-track.`;
    }
    return { status: 'verified', detail, overflows, flushFails, endTime };
  },

  /**
   * The part of a device file that belongs to its own recording.
   *
   * The device reserves 8 MB on the card when a recording starts and gives
   * back what it didn't use when it ends (core/sd_logger.c). One that never
   * got to end (flat battery, crash) keeps all of it, and the card doesn't
   * wipe it: after the last row there can be zeros, or rows of old, deleted
   * recordings that would be mixed into this walk. Such a file ends in the
   * zero byte the device writes to reserve the space (unless the card was too
   * full for all of it); any other file is returned as it is, however it has
   * been edited.
   *
   * The recording ends at the first line that isn't one of its rows, or whose
   * time doesn't follow on. The row before goes too, unless zeros follow it:
   * it may be half ours and half an old recording's.
   *
   * @param {string} csvText - The file, without a byte-order mark.
   * @returns {{ text: string, cutOff: boolean }} cutOff: it had no end of its own.
   * @private
   */
  _ownPart(csvText) {
    const whole = { text: csvText, cutOff: false };
    if (!csvText.startsWith('# Integrity:') || !csvText.endsWith('\0'))
      return whole;
    // Rows are 0.1 s apart, without a gap in any recording so far, so a step
    // longer than this leads into another recording.
    const MAX_GAP_S = 1;
    const ROW = /^\d+(\.\d+)?,[\d.,-]*\r?$/;
    const commasIn = (line) => line.split(',').length - 1;

    let end = 0; // where the part kept so far ends
    let headerLines = 0;
    let commas = -1;
    while (commas === -1) {
      const next = csvText.indexOf('\n', end);
      if (next === -1) return whole;
      if (csvText[end] !== '#') commas = commasIn(csvText.slice(end, next));
      headerLines++;
      end = next + 1;
    }

    let beforeLastRow = end;
    let time = 0;
    for (;;) {
      const next = csvText.indexOf('\n', end);
      const line = csvText.slice(end, next === -1 ? undefined : next);
      const t =
        ROW.test(line) && commasIn(line) === commas ? parseFloat(line) : NaN;
      if (!(t >= time && t - time <= MAX_GAP_S)) {
        // Its own end line: only giving the space back failed.
        if (line.startsWith('# End ')) {
          const text = csvText.slice(0, next + 1);
          const own = GSRCSVParser._verifyIntegrity(text, true, headerLines);
          if (own.status === 'verified') return { text, cutOff: false };
        }
        if (!line.includes('\0')) end = beforeLastRow;
        break;
      }
      time = t;
      beforeLastRow = end;
      end = next + 1;
    }
    return { text: csvText.slice(0, end), cutOff: true };
  },

  /**
   * Interpolate GPS coordinates across a dense 10 Hz row list, filling the
   * rows between fixes (the device's 4 Hz fixes, dropouts, and the ~3 Hz
   * live-stream export).
   * Mutates rawDataList in-place:
   *
   * 1. Mark genuine fix rows (hasGps = true) and clear sentinel (0, 0) rows.
   *    Rows before the first fix and after the last stay without a position.
   * 2. Linearly interpolate lat/lon between each pair of adjacent anchors;
   *    step-hold DOP, fix_type, speed and course from the prior anchor
   *    (they change too discontinuously to interpolate meaningfully).
   *
   * @param {Array<GSRRow>} rawDataList - Mutable array of parsed row objects.
   * @private
   */
  _interpolateGPS(rawDataList) {
    const gpsIndices = [];
    for (let i = 0; i < rawDataList.length; i++) {
      const d = rawDataList[i];
      if (
        !isNaN(d.lat) &&
        !isNaN(d.lon) &&
        (Math.abs(d.lat) > 0.0001 || Math.abs(d.lon) > 0.0001)
      ) {
        d.hasGps = true;
        gpsIndices.push(i);
      } else {
        d.hasGps = false;
        d.lat = NaN;
        d.lon = NaN;
      }
    }

    if (gpsIndices.length === 0) return false;

    // Rows before the first fix keep no position (hasGps false, NaN): the
    // walker's location is unknown, so they are left off the map and out of
    // every spatial analysis rather than pinned to the first fix. The same
    // holds after the last fix.

    // 2. Linearly interpolate between adjacent anchors
    for (let k = 0; k < gpsIndices.length - 1; k++) {
      const idxA = gpsIndices[k];
      const idxB = gpsIndices[k + 1];
      const dA = rawDataList[idxA];
      const dB = rawDataList[idxB];
      const tA = dA.time,
        tB = dB.time;

      for (let i = idxA + 1; i < idxB; i++) {
        const d = rawDataList[i];
        const ratio = (d.time - tA) / (tB - tA);
        d.lat = dA.lat + ratio * (dB.lat - dA.lat);
        d.lon = dA.lon + ratio * (dB.lon - dA.lon);
        d.sats = dB.sats;
        // Step-hold DOP, fix_type, and velocity from the prior GPS anchor —
        // DOP reflects satellite geometry which changes slowly (~1 min).
        // Speed/course are held rather than interpolated since they can
        // jump discontinuously at corners; the velocity-aiding filter
        // uses the per-anchor values directly.
        d.hdop = dA.hdop;
        d.pdop = dA.pdop;
        d.fixType = dA.fixType;
        d.speedKts = dA.speedKts;
        d.course = dA.course;
        d.hasGps = true;
      }
    }
    return true;
  },

  /**
   * Read the leading "#" metadata lines (RecordingStartTime, FilterParams,
   * GpsFilterParams, the Integrity marker, band floors and
   * the device lines) that come before the column-name line.
   *
   * @param {Array<string>} lines - The file split into lines.
   * @returns {{
   *   dataStartLine: number,
   *   recordingStartTime: number,
   *   importedFilterParams: object|null,
   *   importedGpsFilterParams: object|null,
   *   bandFloors: object|null,
   *   hasIntegrityMarker: boolean,
   *   deviceHeaderLines: Array<string>,
   *   recordingMode: string|null,
   *   gsrSetup: GSRSetup|null
   * }} dataStartLine is the index of the column-name line.
   */
  _parseMetadataLines(lines) {
    let recordingStartTime = 0;
    let importedFilterParams = null;
    let importedGpsFilterParams = null;
    let bandFloors = null;
    let hasIntegrityMarker = false;
    // "# Mode:" — the device menu's name for the mode, e.g. "GPS + RF".
    let recordingMode = null;
    /** @type {GSRSetup['calibration']} */
    let gsrCalibration = null;
    /** @type {GSRSetup['bias']} */
    let gsrBias = null;
    // Device metadata lines (DeviceName, GSR Calibration, Band Floors,
    // GPSChipID, …) kept verbatim so the processed export can carry them over.
    const deviceHeaderLines = [];

    // Restore recordingStartTime and filter configurations from metadata comment lines
    let dataStartLine = 0;
    while (
      dataStartLine < lines.length &&
      lines[dataStartLine].startsWith('#')
    ) {
      const line = lines[dataStartLine].trim();
      if (line.startsWith('# RecordingStartTime:')) {
        // substring(prefix.length), not split(':')[1] — consistent with every
        // other metadata field below, and doesn't silently truncate if a
        // value ever contains its own colon (this field is currently always
        // a plain number, but the parsing shouldn't rely on that).
        const metaVal = parseFloat(
          line.substring('# RecordingStartTime:'.length),
        );
        if (!isNaN(metaVal)) {
          recordingStartTime = metaVal;
        }
      } else if (line.startsWith('# FilterParams:')) {
        try {
          importedFilterParams = withDefaults(
            JSON.parse(line.substring('# FilterParams:'.length).trim()),
            GSR_CONST.GSR_DEFAULT,
          );
          // A retired baseline method (e.g. 'dwt') isn't a valid option.
          if (
            importedFilterParams &&
            !GSR_CONST.TONIC_METHODS.includes(importedFilterParams.tonicMethod)
          ) {
            importedFilterParams.tonicMethod =
              GSR_CONST.GSR_DEFAULT.tonicMethod;
          }
        } catch (e) {
          console.warn('Failed to parse FilterParams metadata:', e);
        }
      } else if (line.startsWith('# GpsFilterParams:')) {
        try {
          importedGpsFilterParams = withDefaults(
            JSON.parse(line.substring('# GpsFilterParams:'.length).trim()),
            GSR_CONST.GPS_DEFAULT,
          );
        } catch (e) {
          console.warn('Failed to parse GpsFilterParams metadata:', e);
        }
      } else if (line.startsWith('# ResponseDelay:')) {
        // Written on export for the record; the project's own Response delay
        // applies on reload. Not carried over, so a re-export has only one.
      } else if (line.startsWith('# Integrity:')) {
        // Marker announcing the "# End" trailer (docs/csv_schema.md
        // "Integrity Bracket"). Its presence is all we need here — the
        // trailer itself carries the algorithm token.
        hasIntegrityMarker = true;
      } else if (line.startsWith('# Mode:')) {
        recordingMode = line.substring('# Mode:'.length).trim() || null;
        deviceHeaderLines.push(line);
      } else if (line.startsWith('# GSR Calibration:')) {
        gsrCalibration = GSRCSVParser._parseGsrCalibration(line);
        deviceHeaderLines.push(line);
      } else if (line.startsWith('# GSR Bias:')) {
        gsrBias = GSRCSVParser._parseGsrBias(line);
        deviceHeaderLines.push(line);
      } else if (line.includes('Band Floors (dBm):')) {
        const parts = line.split('Band Floors (dBm):')[1];
        if (parts) {
          bandFloors = {};
          parts.split(',').forEach((pair) => {
            const kv = pair.split(':').map((s) => s.trim());
            if (kv.length === 2 && kv[0] && !isNaN(parseFloat(kv[1]))) {
              bandFloors[kv[0]] = parseFloat(kv[1]);
            }
          });
        }
        deviceHeaderLines.push(line);
      } else if (!line.startsWith('# End')) {
        deviceHeaderLines.push(line);
      }
      dataStartLine++;
    }

    return {
      dataStartLine,
      recordingStartTime,
      importedFilterParams,
      importedGpsFilterParams,
      bandFloors,
      hasIntegrityMarker,
      deviceHeaderLines,
      recordingMode,
      gsrSetup:
        gsrCalibration || gsrBias
          ? { calibration: gsrCalibration, bias: gsrBias }
          : null,
    };
  },

  /**
   * The "key:value,key:value" fields after a header line's prefix. A value
   * with no key of its own belongs to the key before it, so
   * "noise_ns:0.40,1.10,2.39" gives noise_ns → ['0.40', '1.10', '2.39'].
   * @param {string} text
   * @returns {Record<string, string[]>}
   * @private
   */
  _headerFields(text) {
    /** @type {Record<string, string[]>} */
    const out = {};
    let key = null;
    for (const part of text.split(',')) {
      const colon = part.indexOf(':');
      if (colon !== -1) {
        key = part.slice(0, colon).trim();
        out[key] = [part.slice(colon + 1).trim()];
      } else if (key) {
        out[key].push(part.trim());
      }
    }
    return out;
  },

  /**
   * "# GSR Calibration: gain:…,zero_counts:…,r2:…,noise_ns:a,b,c,cal_time:…"
   * (docs/csv_schema.md). Null when the gain can't be read.
   * @param {string} line
   * @returns {GSRSetup['calibration']}
   * @private
   */
  _parseGsrCalibration(line) {
    const f = GSRCSVParser._headerFields(
      line.substring('# GSR Calibration:'.length),
    );
    const num = (key) => parseFloat(f[key]?.[0]);
    const gain = num('gain');
    if (!Number.isFinite(gain)) return null;
    return {
      gain,
      zeroCounts: num('zero_counts'),
      r2: num('r2'),
      noiseNs: (f.noise_ns || []).map(parseFloat),
      calTime: num('cal_time') || 0,
    };
  },

  /**
   * "# GSR Bias: measured_mv:<x|none>,used_mv:<y>" (docs/csv_schema.md).
   * measuredMv is null when the check failed ("none"). Null when used_mv
   * can't be read.
   * @param {string} line
   * @returns {GSRSetup['bias']}
   * @private
   */
  _parseGsrBias(line) {
    const f = GSRCSVParser._headerFields(line.substring('# GSR Bias:'.length));
    const usedMv = parseFloat(f.used_mv?.[0]);
    if (!Number.isFinite(usedMv)) return null;
    const measured = parseFloat(f.measured_mv?.[0]);
    return {
      measuredMv: Number.isFinite(measured) ? measured : null,
      usedMv,
    };
  },

  /**
   * Parse a CSV string into raw time/value objects with GPS/RF/OSM columns.
   * Pure: does not touch analyzer state; everything is returned in the result.
   *
   * @param {string} csvText - Full CSV file contents.
   * @returns {{
   *   raw: Array<GSRRow>,
   *   isResistance: boolean,
   *   recordingStartTime: number,
   *   importedFilterParams: GSRParams|null,
   *   importedGpsFilterParams: GSRGpsParams|null,
   *   bandFloors: Record<string, number>|null,
   *   deviceHeaderLines: Array<string>,
   *   sampleRate: number,
   *   hasRfData: boolean,
   *   rfPeakIndices: Set<number>,
   *   hasMotionData: boolean,
   *   hasGpsData: boolean,
   *   hasGsrData: boolean,
   *   recordingMode: string|null,
   *   gsrSetup: GSRSetup|null,
   *   isEnriched: boolean,
   *   integrity: ReturnType<typeof GSRCSVParser._verifyIntegrity>,
   *   warnings: Array<string>|null,
   *   importedPeakLabels: Map<number,string>,
   *   importedPeakExcluded: Map<number,boolean>
   * }} importedPeakLabels / importedPeakExcluded are keyed by row time.
   * @throws {Error} If the CSV is empty, has too few lines, or no valid data.
   */
  /**
   * Map lower-cased header names onto canonical column indices, RF band slots,
   * and OSM/NDVI environment columns.
   * @private
   */
  _detectColumns(headers) {
    const colIndices = {};
    for (const colName of GSR_CONST.CSV_COLUMNS) {
      colIndices[colName] = -1;
    }

    // A processed export carries both the Kalman-filtered Latitude/Longitude
    // and the Pre-Kalman fixes. Re-import re-runs the GPS pipeline, so it must
    // read the pre-Kalman fixes — the filtered ones would be filtered twice.
    let preKalmanLat = -1;
    let preKalmanLon = -1;

    let peakLabelColIndex = -1;
    let isPeakColIndex = -1;
    let peakExcludedColIndex = -1;

    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (h.includes('peaklabel') || h.includes('peak_label'))
        peakLabelColIndex = i;
      if (h.includes('ispeak') || h.includes('is_peak')) isPeakColIndex = i;
      if (h.includes('peakexcluded') || h.includes('peak_excluded'))
        peakExcludedColIndex = i;

      if (GSR_CONST.TIME_KEYWORDS.some((kw) => h.includes(kw))) {
        if (colIndices.timestamp === -1) colIndices.timestamp = i;
      } else if (
        GSR_CONST.GSR_KEYWORDS.some((kw) => h.includes(kw)) &&
        !GSR_CONST.TIME_KEYWORDS.some((kw) => h.includes(kw))
      ) {
        if (colIndices.gsr_raw === -1) colIndices.gsr_raw = i;
      } else if (h === 'alt' || h === 'vdop' || h === 'wdop' || h === 'fix') {
        // Skip legacy/unused columns so 'alt' doesn't match 'lat' and GGA 'fix'
        // isn't misread as GSA 'fix_type'.
      } else if (h.startsWith('pre-kalman') && h.includes('lat')) {
        preKalmanLat = i;
      } else if (h.startsWith('pre-kalman') && h.includes('lon')) {
        preKalmanLon = i;
      } else if (h.includes('lat')) {
        if (colIndices.lat === -1) colIndices.lat = i;
      } else if (h.includes('lon') || h.includes('lng')) {
        if (colIndices.lon === -1) colIndices.lon = i;
      } else if (h === 'hdop') colIndices.hdop = i;
      else if (h === 'pdop') colIndices.pdop = i;
      else if (h === 'hacc_m') colIndices.hacc_m = i;
      else if (h === 'fix_type') colIndices.fix_type = i;
      else if (h.includes('sat')) colIndices.sats = i;
      else if (h === 'speed_kts') colIndices.speed_kts = i;
      else if (h === 'course_deg') colIndices.course_deg = i;
    }
    if (preKalmanLat !== -1 && preKalmanLon !== -1) {
      colIndices.lat = preKalmanLat;
      colIndices.lon = preKalmanLon;
    }
    if (colIndices.timestamp === -1) colIndices.timestamp = 0;

    // Explicit genuine-fix marker (re-imported processed CSV only). Without this,
    // a reimported track's dense Latitude/Longitude columns would make every row
    // look like a genuine fix, collapsing the anchor-only Kalman input in
    // GpsPipeline.collectFixes down to the full interpolated grid. Falls back
    // to the lat/lon-presence heuristic below when absent (raw device CSVs, or
    // processed CSVs exported before this column existed).
    const isGpsFixColIdx = headers.indexOf('is_gps_fix');
    // Measured time between device ticks (debug firmware only), kept apart
    // from the rows for _fixDeviceTimes().
    const tickDtColIdx = headers.indexOf('tick_dt_ms');
    const rfBands = SUB_GHZ_BANDS.map((b) => b.prop);
    const rfColIdx = {};
    const activeRfBands = [];
    for (const band of rfBands) {
      rfColIdx[band] = headers.indexOf(band);
      if (rfColIdx[band] !== -1) activeRfBands.push(band);
    }
    const emFogDirect = headers.indexOf('em_fog');
    const emFogColIdx =
      emFogDirect !== -1 ? emFogDirect : headers.indexOf('subghz_em_fog');
    const motionCols = GSR_CONST.MOTION_COLUMNS.map((c) => c.field);
    const motionColIdx = {};
    let hasAnyMotion = false;
    for (const field of motionCols) {
      motionColIdx[field] = headers.indexOf(field);
      if (motionColIdx[field] !== -1) hasAnyMotion = true;
    }
    const presentEnvCols = [
      ...GSRCSVParser.OSM_COLUMNS,
      ...GSRCSVParser.NDVI_COLUMNS,
    ]
      .map((c) => ({ ...c, idx: headers.indexOf(c.field) }))
      .filter((c) => c.idx !== -1);

    // Only fall back to column 1 (or 0) for GSR when that slot is not already
    // claimed by GPS, RF, motion, peak, or environment columns — otherwise a
    // standalone GPS+RF CSV would misparse Latitude as GSR.
    if (colIndices.gsr_raw === -1) {
      const claimed = new Set();
      for (const idx of Object.values(colIndices)) {
        if (idx !== -1) claimed.add(idx);
      }
      for (const idx of [
        peakLabelColIndex,
        isPeakColIndex,
        peakExcludedColIndex,
        isGpsFixColIdx,
        tickDtColIdx,
        emFogColIdx,
      ]) {
        if (idx !== -1) claimed.add(idx);
      }
      for (const idx of Object.values(rfColIdx)) {
        if (idx !== -1) claimed.add(idx);
      }
      for (const idx of Object.values(motionColIdx)) {
        if (idx !== -1) claimed.add(idx);
      }
      for (const c of presentEnvCols) claimed.add(c.idx);
      const fallbackIdx = headers.length > 1 ? 1 : 0;
      if (!claimed.has(fallbackIdx)) colIndices.gsr_raw = fallbackIdx;
    }

    return {
      colIndices,
      peakLabelColIndex,
      isPeakColIndex,
      peakExcludedColIndex,
      isGpsFixColIdx,
      tickDtColIdx,
      rfBands,
      rfColIdx,
      activeRfBands,
      emFogColIdx,
      hasAnyRf: activeRfBands.length > 0 || emFogColIdx !== -1,
      motionCols,
      motionColIdx,
      hasAnyMotion,
      presentEnvCols,
    };
  },

  /**
   * Auto-detect GSR units from header / magnitude and convert `rawDataList` in
   * place to microsiemens (µS). Returns `isResistance`.
   * @private
   */
  _convertUnitsToMicrosiemens(rawDataList, gsrHeader) {
    // Auto-detect Units and convert to MicroSiemens (uS). Done before the
    // checks below so they judge every file in the same unit.
    const avgVal =
      rawDataList.reduce((sum, d) => sum + d.val, 0) / rawDataList.length;
    const gsrUnit = GSRCSVParser._gsrUnitFromHeader(gsrHeader);
    // A header that states its unit wins over the magnitude guess: the
    // firmware's `gsr_raw` is nS by schema (docs/csv_schema.md), and a
    // mostly-disconnected nS recording averages under MICROSIEMENS_MIN_AVG,
    // which the guess would leave 1000x too large.
    if (gsrUnit === 'ns') {
      for (const d of rawDataList) d.val /= 1000.0;
      return false;
    }
    if (gsrUnit === 'us') return false;
    if (gsrUnit === 'ohm' || avgVal > GSR_CONST.RESISTANCE_MIN_AVG) {
      for (const d of rawDataList) d.val = d.val > 0 ? 1000000.0 / d.val : 0;
      return true;
    }
    if (
      avgVal > GSR_CONST.MICROSIEMENS_MIN_AVG &&
      avgVal <= GSR_CONST.MICROSIEMENS_MAX_AVG
    ) {
      for (const d of rawDataList) d.val /= 1000.0;
    }
    return false;
  },

  /**
   * Validate parsed rows (cut-off tail, time reversals, flat/missing/out-of-range
   * GSR, (0,0) GPS sentinels, tick-dt hold-ups, and disconnect stretches).
   * @private
   */
  _validateRows(rawDataList, tickDts, opts) {
    const { cutOff, cutOffLastRow, recordingMode, gsrMissing } = opts;
    const warnings = [];
    if (cutOff) {
      warnings.push(
        'The recording was cut off before it was stopped (a flat battery or a crash). It has been read up to its last whole row; whatever else was on the card after that has been left out.',
      );
    }
    if (cutOffLastRow) {
      warnings.push(
        'The recording was cut off part-way through its last row. That row has been left out.',
      );
    }

    const nRows = rawDataList.length;
    let timeReversals = 0;
    let gsrMin = Infinity;
    let gsrMax = -Infinity;
    let gsrSum = 0;
    let zeroGps = 0;
    for (let i = 0; i < nRows; i++) {
      const d = rawDataList[i];
      if (i > 0 && d.time < rawDataList[i - 1].time) timeReversals++;
      const v = d.val;
      if (v < gsrMin) gsrMin = v;
      if (v > gsrMax) gsrMax = v;
      gsrSum += v;
      if (!isNaN(d.lat) && !isNaN(d.lon) && d.lat === 0 && d.lon === 0) {
        zeroGps++;
      }
    }
    if (timeReversals > 0) {
      warnings.push(
        `Timestamps are non-monotonic (${timeReversals} reversals). Data may be corrupted.`,
      );
    }

    // No GSR in this file. A GPS + RF recording (its "# Mode" line) never has
    // any: that is expected, so no notice (the track card says "Not
    // recorded"). Otherwise every reading exactly 0 means the device couldn't
    // reach its GSR sensor, or, in a file without a Mode line, was in GPS + RF
    // mode. Said once, in place of the near-zero and flat warnings, which
    // would blame the electrodes.
    const gsrNotRecorded = recordingMode === GSR_CONST.GPS_RF_MODE;
    const allMissingGsr = gsrMissing === nRows && nRows > 0;
    const noGsr =
      gsrNotRecorded || allMissingGsr || (gsrMin === 0 && gsrMax === 0);
    if (!gsrNotRecorded && !allMissingGsr && gsrMin === 0 && gsrMax === 0) {
      warnings.push(
        recordingMode
          ? "This recording has no GSR readings (every value is 0): the GSR sensor wasn't found."
          : "This recording has no GSR readings (every value is 0). It was made in GPS + RF mode, or the GSR sensor wasn't found.",
      );
    } else if (!noGsr && gsrMin < 0.0001) {
      warnings.push(
        `GSR contains near-zero values (min ${(gsrMin * 1000).toFixed(1)} nS). Sensor may have been disconnected.`,
      );
    }
    // A disconnect reads near zero, not high: a reading past the device's
    // own limit means the electrodes touched or the wiring has a fault.
    if (gsrMax > GSR_CONST.GSR_VALID_MAX_US) {
      warnings.push(
        `GSR goes above ${GSR_CONST.GSR_VALID_MAX_US} µS (max ${(gsrMax * 1000).toFixed(0)} nS), more than skin conducts. The electrodes may have been touching each other, or there is a wiring fault.`,
      );
    }

    // Check for a flatlined / stuck signal. A genuine skin-contact recording
    // always carries some tonic drift and micro-variation; a trace that never
    // moves (or takes only a handful of distinct values) means the electrode
    // was not in contact — the tonic/phasic decomposition then yields an
    // all-zero phasic and no SCR can be detected, so the analysis comes back
    // empty with no other explanation. Relative std cutoff (0.05 %) separates
    // a dead trace from a real low-arousal one (real quiet tracks still run
    // ~1–2 % relative std after electrode contact).
    const gsrMean = gsrSum / nRows;
    let gsrSq = 0;
    for (let i = 0; i < nRows; i++) {
      const diff = rawDataList[i].val - gsrMean;
      gsrSq += diff * diff;
    }
    const gsrStd = Math.sqrt(gsrSq / nRows);

    if (nRows >= 50 && !noGsr) {
      const isRelStdLow = gsrMean > 0 && gsrStd / gsrMean < 5e-4;
      // A dead trace has <=3 distinct values; a relatively flat one needs the
      // full count for the message. Otherwise stop as soon as a 4th appears.
      const distinctSet = new Set();
      for (let i = 0; i < nRows; i++) {
        distinctSet.add(rawDataList[i].val);
        if (distinctSet.size > 3 && !isRelStdLow) break;
      }
      const distinctGsr = distinctSet.size;
      if (distinctGsr <= 3 || isRelStdLow) {
        // One value has no spread; the sum above leaves float noise.
        const shownStd = distinctGsr === 1 ? 0 : gsrStd;
        warnings.push(
          `GSR signal is flat (${distinctGsr} distinct value${distinctGsr === 1 ? '' : 's'}, ` +
            `std ${shownStd.toPrecision(2)} µS). Electrode was likely not in skin contact — no SCR peaks can be detected.`,
        );
      }
    }

    if (zeroGps > 0) {
      warnings.push(
        `${zeroGps} GPS points at (0, 0) — likely startup sentinel values.`,
      );
    }

    const gsrPresent = nRows - gsrMissing;
    if (gsrPresent < nRows * 0.5) {
      warnings.push(
        `Only ${gsrPresent}/${nRows} rows have GSR data. Check CSV format.`,
      );
    }

    // Device hold-ups (debug firmware only), worked out in file order: rows
    // after one the device never caught up on get their times corrected.
    if (tickDts) {
      const t0 = rawDataList[0].time;
      for (const c of GSRCSVParser._fixDeviceTimes(rawDataList, tickDts)) {
        const sec = Math.round(c.row.time - t0);
        warnings.push(
          `The device fell behind at about ${Math.floor(sec / 60)} min ${sec % 60} s ` +
            `and didn't catch up. Times from there on have been corrected by ` +
            `${c.byS.toFixed(1)} s.`,
        );
      }
    }

    return { noGsr, warnings };
  },

  /**
   * Append a plain-language warning for flat open-circuit disconnect stretches
   * after rows have been sorted and duplicate timestamps spread.
   * @private
   */
  _validateDisconnects(rawDataList, warnings) {
    const nRows = rawDataList.length;
    // Stretches where the sensor read its flat open-circuit value (cuffs off
    // or a lead unplugged). Found by shape, not by a level: with a device
    // calibration the open-circuit reading sits at the calibration offset,
    // above the firmware's own 100 nS line. A track that is flat from end to
    // end already has the "flat" warning above.
    //
    // Says where the stretches are: most come from putting the cuffs on after
    // pressing record, or taking them off before stopping, and those can't be
    // bridged. Only stretches in the middle get the peaks / repair advice.
    // Durations include the settling after the cuffs go back on, hence "about".
    const offSpans = detectAndRepairGsrDisconnects(rawDataList).spans.filter(
      (sp) => !(sp.startIdx === 0 && sp.endIdx >= nRows - 1),
    );
    if (offSpans.length === 0) return;
    const spanS = (sp) =>
      rawDataList[sp.endIdx].time - rawDataList[sp.startIdx].time;
    const fmt = (s) => {
      const sec = Math.max(1, Math.round(s));
      if (sec < 60) return `${sec} s`;
      return sec % 60 === 0
        ? `${sec / 60} min`
        : `${Math.floor(sec / 60)} min ${sec % 60} s`;
    };
    const head = offSpans.find((sp) => sp.startIdx === 0);
    const tail = offSpans.find((sp) => sp !== head && sp.endIdx >= nRows - 1);
    const middle = offSpans.filter((sp) => sp !== head && sp !== tail);

    const parts = [];
    if (head) parts.push(`the first ${fmt(spanS(head))}`);
    if (middle.length > 0) {
      const midS = middle.reduce((acc, sp) => acc + spanS(sp), 0);
      const n = middle.length;
      parts.push(
        `${fmt(midS)} in the middle (${n} stretch${n === 1 ? '' : 'es'})`,
      );
    }
    if (tail) parts.push(`the last ${fmt(spanS(tail))}`);
    const list =
      parts.length === 1
        ? parts[0]
        : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

    let msg = `The sensor looks disconnected for about ${list} of this recording.`;
    if (middle.length > 0) {
      const one = middle.length === 1;
      msg +=
        ` Peaks next to the middle ${one ? 'stretch' : 'stretches'} may not be real;` +
        ` "Repair Sensor Disconnects" bridges ${one ? 'it' : 'them'}.`;
    }
    warnings.push(msg);
  },

  parse(csvText) {
    if (csvText.charCodeAt(0) === 0xfeff) {
      csvText = csvText.slice(1);
    }
    const { text: ownText, cutOff } = GSRCSVParser._ownPart(csvText);
    csvText = ownText;
    const lines = csvText.split(/\r?\n/);
    if (lines.length < 2) {
      throw new Error('CSV file is empty or has too few lines.');
    }
    // The Cardputer keeps these next to its recordings. Their "ohms" and "ms"
    // columns would be read as seconds, giving a recording months long.
    for (const [start, name] of [
      ['# GSR Resistor Test:', 'Resistor Test'],
      ['# Battery test log', 'Battery Log'],
    ]) {
      if (lines[0].startsWith(start)) {
        throw new Error(`This is a ${name} file, not a recording.`);
      }
    }

    const meta = GSRCSVParser._parseMetadataLines(lines);
    const {
      dataStartLine,
      importedFilterParams,
      importedGpsFilterParams,
      bandFloors,
      hasIntegrityMarker,
      deviceHeaderLines,
      recordingMode,
      gsrSetup,
    } = meta;
    // Gets a fallback value further down when the header lacks it.
    let { recordingStartTime } = meta;

    const headerLine = lines[dataStartLine];
    if (!headerLine) {
      throw new Error('CSV file has no column header or data rows.');
    }
    const headers = GSRCSVParser._parseCsvLine(headerLine).map((h) =>
      h.trim().toLowerCase(),
    );
    const {
      colIndices,
      peakLabelColIndex,
      isPeakColIndex,
      peakExcludedColIndex,
      isGpsFixColIdx,
      tickDtColIdx,
      rfBands: RF_BANDS,
      rfColIdx,
      activeRfBands,
      emFogColIdx,
      hasAnyRf,
      motionCols,
      motionColIdx,
      hasAnyMotion,
      presentEnvCols,
    } = GSRCSVParser._detectColumns(headers);
    const tickDts = tickDtColIdx !== -1 ? [] : null;

    // Parse data rows
    const rawDataList = [];
    const importedPeakEntries = [];
    // This row's band readings (dBm), refilled per row; NaN = no reading.
    const rfRow = {};
    for (const band of RF_BANDS) rfRow[band] = NaN;
    const motionRow = {};
    for (const field of motionCols) motionRow[field] = NaN;

    // The device ends every row with a newline. A recording that lost power
    // or its card mid-write can end part-way through a row: a cut-off number
    // still reads as a number (4948.3 cut to "49"), and a row cut before its
    // GSR value would be given the stand-in below. That row is left out.
    let rowsEnd = lines.length;
    let cutOffLastRow = false;
    if (hasIntegrityMarker && rowsEnd - 1 > dataStartLine) {
      const last = lines[rowsEnd - 1];
      if (last.trim() && !last.startsWith('#')) {
        rowsEnd--;
        cutOffLastRow = true;
      }
    }
    // Rows that had no GSR value and were given the stand-in below.
    let gsrMissing = 0;
    let hasRfData = false;
    let hasMotionData = false;

    for (let i = dataStartLine + 1; i < rowsEnd; i++) {
      const line = lines[i];
      if (!line?.trim()) continue;

      const cols =
        line.indexOf('"') === -1
          ? line.split(',')
          : GSRCSVParser._parseCsvLine(line);
      if (cols.length === 0) continue;

      const rawTimeStr = cols[colIndices.timestamp]
        ? cols[colIndices.timestamp].trim()
        : '';
      let timeVal = NaN;

      // Parse timestamp
      if (
        rawTimeStr.includes('-') ||
        rawTimeStr.includes(':') ||
        rawTimeStr.includes('T')
      ) {
        const parsedDate = Date.parse(rawTimeStr);
        if (!isNaN(parsedDate)) {
          timeVal = parsedDate / 1000.0;
        }
      }
      if (isNaN(timeVal)) {
        timeVal = parseFloat(rawTimeStr);
      }

      let gsrVal =
        colIndices.gsr_raw !== -1 && cols[colIndices.gsr_raw]
          ? parseFloat(cols[colIndices.gsr_raw])
          : NaN;

      // Parse RF fields (dBm)
      let em_fog = NaN;
      let anyRfReading = false;

      if (hasAnyRf) {
        for (const band of RF_BANDS) {
          const idx = rfColIdx[band];
          const v = idx !== -1 && cols[idx] ? parseFloat(cols[idx]) : NaN;
          rfRow[band] = v;
          if (!isNaN(v)) anyRfReading = true;
        }

        // Recomputed from the bands, against the recording's own calibrated
        // noise floors, rather than read back from a processed export's
        // rounded em_fog column, which is only the fallback for a row that
        // carries no band readings.
        em_fog = calcEmFog(rfRow, bandFloors);
        if (isNaN(em_fog) && emFogColIdx !== -1 && cols[emFogColIdx]) {
          em_fog = parseFloat(cols[emFogColIdx]);
        }
      }

      // Parse GPS fields (empty fields parse to NaN)
      const latVal =
        colIndices.lat !== -1 && cols[colIndices.lat]
          ? parseFloat(cols[colIndices.lat])
          : NaN;
      const lonVal =
        colIndices.lon !== -1 && cols[colIndices.lon]
          ? parseFloat(cols[colIndices.lon])
          : NaN;

      // Fallback for standalone GPS + RF CSVs (where GSR is missing/NaN)
      if (isNaN(gsrVal)) {
        if (
          !isNaN(latVal) ||
          !isNaN(lonVal) ||
          anyRfReading ||
          !isNaN(em_fog)
        ) {
          gsrVal = 1.0; // Baseline value so standalone RF/GPS rows are kept
          gsrMissing++;
        } else {
          continue;
        }
      }
      if (isNaN(timeVal)) continue;

      const hdopVal =
        colIndices.hdop !== -1 && cols[colIndices.hdop]
          ? parseFloat(cols[colIndices.hdop])
          : NaN;
      const pdopVal =
        colIndices.pdop !== -1 && cols[colIndices.pdop]
          ? parseFloat(cols[colIndices.pdop])
          : NaN;
      const haccVal =
        colIndices.hacc_m !== -1 && cols[colIndices.hacc_m]
          ? parseFloat(cols[colIndices.hacc_m])
          : NaN;
      const satsVal =
        colIndices.sats !== -1 && cols[colIndices.sats]
          ? parseInt(cols[colIndices.sats], 10)
          : 0;
      const fixTypeVal =
        colIndices.fix_type !== -1 && cols[colIndices.fix_type]
          ? parseInt(cols[colIndices.fix_type], 10)
          : 0;
      const speedKtsVal =
        colIndices.speed_kts !== -1 && cols[colIndices.speed_kts]
          ? parseFloat(cols[colIndices.speed_kts])
          : NaN;
      const courseVal =
        colIndices.course_deg !== -1 && cols[colIndices.course_deg]
          ? parseFloat(cols[colIndices.course_deg])
          : NaN;

      if (hasAnyMotion) {
        for (const field of motionCols) {
          const idx = motionColIdx[field];
          const mv = idx !== -1 && cols[idx] ? parseFloat(cols[idx]) : NaN;
          motionRow[field] = mv;
          if (!isNaN(mv)) hasMotionData = true;
        }
      }

      // Genuine-fix marker: prefer the explicit re-imported column when present
      let isGpsFixVal = !isNaN(latVal) && !isNaN(lonVal);
      if (
        isGpsFixColIdx !== -1 &&
        cols[isGpsFixColIdx] &&
        cols[isGpsFixColIdx].trim() !== ''
      ) {
        isGpsFixVal = cols[isGpsFixColIdx].trim() === '1';
      }

      // Read peak label / exclusion from processed-CSV re-import, on any row:
      // one whose peak wasn't detected when the file was saved is written on
      // a non-peak row (see AnalyzerExport.toCSV).
      const rowIsPeak =
        isPeakColIndex !== -1 &&
        !!cols[isPeakColIndex] &&
        parseInt(cols[isPeakColIndex], 10) === 1;
      const excludedCell =
        peakExcludedColIndex !== -1 ? cols[peakExcludedColIndex] : '';
      if (
        peakLabelColIndex !== -1 &&
        (rowIsPeak || cols[peakLabelColIndex] || excludedCell)
      ) {
        // _parseCsvLine has already undone the CSV quoting; any quote left
        // is part of the label.
        const importedPeakLabel = (cols[peakLabelColIndex] || '').trim();
        const importedPeakExcluded =
          !!excludedCell && excludedCell.trim() === '1';
        if (importedPeakLabel || importedPeakExcluded) {
          importedPeakEntries.push({
            index: rawDataList.length,
            label: importedPeakLabel,
            excluded: importedPeakExcluded,
          });
        }
      }

      const row = {
        time: timeVal,
        val: gsrVal,
        lat: latVal,
        lon: lonVal,
        hdop: hdopVal,
        pdop: pdopVal,
        hacc: haccVal,
        sats: satsVal,
        fixType: fixTypeVal,
        speedKts: speedKtsVal,
        course: courseVal,
        hasGps: false,
        _isGpsFix: isGpsFixVal,
        rssi_815: rfRow.rssi_815,
        rssi_868: rfRow.rssi_868,
        rssi_915: rfRow.rssi_915,
        em_fog: em_fog,
        // The recording's calibrated per-band noise floors (shared object),
        // carried on the row so map points built from it keep them.
        bandFloors: bandFloors,
        ax_mg: motionRow.ax_mg,
        ay_mg: motionRow.ay_mg,
        az_mg: motionRow.az_mg,
        gx_dps: motionRow.gx_dps,
        gy_dps: motionRow.gy_dps,
        gz_dps: motionRow.gz_dps,
        // Every OSM_COLUMNS / NDVI_COLUMNS field, empty; filled just below.
        // Listed here rather than added in that loop: building each row with
        // all its fields at once keeps one object shape for the whole track,
        // and adding them afterwards made parsing twice as slow.
        // test_csv_env_columns.js checks this list matches.
        osm_road_class: null,
        osm_dist_major_road: NaN,
        osm_in_park: NaN,
        osm_green_pct_50m: NaN,
        osm_dist_green: NaN,
        osm_canopy_pct_50m: NaN,
        osm_building_density_50m: NaN,
        osm_dist_water: NaN,
        osm_tree_density_50m: NaN,
        osm_amenity_count_50m: NaN,
        ndvi: NaN,
        ndvi_50m: NaN,
      };
      for (const c of presentEnvCols) {
        const cell = cols[c.idx];
        if (!cell) continue;
        if (c.kind === 'categorical') {
          row[c.field] = cell.trim();
        } else if (c.kind === 'binary') {
          row[c.field] = parseInt(cell, 10);
        } else {
          row[c.field] = parseFloat(cell);
        }
      }
      if (anyRfReading || !isNaN(em_fog)) hasRfData = true;
      rawDataList.push(row);
      if (tickDts) tickDts.push(parseFloat(cols[tickDtColIdx]));
    }

    if (rawDataList.length === 0) {
      throw new Error('No valid numeric data found in CSV.');
    }

    // Peak labels / exclusions are tied to their row here, while the rows are
    // still in file order: the sort further down can move them.
    for (const entry of importedPeakEntries) {
      entry.row = rawDataList[entry.index];
    }

    const isResistance = GSRCSVParser._convertUnitsToMicrosiemens(
      rawDataList,
      headers[colIndices.gsr_raw] || '',
    );
    const { noGsr, warnings } = GSRCSVParser._validateRows(
      rawDataList,
      tickDts,
      { cutOff, cutOffLastRow, recordingMode, gsrMissing },
    );

    // Sort chronologically
    rawDataList.sort((a, b) => a.time - b.time);

    // Reconstruct sub-second timestamps if multiple rows share identical seconds
    let hasDuplicates = false;
    for (let i = 1; i < rawDataList.length; i++) {
      if (rawDataList[i].time === rawDataList[i - 1].time) {
        hasDuplicates = true;
        break;
      }
    }

    if (hasDuplicates) {
      GSRCSVParser._spreadSharedTimes(rawDataList);
    }

    if (!noGsr) {
      GSRCSVParser._validateDisconnects(rawDataList, warnings);
    }
    if (warnings.length > 0) console.warn('CSV validation warnings:', warnings);
    const csvWarnings = warnings.length > 0 ? warnings : null;

    // Store the recording start clock time (Unix epoch seconds).
    // If already restored from a metadata line (re-import), don't overwrite it.
    const startTime = rawDataList[0].time;
    if (recordingStartTime === 0) {
      recordingStartTime = startTime;
    }

    // Offset timestamps relative to session start (0.0s).
    // Rounded to the microsecond: the subtraction leaves float noise
    // (6.9 − 6.6 = 0.3000000000000007) that a saved file, written to the
    // millisecond, doesn't have, and that can tip threshold tests.
    rawDataList.forEach((d) => {
      d.time = Math.round((d.time - startTime) * 1e6) / 1e6;
    });

    // Build imported peak label and exclusion lookup (time→label/excluded, after offset).
    // Labels and exclusions were captured in importedPeakEntries during row parsing,
    // avoiding scratch keys and rest-spreading across thousands of hot rawDataList objects.
    const importedPeakLabels = new Map();
    const importedPeakExcluded = new Map();
    for (let k = 0; k < importedPeakEntries.length; k++) {
      const entry = importedPeakEntries[k];
      const row = entry.row;
      if (entry.label) importedPeakLabels.set(row.time, entry.label);
      if (entry.excluded) importedPeakExcluded.set(row.time, true);
    }

    // Auto-detect sample rate
    let sampleRate = 10.0;
    const timeDiffs = [];
    for (let i = 1; i < Math.min(100, rawDataList.length); i++) {
      const diff = rawDataList[i].time - rawDataList[i - 1].time;
      if (diff > 0) timeDiffs.push(diff);
    }
    // Median, not mean: one logging gap near the start would drag a mean
    // down (a 5 s dropout turns 10 Hz into ~6.7 Hz).
    if (timeDiffs.length > 0) {
      timeDiffs.sort((a, b) => a - b);
      sampleRate = 1.0 / timeDiffs[timeDiffs.length >> 1];
    }

    // A processed export writes a position on every row, including the ones
    // filled in between fixes. Clear those so they're rebuilt from the real
    // fixes as for the device file; left in, they'd count as anchors below
    // and miss the step-hold of speed, course and DOP.
    if (isGpsFixColIdx !== -1) {
      for (const d of rawDataList) {
        if (!d._isGpsFix) {
          d.lat = NaN;
          d.lon = NaN;
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Linear Interpolation for Sparse 10 Hz GPS Coordinates
    // ─────────────────────────────────────────────────────────────────────────
    const hasGpsData = GSRCSVParser._interpolateGPS(rawDataList);

    const rfPeakIndices = hasRfData
      ? detectRfPeakIndices(rawDataList, activeRfBands)
      : new Set();

    // Check if imported CSV is already enriched
    const isEnriched = [
      'osm_road_class',
      'osm_green_pct_50m',
      'ndvi',
      'ndvi_50m',
    ].some((h) => headers.includes(h));

    // Integrity bracket check (docs/csv_schema.md). dataStartLine is the
    // index of the column-name line, so dataStartLine + 1 lines precede the
    // first data row.
    const integrity = GSRCSVParser._verifyIntegrity(
      csvText,
      hasIntegrityMarker,
      dataStartLine + 1,
    );

    return {
      raw: rawDataList,
      isResistance: isResistance,
      recordingStartTime: recordingStartTime,
      importedFilterParams: importedFilterParams,
      importedGpsFilterParams: importedGpsFilterParams,
      bandFloors: bandFloors,
      deviceHeaderLines: deviceHeaderLines,
      sampleRate: sampleRate,
      hasRfData: hasRfData,
      rfPeakIndices: rfPeakIndices,
      hasMotionData: hasMotionData,
      hasGpsData: hasGpsData,
      hasGsrData: !noGsr,
      recordingMode: recordingMode,
      gsrSetup: gsrSetup,
      isEnriched: isEnriched,
      integrity: integrity,
      warnings: csvWarnings,
      importedPeakLabels: importedPeakLabels,
      importedPeakExcluded: importedPeakExcluded,
    };
  },
};
