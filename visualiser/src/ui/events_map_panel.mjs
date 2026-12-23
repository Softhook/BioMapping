// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — the map panel's zoom / RF-fluid / shared 2D-3D toggles,
 * colouring-metric selector, contour inputs, panel collapse buttons, and table
 * column sorting. Merged into GSREvents by events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { JunctionDebug } from '../map/junction_debug.mjs';
import { CONTOUR_SLIDER_DEFS } from './events_slider_defs.mjs';

export const MapPanelEvents = {
  /**
   * View/surface switchers, contour inputs, the map panel's zoom/RF-fluid/shared 2D-3D toggles and coloring-metric selector, panel collapse buttons, and table column sorting.
   */
  _bindMapPanelControls() {
    // ── View Switcher ────────────────────────────────────────────────────────
    this.bindViewSwitcher();
    this.bindSurfaceSwitcher();
    this.bindMobileSidebar();

    // ── Contour Settings ─────────────────────────────────────────────────────
    this.bindContourInputs();

    // ── Map Panel Controls ───────────────────────────────────────────────────
    // One header, two engines: when the 3D globe is the mounted surface the
    // shared controls dispatch to it instead of / as well as the Leaflet map
    // (see GSRGlobe3DView.applyToggle / applyRfMode / zoom).
    const onGlobe = () => AppState.surfaceView === 'globe';

    document.getElementById('btnMapZoomIn').addEventListener('click', () => {
      if (onGlobe()) {
        GSRGlobe3DView.zoom(-1);
        return;
      }
      if (AppState.mapManager) AppState.mapManager.zoomIn();
    });
    document.getElementById('btnMapZoomOut').addEventListener('click', () => {
      if (onGlobe()) {
        GSRGlobe3DView.zoom(1);
        return;
      }
      if (AppState.mapManager) AppState.mapManager.zoomOut();
    });
    document
      .getElementById('btnMapZoomExtent')
      .addEventListener('click', () => {
        if (onGlobe()) {
          GSRGlobe3DView.fitTrack();
          return;
        }
        if (AppState.mapManager) AppState.mapManager.fitToTrack();
      });
    const btnToggleRFFluid = document.getElementById('btnToggleRFFluid');
    if (btnToggleRFFluid) {
      btnToggleRFFluid.addEventListener('click', () => {
        if (btnToggleRFFluid.hasAttribute('disabled')) return;
        btnToggleRFFluid.classList.toggle('active');
        const on = btnToggleRFFluid.classList.contains('active');
        if (AppState.mapManager) AppState.mapManager.toggleRFFluid(on);
        GSRGlobe3DView.applyToggle('rf', on);
      });
    }

    const rfFluidMode = document.getElementById('rfFluidMode');
    if (rfFluidMode) {
      rfFluidMode.addEventListener('change', (e) => {
        if (AppState.mapManager)
          AppState.mapManager.setRFFluidMode(
            /** @type {HTMLSelectElement} */ (e.target).value,
          );
        GSRGlobe3DView.applyRfMode(
          /** @type {HTMLSelectElement} */ (e.target).value,
        );
      });
    }

    const bindSharedToggle = (btnId, mmMethod, g3dName) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      btn.addEventListener('click', () => {
        btn.classList.toggle('active');
        const on = btn.classList.contains('active');
        if (AppState.mapManager) AppState.mapManager[mmMethod](on);
        GSRGlobe3DView.applyToggle(g3dName, on);
      });
    };
    bindSharedToggle('btnToggleMapPeaks', 'togglePeaks', 'peaks');
    bindSharedToggle('btnToggleMapHotspots', 'toggleHotspots', 'hotspots');
    bindSharedToggle('btnToggleMapLabels', 'toggleLabels', 'labels');
    bindSharedToggle('btnToggleMapClusters', 'toggleClusters', 'clusters');
    // Toggling Arousal Places in Collective view changes whether media orbits
    // place halos or uses 360° standoffs, so re-sync the media layer too.
    document
      .getElementById('btnToggleMapClusters')
      ?.addEventListener('click', () => {
        if (AppState.viewMode === 'collective') Controllers.mediaUi?.sync();
      });

    const btnJunctionDebug = document.getElementById('btnToggleJunctionDebug');
    if (btnJunctionDebug) {
      btnJunctionDebug.addEventListener('click', () => {
        btnJunctionDebug.classList.toggle('active');
        JunctionDebug.toggle(btnJunctionDebug.classList.contains('active'));
      });
      // Keep the overlay in step with track / snap / view changes.
      AppState.on('map:rendered', () => {
        if (JunctionDebug.isOn()) JunctionDebug.refresh();
      });
    }

    const btnToggleMapIsolines = document.getElementById(
      'btnToggleMapIsolines',
    );
    btnToggleMapIsolines.addEventListener('click', () => {
      btnToggleMapIsolines.classList.toggle('active');
      if (AppState.mapManager)
        AppState.mapManager.toggleIsolines(
          btnToggleMapIsolines.classList.contains('active'),
        );
    });

    const btnToggleMapSurface = document.getElementById('btnToggleMapSurface');
    const opacityGroup = document.getElementById('surfaceOpacityGroup');
    btnToggleMapSurface.addEventListener('click', () => {
      btnToggleMapSurface.classList.toggle('active');
      const isActive = btnToggleMapSurface.classList.contains('active');
      if (opacityGroup) {
        opacityGroup.classList.toggle('ctrl-inert', !isActive);
      }
      if (AppState.mapManager) AppState.mapManager.toggleSurface(isActive);
    });

    const btnToggleMapTracks = document.getElementById('btnToggleMapTracks');
    btnToggleMapTracks.addEventListener('click', () => {
      btnToggleMapTracks.classList.toggle('active');
      if (AppState.mapManager)
        AppState.mapManager.toggleTracks(
          btnToggleMapTracks.classList.contains('active'),
        );
    });

    const btnToggleMapMedia = document.getElementById('btnToggleMapMedia');
    if (btnToggleMapMedia) {
      btnToggleMapMedia.addEventListener('click', () => {
        btnToggleMapMedia.classList.toggle('active');
        if (AppState.mapManager) {
          AppState.mapManager.toggleMedia(
            btnToggleMapMedia.classList.contains('active'),
          );
        }
        Controllers.mediaUi?.sync();
      });
    }

    document
      .getElementById('mapColoringMetric')
      .addEventListener('change', (e) => {
        if (AppState.mapManager) {
          AppState.mapManager.activeColoringMetric =
            /** @type {HTMLSelectElement} */ (e.target).value;
          // Only the path's colour changes, so Single view refreshes just the
          // path: a full rerenderMap() would also rebuild the peak and hotspot
          // markers for nothing. Other views do the full rebuild
          // (renderCollectiveData() has no path-only refresh).
          if (
            AppState.viewMode === 'single' &&
            AppState.analyzer &&
            AppState.analyzer.raw.length > 0
          ) {
            AppState.mapManager.refreshPath(
              AppState.analyzer,
              AppState.activeTrack?.gpsFilterParams,
            );
          } else {
            Controllers.ui?.rerenderMap();
          }
        }
        // Forward the metric change to the 3D globe immediately when it is the
        // active surface. Without this the globe only updates after the map emits
        // 'map:rendered' → 250ms debounce → full renderData rebuild. The
        // setColoringMetric() fast path avoids that wall-primitive teardown.
        GSRGlobe3DView.applyColorMetric(
          /** @type {HTMLSelectElement} */ (e.target).value,
        );
      });

    // ── Panel Collapse Toggles ───────────────────────────────────────────────
    // Shutting a panel resizes its neighbours (with the graph shut the map
    // grows to fill the column: `#gsrPanel.collapsed ~ #mapPanel` in
    // styles.css). The map and graph follow by themselves: GSRLayoutManager
    // watches their boxes and re-measures them as they change.
    this.bindCollapseButton('btnEventsCollapse', 'eventsPanel', (collapsed) => {
      if (!collapsed) Controllers.ui?.syncPeaksTableIfVisible?.();
    });
    this.bindCollapseButton('btnGsrFilteringCollapse', 'gsrFilteringCard');
    this.bindCollapseButton('btnPeakDetectionCollapse', 'peakDetectionCard');
    this.bindCollapseButton('btnGpsFilteringCollapse', 'gpsFilteringCard');
    this.bindCollapseButton('btnMapDisplayCollapse', 'mapDisplayCard');
    this.bindCollapseButton('btnImportCollapse', 'importCard');
    this.bindCollapseButton('btnExportCollapse', 'exportCard');
    this.bindCollapseButton('btnContourCollapse', 'contourSettingsCard');
    // Collapsing the panel doesn't move the mouse, so no mouseleave fires on
    // the canvas — reset mouseOverCanvas here so mouseMoved() (sketch_input.mjs)
    // doesn't keep forcing redraws while the mouse sits over the collapsed
    // graph's old screen area. (handleScrubber's own elementFromPoint
    // hit-test is what actually keeps the scrubber from reactivating.)
    this.bindCollapseButton('btnGsrCollapse', 'gsrPanel', (collapsed) => {
      if (collapsed) {
        AppState.mouseOverCanvas = false;
        AppState.hoveredIndex = -1;
        if (AppState.scrubSource === 'graph') AppState.scrubSource = null;
        AppState.emit('scrub', { clear: true, source: 'graph' });
      }
    });
    // Shut or opened by hand: a walk with GPS won't reopen a map shut this
    // way (GSRUI.syncMapPanelForSpatialData).
    this.bindCollapseButton('btnMapCollapse', 'mapPanel', (collapsed) => {
      delete document.getElementById('mapPanel').dataset.autoCollapsedNoSpatial;
      Controllers.mediaUi?.onMapCollapseChange?.(collapsed);
    });
    this.bindCollapseButton('btnOsmEnrichmentCollapse', 'osmEnrichmentCard');
    this.bindCollapseButton('btnEnvCollapse', 'environmentalPanel');

    // ── Table Column Sorting ────────────────────────────────────────────────
    this.bindTableSort('peaksTable', 'sortPeaksTable');
    this.bindTableSort('correlationTable', 'sortCorrelationTable');
    this.bindTableSort('roadArousalTable', 'sortRoadArousalTable');
    this.bindTableSort('junctionsTable', 'sortJunctionsTable');

    this._bindPeaksTableRows();
  },

  /**
   * SCR Events table rows. updatePeaksTable() rebuilds the rows on every
   * change, so the listeners sit on the table body and read the peak's
   * index from the row's data-peak-idx. A click anywhere on a row (or its
   * View button) shows that peak; the exclude button toggles it; the label
   * box saves as you type and when you leave it or press Enter.
   */
  _bindPeaksTableRows() {
    const tbody = AppState.tableBody;
    if (!tbody) return;
    const peakIdx = (el) => {
      const row = /** @type {HTMLElement|null} */ (
        el.closest('tr[data-peak-idx]')
      );
      return row ? Number(row.dataset.peakIdx) : -1;
    };
    const labelBox = (e) => {
      const el = /** @type {HTMLElement} */ (e.target);
      return el.matches('.peak-label-input')
        ? /** @type {HTMLTextAreaElement} */ (el)
        : null;
    };

    // Leaving a label box saves it, and a click elsewhere in the table
    // leaves it as the mouse button goes down: no row may move until that
    // press is released (PeaksTableUI._showSavedPeakLabel). Mouse events,
    // not pointer ones: a tap's focus change comes with its mouse events.
    tbody.addEventListener('mousedown', () =>
      Controllers.ui?.setPeaksTablePressed(true),
    );
    window.addEventListener('mouseup', () =>
      Controllers.ui?.setPeaksTablePressed(false),
    );

    tbody.addEventListener('click', (e) => {
      const el = /** @type {HTMLElement} */ (e.target);
      const idx = peakIdx(el);
      if (idx < 0 || el.closest('.peak-label-input')) return;
      if (el.closest('.btn-exclude')) {
        Controllers.ui?.togglePeakExclusion(idx);
      } else {
        Controllers.ui?.focusOnPeak(idx, 'table');
      }
    });

    tbody.addEventListener('input', (e) => {
      const box = labelBox(e);
      if (!box) return;
      Controllers.ui?.handleLiveLabelInput(peakIdx(box), box.value);
      box.style.height = 'auto';
      box.style.height = `${box.scrollHeight}px`;
    });

    tbody.addEventListener('change', (e) => {
      const box = labelBox(e);
      if (box) Controllers.ui?.updatePeakLabel(peakIdx(box), box.value);
    });

    tbody.addEventListener('keydown', (e) => {
      const box = labelBox(e);
      if (!box || e.key !== 'Enter') return;
      e.preventDefault();
      Controllers.ui?.updatePeakLabel(peakIdx(box), box.value);
      box.blur();
    });
  },
  /**
   * Contour settings sliders.
   */
  bindContourInputs() {
    const triggerContourUpdate = () => {
      if (AppState.viewMode === 'collective') {
        Controllers.ui?.updateCollectiveContours?.();
      }
    };

    const flushContourUpdate = () => {
      if (AppState.viewMode !== 'collective') return;
      Controllers.ui?.updateCollectiveContours?.();
      Controllers.ui?.flushCollectiveMapUpdate?.();
    };

    const bindCi = (id, labelId, fmt) => {
      const input = /** @type {HTMLInputElement} */ (
        document.getElementById(id)
      );
      const label = document.getElementById(labelId);
      // Initial dim state — matters for hillshadeStrength specifically,
      // whose default is 0 ("off"); the others can never reach 0 (all have
      // min > 0), so this is a no-op for them.
      this.updateFilterDim(input);
      input.addEventListener('input', () => {
        if (label) label.innerText = fmt(parseFloat(input.value));
        // Without this, a slider that starts at 0 (only hillshadeStrength
        // does) stays marked filter-off — and visually greyed out — forever
        // after the very first initializeLabels() sweep, even once dragged
        // up to a nonzero value: this listener is the only place hillshade's
        // own dim state gets re-evaluated on drag (unlike bindGsrSlider/
        // bindGpsSlider, which call updateFilterDim from their own input
        // handlers already).
        this.updateFilterDim(input);
        if (
          id === 'surfaceOpacity' &&
          AppState.viewMode === 'collective' &&
          AppState.mapManager?.surfaceOverlay
        ) {
          AppState.mapManager.setSurfaceOpacity(parseFloat(input.value));
          return;
        }
        triggerContourUpdate();
      });
      // Let go: draw now if a live redraw is still waiting. Every input
      // above leaves one waiting unless the last one already ran, and it
      // reads the sliders when it runs, so with none waiting the map
      // already shows the final value.
      input.addEventListener('change', () => {
        if (AppState.viewMode === 'collective') {
          Controllers.ui?.flushCollectiveMapUpdate?.();
        }
      });
    };

    CONTOUR_SLIDER_DEFS.forEach((d) => {
      bindCi(d.id, d.labelId, d.fmt);
    });

    const topoSource = document.getElementById('topoSource');
    topoSource.addEventListener('change', () => {
      this.updatePeakPreservationInertState();
      flushContourUpdate();
    });
    this.updatePeakPreservationInertState();

    const normalizeZ = document.getElementById('normalizeZScore');
    if (normalizeZ) {
      normalizeZ.addEventListener('change', flushContourUpdate);
    }
  },
};
