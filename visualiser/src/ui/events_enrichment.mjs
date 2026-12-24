// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — OSM enrichment controls. Merged into GSREvents by events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { SafeStorage } from '../core/safe_storage.mjs';
import { NDVISampler } from '../osm/ndvi_sampler.mjs';
import { OsmCache } from '../osm/osm_cache.mjs';

export const EnrichmentEvents = {
  /**
   * OSM enrichment retrieve/clear-cache, the shared OSM overlay toggle, and NDVI layer/sample/Copernicus config controls.
   */
  _bindEnrichmentControls() {
    // ── OSM Enrichment Control Bindings ─────────────────────────────────────
    document
      .getElementById('btnEnrichTrack')
      .addEventListener('click', () => Controllers.ui?.enrichTrack(true));

    document
      .getElementById('btnClearOsmCache')
      .addEventListener('click', async () => {
        const proceed = await GSRNotices.dialog({
          title: 'Clear OSM Cache',
          message:
            'Clear locally cached OpenStreetMap data? Future enrichment will re-fetch from the Overpass API.',
          buttons: [{ label: 'Clear', value: 'clear', style: 'danger' }],
          dismissLabel: 'Cancel',
          tone: 'warn',
        });
        if (proceed !== 'clear') return;
        try {
          await OsmCache.clear();
          NDVISampler.clearCache();
          GSRNotices.dialog({
            title: 'OSM and satellite tile cache cleared',
            tone: 'info',
            dismissLabel: null,
            buttons: [{ label: 'OK', value: true, style: 'primary' }],
          });
        } catch (err) {
          console.error('OsmCache.clear failed:', err);
          GSRNotices.report(`Could not clear the OSM cache: ${err.message}`);
        }
      });

    // The OSM overlay (2D vector shapes / 3D extruded buildings) is one shared
    // toggle. The click only flips the intent — GSRUI.setOsmOverlay records it,
    // fetches the geometry on demand the first time (shared OsmCache), and
    // GSRUI.syncOsmOverlay renders it on whichever surface is mounted.
    const btnToggleOsmShapes = document.getElementById('btnToggleOsmShapes');
    btnToggleOsmShapes.addEventListener('click', () => {
      Controllers.ui?.setOsmOverlay(!Controllers.ui?._osmOverlayOn);
    });

    const btnToggleNdviLayer = document.getElementById('btnToggleNdviLayer');
    if (btnToggleNdviLayer) {
      btnToggleNdviLayer.addEventListener('click', () => {
        btnToggleNdviLayer.classList.toggle('active');
        const active = btnToggleNdviLayer.classList.contains('active');
        if (AppState.mapManager) {
          AppState.mapManager.toggleNdviLayer(active);
        }
      });
    }

    const btnSampleNdvi = document.getElementById('btnSampleNdvi');
    if (btnSampleNdvi) {
      btnSampleNdvi.addEventListener('click', () =>
        Controllers.ui?.sampleNdviTrack(),
      );
    }

    const copernicusInstanceInput = /** @type {HTMLInputElement} */ (
      document.getElementById('copernicusInstanceId')
    );
    const copernicusRawLayerInput = /** @type {HTMLInputElement} */ (
      document.getElementById('copernicusRawLayerId')
    );
    const copernicusTimeInput = /** @type {HTMLInputElement} */ (
      document.getElementById('copernicusTimeRange')
    );
    const syncCopernicusBadge = () => {
      const defaultBadge = document.getElementById('copernicusDefaultBadge');
      const hasId = NDVISampler.hasCopernicusConfig();
      if (defaultBadge)
        defaultBadge.style.display = hasId ? 'none' : 'inline-block';
    };

    const bindCopernicusInput = (el, initial, storageKey, after) => {
      if (!el) return;
      if (initial) el.value = initial;
      el.addEventListener('change', () => {
        SafeStorage.set(storageKey, el.value.trim());
        if (after) after();
        if (AppState.mapManager?.ndviTileLayer) {
          AppState.mapManager.showNdviLayer();
        }
      });
    };

    bindCopernicusInput(
      copernicusInstanceInput,
      NDVISampler.getInstanceId(),
      'copernicus_instance_id',
      syncCopernicusBadge,
    );
    // The map overlay renders this same raw layer directly (see
    // manager/osm.mjs: showNdviLayer) — re-render it if visible.
    bindCopernicusInput(
      copernicusRawLayerInput,
      NDVISampler.getRawLayerId(),
      'copernicus_raw_layer_id',
    );
    bindCopernicusInput(
      copernicusTimeInput,
      NDVISampler.getTimeRange(),
      'copernicus_time_range',
    );

    const btnClearCreds = document.getElementById('btnClearCopernicusCreds');
    if (btnClearCreds) {
      btnClearCreds.addEventListener('click', () => {
        NDVISampler.clearCredentials();
        if (copernicusInstanceInput) copernicusInstanceInput.value = '';
        if (copernicusRawLayerInput)
          copernicusRawLayerInput.value = NDVISampler.DEFAULT_RAW_LAYER_ID;
        if (copernicusTimeInput)
          copernicusTimeInput.value = NDVISampler.DEFAULT_TIME_RANGE;
        syncCopernicusBadge();
        if (AppState.mapManager?.ndviTileLayer) {
          AppState.mapManager.showNdviLayer();
        }
      });
    }

    syncCopernicusBadge();
  },
};
