/**
 * GSRLayoutManager
 * Centralized manager for window sizing, ResizeObservers, and panel/browser fullscreen overlays.
 */

import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { GSRRenderer } from '../render/renderer.mjs';
import { GSRUI } from '../ui/ui.mjs';
import { AppState } from './app_state.mjs';
import { Controllers } from './controllers.mjs';
import { GSRFullscreen } from './fullscreen.mjs';

export const GSRLayoutManager = {
  // Active panel-fullscreen exit callbacks
  _activePanelExits: new Set(),
  // Currently active fullscreen panel descriptor: { panelId, panel, overlay, exit }
  _activeFullscreenPanel: null,
  _shortcutsBound: false,
  _canvasObserver: null,
  _mapObserver: null,
  _globeObserver: null,
  _regressionObserver: null,
  _statsObserver: null,
  // Timer for deferring display-mode teardown after a fullscreenchange exit
  // (see _handleFullscreenExit) — long enough for the page's visibility state
  // to settle, so a phone lock isn't mistaken for a deliberate exit.
  _fsTearDownTimer: null,

  // Last-applied container sizes, keyed by observer role. Used to skip
  // no-change resize notifications (a ResizeObserver that acts on unchanged
  // sizes synchronously is the classic source of the browser's benign
  // "ResizeObserver loop completed with undelivered notifications" diagnostic,
  // which GSRNotices would otherwise surface as red toasts — see notices.mjs).
  _lastSizes: {},
  // rAF token for coalescing bursts of resize notifications into one layout pass.
  _resizeRaf: null,

  // Fullscreen/visibility handling is delegated to GSRFullscreen
  // (src/core/fullscreen.mjs) — the shared wrapper both entry points load. It
  // adds the one behaviour the inline helpers never had: re-asserting
  // fullscreen when the page comes back visible after the OS dropped it (phone
  // lock / app switch). Every fullscreen read/write below goes through
  // GSRFullscreen, never document.requestFullscreen directly.

  /**
   * Initialize layout observers, keyboard shortcuts, and fullscreen managers.
   */
  init() {
    GSRFullscreen.init();
    this.setupResizeObservers();
    this.setupBrowserFullscreen();
    this.setupKeyboardShortcuts();
    this.setupPanelFullscreen('btnGsrFullscreen', 'gsrPanel');
    // #mapPanel hosts both render engines (Leaflet + Cesium). Cesium sizes its
    // canvas to the container box, so after the panel moves into / out of the
    // fullscreen overlay the globe must be told to re-measure.
    this.setupPanelFullscreen('btnMapFullscreen', 'mapPanel', (on) => {
      // In collective mode the surface switcher is replaced by a plain "Map"
      // title — there is no collective 3D globe view. Both swaps key off the
      // `.main-layout.collective-mode` ancestor, which the panel loses once it
      // is lifted into the fullscreen overlay, so reproduce them inline here.
      // On exit, clear the inline styles so the stylesheet resumes control.
      // Street view hides the same way, plus its own map controls (see the
      // #mapPanel.street-fullscreen rules in styles.css).
      const street = on && AppState.viewMode === 'street';
      const collective = (on && AppState.viewMode === 'collective') || street;
      document
        .getElementById('mapPanel')
        ?.classList.toggle('street-fullscreen', street);
      const switcher = document.getElementById('surfaceSwitcher');
      const mapTitle = document.getElementById('collectiveMapTitle');
      if (switcher) switcher.style.display = collective ? 'none' : '';
      if (mapTitle) mapTitle.style.display = collective ? 'flex' : 'none';

      if (GSRGlobe3DView.onResize) GSRGlobe3DView.onResize();
      // Fullscreen hides the GSR graph — stop the globe's reverse-hover scrub.
      if (GSRGlobe3DView.onPanelFullscreenChange)
        GSRGlobe3DView.onPanelFullscreenChange(on);
    });
    this.setupPanelFullscreen('btnEventsFullscreen', 'eventsPanel');
    this.setupPanelFullscreen('btnEnvFullscreen', 'environmentalPanel');
    // The street strip re-lays itself when its panel changes size (the
    // ResizeObserver in ui_street_view.mjs), rows growing to fill the screen.
    this.setupPanelFullscreen('btnStreetFullscreen', 'streetPanel');
  },

  /**
   * Set up ResizeObservers for dynamic container layout tracking.
   *
   * Every callback routes through _scheduleResize() rather than doing its work
   * inline: resize work is deferred to the next animation frame and skipped
   * when the size didn't actually change. Acting synchronously on an observed
   * element (Leaflet invalidateSize, p5 resizeCanvas) is what makes the
   * browser emit the benign "ResizeObserver loop completed with undelivered
   * notifications" diagnostic, which this app's window.onerror → GSRNotices
   * wiring would otherwise surface as a burst of red toasts.
   */
  setupResizeObservers() {
    const canvasContainer = document.getElementById('canvasContainer');
    if (canvasContainer) {
      this._canvasObserver = new ResizeObserver((entries) => {
        const e = entries[entries.length - 1];
        this._scheduleResize(
          'canvas',
          e.contentRect.width,
          e.contentRect.height,
        );
      });
      this._canvasObserver.observe(canvasContainer);
    }

    const mapElement = document.getElementById('map');
    if (mapElement) {
      this._mapObserver = new ResizeObserver((entries) => {
        const e = entries[entries.length - 1];
        this._scheduleResize('map', e.contentRect.width, e.contentRect.height);
      });
      this._mapObserver.observe(mapElement);
    }

    const globeElement = document.getElementById('globe3dContainer');
    if (globeElement) {
      this._globeObserver = new ResizeObserver((entries) => {
        const e = entries[entries.length - 1];
        this._scheduleResize('map', e.contentRect.width, e.contentRect.height);
      });
      this._globeObserver.observe(globeElement);
    }

    // Publish the stats row's height as --stats-row-h so the collective map
    // can be exactly "the column minus the stats row" (styles.css); the row's
    // height varies with width and wrapping, so CSS alone can't know it.
    const statsRow = /** @type {HTMLElement} */ (
      document.querySelector('.stats-row')
    );
    if (statsRow) {
      this._statsObserver = new ResizeObserver(() => {
        this._scheduleResize('stats', 0, statsRow.offsetHeight);
      });
      this._statsObserver.observe(statsRow);
    }

    const regressionContainer = document.querySelector(
      '.regression-chart-container',
    );
    if (regressionContainer) {
      this._regressionObserver = new ResizeObserver(() => {
        this._scheduleResize('regression');
      });
      this._regressionObserver.observe(regressionContainer);
    }
  },

  /**
   * Coalesce a ResizeObserver notification into a single rAF layout pass,
   * skipping no-change sizes. `role` is 'canvas' | 'map' | 'stats' | 'regression'.
   * @private
   */
  _scheduleResize(role, w, h) {
    // Skip when the size is unchanged (or unknown for the regression chart,
    // which has no dimension payload).
    if (role !== 'regression') {
      const last = this._lastSizes[role];
      if (last && last.w === w && last.h === h) return;
      this._lastSizes[role] = { w, h };
    }

    // Defer to the next frame so layout work runs outside the observer's
    // notification cycle (breaks the ResizeObserver loop diagnostic).
    if (!this._pendingResizes) this._pendingResizes = new Map();
    this._pendingResizes.set(role, { w, h });

    if (this._resizeRaf) return;
    const raf =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 0);
    this._resizeRaf = raf(() => {
      this._resizeRaf = null;
      const pending = this._pendingResizes;
      this._pendingResizes = new Map();
      if (!pending || pending.size === 0) return;
      for (const [r, dims] of pending.entries()) {
        if (r === 'canvas') this.resizeCanvas(dims.w, dims.h);
        else if (r === 'map') this.resizeMap(dims.w, dims.h);
        else if (r === 'stats')
          document.documentElement.style.setProperty(
            '--stats-row-h',
            `${dims.h}px`,
          );
        else if (r === 'regression') {
          GSRUI.drawRegressionScatterPlot();
        }
      }
    });
  },

  /**
   * Resize the p5.js canvas container.
   */
  resizeCanvas(w, h) {
    if (w > 0 && h > 0 && typeof resizeCanvas === 'function') {
      GSRRenderer.clearThemeCache();
      resizeCanvas(w, h);
      redraw();
    }
  },

  /**
   * Trigger Leaflet map container layout update and 3D globe re-measure.
   */
  resizeMap(w, h) {
    if (w > 0 && h > 0) {
      // Only re-measure Leaflet while it is on screen. The globe's observer
      // also lands here; a hidden (display:none) #map measures 0×0, and
      // invalidateSize() would pan the view by half its size — leaving the
      // track off-centre when 2D comes back.
      const map = AppState.mapManager?.map;
      if (map && map.getContainer?.().clientWidth > 0) {
        map.invalidateSize();
      }
      if (GSRGlobe3DView?.onResize) {
        GSRGlobe3DView.onResize();
      }
    }
  },

  /**
   * Whether the app is currently in edge-to-edge display mode.
   */
  get isDisplayMode() {
    return !!AppState.isDisplayMode;
  },

  /**
   * Enter borderless display mode on the currently active fullscreen panel.
   */
  enterDisplayMode() {
    const active = this._activeFullscreenPanel;
    if (!active?.overlay) return;

    AppState.isDisplayMode = true;
    active.overlay.classList.add('display-mode');

    // Always (re)assert the request — even when already fullscreen — so
    // GSRFullscreen's sticky target tracks this overlay for lock/unlock.
    GSRFullscreen.request(active.overlay);

    this._triggerPanelResize(active.panelId, active.overlay);
  },

  /**
   * Exit display mode and restore headers/chrome on the fullscreen panel.
   */
  exitDisplayMode() {
    const active = this._activeFullscreenPanel;
    AppState.isDisplayMode = false;
    // Stop re-asserting this overlay on lock/unlock; the browser fullscreen
    // element itself is left as-is (matches the previous behaviour).
    GSRFullscreen.clearTarget();

    if (active?.overlay) {
      active.overlay.classList.remove('display-mode');
      this._triggerPanelResize(active.panelId, active.overlay);
    }
  },

  /**
   * Toggle borderless display mode on the active fullscreen panel.
   */
  toggleDisplayMode() {
    if (this.isDisplayMode) {
      this.exitDisplayMode();
    } else {
      this.enterDisplayMode();
    }
  },

  /** @private Whether the Live view tab is the one on screen. */
  _isLiveView() {
    return (
      AppState.viewMode === 'live' ||
      !!(
        typeof document !== 'undefined' &&
        document.querySelector('.app-container.live-mode')
      )
    );
  },

  /** @private Whether Live display mode is currently on. */
  _liveDisplayModeActive() {
    const app = document.querySelector('.app-container');
    return !!app?.classList.contains('live-display-mode');
  },

  /**
   * Live view's equivalent of enter/exitDisplayMode: no fullscreen-panel
   * overlay exists for it (the sidebar and every non-live section are
   * already hidden by .main-layout.live-mode), so this just hides the app
   * header via a class on .app-container and goes browser-fullscreen.
   */
  toggleLiveDisplayMode() {
    if (this._liveDisplayModeActive()) this.exitLiveDisplayMode();
    else this.enterLiveDisplayMode();
  },

  /** @private Sync the top-bar #btnFullscreen icon and active class. */
  _syncFullscreenBtn(fs) {
    const btn = document.getElementById('btnFullscreen');
    if (!btn) return;
    const ic = btn.querySelector('i');
    if (ic) ic.className = fs ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
    btn.classList.toggle('is-fullscreen', fs);
  },

  enterLiveDisplayMode() {
    const app = document.querySelector('.app-container');
    if (!app) return;
    app.classList.add('live-display-mode');
    AppState.isDisplayMode = true;
    this._syncFullscreenBtn(true);
    // Always (re)assert — sets GSRFullscreen's sticky target so a lock/unlock
    // re-enters fullscreen instead of silently dropping the user out.
    GSRFullscreen.request(app);
    if (Controllers.liveView?.onDisplayModeChange) {
      Controllers.liveView.onDisplayModeChange(true);
    }
  },

  exitLiveDisplayMode() {
    const app = document.querySelector('.app-container');
    if (app) app.classList.remove('live-display-mode');
    AppState.isDisplayMode = false;
    this._syncFullscreenBtn(false);
    GSRFullscreen.exit();
    if (Controllers.liveView?.onDisplayModeChange) {
      Controllers.liveView.onDisplayModeChange(false);
    }
  },

  /**
   * Trigger immediate resize for map or GSR canvas in fullscreen overlay.
   * @private
   */
  _triggerPanelResize(panelId, overlay) {
    const w =
      overlay?.clientWidth ||
      window.innerWidth ||
      document.documentElement.clientWidth;
    const h =
      overlay?.clientHeight ||
      window.innerHeight ||
      document.documentElement.clientHeight;

    if (panelId === 'mapPanel') {
      this.resizeMap(w, h);
    } else if (panelId === 'gsrPanel') {
      this.resizeCanvas(w, h);
    }
  },

  /**
   * Centralized keyboard shortcut management for layout and display modes.
   */
  setupKeyboardShortcuts() {
    if (this._shortcutsBound) return;
    this._shortcutsBound = true;

    document.addEventListener('keydown', (e) => {
      const target = /** @type {HTMLElement|null} */ (e.target);
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      )
        return;

      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        if (this._isLiveView()) {
          // Live view has no fullscreen panel to toggle — go straight to
          // edge-to-edge display mode on the whole app (header hidden,
          // browser fullscreen).
          this.toggleLiveDisplayMode();
        } else if (this._activeFullscreenPanel) {
          this.toggleDisplayMode();
        } else {
          const btn = document.getElementById('btnFullscreen');
          if (btn) btn.click();
        }
      } else if (e.key === 'Escape') {
        if (this._liveDisplayModeActive()) {
          e.preventDefault();
          this.exitLiveDisplayMode();
        } else if (this.isDisplayMode) {
          e.preventDefault();
          this.exitDisplayMode();
        } else if (this._activeFullscreenPanel) {
          e.preventDefault();
          this._activeFullscreenPanel.exit();
        }
      }
    });
  },

  /**
   * Bind browser fullscreen button triggers.
   */
  setupBrowserFullscreen() {
    const btn = document.getElementById('btnFullscreen');
    const el = document.querySelector('.app-container');
    if (!btn || !el) return;

    btn.addEventListener('click', () => {
      if (this._isLiveView()) {
        this.toggleLiveDisplayMode();
        return;
      }
      if (GSRFullscreen.active) {
        GSRFullscreen.exit();
      } else {
        // Exit any individual panel fullscreen states first
        this.exitAllPanelFullscreen();
        GSRFullscreen.request(el);
      }
    });

    GSRFullscreen.onChange((active) => {
      this._syncFullscreenBtn(active);
      AppState.isBrowserFullscreen = active;
      if (!active) this._handleFullscreenExit(el);
      // #liveMap is under no ResizeObserver — re-measure it now that the
      // viewport has actually changed size (the request()/exit() call that
      // started this is async; the size only settles here).
      if (this._isLiveView() && Controllers.liveView?.onDisplayModeChange) {
        Controllers.liveView.onDisplayModeChange(active);
      }
    });
  },

  /**
   * The browser dropped fullscreen on its own. Distinguish a deliberate exit
   * (Esc / F11 / Android back — the page stays visible) from an OS takeover
   * (phone lock / app switch — the page goes hidden). Only the former tears
   * down display-mode chrome; on a lock, GSRFullscreen's sticky re-assert
   * restores fullscreen when the page comes back and the chrome must still be
   * in place for that to look right.
   *
   * The decision is deferred by a short timeout so the page's visibility
   * state has settled — on a lock, fullscreenchange and
   * visibilitychange→hidden can arrive in either order.
   * @private
   */
  _handleFullscreenExit(el) {
    if (!this._liveDisplayModeActive() && !this.isDisplayMode) return;
    clearTimeout(this._fsTearDownTimer);
    this._fsTearDownTimer = setTimeout(() => {
      // Fullscreen was re-asserted (e.g. GSRFullscreen's sticky restore) or the
      // page is hidden (phone lock) — leave the chrome in place either way.
      if (GSRFullscreen.active || document.visibilityState !== 'visible')
        return;

      if (this._liveDisplayModeActive()) {
        el.classList.remove('live-display-mode');
        AppState.isDisplayMode = false;
        GSRFullscreen.clearTarget();
      } else if (this.isDisplayMode) {
        this.exitDisplayMode(); // also clears the sticky target
      }
    }, 120);
  },

  /**
   * Bind specific section panel fullscreen modes.
   */
  setupPanelFullscreen(btnId, panelId, onStateChange) {
    const btn = document.getElementById(btnId);
    const panel = document.getElementById(panelId);
    if (!btn || !panel) return;

    let overlay = null;
    let marker = null;
    let isFs = false;

    const getOverlayParent = () => {
      const fsEl = document.querySelector('.app-container');
      return GSRFullscreen.active && fsEl ? fsEl : document.body;
    };

    const enter = () => {
      isFs = true;
      btn.classList.add('is-fullscreen');
      const icon = btn.querySelector('i');
      if (icon) icon.classList.replace('fa-expand', 'fa-compress');

      if (panel.classList.contains('collapsed')) {
        panel.classList.remove('collapsed');
      }

      // Create a zero-space DOM comment marker to remember the original sibling position
      marker = document.createComment(`panel-fs-${panelId}`);
      panel.parentNode.insertBefore(marker, panel);

      overlay = document.createElement('div');
      overlay.className = 'panel-fullscreen-overlay';
      overlay.appendChild(panel);
      getOverlayParent().appendChild(overlay);

      this._activeFullscreenPanel = { panelId, panel, overlay, exit };
      this._activePanelExits.add(exit);
      if (onStateChange) onStateChange(true);
    };

    const exit = () => {
      if (!isFs) return;

      if (this.isDisplayMode) {
        this.exitDisplayMode();
      }

      isFs = false;
      btn.classList.remove('is-fullscreen');
      const icon = btn.querySelector('i');
      if (icon) icon.classList.replace('fa-compress', 'fa-expand');

      if (marker?.parentNode) {
        marker.parentNode.insertBefore(panel, marker);
        marker.remove();
        marker = null;
      }

      if (overlay?.parentNode) {
        overlay.remove();
        overlay = null;
      }

      if (
        this._activeFullscreenPanel &&
        this._activeFullscreenPanel.exit === exit
      ) {
        this._activeFullscreenPanel = null;
      }

      this._activePanelExits.delete(exit);
      if (onStateChange) onStateChange(false);
    };

    btn.addEventListener('click', () => {
      if (isFs) exit();
      else enter();
    });
  },

  /**
   * Helper to close all panel-level fullscreens before browser fullscreen transition.
   */
  exitAllPanelFullscreen() {
    this._activePanelExits.forEach((exitFn) => {
      exitFn();
    });
  },
};

Controllers.layoutManager = GSRLayoutManager;
