// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Viewing photos and voice notes off the map:
 *   - `GSRMediaViewer`: full-screen <dialog> lightbox (above full-screen panels).
 *   - `GSRGraphMediaCard`: non-blocking card docked in the corner of the GSR
 *     graph for GSR-only mode, a collapsed map, or a full-screen graph.
 */

import { Controllers } from '../core/controllers.mjs';
import {
  buildMediaHeader,
  buildMediaPreview,
  buildMediaSubtitle,
  buildSingleMediaActions,
  fitPopupToPhoto,
  popupButton,
  popupText,
} from '../media/media_map_common.mjs';
import { buildMediaName } from '../media/media_name.mjs';
import {
  attachMediaErrorFallback,
  bindPlayheadAudio,
  seekAudioLead,
  stopPlayheadAudio,
  tryPlayAudio,
} from '../media/media_playback.mjs';
import { isMoved, mediaName } from '../media/track_media.mjs';

const $ = (id) => document.getElementById(id);

let onClosed = null;
let currentItem = null;
let viewerBound = false;

export const GSRMediaViewer = {
  init() {
    if (viewerBound) return;
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    if (!dialog) return;
    viewerBound = true;
    $('btnMediaViewerClose')?.addEventListener('click', () => this.close());
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return; // not the dark area around it
      // Text selected in the name box by dragging, and let go of out there, is
      // a click on it as well.
      if (!dialog.querySelector('.name-box')) this.close();
    });
    // Keys pressed here are not shortcuts for the app behind: Esc would also
    // leave a full-screen panel.
    dialog.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    dialog.addEventListener('close', () => {
      if (!dialog.open) this._closed();
    });
  },

  /**
   * @param {any} item
   * @param {{before?: string, after?: string}} caption - text around its name
   * @param {() => void} [whenClosed]
   */
  open(item, caption, whenClosed) {
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    const body = $('mediaViewerBody');
    if (!dialog || !body) {
      whenClosed?.();
      return;
    }
    if (dialog.open) this.close();
    onClosed = whenClosed ?? null;
    currentItem = item;

    const isPhoto = item.type === 'photo';
    let content;
    if (isPhoto) {
      content = document.createElement('img');
      content.alt = mediaName(item);
      content.src = item.objectUrl || item.thumbUrl || '';
    } else {
      content = document.createElement('audio');
      content.controls = true;
      content.preload = 'metadata';
      content.src = item.objectUrl || '';
      seekAudioLead(content, item.leadSec);
      bindPlayheadAudio(content, item);
    }
    attachMediaErrorFallback(content, item);
    body.replaceChildren(content);
    const text = $('mediaViewerCaption');
    text?.replaceChildren(
      caption.before ?? '',
      buildMediaName(item),
      caption.after ?? '',
    );

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    if (content instanceof HTMLAudioElement) tryPlayAudio(content);
  },

  /** Close the viewer if its item is no longer in `validItems`. */
  closeIfMissing(validItems) {
    if (currentItem && !validItems.includes(currentItem)) this.close();
  },

  close() {
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    this._closed();
  },

  /** Runs once per opening, however it was closed. */
  _closed() {
    const body = $('mediaViewerBody');
    const audio = body?.querySelector('audio');
    if (audio) stopPlayheadAudio(audio);
    body?.replaceChildren(); // stops the sound
    currentItem = null;
    const tell = onClosed;
    onClosed = null;
    tell?.();
  },
};

// ── Non-blocking docked graph card ───────────────────────────────────────────

let cardBound = false;
/** @type {{ track: any, item: any, audio: HTMLAudioElement|null, sub: HTMLElement, reset: HTMLButtonElement, nav: HTMLElement, counter: HTMLElement } | null} */
let cardState = null;

const matchedOf = (track) => (track?.mediaItems ?? []).filter((m) => m.matched);

function updateCardNav(state) {
  const matched = matchedOf(state.track);
  const idx = matched.indexOf(state.item);
  state.nav.hidden = matched.length <= 1;
  state.counter.textContent = idx >= 0 ? `${idx + 1} / ${matched.length}` : '';
}

export const GSRGraphMediaCard = {
  init() {
    if (cardBound) return;
    const card = $('gsrMediaCard');
    if (!card) return;
    cardBound = true;
    $('btnGsrMediaCardClose')?.addEventListener('click', () => this.close());
    // Heard before the page's other keys (capture) and marked used, so Esc
    // shuts the card and a full-screen graph stays full screen.
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !cardState) return;
        // Not while a name is being typed: there Esc drops what was typed.
        const typing = /** @type {HTMLElement} */ (e.target)?.closest?.(
          'input, textarea, select',
        );
        // Nor under the full-size photo, a message box or another panel that
        // is full screen: Esc shuts what is on top.
        const panel = document.querySelector('.panel-fullscreen-overlay');
        const covered =
          /** @type {HTMLDialogElement|null} */ ($('mediaViewer'))?.open ||
          document.querySelector('.notice-dialog-overlay') ||
          (panel && !panel.contains(card));
        if (typing || covered) return;
        e.preventDefault();
        this.close();
      },
      true,
    );
  },

  /** Show `item` in the docked card, refreshing in place if already showing it. */
  open(track, item) {
    const card = $('gsrMediaCard');
    const body = $('gsrMediaCardBody');
    if (!card || !body || !track || !item) return false;
    if (cardState && cardState.track === track && cardState.item === item) {
      this.refresh(track);
      card.hidden = false;
      return true;
    }

    this.close();
    const step = (delta) => {
      if (!cardState) return;
      const matched = matchedOf(cardState.track);
      if (matched.length <= 1) return;
      const idx = matched.indexOf(cardState.item);
      const next = matched[(idx + delta + matched.length) % matched.length];
      if (next) Controllers.mediaUi?.selectItem(next.id);
    };

    const nav = document.createElement('div');
    nav.className = 'gsr-media-card-nav';
    const counter = document.createElement('span');
    counter.className = 'gsr-media-card-counter';
    nav.append(
      popupButton('◀', 'Previous photo or voice note', '', () => step(-1)),
      counter,
      popupButton('▶', 'Next photo or voice note', '', () => step(1)),
    );

    const state = {
      track,
      item,
      audio: null,
      sub: null,
      reset: null,
      nav,
      counter,
    };
    const preview = buildMediaPreview(item, state, () =>
      Controllers.mediaUi?.openViewer(item),
    );
    const sub = buildMediaSubtitle(track, item);
    const { actions, reset } = buildSingleMediaActions(item);
    reset.hidden = !isMoved(item);
    state.sub = sub;
    state.reset = reset;

    body.replaceChildren(buildMediaHeader(item), nav, preview, sub, actions);
    fitPopupToPhoto(body, item, card.parentElement.clientHeight);
    cardState = state;
    updateCardNav(state);
    card.hidden = false;
    if (state.audio) tryPlayAudio(state.audio);
    return true;
  },

  /** Update the open card's text and buttons without restarting playing audio. */
  refresh(track) {
    if (!cardState) return;
    if (
      !track ||
      track !== cardState.track ||
      track.mediaHidden ||
      !track.mediaItems?.includes(cardState.item) ||
      !cardState.item.matched
    ) {
      this.close();
      return;
    }
    cardState.sub.textContent = popupText(track, cardState.item);
    cardState.reset.hidden = !isMoved(cardState.item);
    updateCardNav(cardState);
  },

  close() {
    const prev = cardState;
    cardState = null;
    if (prev?.audio) stopPlayheadAudio(prev.audio);
    try {
      prev?.audio?.pause?.();
    } catch {
      // Ignore pause errors on detached or stub elements.
    }
    $('gsrMediaCardBody')?.replaceChildren();
    const card = $('gsrMediaCard');
    if (card) card.hidden = true;
  },
};
