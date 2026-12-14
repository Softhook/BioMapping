// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRMediaUI — Single-view UI controller for synchronized photos and voice
 * notes. Registered on `Controllers.mediaUi`.
 *
 * The Media sidebar card (#mediaCard) stays completely hidden unless the
 * active track actually has media attached.
 */

import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import {
  focusMediaItemOnMap,
  renderTrackMediaOnMap,
  updateTrackMediaPositionsOnMap,
} from '../media/media_map_layer.mjs';
import {
  formatOffsetSeconds,
  ingestMediaFiles,
  nudgeMediaItem,
  removeMediaItem,
  resetMediaItem,
  setMediaItemTime,
  setTrackMediaOffset,
  shiftTrackMediaOffset,
  suggestHourOffset,
} from '../media/track_media.mjs';

function _safeRedrawGraph() {
  if (typeof window !== 'undefined' && typeof window.redraw === 'function') {
    window.redraw();
  }
}

export const GSRMediaUI = {
  _bound: false,
  _pendingShiftAll: null, // { trackId, itemId, deltaSec } after dragging a map pin
  _sliderAnchorOffset: 0,
  _sliderActive: false,
  _lastListSignature: '',
  _lightboxItemId: null,

  init() {
    if (this._bound || typeof document === 'undefined') return;
    this._bound = true;

    const btnCollapse = document.getElementById('btnMediaCollapse');
    const card = document.getElementById('mediaCard');
    if (btnCollapse && card) {
      btnCollapse.addEventListener('click', () => {
        card.classList.toggle('collapsed');
      });
    }

    const btnToggleVis = document.getElementById('btnMediaToggleVisible');
    if (btnToggleVis) {
      btnToggleVis.addEventListener('click', () => {
        const track = AppState.activeTrack;
        if (!track) return;
        track.mediaHidden = !track.mediaHidden;
        this._renderAll();
      });
    }

    const bindOffsetBtn = (id, delta) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('click', () => this.shiftAllOffset(delta));
      }
    };
    bindOffsetBtn('btnMediaShiftMinus1h', -3600);
    bindOffsetBtn('btnMediaShiftMinus5s', -5);
    bindOffsetBtn('btnMediaShiftMinus1s', -1);
    bindOffsetBtn('btnMediaShiftPlus1s', 1);
    bindOffsetBtn('btnMediaShiftPlus5s', 5);
    bindOffsetBtn('btnMediaShiftPlus1h', 3600);

    const btnReset = document.getElementById('btnMediaOffsetReset');
    if (btnReset) {
      btnReset.addEventListener('click', () => {
        this._pendingShiftAll = null;
        this.setAllOffset(0);
      });
    }

    const btnSaveZip = document.getElementById('btnSaveMediaProject');
    if (btnSaveZip) {
      btnSaveZip.addEventListener('click', () => {
        Controllers.collectiveProject?.exportProject?.();
      });
    }

    const btnShareHtml = document.getElementById('btnShareHtmlProject');
    if (btnShareHtml) {
      btnShareHtml.addEventListener('click', () => {
        Controllers.collectiveProject?.exportShareableHtml?.();
      });
    }

    const fineSlider = /** @type {HTMLInputElement|null} */ (
      document.getElementById('mediaOffsetSlider')
    );
    if (fineSlider) {
      // Anchor the slider to the track's current offset on grab so sliding
      // ±60 s works smoothly from *any* offset without ever jumping backwards.
      const beginSlide = () => {
        if (this._sliderActive) return;
        this._sliderActive = true;
        this._sliderAnchorOffset = AppState.activeTrack?.mediaOffsetSec || 0;
      };
      const endSlide = () => {
        if (!this._sliderActive) return;
        this._sliderActive = false;
        fineSlider.value = '0';
      };
      fineSlider.addEventListener('pointerdown', beginSlide);
      fineSlider.addEventListener('mousedown', beginSlide);
      fineSlider.addEventListener('keydown', beginSlide);
      fineSlider.addEventListener('blur', endSlide);
      fineSlider.addEventListener('change', endSlide);
      window.addEventListener('pointerup', endSlide);
      window.addEventListener('mouseup', endSlide);
      fineSlider.addEventListener('input', () => {
        const track = AppState.activeTrack;
        if (!track) return;
        if (!this._sliderActive) beginSlide();
        const next = this._sliderAnchorOffset + Number(fineSlider.value);
        this._pendingShiftAll = null;
        this.setAllOffset(next, { inPlace: true });
      });
    }

    // Lightbox close handlers
    const lightbox = document.getElementById('mediaLightbox');
    const btnCloseLb = document.getElementById('btnMediaLightboxClose');
    if (lightbox) {
      lightbox.addEventListener('click', (e) => {
        if (e.target === lightbox) this.closeLightbox();
      });
    }
    if (btnCloseLb) {
      btnCloseLb.addEventListener('click', () => this.closeLightbox());
    }
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeLightbox();
    });

    this.refresh();
  },

  /**
   * Ingest dropped image/audio Files onto the active track.
   * @param {File[]} files
   */
  async addFilesToActiveTrack(files) {
    this.init();
    const track = AppState.activeTrack;
    if (!track?.analyzer?.raw?.length) {
      GSRNotices.warn(
        'Open a walk CSV first, then drop photos or voice notes onto it.',
        'media',
      );
      return;
    }

    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    const releaseBusy =
      files.length > 2 ? BusyOverlay.begin('Syncing media…') : null;
    let result;
    try {
      result = await ingestMediaFiles(track, files, drawPoints);
    } finally {
      releaseBusy?.();
    }
    if (result.added.length === 0) {
      if (result.skippedDuplicates > 0) {
        GSRNotices.info(
          `Already added (${result.skippedDuplicates} duplicate${result.skippedDuplicates === 1 ? '' : 's'} skipped).`,
          'media',
        );
      }
      return;
    }

    this._pendingShiftAll = null;
    this._renderAll({ expandCard: true });

    const parts = [];
    if (result.photoCount) {
      parts.push(
        `${result.photoCount} ${result.photoCount === 1 ? 'photo' : 'photos'}`,
      );
    }
    if (result.audioCount) {
      parts.push(
        `${result.audioCount} ${result.audioCount === 1 ? 'voice note' : 'voice notes'}`,
      );
    }
    if (result.matchedCount > 0 && result.unmatchedCount === 0) {
      GSRNotices.info(
        `Synced ${parts.join(' and ')} to "${track.name}".`,
        'media',
      );
    } else if (result.hourSuggestion) {
      const hrs = Math.abs(result.hourSuggestion.shiftHours);
      GSRNotices.warn(
        `Added ${parts.join(' and ')} — timestamps look ${hrs}h off. Use the one-click shift in the Media card.`,
        'media',
      );
    } else if (result.unmatchedCount > 0) {
      GSRNotices.warn(
        `Added ${parts.join(' and ')} (${result.unmatchedCount} outside walk time — see Media card).`,
        'media',
      );
    }
  },

  setAllOffset(offsetSec, { inPlace = false } = {}) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    setTrackMediaOffset(track, offsetSec, drawPoints);
    this._renderAll({ inPlace });
  },

  shiftAllOffset(deltaSec) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    this._pendingShiftAll = null;
    shiftTrackMediaOffset(track, deltaSec, drawPoints);
    this._renderAll({ inPlace: true });
  },

  nudgeItem(itemId, deltaSec) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    nudgeMediaItem(track, itemId, deltaSec, drawPoints);
    this._renderAll({ inPlace: true });
  },

  resetItem(itemId) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    resetMediaItem(track, itemId, drawPoints);
    this._renderAll({ inPlace: true });
  },

  removeItem(itemId) {
    const track = AppState.activeTrack;
    if (!track) return;
    if (AppState.selectedMediaId === itemId) AppState.selectedMediaId = null;
    if (this._pendingShiftAll?.itemId === itemId) this._pendingShiftAll = null;
    if (this._lightboxItemId === itemId) this.closeLightbox();
    removeMediaItem(track, itemId);
    this._renderAll();
  },

  /**
   * Called continuously while dragging a media badge horizontally on the GSR
   * graph — updates time, map pin, and graph live.
   */
  setItemTimeLive(itemId, newTimeSec) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    const item = setMediaItemTime(track, itemId, newTimeSec, drawPoints);
    if (!item) return;
    const marker = AppState.mapManager?._mediaMarkersById?.get(itemId);
    if (marker && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
      marker.setLatLng([item.lat, item.lon]);
    }
  },

  finishTimelineDrag(itemId) {
    this._renderAll({ openPopupId: null });
    this.selectItem(itemId, { panMap: true, openPopup: false });
  },

  /**
   * Called after dragging a photo orb or audio pin on the 2D map.
   * Moves that item to the snapped time and, if other items exist, offers a
   * one-click "Shift all N files by X s" prompt in the Media card.
   */
  handlePinDragged(itemId, snappedTime, deltaSec) {
    const track = AppState.activeTrack;
    if (!track) return;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    setMediaItemTime(track, itemId, snappedTime, drawPoints);

    if (track.mediaItems.length > 1 && Math.abs(deltaSec) >= 1) {
      // Store exact deltaSec + trackId so applyPendingShiftAll leaves zero
      // residual offset and never leaks onto another walk.
      this._pendingShiftAll = { trackId: track.id, itemId, deltaSec };
    } else {
      this._pendingShiftAll = null;
    }
    this._renderAll({ expandCard: true });
  },

  applyPendingShiftAll() {
    const track = AppState.activeTrack;
    const pending = this._pendingShiftAll;
    if (!track || !pending || pending.trackId !== track.id) {
      this._pendingShiftAll = null;
      return;
    }
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    // Undo the individual item's own drag delta first so it doesn't shift twice
    nudgeMediaItem(track, pending.itemId, -pending.deltaSec, drawPoints);
    shiftTrackMediaOffset(track, pending.deltaSec, drawPoints);
    this._pendingShiftAll = null;
    this._renderAll({ inPlace: true });
  },

  dismissPendingShiftAll() {
    this._pendingShiftAll = null;
    this.refresh();
  },

  placeItemManually(itemId) {
    const track = AppState.activeTrack;
    if (!track) return;
    const centerTime =
      (AppState.viewStartTime || 0) + (AppState.viewDuration || 0) / 2;
    const drawPoints = AppState.mapManager?._lastDrawPoints || null;
    setMediaItemTime(track, itemId, centerTime, drawPoints);
    this._renderAll({ openPopupId: itemId });
    focusMediaItemOnMap(AppState.mapManager, itemId, { openPopup: true });
  },

  selectItem(itemId, { panMap = true, openPopup = true } = {}) {
    AppState.selectedMediaId = itemId;
    const track = AppState.activeTrack;
    const item = track?.mediaItems?.find((m) => m.id === itemId);
    if (item?.matched && Number.isFinite(item.time)) {
      // Scroll the GSR graph to include this item if it's currently off-screen
      const vStart = AppState.viewStartTime || 0;
      const vEnd = vStart + (AppState.viewDuration || 0);
      if (item.time < vStart || item.time > vEnd) {
        AppState.viewStartTime = AppState.clampViewStart(
          item.time - (AppState.viewDuration || 60) / 2,
        );
      }
      if (panMap) {
        focusMediaItemOnMap(AppState.mapManager, itemId, { openPopup });
      }
    }
    this.refresh();
    _safeRedrawGraph();
  },

  openLightbox(item) {
    const lb = document.getElementById('mediaLightbox');
    const img = /** @type {HTMLImageElement|null} */ (
      document.getElementById('mediaLightboxImg')
    );
    const cap = document.getElementById('mediaLightboxCaption');
    if (!lb || !img || !item) return;
    this._lightboxItemId = item.id;
    img.src = item.objectUrl || item.thumbUrl || '';
    img.alt = item.name || 'Photo';
    if (cap) {
      const clockStr =
        typeof AppState.analyzer?.formatClockTime === 'function' &&
        Number.isFinite(item.time)
          ? AppState.analyzer.formatClockTime(item.time)
          : '';
      cap.textContent = clockStr ? `${item.name} · ${clockStr}` : item.name;
    }
    lb.hidden = false;
  },

  closeLightbox() {
    this._lightboxItemId = null;
    const lb = document.getElementById('mediaLightbox');
    if (lb) lb.hidden = true;
  },

  _renderAll({ openPopupId = null, expandCard = false, inPlace = false } = {}) {
    const track = AppState.activeTrack;
    if (AppState.mapManager) {
      if (inPlace && !openPopupId) {
        updateTrackMediaPositionsOnMap(AppState.mapManager, track);
      } else {
        renderTrackMediaOnMap(AppState.mapManager, track, { openPopupId });
      }
    }
    this.refresh({ expandCard });
    AppState.emit('media:updated');
    _safeRedrawGraph();
  },

  /**
   * Synchronize the #mediaCard sidebar DOM with `AppState.activeTrack`.
   * Completely hides #mediaCard outside Single View or whenever the active
   * track has no media.
   */
  refresh({ expandCard = false } = {}) {
    if (typeof document === 'undefined') return;
    const card = document.getElementById('mediaCard');
    if (!card) return;

    const track = AppState.activeTrack;
    const items = track?.mediaItems || [];
    if (
      this._pendingShiftAll &&
      (!track || this._pendingShiftAll.trackId !== track.id)
    ) {
      this._pendingShiftAll = null;
    }
    if (
      AppState.selectedMediaId &&
      !items.some((m) => m.id === AppState.selectedMediaId)
    ) {
      AppState.selectedMediaId = null;
    }
    if (AppState.viewMode !== 'single' || !track || items.length === 0) {
      card.hidden = true;
      this._lastListSignature = '';
      const listEl = document.getElementById('mediaItemList');
      if (listEl) listEl.innerHTML = '';
      const unmatchedList = document.getElementById('mediaUnmatchedList');
      if (unmatchedList) unmatchedList.innerHTML = '';
      const unmatchedWrap = document.getElementById('mediaUnmatchedWrap');
      if (unmatchedWrap) unmatchedWrap.hidden = true;
      return;
    }

    card.hidden = false;
    if (expandCard) card.classList.remove('collapsed');

    const btnSaveZip = document.getElementById('btnSaveMediaProject');
    if (btnSaveZip) {
      const totalTracks = AppState.collectiveManager?.tracks?.length || 1;
      btnSaveZip.innerHTML =
        totalTracks > 1
          ? '<i class="fa-solid fa-file-zipper"></i> Save Project + Media (.zip)'
          : '<i class="fa-solid fa-file-zipper"></i> Save Walk + Media (.zip)';
    }

    const btnToggleVis = document.getElementById('btnMediaToggleVisible');
    if (btnToggleVis) {
      const hidden = !!track.mediaHidden;
      btnToggleVis.title = hidden
        ? 'Show photos & audio on map'
        : 'Hide photos & audio on map';
      btnToggleVis.innerHTML = hidden
        ? '<i class="fa-regular fa-eye-slash"></i>'
        : '<i class="fa-regular fa-eye"></i>';
    }

    const photos = items.filter((m) => m.type === 'photo').length;
    const audios = items.filter((m) => m.type === 'audio').length;
    const summaryEl = document.getElementById('mediaCountBadge');
    if (summaryEl) {
      const parts = [];
      if (photos) parts.push(`${photos} photo${photos === 1 ? '' : 's'}`);
      if (audios) parts.push(`${audios} audio`);
      summaryEl.textContent = parts.join(' · ');
    }

    // Offset readout + fine slider sync
    const offsetSec = track.mediaOffsetSec || 0;
    const offsetVal = document.getElementById('valMediaOffset');
    if (offsetVal) offsetVal.textContent = formatOffsetSeconds(offsetSec);
    const btnReset = document.getElementById('btnMediaOffsetReset');
    if (btnReset) btnReset.hidden = offsetSec === 0;
    const fineSlider = /** @type {HTMLInputElement|null} */ (
      document.getElementById('mediaOffsetSlider')
    );
    if (fineSlider && !this._sliderActive) {
      fineSlider.value = '0';
    }

    // Banner slot: either pending "Move & Shift All" OR automatic whole-hour suggestion
    const bannerEl = document.getElementById('mediaSyncBanner');
    if (bannerEl) {
      bannerEl.innerHTML = '';
      const hourSug = suggestHourOffset(track);
      if (this._pendingShiftAll) {
        const dStr = formatOffsetSeconds(this._pendingShiftAll.deltaSec);
        bannerEl.hidden = false;
        bannerEl.className = 'media-sync-banner info';
        const txt = document.createElement('span');
        txt.textContent = `Moved by ${dStr}. Shift all ${items.length} files too?`;
        const row = document.createElement('div');
        row.className = 'media-banner-actions';
        const bAll = document.createElement('button');
        bAll.type = 'button';
        bAll.className = 'btn btn-primary btn-xs';
        bAll.textContent = `Shift all (${dStr})`;
        bAll.addEventListener('click', () => this.applyPendingShiftAll());
        const bOne = document.createElement('button');
        bOne.type = 'button';
        bOne.className = 'btn btn-secondary btn-xs';
        bOne.textContent = 'Just this one';
        bOne.addEventListener('click', () => this.dismissPendingShiftAll());
        row.append(bAll, bOne);
        bannerEl.append(txt, row);
      } else if (hourSug) {
        const sign = hourSug.shiftHours > 0 ? '+' : '−';
        const hrs = Math.abs(hourSug.shiftHours);
        bannerEl.hidden = false;
        bannerEl.className = 'media-sync-banner warn';
        const txt = document.createElement('span');
        txt.textContent = `Timestamps look ${hrs}h off (${hourSug.wouldMatch} match with shift).`;
        const bShift = document.createElement('button');
        bShift.type = 'button';
        bShift.className = 'btn btn-primary btn-xs';
        bShift.textContent = `Shift all by ${sign}${hrs}h`;
        bShift.addEventListener('click', () =>
          this.shiftAllOffset(hourSug.shiftSec),
        );
        bannerEl.append(txt, bShift);
      } else {
        bannerEl.hidden = true;
      }
    }

    // Matched + unmatched lists: avoid rebuilding DOM <img> nodes during live
    // slider drags when the set of matched/unmatched IDs hasn't changed.
    const matched = items.filter((m) => m.matched);
    const unmatched = items.filter((m) => !m.matched);
    const sig =
      `${track.id}|${AppState.selectedMediaId || ''}|` +
      `${matched.map((m) => m.id).join(',')}|${unmatched.map((m) => m.id).join(',')}`;

    const listEl = document.getElementById('mediaItemList');
    const unmatchedWrap = document.getElementById('mediaUnmatchedWrap');
    const unmatchedList = document.getElementById('mediaUnmatchedList');
    const unmatchedTitle = document.getElementById('mediaUnmatchedTitle');

    if (sig === this._lastListSignature && listEl) {
      // Fast path: update displayed timestamps in place without rebuilding DOM
      for (const item of matched) {
        const timeNode = listEl.querySelector(
          `[data-media-id="${item.id}"] .media-list-time`,
        );
        if (timeNode) {
          timeNode.textContent = this._formatRowTime(track, item, false);
        }
      }
      return;
    }
    this._lastListSignature = sig;

    if (listEl) {
      listEl.innerHTML = '';
      for (const item of matched) {
        listEl.appendChild(this._buildListRow(track, item, false));
      }
    }

    if (unmatchedWrap && unmatchedList) {
      if (unmatched.length === 0) {
        unmatchedWrap.hidden = true;
      } else {
        unmatchedWrap.hidden = false;
        if (unmatchedTitle) {
          unmatchedTitle.textContent = `Outside walk (${unmatched.length})`;
        }
        unmatchedList.innerHTML = '';
        for (const item of unmatched) {
          unmatchedList.appendChild(this._buildListRow(track, item, true));
        }
      }
    }
  },

  _formatRowTime(track, item, isUnmatched) {
    if (!isUnmatched && Number.isFinite(item.time)) {
      const clock =
        typeof track.analyzer?.formatClockTime === 'function'
          ? track.analyzer.formatClockTime(item.time)
          : `${item.time.toFixed(1)} s`;
      return item.type === 'audio' && item.durationSec > 0
        ? `${clock} · ${Math.round(item.durationSec)}s`
        : clock;
    }
    return item.timeSource === 'none' ? 'No timestamp' : 'Outside walk time';
  },

  _buildListRow(track, item, isUnmatched) {
    const li = document.createElement('li');
    li.dataset.mediaId = item.id;
    li.className =
      'media-list-item' +
      (AppState.selectedMediaId === item.id ? ' selected' : '');

    if (item.type === 'photo') {
      const img = document.createElement('img');
      img.className = 'media-list-orb';
      img.src = item.thumbUrl || item.objectUrl || '';
      img.alt = '';
      li.appendChild(img);
    } else {
      const ic = document.createElement('span');
      ic.className = 'media-list-mic';
      ic.innerHTML = '<i class="fa-solid fa-microphone"></i>';
      li.appendChild(ic);
    }

    const info = document.createElement('div');
    info.className = 'media-list-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'media-list-name';
    nameEl.textContent = item.name;
    nameEl.title = item.name;

    const timeEl = document.createElement('div');
    timeEl.className = 'media-list-time';
    timeEl.textContent = this._formatRowTime(track, item, isUnmatched);
    info.append(nameEl, timeEl);
    li.appendChild(info);

    if (isUnmatched) {
      const placeBtn = document.createElement('button');
      placeBtn.type = 'button';
      placeBtn.className = 'media-row-btn';
      placeBtn.textContent = 'Place';
      placeBtn.title = 'Place at center of current graph view';
      placeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.placeItemManually(item.id);
      });
      li.appendChild(placeBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'media-row-btn danger';
    delBtn.innerHTML = '&times;';
    delBtn.title = 'Remove';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.removeItem(item.id);
    });
    li.appendChild(delBtn);

    if (!isUnmatched) {
      li.addEventListener('click', () => {
        this.selectItem(item.id, { panMap: true, openPopup: true });
      });
    }

    return li;
  },
};

Controllers.mediaUi = GSRMediaUI;
