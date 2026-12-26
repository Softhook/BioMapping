/**
 * GSREvents — DOM element caching, event binding and UI initialisation: all
 * the slider / button / toggle wiring. Each topic lives in its own
 * events_*.mjs file; GSREvents below merges them into one object.
 *
 * The slider value-label tables (events_slider_defs.mjs) are used both by the
 * bind* handlers (label updates during a drag) and by initializeLabels()
 * (initial paint + post-preset resync), so the two can't drift apart.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRLayoutManager } from '../core/layout_manager.mjs';
import { EnrichmentEvents } from './events_enrichment.mjs';
import { EnvironmentalDashboardEvents } from './events_environmental_dashboard.mjs';
import { FileExportEvents } from './events_file_export.mjs';
import { GpsEvents } from './events_gps.mjs';
import { GsrAnalysisEvents } from './events_gsr_analysis.mjs';
import { MapPanelEvents } from './events_map_panel.mjs';
import { ModalEvents } from './events_modals.mjs';
import { PresetEvents } from './events_presets.mjs';
import {
  CONTOUR_SLIDER_DEFS,
  GPS_SLIDER_DEFS,
  GRAPH_BAND_TOGGLE_DEFS,
  GSR_SLIDER_DEFS,
} from './events_slider_defs.mjs';
import { SurfaceSwitcherEvents } from './events_surface_switcher.mjs';
import { TimelineEvents } from './events_timeline.mjs';
import { ViewSwitcherEvents } from './events_view_switcher.mjs';
import { DETECTOR_TOGGLE_KEYS, GSRStorage } from './storage.mjs';

export const GSREvents = {
  ...GsrAnalysisEvents,
  ...TimelineEvents,
  ...FileExportEvents,
  ...GpsEvents,
  ...MapPanelEvents,
  ...PresetEvents,
  ...EnrichmentEvents,
  ...EnvironmentalDashboardEvents,
  ...SurfaceSwitcherEvents,
  ...ViewSwitcherEvents,
  ...ModalEvents,

  /**
   * Safe DOM lookup — warns on missing elements without crashing.
   */
  _id(id) {
    const el = document.getElementById(id);
    if (!el) console.warn(`GSR Map Analyzer: DOM element #${id} not found.`);
    return el;
  },

  /**
   * Cache all frequently-accessed DOM elements into AppState.
   */
  cacheDOMElements() {
    AppState.fileInput = GSREvents._id('fileInput');
    AppState.dropZone = GSREvents._id('dropZone');
    AppState.tableBody = document.querySelector('#peaksTable tbody');

    // Sliders & Selection inputs
    const sliderKeys = [
      'medianSize',
      'lpfWindow',
      'tonicWindow',
      'tonicMethod',
      'peakThreshold',
      'minPeakQuality',
      'hotspotPercentile',
      'shapeMinSnr',
      'gpsMaxHdop',
      'gpsMaxSpeed',
      'gpsRDP',
      'gpsTrackWeight',
      'responseDelay',
      'gpsSnapRadius',
      'placeMergeDistance',
      'maxArousalPlaces',
      'minPlaceWalks',
      'graphView',
      'useFullScanDetector',
      'useDeconvolution',
      'useSparsEDA',
      'usePeakProminence',
      'useCvxEDA',
      'useGaitFilter',
      'repairGsrDisconnects',
    ];
    for (const key of sliderKeys) {
      AppState.sliders[key] = GSREvents._id(key);
    }

    // Stats display text elements
    const statKeys = {
      date: 'statDate',
      startTime: 'statStartTime',
      duration: 'statDuration',
      meanSCL: 'statMeanSCL',
      peakCount: 'statPeakCount',
      peakFreq: 'statPeakFreq',
      pulse: 'statPulse',
      pulseCard: 'statPulseCard',
      pulseIcon: 'statPulseIcon',
      steps: 'statSteps',
      stepsIcon: 'statStepsIcon',
      spatialData: 'statSpatialData',
      spatialDataCard: 'statSpatialDataCard',
    };
    for (const [key, id] of Object.entries(statKeys)) {
      AppState.statFields[key] = GSREvents._id(id);
    }

    // Contour controls (used in collective map). Each control's id is its
    // key, except the shaded-surface toggle in the map header.
    AppState.contourControls = {};
    for (const key of GSRStorage.CONTOUR_KEYS) {
      AppState.contourControls[key] = GSREvents._id(
        key === 'showShadedSurface' ? 'btnToggleMapSurface' : key,
      );
    }
  },

  /**
   * Bind a collapse button to toggle the `.collapsed` class on its card.
   * Optional onToggle(collapsed) lets a caller react to the new state (see the
   * gsrPanel binding in events_map_panel.mjs).
   */
  bindCollapseButton(btnId, cardId, onToggle) {
    const btn = GSREvents._id(btnId);
    const card = GSREvents._id(cardId);
    if (!btn || !card) return;
    const inSidebar = card.classList.contains('control-card');
    const what = inSidebar ? '' : ' Panel';
    const sync = () => {
      const collapsed = card.classList.contains('collapsed');
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = `${collapsed ? 'Expand' : 'Collapse'}${what}`;
    };
    sync();
    // Other code opens and shuts cards too, by their class.
    new MutationObserver(sync).observe(card, {
      attributes: true,
      attributeFilter: ['class'],
    });
    btn.addEventListener('click', () => {
      const collapsed = card.classList.toggle('collapsed');
      if (onToggle) onToggle(collapsed);
    });
    // In the sidebar the whole heading opens and shuts its card.
    const heading = inSidebar ? btn.closest('h2') : null;
    if (heading) {
      heading.classList.add('collapsible-header');
      heading.addEventListener('click', (e) => {
        const target = /** @type {HTMLElement} */ (e.target);
        if (!target.closest('button')) btn.click();
      });
    }
  },

  /**
   * Bind clickable `<th class="sortable">` headers on a results table to the
   * matching GSRUI sort handler. Used by the SCR Events, Correlation Matrix,
   * Road Arousal and Junctions tables — identical wiring, only the table id
   * and handler differ.
   */
  bindTableSort(tableId, sortMethod) {
    const table = document.getElementById(tableId);
    if (!table) return;
    /** @type {NodeListOf<HTMLElement>} */ (
      table.querySelectorAll('thead th.sortable')
    ).forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        if (
          col &&
          Controllers.ui &&
          typeof Controllers.ui[sortMethod] === 'function'
        ) {
          Controllers.ui[sortMethod](col);
        }
      });
    });
  },

  /**
   * Wrap fn so repeated calls collapse into one trailing-edge call per
   * animation frame. A slider's native 'input' event can fire far more often
   * than the screen actually repaints during a drag, and the work behind
   * these sliders (analyzer.analyze() / the GPS Kalman pipeline, followed by
   * mapManager.clearMap() + a full Leaflet layer rebuild) is heavy enough
   * that running it on every single tick makes dragging feel sluggish. This
   * keeps the label/dim updates instant (callers do those synchronously,
   * outside the wrapped fn) while capping the expensive re-render to once
   * per frame.
   */
  rafCoalesce(fn) {
    let scheduled = false;
    let lastArgs;
    return (...args) => {
      lastArgs = args;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        fn(...lastArgs);
      });
    };
  },

  /**
   * Update the dimmed state of a slider-group based on whether the slider is off.
   */
  updateFilterDim(slider) {
    const group = slider.closest('.slider-group');
    if (!group) return;
    const def = GSREvents._sliderDef(slider.id);
    const val = parseFloat(slider.value);
    const isOff = def?.offAt !== undefined ? val <= def.offAt : val === 0;
    group.classList.toggle('filter-off', isOff);
  },

  /**
   * Show the Snap Radius slider only while "Snap to Roads & Trails" is checked.
   * Called on setup, from the toggle handler, and after settings restore.
   */
  updateSnapRadiusVisibility() {
    const toggle = /** @type {HTMLInputElement} */ (
      document.getElementById('gpsSnapToRoads')
    );
    const group = document.getElementById('snapRadiusGroup');
    if (group) group.style.display = toggle?.checked ? '' : 'none';
  },

  /**
   * Look up a slider descriptor by element id across the GSR / GPS / contour
   * tables. Lets the few bespoke binding blocks (snap radius, response delay,
   * arousal-places merge) pull their formatter from the same source as
   * initializeLabels() instead of re-declaring it inline.
   */
  _sliderDef(id) {
    return (
      GSR_SLIDER_DEFS.find((d) => d.id === id) ||
      GPS_SLIDER_DEFS.find((d) => d.id === id) ||
      CONTOUR_SLIDER_DEFS.find((d) => d.id === id)
    );
  },

  /**
   * Render a GSR slider's value label: "off" at 0, otherwise the value with its
   * unit suffix. Decimal places match the slider's own step ("0.005" → 3 dp,
   * "0.1" → 1 dp, "1" → 0 dp), so every reachable value shows exactly. Shared
   * by bindGsrSlider (live drag) and initializeLabels (initial / post-preset)
   * so they agree.
   */
  _gsrLabelText(slider, suffix) {
    const val = parseFloat(slider.value);
    const decimals = (String(slider.step).split('.')[1] || '').length;
    return val === 0 ? 'off' : val.toFixed(decimals) + suffix;
  },

  /**
   * Shared range-slider binder. On every `input` it updates the value label
   * and the filter-off dim state and calls `save`, so the saved setting is
   * never a frame behind the slider; the heavier `onCommit` (re-analyse,
   * redraw) then runs once per animation frame.
   */
  bindRangeSlider(id, labelId, formatSlider, save, onCommit) {
    const slider = /** @type {HTMLInputElement} */ (
      document.getElementById(id)
    );
    if (!slider) return;
    const label = document.getElementById(labelId);
    const runHeavyWork = GSREvents.rafCoalesce(onCommit);
    slider.addEventListener('input', () => {
      if (label) label.innerText = formatSlider(slider);
      GSREvents.updateFilterDim(slider);
      save();
      runHeavyWork();
    });
  },

  /**
   * A GSR control other than a slider changed (a dropdown or tick box): the
   * open walk takes the new setting and is analysed again.
   */
  gsrSettingChanged() {
    Controllers.trackManager?.saveActiveTrackParams();
    Controllers.ui?.runAnalysis();
  },

  /**
   * Bind a GSR slider: saved into the open walk, which is then analysed again.
   * Shows "off" when value is 0 and dims the slider group.
   *
   * @param {string} id
   * @param {string} labelId
   * @param {string} suffix
   * @param {{peaksOnly?: boolean, hotspotOnly?: boolean}} [opts]
   */
  bindGsrSlider(
    id,
    labelId,
    suffix,
    { peaksOnly = false, hotspotOnly = false } = {},
  ) {
    GSREvents.bindRangeSlider(
      id,
      labelId,
      (slider) => GSREvents._gsrLabelText(slider, suffix),
      () => Controllers.trackManager?.saveActiveTrackParams(),
      () => {
        if (hotspotOnly) {
          Controllers.ui.updateHotspotRatio();
        } else {
          Controllers.ui.runAnalysis({ tableLater: true, peaksOnly });
        }
      },
    );
    if (hotspotOnly) return;
    // Let go of the slider: the events table catches up at once. A frame
    // later, so it follows the re-analysis of the last step, which runs on
    // the frame queued before this one. Holding an arrow key fires change
    // on every key repeat, so defer the flush until keyup/blur there.
    const slider = document.getElementById(id);
    if (!slider) return;
    let keyHeld = false;
    const flushNextFrame = () =>
      requestAnimationFrame(() => Controllers.ui?.flushPeaksTable?.());
    slider.addEventListener('keydown', (e) => {
      if (/^(Arrow|Page|Home$|End$)/.test(e.key)) {
        keyHeld = true;
      }
    });
    const clearKeyHeld = () => {
      keyHeld = false;
    };
    slider.addEventListener('mousedown', clearKeyHeld);
    slider.addEventListener('pointerdown', clearKeyHeld);
    slider.addEventListener('keyup', () => {
      if (!keyHeld) return;
      keyHeld = false;
      flushNextFrame();
    });
    slider.addEventListener('blur', () => {
      if (!keyHeld) return;
      keyHeld = false;
      flushNextFrame();
    });
    slider.addEventListener('change', () => {
      if (!keyHeld) flushNextFrame();
    });
  },

  /**
   * Bind a GPS slider: saved into the open walk, whose map is then redrawn.
   * Dims the slider group when value is 0 (off).
   */
  bindGpsSlider(id, labelId, fmt) {
    GSREvents.bindRangeSlider(
      id,
      labelId,
      (slider) => fmt(parseFloat(slider.value)),
      () => Controllers.trackManager?.saveActiveGpsParams(),
      () => {
        Controllers.ui.rerenderMap();
      },
    );
  },

  /**
   * Save a moved Arousal Places slider. In Collective view the value is
   * Collective view's own setting and no walk's is touched; in Single view it
   * belongs to the open walk only.
   */
  saveArousalPlacesSetting() {
    if (AppState.viewMode === 'collective') {
      GSRStorage.saveCollectivePlaces();
    } else {
      Controllers.trackManager?.saveActiveGpsParams();
    }
  },

  /**
   * Bind an Arousal Places slider: triggers a scoped refreshArousalPlaces()
   * rather than a full rerenderMap(), leaving path/peak/hotspot/contour layers alone.
   */
  bindArousalPlacesSlider(id, labelId, fmt) {
    GSREvents.bindRangeSlider(
      id,
      labelId,
      (slider) => fmt(parseFloat(slider.value)),
      () => GSREvents.saveArousalPlacesSetting(),
      () => {
        const mm = AppState.mapManager;
        if (mm) {
          mm.refreshArousalPlaces();
        } else {
          Controllers.ui.rerenderMap();
        }
      },
    );
  },

  /**
   * Reconfigure the Tonic Baseline Window slider (range, default, help text)
   * for the selected baseline method.
   */
  updateTonicMethodLayout(isInitial = false) {
    const S = AppState.sliders;
    if (!S?.tonicMethod) return;

    const method = S.tonicMethod.value;
    const slider = /** @type {HTMLInputElement} */ (
      document.getElementById('tonicWindow')
    );
    const rec = document.getElementById('tonicWindowRec');
    const help = document.getElementById('tonicWindowHelp');
    const label = document.getElementById('valTonicWindow');

    let min, max, defVal, recLeft, recWidth, helpText;

    if (method === 'percentile') {
      min = 5;
      max = 45;
      defVal = 15;
      recLeft = '12.5%';
      recWidth = '50%';
      helpText =
        'Wider windows isolate baseline from peaks. <strong>Recommended:</strong> 10–30 s.';
    } else if (method === 'median') {
      min = 10;
      max = 60;
      defVal = 30;
      recLeft = '20%';
      recWidth = '50%';
      helpText =
        'Robust median window to exclude peaks. <strong>Recommended:</strong> 20–45 s.';
    } else {
      // 'lpf' / 'ema'
      min = 15;
      max = 90;
      defVal = 45;
      recLeft = '20%';
      recWidth = '40%';
      helpText =
        'Low-pass equivalent window for EMA smoothing. <strong>Recommended:</strong> 30–60 s.';
    }

    if (slider) {
      slider.min = min;
      slider.max = max;
      const currVal = parseFloat(slider.value);
      if (!isInitial || isNaN(currVal) || currVal < min || currVal > max) {
        slider.value = defVal;
      }
      if (label) {
        label.innerText = GSREvents._gsrLabelText(slider, ' s');
      }
    }
    if (rec) {
      rec.style.left = recLeft;
      rec.style.width = recWidth;
    }
    if (help) {
      help.innerHTML = helpText;
    }
  },

  _clearGraphScrub(source = null) {
    AppState.mouseOverCanvas = false;
    AppState.hoveredIndex = -1;
    if (!source || AppState.scrubSource === source) AppState.scrubSource = null;
    AppState.emit('scrub', source ? { clear: true, source } : { clear: true });
  },

  /**
   * Grey out (and disable) controls the active detector ignores:
   * - cvxEDA re-estimates the tonic baseline jointly with the phasic fit and
   *   overwrites whatever the Baseline Method produced, so that dropdown and
   *   the Tonic Baseline Window slider are inert. Every other mode — including
   *   the matching-pursuit deconvolution path, which still subtracts this
   *   baseline — leaves them live.
   * - The Prominence detector applies no SNR gate, so Min SNR is inert there.
   * Also ticks the Trough-to-Peak box exactly when no alternative detector is on —
   * it is display-only (not a saved param): full-scan is what analyze() runs
   * when every alternative is off.
   */
  syncDetectorDependentControls() {
    const S = AppState.sliders;
    if (!S?.tonicMethod) return;
    if (S.useFullScanDetector) {
      S.useFullScanDetector.checked = !DETECTOR_TOGGLE_KEYS.some(
        (key) => S[key]?.checked,
      );
    }
    const jointTonic = !!S.useCvxEDA?.checked;

    S.tonicMethod.disabled = jointTonic;
    const win = /** @type {HTMLInputElement} */ (
      document.getElementById('tonicWindow')
    );
    if (win) win.disabled = jointTonic;

    const methodGroup = document.getElementById('tonicMethodGroup');
    const winGroup = document.getElementById('tonicWindowGroup');
    if (methodGroup) methodGroup.classList.toggle('ctrl-inert', jointTonic);
    if (winGroup) winGroup.classList.toggle('ctrl-inert', jointTonic);

    const note = document.getElementById('tonicMethodHelp');
    if (note) note.hidden = !jointTonic;

    const noSnrGate = !!S.usePeakProminence?.checked;
    const snr = /** @type {HTMLInputElement} */ (
      document.getElementById('shapeMinSnr')
    );
    if (snr) {
      snr.disabled = noSnrGate;
      snr.closest('.slider-group')?.classList.toggle('ctrl-inert', noSnrGate);
    }
  },

  /**
   * Apply the current #graphView selection: mirror it into AppState.graphView
   * (and arm it as lowerGraphMode when it's a metric view), show the
   * Raw/Filtered/Tonic/Phasic layer buttons only in 'signal' view, and redraw.
   * Called on 'change', once at wire-up, and by
   * GSRUI.syncGraphViewDetectorOptions() when it forces the selection back to
   * 'signal' after the driver series goes away.
   */
  applyGraphView() {
    const S = AppState.sliders;
    if (!S?.graphView) return;
    const v = S.graphView.value;
    AppState.graphView = v;
    if (v !== 'signal') AppState.lowerGraphMode = v;
    const showLayerBtns = v === 'signal';
    for (const id of [
      'btnToggleRaw',
      'btnToggleFiltered',
      'btnToggleTonic',
      'btnTogglePhasic',
    ]) {
      const b = document.getElementById(id);
      if (b) b.style.display = showLayerBtns ? '' : 'none';
    }
    // These two views draw no hotspots. Peaks stays: it also switches the
    // marks in the overview strip under the graph.
    const hotspotsBtn = document.getElementById('btnToggleHotspots');
    if (hotspotsBtn) {
      const noHotspots = v === 'motion' || v === 'heartRate';
      hotspotsBtn.style.display = noHotspots ? 'none' : '';
    }
    redraw();
  },

  /**
   * Wire up all UI event listeners (sliders, file drop, buttons, toggles, panels).
   */
  setupEventListeners() {
    this._bindGsrAnalysisControls();
    this._bindTimelineControls();
    this._bindFileAndExportControls();
    this.bindCollapseButton('btnMediaCollapse', 'mediaCard');
    Controllers.mediaUi?.init();
    this._bindGpsControls();
    this._bindMapPanelControls();
    this._bindPresetControls();
    this._bindEnrichmentControls();
    this._bindEnvironmentalDashboardControls();
    this._bindModalControls();

    // ── Centralised Layout & Fullscreen Management ───────────────────────────
    GSRLayoutManager.init();
  },

  /**
   * Dim and disable the Surface Opacity slider while the shaded surface layer is off.
   * @param {boolean} [on]
   */
  syncSurfaceOpacityInertState(
    on = !!document
      .getElementById('btnToggleMapSurface')
      ?.classList.contains('active'),
  ) {
    const opacityGroup = document.getElementById('surfaceOpacityGroup');
    if (opacityGroup) opacityGroup.classList.toggle('ctrl-inert', !on);
    const opacityInput = /** @type {HTMLInputElement|null} */ (
      document.getElementById('surfaceOpacity')
    );
    if (opacityInput) opacityInput.disabled = !on;
  },

  /**
   * Peak Preservation has no effect when the collective surface's topography
   * source is Peak Arousal Hotspots (see generateContourSurface()'s
   * `topographySource !== 'peaks'` gate) — hide it entirely rather than
   * leaving an inert control on screen.
   */
  updatePeakPreservationInertState() {
    const topoSource = /** @type {HTMLSelectElement} */ (
      document.getElementById('topoSource')
    );
    const group = document.getElementById('peakPreservationGroup');
    if (!topoSource || !group) return;
    group.style.display = topoSource.value === 'peaks' ? 'none' : '';
  },

  /**
   * Initialize control labels to match current slider values.
   */
  initializeLabels() {
    // GSR value labels (shared "off"/decimals/suffix rule — see _gsrLabelText).
    for (const d of GSR_SLIDER_DEFS) {
      const slider = document.getElementById(d.id);
      const label = document.getElementById(d.labelId);
      if (slider && label)
        label.innerText = GSREvents._gsrLabelText(slider, d.suffix);
    }

    // Initial tonic method layout and visibility setup (preserving saved settings value)
    GSREvents.updateTonicMethodLayout(true);

    const syncFormattedLabels = (defs) => {
      for (const d of defs) {
        const slider = /** @type {HTMLInputElement} */ (
          document.getElementById(d.id)
        );
        const label = document.getElementById(d.labelId);
        if (slider && label) label.innerText = d.fmt(parseFloat(slider.value));
      }
    };

    // GPS value labels (per-slider formatter from GPS_SLIDER_DEFS).
    syncFormattedLabels(GPS_SLIDER_DEFS);

    // Snap Radius slider is only shown while road-snapping is enabled
    GSREvents.updateSnapRadiusVisibility();

    // Sync graph background-band overlay checkboxes (OSM context, NDVI, EM Fog)
    for (const { id, stateKey } of GRAPH_BAND_TOGGLE_DEFS) {
      const toggle = /** @type {HTMLInputElement} */ (
        document.getElementById(id)
      );
      if (toggle) toggle.checked = !!AppState[stateKey];
    }

    // Contour Settings Labels & Visibility Setup
    const C = AppState.contourControls;
    if (C?.gridResolution) {
      syncFormattedLabels(CONTOUR_SLIDER_DEFS);

      GSREvents.syncSurfaceOpacityInertState();

      GSREvents.updatePeakPreservationInertState();
    }

    // Sync dim state for all sliders across all control cards
    document.querySelectorAll('input[type="range"]').forEach((slider) => {
      GSREvents.updateFilterDim(slider);
    });
  },
};

Controllers.events = GSREvents;
