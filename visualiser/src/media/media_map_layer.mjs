// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * 2D Leaflet map layer for synchronized photos (spherical globe orbs) and
 * voice notes (microphone pins), plus interactive popups and time-snapping
 * drag-to-adjust.
 */

import { Controllers } from '../core/controllers.mjs';
import { formatOffsetSeconds, snapLatLngToTrackTime } from './track_media.mjs';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatGsrAtTime(analyzer, timeSec) {
  if (!analyzer?.raw?.length || !Number.isFinite(timeSec)) return '';
  const series = analyzer.filtered?.length ? analyzer.filtered : analyzer.raw;
  // Binary search nearest sample
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].time < timeSec) lo = mid + 1;
    else hi = mid;
  }
  const sample = series[lo];
  const val = sample?.val ?? sample?.gsr;
  return Number.isFinite(val) ? `${val.toFixed(2)} \u03bcS` : '';
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const rounded = Math.round(sec);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatItemSubtitle(track, item) {
  const analyzer = track.analyzer;
  const clockStr =
    typeof analyzer?.formatClockTime === 'function' &&
    Number.isFinite(item.time)
      ? analyzer.formatClockTime(item.time)
      : Number.isFinite(item.time)
        ? `${item.time.toFixed(1)} s`
        : 'Unplaced';
  const gsrStr = formatGsrAtTime(analyzer, item.time);
  const durStr = item.type === 'audio' ? formatDuration(item.durationSec) : '';
  const itemShift =
    item.itemOffsetSec && Math.abs(item.itemOffsetSec) >= 0.5
      ? ` (adjusted ${formatOffsetSeconds(item.itemOffsetSec)})`
      : '';
  const bits = [clockStr];
  if (durStr) bits.push(durStr);
  if (gsrStr) bits.push(gsrStr);
  return `${bits.join(' · ')}${itemShift}`;
}

function buildMediaPopupContent(track, item) {
  const root = document.createElement('div');
  root.className = 'media-popup';
  root.dataset.mediaId = item.id;

  if (item.type === 'photo') {
    const imgWrap = document.createElement('div');
    imgWrap.className = 'media-popup-photo-wrap';
    const img = document.createElement('img');
    img.className = 'media-popup-photo';
    img.src = item.objectUrl || item.thumbUrl || '';
    img.alt = item.name;
    img.title = 'Click to view full size';
    img.addEventListener('click', () => {
      Controllers.mediaUi?.openLightbox?.(item);
    });
    imgWrap.appendChild(img);
    root.appendChild(imgWrap);
  } else {
    const audio = document.createElement('audio');
    audio.className = 'media-popup-audio';
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = item.objectUrl || '';
    root.appendChild(audio);
  }

  const meta = document.createElement('div');
  meta.className = 'media-popup-meta';
  meta.innerHTML =
    `<div class="media-popup-title" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>` +
    `<div class="media-popup-sub">${escapeHtml(formatItemSubtitle(track, item))}</div>`;
  root.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'media-popup-actions';

  const makeBtn = (label, title, cls, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `media-popup-btn ${cls || ''}`.trim();
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  };

  actions.appendChild(
    makeBtn('−1s', 'Move 1 second earlier', '', () => {
      Controllers.mediaUi?.nudgeItem?.(item.id, -1);
    }),
  );
  actions.appendChild(
    makeBtn('+1s', 'Move 1 second later', '', () => {
      Controllers.mediaUi?.nudgeItem?.(item.id, 1);
    }),
  );
  const resetBtn = makeBtn(
    'Reset',
    'Reset to original timestamp',
    'media-popup-reset',
    () => {
      Controllers.mediaUi?.resetItem?.(item.id);
    },
  );
  resetBtn.hidden = !(
    (item.itemOffsetSec && Math.abs(item.itemOffsetSec) >= 0.5) ||
    item.manualTime !== null
  );
  actions.appendChild(resetBtn);
  actions.appendChild(
    makeBtn('Remove', 'Remove from this walk', 'danger', () => {
      Controllers.mediaUi?.removeItem?.(item.id);
    }),
  );

  root.appendChild(actions);

  const hint = document.createElement('div');
  hint.className = 'media-popup-hint';
  hint.textContent = 'Tip: drag this pin along the route to adjust sync';
  root.appendChild(hint);

  return root;
}

/**
 * Remove all media markers currently shown on `mapManager`.
 * @param {any} mapManager
 */
export function clearTrackMediaOnMap(mapManager) {
  if (!mapManager) return;
  if (mapManager._mediaLayerGroup && mapManager.map) {
    mapManager.map.removeLayer(mapManager._mediaLayerGroup);
  }
  mapManager._mediaLayerGroup = null;
  mapManager._mediaMarkersById = new Map();
}

/**
 * Compute gentle pixel fan offsets for matched items that land within ~4 m of
 * each other so stacked photos taken at the same spot stay individually visible.
 * @param {any[]} matchedItems
 * @returns {Map<string, [number, number]>}
 */
function computeOverlapFanOffsets(matchedItems) {
  const offsets = new Map();
  const buckets = new Map();
  // ~4 m grid cell (0.00004 deg ≈ 4.4 m in latitude)
  for (const item of matchedItems) {
    const key = `${Math.round(item.lat * 25000)}:${Math.round(item.lon * 25000)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  for (const group of buckets.values()) {
    if (group.length <= 1) {
      offsets.set(group[0].id, [0, 0]);
      continue;
    }
    const radiusPx = Math.min(24, 12 + group.length * 2.5);
    group.forEach((item, idx) => {
      const angle = (idx / group.length) * Math.PI * 2 - Math.PI / 2;
      offsets.set(item.id, [
        Math.round(Math.cos(angle) * radiusPx),
        Math.round(Math.sin(angle) * radiusPx),
      ]);
    });
  }
  return offsets;
}

function buildMarkerIcon(item, fanOffset) {
  const [dx, dy] = fanOffset || [0, 0];
  if (item.type === 'photo') {
    const src = item.thumbUrl || item.objectUrl || '';
    return L.divIcon({
      className: 'media-orb-pin',
      html: `<div class="media-orb-shell"><img class="media-orb-img" src="${escapeHtml(src)}" alt=""></div>`,
      iconSize: [38, 38],
      iconAnchor: [19 - dx, 19 - dy],
      popupAnchor: [dx, -20 + dy],
    });
  }
  return L.divIcon({
    className: 'media-audio-pin',
    html: '<div class="media-audio-shell"><i class="fa-solid fa-microphone"></i></div>',
    iconSize: [30, 30],
    iconAnchor: [15 - dx, 15 - dy],
    popupAnchor: [dx, -16 + dy],
  });
}

/**
 * Render all matched photos (as spherical globe orbs) and voice notes (as
 * microphone pins) for `track` onto `mapManager`'s Leaflet map.
 * @param {any} mapManager
 * @param {any} track
 * @param {{ openPopupId?: string|null }} [opts]
 */
export function renderTrackMediaOnMap(mapManager, track, opts = {}) {
  clearTrackMediaOnMap(mapManager);
  if (
    !mapManager?.map ||
    !track?.mediaItems?.length ||
    track.mediaHidden ||
    typeof L === 'undefined'
  ) {
    return;
  }

  const matchedItems = track.mediaItems.filter(
    (item) =>
      item.matched && Number.isFinite(item.lat) && Number.isFinite(item.lon),
  );
  if (matchedItems.length === 0) return;

  const group = L.layerGroup().addTo(mapManager.map);
  mapManager._mediaLayerGroup = group;
  mapManager._mediaMarkersById = new Map();

  const fanOffsets = computeOverlapFanOffsets(matchedItems);

  for (const item of matchedItems) {
    const fanOffset = fanOffsets.get(item.id) || [0, 0];
    const icon = buildMarkerIcon(item, fanOffset);

    const marker = L.marker([item.lat, item.lon], {
      icon,
      draggable: true,
      zIndexOffset: item.type === 'photo' ? 750 : 720,
    });
    /** @type {any} */ (marker)._fanKey = `${fanOffset[0]},${fanOffset[1]}`;

    marker.bindPopup(() => buildMediaPopupContent(track, item), {
      maxWidth: 320,
      minWidth: 230,
      className: 'media-leaflet-popup',
    });

    marker.on('click', () => {
      Controllers.mediaUi?.selectItem?.(item.id, { panMap: false });
    });

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      const snapped = snapLatLngToTrackTime(
        pos.lat,
        pos.lng,
        item.time,
        track.analyzer,
        mapManager._lastDrawPoints,
      );
      if (!snapped) {
        marker.setLatLng([item.lat, item.lon]);
        return;
      }
      const deltaSec = snapped.time - (item.time ?? snapped.time);
      Controllers.mediaUi?.handlePinDragged?.(item.id, snapped.time, deltaSec);
    });

    marker.addTo(group);
    mapManager._mediaMarkersById.set(item.id, marker);

    if (opts.openPopupId && opts.openPopupId === item.id) {
      marker.openPopup();
    }
  }
}

/**
 * Fast in-place marker position update for live offset sliders and 1-second
 * nudges: avoids destroying and recreating DOM markers / <audio> elements when
 * the set of visible matched items hasn't changed.
 * @param {any} mapManager
 * @param {any} track
 */
export function updateTrackMediaPositionsOnMap(mapManager, track) {
  if (!mapManager?.map || !track || track.mediaHidden) {
    clearTrackMediaOnMap(mapManager);
    return;
  }
  const matchedItems = (track.mediaItems || []).filter(
    (item) =>
      item.matched && Number.isFinite(item.lat) && Number.isFinite(item.lon),
  );
  const existing = mapManager._mediaMarkersById;
  if (
    !existing ||
    existing.size !== matchedItems.length ||
    matchedItems.some((item) => !existing.has(item.id))
  ) {
    renderTrackMediaOnMap(mapManager, track);
    return;
  }

  const fanOffsets = computeOverlapFanOffsets(matchedItems);

  for (const item of matchedItems) {
    const marker = existing.get(item.id);
    if (!marker) continue;
    marker.setLatLng([item.lat, item.lon]);
    // Re-apply icon only if the overlap fan offset actually changed
    const fanOffset = fanOffsets.get(item.id) || [0, 0];
    const nextKey = `${fanOffset[0]},${fanOffset[1]}`;
    if (marker._fanKey !== nextKey) {
      marker._fanKey = nextKey;
      marker.setIcon(buildMarkerIcon(item, fanOffset));
    }
    // Update open popup's timestamp/GSR text and Reset visibility in place
    // without killing <audio> playback
    const popupEl = marker.getPopup?.()?.getElement?.();
    const subEl = popupEl?.querySelector?.('.media-popup-sub');
    if (subEl) subEl.textContent = formatItemSubtitle(track, item);
    const resetEl = popupEl?.querySelector?.('.media-popup-reset');
    if (resetEl) {
      resetEl.hidden = !(
        (item.itemOffsetSec && Math.abs(item.itemOffsetSec) >= 0.5) ||
        item.manualTime !== null
      );
    }
  }
}

/**
 * Pan the map to `itemId` and open its popup.
 */
export function focusMediaItemOnMap(
  mapManager,
  itemId,
  { openPopup = true } = {},
) {
  const marker = mapManager?._mediaMarkersById?.get(itemId);
  if (!marker || !mapManager.map) return false;
  const ll = marker.getLatLng();
  if (ll) {
    mapManager.map.panTo(ll, { animate: true, duration: 0.35 });
  }
  if (openPopup) marker.openPopup();
  return true;
}
