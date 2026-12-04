// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSREvents — GSR filter sliders, alternative-detector toggles, gait filter,
 * graph-view selector. Merged into GSREvents by events.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { GSR_SLIDER_DEFS } from './events_slider_defs.mjs';

export const GsrAnalysisEvents = {
  /**
   * GSR filter sliders, alternative-detector toggles, gait filter, graph-view selector.
   */
  _bindGsrAnalysisControls() {
    const S = AppState.sliders;

    // ── GSR slider bindings ──────────────────────────────────────────────────
    GSR_SLIDER_DEFS.forEach((d) => {
      this.bindGsrSlider(d.id, d.labelId, d.suffix, {
        hotspotOnly: d.id === 'hotspotPercentile',
        peaksOnly:
          d.id === 'peakThreshold' ||
          d.id === 'minPeakQuality' ||
          d.id === 'shapeMinSnr',
      });
    });

    S.tonicMethod.addEventListener('change', () => {
      this.updateTonicMethodLayout(false); // may reset the window slider
      this.gsrSettingChanged();
    });

    // ── Alternative-detector toggles (Prominence / Deconv / SparsEDA / cvxEDA) ──
    // Mutually exclusive: analyze() only ever runs one detector, so turning one
    // alternative ON forces the others OFF (setting .checked in code does not
    // re-fire 'change', so no loop). Turning all OFF drops back to the
    // Trough-to-Peak (full-scan) detector, whose box then re-ticks. Each re-runs the full pipeline.
    const detectorToggles = [
      'usePeakProminence',
      'useDeconvolution',
      'useSparsEDA',
      'useCvxEDA',
    ];
    detectorToggles.forEach((id) => {
      if (!S[id]) return;
      S[id].addEventListener('change', () => {
        if (S[id].checked) {
          detectorToggles.forEach((other) => {
            if (other !== id && S[other]) S[other].checked = false;
          });
        }
        this.syncDetectorDependentControls();
        BusyOverlay.run('Re-analysing…', () => this.gsrSettingChanged());
      });
    });

    // Trough-to-Peak (full-scan) is on exactly when every alternative is off. Ticking it turns
    // the alternatives off; unticking it is refused, since some detector must
    // be running — pick another detector to switch away from it.
    if (S.useFullScanDetector) {
      S.useFullScanDetector.addEventListener('change', () => {
        if (!S.useFullScanDetector.checked) {
          S.useFullScanDetector.checked = true;
          return;
        }
        detectorToggles.forEach((id) => {
          if (S[id]) S[id].checked = false;
        });
        this.syncDetectorDependentControls();
        BusyOverlay.run('Re-analysing…', () => this.gsrSettingChanged());
      });
    }
    this.syncDetectorDependentControls(); // initial state

    // ── Gait filter toggle (Linkwitz-Riley LR4 gait filter) ──
    if (S.useGaitFilter) {
      S.useGaitFilter.addEventListener('change', () =>
        this.gsrSettingChanged(),
      );
    }

    // ── Disconnect repair toggle (straight-line bridge over cuff dropouts) ──
    if (S.repairGsrDisconnects) {
      S.repairGsrDisconnects.addEventListener('change', () =>
        this.gsrSettingChanged(),
      );
    }

    // ── Graph view selector ─────────────────────────────────────────────────
    // Rendering-only setting (no re-analysis needed). One dropdown picks the
    // whole plot: 'signal' or a single derived metric. Choosing a metric view
    // also arms it as lowerGraphMode. The Raw/Filtered/Tonic/Phasic curve
    // toggles are only meaningful in 'signal' view, so hide them otherwise.
    if (S.graphView) {
      this.applyGraphView();
      S.graphView.addEventListener('change', () => this.applyGraphView());
    }
  },
};
