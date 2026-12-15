// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Collective-view 2D map layer for photos and voice notes across all active
 * walks: place-anchored halos around Arousal Places, 360° standoffs for
 * corridor items, in-place DOM updates on zoom (zero photo flicker), and
 * obstacle boxes for peak label placement.
 *
 * While the map zooms, the pins are laid out again on every frame, so those
 * around an Arousal Place keep to its edge as it grows or shrinks. Each keeps
 * its spot there; only one that touches another moves, with a short glide, and
 * none sets off when the zoom is about to stop.
 */

import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { isZoomSettling } from '../map/smooth_wheel_zoom.mjs';
import { computeCollectiveMediaLayout } from './collective_media_layout.mjs';
import { guard } from './media_guard.mjs';
import {
  buildMediaPreview,
  drawnOn,
  mayGlide,
  popupButton,
  popupText,
  projectPoint,
  teardownDrawn,
} from './media_map_common.mjs';
import { placedItems } from './track_media.mjs';

/** Leaflet's pixel origin moves on any re-centre, so cached boxes go with it. */
function pixelOriginKey(map) {
  const o =
    typeof map?.getPixelOrigin === 'function' ? map.getPixelOrigin() : null;
  return o ? `${o.x},${o.y}` : '';
}

/**
 * What a laid-out pin takes up on screen, for the labels to avoid: its square,
 * plus small squares along the line that joins it to its place (the thread
 * back to the exact GPS dot only shows on hover, so it is left out). Each is
 * `{cx, cy, half}`; line squares have `line: true`.
 */
function pinFootprint(entry, layout) {
  const cx = entry.x + layout.dx;
  const cy = entry.y + layout.dy;
  const out = [{ cx, cy, half: layout.size / 2 }];
  const addLine = (toX, toY) => {
    const len = Math.hypot(toX - cx, toY - cy);
    if (len < 8) return;
    const steps = Math.ceil(len / 10);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      out.push({
        cx: cx + (toX - cx) * t,
        cy: cy + (toY - cy) * t,
        half: 2,
        line: true,
      });
    }
  };
  addLine(cx + layout.stemDx, cy + layout.stemDy);
  return out;
}

/** A footprint square as a label obstacle, with `pad` of air around a pin. */
function footprintBox(b, pad) {
  const half = b.half + (b.line ? 3 : pad);
  return {
    left: b.cx - half,
    top: b.cy - half,
    right: b.cx + half,
    bottom: b.cy + half,
  };
}

/** What every pin takes up, as text, to tell whether any of it has changed. */
const boxesKey = (state) =>
  (state?.boxes ?? [])
    .map((b) => `${Math.round(b.cx)},${Math.round(b.cy)},${b.half}`)
    .join(' ');

function collectiveLayoutSig(layout) {
  return `${layout.dx},${layout.dy},${layout.stemDx},${layout.stemDy},${layout.size},${layout.mode}`;
}

/** @typedef {(lat: number, lon: number) => {x: number, y: number}} Project */

/** Where places are on the map's layers now. @returns {Project} */
const projectNow = (map) => (lat, lon) => projectPoint(map, lat, lon);

/** @param {any} map @param {any[]} tracks @param {Project} [project] */
function collectCollectiveEntries(map, tracks, project = projectNow(map)) {
  const entries = [];
  if (!Array.isArray(tracks)) return entries;
  for (const track of tracks) {
    for (const item of placedItems(track, { ignoreHidden: true })) {
      const pt = project(item.lat, item.lon);
      entries.push({
        key: `${track.id}:${item.id}`,
        track,
        item,
        type: item.type,
        lat: item.lat,
        lon: item.lon,
        x: pt.x,
        y: pt.y,
      });
    }
  }
  return entries;
}

/**
 * The Arousal Places as drawn now, in screen pixels: the outlines that
 * arousal_places.mjs recorded when it drew them. None while they are hidden.
 * @param {any} mapManager
 * @param {Project} [project]
 */
function projectArousalPlaces(
  mapManager,
  project = projectNow(mapManager.map),
) {
  if (
    mapManager.showClusters === false ||
    !mapManager._lastArousalInput?.view?.collective
  ) {
    return [];
  }
  const C = GSR_CONST.AROUSAL_PLACES;
  const mergeM =
    typeof AppState.collectivePlaces?.placeMergeDistance === 'number'
      ? AppState.collectivePlaces.placeMergeDistance
      : C.mergeM;
  const footprintRadiusM = mergeM / 2 + C.footprintPadM;

  return (mapManager._renderedPlaceGeoms ?? []).map((g) => {
    const center = project(g.lat, g.lon);
    const ringsPx = [];
    let radiusPx = 0;
    for (const ring of g.rings || []) {
      if (!ring?.length) continue;
      const projRing = [];
      for (const pt of ring) {
        const sp = project(pt.lat, pt.lon);
        projRing.push({ x: sp.x, y: sp.y });
        const dPx = Math.hypot(sp.x - center.x, sp.y - center.y);
        if (dPx > radiusPx) radiusPx = dPx;
      }
      if (projRing.length >= 2) ringsPx.push(projRing);
    }
    if (!ringsPx.length) {
      const northLat = g.lat + footprintRadiusM / 111320;
      const edge = project(northLat, g.lon);
      radiusPx = Math.hypot(edge.x - center.x, edge.y - center.y);
    }
    return {
      label: g.label,
      lat: g.lat,
      lon: g.lon,
      x: center.x,
      y: center.y,
      radiusPx,
      ringsPx,
      footprintRadiusM,
    };
  });
}

function buildCollectiveIcon(track, item, layout) {
  const isPhoto = item.type === 'photo';
  const src = GSRNotices.escapeHtml(item.thumbUrl || item.objectUrl || '');
  const color = GSRNotices.escapeHtml(
    track.color || (isPhoto ? '#0d9488' : '#7c3aed'),
  );
  const { size, dx, dy, stemDx, stemDy, mode } = layout;
  const stemLen = Math.hypot(stemDx, stemDy);
  const stemAngle = Math.atan2(stemDy, stemDx);
  const stem = `<span class="media-pin-stem" style="width:${stemLen}px;transform:rotate(${stemAngle}rad);--pin-colour:${color}"></span>`;
  // Always emit the trace span so zoom updates can mutate it in place without
  // recreating the marker DOM or re-decoding the <img>.
  const traceLen = Math.hypot(-dx, -dy);
  const traceAngle = Math.atan2(-dy, -dx);
  const showTrace = mode === 'halo' && traceLen > 2;
  const trace = `<span class="media-pin-trace" style="width:${traceLen}px;transform:rotate(${traceAngle}rad);--pin-colour:${color}"${showTrace ? '' : ' hidden'}></span>`;
  return L.divIcon({
    className: `media-pin collective ${isPhoto ? 'photo' : 'voice'}`,
    html:
      trace +
      stem +
      (isPhoto
        ? `<div class="media-pin-photo" style="--pin-colour:${color}"><img src="${src}" alt="" draggable="false"></div>`
        : `<div class="media-pin-voice" style="--pin-colour:${color}"><i class="fa-solid fa-microphone"></i></div>`),
    iconSize: [size, size],
    iconAnchor: [size / 2 - dx, size / 2 - dy],
    popupAnchor: [dx, dy - size / 2 - 1],
  });
}

/**
 * Mutate a Collective media pin's existing DOM element in place when its
 * offset, size, or stem changes on zoom — avoiding `setIcon()`, which destroys
 * and recreates the `<img>` and causes photo flicker.
 */
function updateCollectivePinDom(pin, layout) {
  const el = pin.marker.getElement?.();
  if (!el) return false;
  const { size, dx, dy, stemDx, stemDy, mode } = layout;
  const anchorX = size / 2 - dx;
  const anchorY = size / 2 - dy;
  el.style.width = `${size}px`;
  el.style.height = `${size}px`;
  el.style.marginLeft = `${-anchorX}px`;
  el.style.marginTop = `${-anchorY}px`;

  const iconOpts = pin.marker.options?.icon?.options;
  if (iconOpts) {
    iconOpts.iconSize = [size, size];
    iconOpts.iconAnchor = [anchorX, anchorY];
    iconOpts.popupAnchor = [dx, dy - size / 2 - 1];
  }

  const stem = el.querySelector('.media-pin-stem');
  if (stem) {
    stem.style.width = `${Math.hypot(stemDx, stemDy)}px`;
    stem.style.transform = `rotate(${Math.atan2(stemDy, stemDx)}rad)`;
  }
  const trace = el.querySelector('.media-pin-trace');
  if (trace) {
    const traceLen = Math.hypot(-dx, -dy);
    const showTrace = mode === 'halo' && traceLen > 2;
    trace.hidden = !showTrace;
    if (showTrace) {
      trace.style.width = `${traceLen}px`;
      trace.style.transform = `rotate(${Math.atan2(-dy, -dx)}rad)`;
    }
  }
  return true;
}

// A pin this far (px) from where following the zoom would take it has a new
// spot, and glides to it. Half the way that is left takes GLIDE_HALF_MS.
const NEW_SPOT_PX = 10;
const GLIDE_HALF_MS = 25;
const GLIDE_KEYS = ['dx', 'dy', 'stemDx', 'stemDy', 'size'];

/** Draw a pin at its layout plus whatever is left of its glide. */
function drawPin(pin) {
  const shown = { ...pin.layout };
  if (pin.glide) for (const k of GLIDE_KEYS) shown[k] += pin.glide[k];
  if (!updateCollectivePinDom(pin, shown)) {
    pin.marker.setIcon(buildCollectiveIcon(pin.track, pin.item, pin.layout));
  }
  // An open popup points at the pin. (Not popup.update(): that also pans.)
  const popup = pin.marker.getPopup?.();
  if (popup?.isOpen?.()) popup._updatePosition?.();
}

/**
 * Give a pin its new layout. `zoomBy` is how far the map has zoomed since the
 * last one, for a pin that may glide; leave it out to put the pin there now.
 */
function layOutPin(pin, layout, zoomBy) {
  const old = pin.layout;
  pin.layout = layout;
  pin.layoutSig = collectiveLayoutSig(layout);
  if (zoomBy === undefined || !mayGlide()) {
    pin.glide = null;
  } else {
    // The eye expects the end of the pin's line to move with the map (at a
    // place's edge it does; at the photo's own spot it is 0 away and stays),
    // and the pin to keep its distance from there.
    const s = 2 ** zoomBy;
    const off = Math.hypot(
      layout.dx - ((old.dx + old.stemDx) * s - old.stemDx),
      layout.dy - ((old.dy + old.stemDy) * s - old.stemDy),
    );
    if (off > NEW_SPOT_PX) {
      const left = {};
      for (const k of GLIDE_KEYS) {
        left[k] = old[k] + (pin.glide?.[k] ?? 0) - layout[k];
      }
      pin.glide = left;
    }
  }
  drawPin(pin);
}

/** How every pin is laid out now, for them to keep their spots. */
const layoutsNow = (state) =>
  new Map([...state.pins].map(([key, pin]) => [key, pin.layout]));

/** Bring gliding pins to their spots, a little on every frame. */
function runGlides(mapManager, state) {
  if (state.gliding) return;
  if (![...state.pins.values()].some((pin) => pin.glide)) return;
  state.gliding = true;
  let last = performance.now();
  const frame = (now) => {
    state.gliding = false;
    if (drawnOn.get(mapManager) !== state) return;
    const keep = 0.5 ** (Math.max(0, now - last) / GLIDE_HALF_MS);
    last = now;
    for (const pin of state.pins.values()) {
      if (!pin.glide) continue;
      let most = 0;
      for (const k of GLIDE_KEYS) {
        pin.glide[k] *= keep;
        most = Math.max(most, Math.abs(pin.glide[k]));
      }
      if (most < 0.5) pin.glide = null;
      else state.gliding = true;
      drawPin(pin);
    }
    if (state.gliding) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function buildCollectivePopup(track, item, pin) {
  const root = document.createElement('div');
  root.className = 'media-popup media-popup-collective';

  const walkBar = document.createElement('div');
  walkBar.className = 'media-popup-walk';
  const dot = document.createElement('span');
  dot.className = 'media-popup-walk-dot';
  dot.style.backgroundColor = track.color || '#0ea5e9';
  const walkName = document.createElement('span');
  walkName.className = 'media-popup-walk-name';
  walkName.textContent = track.name || 'Walk';
  walkName.title = track.name || 'Walk';
  walkBar.append(dot, walkName);
  if (pin.placeLabel) {
    const badge = document.createElement('span');
    badge.className = 'media-popup-place-badge';
    badge.textContent = pin.placeLabel;
    walkBar.append(badge);
  }
  root.append(
    walkBar,
    buildMediaPreview(item, pin, () =>
      Controllers.mediaUi?.openViewer(item, undefined, track),
    ),
  );

  const title = document.createElement('div');
  title.className = 'media-popup-title';
  title.textContent = item.name;
  title.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'media-popup-sub';
  sub.textContent = popupText(track, item);
  root.append(title, sub);

  const actions = document.createElement('div');
  actions.className = 'media-popup-actions';
  actions.append(
    popupButton('Open walk', 'Switch to Single view on this walk', '', () =>
      Controllers.mediaUi?.openWalkForItem(track.id, item.id),
    ),
  );
  root.append(actions);

  pin.popupParts = { sub };
  return root;
}

function addCollectivePin(state, track, item, layout) {
  const marker = L.marker([item.lat, item.lon], {
    icon: buildCollectiveIcon(track, item, layout),
    draggable: false,
    title: `${track.name}: ${item.name}`,
    zIndexOffset: item.type === 'photo' ? 750 : 720,
    riseOnHover: true,
    riseOffset: 2000,
  });
  const pin = {
    marker,
    layout,
    layoutSig: collectiveLayoutSig(layout),
    // What is left of its way to `layout` while it glides there.
    /** @type {Record<string, number>|null} */
    glide: null,
    lat: item.lat,
    lon: item.lon,
    placeLabel: layout.placeLabel,
    track,
    item,
    popupParts: null,
    audio: null,
  };
  marker.bindPopup(() => buildCollectivePopup(track, item, pin), {
    minWidth: 240,
    maxWidth: 300,
    className: 'media-leaflet-popup',
  });
  marker.on('popupclose', () => {
    pin.audio?.pause?.();
  });
  marker.addTo(state.group);
  return pin;
}

/**
 * Show every active walk's photos and voice notes on the Collective map.
 * Items inside an Arousal Place orbit its boundary as a halo; items outside
 * places use 360° collision-free standoffs. Re-layouts in place on zoom.
 *
 * @param {any} mapManager
 * @param {any[]} tracks
 * @param {{visible?: boolean, glide?: boolean}} [opts] - `glide`: for a zoom,
 *   when a pin that gets a new spot should glide to it
 * @returns {boolean} whether the pins now take up different room, so that text
 *   placed around them has to be placed again
 */
export function syncCollectiveMediaOnMap(
  mapManager,
  tracks,
  { visible = true, glide = false } = {},
) {
  if (!mapManager?.map || typeof L === 'undefined') return false;
  let state = drawnOn.get(mapManager);
  const before = boxesKey(state);

  const entries = visible
    ? collectCollectiveEntries(mapManager.map, tracks)
    : [];

  if (state && (!entries.length || state.mode !== 'collective')) {
    teardownDrawn(mapManager, state);
    state = null;
  }
  if (!entries.length) return before !== '';

  if (!state) {
    const onZoom = () => refreshCollectiveMediaOnZoom(mapManager);
    const onZoomAnim = (e) => glideToZoom(mapManager, e.zoom);
    state = {
      mode: 'collective',
      tracks,
      group: L.layerGroup().addTo(mapManager.map),
      pins: new Map(),
      onZoom,
      onZoomAnim,
      gliding: false,
      boxes: [],
      boxesZoom: null,
      boxesOrigin: '',
    };
    if (typeof mapManager.map.on === 'function') {
      mapManager.map.on('zoom', onZoom);
      mapManager.map.on('zoomend', onZoom);
      mapManager.map.on('zoomanim', onZoomAnim);
    }
    drawnOn.set(mapManager, state);
  } else {
    state.tracks = tracks;
  }

  const wanted = new Set(entries.map((e) => e.key));
  for (const [key, pin] of state.pins) {
    if (wanted.has(key)) continue;
    pin.audio?.pause?.();
    state.group.removeLayer(pin.marker);
    state.pins.delete(key);
  }

  const zoom =
    typeof mapManager.map.getZoom === 'function'
      ? mapManager.map.getZoom()
      : 16;
  const places = projectArousalPlaces(mapManager);
  const layouts = computeCollectiveMediaLayout(entries, places, {
    zoom,
    previous: layoutsNow(state),
    hold: glide && isZoomSettling(mapManager.map),
  });

  const zoomBy = glide ? zoom - (state.boxesZoom ?? zoom) : undefined;
  const screenBoxes = [];
  for (const entry of entries) {
    const layout = layouts.get(entry.key);
    if (!layout) continue;
    screenBoxes.push(...pinFootprint(entry, layout));
    const sig = collectiveLayoutSig(layout);
    let pin = state.pins.get(entry.key);
    if (!pin) {
      pin = addCollectivePin(state, entry.track, entry.item, layout);
      state.pins.set(entry.key, pin);
    } else {
      pin.placeLabel = layout.placeLabel;
      if (pin.lat !== entry.lat || pin.lon !== entry.lon) {
        pin.lat = entry.lat;
        pin.lon = entry.lon;
        pin.marker.setLatLng([entry.lat, entry.lon]);
      }
      if (pin.layoutSig !== sig) layOutPin(pin, layout, zoomBy);
      if (pin.popupParts?.sub) {
        pin.popupParts.sub.textContent = popupText(entry.track, entry.item);
      }
    }
  }
  state.boxes = screenBoxes;
  state.boxesZoom = zoom;
  state.boxesOrigin = pixelOriginKey(mapManager.map);
  if (glide) runGlides(mapManager, state);
  return boxesKey(state) !== before;
}

/**
 * The zoom buttons and double-click: Leaflet stretches the whole picture to
 * `zoom` by itself, with no frames in between to follow. Send the pins on
 * their way to where they will be then.
 */
function glideToZoom(mapManager, zoom) {
  guard('laying them out on the map', () => {
    const state = drawnOn.get(mapManager);
    if (state?.mode !== 'collective' || !mayGlide()) return;
    const project = (lat, lon) => mapManager.map.project([lat, lon], zoom);
    const layouts = computeCollectiveMediaLayout(
      collectCollectiveEntries(mapManager.map, state.tracks, project),
      projectArousalPlaces(mapManager, project),
      { zoom, previous: layoutsNow(state) },
    );
    for (const [key, pin] of state.pins) {
      const layout = layouts.get(key);
      if (layout) layOutPin(pin, layout, 0); // not zoomed yet
    }
    runGlides(mapManager, state);
  });
}

/**
 * Re-lay the Collective pins now, if they are on the map, so their boxes match
 * the walks, Arousal Places and view as they stand. The label pass calls this
 * before reading the boxes. A no-op when no Collective pins are drawn (the
 * first draw is made by the media UI).
 */
export function resyncCollectiveMedia(mapManager, tracks) {
  guard('laying them out on the map', () => {
    if (drawnOn.get(mapManager)?.mode !== 'collective') return;
    syncCollectiveMediaOnMap(mapManager, tracks, {
      visible: mapManager.showMedia !== false,
    });
  });
}

/**
 * Re-layout Collective media pins in place as the map zooms, and when the zoom
 * settles. Also called before peak label relayout so labels immediately reuse fresh pin boxes.
 */
export function refreshCollectiveMediaOnZoom(mapManager) {
  guard('laying them out on the map', () => {
    const cur = drawnOn.get(mapManager);
    if (cur?.mode !== 'collective') return;
    const z = mapManager.map?.getZoom?.() ?? 16;
    // The media layer's own zoom listener may have laid the pins out already.
    if (
      cur.boxesZoom === z &&
      cur.boxesOrigin === pixelOriginKey(mapManager.map)
    ) {
      return;
    }
    syncCollectiveMediaOnMap(mapManager, cur.tracks, {
      visible: true,
      glide: true,
    });
  });
}

/**
 * Screen-space bounding boxes of visible Collective media pins for label
 * collision avoidance. Reuses the boxes just laid out at the current zoom.
 *
 * @param {any} mapManager
 * @param {any[]} tracks
 * @param {{pad?: number}} [opts]
 * @returns {Array<{left: number, top: number, right: number, bottom: number}>}
 */
export function getCollectiveMediaObstacleBoxes(
  mapManager,
  tracks,
  { pad = 8 } = {},
) {
  return guard('placing labels around them', () => {
    if (!mapManager?.map || mapManager.showMedia === false || !tracks) {
      return [];
    }
    const zoom =
      typeof mapManager.map.getZoom === 'function'
        ? mapManager.map.getZoom()
        : 16;
    const curState = drawnOn.get(mapManager);
    if (
      curState?.mode === 'collective' &&
      curState.boxesZoom === zoom &&
      curState.boxesOrigin === pixelOriginKey(mapManager.map) &&
      Array.isArray(curState.boxes)
    ) {
      return curState.boxes.map((b) => footprintBox(b, pad));
    }

    const list = Array.isArray(tracks) ? tracks : [tracks];
    const entries = collectCollectiveEntries(mapManager.map, list);
    if (!entries.length) return [];

    const places = projectArousalPlaces(mapManager);
    const layouts = computeCollectiveMediaLayout(entries, places, { zoom });
    const boxes = [];
    for (const entry of entries) {
      const layout = layouts.get(entry.key);
      if (!layout) continue;
      for (const b of pinFootprint(entry, layout)) {
        boxes.push(footprintBox(b, pad));
      }
    }
    return boxes;
  }, []);
}
