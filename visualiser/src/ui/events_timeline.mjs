// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — scrub-dot relay to the map, timeline zoom/reset buttons, curve
 * show/hide toggles, unsaved-work unload guard. Merged into GSREvents by
 * events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';

export const TimelineEvents = {
  /**
   * Scrub-dot relay to the map, timeline zoom/reset buttons, curve show/hide toggles, unsaved-work unload guard.
   */
  _bindTimelineControls() {
    // ── Shared scrub channel: relay to the 2D map ────────────────────────────
    // The GSR graph (handleScrubber, render/renderer_interaction.mjs) and the 3D globe
    // (globe3d_view.mjs) both emit 'scrub' with {lat, lon, index, source} or
    // {clear:true}. This is the single place the Leaflet scrub dot is driven.
    // panTo stays on for graph/globe sources so the 2D map keeps its
    // pan-only-when-off-screen behaviour; a 'map'-sourced scrub never pans.
    AppState.on('scrub', (p) => {
      const mm = AppState.mapManager;
      if (!mm) return;
      if (!p || p.clear || isNaN(p.lat) || isNaN(p.lon)) {
        mm.setScrubPosition(NaN, NaN);
      } else {
        mm.setScrubPosition(p.lat, p.lon, p.source !== 'map');
      }
    });

    // ── Canvas Control Buttons ────────────────────────────────────────────────
    document
      .getElementById('btnZoomIn')
      .addEventListener('click', () => Controllers.ui?.zoomCanvas(1.5));
    document
      .getElementById('btnZoomOut')
      .addEventListener('click', () => Controllers.ui?.zoomCanvas(0.67));
    document
      .getElementById('btnResetView')
      .addEventListener('click', () => Controllers.ui?.resetView());

    // ── Curve Toggle Buttons ──────────────────────────────────────────────────
    const bindToggle = (btnId, prop) => {
      const btn = document.getElementById(btnId);
      btn.addEventListener('click', () => {
        AppState[prop] = btn.classList.toggle('active');
        redraw();
      });
    };
    bindToggle('btnToggleRaw', 'showRaw');
    bindToggle('btnToggleFiltered', 'showFiltered');
    bindToggle('btnToggleTonic', 'showTonic');
    bindToggle('btnTogglePhasic', 'showPhasic');
    bindToggle('btnTogglePeaks', 'showPeaks');
    bindToggle('btnToggleHotspots', 'showHotspots');

    // ── Page Unload & Keyboard Listener ──────────────────────────────────────
    window.addEventListener('beforeunload', (e) => {
      const hasDirty = AppState.collectiveManager?.tracks
        ? AppState.collectiveManager.tracks.some(
            (t) => t.hasUnsavedLabels || t.hasUnsavedMedia,
          )
        : false;
      if (hasDirty || Controllers.street?.hasUnsavedStreets()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  },
};
