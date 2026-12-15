// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Single-view photo and voice-note pins on the 2D map, and the popup each one
 * opens. (Collective-view pins live in `collective_media_layer.mjs`; shared
 * layer registry and popup helpers live in `media_map_common.mjs`.)
 *
 * The pins live in a layer group of their own, so the map can clear and redraw
 * everything else without touching them: syncMediaOnMap() only changes what
 * differs, and an open popup (or a playing voice note) survives a redraw.
 */

import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { guard } from './media_guard.mjs';
import {
  buildMediaPreview,
  closeMediaPopups,
  drawnOn,
  popupButton,
  popupText,
  projectPoint,
  teardownDrawn,
} from './media_map_common.mjs';
import { isMoved, placedItems } from './track_media.mjs';

export { closeMediaPopups };

// From a place to the middle of its pin, and the most it may be when many
// share one place.
const STEM_PX = 38;
const MAX_STEM_PX = 110;
// Room the map leaves under a route for a pin at its lowest point.
const ROOM_BELOW_PX = 32;
// Between the middles of two pins that share a place.
const PIN_GAP_PX = 42;

/** The popup's content. `pin` keeps the parts that change while it is open. */
function buildPopup(track, item, pin) {
  const root = document.createElement('div');
  root.className = 'media-popup';
  root.append(
    buildMediaPreview(item, pin, () => Controllers.mediaUi?.openViewer(item)),
  );

  const title = document.createElement('div');
  title.className = 'media-popup-title';
  title.textContent = item.name;
  title.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'media-popup-sub';
  root.append(title, sub);

  const ui = () => Controllers.mediaUi;
  const reset = popupButton(
    'Put back',
    'Back to the time in its file',
    '',
    () => ui()?.resetItem(item.id),
  );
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
    popupButton('Remove', 'Take it off this walk', 'danger', () =>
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
  const pin = {
    marker,
    place: `${item.lat},${item.lon}`,
    offset: String(offset),
    popupParts: null,
    audio: null,
  };
  marker.bindPopup(() => buildPopup(state.track, item, pin), {
    minWidth: 240,
    maxWidth: 300,
    className: 'media-leaflet-popup',
  });
  marker.on('popupclose', () => {
    pin.audio?.pause?.();
  });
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
 * @returns {boolean} whether any pin appeared, moved or went, so that text
 *   placed around them has to be placed again
 */
export function syncMediaOnMap(mapManager, track) {
  if (!mapManager?.map || typeof L === 'undefined') return false;
  const items = placedItems(track);
  let state = drawnOn.get(mapManager);
  let moved = false;

  if (
    state &&
    (!items.length || state.mode !== 'single' || state.track !== track)
  ) {
    teardownDrawn(mapManager, state);
    state = null;
    moved = true;
  }
  if (!items.length) return moved;
  if (!state) {
    state = {
      mode: 'single',
      track,
      group: L.layerGroup().addTo(mapManager.map),
      pins: new Map(),
      onZoomEnd: null,
    };
    drawnOn.set(mapManager, state);
  }

  const wanted = new Set(items.map((m) => m.id));
  for (const [id, pin] of state.pins) {
    if (wanted.has(id)) continue;
    pin.audio?.pause?.();
    state.group.removeLayer(pin.marker);
    state.pins.delete(id);
    moved = true;
  }

  const offsets = pinOffsets(items);
  for (const item of items) {
    const offset = offsets.get(item.id);
    let pin = state.pins.get(item.id);
    if (!pin) {
      pin = addPin(state, item, offset);
      state.pins.set(item.id, pin);
      moved = true;
    } else {
      const place = `${item.lat},${item.lon}`;
      moved ||= pin.place !== place;
      pin.place = place;
      // Even when unmoved: a pin dropped back on its own place snaps to it.
      pin.marker.setLatLng([item.lat, item.lon]);
      if (pin.offset !== String(offset)) {
        moved = true;
        pin.offset = String(offset);
        pin.marker.setIcon(buildIcon(item, offset));
      }
      refreshPopup(track, item, pin);
    }
    pin.marker
      .getElement?.()
      ?.classList?.toggle('selected', AppState.selectedMediaId === item.id);
  }
  return moved;
}

/**
 * Bring an item's pin into view, with its popup open if `popup`.
 * @returns {boolean} false when it has no pin that can be seen
 */
export function showMediaOnMap(mapManager, itemId, { popup = true } = {}) {
  const pin = drawnOn.get(mapManager)?.pins.get(itemId);
  if (!pin || !mapManager.map.getContainer().offsetWidth) return false;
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

/**
 * Screen-space bounding boxes of visible Single-view media pins for peak label
 * collision avoidance.
 *
 * @param {any} mapManager
 * @param {any} track
 * @param {{pad?: number}} [opts]
 * @returns {Array<{left: number, top: number, right: number, bottom: number}>}
 */
export function getSingleMediaObstacleBoxes(
  mapManager,
  track,
  { pad = 8 } = {},
) {
  return guard('placing labels around them', () => {
    if (!mapManager?.map || !track) return [];
    const items = placedItems(track);
    if (!items.length) return [];
    const offsets = pinOffsets(items);
    const boxes = [];
    for (const item of items) {
      const pt = projectPoint(mapManager.map, item.lat, item.lon);
      const [dx, dy] = offsets.get(item.id) || [0, STEM_PX];
      const half = (item.type === 'photo' ? 38 : 30) / 2 + pad;
      const cx = pt.x + dx;
      const cy = pt.y + dy;
      boxes.push({
        left: cx - half,
        top: cy - half,
        right: cx + half,
        bottom: cy + half,
      });
    }
    return boxes;
  }, []);
}
