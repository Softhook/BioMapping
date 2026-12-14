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

    AppState.dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      AppState.dropZone.classList.add('dragover');
    });
    AppState.dropZone.addEventListener('dragleave', () => {
      AppState.dropZone.classList.remove('dragover');
    });
    AppState.dropZone.addEventListener('drop', async (e) => {
      e.preventDefault();
      AppState.dropZone.classList.remove('dragover');
      // Dragging doesn't exit fullscreen, no save needed.
      // Capture both plain Files and FileSystemHandle promises synchronously
      // before any await — DataTransferItemList is cleared once the event yields.
      const items = e.dataTransfer.items
        ? Array.from(e.dataTransfer.items)
        : [];
      const fallbackFiles = e.dataTransfer.files
        ? Array.from(e.dataTransfer.files)
        : [];
      const fileItemEntries = items
        .filter((item) => item.kind === 'file')
        .map((item) => ({
          fallbackFile:
            typeof item.getAsFile === 'function' ? item.getAsFile() : null,
          handlePromise:
            typeof item.getAsFileSystemHandle === 'function'
              ? item.getAsFileSystemHandle().catch(() => null)
              : null,
        }));

      if (fileItemEntries.some((entry) => entry.handlePromise)) {
        const resolvedHandles = await Promise.all(
          fileItemEntries.map((entry) => entry.handlePromise),
        );
        const files = [];
        const fileHandles = new Map();
        for (let i = 0; i < fileItemEntries.length; i++) {
          const handle = resolvedHandles[i];
          const fallbackFile = fileItemEntries[i].fallbackFile;
          if (handle && handle.kind === 'file') {
            try {
              const fileHandle = /** @type {FileSystemFileHandle} */ (handle);
              const file = await fileHandle.getFile();
              files.push(file);
              fileHandles.set(file, fileHandle);
              continue;
            } catch {
              // Fall back to the plain File below so no dropped file is lost
            }
          }
          if (fallbackFile) {
            files.push(fallbackFile);
          }
        }
        if (files.length > 0) {
          GSRTrackManager.handleIncomingFiles(files, fileHandles);
          return;
        }
      }
      if (fallbackFiles.length > 0) {
        GSRTrackManager.handleIncomingFiles(fallbackFiles);
      }
    });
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

    // Window-wide drag-and-drop so users can drop photos, voice notes, or CSVs
    // anywhere on the map or graph in Single View without hunting for #dropZone.
    if (typeof window !== 'undefined') {
      let windowDragDepth = 0;
      const isFileDrag = (e) =>
        Array.from(e.dataTransfer?.types || []).includes('Files');
      const setWindowDragOverlay = (show) => {
        const overlay = document.getElementById('mediaDropOverlay');
        if (!overlay) return;
        if (show) {
          const track = AppState.activeTrack;
          const label = overlay.querySelector('.media-drop-overlay-text');
          if (label) {
            label.textContent = track
              ? `Drop photos, voice notes, or tracks onto "${track.name}"`
              : 'Drop GSR tracks (.csv), projects (.zip), or media';
          }
          overlay.hidden = false;
        } else {
          overlay.hidden = true;
        }
      };
      window.addEventListener('dragenter', (e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        windowDragDepth++;
        setWindowDragOverlay(true);
      });
      window.addEventListener('dragover', (e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
      });
      window.addEventListener('dragleave', (e) => {
        if (!isFileDrag(e)) return;
        windowDragDepth = Math.max(0, windowDragDepth - 1);
        if (windowDragDepth === 0) setWindowDragOverlay(false);
      });
      window.addEventListener('drop', (e) => {
        windowDragDepth = 0;
        setWindowDragOverlay(false);
        // Let #dropZone's own listener handle drops directly inside it (so
        // FileSystemFileHandle capture runs once, not twice).
        if (AppState.dropZone?.contains(/** @type {Node} */ (e.target))) return;
        if (!isFileDrag(e)) return;
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer?.files || []);
        if (dropped.length > 0) {
          GSRTrackManager.handleIncomingFiles(dropped);
        }
      });
    }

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
    document
      .getElementById('exportShareHtmlBtn')
      ?.addEventListener('click', () => {
        GSRCollectiveProject.exportShareableHtml();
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
