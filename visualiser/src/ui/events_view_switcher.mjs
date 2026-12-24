// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — the Single / Collective / Street / Live view switcher and the
 * mobile sidebar toggle. Merged into GSREvents by events.mjs.
 *
 * What each view shows and hides is in styles.css, keyed on the view's class
 * on .main-layout (collective-mode, street-mode, live-mode) and, for the map
 * panel's own header, on #mapPanel's data-view (the panel takes it along when
 * it goes full screen, out of .main-layout). The code here only says which
 * view is on screen and does the work each view needs on the way in or out.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRLayoutManager } from '../core/layout_manager.mjs';
import { GSRLiveView } from '../live/live_view.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { GSRRenderer } from '../render/renderer.mjs';
import { GSRStorage } from './storage.mjs';
import { GSRStreetView } from './ui_street_view.mjs';

export const ViewSwitcherEvents = {
  /**
   * Bind the four view tabs and set up GSREvents.showView(view), the one way
   * to change view ('single' | 'collective' | 'street' | 'live').
   */
  bindViewSwitcher() {
    const events = this;
    const tabs = {
      single: document.getElementById('btnSingleView'),
      collective: document.getElementById('btnCollectiveView'),
      street: document.getElementById('btnStreetView'),
      live: document.getElementById('btnLiveView'),
    };
    const layout = document.querySelector('.main-layout');
    const appContainer = document.querySelector('.app-container');
    const mapPanel = document.getElementById('mapPanel');
    const globeTab = /** @type {HTMLButtonElement|null} */ (
      document.getElementById('btnGlobeSurface')
    );
    const livePanel = document.getElementById('livePanel');
    const sidebarToggle = document.getElementById('btnSidebarToggle');

    /** The highlighted tab and the classes the stylesheet works from. */
    const markView = (view) => {
      for (const [v, tab] of Object.entries(tabs))
        tab?.classList.toggle('active', v === view);
      layout.classList.toggle('collective-mode', view === 'collective');
      layout.classList.toggle('street-mode', view === 'street');
      layout.classList.toggle('live-mode', view === 'live');
      appContainer?.classList.toggle('live-mode', view === 'live');
      if (mapPanel) mapPanel.dataset.view = view;
      if (globeTab) {
        // The globe shows one walk at a time (setSurface refuses it elsewhere).
        globeTab.disabled = view !== 'single';
        globeTab.title = globeTab.disabled
          ? '3D shows one walk at a time: open Single view to use it'
          : '';
      }
    };

    /**
     * The map panel changes size with the view. Coming back from Live the map
     * was hidden, maybe across a window resize: keep its centre. Between the
     * other views the panel only grows or shrinks in place: keep its top-left
     * corner where it was (no pan).
     */
    const remeasureMap = (from) =>
      AppState.mapManager?.map?.invalidateSize({
        pan: from === 'live',
        debounceMoveend: true,
      });

    /** The graph is hidden: stop redrawing it, and drop any scrub marker. */
    const stopGraph = () => {
      noLoop();
      Controllers.ui?.cancelPeaksTableSoon?.();
      AppState.mouseOverCanvas = false;
      AppState.hoveredIndex = -1;
      AppState.scrubSource = null;
      AppState.emit('scrub', { clear: true });
    };

    // Leaving a view. Street's map layers go even if it fails to leave, so
    // the next view always opens normally.
    const leave = {
      collective() {
        Controllers.ui?.cancelCollectiveMapUpdate?.();
      },
      street() {
        try {
          GSRStreetView.leave();
        } catch (err) {
          console.warn('Street view: leaving failed', err);
        }
      },
      live() {
        // The mobile hamburger comes back: there are controls to reach again.
        if (sidebarToggle) sidebarToggle.hidden = false;
        // Drop the edge-to-edge display mode (F) if it was left on.
        if (GSRLayoutManager._liveDisplayModeActive())
          GSRLayoutManager.exitLiveDisplayMode();
        // Pause the redraw loop, but keep a Bluetooth link alive in the
        // background: coming back resumes it.
        if (GSRLiveView._mounted) GSRLiveView.deactivate(true);
      },
    };

    // Entering a view, after markView(). `from` is the view being left.
    const enter = {
      single(from) {
        AppState.mapManager?.clearCollectiveLayers();
        remeasureMap(from);
        if (from !== 'live') {
          AppState.mapManager?.frameWalkIfCutOff?.(AppState.activeTrack);
        }
        // The sliders may still show Collective's Places settings: show the
        // open walk's own again.
        const track = AppState.activeTrack;
        if (track && Controllers.trackManager) {
          Controllers.trackManager.loadActiveTrackParams(track);
          Controllers.trackManager.loadActiveGpsParams(track);
          events.initializeLabels();
        }
        Controllers.trackManager?.renderTrackList(); // show the open walk
        if (AppState.analyzer?.raw.length) {
          Controllers.ui?.runAnalysis();
        } else {
          noLoop();
          GSRRenderer.drawPlaceholder();
          AppState.mapManager?.clearMap();
        }
        // The OSM button and the dashboard follow the open walk again.
        Controllers.ui?.refreshOsmControls();
        Controllers.ui?.updateEnvironmentalDashboard();
      },

      collective(from) {
        events.setSurface('map'); // Collective view has no 3D globe
        Controllers.trackManager?.renderTrackList(); // no selected walk here
        // The Places sliders now show Collective view's own settings.
        GSRStorage.showCollectivePlaces();
        events.initializeLabels();
        stopGraph();
        remeasureMap(from);
        // Draw now, not after updateCollectiveMap()'s slider-drag wait.
        const ui = Controllers.ui;
        if (ui) {
          ui.cancelCollectiveMapUpdate();
          ui._updateCollectiveMapNow();
          ui.refreshOsmControls();
          ui.updateEnvironmentalDashboard();
        }
      },

      street(from) {
        events.setSurface('map'); // Street view draws on the 2D map only
        Controllers.trackManager?.renderTrackList(); // no selected walk here
        stopGraph();
        remeasureMap(from);
        Controllers.ui?.cancelCollectiveMapUpdate();
        GSRStreetView.enter();
      },

      live() {
        // Live hides the sidebar, so close the mobile drawer and hide its
        // hamburger: there is nothing behind it to open.
        layout.classList.remove('sidebar-open');
        if (sidebarToggle) {
          sidebarToggle.hidden = true;
          sidebarToggle.setAttribute('aria-expanded', 'false');
        }
        // Build the live UI into #livePanel on first open (later opens reuse
        // it; its Bluetooth / location code waits until the person acts),
        // then activate() every time: resume the redraw loop if a session is
        // live and re-measure its map, which may have been sized while
        // hidden. Mount after markView() has shown the panel, so the first
        // measurement is right.
        if (livePanel) {
          GSRLiveView.mount(livePanel);
          GSRLiveView.activate();
        }
        // Nothing on the main canvas to draw while Live owns the area.
        noLoop();
        // A 3D tour can't be seen from here, and the replay's clock would
        // carry on through the walk, redrawing the hidden graph every frame.
        GSRGlobe3DView.manager?.stopTour?.();
      },
    };

    const showView = (view) => {
      const from = AppState.viewMode;
      if (view === from || !enter[view]) return;
      // A panel left full screen would cover the new view (Street's strip
      // opens a walk in Single view, for one).
      GSRLayoutManager.exitAllPanelFullscreen();
      // Set first: the view being left reads it (Street's leave() puts the
      // OSM buildings back only for a view that shows them).
      AppState.viewMode = view;
      if (from !== 'live') {
        AppState.mapManager?.noteViewLeft?.(from, AppState.activeTrack);
      }
      leave[from]?.();
      markView(view);
      // The map opens if this view's walks have GPS and shuts if none do (a
      // map shut by hand stays shut), before the view draws on it.
      if (view !== 'live') Controllers.ui?.syncMapPanelForSpatialData();
      enter[view](from);
      Controllers.mediaUi?.sync();
    };
    this.showView = showView;

    for (const [view, tab] of Object.entries(tabs))
      tab?.addEventListener('click', () => showView(view));
    markView(AppState.viewMode);

    // Phones and tablets open on Live instead of Single Track (the same
    // width + pointer check Live uses for its map-first default). The tab row
    // stays visible either way, so a misdetected device is one tap from
    // Single Track. Desktop is unaffected.
    if (tabs.live && GSRLiveView.isCompactLayout()) showView('live');
  },
  /**
   * Mobile sidebar drawer. On phones (≤768px, see styles.css) the control
   * sidebar is an off-canvas drawer instead of a full-height column that
   * shoves the map / Live view off the bottom of the page. This wires the
   * hamburger (#btnSidebarToggle) and the scrim (#sidebarBackdrop) to the
   * `.sidebar-open` class on `.main-layout`. The CSS is a no-op on desktop,
   * so these listeners are harmless there.
   */
  bindMobileSidebar() {
    const btn = document.getElementById('btnSidebarToggle');
    const layout = document.querySelector('.main-layout');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (!btn || !layout) return;

    const setOpen = (open) => {
      layout.classList.toggle('sidebar-open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };

    btn.addEventListener('click', () => {
      setOpen(!layout.classList.contains('sidebar-open'));
    });
    if (backdrop) backdrop.addEventListener('click', () => setOpen(false));

    // Esc closes the drawer, matching the app's other overlays.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && layout.classList.contains('sidebar-open')) {
        setOpen(false);
      }
    });
  },
};
