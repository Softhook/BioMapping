// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * When a voice note (.m4a, .mp4, .mp3, .ogg, .wav, .webm, .3gp) was recorded,
 * from the best clue in the file:
 *   1. Internal MP4/M4A `mvhd` creation_time (UTC seconds, kept when the file
 *      is copied or sent), minus the clip's length when it was written as the
 *      recording finished (as Android `MPEG4Writer` / iOS `AVAssetWriter` do)
 *   2. Date/time embedded in the filename (e.g. `Recording_20261214_105512.m4a`,
 *      `Voice 261214_105512.m4a`)
 *   3. `file.lastModified` minus the clip's length (wrong for a copied file)
 */

// Seconds between 1904-01-01 00:00:00 UTC (MP4/QuickTime epoch) and 1970-01-01
const MP4_EPOCH_OFFSET_S = 2082844800;
// Sanity floor: ignore 0 / 1970 / pre-2000 unset timestamps
const MIN_VALID_EPOCH_S = 946684800; // 2000-01-01T00:00:00Z
// The box types an MP4/M4A file can start with.
const MP4_FIRST_BOXES = new Set(['ftyp', 'moov', 'mdat', 'free', 'wide']);
// Far more than any recording's `moov` box; a bigger one is a broken file.
const MAX_MOOV_BYTES = 32 * 1024 * 1024;
// Upper bound on top-level MP4 boxes to avoid spinning on malformed files.
const MAX_TOP_LEVEL_BOXES = 256;

function readFourCC(view, offset) {
  return (
    String.fromCharCode(view.getUint8(offset)) +
    String.fromCharCode(view.getUint8(offset + 1)) +
    String.fromCharCode(view.getUint8(offset + 2)) +
    String.fromCharCode(view.getUint8(offset + 3))
  );
}

/**
 * Read just the `moov` box of an MP4/M4A file, hopping over the sound itself,
 * so an hour-long recording isn't loaded into memory for its start time.
 * @param {File} file
 * @returns {Promise<ArrayBuffer|null>} null when the file isn't MP4
 */
export async function readMp4Header(file) {
  if (typeof file.slice !== 'function') return file.arrayBuffer();
  let offset = 0;
  let boxes = 0;
  while (offset + 8 <= file.size && boxes < MAX_TOP_LEVEL_BOXES) {
    boxes++;
    const head = new DataView(
      await file.slice(offset, offset + 16).arrayBuffer(),
    );
    const type = readFourCC(head, 4);
    if (offset === 0 && !MP4_FIRST_BOXES.has(type)) return null;
    let size = head.getUint32(0, false);
    const headerSize = size === 1 ? 16 : 8;
    if (size === 0) size = file.size - offset;
    else if (size === 1) {
      if (head.byteLength < 16) return null;
      size = head.getUint32(8, false) * 4294967296 + head.getUint32(12, false);
    }
    if (size < headerSize) return null;
    if (type === 'moov') {
      return size <= MAX_MOOV_BYTES
        ? file.slice(offset, offset + size).arrayBuffer()
        : null;
    }
    offset += size;
  }
  return null;
}

/**
 * Iterate direct child boxes inside `[start, end)` of `view`.
 * @param {DataView} view
 * @param {number} start
 * @param {number} end
 * @param {(type: string, payload: number, boxEnd: number) => boolean|void} visit
 */
function _visitBoxes(view, start, end, visit) {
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
    if (visit(type, pos + headerSize, pos + size) === true) return true;
    pos += size;
  }
  return false;
}

/**
 * True when an MP4/M4A header (`moov` box or whole file) contains a video track
 * (`trak -> mdia -> hdlr` with handler type `'vide'`).
 * @param {ArrayBuffer|null} buffer
 * @returns {boolean}
 */
export function mp4HasVideoTrack(buffer) {
  if (!buffer || buffer.byteLength < 16) return false;
  const view = new DataView(buffer);
  const len = view.byteLength;
  if (!MP4_FIRST_BOXES.has(readFourCC(view, 4))) return false;
  return Boolean(
    _visitBoxes(view, 0, len, (topType, moovStart, moovEnd) => {
      if (topType !== 'moov') return false;
      return _visitBoxes(view, moovStart, moovEnd, (t, trakStart, trakEnd) => {
        if (t !== 'trak') return false;
        return _visitBoxes(
          view,
          trakStart,
          trakEnd,
          (m, mdiaStart, mdiaEnd) => {
            if (m !== 'mdia') return false;
            return _visitBoxes(
              view,
              mdiaStart,
              mdiaEnd,
              (h, hdlrStart, hdlrEnd) => {
                if (h !== 'hdlr' || hdlrStart + 12 > hdlrEnd) return false;
                return readFourCC(view, hdlrStart + 8) === 'vide';
              },
            );
          },
        );
      });
    }),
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
  if (!MP4_FIRST_BOXES.has(readFourCC(view, 4))) return null;
  let found = null;
  _visitBoxes(view, 0, view.byteLength, (type, start, end) => {
    if (type !== 'moov') return false;
    found = _findMvhdInMoov(view, start, end);
    return true;
  });
  return found;
}

function _findMvhdInMoov(view, start, end) {
  let found = null;
  _visitBoxes(view, start, end, (type, payload, boxEnd) => {
    if (type !== 'mvhd') return false;
    if (payload + 20 > boxEnd) return true;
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
      if (payload + 32 > boxEnd) return true;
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
      return true;
    }

    const utcEpoch = creationTimeMp4 - MP4_EPOCH_OFFSET_S;
    if (utcEpoch < MIN_VALID_EPOCH_S) return true;
    const modEpochRaw = modificationTimeMp4 - MP4_EPOCH_OFFSET_S;
    const modificationEpoch =
      modEpochRaw >= MIN_VALID_EPOCH_S ? modEpochRaw : null;
    const durationSec =
      timescale > 0 && durationRaw > 0 ? durationRaw / timescale : null;
    found = { utcEpoch, modificationEpoch, durationSec };
    return true;
  });
  return found;
}

/**
 * Parse a date/time embedded in common Android recorder & camera filenames.
 * Returns both `wallEpoch` (digits treated as UTC) and `localEpoch` (digits
 * interpreted in the browser's current local timezone).
 *
 * Examples handled:
 *   - `Recording_20261214_105512.m4a`
 *   - `PXL_20261214_105512123.jpg` / `IMG_20261214_105512123_HDR.jpg`
 *     (the last three digits are milliseconds)
 *   - `2026-12-14_10-55-12.m4a` / `2026-12-14 10.55.12.wav`
 *   - `Voice 261214_105512.m4a` (Samsung 2-digit year)
 *
 * @param {string} filename
 * @returns {{ wallEpoch: number, localEpoch: number } | null}
 */
export function parseFilenameTimestamp(filename) {
  if (!filename || typeof filename !== 'string') return null;

  // Pattern 1: 4-digit year YYYY[-_]?MM[-_]?DD[_ -T]HH[-_.:]?MM[-_.:]?SS[mmm]
  let m = filename.match(
    /(?:^|[^\d])(20\d{2})[-_]?(\d{2})[-_]?(\d{2})[_ T-](\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2})(?:\d{3})?(?:[^\d]|$)/,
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
 * How long a recording lasts, in seconds, by asking the browser. 0 when it
 * can't tell; throws when it can't play the file at all.
 * @param {Blob} blob
 * @returns {Promise<number>}
 */
export async function probeAudioDuration(blob) {
  if (
    typeof document === 'undefined' ||
    !(blob instanceof Blob) ||
    typeof URL?.createObjectURL !== 'function'
  ) {
    return 0;
  }
  const url = URL.createObjectURL(blob);
  const audio = document.createElement('audio');
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => resolve(0), 2500);
      audio.onloadedmetadata = () =>
        // Infinity: some recorders leave the length out.
        resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      audio.onerror = () => reject(new Error('Not a sound we can play'));
      audio.preload = 'metadata';
      audio.src = url;
    });
  } finally {
    clearTimeout(timer);
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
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
