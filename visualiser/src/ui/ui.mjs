/**
 * GSRUI — UI actions: the analysis pipeline, the timeline view and
 * cross-cutting helpers. Each panel's code lives in its own ui_*.mjs file,
 * merged into GSRUI below. Event binding and DOM caching are in events.mjs,
 * the track library in tracks.mjs. Shared state goes through AppState.
 */

import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GSRStorage } from './storage.mjs';
import { CollectiveMapUI } from './ui_collective_map.mjs';
import { CorrelationTableUI } from './ui_correlation_table.mjs';
import { EnrichmentUI } from './ui_enrichment.mjs';
import { EnvironmentalDashboardUI } from './ui_environmental_dashboard.mjs';
import { ExportUI } from './ui_export.mjs';
import { JunctionsTableUI } from './ui_junctions_table.mjs';
import { ModalsUI } from './ui_modals.mjs';
import { OsmOverlayUI } from './ui_osm_overlay.mjs';
import { PeaksTableUI } from './ui_peaks_table.mjs';
import { RoadProfileUI } from './ui_road_profile.mjs';
import { StatsPanelUI } from './ui_stats_panel.mjs';

export const GSRUI = {
  ...PeaksTableUI,
  ...StatsPanelUI,
  ...CollectiveMapUI,
  ...ExportUI,
  ...OsmOverlayUI,
  ...EnrichmentUI,
  ...CorrelationTableUI,
  ...RoadProfileUI,
  ...JunctionsTableUI,
  ...EnvironmentalDashboardUI,
  ...ModalsUI,

  /**
   * Active walk objects for the current view: all enabled tracks in collective
   * mode, or a single-item array wrapping `AppState.analyzer` in single mode.
   */
  getActiveViewTracks() {
    if (
      AppState.viewMode === 'collective' &&
      AppState.collectiveManager?.getActiveTracks
    ) {
      return AppState.collectiveManager.getActiveTracks();
    }
    return AppState.analyzer
      ? [{ id: AppState.activeTrackId, analyzer: AppState.analyzer }]
      : [];
  },

  _resolveTrackAndAnalyzer(trackId) {
    let track = null;
    let analyzer = null;
    if (trackId) {
      track = AppState.collectiveManager.getTrack(trackId);
      if (track) analyzer = track.analyzer;
    } else {
      analyzer = AppState.analyzer;
      if (AppState.activeTrackId) {
        track = AppState.collectiveManager.getTrack(AppState.activeTrackId);
      }
    }
    return { track, analyzer };
  },

  _markUnsavedLabels(track) {
    if (track) {
      track.hasUnsavedLabels = true;
    } else if (AppState.activeTrackId) {
      const activeTrack = AppState.collectiveManager.getTrack(
        AppState.activeTrackId,
      );
      if (activeTrack) activeTrack.hasUnsavedLabels = true;
    }
  },

  /**
   * Re-render the Leaflet map with current GPS filter parameters.
   */
  rerenderMap() {
    if (!AppState.mapManager) return;

    if (AppState.viewMode === 'single') {
      if (!AppState.analyzer || AppState.analyzer.raw.length === 0) return;
      Controllers.trackManager.saveActiveGpsParams();
      AppState.mapManager.renderData(
        AppState.analyzer,
        GSRStorage.buildGpsParams(),
      );
    } else {
      GSRUI.updateCollectiveMap();
    }
  },

  /**
   * Run the full analysis pipeline: GSR filtering + peak detection + map update.
   */
  runAnalysis() {
    if (!AppState.analyzer || AppState.analyzer.raw.length === 0) return;

    try {
      const params = GSRStorage.readGsrSliderValues();

      if (AppState.viewMode === 'single') {
        Controllers.trackManager.saveActiveTrackParams();
        AppState.analyzer.analyze(params);
        if (AppState.mapManager) {
          AppState.mapManager.renderData(
            AppState.analyzer,
            GSRStorage.buildGpsParams(),
          );
        }
      } else {
        // Collective view: every track keeps its own GSR settings — the
        // per-track controls are hidden here, and the sliders only hold the
        // Single-view walk's values.
        if (AppState.collectiveManager) {
          const activeTracks = AppState.collectiveManager.getActiveTracks();
          activeTracks.forEach((track) => {
            track.analyzer.analyze(track.filterParams || GSR_CONST.GSR_DEFAULT);
          });
        }
        GSRUI.updateCollectiveMap();
      }

      GSRUI.updateStatsPanel();
      GSRUI.updatePeaksTable();
      GSRUI.updateDeconvTruncationWarning();
      Controllers.events.syncDetectorDependentControls();
      GSRUI.syncPhasicAUCLabels();
      GSRUI.syncGraphViewDetectorOptions();
      GSRUI.syncResponseDynamicsOptions();
      GSRUI.syncMapPanelForSpatialData();
      redraw();
    } catch (err) {
      console.error('Analysis error:', err);
      GSRNotices.report(`Error running analysis: ${err.message}`);
    }
  },

  /**
   * Zoom the p5.js timeline view.
   */
  zoomCanvas(multiplier) {
    if (AppState.analyzer.raw.length === 0) return;

    const centerTime = AppState.viewStartTime + AppState.viewDuration / 2;

    AppState.viewDuration = constrain(
      AppState.viewDuration / multiplier,
      2.0,
      AppState.timeAxisSpan,
    );
    AppState.zoomFactor = AppState.timeAxisSpan / AppState.viewDuration;

    AppState.viewStartTime = AppState.clampViewStart(
      centerTime - AppState.viewDuration / 2,
    );

    redraw();
  },

  /**
   * Reset the p5.js timeline view to fit the full track.
   */
  resetView() {
    if (AppState.analyzer.raw.length === 0) return;
    AppState.viewDuration = AppState.timeAxisSpan;
    AppState.viewStartTime = AppState.timeAxisStart;
    AppState.zoomFactor = 1.0;
    AppState.activePeakIndex = -1;

    document.querySelectorAll('#peaksTable tbody tr').forEach((r) => {
      r.classList.remove('active-row');
    });

    redraw();
  },

  /**
   * Open the Unsaved Labels Warning Dialog via the shared notices layer.
   * @param {string} trackName - Name of the track being closed/deleted.
   * @param {string|null} trackId - ID of track being closed, or 'ALL' for multiple.
   * @param {Function} onConfirmClose - Callback to execute if the user chooses to proceed with close/deletion.
   */
  async showUnsavedLabelsModal(trackName, trackId, onConfirmClose) {
    const warning =
      trackId === 'ALL'
        ? 'You have unsaved peak labels across loaded tracks.'
        : `Track "${trackName}" has unsaved peak labels.`;

    // Log the warning through the notices layer; the dialog below is the
    // visible notice and the decision point, so no duplicate toast.
    GSRNotices.warn(warning, 'unsaved-labels', { toast: false });

    const action = await GSRNotices.dialog({
      title: 'Unsaved Labels',
      message:
        trackId === 'ALL'
          ? `${warning} Would you like to export your project bundle before closing, or lose all unsaved labels?`
          : `${warning} Would you like to export your peak labels to CSV before closing, or lose unsaved labels?`,
      buttons: [
        { label: 'Export CSV', value: 'export', style: 'primary' },
        { label: 'Lose Labels', value: 'lose', style: 'danger' },
      ],
      dismissLabel: 'Cancel',
      tone: 'warn',
    });

    if (action === 'export') {
      let success = false;
      if (trackId === 'ALL') {
        if (Controllers.collectiveProject) {
          await Controllers.collectiveProject.exportProject();
          success = true;
        }
      } else {
        success = await GSRUI.exportCSV(trackId);
      }
      if (success) onConfirmClose();
    } else if (action === 'lose') {
      onConfirmClose();
    }
  },
};

Controllers.ui = GSRUI;

// Inline on*= handlers in generated table HTML resolve names on window.
if (typeof window !== 'undefined') window.GSRUI = GSRUI;
