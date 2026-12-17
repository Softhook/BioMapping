// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Shared 2D map-layer primitives used by both Single view (`media_map_layer.mjs`)
 * and Collective view (`collective_media_layer.mjs`): the per-map layer registry,
 * popup preview/button builders, coordinate projection, and teardown.
 */

import { exactLayerPoint } from '../map/smooth_wheel_zoom.mjs';
import { describeItemTime } from './track_media.mjs';

/**
 * Active media layer drawn on each map manager:
 *   Single view:     `{ mode: 'single', track, group, pins }`
 *   Collective view: `{ mode: 'collective', tracks, group, pins, onZoom, onZoomAnim, boxes, boxesZoom }`
 * @type {WeakMap<object, any>}
 */
export const drawnOn = new WeakMap();

/** Remove the active media layer group and any zoom listener from `mapManager`. */
export function teardownDrawn(mapManager, state) {
  if (!state) return;
  for (const pin of state.pins.values()) pin.audio?.pause?.();
  if (state.onZoom && typeof mapManager.map?.off === 'function') {
    mapManager.map.off('zoom', state.onZoom);
    mapManager.map.off('zoomend', state.onZoom);
    mapManager.map.off('zoomanim', state.onZoomAnim);
  }
  mapManager.map.removeLayer(state.group);
  drawnOn.delete(mapManager);
}

/** Shut any open photo or voice-note popup, and pause any playing audio. */
export function closeMediaPopups(mapManager) {
  for (const pin of drawnOn.get(mapManager)?.pins.values() ?? []) {
    pin.audio?.pause?.();
    pin.marker.closePopup();
  }
}

/** Whether things on the map may glide to a new spot, rather than jump. */
export function mayGlide() {
  return (
    typeof requestAnimationFrame === 'function' &&
    !globalThis.document?.hidden &&
    !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  );
}

/**
 * Project `(lat, lon)` into Leaflet layer pixels (with a safe fallback for test
 * stubs). To a fraction of a pixel, at rest too, so that pins do not shift once
 * more just as a zoom settles.
 */
export function projectPoint(map, lat, lon) {
  if (typeof map?.latLngToLayerPoint === 'function') {
    const pt = exactLayerPoint(map, [lat, lon]);
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) return pt;
  }
  return { x: lon * 1e5, y: -lat * 1e5 };
}

/** The skin reading paired with the item's place, "4.21 μS". */
function readingText(analyzer, item) {
  const idx = analyzer?.findClosestIndex?.(item.time) ?? -1;
  const at = analyzer?.readingAt?.(idx) ?? -1;
  const val = (analyzer?.filtered?.[at] ?? analyzer?.raw?.[at])?.val;
  return Number.isFinite(val) ? `${val.toFixed(2)} μS` : '';
}

/** Subtitle text shared by Single & Collective popups: clock time + GSR reading. */
export function popupText(track, item) {
  return [describeItemTime(track, item), readingText(track.analyzer, item)]
    .filter(Boolean)
    .join(' · ');
}

/** Action button inside a media popup. */
export function popupButton(label, title, className, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `media-popup-btn ${className}`.trim();
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** Photo thumbnail button or inline `<audio>` player shared by Single & Collective popups. */
export function buildMediaPreview(item, pin, onPhotoClick) {
  if (item.type === 'photo') {
    const frame = document.createElement('button');
    frame.type = 'button';
    frame.className = 'media-popup-photo';
    frame.title = 'See it full size';
    const img = document.createElement('img');
    img.src = item.objectUrl || item.thumbUrl || '';
    img.alt = item.name;
    img.draggable = false;
    frame.append(img);
    frame.addEventListener('click', onPhotoClick);
    return frame;
  }
  const audio = document.createElement('audio');
  audio.className = 'media-popup-audio';
  audio.controls = true;
  audio.preload = 'metadata';
  audio.src = item.objectUrl || '';
  pin.audio = audio;
  return audio;
}

/** Shared title + subtitle DOM nodes for Single & Collective media popups. */
export function buildPopupHeader(item, subText = '') {
  const title = document.createElement('div');
  title.className = 'media-popup-title';
  title.textContent = item.name;
  title.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'media-popup-sub';
  if (subText) sub.textContent = subText;
  return { title, sub };
}

/** Create a Leaflet media pin marker with shared z-index and hover-rise behaviour. */
export function createMediaMarker(item, icon, { draggable = false, title }) {
  return L.marker([item.lat, item.lon], {
    icon,
    draggable,
    title,
    zIndexOffset: item.type === 'photo' ? 750 : 720,
    // Stars and labels of other places lie on top, until the mouse is on it.
    riseOnHover: true,
    riseOffset: 2000,
  });
}

/** Bind a media popup with standard dimensions and pause audio when closed. */
export function bindMediaPopup(marker, pin, buildContent) {
  marker.bindPopup(buildContent, {
    minWidth: 240,
    maxWidth: 300,
    className: 'media-leaflet-popup',
  });
  marker.on('popupclose', () => {
    pin.audio?.pause?.();
  });
}

/** Remove pins whose keys are no longer in `wanted`; returns true if any were removed. */
export function pruneRemovedPins(state, wanted) {
  let removed = false;
  for (const [key, pin] of state.pins) {
    if (wanted.has(key)) continue;
    pin.audio?.pause?.();
    state.group.removeLayer(pin.marker);
    state.pins.delete(key);
    removed = true;
  }
  return removed;
}
