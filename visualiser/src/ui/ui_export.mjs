/**
 * GSRUI — file export. Merged into GSRUI by ui.mjs.
 *
 * Covers the processed-CSV export, the p5.js timeline PNG export, and the
 * active map surface (2D Leaflet or 3D Cesium) PNG export, plus the shared
 * filename-sanitising helper they all use.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRFileSaver } from '../core/file_saver.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { GSRMapExporter } from '../map/map_exporter.mjs';
import { GSRStorage } from './storage.mjs';

export const ExportUI = {
  _sanitizeTrackName(name) {
    return name
      ? name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_')
      : 'gsr_analysis';
  },

  /**
   * Get a sanitised filename base from the active track name.
   */
  _exportFilenameBase() {
    return this._sanitizeTrackName(AppState.activeTrack?.name);
  },

  /**
   * Export processed GSR data as CSV.
   * @param {string} [targetTrackId] - Optional track ID to export, defaults to active track
   * @returns {Promise<boolean>} True if saved, false if cancelled or failed
   */
  async exportCSV(targetTrackId) {
    const { track, analyzer } = this._resolveTrackAndAnalyzer
      ? this._resolveTrackAndAnalyzer(targetTrackId)
      : {
          track:
            targetTrackId || AppState.activeTrackId
              ? AppState.collectiveManager.getTrack(
                  targetTrackId || AppState.activeTrackId,
                )
              : null,
          analyzer: AppState.analyzer,
        };

    if (!analyzer || analyzer.raw.length === 0) return false;
    const baseName = track
      ? this._sanitizeTrackName(track.name)
      : this._exportFilenameBase();
    const alreadyProcessed = /_processed$/i.test(baseName);
    const suggestedName = alreadyProcessed
      ? `${baseName}.csv`
      : `${baseName}_processed.csv`;

    const handleName = track?.sourceFileHandle?.name || '';
    const handleBase = handleName ? this._sanitizeTrackName(handleName) : '';
    const handleMatchesTarget =
      /_processed$/i.test(handleBase) &&
      handleBase.toLowerCase() === baseName.toLowerCase();
    const canOverwriteInPlace = Boolean(
      alreadyProcessed &&
        handleMatchesTarget &&
        typeof track.sourceFileHandle.createWritable === 'function',
    );
    let overwriteInPlace = false;

    if (alreadyProcessed && !track?.isMemoryOnly) {
      if (canOverwriteInPlace) {
        const choice = await GSRNotices.dialog({
          title: 'Overwrite Existing Track?',
          message: `This track ("${handleName}") has already been processed. Do you want to save over the top of the existing file, or save a new copy?`,
          buttons: [
            { label: 'Overwrite', value: 'overwrite', style: 'primary' },
            { label: 'Save As…', value: 'save-as', style: 'secondary' },
          ],
          dismissLabel: 'Cancel',
          tone: 'warn',
        });
        if (choice === 'overwrite') {
          overwriteInPlace = true;
        } else if (choice !== 'save-as') {
          return false;
        }
      } else {
        const hasSavePicker =
          typeof window !== 'undefined' &&
          typeof window.showSaveFilePicker === 'function';
        const choice = await GSRNotices.dialog({
          title: 'Overwrite Existing Track?',
          message: hasSavePicker
            ? `This track ("${suggestedName}") has already been processed. Choose a location to overwrite the existing file or save a new copy.`
            : `This track ("${suggestedName}") has already been processed. Download a new processed CSV copy?`,
          buttons: [{ label: 'OK', value: 'ok', style: 'primary' }],
          dismissLabel: 'Cancel',
          tone: 'warn',
        });
        if (choice !== 'ok') return false;
      }
    }

    const params = track
      ? track.filterParams
      : GSRStorage.readGsrSliderValues();
    const gpsParams = track
      ? track.gpsFilterParams
      : GSRStorage.readGpsSliderValues();
    if (!analyzer.filtered || analyzer.filtered.length === 0) {
      try {
        analyzer.analyze(params);
      } catch (e) {
        console.warn('Could not analyze track for CSV export:', e);
      }
    }
    const csvContent = analyzer.exportToCSV(params, gpsParams);
    if (!csvContent) {
      GSRNotices.warn('Could not export CSV — no analysed data available.');
      return false;
    }
    let saved;
    if (overwriteInPlace) {
      let fellBack = false;
      saved = await GSRFileSaver.overwriteFile(
        csvContent,
        track.sourceFileHandle,
        suggestedName,
        { onFallback: () => (fellBack = true) },
      );
      if (saved !== false && !fellBack) {
        GSRNotices.info(`Saved "${handleName}"`, 'export');
      }
    } else {
      const saveOptions = track?.sourceFileHandle
        ? { startIn: track.sourceFileHandle }
        : undefined;
      saved = await GSRFileSaver.saveFile(
        csvContent,
        suggestedName,
        undefined,
        saveOptions,
      );
    }
    if (saved !== false) {
      if (track) track.hasUnsavedLabels = false;
      if (track?.hasUnsavedMedia) {
        GSRNotices.info(
          'A CSV can’t hold photos or voice notes. To keep them, save the project (.zip) from the Photos & audio card.',
        );
      }
      return true;
    }
    return false;
  },

  /**
   * Export p5.js canvas as PNG.
   */
  async saveCanvasImage() {
    if (!AppState.myCanvas || AppState.analyzer.raw.length === 0) return;
    const baseName = this._exportFilenameBase();
    const suggestedName = `${baseName}_chart.png`;
    const canvasEl = AppState.myCanvas.elt;
    if (canvasEl && typeof canvasEl.toBlob === 'function') {
      canvasEl.toBlob(async (blob) => {
        if (blob) {
          await GSRFileSaver.saveFile(blob, suggestedName);
        }
      }, 'image/png');
    } else {
      saveCanvas(AppState.myCanvas, `${baseName}_chart`, 'png');
    }
  },

  /**
   * Check whether the active map view can be exported and warn clearly if not.
   * @param {{svg?: boolean}} [opts]
   * @returns {boolean}
   */
  canExportMap({ svg = false } = {}) {
    const key = svg ? 'exportSvg' : 'exportMap';
    if (!Controllers.ui?.hasActiveSpatialData?.()) {
      GSRNotices.warn(
        svg
          ? 'Load a walk with GPS data to export the map SVG.'
          : 'Load a walk with GPS data to export the map.',
        key,
      );
      return false;
    }
    if (svg && AppState.surfaceView === 'globe') {
      GSRNotices.warn('Switch to 2D Map view to export the map as SVG.', key);
      return false;
    }
    if (document.getElementById('mapPanel')?.classList.contains('collapsed')) {
      GSRNotices.warn(
        svg
          ? 'Expand the map panel before exporting the map SVG.'
          : 'Expand the map panel before exporting the map image.',
        key,
      );
      return false;
    }
    return true;
  },

  /**
   * Export the active map view (2D Leaflet vector rasterisation or 3D Cesium WebGL) as PNG.
   */
  async saveMapImage() {
    if (AppState.analyzer.raw.length === 0) return;
    if (!this.canExportMap()) return;

    const btn = document.getElementById('exportMapBtn');
    const originalText = btn ? btn.innerHTML : '';

    if (btn) {
      btn.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> Generating...';
      btn.setAttribute('disabled', 'true');
    }

    try {
      if (GSRGlobe3DView?.isActive && GSRGlobe3DView.manager?.viewer) {
        // 3D Globe Mode (Cesium WebGL canvas capture).
        // Primitives compiled with asynchronous:true (the wall, RF expanse)
        // are uploaded to the GPU asynchronously — they first appear in the
        // frame AFTER render() is called. Wait for scene.postRender so the
        // snapshot always captures fully-rendered geometry.
        const viewer = GSRGlobe3DView.manager.viewer;
        const canvas = viewer.scene.canvas;
        const baseName = this._exportFilenameBase();
        const mode = AppState.viewMode || 'single';
        const suggestedName = `${baseName}_globe3d_${mode}_export.png`;

        await /** @type {Promise<void>} */ (
          new Promise((resolve) => {
            const remove = viewer.scene.postRender.addEventListener(() => {
              remove(); // one-shot
              if (typeof canvas.toBlob === 'function') {
                canvas.toBlob(async (blob) => {
                  try {
                    if (blob) await GSRFileSaver.saveFile(blob, suggestedName);
                  } catch (err) {
                    console.error('Error exporting 3D map image:', err);
                    GSRNotices.report(
                      `Could not export map image: ${err?.message || 'save failed'}`,
                    );
                  } finally {
                    resolve();
                  }
                }, 'image/png');
              } else if (typeof canvas.toDataURL === 'function') {
                GSRFileSaver.saveFile(
                  canvas.toDataURL('image/png'),
                  suggestedName,
                ).then(() => resolve());
              } else {
                resolve();
              }
            });
            viewer.render(); // trigger the frame that will compile + upload pending geometry
          })
        );
      } else if (AppState.mapManager) {
        // 2D Map Mode (Native vector SVG rendered to PNG)
        await GSRMapExporter.exportToPng(AppState.mapManager);
      }
    } catch (err) {
      console.error('Error generating map PNG:', err);
      GSRNotices.report('Could not export map PNG.');
    } finally {
      if (btn) {
        btn.innerHTML = originalText;
        btn.removeAttribute('disabled');
      }
    }
  },
};
