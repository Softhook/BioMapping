// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Pure binary EXIF reader for JPEG photos — zero external dependencies.
 *
 * Reads the shutter timestamp (`DateTimeOriginal` + optional `OffsetTimeOriginal`
 * and `SubSecTimeOriginal`, falling back to `DateTimeDigitized` / `DateTime`)
 * and optional GPS coordinates + compass bearing (`GPSImgDirection`) directly
 * from an ArrayBuffer.
 *
 * Returns both:
 *   - `utcEpoch`  : true UTC Unix seconds when a timezone offset tag is present
 *                   (or null if the camera omitted OffsetTimeOriginal)
 *   - `wallEpoch` : Unix seconds treating the EXIF local date/time digits as UTC
 *                   (matches devices whose RTC stores local wall time without a
 *                   timezone, and lets callers auto-detect exact-hour offsets)
 */

const TAG_DATETIME = 0x0132;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const TAG_DATETIME_ORIGINAL = 0x9003;
const TAG_DATETIME_DIGITIZED = 0x9004;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;
const TAG_OFFSET_TIME = 0x9010;
const TAG_SUBSEC_TIME_ORIGINAL = 0x9291;

const GPS_LAT_REF = 0x0001;
const GPS_LAT = 0x0002;
const GPS_LON_REF = 0x0003;
const GPS_LON = 0x0004;
const GPS_IMG_DIRECTION = 0x0011;

/**
 * Parse an EXIF ASCII date string ("YYYY:MM:DD HH:MM:SS") into UTC-treated
 * epoch seconds (wallEpoch), plus optional sub-seconds.
 * @param {string} dateStr
 * @param {string|null} [subSecStr]
 * @returns {number|null}
 */
export function parseExifDateString(dateStr, subSecStr = null) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const m = dateStr
    .trim()
    .match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    year < 2000 ||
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
  let frac = 0;
  if (subSecStr && /^\d+$/.test(subSecStr.trim())) {
    const s = subSecStr.trim();
    frac = Number(s) / 10 ** s.length;
  }
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 + frac;
}

/**
 * The same clock digits as `wallEpoch`, read as this computer's local time
 * instead of as UTC.
 * @param {number} wallEpoch
 * @returns {number} Unix seconds
 */
export function localFromWallEpoch(wallEpoch) {
  const d = new Date(wallEpoch * 1000);
  return (
    new Date(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ).getTime() / 1000
  );
}

/**
 * Parse an EXIF timezone offset string like "+01:00", "-05:30", or "Z" into
 * seconds east of UTC.
 * @param {string|null} offsetStr
 * @returns {number|null}
 */
export function parseExifOffsetSeconds(offsetStr) {
  if (!offsetStr || typeof offsetStr !== 'string') return null;
  const s = offsetStr.trim();
  if (s === 'Z' || s === 'z') return 0;
  const m = s.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 3600 + Number(m[3]) * 60);
}

/**
 * Read a null-terminated ASCII string from a DataView.
 * @param {DataView} view
 * @param {number} offset
 * @param {number} length
 * @returns {string}
 */
function readAscii(view, offset, length) {
  if (offset < 0 || offset + length > view.byteLength) return '';
  let out = '';
  for (let i = 0; i < length; i++) {
    const ch = view.getUint8(offset + i);
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

/**
 * Read an unsigned rational (numerator / denominator) at `offset`.
 * @param {DataView} view
 * @param {number} offset
 * @param {boolean} le
 * @returns {number}
 */
function readRational(view, offset, le) {
  if (offset < 0 || offset + 8 > view.byteLength) return NaN;
  const num = view.getUint32(offset, le);
  const den = view.getUint32(offset + 4, le);
  return den ? num / den : NaN;
}

/**
 * Read all entries of one TIFF IFD into a Map<tagId, { type, count, valueOffset }>.
 * @param {DataView} view
 * @param {number} tiffStart
 * @param {number} ifdOffset
 * @param {boolean} le
 */
function readIfd(view, tiffStart, ifdOffset, le) {
  const entries = new Map();
  const base = tiffStart + ifdOffset;
  if (base < tiffStart || base + 2 > view.byteLength) return entries;
  const count = view.getUint16(base, le);
  for (let i = 0; i < count; i++) {
    const pos = base + 2 + i * 12;
    if (pos + 12 > view.byteLength) break;
    const tag = view.getUint16(pos, le);
    const type = view.getUint16(pos + 2, le);
    const numValues = view.getUint32(pos + 4, le);
    const valueFieldPos = pos + 8;
    entries.set(tag, { type, count: numValues, valueFieldPos });
  }
  return entries;
}

/**
 * Resolve the byte offset of an IFD entry's value payload.
 * @param {DataView} view
 * @param {number} tiffStart
 * @param {{ type: number, count: number, valueFieldPos: number }} entry
 * @param {boolean} le
 * @returns {number}
 */
function resolveEntryOffset(view, tiffStart, entry, le) {
  const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
  const byteSize = (typeSizes[entry.type] || 1) * entry.count;
  if (byteSize <= 4) return entry.valueFieldPos;
  return tiffStart + view.getUint32(entry.valueFieldPos, le);
}

function readEntryString(view, tiffStart, entry, le) {
  if (!entry) return null;
  const off = resolveEntryOffset(view, tiffStart, entry, le);
  return readAscii(view, off, entry.count);
}

function readEntryUint32(view, entry, le) {
  if (!entry) return null;
  if (entry.type === 3) return view.getUint16(entry.valueFieldPos, le);
  return view.getUint32(entry.valueFieldPos, le);
}

function readGpsDms(view, tiffStart, entry, ref, le) {
  if (!entry || entry.count < 3) return null;
  const off = resolveEntryOffset(view, tiffStart, entry, le);
  const d = readRational(view, off, le);
  const m = readRational(view, off + 8, le);
  const s = readRational(view, off + 16, le);
  if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) {
    return null;
  }
  let deg = d + m / 60 + s / 3600;
  if (ref === 'S' || ref === 'W') deg = -deg;
  return deg;
}

/**
 * Parse EXIF timestamp and optional GPS info from a JPEG ArrayBuffer.
 * @param {ArrayBuffer} buffer
 * @returns {{
 *   utcEpoch: number|null,
 *   wallEpoch: number|null,
 *   offsetStr: string|null,
 *   lat: number|null,
 *   lon: number|null,
 *   directionDeg: number|null,
 * } | null}
 */
export function parseJpegExif(buffer) {
  if (!buffer || buffer.byteLength < 12) return null;
  const view = new DataView(buffer);
  // JPEG SOI marker: 0xFFD8
  if (view.getUint16(0, false) !== 0xffd8) return null;

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    // Skip any 0xFF fill bytes preceding the marker byte.
    while (offset + 1 < view.byteLength && view.getUint8(offset + 1) === 0xff) {
      offset++;
    }
    if (offset + 2 > view.byteLength) break;
    const marker = view.getUint8(offset + 1);
    // SOS (0xDA) or EOI (0xD9) means image payload started — no more metadata
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > view.byteLength) break;
    const segLen = view.getUint16(offset + 2, false);
    if (segLen < 2 || offset + 2 + segLen > view.byteLength) break;

    if (marker === 0xe1 && segLen >= 14) {
      const header = readAscii(view, offset + 4, 6);
      if (header === 'Exif') {
        const tiffStart = offset + 10;
        const endian = readAscii(view, tiffStart, 2);
        if (endian !== 'II' && endian !== 'MM') return null;
        const le = endian === 'II';
        if (view.getUint16(tiffStart + 2, le) !== 42) return null;
        const firstIfdOffset = view.getUint32(tiffStart + 4, le);
        const ifd0 = readIfd(view, tiffStart, firstIfdOffset, le);

        const exifPtr = readEntryUint32(view, ifd0.get(TAG_EXIF_IFD), le);
        const exifIfd =
          exifPtr !== null ? readIfd(view, tiffStart, exifPtr, le) : new Map();

        const gpsPtr = readEntryUint32(view, ifd0.get(TAG_GPS_IFD), le);
        const gpsIfd =
          gpsPtr !== null ? readIfd(view, tiffStart, gpsPtr, le) : new Map();

        const dateStr =
          readEntryString(
            view,
            tiffStart,
            exifIfd.get(TAG_DATETIME_ORIGINAL),
            le,
          ) ||
          readEntryString(
            view,
            tiffStart,
            exifIfd.get(TAG_DATETIME_DIGITIZED),
            le,
          ) ||
          readEntryString(view, tiffStart, ifd0.get(TAG_DATETIME), le);

        const subSecStr = readEntryString(
          view,
          tiffStart,
          exifIfd.get(TAG_SUBSEC_TIME_ORIGINAL),
          le,
        );
        const offsetStr =
          readEntryString(
            view,
            tiffStart,
            exifIfd.get(TAG_OFFSET_TIME_ORIGINAL),
            le,
          ) ||
          readEntryString(view, tiffStart, exifIfd.get(TAG_OFFSET_TIME), le);

        const wallEpoch = parseExifDateString(dateStr, subSecStr);
        const tzSec = parseExifOffsetSeconds(offsetStr);
        const utcEpoch =
          wallEpoch !== null && tzSec !== null ? wallEpoch - tzSec : null;

        const latRef = readEntryString(
          view,
          tiffStart,
          gpsIfd.get(GPS_LAT_REF),
          le,
        );
        const lonRef = readEntryString(
          view,
          tiffStart,
          gpsIfd.get(GPS_LON_REF),
          le,
        );
        let lat = readGpsDms(view, tiffStart, gpsIfd.get(GPS_LAT), latRef, le);
        let lon = readGpsDms(view, tiffStart, gpsIfd.get(GPS_LON), lonRef, le);
        if (
          !Number.isFinite(lat) ||
          !Number.isFinite(lon) ||
          Math.abs(lat) > 90 ||
          Math.abs(lon) > 180 ||
          (lat === 0 && lon === 0)
        ) {
          lat = null;
          lon = null;
        }

        let directionDeg = null;
        const dirEntry = gpsIfd.get(GPS_IMG_DIRECTION);
        if (dirEntry) {
          const dirOff = resolveEntryOffset(view, tiffStart, dirEntry, le);
          const dirVal = readRational(view, dirOff, le);
          if (Number.isFinite(dirVal)) directionDeg = dirVal;
        }

        return {
          utcEpoch,
          wallEpoch,
          offsetStr: offsetStr || null,
          lat,
          lon,
          directionDeg,
        };
      }
    }
    offset += 2 + segLen;
  }

  return null;
}
