// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Pure timestamp extractor for Android voice-note audio files (.m4a, .mp4,
 * .mp3, .ogg, .wav, .webm, .3gp) — zero external dependencies.
 *
 * Uses a three-tier fallback chain so recordings survive cloud transfers and
 * work across common Android voice recorder apps:
 *   1. Internal MP4/M4A `mvhd` creation_time (UTC seconds, survives transfers),
 *      minus clip duration when written at recording finalization (standard on
 *      Android `MPEG4Writer` / iOS `AVAssetWriter`)
 *   2. Date/time embedded in the filename (e.g. `Recording_20261214_105512.m4a`,
 *      `Voice 261214_105512.m4a`)
 *   3. `file.lastModified` minus clip duration (local fallback)
 */

// Seconds between 1904-01-01 00:00:00 UTC (MP4/QuickTime epoch) and 1970-01-01
const MP4_EPOCH_OFFSET_S = 2082844800;
// Sanity floor: ignore 0 / 1970 / pre-2000 unset timestamps
const MIN_VALID_EPOCH_S = 946684800; // 2000-01-01T00:00:00Z

function readFourCC(view, offset) {
  return (
    String.fromCharCode(view.getUint8(offset)) +
    String.fromCharCode(view.getUint8(offset + 1)) +
    String.fromCharCode(view.getUint8(offset + 2)) +
    String.fromCharCode(view.getUint8(offset + 3))
  );
}

/**
 * Walk top-level MP4/M4A boxes to locate `moov` -> `mvhd` and extract its
 * UTC creation_time, modification_time (if valid), and duration (if present).
 * @param {ArrayBuffer} buffer
 * @returns {{ utcEpoch: number, modificationEpoch: number|null, durationSec: number|null } | null}
 */
export function parseMp4CreationTime(buffer) {
  if (!buffer || buffer.byteLength < 16) return null;
  const view = new DataView(buffer);
  const len = view.byteLength;

  // Quick check: first box is usually `ftyp`, `moov`, `mdat`, `free`, or `wide`
  const firstType = readFourCC(view, 4);
  if (
    firstType !== 'ftyp' &&
    firstType !== 'moov' &&
    firstType !== 'mdat' &&
    firstType !== 'free' &&
    firstType !== 'wide'
  ) {
    return null;
  }

  let offset = 0;
  while (offset + 8 <= len) {
    let size = view.getUint32(offset, false);
    const type = readFourCC(view, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > len) break;
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      size = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = len - offset;
    }
    if (size < headerSize || offset + size > len) break;

    if (type === 'moov') {
      return _findMvhdInMoov(view, offset + headerSize, offset + size);
    }
    offset += size;
  }
  return null;
}

function _findMvhdInMoov(view, start, end) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readFourCC(view, pos + 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size =
        view.getUint32(pos + 8, false) * 4294967296 +
        view.getUint32(pos + 12, false);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) break;

    if (type === 'mvhd') {
      const payload = pos + headerSize;
      if (payload + 20 > end) return null;
      const version = view.getUint8(payload);
      let creationTimeMp4 = 0;
      let modificationTimeMp4 = 0;
      let timescale = 0;
      let durationRaw = 0;

      if (version === 0) {
        creationTimeMp4 = view.getUint32(payload + 4, false);
        modificationTimeMp4 = view.getUint32(payload + 8, false);
        timescale = view.getUint32(payload + 12, false);
        durationRaw = view.getUint32(payload + 16, false);
      } else if (version === 1) {
        if (payload + 32 > end) return null;
        creationTimeMp4 =
          view.getUint32(payload + 4, false) * 4294967296 +
          view.getUint32(payload + 8, false);
        modificationTimeMp4 =
          view.getUint32(payload + 12, false) * 4294967296 +
          view.getUint32(payload + 16, false);
        timescale = view.getUint32(payload + 20, false);
        durationRaw =
          view.getUint32(payload + 24, false) * 4294967296 +
          view.getUint32(payload + 28, false);
      } else {
        return null;
      }

      const utcEpoch = creationTimeMp4 - MP4_EPOCH_OFFSET_S;
      if (utcEpoch < MIN_VALID_EPOCH_S) return null;
      const modEpochRaw = modificationTimeMp4 - MP4_EPOCH_OFFSET_S;
      const modificationEpoch =
        modEpochRaw >= MIN_VALID_EPOCH_S ? modEpochRaw : null;
      const durationSec =
        timescale > 0 && durationRaw > 0 ? durationRaw / timescale : null;
      return { utcEpoch, modificationEpoch, durationSec };
    }
    pos += size;
  }
  return null;
}

/**
 * Parse a date/time embedded in common Android recorder & camera filenames.
 * Returns both `wallEpoch` (digits treated as UTC) and `localEpoch` (digits
 * interpreted in the browser's current local timezone).
 *
 * Examples handled:
 *   - `Recording_20261214_105512.m4a`
 *   - `PXL_20261214_105512123.jpg`
 *   - `2026-12-14_10-55-12.m4a` / `2026-12-14 10.55.12.wav`
 *   - `Voice 261214_105512.m4a` (Samsung 2-digit year)
 *
 * @param {string} filename
 * @returns {{ wallEpoch: number, localEpoch: number } | null}
 */
export function parseFilenameTimestamp(filename) {
  if (!filename || typeof filename !== 'string') return null;

  // Pattern 1: 4-digit year YYYY[-_]?MM[-_]?DD[_ -T]HH[-_.:]?MM[-_.:]?SS
  let m = filename.match(
    /(?:^|[^\d])(20\d{2})[-_]?(\d{2})[-_]?(\d{2})[_ T-](\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2})(?:[^\d]|$)/,
  );
  let year;
  let month;
  let day;
  let hour;
  let minute;
  let second;

  if (m) {
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
    hour = Number(m[4]);
    minute = Number(m[5]);
    second = Number(m[6]);
  } else {
    // Pattern 2: 2-digit year YYMMDD_HHMMSS (e.g. Samsung "Voice 261214_105512.m4a")
    m = filename.match(
      /(?:^|[^\d])(\d{2})(\d{2})(\d{2})[_ -](\d{2})(\d{2})(\d{2})(?:[^\d]|$)/,
    );
    if (!m) return null;
    year = 2000 + Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
    hour = Number(m[4]);
    minute = Number(m[5]);
    second = Number(m[6]);
  }

  if (
    year < 2000 ||
    year > 2099 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const wallEpoch = Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
  const localEpoch =
    new Date(year, month - 1, day, hour, minute, second).getTime() / 1000;
  return { wallEpoch, localEpoch };
}

/**
 * Probe an audio Blob's duration in seconds using an in-memory HTMLAudioElement.
 * Safely resolves to 0 in non-browser / jsdom environments.
 * @param {Blob} blob
 * @returns {Promise<number>}
 */
export function probeAudioDuration(blob) {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(0);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    const done = (dur) => {
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.src = '';
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(dur) && dur > 0 ? dur : 0);
    };
    const timer = setTimeout(() => done(0), 2500);
    audio.onloadedmetadata = () => {
      clearTimeout(timer);
      done(audio.duration);
    };
    audio.onerror = () => {
      clearTimeout(timer);
      done(0);
    };
    audio.src = url;
  });
}

/**
 * Extract the best available start timestamp for an audio file.
 * @param {ArrayBuffer|null} buffer
 * @param {string} filename
 * @param {number} [lastModifiedMs]
 * @param {number} [durationSec]
 * @returns {{
 *   utcEpoch: number|null,
 *   wallEpoch: number|null,
 *   durationSec: number,
 *   source: 'mvhd'|'filename'|'fileModified'|'none'
 * }}
 */
export function extractAudioTimestamp(
  buffer,
  filename,
  lastModifiedMs = 0,
  durationSec = 0,
) {
  const mp4 = buffer ? parseMp4CreationTime(buffer) : null;
  const effectiveDuration =
    durationSec > 0 ? durationSec : mp4?.durationSec || 0;

  if (mp4) {
    // Android MPEG4Writer and iOS AVAssetWriter write the `moov` -> `mvhd` box
    // when recording finishes, setting creation_time === modification_time to
    // the recording END time. Only treat creation_time as already being the
    // recording start when modification_time lags it by roughly the duration.
    const modSpan =
      mp4.modificationEpoch !== null ? mp4.modificationEpoch - mp4.utcEpoch : 0;
    // MP4 mvhd timestamps have 1 s integer resolution, so a start-written
    // creation_time has (modification_time - creation_time) within ~2 s of
    // duration (scaled down for short clips to avoid false positives).
    const toleranceSec = Math.min(2, effectiveDuration * 0.25);
    const creationIsStart =
      effectiveDuration >= 3 &&
      Math.abs(modSpan - effectiveDuration) <= toleranceSec;
    const startUtc = creationIsStart
      ? mp4.utcEpoch
      : mp4.utcEpoch - effectiveDuration;
    return {
      utcEpoch: startUtc,
      wallEpoch: null,
      durationSec: effectiveDuration,
      source: 'mvhd',
    };
  }

  const fromName = parseFilenameTimestamp(filename);
  if (fromName) {
    return {
      utcEpoch: fromName.localEpoch,
      wallEpoch: fromName.wallEpoch,
      durationSec: effectiveDuration,
      source: 'filename',
    };
  }

  if (lastModifiedMs > MIN_VALID_EPOCH_S * 1000) {
    const startUtc = lastModifiedMs / 1000 - effectiveDuration;
    return {
      utcEpoch: startUtc,
      wallEpoch: null,
      durationSec: effectiveDuration,
      source: 'fileModified',
    };
  }

  return {
    utcEpoch: null,
    wallEpoch: null,
    durationSec: effectiveDuration,
    source: 'none',
  };
}
