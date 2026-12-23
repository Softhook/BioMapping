/**
 * GSRUI — stats panel + detector-dependent control sync. Merged into GSRUI by
 * ui.mjs.
 *
 * Covers the four stat cards (updateStatsPanel), the spatial-data indicator
 * dot, the map-panel auto-collapse for trackless-GPS data, and the small
 * dropdown/label sync jobs that run after every analyze() call (deconv
 * truncation warning, Phasic AUC / graph-view / response-dynamics option
 * availability).
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { AnalyzerTimeFormat } from '../signal/analyzer_time_format.mjs';

export const StatsPanelUI = {
  /**
   * Show/hide the SCR-deconvolution truncation warning (index.html,
   * #deconvTruncationWarning). phasicDeconvTruncated is set by
   * AnalyzerDeconv.runDeconvolutionPipeline() (analyzer_deconv.mjs) whenever matching pursuit hits
   * maxIter before the residual actually converges — a real, possible
   * failure mode: some genuine SCRs left unmodelled, with no other visible
   * sign.
   */
  updateDeconvTruncationWarning() {
    const el = document.getElementById('deconvTruncationWarning');
    if (!el) return;
    // Collective mode runs the same detector on every active track, so any one
    // of them hitting its iteration cap is worth surfacing — not just the one
    // AppState.analyzer currently points at.
    const tracks = this.getActiveViewTracks
      ? this.getActiveViewTracks()
      : AppState.analyzer
        ? [{ analyzer: AppState.analyzer }]
        : [];
    const truncated = tracks.some((t) => t.analyzer?.phasicDeconvTruncated);
    el.style.display = truncated ? '' : 'none';
  },

  /**
   * The Phasic AUC metric is true ISCR only when it integrated the deconvolved
   * driver (analyzer.phasicAUCIsISCR — deconvolution / cvxEDA runs). Reflect
   * that in the graph-view and map-metric dropdown labels; in every other mode
   * it's the phasic-response integral and stays plain "Phasic AUC".
   */
  syncPhasicAUCLabels() {
    const txt = `Phasic AUC${AppState.analyzer?.phasicAUCIsISCR ? ' (ISCR)' : ''}`;
    for (const selId of ['graphView', 'mapColoringMetric']) {
      const opt = document.querySelector(`#${selId} option[value="phasicAUC"]`);
      if (opt) opt.textContent = txt;
    }
  },

  /**
   * The 'phasicDriver' graph view plots analyzer.phasicDriver, which is only
   * populated while a deconvolution or cvxEDA detector is active. Enable the
   * dropdown option only in those modes; if it is the current selection when
   * the user switches to a non-deconvolution detector, drop back to 'signal'
   * so the plot never has to render an empty series. Called from runAnalysis()
   * (after each analyze()) and once at startup.
   */
  syncGraphViewDetectorOptions() {
    const sel = AppState.sliders?.graphView;
    if (!sel) return;
    const opt = sel.querySelector('option[value="phasicDriver"]');
    if (!opt) return;
    const hasDriver = !!(
      AppState.analyzer?.phasicDriver &&
      AppState.analyzer.phasicDriver.length > 0
    );
    opt.disabled = !hasDriver;
    if (!hasDriver) {
      if (AppState.lowerGraphMode === 'phasicDriver') {
        AppState.lowerGraphMode = 'phasic';
      }
      if (sel.value === 'phasicDriver') {
        sel.value = 'signal';
        Controllers.events?.applyGraphView();
      }
    }
  },

  /**
   * Enable or disable a paired `#graphView` and `#mapColoringMetric` option,
   * falling back cleanly to `'signal'` / `'phasic'` / `'gsr'` when disabled.
   * @private
   */
  _syncConditionalOption({ enabled, graphValue, mapValue }) {
    const graphSel =
      AppState.sliders?.graphView ||
      (typeof document !== 'undefined' && document.getElementById('graphView'));
    if (graphSel && typeof graphSel.querySelector === 'function') {
      const opt = graphSel.querySelector(`option[value="${graphValue}"]`);
      if (opt) opt.disabled = !enabled;
      if (!enabled) {
        if (AppState.lowerGraphMode === graphValue) {
          AppState.lowerGraphMode = 'phasic';
        }
        if (graphSel.value === graphValue) {
          graphSel.value = 'signal';
          Controllers.events?.applyGraphView();
        }
      }
    }

    const mapSel = /** @type {HTMLSelectElement} */ (
      typeof document !== 'undefined' &&
        document.getElementById('mapColoringMetric')
    );
    if (mapSel && typeof mapSel.querySelector === 'function') {
      const opt = /** @type {HTMLOptionElement} */ (
        mapSel.querySelector(`option[value="${mapValue}"]`)
      );
      if (opt) opt.disabled = !enabled;
      if (!enabled && mapSel.value === mapValue) {
        mapSel.value = 'gsr';
        if (typeof Event !== 'undefined') {
          mapSel.dispatchEvent(new Event('change'));
        }
      }
    }
  },

  /**
   * The 'motion' graph view and 'motionEffort' map colouring plot Cardputer
   * accelerometer data, which is only present on recordings with motion
   * columns. Disable both options otherwise and fall back cleanly when
   * switching to a non-motion recording.
   */
  syncGraphViewMotionOption() {
    this._syncConditionalOption({
      enabled: !!AppState.analyzer?.hasMotionData,
      graphValue: 'motion',
      mapValue: 'motionEffort',
    });
  },

  /**
   * The 'responseDynamics' graph view and map coloring metric plot the continuous
   * rise-speed factor computed for SparsEDA peaks (see ResponseDynamics).
   * Enable the dropdown option in both #graphView and #mapColoringMetric only when
   * SparsEDA is active; if either is the current selection when the user switches
   * away from SparsEDA, fall back cleanly to 'signal' (graph) or 'gsr' (map).
   */
  syncResponseDynamicsOptions() {
    this._syncConditionalOption({
      enabled: !!(
        AppState.analyzer && AppState.analyzer._driverAlgorithm === 'sparseda'
      ),
      graphValue: 'responseDynamics',
      mapValue: 'responseDynamics',
    });
  },

  _pulseCardRaf: null,
  _pulseCardTimer: null,

  _cancelPendingPulseCard() {
    if (
      this._pulseCardRaf != null &&
      typeof cancelAnimationFrame === 'function'
    ) {
      cancelAnimationFrame(this._pulseCardRaf);
    }
    this._pulseCardRaf = null;
    if (this._pulseCardTimer != null) {
      clearTimeout(this._pulseCardTimer);
      this._pulseCardTimer = null;
    }
  },

  /**
   * Update the four stat cards with current track metrics.
   */
  updateStatsPanel() {
    const a = AppState.analyzer;
    const F = AppState.statFields;

    // No track loaded (e.g. the last one was just deleted): show the same
    // "--" placeholders as a fresh page, not a row of zeros.
    if (!a?.raw?.length) {
      for (const key of [
        'date',
        'startTime',
        'duration',
        'meanSCL',
        'peakCount',
        'peakFreq',
      ]) {
        if (F[key]) F[key].innerText = '--';
      }
      this.clearPulseCard();
      if (F.pulseCard) F.pulseCard.title = '';
      this.updateSpatialDataIndicator();
      return;
    }

    const stats = a.getStats();

    const hasClock = a.recordingStartTime && a.recordingStartTime >= 86400;
    if (F.date) F.date.innerText = hasClock ? a.formatDateUK(0) : '--';
    if (F.startTime)
      F.startTime.innerText = hasClock ? a.formatTimeOnly(0) : '--';
    if (F.duration)
      F.duration.innerText = AnalyzerTimeFormat.durationCompact(stats.duration);
    if (F.meanSCL) F.meanSCL.innerText = `${stats.meanSCL.toFixed(3)} \u03bcS`;
    if (F.peakCount) F.peakCount.innerText = stats.peakCount;
    if (F.peakFreq)
      F.peakFreq.innerText = `${stats.peakFrequency.toFixed(2)}/min`;

    const deferPulse =
      typeof requestAnimationFrame === 'function' &&
      a.raw.length >= 2000 &&
      typeof a.hasHeartRateReady === 'function' &&
      !a.hasHeartRateReady() &&
      AppState.graphView !== 'heartRate';

    if (deferPulse) {
      this.clearPulseCard();
      if (F.pulse) F.pulse.innerText = '…';
      this._pulseCardRaf = requestAnimationFrame(() => {
        this._pulseCardRaf = null;
        this._pulseCardTimer = setTimeout(() => {
          this._pulseCardTimer = null;
          if (AppState.analyzer === a && AppState.viewMode === 'single') {
            this.updatePulseCard(a);
          }
        }, 0);
      });
    } else {
      this.updatePulseCard(a);
    }

    this.updateSpatialDataIndicator();
  },

  /** The Pulse · Steps card back to "--" with no icons. */
  clearPulseCard() {
    this._cancelPendingPulseCard();
    const F = AppState.statFields;
    if (F.pulse) {
      F.pulse.innerText = '--';
      F.pulse.hidden = false;
    }
    if (F.pulseIcon) F.pulseIcon.hidden = true;
    if (F.steps) F.steps.hidden = true;
    if (F.stepsIcon) F.stepsIcon.hidden = true;
  },

  /**
   * The Pulse · Steps card: the typical heart rate (heart icon) and step
   * rate (walker icon) found in the GSR ripple, and (on hover) how much of
   * the recording each was found in. Steps are read where GPS says the
   * walker is moving, the pulse everywhere else. "--" when neither was
   * found, with the reason in the hover text.
   */
  updatePulseCard(a) {
    this._cancelPendingPulseCard();
    const F = AppState.statFields;
    if (!F.pulse) return;
    this.clearPulseCard();
    const s = a?.heartSummary;
    const st = a?.stepSummary;
    const found = s && Number.isFinite(s.bpm) && s.foundSec > 0;
    const stepsFound = st && Number.isFinite(st.bpm) && st.foundSec > 0;
    // Both side by side don't fit a card with "/min" on each: numbers only
    // then (the hover text says a minute).
    const unit = found && stepsFound ? '' : '/min';
    if (found) {
      F.pulse.innerText = `${Math.round(s.bpm)}${unit}`;
      if (F.pulseIcon) F.pulseIcon.hidden = false;
    } else if (stepsFound) {
      F.pulse.hidden = true;
    }
    if (stepsFound && F.steps) {
      F.steps.innerText = `${Math.round(st.bpm)}${unit}`;
      F.steps.hidden = false;
      if (F.stepsIcon) F.stepsIcon.hidden = false;
    }
    if (!s || s.totalSec <= 0) {
      if (F.pulseCard)
        F.pulseCard.title = 'Recording too short to look for a pulse or steps.';
      return;
    }
    const share = (sec) => Math.round((100 * sec) / s.totalSec);
    const lines = [];
    if (found) {
      let line = `Pulse: ${Math.round(s.bpm)} a minute, the typical heart rate from the tiny pulse ripple in the GSR, found in ${share(s.foundSec)}% of the recording`;
      if (s.noSpeedSec > 0) {
        const where =
          s.noSpeedSec >= s.foundSec
            ? 'There was no GPS speed'
            : `There was no GPS speed for ${Math.round((100 * s.noSpeedSec) / s.foundSec)}% of it`;
        line += `. ${where}, so walking can't be ruled out: if you were walking indoors, this may be your steps`;
      }
      lines.push(`${line}.`);
    } else {
      lines.push(
        'Pulse: none clear. It only shows when sitting still with a steady contact.',
      );
    }
    if (stepsFound) {
      if (st.source === 'motion') {
        const countPart =
          st.stepCount > 0 ? ` (${st.stepCount.toLocaleString()} steps)` : '';
        const stepShare = Math.min(
          100,
          Math.round((100 * st.foundSec) / (st.totalSec || s.totalSec)),
        );
        lines.push(
          `Steps: ${Math.round(st.bpm)} a minute${countPart}, from the motion sensor, walking for ${stepShare}% of the recording.`,
        );
      } else {
        lines.push(
          `Steps: ${Math.round(st.bpm)} a minute, the typical step rate from the footstep ripple in the GSR, found in ${share(st.foundSec)}% of the recording (only where GPS says you were moving).`,
        );
      }
    } else if (st?.source === 'motion') {
      lines.push('Steps: none detected by the motion sensor.');
    } else if (s.movingSec > 0) {
      lines.push(
        `Steps: none clear in the ${Math.round(s.movingSec / 60)} min GPS says you were moving.`,
      );
    } else {
      lines.push('Steps: no GPS speed showing you were moving.');
    }
    if (F.pulseCard) F.pulseCard.title = lines.join('\n');
  },

  /**
   * Reflects whether spatial data (OSM retrieval) is present in the
   * "Spatial Data" stat card, as a green/grey dot rather than text:
   *   - Single-track mode: green if the active track is enriched, grey
   *     otherwise.
   *   - Collective mode: green only if EVERY active track is enriched.
   *     Grey if none are, or if it's a mix of enriched/not — a partial
   *     state isn't "green" since not all shown structures/metrics would
   *     actually have spatial data behind them.
   * Called after a fresh analysis run (updateStatsPanel) and immediately
   * after enrichment completes/changes (refreshOsmControls) so it never
   * lags behind the actual analyzer.isEnriched state(s).
   */
  updateSpatialDataIndicator() {
    const el = AppState.statFields?.spatialData;
    if (!el) return;

    let allEnriched;
    if (AppState.viewMode === 'collective') {
      const tracks = AppState.collectiveManager
        ? AppState.collectiveManager.getActiveTracks()
        : [];
      allEnriched =
        tracks.length > 0 && tracks.every((t) => t.analyzer?.isEnriched);
    } else {
      allEnriched = !!AppState.analyzer?.isEnriched;
    }

    el.innerText = '●'; // ● — a plain coloured dot, no wording needed
    el.style.color = allEnriched ? 'var(--success)' : 'var(--text-muted)';

    const tooltip = allEnriched
      ? 'Spatial data retrieved'
      : !this.hasActiveSpatialData()
        ? AppState.viewMode === 'collective'
          ? 'No GPS data in active walks'
          : 'No GPS data in this recording'
        : AppState.viewMode === 'collective'
          ? 'Spatial data missing for one or more active tracks'
          : 'Spatial data not retrieved';

    // Put the title on the whole card, not just the dot glyph — the dot
    // is only a few pixels wide, so hovering it precisely enough to see
    // the tooltip was fiddly. The card is a much larger, easier target.
    const card = AppState.statFields.spatialDataCard;
    if (card) {
      card.title = tooltip;
    } else {
      el.title = tooltip; // fallback if the card element isn't wired up
    }
  },

  /**
   * True when the open walk (Single view) or at least one active walk
   * (Collective / Street) has GPS coordinates.
   * @param {object} [track]
   */
  hasActiveSpatialData(track) {
    const hasGps = (a) =>
      !!a && (a.hasSpatialData || a.raw?.some((d) => d.hasGps));
    const allWalks =
      AppState.viewMode === 'collective' || AppState.viewMode === 'street';
    return allWalks
      ? (AppState.collectiveManager?.getActiveTracks() ?? []).some((t) =>
          hasGps(t.analyzer),
        )
      : hasGps((track || AppState.activeTrack)?.analyzer ?? AppState.analyzer);
  },

  /**
   * Shut the map panel by itself when there is nothing to put on it (no GPS
   * in the open walk, or in any walk in Collective and Street views), and
   * open it again once there is, unless the person shut it by hand
   * (the map's collapse button clears the flag). With no walks loaded there
   * is nothing to judge, so the map stays as it is. The map and graph
   * re-measure themselves as the panel changes size (GSRLayoutManager).
   *
   * @param {object} [track] - the walk to judge in Single view (default: the
   *   open one)
   */
  syncMapPanelForSpatialData(track) {
    const mapPanel = document.getElementById('mapPanel');
    if (!mapPanel) return;
    if (!AppState.collectiveManager?.tracks.length) {
      if (mapPanel.dataset.autoCollapsedNoSpatial === 'true') {
        mapPanel.classList.remove('collapsed');
        delete mapPanel.dataset.autoCollapsedNoSpatial;
      }
      return;
    }

    const hasSpatial = this.hasActiveSpatialData(track);

    if (!hasSpatial) {
      if (mapPanel.closest?.('.panel-fullscreen-overlay')) {
        Controllers.layoutManager?.exitAllPanelFullscreen?.();
      }
      if (!mapPanel.classList.contains('collapsed')) {
        mapPanel.dataset.autoCollapsedNoSpatial = 'true';
        mapPanel.classList.add('collapsed');
      }
      Controllers.mediaUi?.onMapCollapseChange?.(true);
    } else if (mapPanel.dataset.autoCollapsedNoSpatial === 'true') {
      mapPanel.classList.remove('collapsed');
      delete mapPanel.dataset.autoCollapsedNoSpatial;
      Controllers.mediaUi?.onMapCollapseChange?.(false);
    }
  },
};
