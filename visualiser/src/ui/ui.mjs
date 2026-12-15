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
    if (trackId) {
      const track = AppState.collectiveManager.getTrack(trackId);
      return { track, analyzer: track ? track.analyzer : null };
    }
    return { track: AppState.activeTrack, analyzer: AppState.analyzer };
  },

  _markUnsavedLabels(track) {
    const walk = track || AppState.activeTrack;
    if (walk) walk.hasUnsavedLabels = true;
  },

  /**
   * Re-draw the map with the GPS settings saved on the open walk (Single
   * view), or every walk's own (other views).
   */
  rerenderMap() {
    if (!AppState.mapManager) return;

    if (AppState.viewMode === 'single') {
      if (!AppState.analyzer || AppState.analyzer.raw.length === 0) return;
      AppState.mapManager.renderData(
        AppState.analyzer,
        AppState.activeTrack?.gpsFilterParams,
      );
    } else {
      GSRUI.updateCollectiveMap();
    }
  },

  /**
   * Run the full analysis pipeline: GSR filtering + peak detection + map
   * update. Every walk is analysed with its own saved settings; the controls
   * have already saved any change into the open walk.
   *
   * @param {{tableLater?: boolean, peaksOnly?: boolean}} [opts]
   *   - tableLater: a slider is being dragged, so the events table waits for
   *     the drag to pause (updatePeaksTableSoon) while the graph and map
   *     update now.
   *   - peaksOnly: only peak thresholds changed, so the map path stays untouched
   *     when the map colouring does not depend on peaks.
   */
  runAnalysis({ tableLater = false, peaksOnly = false } = {}) {
    if (!AppState.analyzer || AppState.analyzer.raw.length === 0) return;

    const syncTable = () => {
      if (!GSRUI.isPeaksTableVisible?.()) {
        GSRUI.cancelPeaksTableSoon?.();
        GSRUI._peaksTableDirty = true;
      } else if (tableLater) {
        GSRUI.updatePeaksTableSoon();
      } else {
        GSRUI.updatePeaksTable();
      }
    };

    try {
      if (AppState.viewMode === 'single') {
        const track = AppState.activeTrack;
        const wasDeconv = !!AppState.analyzer._wasDeconv;
        AppState.analyzer.analyze(track?.filterParams || GSR_CONST.GSR_DEFAULT);
        if (AppState.mapManager) {
          if (
            peaksOnly &&
            !wasDeconv &&
            !AppState.analyzer._wasDeconv &&
            AppState.mapManager.canRefreshPeaksWithoutPath?.(track)
          ) {
            AppState.mapManager.refreshPeakMarkers(
              AppState.analyzer,
              track?.gpsFilterParams,
              { refreshHotspots: true },
            );
          } else {
            AppState.mapManager.renderData(
              AppState.analyzer,
              track?.gpsFilterParams,
            );
          }
        }
      } else {
        // Collective view: every track keeps its own GSR settings — the
        // per-track controls are hidden here.
        if (AppState.collectiveManager) {
          const activeTracks = AppState.collectiveManager.getActiveTracks();
          activeTracks.forEach((track) => {
            track.analyzer.analyze(track.filterParams || GSR_CONST.GSR_DEFAULT);
          });
        }
        GSRUI.updateCollectiveMap();
      }

      if (AppState.viewMode === 'single') {
        GSRUI.updateStatsPanel();
        syncTable();
      } else {
        GSRUI.cancelPeaksTableSoon?.();
        GSRUI._peaksTableDirty = true;
      }
      GSRUI.updateDeconvTruncationWarning();
      Controllers.events.syncDetectorDependentControls();
      GSRUI.syncPhasicAUCLabels();
      GSRUI.syncGraphViewDetectorOptions();
      GSRUI.syncGraphViewMotionOption();
      GSRUI.syncResponseDynamicsOptions();
      GSRUI.syncMapPanelForSpatialData();
      if (AppState.viewMode === 'single') redraw();
    } catch (err) {
      console.error('Analysis error:', err);
      GSRNotices.report(`Error running analysis: ${err.message}`);
      // Still update map, stats, table, and graph: on a walk switch, leaving
      // these out would keep showing the walk before. Guard each independently
      // so a failure on half-done analysis doesn't stop the rest of the switch.
      try {
        if (AppState.viewMode === 'single') {
          AppState.mapManager?.renderData(
            AppState.analyzer,
            AppState.activeTrack?.gpsFilterParams,
          );
        } else {
          GSRUI.updateCollectiveMap();
        }
      } catch (mapErr) {
        console.error('Map error:', mapErr);
      }
      if (AppState.viewMode === 'single') {
        try {
          GSRUI.updateStatsPanel();
          syncTable();
        } catch (uiErr) {
          console.error('UI update error:', uiErr);
        }
        try {
          redraw();
        } catch (drawErr) {
          console.error('Draw error:', drawErr);
        }
      }
    }
  },

  /**
   * Refresh only the hotspot stars when the Hotspot Ratio slider moves (the
   * detected peaks, signal curves, and Arousal Places are unchanged).
   */
  updateHotspotRatio() {
    if (!AppState.analyzer || AppState.analyzer.raw.length === 0) return;
    if (AppState.viewMode !== 'single') {
      GSRUI.runAnalysis({ tableLater: true });
      return;
    }
    const track = AppState.activeTrack;
    AppState.analyzer.setHotspotParams(
      track?.filterParams || GSR_CONST.GSR_DEFAULT,
    );
    AppState.mapManager?.refreshHotspots?.(
      AppState.analyzer,
      track?.gpsFilterParams,
    );
    redraw();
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
    AppState.viewStartTime = AppState.clampViewStart(
      centerTime - AppState.viewDuration / 2,
    );

    redraw();
  },

  /**
   * Reset the p5.js timeline view to fit the full track.
   * @param {{draw?: boolean}} [opts] - draw: false when the caller draws the
   *   graph straight afterwards anyway (switching walks re-analyses, which
   *   draws it).
   */
  resetView({ draw = true } = {}) {
    if (AppState.analyzer.raw.length === 0) return;
    AppState.viewDuration = AppState.timeAxisSpan;
    AppState.viewStartTime = AppState.timeAxisStart;
    AppState.activePeakIndex = -1;

    document.querySelectorAll('#peaksTable tbody tr').forEach((r) => {
      r.classList.remove('active-row');
    });

    if (draw) redraw();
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
          success = await Controllers.collectiveProject.exportProject();
        }
      } else {
        success = await GSRUI.exportCSV(trackId);
      }
      if (success) onConfirmClose();
    } else if (action === 'lose') {
      onConfirmClose();
    }
  },

  /**
   * Ask before closing a walk whose photos or voice notes are not in a saved
   * project. A CSV can't hold them, so the offer is the whole project.
   * @param {any} track
   * @param {() => void} onConfirmClose - runs once saved, or if the person
   *   chooses to lose them
   */
  async showUnsavedMediaModal(track, onConfirmClose) {
    const labels = track.hasUnsavedLabels ? ' and peak labels' : '';
    const action = await GSRNotices.dialog({
      title: 'Not Saved Yet',
      message: `“${track.name}” has photos or voice notes${labels} that are not in a saved project. Save the project (.zip) before closing the walk?`,
      buttons: [
        { label: 'Save Project', value: 'save', style: 'primary' },
        { label: 'Close Without Saving', value: 'lose', style: 'danger' },
      ],
      dismissLabel: 'Cancel',
      tone: 'warn',
    });
    if (action === 'save') {
      const saved = await Controllers.collectiveProject?.exportProject?.();
      if (saved && !track.hasUnsavedMedia) onConfirmClose();
    } else if (action === 'lose') {
      onConfirmClose();
    }
  },
};

Controllers.ui = GSRUI;
