// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRGlobe3DMedia — 3D CesiumJS representation of synchronized photos
 * (floating spherical orbs on vertical stems) and voice notes, plus the
 * living 3D Tour cinema card with elastic-time audio playback.
 *
 * All Cesium calls degrade to harmless no-ops when `window.Cesium` or the
 * viewer is absent (e.g. jsdom test harness).
 */

import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';

const PHOTO_CARD_HOLD_MS = 4500;
const HOTSPOT_MEDIA_WINDOW_S = 25;
const DEFAULT_STEM_CLEARANCE_M = 22;

let _cachedMicOrbUrl = null;

/**
 * Draw a crisp 64×64 purple spherical microphone badge once for 3D billboards.
 * @returns {string|null}
 */
function getMicOrbDataUrl() {
  if (_cachedMicOrbUrl) return _cachedMicOrbUrl;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext?.('2d');
  if (!ctx) return null;

  // Spherical purple orb gradient
  const grad = ctx.createRadialGradient(22, 20, 4, 32, 32, 28);
  grad.addColorStop(0, '#c4b5fd');
  grad.addColorStop(0.35, '#7c3aed');
  grad.addColorStop(1, '#4c1d95');
  ctx.beginPath();
  ctx.arc(32, 32, 27, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // Simple crisp microphone glyph
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  // Capsule
  ctx.beginPath();
  ctx.roundRect?.(26, 17, 12, 18, 6);
  ctx.fill();
  // Cradle arc
  ctx.beginPath();
  ctx.arc(32, 31, 10, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  // Stem + base
  ctx.beginPath();
  ctx.moveTo(32, 41);
  ctx.lineTo(32, 47);
  ctx.moveTo(26, 47);
  ctx.lineTo(38, 47);
  ctx.stroke();

  _cachedMicOrbUrl = c.toDataURL('image/png');
  return _cachedMicOrbUrl;
}

/**
 * Compute the real 3D wall height at `timeSec` using the same metric series &
 * extrusion scale as `peaks.mjs._peakWallHeight`, so floating orbs always sit
 * cleanly above the emotional ribbon even on tall spikes.
 * @param {any} manager
 * @param {any} track
 * @param {number} timeSec
 * @returns {number}
 */
function estimateWallHeightAtTime(manager, track, timeSec) {
  const baseH = Number(manager?.baseHeight ?? 2);
  const scale = Number(manager?.extrusionScale ?? 8);
  const analyzer = track?.analyzer;
  const raw = analyzer?.raw;
  if (!raw || raw.length === 0) return baseH + DEFAULT_STEM_CLEARANCE_M;

  let lo = 0;
  let hi = raw.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (raw[mid].time < timeSec) lo = mid + 1;
    else hi = mid;
  }

  let val = 0;
  if (typeof manager?._getMetricSeries === 'function') {
    const heightMetric = manager.heightMetric || 'phasic';
    const series = manager._getMetricSeries(analyzer, heightMetric);
    if (series && Number.isFinite(series[lo])) {
      val = series[lo];
    }
  } else if (
    analyzer.phasic?.[lo] &&
    Number.isFinite(analyzer.phasic[lo].val)
  ) {
    val = analyzer.phasic[lo].val;
  }

  return baseH + Math.max(0, val) * scale + DEFAULT_STEM_CLEARANCE_M;
}

export const GSRGlobe3DMedia = {
  _seenReplayIds: new Set(),
  _lastReplayTime: null,
  _photoHideTimer: null,
  _activeAudioEl: null,
  _activeManager: null,

  /**
   * Remove all 3D media entities (stems + floating orbs) from `manager`.
   * @param {any} manager
   */
  clear(manager) {
    if (!manager) return;
    const ents = manager._media3dEntities;
    if (Array.isArray(ents) && manager.viewer?.entities) {
      for (const ent of ents) {
        manager.viewer.entities.remove(ent);
      }
    }
    manager._media3dEntities = [];
  },

  /**
   * Render matched photos (as floating spherical orbs) and voice notes (as
   * purple mic orbs) on slender vertical stems above the 3D ribbon.
   * @param {any} manager
   * @param {any} track
   */
  render(manager, track) {
    this.clear(manager);
    const Cesium = typeof window !== 'undefined' ? window.Cesium : null;
    if (
      !Cesium ||
      !manager?.viewer?.entities ||
      !track?.mediaItems?.length ||
      track.mediaHidden
    ) {
      return;
    }

    const matched = track.mediaItems.filter(
      (item) =>
        item.matched && Number.isFinite(item.lat) && Number.isFinite(item.lon),
    );
    if (matched.length === 0) return;

    const entities = [];
    const micIcon = getMicOrbDataUrl();
    const nearFar = new Cesium.NearFarScalar(80, 1.15, 2200, 0.45);
    const stemColorPhoto =
      Cesium.Color.fromCssColorString('#0d9488').withAlpha(0.7);
    const stemColorAudio =
      Cesium.Color.fromCssColorString('#7c3aed').withAlpha(0.75);

    for (const item of matched) {
      const topH = estimateWallHeightAtTime(manager, track, item.time);
      const isPhoto = item.type === 'photo';
      const image = isPhoto
        ? item.thumbUrl || item.objectUrl || ''
        : micIcon || '';
      if (!image) continue;

      const ent = manager.viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(item.lon, item.lat, topH),
        billboard: {
          image,
          width: isPhoto ? 40 : 32,
          height: isPhoto ? 40 : 32,
          scaleByDistance: nearFar,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArrayHeights([
            item.lon,
            item.lat,
            0,
            item.lon,
            item.lat,
            Math.max(2, topH - 2),
          ]),
          width: 1.5,
          material: isPhoto ? stemColorPhoto : stemColorAudio,
        },
      });
      ent._biomapMediaId = item.id;
      entities.push(ent);
    }

    manager._media3dEntities = entities;
    if (typeof manager._requestRender === 'function') {
      manager._requestRender();
    }
  },

  /**
   * Called when the user clicks a floating 3D photo orb or audio stem.
   * @param {any} manager
   * @param {any} track
   * @param {string} mediaId
   */
  onEntityClick(manager, track, mediaId) {
    const item = track?.mediaItems?.find((m) => m.id === mediaId);
    if (!item) return;
    AppState.selectedMediaId = item.id;
    Controllers.mediaUi?.refresh?.();
    if (item.type === 'photo') {
      Controllers.mediaUi?.openLightbox?.(item);
    } else {
      this._showTourCard(manager, track, item, {
        autoPlay: true,
        slowdown: false,
        autoHide: false,
      });
    }
  },

  /**
   * Called on every Replay Tour frame with the current replay clock (`timeSec`).
   * Triggers floating photo cards and elastic-time (1×) voice-note playback as
   * the growing emotional ribbon reaches each moment.
   * @param {any} manager
   * @param {any} track
   * @param {number} replayTime
   * @param {{ jumped?: boolean }} [opts]
   */
  onReplayProgress(manager, track, replayTime, { jumped = false } = {}) {
    if (!track?.mediaItems?.length || track.mediaHidden) {
      if (this._activeAudioEl || manager?._mediaAudioSync) {
        this._stopAudio(manager);
        this._hideTourCard();
      }
      return;
    }
    if (!Number.isFinite(replayTime)) return;

    // If the currently synced audio item was deleted from the track, tear down
    const activeSync = manager?._mediaAudioSync;
    if (activeSync?.item && !track.mediaItems.includes(activeSync.item)) {
      this._stopAudio(manager);
      this._hideTourCard();
    }

    // Detect replay restart, explicit hotspot jump, or backward jump -> reset seen set.
    // Don't kill an actively synced voice note if the user scrubs the audio bar back.
    const isSyncedAudioActive =
      this._activeAudioEl &&
      manager?._mediaAudioSync?.audio === this._activeAudioEl;
    if (
      jumped ||
      this._lastReplayTime === null ||
      (!isSyncedAudioActive && replayTime < this._lastReplayTime - 1.0)
    ) {
      this._seenReplayIds.clear();
      this._stopAudio(manager);
      // Pre-mark items strictly before the starting time so jumping mid-walk
      // doesn't replay every earlier photo/audio at once
      for (const m of track.mediaItems) {
        if (m.matched && Number.isFinite(m.time) && m.time < replayTime - 1.5) {
          this._seenReplayIds.add(m.id);
        }
      }
    }
    const prevT = this._lastReplayTime ?? replayTime - 0.5;
    this._lastReplayTime = replayTime;

    // Find newly reached items in [prevT - 0.5, replayTime]
    const reached = track.mediaItems.filter(
      (m) =>
        m.matched &&
        Number.isFinite(m.time) &&
        !this._seenReplayIds.has(m.id) &&
        m.time <= replayTime &&
        m.time >= prevT - 2.0,
    );
    if (reached.length === 0) return;

    // Prefer audio if both a photo and voice note land in the same frame;
    // otherwise show the latest reached photo.
    const audioItem = reached.find((m) => m.type === 'audio');
    if (audioItem) {
      // Only mark items up to the audio's start time as seen so items swept up
      // by a 20× approach overshoot aren't skipped once we snap back to 1×.
      for (const item of reached) {
        if (item.id === audioItem.id || item.time <= audioItem.time) {
          this._seenReplayIds.add(item.id);
        }
      }
      this._showTourCard(manager, track, audioItem, {
        autoPlay: true,
        slowdown: true,
        autoHide: false,
      });
      return;
    }

    for (const item of reached) {
      this._seenReplayIds.add(item.id);
    }

    const photoItem = reached[reached.length - 1];
    // Don't interrupt an actively playing voice note with a photo hide timer
    if (!this._activeAudioEl) {
      this._showTourCard(manager, track, photoItem, {
        autoPlay: false,
        slowdown: false,
        autoHide: true,
      });
    }
  },

  /**
   * Called when the Hotspot Tour flies to a stop `wp`. Pairs any matched photo
   * or voice note within ±25 s of that hotspot so the tour tells the story.
   * @param {any} manager
   * @param {any} track
   * @param {any} wp
   */
  onHotspotStep(manager, track, wp) {
    this._stopAudio(manager);
    clearTimeout(this._photoHideTimer);
    if (!wp || !track?.mediaItems?.length || track.mediaHidden) {
      this._hideTourCard();
      return;
    }
    const headTime = track.analyzer?.raw?.[wp.origIdx]?.time;
    if (!Number.isFinite(headTime)) {
      this._hideTourCard();
      return;
    }

    const nearby = track.mediaItems
      .filter(
        (m) =>
          m.matched &&
          Number.isFinite(m.time) &&
          Math.abs(m.time - headTime) <= HOTSPOT_MEDIA_WINDOW_S,
      )
      .sort(
        (a, b) => Math.abs(a.time - headTime) - Math.abs(b.time - headTime),
      );

    if (nearby.length === 0) {
      this._hideTourCard();
      return;
    }

    const chosen = nearby.find((m) => m.type === 'photo') || nearby[0];
    const pairedAudio = nearby.find((m) => m.type === 'audio') || null;
    this._showTourCard(manager, track, chosen, {
      autoPlay: !!pairedAudio,
      pairedAudio: chosen.type === 'photo' ? pairedAudio : null,
      slowdown: false,
      holdHotspot: !!pairedAudio,
      autoHide: false,
    });
  },

  /**
   * Reset tour media state when any 3D tour stops.
   * @param {any} manager
   */
  onTourEnd(manager) {
    this._seenReplayIds.clear();
    this._lastReplayTime = null;
    this._stopAudio(manager, { triggerPendingAdvance: false });
    clearTimeout(this._photoHideTimer);
    this._hideTourCard();
  },

  _clearMediaHolds(manager, { triggerPendingAdvance = false } = {}) {
    const mgr = manager || this._activeManager;
    if (!mgr) return;
    mgr._mediaSlowdown = false;
    mgr._mediaAudioSync = null;
    mgr._mediaHoldHotspot = false;
    const pending = mgr._mediaPendingAdvance;
    mgr._mediaPendingAdvance = null;
    if (triggerPendingAdvance && typeof pending === 'function') {
      pending();
    }
  },

  _stopAudio(manager, { triggerPendingAdvance = false } = {}) {
    this._clearMediaHolds(manager, { triggerPendingAdvance });
    if (this._activeAudioEl) {
      try {
        this._activeAudioEl.pause();
        this._activeAudioEl.src = '';
      } catch {
        // Ignore teardown errors
      }
      this._activeAudioEl = null;
    }
  },

  _hideTourCard() {
    const card =
      typeof document !== 'undefined'
        ? document.getElementById('g3dTourMediaCard')
        : null;
    if (card) {
      card.hidden = true;
      card.innerHTML = '';
    }
  },

  _showTourCard(
    manager,
    track,
    item,
    {
      autoPlay = false,
      pairedAudio = null,
      slowdown = false,
      holdHotspot = false,
      autoHide = false,
    } = {},
  ) {
    if (typeof document === 'undefined') return;
    const card = document.getElementById('g3dTourMediaCard');
    if (!card) return;

    this._stopAudio(manager);
    clearTimeout(this._photoHideTimer);
    this._activeManager = manager || null;

    card.innerHTML = '';
    card.hidden = false;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'g3d-tour-media-close';
    closeBtn.innerHTML = '&times;';
    closeBtn.title = 'Dismiss';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._stopAudio(manager, { triggerPendingAdvance: holdHotspot });
      this._hideTourCard();
    });
    card.appendChild(closeBtn);

    if (item.type === 'photo') {
      const img = document.createElement('img');
      img.className = 'g3d-tour-media-photo';
      img.src = item.objectUrl || item.thumbUrl || '';
      img.alt = item.name || 'Walk photo';
      img.title = 'Click to view full size';
      img.addEventListener('click', () => {
        if (manager?._isTouring && !manager._isPaused) {
          manager.pauseTour?.();
        }
        Controllers.mediaUi?.openLightbox?.(item);
      });
      card.appendChild(img);
    }

    const audioSource = item.type === 'audio' ? item : pairedAudio;
    if (audioSource) {
      const badge = document.createElement('div');
      badge.className = 'g3d-tour-media-voice-pill';
      badge.innerHTML = slowdown
        ? '<i class="fa-solid fa-microphone"></i> Voice note · 1× real time'
        : '<i class="fa-solid fa-microphone"></i> Voice note';
      card.appendChild(badge);

      const audio = document.createElement('audio');
      audio.className = 'g3d-tour-media-audio';
      audio.controls = true;
      audio.src = audioSource.objectUrl || '';
      this._activeAudioEl = audio;

      if (slowdown && manager) {
        manager._mediaSlowdown = true;
        if (Number.isFinite(audioSource.time)) {
          const initialStart = audioSource.time;
          manager._mediaAudioSync = {
            audio,
            item: audioSource,
            startTime: initialStart,
            getStartTime: () =>
              Number.isFinite(audioSource.time)
                ? audioSource.time
                : initialStart,
            stop: () => {
              this._stopAudio(manager);
              this._hideTourCard();
            },
          };
          if (manager._replay) {
            manager._replay.time = initialStart;
          }
          this._lastReplayTime = initialStart;
        }
      }
      if (holdHotspot && manager) {
        manager._mediaHoldHotspot = true;
      }

      const finishAudio = () => {
        // Ignore stale ended/error events from a previously torn-down <audio>
        // (e.g. setting audio.src = '' queues an async error event).
        if (this._activeAudioEl !== audio) return;
        this._activeAudioEl = null;
        this._clearMediaHolds(manager, { triggerPendingAdvance: true });
        if (slowdown) this._hideTourCard();
      };
      audio.addEventListener('ended', finishAudio);
      audio.addEventListener('error', finishAudio);
      card.appendChild(audio);

      if (autoPlay && typeof audio.play === 'function') {
        audio.play().catch(() => {
          // Autoplay blocked by browser policy — release holds so tour
          // doesn't stall forever; user can still click Play manually.
          if (this._activeAudioEl !== audio) return;
          this._clearMediaHolds(manager);
        });
      }
    }

    const footer = document.createElement('div');
    footer.className = 'g3d-tour-media-caption';
    const clockStr =
      typeof track?.analyzer?.formatClockTime === 'function' &&
      Number.isFinite(item.time)
        ? track.analyzer.formatClockTime(item.time)
        : '';
    footer.textContent = clockStr ? `${clockStr} · ${item.name}` : item.name;
    card.appendChild(footer);

    if (autoHide) {
      this._photoHideTimer = setTimeout(() => {
        this._hideTourCard();
      }, PHOTO_CARD_HOLD_MS);
    }
  },
};
