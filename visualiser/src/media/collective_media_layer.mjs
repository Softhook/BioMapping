// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Collective-view 2D map layer for photos and voice notes across all active
 * walks: place-anchored halos around Arousal Places, 360° standoffs for
 * corridor items, in-place DOM updates on zoom (zero photo flicker), and
 * obstacle boxes for peak label placement.
 */

import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { computeCollectiveMediaLayout } from './collective_media_layout.mjs';
import { guard } from './media_guard.mjs';
import {
  buildMediaPreview,
  drawnOn,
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
 * back to the exact GPS dot only shows on hover, so it is left out). Each is `{cx, cy, half}`; line squares have `line: true`.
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

function collectiveLayoutSig(layout) {
  return `${layout.dx},${layout.dy},${layout.stemDx},${layout.stemDy},${layout.size},${layout.mode}`;
}

function collectCollectiveEntries(map, tracks) {
  const entries = [];
  if (!Array.isArray(tracks)) return entries;
  for (const track of tracks) {
    for (const item of placedItems(track, { ignoreHidden: true })) {
      const pt = projectPoint(map, item.lat, item.lon);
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

function projectArousalPlaces(mapManager) {
  if (mapManager.showClusters === false) return [];
  if (
    !mapManager._lastArousalInput?.view?.collective ||
    !mapManager.clusterLayers?.length
  ) {
    return [];
  }

  const C = GSR_CONST.AROUSAL_PLACES;
  const mergeM =
    typeof AppState.collectivePlaces?.placeMergeDistance === 'number'
      ? AppState.collectivePlaces.placeMergeDistance
      : C.mergeM;
  const footprintRadiusM = mergeM / 2 + C.footprintPadM;

  // Prefer the already-clipped rings recorded by arousal_places.mjs so we
  // never duplicate the O(P²) nearest-neighbour clipping math on every zoom.
  const preclipped = mapManager._renderedPlaceGeoms;
  if (Array.isArray(preclipped) && preclipped.length) {
    return preclipped.map((g) => {
      const center = projectPoint(mapManager.map, g.lat, g.lon);
      const ringsPx = [];
      let radiusPx = 0;
      for (const ring of g.rings || []) {
        if (!ring?.length) continue;
        const projRing = [];
        for (const pt of ring) {
          const sp = projectPoint(mapManager.map, pt.lat, pt.lon);
          projRing.push({ x: sp.x, y: sp.y });
          const dPx = Math.hypot(sp.x - center.x, sp.y - center.y);
          if (dPx > radiusPx) radiusPx = dPx;
        }
        if (projRing.length >= 2) ringsPx.push(projRing);
      }
      if (!ringsPx.length) {
        const northLat = g.lat + footprintRadiusM / 111320;
        const edge = projectPoint(mapManager.map, northLat, g.lon);
        radiusPx = Math.max(
          g.badgeRadiusPx,
          Math.hypot(edge.x - center.x, edge.y - center.y),
        );
      }
      return {
        label: g.label,
        lat: g.lat,
        lon: g.lon,
        x: center.x,
        y: center.y,
        radiusPx,
        badgeRadiusPx: g.badgeRadiusPx,
        ringsPx,
        footprintRadiusM,
      };
    });
  }

  // Fallback for minimal test stubs that populate _arousalPlacesCache directly.
  const cache = mapManager._arousalPlacesCache;
  const places = cache?.places;
  if (!Array.isArray(places) || !places.length) return [];

  const gapFactor = C.drawGapFactor || 0.46;
  const rings = cache.blobRings || [];
  const lastIdx = Math.max(1, places.length - 1);

  return places.map((place, idx) => {
    const center = projectPoint(mapManager.map, place.lat, place.lon);
    const scale = GeoUtils.getGeodesicScale(place.lat);
    let nearestGapM = Infinity;
    for (let j = 0; j < places.length; j++) {
      if (j === idx) continue;
      const d = GeoUtils.distanceMeters(
        place.lat,
        place.lon,
        places[j].lat,
        places[j].lon,
        scale,
      );
      if (d < nearestGapM) nearestGapM = d;
    }
    const capM = Number.isFinite(nearestGapM)
      ? nearestGapM * gapFactor
      : Infinity;

    const ringsPx = [];
    let radiusPx = 0;
    for (const path of rings[idx] || []) {
      if (!Array.isArray(path) || path.length < 2) continue;
      let k = 1;
      if (Number.isFinite(capM) && capM > 0) {
        let maxSq = 0;
        for (const pt of path) {
          const dSq = GeoUtils.distanceMetersSq(
            place.lat,
            place.lon,
            pt.lat,
            pt.lon,
            scale,
          );
          if (dSq > maxSq) maxSq = dSq;
        }
        if (maxSq > 0) {
          const ratio = capM / Math.sqrt(maxSq);
          if (ratio < 1) k = ratio;
        }
      }
      const projRing = [];
      for (const pt of path) {
        const lat = k < 1 ? place.lat + (pt.lat - place.lat) * k : pt.lat;
        const lon = k < 1 ? place.lon + (pt.lon - place.lon) * k : pt.lon;
        const sp = projectPoint(mapManager.map, lat, lon);
        projRing.push({ x: sp.x, y: sp.y });
        const dPx = Math.hypot(sp.x - center.x, sp.y - center.y);
        if (dPx > radiusPx) radiusPx = dPx;
      }
      if (projRing.length >= 2) ringsPx.push(projRing);
    }

    const rankRatio = 1 - idx / lastIdx;
    const badgeRadiusPx = Math.round(18 + rankRatio * 12) / 2;
    if (!ringsPx.length) {
      const effM = Math.min(footprintRadiusM, capM);
      const northLat = place.lat + effM / 111320;
      const edge = projectPoint(mapManager.map, northLat, place.lon);
      radiusPx = Math.max(
        badgeRadiusPx,
        Math.hypot(edge.x - center.x, edge.y - center.y),
      );
    }
    return {
      label: place.label,
      lat: place.lat,
      lon: place.lon,
      x: center.x,
      y: center.y,
      radiusPx,
      badgeRadiusPx,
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
    layoutSig: collectiveLayoutSig(layout),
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
 * @param {{visible?: boolean}} [opts]
 */
export function syncCollectiveMediaOnMap(
  mapManager,
  tracks,
  { visible = true } = {},
) {
  if (!mapManager?.map || typeof L === 'undefined') return;
  let state = drawnOn.get(mapManager);

  const entries = visible
    ? collectCollectiveEntries(mapManager.map, tracks)
    : [];

  if (state && (!entries.length || state.mode !== 'collective')) {
    teardownDrawn(mapManager, state);
    state = null;
  }
  if (!entries.length) return;

  if (!state) {
    const onZoomEnd = () => {
      const cur = drawnOn.get(mapManager);
      if (cur?.mode !== 'collective') return;
      const z =
        typeof mapManager.map.getZoom === 'function'
          ? mapManager.map.getZoom()
          : 16;
      if (
        cur.boxesZoom === z &&
        cur.boxesOrigin === pixelOriginKey(mapManager.map)
      )
        return;
      syncCollectiveMediaOnMap(mapManager, cur.tracks, { visible: true });
    };
    state = {
      mode: 'collective',
      tracks,
      group: L.layerGroup().addTo(mapManager.map),
      pins: new Map(),
      onZoomEnd,
      boxes: [],
      boxesZoom: null,
      boxesOrigin: '',
    };
    if (typeof mapManager.map.on === 'function') {
      mapManager.map.on('zoomend', onZoomEnd);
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
  const layouts = computeCollectiveMediaLayout(entries, places, { zoom });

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
      if (pin.layoutSig !== sig) {
        pin.layoutSig = sig;
        if (!updateCollectivePinDom(pin, layout)) {
          pin.marker.setIcon(
            buildCollectiveIcon(entry.track, entry.item, layout),
          );
        }
      }
      if (pin.popupParts?.sub) {
        pin.popupParts.sub.textContent = popupText(entry.track, entry.item);
      }
    }
  }
  state.boxes = screenBoxes;
  state.boxesZoom = zoom;
  state.boxesOrigin = pixelOriginKey(mapManager.map);
}

/**
 * Re-lay the Collective pins now, if they are on the map, so their boxes match
 * the walks, Arousal Places and view as they stand. The label pass calls this
 * before reading the boxes. A no-op when no Collective pins are drawn (the
 * first draw is made by the media UI).
 */
export function resyncCollectiveMedia(mapManager, tracks) {
  if (drawnOn.get(mapManager)?.mode !== 'collective') return;
  syncCollectiveMediaOnMap(mapManager, tracks, {
    visible: mapManager.showMedia !== false,
  });
}

/**
 * Re-layout Collective media pins in place when the map zoom settles.
 * Called before peak label relayout so labels immediately reuse fresh pin boxes.
 */
export function refreshCollectiveMediaOnZoom(mapManager) {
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
  syncCollectiveMediaOnMap(mapManager, cur.tracks, { visible: true });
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
