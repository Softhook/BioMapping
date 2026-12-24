// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — GPS filter sliders and graph background-band overlay toggles.
 * Merged into GSREvents by events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import {
  GPS_SLIDER_DEFS,
  GRAPH_BAND_TOGGLE_DEFS,
} from './events_slider_defs.mjs';
import { GSRStorage } from './storage.mjs';

export const GpsEvents = {
  /**
   * GPS filter sliders, the Arousal Places slider, road-snap radius/toggle, graph background-band overlay toggles, and the Response delay (map-only re-render).
   */
  _bindGpsControls() {
    // ── GPS slider bindings ──────────────────────────────────────────────────
    GPS_SLIDER_DEFS.filter((d) => d.bindGps).forEach((d) => {
      this.bindGpsSlider(d.id, d.labelId, d.fmt);
    });

    // ── Smoothing sliders → re-enrich on release ────────────────────────────
    // OSM enrichment reads the smoothed path, which these settings shape, so
    // re-run it (from the already-loaded OSM data) when the slider is let go.
    GPS_SLIDER_DEFS.filter((d) => d.reenrich).forEach((d) => {
      document.getElementById(d.id)?.addEventListener('change', () => {
        if (Controllers.ui?.hasOsmData?.()) Controllers.ui.enrichTrack(false);
      });
    });

    // ── Arousal Places slider binding ───────────────────────────────────────
    // Scoped refresh (Arousal Places layer only), not a full rerenderMap().
    GSRStorage.PLACE_KEYS.forEach((id) => {
      const d = this._sliderDef(id);
      if (d) this.bindArousalPlacesSlider(d.id, d.labelId, d.fmt);
    });

    const applySnapChange = () => {
      if (Controllers.ui?.hasOsmData?.()) {
        Controllers.ui?.enrichTrack(false);
      } else {
        Controllers.ui?.rerenderMap();
      }
    };

    // ── Snap radius slider ───────────────────────────────────────────────────
    // Re-evaluates road snapping locally from cached OSM data when released.
    {
      const slider = /** @type {HTMLInputElement} */ (
        document.getElementById('gpsSnapRadius')
      );
      const label = document.getElementById('valGpsSnapRadius');
      if (slider && label) {
        const fmt = this._sliderDef('gpsSnapRadius').fmt;
        slider.addEventListener('input', () => {
          label.innerText = fmt(parseFloat(slider.value));
          this.updateFilterDim(slider);
        });
        slider.addEventListener('change', applySnapChange);
      }
    }

    // ── Road snap toggle ─────────────────────────────────────────────────────
    // Toggling re-runs enrichment (which includes snapping) if OSM data is
    // already loaded; otherwise just saves the preference for next enrichment.
    {
      const snapToggle = document.getElementById('gpsSnapToRoads');
      if (snapToggle) {
        snapToggle.addEventListener('change', () => {
          this.updateSnapRadiusVisibility();
          applySnapChange();
        });
      }
    }

    // ── Graph background-band overlay toggles (OSM context, NDVI, EM Fog) ───
    for (const { id, stateKey } of GRAPH_BAND_TOGGLE_DEFS) {
      const toggle = /** @type {HTMLInputElement} */ (
        document.getElementById(id)
      );
      if (!toggle) continue;
      toggle.addEventListener('change', () => {
        AppState[stateKey] = toggle.checked;
        if (typeof redraw === 'function') redraw();
      });
    }

    // Response delay — one value for the whole project (AppState). The map
    // follows the drag; the environmental dashboard (junction permutation
    // tests take seconds on a large collective) only recomputes on release.
    {
      const fmt = this._sliderDef('responseDelay').fmt;
      this.bindRangeSlider(
        'responseDelay',
        'valResponseDelay',
        (s) => {
          AppState.setResponseDelay(parseFloat(s.value));
          return fmt(AppState.responseDelay);
        },
        () => {},
        () => {
          Controllers.ui?.rerenderMap();
          if (typeof redraw === 'function') redraw();
        },
      );
      document
        .getElementById('responseDelay')
        ?.addEventListener('change', () => {
          Controllers.ui?.flushCollectiveMapUpdate?.();
          Controllers.ui?.updateEnvironmentalDashboard?.();
        });
    }
  },
};
