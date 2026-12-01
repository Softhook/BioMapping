/**
 * GSRUI — collective (multi-track) map trigger. Merged into GSRUI by ui.mjs.
 *
 * updateCollectiveMap() debounces rapid callers (slider drag, track toggles)
 * before _updateCollectiveMapNow() reads the contour controls, renders the
 * collective surface via AppState.mapManager, and refreshes the aggregate
 * stat cards.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { AnalyzerTimeFormat } from '../signal/analyzer_time_format.mjs';
import { GSRStorage } from './storage.mjs';
import { StatsPanelUI } from './ui_stats_panel.mjs';

export const CollectiveMapUI = {
  /**
   * Render all active tracks on the collective map with contour lines.
   * Debounced at 150 ms to avoid redundant recalculation during slider drag.
   */
  updateCollectiveMap() {
    if (!AppState.mapManager) return;
    // Street view shares Collective's walks but draws its own map: the same
    // triggers (walks re-analysed, added or removed) refresh it instead.
    if (AppState.viewMode === 'street') {
      Controllers.street?.refresh();
      return;
    }

    // Debounce: coalesce rapid calls (slider drag, multiple track toggles)
    if (this._collectiveDebounceId) {
      clearTimeout(this._collectiveDebounceId);
    }
    this._collectiveDebounceId = setTimeout(() => {
      this._collectiveDebounceId = null;
      this._updateCollectiveMapNow();
    }, 150);
  },

  cancelCollectiveMapUpdate() {
    if (this._collectiveDebounceId) {
      clearTimeout(this._collectiveDebounceId);
      this._collectiveDebounceId = null;
    }
  },

  _updateCollectiveMapNow() {
    if (!AppState.mapManager || AppState.viewMode === 'street') return;

    if (
      !AppState.collectiveManager ||
      AppState.collectiveManager.getActiveTracks().length === 0
    ) {
      AppState.mapManager.clearCollectiveLayers();
      const F0 = AppState.statFields;
      if (F0.duration) F0.duration.innerText = '--';
      if (F0.meanSCL) F0.meanSCL.innerText = '--';
      if (F0.peakCount) F0.peakCount.innerText = '--';
      if (F0.peakFreq) F0.peakFreq.innerText = '--';
      StatsPanelUI.clearPulseCard();
      return;
    }

    const cc = AppState.contourControls;
    const contourParams = {
      ...GSRStorage.readContourSliderValues(),
      topographySource: cc.topoSource.value,
      showShadedSurface: cc.showShadedSurface.classList.contains('active'),
      normalizeZScore: cc.normalizeZScore.checked,
    };

    // Every walk is shown at the project's one Response delay.
    AppState.mapManager.renderCollectiveData(
      AppState.collectiveManager,
      contourParams,
    );

    // Pooled over the walks' connected rows only (getStats leaves out the
    // stretches where the sensor was disconnected). Duration shown is the
    // full recording time; the peak rate is per connected minute.
    let totalDur = 0,
      totalOnDur = 0,
      totalPeaks = 0,
      sumSCL = 0,
      sclCount = 0;

    (AppState.collectiveManager?.getActiveTracks() || []).forEach((track) => {
      const stats = track.analyzer.getStats();
      totalDur += stats.duration;
      totalOnDur += stats.connectedDuration;
      totalPeaks += stats.peakCount;
      sumSCL += stats.meanSCL * stats.connectedSamples;
      sclCount += stats.connectedSamples;
    });

    const meanSCL = sclCount > 0 ? sumSCL / sclCount : 0;
    const meanPeakFreq = totalOnDur > 0 ? totalPeaks / (totalOnDur / 60.0) : 0;

    const F = AppState.statFields;
    if (F.date) F.date.innerText = '--';
    if (F.startTime) F.startTime.innerText = '--';
    if (F.duration)
      F.duration.innerText = AnalyzerTimeFormat.durationCompact(totalDur);
    if (F.meanSCL) F.meanSCL.innerText = `${meanSCL.toFixed(3)} \u03bcS`;
    if (F.peakCount) F.peakCount.innerText = totalPeaks;
    if (F.peakFreq) F.peakFreq.innerText = `${meanPeakFreq.toFixed(2)}/min`;
    // Pulse and steps are per recording only.
    StatsPanelUI.clearPulseCard();
    if (F.pulseCard)
      F.pulseCard.title =
        'Pulse and steps are shown for one recording at a time';
  },
};
