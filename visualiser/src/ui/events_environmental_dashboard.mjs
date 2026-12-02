// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — Environmental Analysis dashboard tab controls. Merged into
 * GSREvents by events.mjs.
 */
import { Controllers } from '../core/controllers.mjs';

export const EnvironmentalDashboardEvents = {
  /**
   * Environmental dashboard tab switcher, scope switcher, and metric selects.
   */
  _bindEnvironmentalDashboardControls() {
    // Dashboard Tab Switcher
    const bindEnvTab = (btnId, panelId) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.addEventListener('click', () => {
        // The tab button and its page share the active class; only the
        // active page shows (styles.css).
        for (const b of document.querySelectorAll('#envTabSwitcher .view-tab'))
          b.classList.toggle('active', b === btn);
        for (const p of document.querySelectorAll('.env-tab-content'))
          p.classList.toggle('active', p.id === panelId);

        // If user switches to Junction Turns tab and tracks are missing OSM geoms,
        // attempt a background ensureOsmGeoms (reuses cache or fetches)
        if (btnId === 'btnEnvTabJunctions' && Controllers.ui?.ensureOsmGeoms) {
          const allActive = Controllers.ui.getActiveViewTracks
            ? Controllers.ui.getActiveViewTracks()
            : [];
          const missing = allActive.some(
            (t) => t.analyzer?.isEnriched && !t.analyzer?.osmGeoms?.ways,
          );
          if (missing) {
            Controllers.ui
              .ensureOsmGeoms()
              .then(() => Controllers.ui?.updateEnvironmentalDashboard?.())
              .catch((e) => console.warn('ensureOsmGeoms failed:', e));
          }
        }

        Controllers.ui?.updateEnvironmentalDashboard();
      });
    };
    bindEnvTab('btnEnvTabCorrelation', 'envTabCorrelation');
    bindEnvTab('btnEnvTabScatter', 'envTabScatter');
    bindEnvTab('btnEnvTabRoads', 'envTabRoads');
    bindEnvTab('btnEnvTabJunctions', 'envTabJunctions');

    // Delegate click on dynamically added .btn-fetch-junction-geoms
    const envTabJunctions = document.getElementById('envTabJunctions');
    if (envTabJunctions) {
      envTabJunctions.addEventListener('click', (e) => {
        const fetchBtn = /** @type {HTMLButtonElement|null} */ (
          /** @type {HTMLElement} */ (e.target).closest(
            '.btn-fetch-junction-geoms',
          )
        );
        if (fetchBtn && Controllers.ui?.ensureOsmGeoms) {
          fetchBtn.disabled = true;
          fetchBtn.innerHTML =
            '<i class="fa-solid fa-spinner fa-spin"></i> Retrieving Road Geometries…';
          Controllers.ui
            .ensureOsmGeoms()
            .then(() => {
              Controllers.ui?.updateEnvironmentalDashboard();
            })
            .catch((err) => {
              console.warn('ensureOsmGeoms failed:', err);
              Controllers.ui?.updateEnvironmentalDashboard();
            });
        }
      });
    }

    document
      .getElementById('scatterEnvMetric')
      ?.addEventListener('change', () =>
        Controllers.ui?.updateEnvironmentalDashboard(),
      );
    document
      .getElementById('scatterBioMetric')
      ?.addEventListener('change', () =>
        Controllers.ui?.updateEnvironmentalDashboard(),
      );
  },
};
