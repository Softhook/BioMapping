// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRMediaUI — photos and voice notes in Single view: adding them, moving them
 * in time, removing them, and keeping the sidebar card, the map pins, the
 * graph badges and the 3D pins showing the same thing. The rest of the app
 * reaches it as Controllers.mediaUi.
 *
 * sync() is the one call the rest of the app makes when what is on screen has
 * changed (another walk, another view, the map redrawn).
 */

import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { syncCollectiveMediaOnMap } from '../media/collective_media_layer.mjs';
import { GSRGlobe3DMedia } from '../media/globe3d_media.mjs';
import {
  attachMediaItems,
  ensureMediaThumbnails,
  readMediaFiles,
} from '../media/media_files.mjs';
import { guard } from '../media/media_guard.mjs';
import { isMapPanelVisible, popupText } from '../media/media_map_common.mjs';
import {
  closeMediaPopups,
  roomBelowRoute,
  showMediaOnMap,
  syncMediaOnMap,
} from '../media/media_map_layer.mjs';
import { refreshMediaNames } from '../media/media_name.mjs';
import {
  describeItemTime,
  matchTrackForMedia,
  moveOthersLike,
  placedItems,
  recomputeTrackMedia,
  releaseMediaItem,
  removeMediaItem,
  renameMediaItem,
  resetMediaItem,
  restoreTiming,
  setMediaItemTime,
  setTrackMediaOffset,
  snapLatLngToTrackTime,
  suggestHourOffset,
  timingOf,
} from '../media/track_media.mjs';
import { countText, GSRMediaCard } from './media_card.mjs';
import { GSRGraphMediaCard, GSRMediaViewer } from './media_viewer.mjs';

// The move being made now: {track, item, before, route}.
let moving = null;
// The last finished one, while the card offers to undo it.
let lastMove = null;
let bound = false;

/** The walk whose media is on screen: the open one, in Single view only. */
const shownTrack = () =>
  AppState.viewMode === 'single' ? AppState.activeTrack : null;

const findItem = (track, itemId) =>
  track?.mediaItems.find((m) => m.id === itemId) ?? null;

/**
 * The walk's route as the map draws it, with every position on it: a photo
 * goes where the walker was, not part of the way between two far-off points.
 */
function routeOf(track) {
  const mm = AppState.mapManager;
  if (typeof mm?._getOrBuildDrawPoints !== 'function') return null;
  const { drawPoints } = mm._getOrBuildDrawPoints(
    track.id,
    track.analyzer,
    track.gpsFilterParams || {},
  );
  return GpsPipeline.withDroppedPositions(drawPoints, track.analyzer);
}

function redrawGraph() {
  if (typeof window.redraw === 'function') window.redraw();
}

/**
 * Redraw the card and the map pins from the items as they are now.
 * @returns {boolean} whether the pins on the map changed
 */
function show(track) {
  if (!findItem(track, AppState.selectedMediaId)) {
    AppState.selectedMediaId = null;
  }
  if (lastMove?.track !== track || !track?.mediaItems.includes(lastMove.item)) {
    lastMove = null;
  }
  const moved = syncMediaOnMap(AppState.mapManager, track);
  GSRMediaCard.draw(track, lastMove);
  GSRGraphMediaCard.refresh(track);
  return moved;
}

/** Place the map's text around the pins again. */
const placeTextAgain = () => AppState.mapManager?.relayoutPeakLabels?.();

/** All media items currently loaded across every track. */
function allMediaItems() {
  return (AppState.collectiveManager?.tracks ?? []).flatMap(
    (t) => t.mediaItems || [],
  );
}

/** Something was added, moved or removed: show it everywhere. */
function changed(track) {
  track.hasUnsavedMedia = track.mediaItems.length > 0;
  GSRMediaViewer.closeIfMissing(allMediaItems());
  show(shownTrack());
  // Re-run peak label placement in Single view so text blocks step around
  // newly added, moved, or removed media pins.
  if (
    AppState.viewMode === 'single' &&
    track === AppState.activeTrack &&
    track.analyzer?.peaks?.some((p) => p.label?.trim())
  ) {
    AppState.mapManager?.refreshPeakMarkers?.(
      track.analyzer,
      track.gpsFilterParams,
    );
  }
  AppState.emit('media:updated');
  redrawGraph();
}

export const GSRMediaUI = {
  init() {
    if (bound) return;
    bound = true;
    GSRMediaCard.init(GSRMediaUI);
    GSRGraphMediaCard.init();
    GSRMediaViewer.init();
    if (AppState.mapManager) {
      AppState.mapManager.fitRoomBelow = () =>
        guard('framing them on the map', () => roomBelowRoute(shownTrack()), 0);
    }
    AppState.on('map:rendered', GSRMediaUI.sync);
    AppState.on('trackRemoved', GSRMediaUI.sync);
    GSRMediaUI.sync();
  },

  /** Bring everything in step with the walk and view on screen. */
  sync() {
    guard('showing them', () => {
      GSRMediaViewer.closeIfMissing(allMediaItems());

      if (AppState.viewMode === 'collective') {
        AppState.selectedMediaId = null;
        GSRGraphMediaCard.close();
        const tracks = AppState.collectiveManager?.getActiveTracks() ?? [];
        for (const t of tracks) {
          if (!t.mediaItems?.length) continue;
          const route = routeOf(t);
          if (
            t._mediaRouteRef !== route ||
            t.mediaItems.some((m) => m.matched && !Number.isFinite(m.lat))
          ) {
            recomputeTrackMedia(t, route);
            t._mediaRouteRef = route;
          }
        }
        const hasAny = tracks.some(
          (t) => placedItems(t, { ignoreHidden: true }).length > 0,
        );
        const toggleBtn = document.getElementById('btnToggleMapMedia');
        if (toggleBtn) toggleBtn.hidden = !hasAny;
        const moved = syncCollectiveMediaOnMap(AppState.mapManager, tracks, {
          visible: AppState.mapManager?.showMedia !== false,
        });
        if (moved) placeTextAgain();
        GSRMediaCard.draw(null);
        return;
      }

      // The Media button belongs to Collective view; Single view has its own
      // per-walk eye button.
      const mediaToggle = document.getElementById('btnToggleMapMedia');
      if (mediaToggle) mediaToggle.hidden = true;

      const track = shownTrack();
      if (track?.mediaItems.length) recomputeTrackMedia(track, routeOf(track));
      if (show(track)) placeTextAgain();
      // Their sound would go on behind the 3D view or inside a collapsed map.
      const mapVisible = isMapPanelVisible();
      if (AppState.surfaceView === 'globe' || !mapVisible) {
        closeMediaPopups(AppState.mapManager);
      }
      if (!mapVisible) {
        GSRGlobe3DMedia.onTourEnd();
      }
    });
  },

  /** Stop hidden map/globe media audio and pause 3D loop when the map panel collapses. */
  onMapCollapseChange(collapsed) {
    GSRGlobe3DView.onMapCollapseChange?.(collapsed);
    if (!collapsed) return;
    closeMediaPopups(AppState.mapManager);
    GSRGlobe3DMedia.onTourEnd();
  },

  // ── Adding and removing ────────────────────────────────────────────────────

  /**
   * Add photo and audio files. In Collective view, match each file by clock
   * time across every loaded walk; in Single view (or Street), add to the open walk.
   * @param {File[]} files
   */
  async addFiles(files) {
    if (AppState.viewMode === 'collective') {
      await GSRMediaUI._addFilesCollective(files);
      return;
    }
    const track = AppState.activeTrack;
    if (!track?.analyzer?.raw?.length) {
      GSRNotices.warn(
        'Open a walk first, then add photos or voice notes to it.',
      );
      return;
    }
    // They belong to one walk, so show that walk.
    if (AppState.viewMode !== 'single') Controllers.events?.showView('single');

    const release = BusyOverlay.begin('Adding to the walk…');
    let read;
    try {
      read = await readMediaFiles(files, {
        known: track.mediaItems,
        onProgress: (done, of) =>
          BusyOverlay.setLabel(`Adding ${done + 1} of ${of}…`),
      });
    } finally {
      release();
    }
    // The walk may have been closed while the files were read.
    if (!AppState.collectiveManager?.getTrack(track.id)) {
      for (const { item } of read.items) releaseMediaItem(item);
      return;
    }

    const added = attachMediaItems(track, read.items, routeOf(track));
    if (added.length) {
      track.mediaHidden = false;
      if (track === AppState.activeTrack) {
        lastMove = null;
        GSRMediaCard.expand();
      }
      changed(track);
    }
    GSRMediaUI._reportAdded(track, added, read);
  },

  /**
   * Match dropped media files across all active walks in Collective view by
   * clock timestamp, without switching away from Collective view.
   * @param {File[]} files
   */
  async _addFilesCollective(files) {
    const tracks = AppState.collectiveManager?.getActiveTracks() ?? [];
    if (!tracks.length) {
      GSRNotices.warn(
        'Open at least one walk first, then add photos or voice notes.',
      );
      return;
    }
    const release = BusyOverlay.begin('Matching to walks…');
    let read;
    try {
      read = await readMediaFiles(files, {
        known: tracks.flatMap((t) => t.mediaItems || []),
        skipThumbnails: true,
        onProgress: (done, of) =>
          BusyOverlay.setLabel(`Reading ${done + 1} of ${of}…`),
      });
    } finally {
      release();
    }

    const activeNow = AppState.collectiveManager?.getActiveTracks() ?? [];
    /** @type {Map<any, Array<{item: any, times: number[]}>>} */
    const byTrack = new Map();
    const matchedEntries = [];
    const unmatched = [];
    for (const entry of read.items) {
      const match = matchTrackForMedia(
        activeNow,
        entry.times,
        entry.item.durationSec,
      );
      if (match) {
        matchedEntries.push({ track: match, entry });
      } else {
        unmatched.push(entry);
      }
    }
    for (const { item } of unmatched) releaseMediaItem(item);

    const thumbs = await ensureMediaThumbnails(
      matchedEntries.map((m) => m.entry),
    );
    const thumbOk = new Set(thumbs.ok);
    const unreadable = [...read.unreadable, ...thumbs.unreadable];
    for (const { track, entry } of matchedEntries) {
      if (!thumbOk.has(entry)) continue;
      let arr = byTrack.get(track);
      if (!arr) {
        arr = [];
        byTrack.set(track, arr);
      }
      arr.push(entry);
    }

    const addedAll = [];
    for (const [track, bucket] of byTrack) {
      const route = routeOf(track);
      const added = attachMediaItems(track, bucket, route);
      if (added.length) {
        track._mediaRouteRef = route;
        track.hasUnsavedMedia = true;
        addedAll.push(...added);
      }
    }

    if (addedAll.length) {
      if (AppState.mapManager && AppState.mapManager.showMedia === false) {
        AppState.mapManager.toggleMedia(true);
        document.getElementById('btnToggleMapMedia')?.classList.add('active');
      }
      GSRMediaUI.sync();
      AppState.emit('media:updated');
    }

    const parts = [];
    if (addedAll.length) {
      const walkCount = byTrack.size;
      parts.push(
        `Added ${countText(addedAll)} across ${walkCount === 1 ? `“${[...byTrack.keys()][0].name}”` : `${walkCount} walks`}.`,
      );
    }
    if (unmatched.length) {
      parts.push(
        `${unmatched.length} ${unmatched.length === 1 ? 'file did' : 'files did'} not match any loaded walk’s clock time — open that walk in Single view to adjust its clock offset.`,
      );
    }
    if (read.duplicates) parts.push(`${read.duplicates} already added.`);
    if (unreadable.length) {
      parts.push(`This browser can’t open ${unreadable.join(', ')}.`);
    }
    if (parts.length) {
      const level = unmatched.length || unreadable.length ? 'warn' : 'info';
      GSRNotices[level](parts.join(' '));
    }
  },

  _reportAdded(track, added, { duplicates, unreadable }) {
    const outside = added.filter((m) => !m.matched).length;
    const parts = [];
    if (added.length) {
      parts.push(`Added ${countText(added)} to “${track.name}”.`);
    }
    if (outside) {
      const which =
        outside < added.length
          ? `${outside} of them ${outside === 1 ? 'was' : 'were'} not`
          : outside === 1
            ? 'It was not'
            : 'None were';
      parts.push(
        `${which} taken during this walk, going by the clock times: see the Photos & audio card.`,
      );
    }
    if (duplicates) parts.push(`${duplicates} already on this walk.`);
    if (unreadable.length) {
      parts.push(`This browser can’t open ${unreadable.join(', ')}.`);
    }
    if (!parts.length) return;
    const level = outside || unreadable.length ? 'warn' : 'info';
    GSRNotices[level](parts.join(' '));
  },

  removeItem(itemId) {
    const track = shownTrack();
    if (track && removeMediaItem(track, itemId)) changed(track);
  },

  /** Give an item another name; an empty one takes it back to its file's. */
  renameItem(item, name) {
    const track = AppState.collectiveManager?.tracks.find((t) =>
      t.mediaItems?.includes(item),
    );
    if (!track || !renameMediaItem(item, name)) return;
    track.hasUnsavedMedia = true;
    refreshMediaNames(item);
    GSRMediaUI.sync();
  },

  /** Remove everything that isn't on the walk, after asking. */
  async removeOutside() {
    const track = shownTrack();
    const outside = track?.mediaItems.filter((m) => !m.matched) ?? [];
    if (!outside.length) return;
    const answer = await GSRNotices.dialog({
      title: 'Remove what is not on this walk?',
      message: `This takes ${countText(outside)} off “${track.name}”. The files on your computer are not touched.`,
      buttons: [{ label: 'Remove', value: 'remove', style: 'danger' }],
      dismissLabel: 'Cancel',
    });
    if (answer !== 'remove') return;
    for (const item of outside) removeMediaItem(track, item.id);
    changed(track);
  },

  // ── Moving one by hand ─────────────────────────────────────────────────────
  // beginMove, then moveTo as often as needed, then endMove.

  beginMove(itemId) {
    const track = shownTrack();
    const item = findItem(track, itemId);
    moving = item && {
      track,
      item,
      before: timingOf(item),
      route: routeOf(track),
    };
  },

  /** Put the item being moved at walk time `timeSec`. */
  moveTo(timeSec) {
    if (!moving) return;
    setMediaItemTime(moving.track, moving.item.id, timeSec, moving.route);
    show(moving.track);
  },

  endMove() {
    if (!moving) return;
    const { track, item, before } = moving;
    moving = null;
    if (item.time === before.time) {
      show(track); // a pin dropped back where it was still has to snap there
      return;
    }
    lastMove = { track, item, before };
    changed(track);
  },

  _moveItem(itemId, timeSec) {
    GSRMediaUI.beginMove(itemId);
    GSRMediaUI.moveTo(timeSec);
    GSRMediaUI.endMove();
  },

  /** A pin was dropped on the map: put it at the nearest point of the walk. */
  dropOnMap(itemId, lat, lon) {
    const track = shownTrack();
    const item = findItem(track, itemId);
    if (!item) return;
    const at = snapLatLngToTrackTime(
      lat,
      lon,
      item.time,
      track.analyzer,
      routeOf(track),
    );
    AppState.selectedMediaId = itemId;
    GSRMediaUI._moveItem(itemId, at ? at.time : item.time);
  },

  nudgeItem(itemId, deltaSec) {
    const item = findItem(shownTrack(), itemId);
    if (item) GSRMediaUI._moveItem(itemId, item.time + deltaSec);
  },

  /** Put an item that isn't on the walk in the middle of the graph's view. */
  placeItem(itemId) {
    GSRMediaUI._moveItem(
      itemId,
      AppState.viewStartTime + AppState.viewDuration / 2,
    );
    GSRMediaUI.selectItem(itemId);
  },

  resetItem(itemId) {
    const track = shownTrack();
    if (!track) return;
    lastMove = null;
    if (resetMediaItem(track, itemId, routeOf(track))) changed(track);
  },

  undoMove() {
    if (!lastMove) return;
    const { track, item, before } = lastMove;
    lastMove = null;
    restoreTiming(track, item.id, before, routeOf(track));
    changed(track);
  },

  keepMove() {
    lastMove = null;
    show(shownTrack());
  },

  /** The moved item is right, so move the others by as much. */
  moveOthers() {
    if (!lastMove) return;
    const { track, item } = lastMove;
    lastMove = null;
    moveOthersLike(track, item.id, routeOf(track));
    changed(track);
  },

  // ── Moving them all ────────────────────────────────────────────────────────

  setAllOffset(offsetSec) {
    const track = shownTrack();
    if (!track) return;
    lastMove = null;
    setTrackMediaOffset(track, offsetSec, routeOf(track));
    changed(track);
  },

  shiftAll(deltaSec) {
    GSRMediaUI.setAllOffset((shownTrack()?.mediaOffsetSec || 0) + deltaSec);
  },

  resetShift() {
    GSRMediaUI.setAllOffset(0);
  },

  acceptHours() {
    const hours = suggestHourOffset(shownTrack());
    if (hours) GSRMediaUI.shiftAll(hours.shiftSec);
  },

  // ── Looking at one ─────────────────────────────────────────────────────────

  /** A row in the card was clicked. */
  openItem(itemId) {
    const track = shownTrack();
    const item = findItem(track, itemId);
    if (!item) return;
    if (!item.matched) {
      GSRMediaUI.openViewer(item);
      return;
    }
    if (track.mediaHidden) GSRMediaUI.toggleHidden();
    GSRMediaUI.selectItem(itemId);
  },

  /**
   * Mark an item on the graph and map, and bring it into view.
   * @param {string} itemId
   * @param {{popup?: boolean, onMap?: boolean}} [opts] - popup: open it too;
   *   onMap: false when it was clicked on the map, which is already showing it
   */
  selectItem(itemId, { popup = true, onMap = true } = {}) {
    const track = shownTrack();
    const item = findItem(track, itemId);
    if (!item?.matched) return;
    AppState.selectedMediaId = itemId;
    const { viewStartTime, viewDuration } = AppState;
    if (item.time < viewStartTime || item.time > viewStartTime + viewDuration) {
      AppState.viewStartTime = AppState.clampViewStart(
        item.time - viewDuration / 2,
      );
    }
    show(track);
    GSRMediaCard.reveal(itemId);
    redrawGraph();
    if (!onMap) {
      GSRGraphMediaCard.close();
      return;
    }
    const mapVisible = isMapPanelVisible();
    if (AppState.surfaceView === 'globe' && mapVisible) {
      GSRGraphMediaCard.close();
      if (popup) GSRGlobe3DMedia.open(GSRGlobe3DView.manager, track, item);
    } else if (
      mapVisible &&
      showMediaOnMap(AppState.mapManager, itemId, { popup })
    ) {
      GSRGraphMediaCard.close();
    } else if (popup) {
      // No map to open it on (GSR-only, shut, or graph is full screen):
      // show the non-blocking card docked on the GSR graph.
      if (!GSRGraphMediaCard.open(track, item)) {
        GSRMediaUI.openViewer(item);
      }
    }
  },

  /** Show a photo full size, or a voice note's player. */
  openViewer(item, whenClosed, track = AppState.activeTrack) {
    const captionFor = (it) => {
      const timeText = track
        ? it.matched
          ? popupText(track, it)
          : describeItemTime(track, it)
        : '';
      const walk = AppState.viewMode === 'collective' && track?.name;
      return {
        before: walk ? `${walk} · ` : '',
        after: timeText ? ` · ${timeText}` : '',
      };
    };
    const items = track
      ? (track.mediaItems ?? []).filter(
          (m) => Boolean(m.matched) === Boolean(item.matched),
        )
      : [item];
    GSRMediaViewer.open(item, captionFor(item), whenClosed, {
      items,
      captionFor,
    });
  },

  /** Jump from a Collective media pin to its walk in Single view. */
  openWalkForItem(trackId, itemId) {
    if (!trackId) return;
    closeMediaPopups(AppState.mapManager);
    if (AppState.viewMode !== 'single') Controllers.events?.showView('single');
    if (AppState.activeTrackId !== trackId) {
      Controllers.trackManager?.switchActiveTrack(trackId);
    }
    if (itemId) GSRMediaUI.selectItem(itemId);
  },

  /** Hide the pins and badges, or show them again. */
  toggleHidden() {
    const track = shownTrack();
    if (!track) return;
    track.mediaHidden = !track.mediaHidden;
    if (show(track)) placeTextAgain();
    AppState.emit('media:updated');
    redrawGraph();
  },

  save() {
    Controllers.collectiveProject?.exportProject();
  },
};

Controllers.mediaUi = GSRMediaUI;
