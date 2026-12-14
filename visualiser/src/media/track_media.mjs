// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRTrackMedia — per-track synchronized photos and voice notes.
 *
 * Keeps media anchored to walk time (`time`, in seconds from track start) and
 * completely independent of GSR peak-detection sliders. Handles:
 *   - classifying dropped image/audio files
 *   - reading timestamps (EXIF, MP4/M4A `mvhd`, filename, file.lastModified)
 *   - generating spherical "mini-globe" orb thumbnails for photo pins
 *   - matching against `track.analyzer.recordingStartTime` (+ whole-hour
 *     timezone shift suggestions)
 *   - interpolating GPS coordinates from the track path & time-aware snapping
 *     when a user drags a pin on an out-and-back route
 *   - whole-walk offset shifting and per-item nudging / cleanup
 */

import {
  extractAudioTimestamp,
  parseFilenameTimestamp,
  probeAudioDuration,
} from './audio_time_reader.mjs';
import { parseJpegExif } from './exif_reader.mjs';
import { createOrbThumbnail, resizePhotoForExport } from './orb_thumbnail.mjs';

const PHOTO_EXT_RE = /\.(jpe?g|png|webp)$/i;
const HEIC_EXT_RE = /\.(heic|heif)$/i;
const AUDIO_EXT_RE = /\.(m4a|mp4|mp3|ogg|oga|wav|webm|3gp|aac)$/i;
// EXIF always lives in the first ~64-128 KB of a JPEG; slicing avoids loading
// entire 6 MB photos into RAM just to read the shutter timestamp.
const EXIF_SLICE_BYTES = 131072;
// Small grace window at start/end of walk so photos snapped right as you start
// or stop recording still attach cleanly.
const MATCH_MARGIN_S = 10;
// When dragging a pin on an out-and-back route, prefer GPS points within ±5 min
// of the pin's current time so it stays on the right leg of the walk.
const LOCAL_SNAP_WINDOW_S = 300;

let _nextMediaSeq = 1;

export function isPhotoFile(file) {
  if (!file) return false;
  if (file.type?.startsWith('image/')) return true;
  return PHOTO_EXT_RE.test(file.name || '');
}

export function isAudioFile(file) {
  if (!file) return false;
  if (file.type?.startsWith('audio/')) return true;
  return AUDIO_EXT_RE.test(file.name || '');
}

export function isMediaFile(file) {
  return isPhotoFile(file) || isAudioFile(file);
}

export function isUnsupportedHeicFile(file) {
  if (!file) return false;
  if (file.type === 'image/heic' || file.type === 'image/heif') return true;
  return HEIC_EXT_RE.test(file.name || '');
}

/**
 * Walk duration in seconds for a track's analyzer.
 * @param {any} track
 * @returns {number}
 */
export function getTrackDuration(track) {
  const raw = track?.analyzer?.raw;
  if (!raw || raw.length === 0) return 0;
  return raw[raw.length - 1].time || 0;
}

/**
 * Interpolate (lat, lon) along `drawPoints` (preferred, since it matches the
 * smoothed route on screen) or fall back to `analyzer.getCoordinates(time)`
 * and finally EXIF GPS if the track had a GPS dropout.
 */
export function resolveMediaCoordinates(item, analyzer, drawPoints) {
  if (item.matched && Number.isFinite(item.time)) {
    const t = item.time;
    if (drawPoints && drawPoints.length > 0) {
      const pt = _interpolateDrawPoints(drawPoints, t);
      if (pt) return pt;
    }
    if (analyzer && typeof analyzer.getCoordinates === 'function') {
      const c = analyzer.getCoordinates(t);
      if (c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) {
        return { lat: c.lat, lon: c.lon };
      }
    }
  }
  if (Number.isFinite(item.exifLat) && Number.isFinite(item.exifLon)) {
    return { lat: item.exifLat, lon: item.exifLon };
  }
  return { lat: null, lon: null };
}

function _interpolateDrawPoints(drawPoints, targetTime) {
  const n = drawPoints.length;
  if (n === 0) return null;
  if (targetTime <= drawPoints[0].time) {
    return { lat: drawPoints[0].lat, lon: drawPoints[0].lon };
  }
  if (targetTime >= drawPoints[n - 1].time) {
    return { lat: drawPoints[n - 1].lat, lon: drawPoints[n - 1].lon };
  }
  // Binary search for the bracketing segment
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (drawPoints[mid].time <= targetTime) lo = mid;
    else hi = mid;
  }
  const a = drawPoints[lo];
  const b = drawPoints[hi];
  const dt = b.time - a.time;
  const frac =
    dt > 0 ? Math.max(0, Math.min(1, (targetTime - a.time) / dt)) : 0;
  return {
    lat: a.lat + (b.lat - a.lat) * frac,
    lon: a.lon + (b.lon - a.lon) * frac,
  };
}

/**
 * Snap a map (lat, lon) drag position to the nearest point on the walk,
 * preferring points close in time to `nearTime` so out-and-back routes stay on
 * the right leg of the walk.
 * @returns {{ time: number, lat: number, lon: number } | null}
 */
export function snapLatLngToTrackTime(
  lat,
  lon,
  nearTime,
  analyzer,
  drawPoints,
) {
  const pts =
    drawPoints && drawPoints.length > 0
      ? drawPoints
      : (analyzer?.raw || []).filter(
          (r) => Number.isFinite(r.lat) && Number.isFinite(r.lon),
        );
  if (!pts.length) return null;

  const cosLat = Math.cos((lat * Math.PI) / 180);
  const distSq = (p) => {
    const dLat = p.lat - lat;
    const dLon = (p.lon - lon) * cosLat;
    return dLat * dLat + dLon * dLon;
  };

  let bestLocal = null;
  let bestLocalDist = Infinity;
  let bestGlobal = null;
  let bestGlobalDist = Infinity;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const d = distSq(p);
    if (d < bestGlobalDist) {
      bestGlobalDist = d;
      bestGlobal = p;
    }
    if (
      Number.isFinite(nearTime) &&
      Math.abs(p.time - nearTime) <= LOCAL_SNAP_WINDOW_S &&
      d < bestLocalDist
    ) {
      bestLocalDist = d;
      bestLocal = p;
    }
  }

  // Prefer the local-in-time leg unless the user dragged far away (> ~150m)
  // from it and much closer to another part of the walk.
  const LOCAL_PREFER_DEG2 = 0.0014 * 0.0014; // ~150 m
  const chosen =
    bestLocal &&
    (bestLocalDist <= LOCAL_PREFER_DEG2 || bestLocalDist <= bestGlobalDist * 4)
      ? bestLocal
      : bestGlobal;

  if (!chosen) return null;
  return { time: chosen.time, lat: chosen.lat, lon: chosen.lon };
}

/**
 * Pick the best source epoch (utcEpoch vs wallEpoch) for an item against a
 * track's recordingStartTime + duration.
 */
function _pickBestSourceEpoch(utcEpoch, wallEpoch, startTime, duration) {
  const hasStart = Number.isFinite(startTime) && startTime >= 86400;
  if (!hasStart) return utcEpoch ?? wallEpoch ?? null;

  const inWindow = (ep) =>
    ep !== null &&
    ep >= startTime - MATCH_MARGIN_S &&
    ep <= startTime + duration + MATCH_MARGIN_S;

  if (inWindow(utcEpoch)) return utcEpoch;
  if (inWindow(wallEpoch)) return wallEpoch;
  // Neither landed directly inside — prefer utcEpoch if present, else wallEpoch
  return utcEpoch ?? wallEpoch ?? null;
}

/**
 * Recompute `item.time`, `item.matched`, and `(item.lat, item.lon)` for every
 * media item on `track` using `track.mediaOffsetSec` and each item's own
 * `itemOffsetSec`.
 */
export function recomputeTrackMedia(track, drawPoints) {
  if (!track) return;
  if (!Array.isArray(track.mediaItems)) track.mediaItems = [];
  if (!Number.isFinite(track.mediaOffsetSec)) track.mediaOffsetSec = 0;

  const analyzer = track.analyzer;
  const startTime = analyzer?.recordingStartTime || 0;
  const duration = getTrackDuration(track);
  const hasClock = startTime >= 86400;

  for (const item of track.mediaItems) {
    if (item.manualTime !== null && Number.isFinite(item.manualTime)) {
      item.time = Math.max(0, Math.min(duration, item.manualTime));
      item.matched = true;
    } else if (hasClock && Number.isFinite(item.sourceTimeEpoch)) {
      const rawT =
        item.sourceTimeEpoch +
        track.mediaOffsetSec +
        (item.itemOffsetSec || 0) -
        startTime;
      item.time = rawT;
      item.matched =
        rawT >= -MATCH_MARGIN_S && rawT <= duration + MATCH_MARGIN_S;
      if (item.matched) {
        item.time = Math.max(0, Math.min(duration, rawT));
      }
    } else {
      item.time = null;
      item.matched = false;
    }

    const coords = resolveMediaCoordinates(item, analyzer, drawPoints);
    item.lat = coords.lat;
    item.lon = coords.lon;
  }

  // Keep matched items in chronological order for clean UI display
  track.mediaItems.sort((a, b) => {
    if (a.matched !== b.matched) return a.matched ? -1 : 1;
    return (a.time ?? Infinity) - (b.time ?? Infinity);
  });
}

/**
 * Check whether shifting all unmatched items by an integer number of hours
 * (±1h..±12h) would match more items to the walk — catches timezone / DST
 * mismatches automatically.
 * @returns {{ shiftHours: number, shiftSec: number, wouldMatch: number } | null}
 */
export function suggestHourOffset(track) {
  if (!track?.mediaItems?.length) return null;
  const startTime = track.analyzer?.recordingStartTime || 0;
  if (startTime < 86400) return null;
  const duration = getTrackDuration(track);
  const curOffset = track.mediaOffsetSec || 0;

  const currentMatched = track.mediaItems.filter((m) => m.matched).length;
  if (currentMatched === track.mediaItems.length) return null;

  let best = null;
  for (let h = -12; h <= 12; h++) {
    if (h === 0) continue;
    const testOffset = curOffset + h * 3600;
    let count = 0;
    for (const item of track.mediaItems) {
      if (item.manualTime !== null && Number.isFinite(item.manualTime)) {
        count++;
        continue;
      }
      if (!Number.isFinite(item.sourceTimeEpoch)) continue;
      const t =
        item.sourceTimeEpoch +
        testOffset +
        (item.itemOffsetSec || 0) -
        startTime;
      if (t >= -MATCH_MARGIN_S && t <= duration + MATCH_MARGIN_S) count++;
    }
    if (
      count > currentMatched &&
      (!best ||
        count > best.wouldMatch ||
        (count === best.wouldMatch && Math.abs(h) < Math.abs(best.shiftHours)))
    ) {
      best = { shiftHours: h, shiftSec: h * 3600, wouldMatch: count };
    }
  }
  return best;
}

async function _readFileBuffer(file, isPhoto) {
  try {
    if (isPhoto && typeof file.slice === 'function') {
      return await file.slice(0, EXIF_SLICE_BYTES).arrayBuffer();
    }
    if (typeof file.arrayBuffer === 'function') {
      return await file.arrayBuffer();
    }
  } catch {
    return null;
  }
  return null;
}

async function _parsePhotoMetadata(file, buf, startTime, duration) {
  const exif = buf ? parseJpegExif(buf) : null;
  let sourceTimeEpoch = null;
  let timeSource = 'none';

  if (exif && (exif.utcEpoch !== null || exif.wallEpoch !== null)) {
    sourceTimeEpoch = _pickBestSourceEpoch(
      exif.utcEpoch,
      exif.wallEpoch,
      startTime,
      duration,
    );
    timeSource = 'exif';
  } else {
    const fnTs = parseFilenameTimestamp(file.name);
    if (fnTs) {
      sourceTimeEpoch = _pickBestSourceEpoch(
        fnTs.localEpoch,
        fnTs.wallEpoch,
        startTime,
        duration,
      );
      timeSource = 'filename';
    } else if (file.lastModified > 946684800000) {
      sourceTimeEpoch = file.lastModified / 1000;
      timeSource = 'fileModified';
    }
  }

  const thumbUrl = await createOrbThumbnail(file);
  return {
    sourceTimeEpoch,
    timeSource,
    durationSec: 0,
    exifLat: exif?.lat ?? null,
    exifLon: exif?.lon ?? null,
    directionDeg: exif?.directionDeg ?? null,
    thumbUrl,
  };
}

async function _parseAudioMetadata(file, buf, startTime, duration) {
  const probedDur = await probeAudioDuration(file);
  const audioTs = extractAudioTimestamp(
    buf,
    file.name,
    file.lastModified || 0,
    probedDur,
  );
  return {
    sourceTimeEpoch: _pickBestSourceEpoch(
      audioTs.utcEpoch,
      audioTs.wallEpoch,
      startTime,
      duration,
    ),
    timeSource: audioTs.source,
    durationSec: audioTs.durationSec || 0,
    exifLat: null,
    exifLon: null,
    directionDeg: null,
    thumbUrl: null,
  };
}

/**
 * Parse and attach an array of image/audio Files to `track`.
 * @param {any} track
 * @param {File[]} files
 * @param {Array<{time:number, lat:number, lon:number}>|null} [drawPoints]
 * @returns {Promise<{ added: any[], skippedDuplicates: number, photoCount: number, audioCount: number, matchedCount: number, unmatchedCount: number, hourSuggestion: { shiftHours: number, shiftSec: number, wouldMatch: number } | null }>}
 */
export async function ingestMediaFiles(track, files, drawPoints) {
  if (!track) {
    return {
      added: [],
      skippedDuplicates: 0,
      photoCount: 0,
      audioCount: 0,
      matchedCount: 0,
      unmatchedCount: 0,
      hourSuggestion: null,
    };
  }
  if (!Array.isArray(track.mediaItems)) track.mediaItems = [];
  if (!Number.isFinite(track.mediaOffsetSec)) track.mediaOffsetSec = 0;

  const startTime = track.analyzer?.recordingStartTime || 0;
  const duration = getTrackDuration(track);
  const added = [];
  let skippedDuplicates = 0;
  let photoCount = 0;
  let audioCount = 0;

  const existingKeys = new Set(
    track.mediaItems
      .filter((m) => m.fileSize > 0)
      .map((m) => `${m.name}|${m.fileSize}|${m.fileLastModified || 0}`),
  );

  for (const file of files) {
    const isPhoto = isPhotoFile(file);
    const isAudio = !isPhoto && isAudioFile(file);
    if (!isPhoto && !isAudio) continue;

    const fileSize = Number(file.size) || 0;
    const fileLastModified = Number(file.lastModified) || 0;
    const dupKey = `${file.name || ''}|${fileSize}|${fileLastModified}`;
    if (fileSize > 0 && existingKeys.has(dupKey)) {
      skippedDuplicates++;
      continue;
    }
    if (fileSize > 0) existingKeys.add(dupKey);

    const buf = await _readFileBuffer(file, isPhoto);
    const meta = isPhoto
      ? await _parsePhotoMetadata(file, buf, startTime, duration)
      : await _parseAudioMetadata(file, buf, startTime, duration);
    if (isPhoto) photoCount++;
    else audioCount++;

    const objectUrl =
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function' &&
      typeof Blob !== 'undefined' &&
      file instanceof Blob
        ? URL.createObjectURL(file)
        : null;

    const item = {
      id: `media_${Date.now()}_${_nextMediaSeq++}`,
      type: isPhoto ? 'photo' : 'audio',
      name: file.name || (isPhoto ? 'photo.jpg' : 'voice.m4a'),
      fileSize,
      fileLastModified,
      mime: file.type || (isPhoto ? 'image/jpeg' : 'audio/mp4'),
      blob: file,
      objectUrl,
      ...meta,
      itemOffsetSec: 0,
      manualTime: null,
      time: null,
      matched: false,
      lat: null,
      lon: null,
    };

    track.mediaItems.push(item);
    added.push(item);
  }

  recomputeTrackMedia(track, drawPoints);

  const matchedCount = added.filter((m) => m.matched).length;
  const unmatchedCount = added.length - matchedCount;
  const hourSuggestion = suggestHourOffset(track);

  return {
    added,
    skippedDuplicates,
    photoCount,
    audioCount,
    matchedCount,
    unmatchedCount,
    hourSuggestion,
  };
}

export function setTrackMediaOffset(track, offsetSec, drawPoints) {
  if (!track) return;
  track.mediaOffsetSec = Number.isFinite(offsetSec) ? offsetSec : 0;
  recomputeTrackMedia(track, drawPoints);
}

export function shiftTrackMediaOffset(track, deltaSec, drawPoints) {
  if (!track) return;
  const next = (track.mediaOffsetSec || 0) + deltaSec;
  setTrackMediaOffset(track, next, drawPoints);
}

export function nudgeMediaItem(track, itemId, deltaSec, drawPoints) {
  const item = track?.mediaItems?.find((m) => m.id === itemId);
  if (!item) return null;
  if (item.manualTime !== null && Number.isFinite(item.manualTime)) {
    item.manualTime = Math.max(
      0,
      Math.min(getTrackDuration(track), item.manualTime + deltaSec),
    );
  } else {
    item.itemOffsetSec = (item.itemOffsetSec || 0) + deltaSec;
  }
  recomputeTrackMedia(track, drawPoints);
  return item;
}

export function setMediaItemTime(track, itemId, newTimeSec, drawPoints) {
  const item = track?.mediaItems?.find((m) => m.id === itemId);
  if (!item || !Number.isFinite(newTimeSec)) return null;
  const clamped = Math.max(0, Math.min(getTrackDuration(track), newTimeSec));
  const startTime = track.analyzer?.recordingStartTime || 0;
  if (startTime >= 86400 && Number.isFinite(item.sourceTimeEpoch)) {
    item.manualTime = null;
    item.itemOffsetSec =
      clamped + startTime - item.sourceTimeEpoch - (track.mediaOffsetSec || 0);
  } else {
    item.manualTime = clamped;
  }
  recomputeTrackMedia(track, drawPoints);
  return item;
}

export function resetMediaItem(track, itemId, drawPoints) {
  const item = track?.mediaItems?.find((m) => m.id === itemId);
  if (!item) return null;
  item.itemOffsetSec = 0;
  item.manualTime = null;
  recomputeTrackMedia(track, drawPoints);
  return item;
}

export function removeMediaItem(track, itemId) {
  if (!track?.mediaItems) return false;
  const idx = track.mediaItems.findIndex((m) => m.id === itemId);
  if (idx === -1) return false;
  const [removed] = track.mediaItems.splice(idx, 1);
  if (
    removed?.objectUrl &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(removed.objectUrl);
  }
  return true;
}

export function cleanupTrackMedia(track) {
  if (!track?.mediaItems) return;
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const item of track.mediaItems) {
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    }
  }
  track.mediaItems = [];
}

function _sanitizeMediaFilename(name, fallback) {
  const clean = String(name || fallback).replace(/[^a-zA-Z0-9._-]/g, '_');
  return clean || fallback;
}

/**
 * Bundle a track's synchronized photos and voice notes into a JSZip instance
 * and return the manifest metadata fields to merge into that track's manifest
 * entry (or null when the track has no media).
 * @param {any} track
 * @param {string} trackSlug
 * @param {any} zip
 * @param {{ resizePhotos?: boolean }} [opts]
 * @returns {Promise<{ mediaOffsetSec: number, mediaHidden: boolean, media: any[] } | null>}
 */
export async function serializeTrackMediaForZip(
  track,
  trackSlug,
  zip,
  { resizePhotos = true } = {},
) {
  const items = track?.mediaItems;
  if (!items || items.length === 0) return null;

  const manifestMedia = [];
  let photoSeq = 1;
  let audioSeq = 1;

  for (const item of items) {
    if (!item?.blob) continue;
    const isPhoto = item.type === 'photo';
    const seq = String(isPhoto ? photoSeq++ : audioSeq++).padStart(3, '0');
    const safeName = _sanitizeMediaFilename(
      item.name,
      isPhoto ? 'photo.jpg' : 'voice.m4a',
    );
    let payload = item.blob;
    let mime = item.mime || (isPhoto ? 'image/jpeg' : 'audio/mp4');

    if (isPhoto && resizePhotos) {
      const resized = await resizePhotoForExport(item.blob);
      payload = resized.blob;
      mime = resized.mime;
    }

    const finalName =
      isPhoto && mime === 'image/jpeg'
        ? safeName.replace(/\.(png|webp)$/i, '.jpg')
        : safeName;
    const folder = isPhoto ? 'photos' : 'audio';
    const zipPath = `media/${trackSlug}/${folder}/${seq}_${finalName}`;
    const zipBytes =
      typeof payload.arrayBuffer === 'function'
        ? new Uint8Array(await payload.arrayBuffer())
        : payload;
    zip.file(zipPath, zipBytes);

    manifestMedia.push({
      id: item.id,
      type: item.type,
      file: zipPath,
      name: item.name,
      mime,
      durationSec: item.durationSec || 0,
      sourceTimeEpoch: item.sourceTimeEpoch ?? null,
      timeSource: item.timeSource || 'none',
      itemOffsetSec: item.itemOffsetSec || 0,
      manualTime: item.manualTime ?? null,
      exifLat: item.exifLat ?? null,
      exifLon: item.exifLon ?? null,
      directionDeg: item.directionDeg ?? null,
    });
  }

  if (manifestMedia.length === 0) return null;
  return {
    mediaOffsetSec: track.mediaOffsetSec || 0,
    mediaHidden: !!track.mediaHidden,
    media: manifestMedia,
  };
}

/**
 * Restore a track's synchronized photos and voice notes from a loaded JSZip
 * project entry.
 * @param {any} track
 * @param {any} manifestEntry
 * @param {any} zip
 */
export async function restoreTrackMediaFromZip(track, manifestEntry, zip) {
  if (!track || !manifestEntry) return;
  track.mediaOffsetSec = Number(manifestEntry.mediaOffsetSec) || 0;
  track.mediaHidden = !!manifestEntry.mediaHidden;
  track.mediaItems = [];

  const list = manifestEntry.media;
  if (!Array.isArray(list) || list.length === 0) return;

  for (const m of list) {
    const zipEntry = m?.file ? zip.file(m.file) : null;
    if (!zipEntry) continue;
    let blob;
    try {
      const bytes = await zipEntry.async('uint8array');
      blob = new Blob([bytes], {
        type: m.mime || (m.type === 'photo' ? 'image/jpeg' : 'audio/mp4'),
      });
    } catch {
      continue;
    }

    const isPhoto = m.type === 'photo';
    const thumbUrl = isPhoto ? await createOrbThumbnail(blob) : null;
    const objectUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : null;

    track.mediaItems.push({
      id: m.id || `media_${Date.now()}_${_nextMediaSeq++}`,
      type: isPhoto ? 'photo' : 'audio',
      name: m.name || (isPhoto ? 'photo.jpg' : 'voice.m4a'),
      fileSize: blob.size || 0,
      fileLastModified: 0,
      mime: m.mime || (isPhoto ? 'image/jpeg' : 'audio/mp4'),
      blob,
      objectUrl,
      thumbUrl,
      sourceTimeEpoch: Number.isFinite(m.sourceTimeEpoch)
        ? m.sourceTimeEpoch
        : null,
      timeSource: m.timeSource || 'none',
      itemOffsetSec: Number(m.itemOffsetSec) || 0,
      manualTime: Number.isFinite(m.manualTime) ? m.manualTime : null,
      time: null,
      durationSec: Number(m.durationSec) || 0,
      matched: false,
      lat: null,
      lon: null,
      exifLat: Number.isFinite(m.exifLat) ? m.exifLat : null,
      exifLon: Number.isFinite(m.exifLon) ? m.exifLon : null,
      directionDeg: Number.isFinite(m.directionDeg) ? m.directionDeg : null,
    });
  }

  recomputeTrackMedia(track, null);
}

/**
 * Format an offset in seconds as a compact human-readable string like "+1h 12s" or "-14 s".
 * @param {number} sec
 * @returns {string}
 */
export function formatOffsetSeconds(sec) {
  if (!sec) return '0 s';
  const sign = sec > 0 ? '+' : '−';
  const abs = Math.round(Math.abs(sec));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  const parts = [];
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s || parts.length === 0) parts.push(`${s}s`);
  return `${sign}${parts.join(' ')}`;
}
