// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Shared 2D map-layer primitives used by both Single view (`media_map_layer.mjs`)
 * and Collective view (`collective_media_layer.mjs`): the per-map layer registry,
 * popup preview/button builders, coordinate projection, and teardown.
 */

import { Controllers } from '../core/controllers.mjs';
import { buildPopupHeader } from '../map/popup_header.mjs';
import { exactLayerPoint } from '../map/smooth_wheel_zoom.mjs';
import { buildMediaName } from './media_name.mjs';
import {
  attachMediaErrorFallback,
  bindPlayheadAudio,
  seekAudioLead,
  stopPlayheadAudio,
} from './media_playback.mjs';
import { describeItemTime, mediaName } from './track_media.mjs';

// A photo's longest side in a pop-up, and the least height it is given.
const PHOTO_PX = 260;
const MIN_PHOTO_PX = 120;
// Room for the buttons: as wide as a tall phone photo (9:16).
const MIN_POPUP_PX = 146;
// Height of all the rest of a pop-up, with its point and a margin.
const POPUP_REST_PX = 180;

/**
 * Active media layer drawn on each map manager:
 *   Single view:     `{ mode: 'single', track, map, group, pins }`
 *   Collective view: `{ mode: 'collective', tracks, map, group, pins, onZoom, onZoomAnim, boxes, boxesZoom }`
 * @type {WeakMap<object, any>}
 */
export const drawnOn = new WeakMap();

/** Square obstacle box centred at `(cx, cy)` with half-width `half`. */
export function boxFromCenter(cx, cy, half) {
  return {
    left: cx - half,
    top: cy - half,
    right: cx + half,
    bottom: cy + half,
  };
}

function pausePinAudio(pin) {
  stopPlayheadAudio(pin.audio);
  pin.audio?.pause?.();
}

/** Remove the active media layer group and any zoom listener from `mapManager`. */
export function teardownDrawn(mapManager, state) {
  if (!state) return;
  for (const pin of state.pins.values()) {
    pausePinAudio(pin);
  }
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
    pausePinAudio(pin);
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
    img.alt = mediaName(item);
    img.draggable = false;
    attachMediaErrorFallback(img, item);
    frame.append(img);
    frame.addEventListener('click', onPhotoClick);
    return frame;
  }
  const audio = document.createElement('audio');
  audio.className = 'media-popup-audio';
  audio.controls = true;
  audio.preload = 'metadata';
  audio.src = item.objectUrl || '';
  seekAudioLead(audio, item.leadSec);
  attachMediaErrorFallback(audio, item);
  bindPlayheadAudio(audio, item);
  pin.audio = audio;
  return audio;
}

/** True when `#mapPanel` is expanded and not covered by another fullscreen panel. */
export function isMapPanelVisible() {
  if (typeof document === 'undefined') return false;
  const panel = document.getElementById('mapPanel');
  if (!panel || panel.classList.contains('collapsed')) return false;
  const fsOverlay = document.querySelector('.panel-fullscreen-overlay');
  return !fsOverlay || fsOverlay.contains(panel);
}

/** Shared Single-view action row: −1s, +1s, Put back, and a bin to remove it. */
export function buildSingleMediaActions(item) {
  const ui = () => Controllers.mediaUi;
  const reset = popupButton(
    'Put back',
    'Back to the time in its file',
    '',
    () => ui()?.resetItem(item.id),
  );
  const remove = popupButton('', 'Remove it from this walk', 'delete-btn', () =>
    ui()?.removeItem(item.id),
  );
  remove.setAttribute('aria-label', 'Remove it from this walk');
  remove.innerHTML = '<i class="fa-solid fa-trash-can" aria-hidden="true"></i>';
  const actions = document.createElement('div');
  actions.className = 'media-popup-actions';
  actions.append(
    popupButton('−1s', 'Move it 1 second earlier', '', () =>
      ui()?.nudgeItem(item.id, -1),
    ),
    popupButton('+1s', 'Move it 1 second later', '', () =>
      ui()?.nudgeItem(item.id, 1),
    ),
    reset,
    remove,
  );
  return { actions, reset };
}

/** Header row for one photo or voice note: its kind, and its name to click. */
export function buildMediaHeader(item) {
  return buildPopupHeader(buildMediaName(item), {
    icon: item.type === 'photo' ? 'fa-camera' : 'fa-microphone',
  });
}

/** The line under a photo or a player: its time and skin reading. */
export function buildMediaSubtitle(track, item) {
  const sub = document.createElement('div');
  sub.className = 'media-popup-sub';
  sub.textContent = popupText(track, item);
  return sub;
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

/** Set what the mouse shows over a pin. */
export function setPinTitle(marker, title) {
  if (!marker.options || marker.options.title === title) return;
  marker.options.title = title; // for when Leaflet draws the pin anew
  marker.getElement?.()?.setAttribute('title', title);
}

/**
 * Give a pop-up the shape of its photo, so that there is no space beside it.
 * @param {HTMLElement} root - its content
 * @param {any} item
 * @param {number} height - of the map or graph it opens over
 */
export function fitPopupToPhoto(root, item, height) {
  if (!item.aspect) {
    // A voice note, or a photo not read yet.
    root.style.removeProperty('--photo-height');
    root.style.width = '';
    return;
  }
  const room = Math.max(MIN_PHOTO_PX, height - POPUP_REST_PX);
  const photoHeight = Math.min(PHOTO_PX, PHOTO_PX / item.aspect, room);
  const photoWidth = Math.round(photoHeight * item.aspect);
  root.style.setProperty('--photo-height', `${photoHeight}px`);
  root.style.width = `${Math.max(MIN_POPUP_PX, photoWidth)}px`;
}

/** Bind a media popup, which pauses its audio when closed. */
export function bindMediaPopup(map, pin, item, buildContent) {
  const { marker } = pin;
  const build = () => {
    const root = buildContent();
    fitPopupToPhoto(root, item, map.getSize().y);
    return root;
  };
  marker.bindPopup(build, { className: 'media-leaflet-popup' });
  marker.on('popupclose', () => pausePinAudio(pin));
}

/** Remove pins whose keys are no longer in `wanted`; returns true if any were removed. */
export function pruneRemovedPins(state, wanted) {
  let removed = false;
  for (const [key, pin] of state.pins) {
    if (wanted.has(key)) continue;
    pausePinAudio(pin);
    state.group.removeLayer(pin.marker);
    state.pins.delete(key);
    removed = true;
  }
  return removed;
}
