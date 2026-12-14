// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Shareable-HTML receiver.
 *
 * When the visualiser is opened with `?share=1` inside a self-opening `.html`
 * project file's iframe, this module:
 *   1. Shows a clean title card (#shareSplashOverlay) immediately.
 *   2. Performs a postMessage handshake with the outer .html wrapper to receive
 *      the embedded project .zip ArrayBuffer.
 *   3. Imports the project in the background and pre-warms the 3D globe (for
 *      single-walk projects) while the recipient reads the title card.
 *   4. On clicking "Play 3D Walk" (a real user gesture inside this origin, so
 *      voice notes / audio play reliably), dismisses the title card and starts
 *      the 3D Replay Tour.
 */

import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import {
  SHARE_MSG_ACK,
  SHARE_MSG_LOAD,
  SHARE_MSG_PING,
  SHARE_MSG_READY,
} from '../spatial/share_html.mjs';

export const GSRShareReceiver = {
  _initialized: false,
  _handledLoad: false,
  _autoTour: /** @type {'replay' | 'hotspot' | null} */ ('replay'),
  _boundOnMessage: null,

  /** Return true when this page was launched via `?share=1` inside an iframe. */
  isShareMode() {
    if (typeof window === 'undefined' || !window.location) return false;
    if (!window.parent || window.parent === window) return false;
    try {
      return new URLSearchParams(window.location.search).get('share') === '1';
    } catch (_e) {
      return false;
    }
  },

  /**
   * Initialise the share receiver if `?share=1` is present in the URL.
   * Safe to call unconditionally during app boot — no-op in normal mode.
   */
  init() {
    if (this._initialized || !this.isShareMode()) return;
    this._initialized = true;
    this._handledLoad = false;

    const overlay = document.getElementById('shareSplashOverlay');
    if (overlay) {
      overlay.hidden = false;
      overlay.classList.remove('is-hiding');
    }
    this._setLoadingState('Loading walk…');

    const playBtn = document.getElementById('shareSplashPlayBtn');
    const exploreBtn = document.getElementById('shareSplashExploreBtn');

    if (playBtn) {
      playBtn.addEventListener('click', () => {
        this._handlePlayClick();
      });
    }
    if (exploreBtn) {
      exploreBtn.addEventListener('click', () => {
        this._dismissOverlay();
      });
    }

    this._boundOnMessage = (ev) => this._onMessage(ev);
    window.addEventListener('message', this._boundOnMessage);

    this._postToParent({ type: SHARE_MSG_READY });
  },

  /** @param {object} msg */
  _postToParent(msg) {
    if (
      typeof window === 'undefined' ||
      !window.parent ||
      window.parent === window
    ) {
      return;
    }
    try {
      window.parent.postMessage(msg, '*');
    } catch (_e) {
      /* ignore cross-origin postMessage errors in headless envs */
    }
  },

  /** @param {MessageEvent} ev */
  _onMessage(ev) {
    if (
      typeof window !== 'undefined' &&
      window.parent &&
      window.parent !== window &&
      ev?.source &&
      ev.source !== window.parent
    ) {
      return;
    }
    const data = ev?.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === SHARE_MSG_PING) {
      if (!this._handledLoad) {
        this._postToParent({ type: SHARE_MSG_READY });
      }
      return;
    }
    if (data.type === SHARE_MSG_LOAD && data.payload && !this._handledLoad) {
      this._handledLoad = true;
      this._postToParent({ type: SHARE_MSG_ACK });
      this.loadSharedPayload(data.payload);
    }
  },

  /**
   * Import a shared payload and prepare the title card for playback.
   * Exposed as a method so unit tests can drive it directly without an iframe.
   *
   * @param {{
   *   zipBuffer: ArrayBuffer | Uint8Array<ArrayBuffer> | Blob,
   *   filename?: string,
   *   title?: string,
   *   subtitle?: string,
   *   trackCount?: number,
   *   hasMedia?: boolean,
   *   hasAudio?: boolean,
   *   autoTour?: 'replay' | 'hotspot' | null,
   * }} payload
   */
  async loadSharedPayload(payload) {
    const titleEl = document.getElementById('shareSplashTitle');
    const subEl = document.getElementById('shareSplashSubtitle');
    if (titleEl && payload.title) titleEl.textContent = payload.title;
    if (subEl) {
      subEl.textContent = payload.subtitle || '';
      subEl.hidden = !payload.subtitle;
    }

    this._autoTour =
      payload.autoTour === undefined ? 'replay' : payload.autoTour;
    this._setLoadingState('Importing walk…');

    const raw = payload.zipBuffer;
    const blob =
      raw instanceof Blob ? raw : new Blob([raw], { type: 'application/zip' });

    const ok = await Controllers.collectiveProject?.importProject?.(blob, {
      skipConfirm: true,
    });
    if (!ok) {
      this._setErrorState(
        'Could not open this Bio Mapping project. Try re-exporting it.',
      );
      return;
    }

    let canRun3D =
      AppState.viewMode === 'single' && this._autoTour === 'replay';
    if (canRun3D) {
      this._setLoadingState('Preparing 3D globe…');
      Controllers.events?.setSurface?.('globe');
      const globeReady = await GSRGlobe3DView.whenReady();
      if (!globeReady) canRun3D = false;
    }

    this._setReadyState(canRun3D, Boolean(payload.hasAudio));
  },

  /** @param {string} label */
  _setLoadingState(label) {
    const playBtn = /** @type {HTMLButtonElement|null} */ (
      document.getElementById('shareSplashPlayBtn')
    );
    const exploreBtn = document.getElementById('shareSplashExploreBtn');
    const errorEl = document.getElementById('shareSplashError');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (playBtn) {
      playBtn.disabled = true;
      playBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${label}`;
    }
    if (exploreBtn) exploreBtn.hidden = true;
  },

  /**
   * @param {boolean} canRun3D
   * @param {boolean} hasAudio
   */
  _setReadyState(canRun3D, hasAudio) {
    const playBtn = /** @type {HTMLButtonElement|null} */ (
      document.getElementById('shareSplashPlayBtn')
    );
    const exploreBtn = document.getElementById('shareSplashExploreBtn');
    const hintEl = document.getElementById('shareSplashHint');
    if (playBtn) {
      playBtn.disabled = false;
      playBtn.innerHTML = canRun3D
        ? '<i class="fa-solid fa-play" aria-hidden="true"></i> Play 3D Walk'
        : '<i class="fa-solid fa-map" aria-hidden="true"></i> Explore Map';
    }
    if (exploreBtn) {
      exploreBtn.hidden = !canRun3D;
    }
    if (hintEl) {
      hintEl.textContent =
        canRun3D && hasAudio
          ? 'Includes voice notes — turn your sound on.'
          : canRun3D
            ? 'Starts the 3D Replay Tour along the walk.'
            : '';
      hintEl.hidden = !hintEl.textContent;
    }
  },

  /** @param {string} message */
  _setErrorState(message) {
    const playBtn = /** @type {HTMLButtonElement|null} */ (
      document.getElementById('shareSplashPlayBtn')
    );
    const exploreBtn = document.getElementById('shareSplashExploreBtn');
    const errorEl = document.getElementById('shareSplashError');
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    }
    if (playBtn) {
      playBtn.disabled = true;
      playBtn.innerHTML =
        '<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Unable to load';
    }
    if (exploreBtn) {
      exploreBtn.textContent = 'Close';
      exploreBtn.hidden = false;
    }
  },

  async _handlePlayClick() {
    this._dismissOverlay();
    if (AppState.viewMode !== 'single' || this._autoTour !== 'replay') return;
    if (AppState.surfaceView !== 'globe') {
      Controllers.events?.setSurface?.('globe');
    }
    await GSRGlobe3DView.whenReady();
    GSRGlobe3DView.startReplayTour();
  },

  _dismissOverlay() {
    const overlay = document.getElementById('shareSplashOverlay');
    if (!overlay) return;
    overlay.classList.add('is-hiding');
    setTimeout(() => {
      overlay.hidden = true;
      overlay.classList.remove('is-hiding');
    }, 220);
  },
};

Controllers.shareReceiver = GSRShareReceiver;
