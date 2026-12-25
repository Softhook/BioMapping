// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — export/import/apply-to-all-tracks for GSR+GPS parameter
 * presets. Merged into GSREvents by events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GSRStorage } from './storage.mjs';
import { GSRTrackManager } from './tracks.mjs';

export const PresetEvents = {
  /**
   * Export/import/apply-to-all-tracks for GSR+GPS parameter presets.
   */
  _bindPresetControls() {
    // ── Preset Export / Import Controls ─────────────────────────────────────
    const btnExportPreset = document.getElementById('btnExportPreset');
    if (btnExportPreset) {
      btnExportPreset.addEventListener('click', () => {
        GSRStorage.exportPreset();
      });
    }

    const btnApplyPreset = document.getElementById('btnApplyPreset');
    const presetFileInput = /** @type {HTMLInputElement} */ (
      document.getElementById('presetFileInput')
    );
    if (btnApplyPreset && presetFileInput) {
      btnApplyPreset.addEventListener('click', () => {
        presetFileInput.click();
      });
      presetFileInput.addEventListener('change', (e) => {
        const file = /** @type {HTMLInputElement} */ (e.target).files[0];
        if (file) {
          GSRStorage.importPresetFile(file);
          presetFileInput.value = '';
        }
      });
    }

    const btnApplyActiveToAll = document.getElementById('btnApplyActiveToAll');
    if (btnApplyActiveToAll) {
      btnApplyActiveToAll.addEventListener('click', async () => {
        const tracks = AppState.collectiveManager.tracks;
        const source = AppState.activeTrack;
        if (!tracks || tracks.length === 0 || !source) {
          GSRNotices.warn('No walks loaded to copy settings to.');
          return;
        }
        if (tracks.length < 2) {
          GSRNotices.warn(
            'Only one walk is loaded — nothing else to copy settings to.',
          );
          return;
        }

        const otherCount = tracks.length - 1;
        const targetText =
          otherCount === 1
            ? 'the other loaded walk'
            : `all ${otherCount} other loaded walks`;
        const pronoun = otherCount === 1 ? 'Its' : 'Their';
        const confirmed = await GSRNotices.dialog({
          title: 'Copy Settings to All Walks',
          message: `Copy "${source.name}"'s GSR and GPS settings to ${targetText}? ${pronoun} current custom settings will be overwritten.`,
          buttons: [{ label: 'Copy Settings', value: true, style: 'primary' }],
          dismissLabel: 'Cancel',
          tone: 'warn',
        });
        if (!confirmed) return;

        // Every walk takes a copy of the open walk's settings.
        const activeGsr = source.filterParams;
        const activeGps = source.gpsFilterParams;

        BusyOverlay.run('Copying settings to all walks…', () => {
          tracks.forEach((track) => {
            track.filterParams = JSON.parse(JSON.stringify(activeGsr));
            track.gpsFilterParams = JSON.parse(JSON.stringify(activeGps));
            if (track === source) return; // runAnalysis() below analyses the active walk
            try {
              track.analyzer.analyze(track.filterParams);
            } catch (e) {
              console.warn(`Re-analysing track "${track.name}" failed:`, e);
            }
          });

          // Single-view only (hidden in Collective view, like the presets).
          Controllers.ui?.runAnalysis?.();

          GSRTrackManager.renderTrackList();
        });
      });
    }
  },
};
