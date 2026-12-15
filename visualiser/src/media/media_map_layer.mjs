// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Photo and voice-note pins on the 2D map, and the popup each one opens.
 *
 * The pins live in a layer group of their own, so the map can clear and redraw
 * everything else without touching them: syncMediaOnMap() only changes what
 * differs, and an open popup (or a playing voice note) survives a redraw.
 */

import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { describeItemTime, isMoved, placedItems } from './track_media.mjs';

// What is drawn on each map: {track, group, pins: Map<item id, pin>}.
const drawnOn = new WeakMap();

// From a place to the middle of its pin, and the most it may be when many
// share one place.
const STEM_PX = 38;
const MAX_STEM_PX = 110;
// Room the map leaves under a route for a pin at its lowest point.
const ROOM_BELOW_PX = 32;
// Between the middles of two pins that share a place.
const PIN_GAP_PX = 42;

/** The skin reading paired with the item's place, "4.21 μS". */
function readingText(analyzer, item) {
  const idx = analyzer?.findClosestIndex?.(item.time) ?? -1;
  const at = analyzer?.readingAt?.(idx) ?? -1;
  const val = (analyzer?.filtered?.[at] ?? analyzer?.raw?.[at])?.val;
  return Number.isFinite(val) ? `${val.toFixed(2)} μS` : '';
}

function popupText(track, item) {
  return [describeItemTime(track, item), readingText(track.analyzer, item)]
    .filter(Boolean)
    .join(' · ');
}

function button(label, title, className, onClick) {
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

/** The popup's content. `pin` keeps the parts that change while it is open. */
function buildPopup(track, item, pin) {
  const root = document.createElement('div');
  root.className = 'media-popup';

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
    frame.addEventListener('click', () =>
      Controllers.mediaUi?.openViewer(item),
    );
    root.append(frame);
  } else {
    const audio = document.createElement('audio');
    audio.className = 'media-popup-audio';
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = item.objectUrl || '';
    pin.audio = audio;
    root.append(audio);
  }

  const title = document.createElement('div');
  title.className = 'media-popup-title';
  title.textContent = item.name;
  title.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'media-popup-sub';
  root.append(title, sub);

  const ui = () => Controllers.mediaUi;
  const reset = button('Put back', 'Back to the time in its file', '', () =>
    ui()?.resetItem(item.id),
  );
  const actions = document.createElement('div');
  actions.className = 'media-popup-actions';
  actions.append(
    button('−1s', 'Move it 1 second earlier', '', () =>
      ui()?.nudgeItem(item.id, -1),
    ),
    button('+1s', 'Move it 1 second later', '', () =>
      ui()?.nudgeItem(item.id, 1),
    ),
    reset,
    button('Remove', 'Take it off this walk', 'danger', () =>
      ui()?.removeItem(item.id),
    ),
  );
  const hint = document.createElement('div');
  hint.className = 'media-popup-hint';
  hint.textContent = 'In the wrong place? Drag the pin along the route.';
  root.append(actions, hint);

  pin.popupParts = { sub, reset };
  refreshPopup(track, item, pin);
  return root;
}

function refreshPopup(track, item, pin) {
  if (!pin.popupParts) return;
  pin.popupParts.sub.textContent = popupText(track, item);
  pin.popupParts.reset.hidden = !isMoved(item);
}

/**
 * Where each pin stands, in pixels from its place: below it on a short stem,
 * clear of the hotspot star or peak dot on the place itself and of the label
 * above that. Pins less than ~4 m apart share a place and fan out from it.
 * @returns {Map<string, [number, number]>} item id -> pixels
 */
function pinOffsets(items) {
  const places = new Map();
  for (const item of items) {
    const key = `${Math.round(item.lat * 25000)}:${Math.round(item.lon * 25000)}`;
    places.set(key, [...(places.get(key) ?? []), item]);
  }
  const offsets = new Map();
  for (const group of places.values()) {
    const gaps = group.length - 1;
    let turn = 0;
    let stem = STEM_PX;
    if (gaps) {
      turn = Math.min(2 * Math.asin(PIN_GAP_PX / 2 / STEM_PX), Math.PI / gaps);
      stem = Math.max(stem, PIN_GAP_PX / 2 / Math.sin(turn / 2));
      stem = Math.min(stem, MAX_STEM_PX);
    }
    group.forEach((item, i) => {
      // Straight down for one; left to right in walk order for several.
      const angle = Math.PI / 2 + (gaps / 2 - i) * turn;
      offsets.set(item.id, [
        Math.round(Math.cos(angle) * stem),
        Math.round(Math.sin(angle) * stem),
      ]);
    });
  }
  return offsets;
}

function buildIcon(item, [dx, dy]) {
  const isPhoto = item.type === 'photo';
  const src = GSRNotices.escapeHtml(item.thumbUrl || item.objectUrl || '');
  const size = isPhoto ? 38 : 30;
  // Drawn from the middle of the pin back to its place.
  const stem = `<span class="media-pin-stem" style="width:${Math.hypot(dx, dy)}px;transform:rotate(${Math.atan2(-dy, -dx)}rad)"></span>`;
  return L.divIcon({
    className: `media-pin ${isPhoto ? 'photo' : 'voice'}`,
    html:
      stem +
      (isPhoto
        ? `<div class="media-pin-photo"><img src="${src}" alt="" draggable="false"></div>`
        : '<div class="media-pin-voice"><i class="fa-solid fa-microphone"></i></div>'),
    iconSize: [size, size],
    iconAnchor: [size / 2 - dx, size / 2 - dy],
    popupAnchor: [dx, dy - size / 2 - 1],
  });
}

function addPin(state, item, offset) {
  const marker = L.marker([item.lat, item.lon], {
    icon: buildIcon(item, offset),
    draggable: true,
    title: item.name,
    zIndexOffset: item.type === 'photo' ? 750 : 720,
    // Stars and labels of other places lie on top, until the mouse is on it.
    riseOnHover: true,
    riseOffset: 2000,
  });
  const pin = { marker, offset: String(offset), popupParts: null, audio: null };
  marker.bindPopup(() => buildPopup(state.track, item, pin), {
    minWidth: 240,
    maxWidth: 300,
    className: 'media-leaflet-popup',
  });
  marker.on('popupclose', () => {
    pin.audio?.pause?.();
  });
  // Leaflet opens the popup itself.
  marker.on('click', () =>
    Controllers.mediaUi?.selectItem(item.id, { onMap: false }),
  );
  marker.on('dragend', () => {
    const { lat, lng } = marker.getLatLng();
    Controllers.mediaUi?.dropOnMap(item.id, lat, lng);
  });
  marker.addTo(state.group);
  return pin;
}

/** The extra room `track`'s pins need under its route, in pixels. */
export function roomBelowRoute(track) {
  return placedItems(track).length ? ROOM_BELOW_PX : 0;
}

/**
 * Show `track`'s photos and voice notes on the map; none when `track` is null,
 * has nothing to show, or has its media hidden.
 * @param {any} mapManager
 * @param {any} track
 */
export function syncMediaOnMap(mapManager, track) {
  if (!mapManager?.map || typeof L === 'undefined') return;
  const items = placedItems(track);
  let state = drawnOn.get(mapManager);

  if (state && (!items.length || state.track !== track)) {
    for (const pin of state.pins.values()) pin.audio?.pause?.();
    mapManager.map.removeLayer(state.group);
    drawnOn.delete(mapManager);
    state = null;
  }
  if (!items.length) return;
  if (!state) {
    state = {
      track,
      group: L.layerGroup().addTo(mapManager.map),
      pins: new Map(),
    };
    drawnOn.set(mapManager, state);
  }

  const wanted = new Set(items.map((m) => m.id));
  for (const [id, pin] of state.pins) {
    if (wanted.has(id)) continue;
    pin.audio?.pause?.();
    state.group.removeLayer(pin.marker);
    state.pins.delete(id);
  }

  const offsets = pinOffsets(items);
  for (const item of items) {
    const offset = offsets.get(item.id);
    let pin = state.pins.get(item.id);
    if (!pin) {
      pin = addPin(state, item, offset);
      state.pins.set(item.id, pin);
    } else {
      pin.marker.setLatLng([item.lat, item.lon]);
      if (pin.offset !== String(offset)) {
        pin.offset = String(offset);
        pin.marker.setIcon(buildIcon(item, offset));
      }
      refreshPopup(track, item, pin);
    }
    pin.marker
      .getElement?.()
      ?.classList?.toggle('selected', AppState.selectedMediaId === item.id);
  }
}

/**
 * Bring an item's pin into view, with its popup open if `popup`.
 * @returns {boolean} false when it has no pin that can be seen
 */
export function showMediaOnMap(mapManager, itemId, { popup = true } = {}) {
  const pin = drawnOn.get(mapManager)?.pins.get(itemId);
  // Leaflet can't scroll a map that is shut or behind the 3D view.
  if (!pin || !mapManager.map.getContainer().offsetWidth) return false;
  // Opening a popup scrolls the map just enough to fit the popup in. If it is
  // already open, openPopup() is a no-op, so pan back to it explicitly.
  if (popup) {
    if (pin.marker.isPopupOpen?.()) {
      mapManager.map.panInside(pin.marker.getLatLng(), { padding: [60, 60] });
    } else {
      pin.marker.openPopup();
    }
  } else {
    mapManager.map.panInside(pin.marker.getLatLng(), { padding: [60, 60] });
  }
  return true;
}

/** Shut any open photo or voice-note popup, and pause any playing audio. */
export function closeMediaPopups(mapManager) {
  for (const pin of drawnOn.get(mapManager)?.pins.values() ?? []) {
    pin.audio?.pause?.();
    pin.marker.closePopup();
  }
}
