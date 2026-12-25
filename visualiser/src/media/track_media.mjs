// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * A walk's photos and voice notes: when each one was taken, and so where on
 * the route it goes. No DOM and no files here (media_files.mjs reads and saves
 * them).
 *
 * An item's walk time (`item.time`, seconds from the start of the walk) is
 * worked out from the clock time in its file, plus the walk's shared shift
 * (`track.mediaOffsetSec`), plus its own (`item.itemOffsetSec`). An item with
 * no usable clock time can be put on the walk by hand (`item.manualTime`).
 * Everything else — place on the map, position on the graph, when a 3D tour
 * shows it — follows from `item.time`.
 */

/** @typedef {{itemOffsetSec: number, manualTime: number|null, time: number|null}} MediaTiming */
/** @typedef {Array<{time: number, lat: number, lon: number}>|null} DrawPoints */

// A photo taken just as the recording starts or stops still belongs to it.
const MATCH_MARGIN_S = 10;
// Dragging a pin on an out-and-back route: points within ±5 min of where the
// item already is are preferred, so it stays on the right leg of the walk.
const LOCAL_SNAP_WINDOW_S = 300;
// Below this the recording's start is "seconds since power-on", not a date.
const MIN_CLOCK_EPOCH_S = 86400;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** The walk's start as Unix seconds, or null when it has no clock time. */
function walkStart(track) {
  const s = track?.analyzer?.recordingStartTime;
  return s >= MIN_CLOCK_EPOCH_S ? s : null;
}

/** The walk's length in seconds. */
function getTrackDuration(track) {
  return track?.analyzer?.raw?.at(-1)?.time || 0;
}

/** True when the item's place on this walk comes from a clock, not by hand. */
export function usesClock(track, item) {
  return (
    item.manualTime === null &&
    walkStart(track) !== null &&
    Number.isFinite(item.sourceTimeEpoch)
  );
}

/** Whether something starting at walk time `t` falls within the walk. A voice
 * note that starts before the walk but still runs into it counts. */
function fallsInWalk(track, t, lengthSec = 0) {
  const startsInWindow = t >= -MATCH_MARGIN_S;
  const runsIntoWalk = lengthSec > 0 && t + lengthSec > 0;
  return (
    (startsInWindow || runsIntoWalk) &&
    t <= getTrackDuration(track) + MATCH_MARGIN_S
  );
}

/** Whether a Unix-second clock time falls within `track` (with margin). */
function clockFallsInWalk(track, epochSec, lengthSec = 0) {
  const start = walkStart(track);
  if (start === null) return false;
  return fallsInWalk(
    track,
    epochSec + (track.mediaOffsetSec || 0) - start,
    lengthSec,
  );
}

/**
 * Of a file's possible clock times (Unix s, best first), the first that falls
 * within the walk, else the first. Files often don't say which time zone they
 * mean, so there can be several readings of the same digits.
 */
export function pickSourceTime(track, candidates, lengthSec = 0) {
  const times = candidates.filter((t) => Number.isFinite(t));
  if (walkStart(track) === null) return times[0] ?? null;
  return (
    times.find((t) => clockFallsInWalk(track, t, lengthSec)) ?? times[0] ?? null
  );
}

/** Where the walker was at walk time `t`: on the drawn route, else the
 * recording's own GPS. */
function placeAt(t, analyzer, drawPoints) {
  if (!drawPoints?.length) {
    const c = analyzer?.getCoordinates?.(t);
    return Number.isFinite(c?.lat) && Number.isFinite(c?.lon) ? c : null;
  }
  let lo = 0;
  let hi = drawPoints.length - 1;
  if (t <= drawPoints[lo].time) return drawPoints[lo];
  if (t >= drawPoints[hi].time) return drawPoints[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (drawPoints[mid].time <= t) lo = mid;
    else hi = mid;
  }
  const a = drawPoints[lo];
  const b = drawPoints[hi];
  const f = b.time > a.time ? (t - a.time) / (b.time - a.time) : 0;
  return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
}

/**
 * Work out every item's `time`, `matched`, `leadSec`, `lat` and `lon` again,
 * and put the items in walk order (those outside the walk last).
 * @param {any} track
 * @param {DrawPoints} [drawPoints] - the route as drawn for this walk
 */
export function recomputeTrackMedia(track, drawPoints = null) {
  if (!track?.mediaItems?.length) return;
  const duration = getTrackDuration(track);

  for (const item of track.mediaItems) {
    const t = usesClock(track, item)
      ? item.sourceTimeEpoch +
        (track.mediaOffsetSec || 0) +
        item.itemOffsetSec -
        walkStart(track)
      : item.manualTime;
    item.matched = t !== null && fallsInWalk(track, t, item.durationSec);
    item.time = item.matched ? clamp(t, 0, duration) : t;
    // How much of a voice note was already over when the walk started.
    const rawLead = item.matched && item.type === 'audio' ? Math.max(0, -t) : 0;
    item.leadSec =
      item.durationSec > 0 ? Math.min(item.durationSec, rawLead) : rawLead;

    const place = item.matched
      ? (placeAt(item.time, track.analyzer, drawPoints) ?? {
          lat: item.exifLat,
          lon: item.exifLon,
        })
      : null;
    item.lat = place?.lat ?? null;
    item.lon = place?.lon ?? null;
  }

  track.mediaItems.sort((a, b) => {
    if (a.matched !== b.matched) return a.matched ? -1 : 1;
    return (a.time ?? Infinity) - (b.time ?? Infinity);
  });
}

/**
 * The items that can be shown on a map: on the walk, with a place.
 * Pass `{ ignoreHidden: true }` in Collective view, where the map's own Media
 * toggle controls visibility rather than Single view's per-walk eye button.
 */
export function placedItems(track, { ignoreHidden = false } = {}) {
  if (!track?.mediaItems || (!ignoreHidden && track.mediaHidden)) return [];
  return track.mediaItems.filter(
    (m) => m.matched && Number.isFinite(m.lat) && Number.isFinite(m.lon),
  );
}

/**
 * The walk in `tracks` that a file was made on, or null. `candidates` are the
 * file's possible clock times (Unix s, best first): a better one is tried on
 * every walk before the next, so a doubtful reading that happens to fall on
 * one walk never beats the right one on another.
 */
export function matchTrackForMedia(tracks, candidates, lengthSec = 0) {
  if (!Array.isArray(tracks) || !candidates?.length) return null;
  const times = candidates.filter((t) => Number.isFinite(t));
  for (const t of times) {
    const track = tracks.find((walk) => clockFallsInWalk(walk, t, lengthSec));
    if (track) return track;
  }
  return null;
}

/**
 * When nothing falls on the walk, but a whole-hour shift would put at least
 * half the items on it, return that shift: a phone or recorder set to another
 * time zone (or summer time). If anything already falls on the walk the clocks
 * agree, and the rest were simply taken at another time.
 * @returns {{shiftHours: number, shiftSec: number, wouldMatch: number, of: number}|null}
 */
export function suggestHourOffset(track) {
  const start = walkStart(track);
  const items = (track?.mediaItems || []).filter((m) => usesClock(track, m));
  if (start === null || !items.length || items.some((m) => m.matched)) {
    return null;
  }
  let best = null;
  // Smallest shift first, so it wins a tie.
  for (let h = 1; h <= 12; h++) {
    for (const shiftHours of [h, -h]) {
      const shiftSec = shiftHours * 3600;
      const wouldMatch = items.filter((m) =>
        fallsInWalk(track, m.time + shiftSec, m.durationSec),
      ).length;
      if (wouldMatch > (best?.wouldMatch ?? 0)) {
        best = { shiftHours, shiftSec, wouldMatch, of: items.length };
      }
    }
  }
  return best && best.wouldMatch * 2 >= items.length ? best : null;
}

/**
 * The point of the walk nearest to where a pin was dropped. On a route walked
 * there and back both legs are close, so the leg nearest in time to where the
 * item was (`nearTime`) wins unless the pin was clearly taken elsewhere.
 * @returns {{time: number, lat: number, lon: number}|null}
 */
export function snapLatLngToTrackTime(
  lat,
  lon,
  nearTime,
  analyzer,
  drawPoints,
) {
  const pts = drawPoints?.length ? drawPoints : analyzer?.raw || [];
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let local = null;
  let localDist = Infinity;
  let nearest = null;
  let nearestDist = Infinity;

  for (const p of pts) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const dLat = p.lat - lat;
    const dLon = (p.lon - lon) * cosLat;
    const d = dLat * dLat + dLon * dLon;
    if (d < nearestDist) {
      nearestDist = d;
      nearest = p;
    }
    if (
      d < localDist &&
      Number.isFinite(nearTime) &&
      Math.abs(p.time - nearTime) <= LOCAL_SNAP_WINDOW_S
    ) {
      localDist = d;
      local = p;
    }
  }

  const NEAR_DEG2 = 0.0014 * 0.0014; // ~150 m
  const chosen =
    local && (localDist <= NEAR_DEG2 || localDist <= nearestDist * 4)
      ? local
      : nearest;
  return chosen && { time: chosen.time, lat: chosen.lat, lon: chosen.lon };
}

// ── Moving items in time ─────────────────────────────────────────────────────

const findItem = (track, itemId) =>
  track?.mediaItems?.find((m) => m.id === itemId) ?? null;

/** Move every clock-timed item to a shared shift of `offsetSec`. */
export function setTrackMediaOffset(track, offsetSec, drawPoints) {
  if (!track) return;
  track.mediaOffsetSec = Number.isFinite(offsetSec) ? offsetSec : 0;
  recomputeTrackMedia(track, drawPoints);
}

/** Put one item at walk time `timeSec`. */
export function setMediaItemTime(track, itemId, timeSec, drawPoints) {
  const item = findItem(track, itemId);
  if (!item || !Number.isFinite(timeSec)) return null;
  const t = clamp(timeSec, 0, getTrackDuration(track));
  if (usesClock(track, item)) {
    // Kept as a shift from its own clock time, so it still moves with the rest.
    item.itemOffsetSec =
      t + walkStart(track) - item.sourceTimeEpoch - (track.mediaOffsetSec || 0);
  } else {
    item.manualTime = t;
  }
  recomputeTrackMedia(track, drawPoints);
  return item;
}

/** True when the item has been moved by hand. */
export function isMoved(item) {
  return item.manualTime !== null || Math.abs(item.itemOffsetSec) >= 0.5;
}

/** Put one item back to its own clock time. */
export function resetMediaItem(track, itemId, drawPoints) {
  const item = findItem(track, itemId);
  if (!item) return null;
  item.itemOffsetSec = 0;
  item.manualTime = null;
  recomputeTrackMedia(track, drawPoints);
  return item;
}

/** The items whose place is still just their own clock time. */
export function unmovedItems(track) {
  return track.mediaItems.filter((m) => usesClock(track, m) && !isMoved(m));
}

/**
 * One item has been put in its right place, which shows how far the phone's
 * clock was out: move the others by the same amount. Items already moved by
 * hand stay where they are.
 */
export function moveOthersLike(track, itemId, drawPoints) {
  const item = findItem(track, itemId);
  if (!item || !usesClock(track, item)) return;
  const shift = item.itemOffsetSec;
  for (const m of track.mediaItems) {
    if (usesClock(track, m) && (m === item || isMoved(m))) {
      m.itemOffsetSec -= shift;
    }
  }
  setTrackMediaOffset(track, (track.mediaOffsetSec || 0) + shift, drawPoints);
}

/** An item's timing, to give back to restoreTiming() for an undo.
 * @returns {MediaTiming} */
export function timingOf(item) {
  return {
    itemOffsetSec: item.itemOffsetSec,
    manualTime: item.manualTime,
    time: item.time,
  };
}

/** @param {MediaTiming} timing */
export function restoreTiming(track, itemId, timing, drawPoints) {
  const item = findItem(track, itemId);
  if (!item) return null;
  item.itemOffsetSec = timing.itemOffsetSec;
  item.manualTime = timing.manualTime;
  recomputeTrackMedia(track, drawPoints);
  return item;
}

// ── Removing items ───────────────────────────────────────────────────────────

/** Let the browser free the item's file. */
export function releaseMediaItem(item) {
  if (item?.objectUrl && typeof URL?.revokeObjectURL === 'function') {
    URL.revokeObjectURL(item.objectUrl);
    item.objectUrl = null;
  }
}

export function removeMediaItem(track, itemId) {
  const item = findItem(track, itemId);
  if (!item) return false;
  track.mediaItems = track.mediaItems.filter((m) => m !== item);
  releaseMediaItem(item);
  return true;
}

export function cleanupTrackMedia(track) {
  if (!track?.mediaItems) return;
  track.mediaItems.forEach(releaseMediaItem);
  track.mediaItems = [];
}

// ── Wording ──────────────────────────────────────────────────────────────────

/** "1h 5m 12s". */
export function formatSpan(sec) {
  const abs = Math.round(Math.abs(sec));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  const parts = [];
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  if (s || !parts.length) parts.push(`${s}s`);
  return parts.join(' ');
}

/** "+14s", "−1h". */
export function formatOffsetSeconds(sec) {
  if (!sec || Math.abs(sec) < 0.5) return '0s';
  return `${sec > 0 ? '+' : '−'}${formatSpan(sec)}`;
}

/** A gap told roughly: "3 days", "2h 10m", "45s". */
function formatGap(sec) {
  if (sec >= 2 * 86400) return `${Math.round(sec / 86400)} days`;
  return formatSpan(sec >= 3600 ? Math.round(sec / 60) * 60 : sec);
}

// The words that phones, cameras and WhatsApp put in the names they give photos.
const CAMERA_WORDS = new Set(
  (
    'img mvimg pxl dsc dscn dscf cimg gopr sam p e wa hdr mp portrait night ' +
    'burst cover whatsapp image at'
  ).split(' '),
);

/** Whether nobody chose this name: a long number, and only camera words. */
function isCameraName(name) {
  const words = name.toLowerCase().match(/\p{L}+/gu) ?? [];
  return /\d{4}/.test(name) && words.every((w) => CAMERA_WORDS.has(w));
}

/** An item's file name without the ".jpg" or ".m4a", or just "Photo" when that
 * is only the number its camera gave it. */
function nameFromFile(item) {
  const name = item.name.replace(/(.)\.\w{2,5}$/, '$1');
  return item.type === 'photo' && isCameraName(name) ? 'Photo' : name;
}

/** What to call an item on screen: the name it was given, or else its file's. */
export function mediaName(item) {
  return item.label || nameFromFile(item);
}

/**
 * Name an item. An empty name takes it back to the one from its file.
 * @returns {boolean} whether its name changed
 */
export function renameMediaItem(item, name) {
  const before = mediaName(item);
  const label = name.trim();
  item.label = label === nameFromFile(item) ? '' : label;
  return mediaName(item) !== before;
}

/** When an item was taken, for its row in the sidebar and its popup: its clock
 * time on the walk, or how far outside the walk it was. `brief` leaves out "the
 * walk", for where that is plain already. */
export function describeItemTime(track, item, { brief = false } = {}) {
  // A copied or downloaded file's date is when it was copied, so say so.
  const doubt = item.timeSource === 'fileModified' ? ' (file date)' : '';
  if (item.matched) {
    const clock = track.analyzer?.formatClockTime?.(item.time) ?? '';
    const length =
      item.durationSec > 0 ? ` · ${formatSpan(item.durationSec)}` : '';
    return `${clock}${usesClock(track, item) ? doubt : ''}${length}`;
  }
  if (!Number.isFinite(item.sourceTimeEpoch)) return 'No time in this file';
  if (walkStart(track) === null) return 'This walk has no clock time';
  const walk = brief ? '' : ' the walk';
  return item.time < 0
    ? `${formatGap(-item.time - item.durationSec)} before${walk}${doubt}`
    : `${formatGap(item.time - getTrackDuration(track))} after${walk}${doubt}`;
}
