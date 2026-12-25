// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Photos and voice notes in the 3D view: pins on stems above the arousal wall,
 * and a small card that shows each one as a tour reaches it.
 *
 * A voice note that is part of a tour is put on the globe manager as
 * `tourVoice` (a {@link TourVoice}). That is the only thing the tours know
 * about media: the replay's clock follows it, the hotspot tour waits for it,
 * and both pause, resume and stop it.
 *
 * Every entry point here is guarded (media_guard.mjs): a fault leaves the
 * globe and its tours running.
 *
 * @typedef {object} TourVoice
 * @property {() => number|null} walkTime - walk time being heard, or null once over
 * @property {() => void} pause
 * @property {() => void} resume
 * @property {() => void} stop
 * @property {(cb: () => void) => void} whenDone - cb runs once it is over
 *   (ended, dismissed or unplayable), but not after stop()
 */

import { Controllers } from '../core/controllers.mjs';
import { guard } from './media_guard.mjs';
import { seekAudioLead, stopPlayheadAudio } from './media_playback.mjs';
import { describeItemTime, mediaName, placedItems } from './track_media.mjs';

// How long a photo stays up during the replay.
const PHOTO_SHOWN_MS = 4500;
// Photos and notes this close to a hotspot's place belong to that stop.
const HOTSPOT_WINDOW_S = 25;
// After a start or a jump, things this far back still count as just reached.
const LOOK_BACK_S = 1.5;
// Clear space between the top of the wall and a pin.
const PIN_CLEARANCE_M = 22;
const PHOTO_COLOUR = '#0d9488';
const VOICE_COLOUR = '#7c3aed';

// Pins drawn on each globe manager.
const pinsOn = new WeakMap();

// The card: what it shows now.
let photo = null;
let photoTimer = null;
/** @type {{item: any, audio: HTMLAudioElement, manager: any, slot: TourVoice|null, onDone: (() => void)|null}|null} */
let voice = null;

// Where the running tour has got to.
let lastReplayTime = null;
let currentStop = null;

let micIcon = null;

/** A purple ball with a white microphone, drawn once. */
function getMicIcon() {
  if (micIcon) return micIcon;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext?.('2d');
  if (!ctx) return null;
  const ball = ctx.createRadialGradient(22, 20, 4, 32, 32, 28);
  ball.addColorStop(0, '#c4b5fd');
  ball.addColorStop(0.35, VOICE_COLOUR);
  ball.addColorStop(1, '#4c1d95');
  ctx.beginPath();
  ctx.arc(32, 32, 27, 0, Math.PI * 2);
  ctx.fillStyle = ball;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect?.(26, 17, 12, 18, 6);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(32, 31, 10, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.moveTo(32, 41);
  ctx.lineTo(32, 47);
  ctx.moveTo(26, 47);
  ctx.lineTo(38, 47);
  ctx.stroke();
  micIcon = c.toDataURL('image/png');
  return micIcon;
}

function drawPins(manager, track) {
  const viewer = manager?.viewer;
  if (
    !viewer ||
    viewer.isDestroyed?.() ||
    !viewer.entities ||
    typeof Cesium === 'undefined'
  ) {
    return;
  }
  for (const pin of pinsOn.get(manager) ?? []) viewer.entities.remove(pin);
  const pins = [];
  pinsOn.set(manager, pins);

  for (const item of placedItems(track)) {
    const isPhoto = item.type === 'photo';
    const image = isPhoto ? item.thumbUrl || item.objectUrl : getMicIcon();
    if (!image) continue;
    const size = isPhoto ? 40 : 32;
    const wall = manager._getPointHeight(
      track.analyzer.findClosestIndex(item.time),
    );
    const top = wall + PIN_CLEARANCE_M;
    const pin = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(item.lon, item.lat, top),
      billboard: {
        image,
        width: size,
        height: size,
        scaleByDistance: new Cesium.NearFarScalar(80, 1.15, 2200, 0.45),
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
          top - 2,
        ]),
        width: 1.5,
        material: Cesium.Color.fromCssColorString(
          isPhoto ? PHOTO_COLOUR : VOICE_COLOUR,
        ).withAlpha(0.7),
      },
    });
    pin._biomapMediaId = item.id;
    pins.push(pin);
  }
  manager._requestRender?.();
}

// ── The card ─────────────────────────────────────────────────────────────────

/** One half of the card: the photo, or the voice note with its player. */
function fillSlot(name, ...children) {
  const card = document.getElementById('g3dTourMediaCard');
  const slot = card?.querySelector(`[data-slot="${name}"]`);
  slot?.replaceChildren(...children);
  if (card) {
    card.hidden = ![...card.querySelectorAll('[data-slot]')].some(
      (s) => s.childElementCount,
    );
  }
}

/** When a voice note was recorded, and how long it is. */
function caption(track, item) {
  const el = document.createElement('div');
  el.className = 'g3d-tour-media-caption';
  el.textContent = describeItemTime(track, item);
  return el;
}

function hidePhoto() {
  clearTimeout(photoTimer);
  photo = null;
  fillSlot('photo');
}

/** Show a photo; for good, or for a few seconds (longer while paused). */
function showPhoto(manager, track, item, { brief }) {
  hidePhoto();
  photo = item;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'g3d-tour-media-photo';
  button.title = 'See it full size';
  const img = document.createElement('img');
  img.src = item.objectUrl || item.thumbUrl || '';
  img.alt = mediaName(item);
  img.draggable = false;
  button.append(img);
  button.addEventListener('click', () =>
    GSRGlobe3DMedia.open(manager, track, item),
  );
  fillSlot('photo', button);
  if (!brief) return;
  const hideLater = () => {
    photoTimer = setTimeout(
      () => (manager._isPaused ? hideLater() : hidePhoto()),
      PHOTO_SHOWN_MS,
    );
  };
  hideLater();
}

/** Take the voice note off the card. `tell` lets a waiting tour carry on. */
function endVoice({ tell }) {
  if (!voice) return;
  const { audio, manager, slot, onDone } = voice;
  voice = null;
  if (slot && manager.tourVoice === slot) manager.tourVoice = null;
  audio.pause();
  fillSlot('voice');
  if (tell) onDone?.();
}

/** Play a voice note in the card, as part of a tour or on its own. */
function playVoice(manager, track, item, { inTour }) {
  stopPlayheadAudio();
  endVoice({ tell: false });
  const audio = document.createElement('audio');
  audio.className = 'g3d-tour-media-audio';
  audio.controls = true;
  audio.src = item.objectUrl || '';
  seekAudioLead(audio, item.leadSec);
  const playing = { item, audio, manager, slot: null, onDone: null };
  voice = playing;

  const over = () => {
    if (voice === playing) endVoice({ tell: true });
  };
  const play = () =>
    audio.play()?.catch?.((err) => {
      // Paused before it got going is fine; anything else means that it can't
      // be heard (no sound allowed yet, unknown format), so don't wait for it.
      if (err?.name !== 'AbortError') over();
    });
  audio.addEventListener('ended', over);
  audio.addEventListener('error', over);

  if (inTour) {
    playing.slot = {
      walkTime: () =>
        audio.ended || audio.error
          ? null
          : item.time + Math.max(0, audio.currentTime - item.leadSec),
      pause: () => {
        playing.onDone = null;
        audio.pause();
      },
      resume: play,
      stop: () => {
        if (voice === playing) endVoice({ tell: false });
      },
      whenDone: (cb) => {
        if (voice === playing) playing.onDone = cb;
        else cb();
      },
    };
    manager.tourVoice = playing.slot;
  }
  fillSlot('voice', audio, caption(track, item));
  play();
}

function clearCard() {
  hidePhoto();
  endVoice({ tell: false });
}

export const GSRGlobe3DMedia = {
  /** Wire the card's close button, and size its photo to the 3D view. */
  init() {
    const card = document.getElementById('g3dTourMediaCard');
    if (card?.parentElement && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(([view]) => {
        card.style.setProperty('--view-height', `${view.contentRect.height}px`);
      }).observe(card.parentElement);
    }
    document
      .getElementById('g3dTourMediaClose')
      ?.addEventListener('click', () => {
        hidePhoto();
        endVoice({ tell: true });
      });
  },

  /** Draw the walk's pins again, and drop from the card anything that is no
   * longer on the walk. */
  render(manager, track) {
    guard('drawing them on the 3D map', () => {
      const placed = placedItems(track);
      if (photo && !placed.includes(photo)) hidePhoto();
      if (voice && !placed.includes(voice.item)) endVoice({ tell: true });
      drawPins(manager, track);
    });
  },

  /**
   * A pin or the card's photo was clicked, or a sidebar row while the 3D view
   * is up. A running tour waits until the photo or note is closed again.
   */
  open(manager, track, item) {
    guard('opening one in the 3D view', () => {
      if (item.type === 'audio' && !manager?._isTouring) {
        hidePhoto();
        playVoice(manager, track, item, { inTour: false });
        return;
      }
      const waits = Boolean(manager?._isTouring && !manager._isPaused);
      if (waits) manager.pauseTour();
      Controllers.mediaUi?.openViewer(item, () => {
        if (waits) manager.resumeTour();
      });
    });
  },

  /**
   * The replay has reached walk time `time`: show the photos and play the
   * notes it has passed since the last call.
   * @param {any} manager
   * @param {any} track
   * @param {number} time
   * @param {{jumped?: boolean}} [opts] - the clock was moved to another hotspot
   */
  onReplayProgress(manager, track, time, { jumped = false } = {}) {
    guard('showing them in the 3D tour', () => {
      const fresh = jumped || lastReplayTime === null;
      if (fresh) clearCard();
      const from = fresh ? time - LOOK_BACK_S : lastReplayTime;
      lastReplayTime = time;
      const reached = placedItems(track).filter(
        (m) => m.time > from && m.time <= time,
      );
      const note = voice ? null : reached.find((m) => m.type === 'audio');
      const upTo = note ? note.time : time;
      const latest = reached.findLast(
        (m) => m.type === 'photo' && m.time <= upTo,
      );
      if (latest) showPhoto(manager, track, latest, { brief: true });
      if (note) {
        playVoice(manager, track, note, { inTour: true });
        // The replay's clock goes back to where the note starts (it can
        // overshoot by a second or so), so carry on looking from there.
        lastReplayTime = note.time;
      }
    });
  },

  /** The hotspot tour is flying to stop `wp`: show what was taken there. */
  onHotspotStep(manager, track, wp) {
    guard('showing them in the 3D tour', () => {
      // Resuming a paused tour flies to the same stop again: keep the card.
      if (wp === currentStop) return;
      currentStop = wp;
      clearCard();
      const at = track?.analyzer?.raw?.[wp.origIdx]?.time;
      const gap = (m) => Math.abs(m.time - at);
      const near = placedItems(track)
        .filter((m) => gap(m) <= HOTSPOT_WINDOW_S)
        .sort((a, b) => gap(a) - gap(b));
      const nearPhoto = near.find((m) => m.type === 'photo');
      const nearNote = near.find((m) => m.type === 'audio');
      if (nearPhoto) showPhoto(manager, track, nearPhoto, { brief: false });
      if (nearNote) playVoice(manager, track, nearNote, { inTour: true });
    });
  },

  /** A tour stopped, or the 3D view was left. */
  onTourEnd() {
    guard('tidying up after the 3D tour', () => {
      lastReplayTime = null;
      currentStop = null;
      clearCard();
    });
  },
};
