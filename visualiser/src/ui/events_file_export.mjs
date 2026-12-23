// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — CSV/GPX/preset export+import controls, drag-and-drop file
 * loading, and the 3D KML/CZML track export. Merged into GSREvents by
 * events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GSRGlobe3DExport } from '../map/globe3d/exporters.mjs';
import { GSRMapExporter } from '../map/map_exporter.mjs';
import { GSRCollectiveProject } from '../spatial/collective_project.mjs';
import { installFileDrop } from './file_drop.mjs';
import { GSRTrackManager } from './tracks.mjs';

export const FileExportEvents = {
  /**
   * File upload / drag-drop, the demo-track loader, and every export button (CSV, PNG, map PNG/SVG, CZML/KML, project bundle).
   */
  _bindFileAndExportControls() {
    // ── File Upload Handlers ──────────────────────────────────────────────────
    // Save browser fullscreen state before the file dialog opens (browser exits fullscreen)
    AppState.fileInput.addEventListener('click', () => {
      GSRTrackManager._browserFsSave = AppState.isBrowserFullscreen;
    });
    AppState.fileInput.addEventListener(
      'change',
      GSRTrackManager.handleFileSelect,
    );

    installFileDrop((files, handles) =>
      GSRTrackManager.handleIncomingFiles(files, handles),
    );
    AppState.dropZone.addEventListener('click', (e) => {
      if (e.target === AppState.fileInput) return;
      if (typeof window.showOpenFilePicker === 'function') {
        // Intercept clicks on the drop zone and its <label for="fileInput">
        // so showOpenFilePicker captures file handles for same-folder saving.
        e.preventDefault();
        GSRTrackManager._browserFsSave = AppState.isBrowserFullscreen;
        GSRTrackManager.openFilesWithPicker();
        return;
      }
      if (!e.target.closest('label')) {
        // Save browser fullscreen state before the file dialog opens
        GSRTrackManager._browserFsSave = AppState.isBrowserFullscreen;
        AppState.fileInput.click();
      }
    });

    // ── Export Buttons ────────────────────────────────────────────────────────
    document
      .getElementById('exportCsvBtn')
      .addEventListener('click', () => Controllers.ui?.exportCSV());
    document
      .getElementById('exportImageBtn')
      .addEventListener('click', () => Controllers.ui?.saveCanvasImage());
    document
      .getElementById('exportMapBtn')
      .addEventListener('click', () => Controllers.ui?.saveMapImage());
    document
      .getElementById('exportSvgBtn')
      .addEventListener('click', async () => {
        if (!Controllers.ui?.hasActiveSpatialData?.()) {
          GSRNotices.warn(
            'Load a walk with GPS data to export the map SVG.',
            'exportSvg',
          );
          return;
        }
        if (AppState.surfaceView === 'globe') {
          GSRNotices.warn(
            'Switch to 2D Map view to export the map as SVG.',
            'exportSvg',
          );
          return;
        }
        if (
          document.getElementById('mapPanel')?.classList.contains('collapsed')
        ) {
          GSRNotices.warn(
            'Expand the map panel before exporting the map SVG.',
            'exportSvg',
          );
          return;
        }
        if (AppState.mapManager)
          await GSRMapExporter.exportToSvg(AppState.mapManager);
      });
    document
      .getElementById('exportCzmlBtn')
      .addEventListener('click', () => FileExportEvents.export3DTrack('czml'));
    document
      .getElementById('exportKmlBtn')
      .addEventListener('click', () => FileExportEvents.export3DTrack('kml'));
    document
      .getElementById('exportProjectBtn')
      .addEventListener('click', () => {
        GSRCollectiveProject.exportProject();
      });

    // ── Demo Loader ──────────────────────────────────────────────────────────
    document
      .getElementById('loadDemoBtn')
      .addEventListener('click', GSRTrackManager.loadDefaultTrack);
  },
  /**
   * Export the active single track as the 3D extruded arousal ribbon (CZML or
   * KML), driven from the main Export Options panel — no live 3D viewer needed.
   * Uses the exact display points the 2D map drew (single-track scope only:
   * collective's merged drawPoints carry cross-analyzer indices), the map's
   * active colour metric, and the 3D extrusion slider's value.
   * @param {'czml'|'kml'} kind
   */
  export3DTrack(kind) {
    const analyzer = AppState.analyzer;
    const mm = AppState.mapManager;
    const drawPoints =
      AppState.viewMode !== 'collective' && mm ? mm._lastDrawPoints : null;
    if (!analyzer || !drawPoints || drawPoints.length < 2) {
      const msg =
        'Load a single track with GPS data before exporting the 3D track.';
      GSRNotices.warn(msg, 'export3d');
      return;
    }
    const extEl = /** @type {HTMLInputElement} */ (
      document.getElementById('g3dExtrusionScale')
    );
    const opts = {
      metric: mm?.activeColoringMetric || 'phasic',
      extrusionScale: extEl ? parseFloat(extEl.value) : undefined,
    };
    const baseName =
      typeof Controllers.ui?._exportFilenameBase === 'function'
        ? Controllers.ui._exportFilenameBase()
        : 'biomapping_track';
    if (kind === 'kml') {
      GSRGlobe3DExport.download(
        GSRGlobe3DExport.buildKml(analyzer, drawPoints, opts),
        `${baseName}_3d.kml`,
        'application/vnd.google-earth.kml+xml',
      );
    } else {
      GSRGlobe3DExport.download(
        GSRGlobe3DExport.buildCzml(analyzer, drawPoints, opts),
        `${baseName}_3d.czml`,
        'application/json',
      );
    }
  },
};
