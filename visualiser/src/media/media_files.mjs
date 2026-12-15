// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Photo and voice-note files in and out: reading the ones a person adds
 * (time, GPS, thumbnail), and saving to / opening from a project .zip. What a
 * file's time means for the walk is track_media.mjs's job.
 *
 * Reading never touches the walk: readMediaFiles() can take a while, and the
 * walk may be removed meanwhile, so attachMediaItems() adds the results in one
 * step afterwards.
 */

import {
  extractAudioTimestamp,
  parseFilenameTimestamp,
  probeAudioDuration,
  readMp4Header,
} from './audio_time_reader.mjs';
import { localFromWallEpoch, parseJpegExif } from './exif_reader.mjs';
import { createOrbThumbnail, resizePhotoForExport } from './orb_thumbnail.mjs';
import { pickSourceTime, recomputeTrackMedia } from './track_media.mjs';

const PHOTO_EXT_RE = /\.(jpe?g|png|webp)$/i;
const HEIC_EXT_RE = /\.(heic|heif)$/i;
const AUDIO_EXT_RE = /\.(m4a|mp4|mp3|ogg|oga|wav|webm|3gp|aac)$/i;
// EXIF sits at the start of a JPEG: no need to read a whole 6 MB photo for it.
const EXIF_SLICE_BYTES = 131072;
// File dates before 2000 are unset clocks.
const MIN_FILE_DATE_MS = 946684800000;

let nextId = 1;

export function isPhotoFile(file) {
  return Boolean(
    file?.type?.startsWith('image/') || PHOTO_EXT_RE.test(file?.name || ''),
  );
}

export function isAudioFile(file) {
  return Boolean(
    file?.type?.startsWith('audio/') || AUDIO_EXT_RE.test(file?.name || ''),
  );
}

/** iPhone photos most browsers can't show. */
export function isUnsupportedHeicFile(file) {
  return Boolean(
    /^image\/hei[cf]$/.test(file?.type || '') ||
      HEIC_EXT_RE.test(file?.name || ''),
  );
}

export function isMediaFile(file) {
  return isPhotoFile(file) || isAudioFile(file);
}

const hasDetail = (file) => Number(file.size) > 0;
const fileKey = (name, size, modified) => `${name}|${size}|${modified || 0}`;
const itemKey = (m) => fileKey(m.name, m.fileSize, m.fileLastModified);

/** The EXIF or MP4 header bytes of a file, or null if it has none / can't be read. */
async function readHeader(file, isPhoto) {
  if (!isPhoto) return readMp4Header(file);
  const part = file.slice ? file.slice(0, EXIF_SLICE_BYTES) : file;
  return part.arrayBuffer();
}

async function readPhoto(file) {
  // Throws when the browser can't show the picture.
  const thumbUrl = await createOrbThumbnail(file);
  const exif = parseJpegExif(await readHeader(file, true));
  const fromName = parseFilenameTimestamp(file.name);
  const found = { thumbUrl, durationSec: 0 };
  if (exif) {
    found.exifLat = exif.lat;
    found.exifLon = exif.lon;
    found.directionDeg = exif.directionDeg;
  }
  if (exif?.wallEpoch) {
    // A photo that states its time zone has one possible time. Without one,
    // take the digits as this computer's local time, then as UTC.
    return {
      ...found,
      timeSource: 'exif',
      times: Number.isFinite(exif.utcEpoch)
        ? [exif.utcEpoch]
        : [localFromWallEpoch(exif.wallEpoch), exif.wallEpoch],
    };
  }
  if (fromName) {
    return {
      ...found,
      timeSource: 'filename',
      times: [fromName.localEpoch, fromName.wallEpoch],
    };
  }
  const dated = file.lastModified > MIN_FILE_DATE_MS;
  return {
    ...found,
    timeSource: dated ? 'fileModified' : 'none',
    times: dated ? [file.lastModified / 1000] : [],
  };
}

async function readAudio(file) {
  const found = extractAudioTimestamp(
    await readHeader(file, false),
    file.name,
    file.lastModified || 0,
    await probeAudioDuration(file),
  );
  return {
    thumbUrl: null,
    durationSec: found.durationSec || 0,
    timeSource: found.source,
    times: [found.utcEpoch, found.wallEpoch],
  };
}

/** A complete item from what is known about it; anything missing is empty. */
function makeItem(type, blob, details) {
  const isPhoto = type === 'photo';
  const canLink =
    typeof URL?.createObjectURL === 'function' && blob instanceof Blob;
  return {
    name: isPhoto ? 'photo.jpg' : 'voice.m4a',
    fileSize: 0,
    fileLastModified: 0,
    thumbUrl: null,
    durationSec: 0,
    timeSource: 'none',
    sourceTimeEpoch: null,
    itemOffsetSec: 0,
    manualTime: null,
    exifLat: null,
    exifLon: null,
    directionDeg: null,
    ...details,
    id: `media_${nextId++}`,
    type,
    mime: details.mime || (isPhoto ? 'image/jpeg' : 'audio/mp4'),
    blob,
    objectUrl: canLink ? URL.createObjectURL(blob) : null,
    // Worked out by recomputeTrackMedia().
    time: null,
    matched: false,
    leadSec: 0,
    lat: null,
    lon: null,
  };
}

/**
 * Read photo and audio files. One bad file never stops the others.
 * @param {File[]} files
 * @param {{known?: any[], onProgress?: (done: number, of: number) => void}} [opts]
 *   known: items the walk already has, so the same file isn't added twice
 * @returns {Promise<{items: any[], duplicates: number, unreadable: string[]}>}
 */
export async function readMediaFiles(files, { known = [], onProgress } = {}) {
  const seen = new Set(known.filter((m) => m.fileSize > 0).map(itemKey));
  const items = [];
  const unreadable = [];
  let duplicates = 0;

  for (const [i, file] of files.entries()) {
    onProgress?.(i, files.length);
    const key = fileKey(file.name, file.size, file.lastModified);
    if (hasDetail(file) && seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    const isPhoto = isPhotoFile(file);
    if (!isPhoto && !isAudioFile(file)) continue;
    try {
      const { times, ...details } = await (isPhoto
        ? readPhoto(file)
        : readAudio(file));
      const item = makeItem(isPhoto ? 'photo' : 'audio', file, {
        ...details,
        ...(file.name ? { name: file.name } : {}),
        mime: file.type,
        fileSize: Number(file.size) || 0,
        fileLastModified: Number(file.lastModified) || 0,
      });
      items.push({ item, times });
    } catch (err) {
      console.warn(`Could not read "${file.name}":`, err);
      unreadable.push(file.name);
    }
  }
  return { items, duplicates, unreadable };
}

/**
 * Add what readMediaFiles() read to a walk.
 * @returns {any[]} the items added
 */
export function attachMediaItems(track, read, drawPoints) {
  const added = read.map(({ item, times }) => {
    item.sourceTimeEpoch = pickSourceTime(track, times, item.durationSec);
    return item;
  });
  track.mediaItems.push(...added);
  recomputeTrackMedia(track, drawPoints);
  return added;
}

// ── Project .zip ─────────────────────────────────────────────────────────────

// What a project file keeps about each item, besides the file itself.
const SAVED_FIELDS = [
  'type',
  'name',
  'mime',
  'fileSize',
  'fileLastModified',
  'durationSec',
  'sourceTimeEpoch',
  'timeSource',
  'itemOffsetSec',
  'manualTime',
  'exifLat',
  'exifLon',
  'directionDeg',
];
const TEXT_FIELDS = new Set(['type', 'name', 'mime', 'timeSource']);
const ZERO_FIELDS = new Set([
  'fileSize',
  'fileLastModified',
  'durationSec',
  'itemOffsetSec',
]);

/**
 * Put a walk's photos and voice notes into a project zip.
 * @param {any} track
 * @param {string} trackSlug - folder name inside the zip
 * @param {any} zip - JSZip
 * @returns {Promise<{fields: object, failed: string[]}>} `fields` go into the
 *   walk's manifest entry; `failed` names files that could not be read (moved
 *   or deleted since they were added, say) and so are not in the zip
 */
export async function serializeTrackMediaForZip(track, trackSlug, zip) {
  const media = [];
  const failed = [];

  for (const item of track?.mediaItems || []) {
    try {
      const isPhoto = item.type === 'photo';
      const { blob, mime } = isPhoto
        ? await resizePhotoForExport(item.blob)
        : { blob: item.blob, mime: item.mime };
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let safeName = item.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      if (mime === 'image/jpeg' && !/\.jpe?g$/i.test(safeName)) {
        safeName = `${safeName.replace(/\.[^.]*$/, '')}.jpg`;
      }
      const seq = String(media.length + 1).padStart(3, '0');
      const file = `media/${trackSlug}/${isPhoto ? 'photos' : 'audio'}/${seq}_${safeName}`;
      const saved = { file };
      for (const key of SAVED_FIELDS) saved[key] = item[key] ?? null;
      zip.file(file, bytes);
      media.push({ ...saved, mime });
    } catch (err) {
      console.warn(`Could not save "${item.name}" into the project:`, err);
      failed.push(item.name);
    }
  }

  return {
    fields: media.length
      ? {
          mediaOffsetSec: track.mediaOffsetSec || 0,
          mediaHidden: Boolean(track.mediaHidden),
          media,
        }
      : {},
    failed,
  };
}

/**
 * Load a walk's photos and voice notes back from a project zip.
 * @returns {Promise<string[]>} names that are listed but could not be read
 */
export async function restoreTrackMediaFromZip(track, manifestEntry, zip) {
  const list = manifestEntry?.media;
  if (!Array.isArray(list) || !list.length) return [];
  track.mediaOffsetSec = Number(manifestEntry.mediaOffsetSec) || 0;
  track.mediaHidden = Boolean(manifestEntry.mediaHidden);

  const failed = [];
  for (const saved of list) {
    try {
      const type = saved.type === 'photo' ? 'photo' : 'audio';
      const details = {};
      for (const key of SAVED_FIELDS) {
        const v = saved[key];
        if (TEXT_FIELDS.has(key)) {
          if (v) details[key] = String(v);
        } else {
          details[key] = Number.isFinite(v)
            ? v
            : ZERO_FIELDS.has(key)
              ? 0
              : null;
        }
      }
      const mime =
        details.mime || (type === 'photo' ? 'image/jpeg' : 'audio/mp4');
      details.mime = mime;
      const blob = new Blob([await zip.file(saved.file).async('uint8array')], {
        type: mime,
      });
      if (type === 'photo') details.thumbUrl = await createOrbThumbnail(blob);
      track.mediaItems.push(makeItem(type, blob, details));
    } catch (err) {
      console.warn(`Could not load "${saved?.name}" from the project:`, err);
      failed.push(String(saved?.name || 'unnamed file'));
    }
  }
  recomputeTrackMedia(track);
  return failed;
}
