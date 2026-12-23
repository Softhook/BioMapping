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
  _collectiveDebounceId: null,
  _contourDebounceId: null,

  /**
   * Render all active tracks on the collective map with contour lines.
   * Throttled at 120 ms so dragging a slider updates live at a steady pace
   * instead of staying frozen until release.
   */
  updateCollectiveMap() {
    if (!AppState.mapManager) return;
    // Street view shares Collective's walks but draws its own map: the same
    // triggers (walks re-analysed, added or removed) refresh it instead.
    if (AppState.viewMode === 'street') {
      Controllers.street?.refresh();
      return;
    }

    // A full collective rebuild supersedes any pending contour-only update.
    if (this._contourDebounceId) {
      clearTimeout(this._contourDebounceId);
      this._contourDebounceId = null;
    }
    if (!this._collectiveDebounceId) {
      this._collectiveDebounceId = setTimeout(() => {
        this._collectiveDebounceId = null;
        this._updateCollectiveMapNow();
      }, 120);
    }
  },

  /**
   * Refresh only the collective contour overlay and isolines (throttled at
   * 60 ms) when contour settings change.
   */
  updateCollectiveContours() {
    if (!AppState.mapManager || AppState.viewMode !== 'collective') return;
    if (this._collectiveDebounceId || this._contourDebounceId) return;
    this._contourDebounceId = setTimeout(() => {
      this._contourDebounceId = null;
      this._updateCollectiveContoursNow();
    }, 60);
  },

  /** Run any queued collective map or contour update right away (on slider release). */
  flushCollectiveMapUpdate() {
    if (this._collectiveDebounceId) {
      this.cancelCollectiveMapUpdate();
      this._updateCollectiveMapNow();
    } else if (this._contourDebounceId) {
      this.cancelCollectiveMapUpdate();
      this._updateCollectiveContoursNow();
    }
  },

  cancelCollectiveMapUpdate() {
    if (this._collectiveDebounceId) {
      clearTimeout(this._collectiveDebounceId);
      this._collectiveDebounceId = null;
    }
    if (this._contourDebounceId) {
      clearTimeout(this._contourDebounceId);
      this._contourDebounceId = null;
    }
  },

  _readCollectiveContourParams() {
    const cc = AppState.contourControls;
    return {
      ...GSRStorage.readContourSliderValues(),
      topographySource: cc.topoSource.value,
      showShadedSurface: cc.showShadedSurface.classList.contains('active'),
      normalizeZScore: cc.normalizeZScore.checked,
    };
  },

  _updateCollectiveContoursNow() {
    if (!AppState.mapManager || AppState.viewMode !== 'collective') return;
    if (
      !AppState.collectiveManager ||
      AppState.collectiveManager.getActiveTracks().length === 0
    ) {
      this._updateCollectiveMapNow();
      return;
    }
    AppState.mapManager.refreshCollectiveContours(
      AppState.collectiveManager,
      this._readCollectiveContourParams(),
    );
  },

  _updateCollectiveMapNow() {
    if (!AppState.mapManager || AppState.viewMode !== 'collective') return;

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

    const contourParams = this._readCollectiveContourParams();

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
