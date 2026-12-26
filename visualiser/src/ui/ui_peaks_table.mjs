/**
 * GSRUI — peak events table. Merged into GSRUI by ui.mjs.
 *
 * Covers per-peak label editing (table + map-popup + live-typing sync),
 * focusing/zooming the timeline and active map surface to a peak, exclusion
 * toggling, and building/sorting the #peaksTable rows.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { getQualityColor, getQualityLabel } from '../render/renderer.mjs';
import { GSRCSVParser } from '../signal/csv_parser.mjs';
import { toggleSortState, updateSortHeaders } from './table_sort.mjs';

/** Grow or shrink a label box to fit its text. */
export function fitToText(box) {
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight}px`;
}

const riseTime = (p) => p.riseTime ?? p.time - p.onsetTime;

/** Show the table's current sort column and direction in its headers. */
const syncSortHeaders = () =>
  updateSortHeaders(
    'peaksTable',
    AppState.peakSortColumn || 'index',
    AppState.peakSortDirection || 'asc',
  );

export const PeaksTableUI = {
  /** Whether a mouse press that began in the events table is still down. */
  _peakTablePressed: false,
  /** A job waiting for that press to be released (_afterPeakTablePress). */
  _peakTableJob: null,

  /**
   * Update a peak's label from table or map popup input, then refresh the UI.
   * If trackId is provided, the peak belongs to that track (collective mode).
   */
  updatePeakLabel(idx, label, trackId) {
    const { track, analyzer } = this._resolveTrackAndAnalyzer(trackId);

    if (!analyzer?.peaks || idx >= analyzer.peaks.length) return;
    const pk = analyzer.peaks[idx];
    const clean = GSRCSVParser.cleanLabel(label);
    analyzer.relabelPeak(pk, clean);
    this._markUnsavedLabels(track);

    // Refresh displays. A label edit only ever changes this one peak's label
    // chip/popup — refreshPeakMarkers()/refreshCollectivePeakMarkers()
    // re-render just the peak-marker layer instead of a full path+peaks+
    // hotspots(+clusters+contours, in collective mode) rebuild. This is safe
    // in collective mode for labels, unlike exclusion: a label can't change
    // the collective surface.
    if (AppState.viewMode === 'single') {
      if (AppState.mapManager) {
        // skipClustering: true — a label edit can't change the Arousal Places
        // clusterer's input (lat/lon/amplitude per non-excluded peak), so
        // recomputing the places here is provably wasted (see
        // refreshPeakMarkers()'s own doc comment).
        AppState.mapManager.refreshPeakMarkers(
          AppState.analyzer,
          AppState.activeTrack?.gpsFilterParams,
          { skipClustering: true },
        );
      }
      this._showSavedPeakLabel(idx);
      redraw();
    } else if (AppState.mapManager) {
      AppState.mapManager.refreshCollectivePeakMarkers(track);
    }
  },

  /**
   * Show a peak's saved label in its table row without rebuilding the table.
   * A label box saves when you leave it, and clicking elsewhere leaves it as
   * the mouse button goes down. Rebuilding the rows then would replace the
   * row under the pointer, and the browser would drop the click (or, when
   * the click was in another label box, the typing cursor). Sorted by label,
   * the edited row may need to move: it moves once that press is released.
   */
  _showSavedPeakLabel(idx) {
    const box = /** @type {HTMLTextAreaElement|null} */ (
      AppState.tableBody?.querySelector(
        `.peak-label-input[data-peak-idx="${idx}"]`,
      )
    );
    if (!box) {
      this.updatePeaksTable();
      return;
    }
    const label = AppState.analyzer.peaks[idx].label || '';
    if (box.value !== label) {
      box.value = label;
      fitToText(box);
    }
    if (AppState.peakSortColumn === 'label') {
      this._afterPeakTablePress(() => this._moveRowToSortedPlace(idx));
    }
  },

  /** Move a peak's row to where the table's current sort puts it. */
  _moveRowToSortedPlace(idx) {
    const tb = AppState.tableBody;
    const peaks = AppState.analyzer?.peaks;
    const row = document.getElementById(`peakRow-${idx}`);
    if (!tb || !peaks || row?.parentNode !== tb) return;
    const order = this._sortedPeaks(peaks);
    const after = order[order.findIndex((e) => e.idx === idx) + 1];
    const next = after ? document.getElementById(`peakRow-${after.idx}`) : null;
    if (row.nextElementSibling !== next) tb.insertBefore(row, next);
  },

  /**
   * Called by the table's mouse listeners (GSREvents._bindPeaksTableRows).
   * When the press is released, a waiting job runs once its click is done.
   */
  setPeaksTablePressed(down) {
    this._peakTablePressed = down;
    const job = this._peakTableJob;
    if (down || !job) return;
    this._peakTableJob = null;
    setTimeout(job, 0);
  },

  /** Run job now, or after a press that began in the table is released. */
  _afterPeakTablePress(job) {
    if (this._peakTablePressed) this._peakTableJob = job;
    else job();
  },

  /**
   * Handle real-time typing in label fields, updating the graph in real-time
   * without destroying/recreating the active Leaflet map popups.
   */
  handleLiveLabelInput(idx, value, trackId) {
    const { track, analyzer } = this._resolveTrackAndAnalyzer(trackId);
    const peaksArr = analyzer ? analyzer.peaks : null;
    if (!peaksArr || idx >= peaksArr.length) return;

    // Update in-memory model (avoid trim during typing to allow trailing spaces)
    const pk = peaksArr[idx];
    analyzer.relabelPeak(pk, value);
    this._markUnsavedLabels(track);

    // 1. Sync table input if it exists and is not the active typing element
    const tableInput = /** @type {HTMLTextAreaElement} */ (
      document.querySelector(`.peak-label-input[data-peak-idx="${idx}"]`)
    );
    if (tableInput && tableInput.value !== value) {
      tableInput.value = value;
      fitToText(tableInput);
    }

    // 2. Sync map popup input only when it belongs to this same peak/track
    const mapInput = /** @type {HTMLTextAreaElement|null} */ (
      document.querySelector(`.peak-popup-label-input[data-peak-idx="${idx}"]`)
    );
    const sameTrack =
      trackId == null ||
      !mapInput?.dataset.trackId ||
      mapInput.dataset.trackId === String(trackId);
    if (mapInput && sameTrack && mapInput.value !== value) {
      mapInput.value = value;
      fitToText(mapInput);
    }

    // 3. Immediately redraw p5.js graph to show the label text updating
    redraw();
  },

  /** Highlight the peak row for `idx`, clearing any previously active row. */
  _setActivePeakRow(idx = -1) {
    document
      .querySelectorAll('#peaksTable tbody tr.active-row')
      .forEach((r) => {
        r.classList.remove('active-row');
      });
    const row = idx >= 0 ? document.getElementById(`peakRow-${idx}`) : null;
    if (row) row.classList.add('active-row');
    return row;
  },

  /**
   * Zoom and highlight a specific peak event when user clicks a row in the peaks table.
   */
  focusOnPeak(idx, source) {
    if (!AppState.analyzer?.peaks || idx >= AppState.analyzer.peaks.length)
      return;
    const peak = AppState.analyzer.peaks[idx];
    AppState.activePeakIndex = idx;
    // The graph's axis is place time: the peak is drawn the Response delay
    // earlier than its reading time.
    const delay = AppState.analyzer.responseDelay || 0;
    AppState.viewDuration = Math.min(
      peak.time - peak.onsetTime + 5,
      AppState.timeAxisSpan,
    );
    AppState.viewStartTime = AppState.clampViewStart(
      peak.onsetTime - delay - 2,
    );

    const hasGps = this.hasActiveSpatialData();

    // 1. Expand relevant panels first so a collapsed events table builds its
    //    rows before we try to highlight and scroll to peakRow-${idx}.
    if (source === 'table') {
      if (
        document
          .getElementById('eventsPanel')
          ?.closest('.panel-fullscreen-overlay')
      ) {
        Controllers.layoutManager?.exitAllPanelFullscreen?.();
      }
      const gsrPanel = document.getElementById('gsrPanel');
      if (gsrPanel?.classList.contains('collapsed')) {
        gsrPanel.classList.remove('collapsed');
      }
    }
    if (source === 'map' || (source === 'graph' && !hasGps)) {
      const eventsPanel = document.getElementById('eventsPanel');
      if (eventsPanel?.classList.contains('collapsed')) {
        eventsPanel.classList.remove('collapsed');
      }
      this.syncPeaksTableIfVisible();
    } else if (hasGps) {
      const mapPanel = document.getElementById('mapPanel');
      if (mapPanel?.classList.contains('collapsed')) {
        mapPanel.classList.remove('collapsed');
      }
    }

    const row = this._setActivePeakRow(idx);
    redraw();

    // 2. Smoothly scroll table row into view if not clicked from table itself
    if (source !== 'table' && row) {
      setTimeout(
        () => {
          row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        },
        source === 'map' ? 100 : 0,
      );
    }

    // 3. Navigate the active map surface to the peak.
    if (source === 'table' && hasGps) {
      // SCR Events table: jump straight to the spot with the scrub dot as the
      // locator and no popup — works even when the peak-marker layer is hidden.
      if (AppState.surfaceView === 'globe' && GSRGlobe3DView.isActive) {
        GSRGlobe3DView.focusOnPeakLocation(idx);
      } else if (AppState.mapManager) {
        AppState.mapManager.focusOnPeakLocation(idx, AppState.analyzer);
      }
    } else if (source !== 'map' && hasGps) {
      // Graph click: fly to the peak and open its popup.
      if (AppState.surfaceView === 'globe' && GSRGlobe3DView.isActive) {
        GSRGlobe3DView.focusOnPeak(idx);
      } else {
        // The peakMarkers flat array is gone; resolve the
        // marker for this peak index from the track layerGroups instead.
        // With Peaks switched off the marker exists but is not on the map and
        // cannot open a popup: go to the spot instead.
        const mm = AppState.mapManager;
        const peakMarker = mm?.getPeakMarkerByIndex(idx);
        if (peakMarker && mm.map.hasLayer(peakMarker)) {
          setTimeout(() => peakMarker.openPopup(), 100);
        } else {
          mm?.focusOnPeakLocation(idx, AppState.analyzer);
        }
      }
    }
  },

  /**
   * Toggle exclusion state for a peak event, then refresh all views.
   */
  togglePeakExclusion(idx, trackId) {
    const { track, analyzer } = this._resolveTrackAndAnalyzer(trackId);
    if (!analyzer?.peaks || idx >= analyzer.peaks.length) return;
    analyzer.setPeakExcluded(idx, !analyzer.peaks[idx].excluded);
    // Exclusions are saved in the CSV alongside labels — same unsaved warning.
    this._markUnsavedLabels(track);
    // Refresh displays. Same path/hotspot-skip reasoning as updatePeakLabel():
    // refreshPeakMarkers() rebuilds just the peak-marker layer instead of
    // renderData()'s full path+peaks+hotspots rebuild. Unlike a label edit,
    // this does NOT pass skipClustering — excluding a peak changes the Arousal
    // Places clusterer's input set (activePeaks filters on ap.peak.excluded),
    // so the places must be recomputed here (see refreshPeakMarkers()'s
    // doc comment).
    if (AppState.viewMode === 'single') {
      this._showPeakExclusionState(idx);
      if (typeof AppState.analyzer?.getStats === 'function') {
        this.updateStatsPanel?.();
      }
      redraw();
      if (AppState.mapManager) {
        // refreshHotspots: true — unlike a label edit, an exclusion toggle
        // can change whether this peak's hotspot star should still render
        // (see refreshPeakMarkers()'s doc comment).
        AppState.mapManager.refreshPeakMarkers(
          AppState.analyzer,
          AppState.activeTrack?.gpsFilterParams,
          { refreshHotspots: true },
        );
      }
    } else {
      this.updateCollectiveMap();
    }
  },

  /**
   * Update a peak's excluded styling and icon in place without rebuilding the
   * entire table, keeping existing rows and text boxes intact.
   */
  _showPeakExclusionState(idx) {
    if (this._peaksTableDirty) return;
    const row = document.getElementById(`peakRow-${idx}`);
    const p = AppState.analyzer?.peaks?.[idx];
    if (!row || !p) {
      this.updatePeaksTable();
      return;
    }
    row.classList.toggle('excluded-row', Boolean(p.excluded));
    const btn = row.querySelector('.btn-exclude');
    if (btn) {
      btn.setAttribute('title', p.excluded ? 'Include peak' : 'Exclude peak');
      const icon = btn.querySelector('i');
      if (icon) {
        icon.classList.toggle('fa-plus', Boolean(p.excluded));
        icon.classList.toggle('fa-xmark', !p.excluded);
      }
    }
    if (AppState.peakSortColumn === 'excluded') {
      this._afterPeakTablePress(() => this._moveRowToSortedPlace(idx));
    }
  },

  /**
   * Sort the peaks table by a column key ('index'|'label'|'amplitude'|'riseTime'|'quality'|'excluded').
   */
  sortPeaksTable(col) {
    if (!toggleSortState('peakSortColumn', 'peakSortDirection', col)) return;
    this.updatePeaksTable();
  },

  /**
   * The peaks as { p, idx } pairs in the table's sort order (ties keep peak
   * order), without reordering analyzer.peaks.
   */
  _sortedPeaks(peaks) {
    const sortCol = AppState.peakSortColumn || 'index';
    const sortDir = AppState.peakSortDirection === 'desc' ? -1 : 1;

    const indexedPeaks = peaks.map((p, idx) => ({ p, idx }));

    indexedPeaks.sort((a, b) => {
      let diff = 0;
      switch (sortCol) {
        case 'label': {
          const lA = (a.p.label || '').trim().toLowerCase();
          const lB = (b.p.label || '').trim().toLowerCase();
          if (lA < lB) diff = -1;
          else if (lA > lB) diff = 1;
          break;
        }
        case 'amplitude':
          diff = (a.p.amplitude ?? 0) - (b.p.amplitude ?? 0);
          break;
        case 'riseTime':
          diff = riseTime(a.p) - riseTime(b.p);
          break;
        case 'quality':
          diff = (a.p.qualityScore ?? 0) - (b.p.qualityScore ?? 0);
          break;
        case 'excluded':
          diff = (a.p.excluded ? 1 : 0) - (b.p.excluded ? 1 : 0);
          break;
        default:
          diff = a.idx - b.idx;
          break;
      }

      if (diff !== 0) {
        return diff * sortDir;
      }
      return a.idx - b.idx; // Stable fallback to chronological index
    });
    return indexedPeaks;
  },

  /**
   * Rebuild the table once a slider drag pauses, instead of at every step.
   * The graph and map follow each step, but rebuilding hundreds of rows, each
   * with a label box, makes the browser restyle and lay out the whole page
   * again: on a phone that is most of each step's time. Any updatePeaksTable()
   * call (flushPeaksTable on release, or a walk switch) does the waiting one.
   * @param {number} [delayMs]
   */
  updatePeaksTableSoon(delayMs = 200) {
    clearTimeout(this._peaksTableTimer);
    this._peaksTableTimer = setTimeout(() => this.updatePeaksTable(), delayMs);
  },

  /** Rebuild now if updatePeaksTableSoon() left one waiting. */
  flushPeaksTable() {
    if (this._peaksTableTimer != null) this.updatePeaksTable();
  },

  /** Cancel any queued table rebuild without drawing. */
  cancelPeaksTableSoon() {
    clearTimeout(this._peaksTableTimer);
    this._peaksTableTimer = null;
  },

  /** Whether the SCR Events table is currently visible to the user. */
  isPeaksTableVisible() {
    if (AppState.viewMode !== 'single') return false;
    const panel = document.getElementById('eventsPanel');
    return !panel?.classList?.contains('collapsed');
  },

  /** Rebuild the table if changes accumulated while it was hidden. */
  syncPeaksTableIfVisible() {
    if (this._peaksTableDirty && this.isPeaksTableVisible()) {
      this.updatePeaksTable();
    }
  },

  /** A rebuild waiting for a slider drag to pause (updatePeaksTableSoon). */
  _peaksTableTimer: null,
  /** True when peak data changed while the events panel was collapsed or hidden. */
  _peaksTableDirty: false,

  /**
   * Populate the peak events table below the graph.
   */
  updatePeaksTable() {
    this.cancelPeaksTableSoon();
    this._peaksTableDirty = false;
    const peaks = AppState.analyzer?.peaks ? AppState.analyzer.peaks : [];
    const tb = AppState.tableBody;

    if (!tb) return;

    if (peaks.length === 0) {
      // Same wording as index.html's initial row when nothing is loaded at all.
      tb.innerHTML = AppState.analyzer?.raw?.length
        ? '<tr class="empty-row"><td colspan="7">No peaks detected. Try reducing the Peak Amplitude threshold.</td></tr>'
        : '<tr class="empty-row"><td colspan="7">No data loaded yet. Upload a CSV file to view detected peaks.</td></tr>';
      syncSortHeaders();
      return;
    }

    const indexedPeaks = this._sortedPeaks(peaks);

    let rowsHtml = '';
    indexedPeaks.forEach(({ p, idx }) => {
      const rowClass = [];
      if (idx === AppState.activePeakIndex) rowClass.push('active-row');
      if (p.excluded) rowClass.push('excluded-row');
      const rowAttr =
        rowClass.length > 0 ? `class='${rowClass.join(' ')}'` : '';
      const riseTimeStr = riseTime(p).toFixed(2);
      const qScore = p.qualityScore !== undefined ? p.qualityScore : 0;
      const qColor = getQualityColor(qScore, '20');
      const { pct: qPct, label: qLabel } = getQualityLabel(qScore);

      const escapedLabel = GSRNotices.escapeHtml(p.label || '');

      const speedBadge = p.speedLabel
        ? '<span class="badge-speed speed-' +
          p.speedLabel.toLowerCase().replace(/\s+/g, '-') +
          (p.possibleArtefact ? ' speed-check' : '') +
          '" title="Rise speed: ' +
          p.speedLabel +
          (p.speedRiseTime ? `, rose in ${p.speedRiseTime} s` : '') +
          ' (' +
          (p.scaleFactor || 1) +
          'x typical for its size; 1-3 s is normal)' +
          (p.possibleArtefact
            ? '. Very sharp rise: check for electrode movement or pressure.'
            : '') +
          '">' +
          p.speedLabel +
          (p.possibleArtefact ? ' ?' : '') +
          '</span>'
        : '';

      // Clicks and typing are handled by listeners on the table body
      // (GSREvents._bindPeaksTableRows), which read data-peak-idx.
      rowsHtml +=
        '<tr id="peakRow-' +
        idx +
        '" data-peak-idx="' +
        idx +
        '" ' +
        rowAttr +
        '>' +
        '<td>' +
        (idx + 1) +
        '</td>' +
        '<td class="label-cell">' +
        '<textarea class="peak-label-input" rows="1" ' +
        'placeholder="Add label…" data-peak-idx="' +
        idx +
        '">' +
        escapedLabel +
        '</textarea>' +
        '</td>' +
        '<td>' +
        p.amplitude.toFixed(4) +
        '</td>' +
        '<td>' +
        riseTimeStr +
        speedBadge +
        '</td>' +
        '<td style="background:' +
        qColor +
        '">' +
        qPct +
        '% ' +
        qLabel +
        '</td>' +
        '<td class="exclude-cell"><button class="btn-exclude" ' +
        'title="' +
        (p.excluded ? 'Include peak' : 'Exclude peak') +
        '">' +
        (p.excluded
          ? '<i class="fa-solid fa-plus"></i>'
          : '<i class="fa-solid fa-xmark"></i>') +
        '</button></td>' +
        '<td><button class="btn-table-action">' +
        '<i class="fa-solid fa-arrows-to-eye"></i> View</button></td></tr>';
    });

    tb.innerHTML = rowsHtml;

    // Update header sort indicators
    syncSortHeaders();

    // Fit each label box to its text. All writes, then all reads, then all
    // writes: reading scrollHeight straight after a write makes the browser
    // lay out the whole table again, once per row.
    setTimeout(() => {
      // Blank one-row label boxes already sit at their minimum height, so only
      // measure rows that actually contain a label.
      const boxes = [...tb.querySelectorAll('.peak-label-input')].filter(
        (ta) => /** @type {HTMLTextAreaElement} */ (ta).value.length > 0,
      );
      if (boxes.length === 0) return;
      for (const ta of boxes) ta.style.height = 'auto';
      const heights = boxes.map((ta) => ta.scrollHeight);
      boxes.forEach((ta, i) => {
        ta.style.height = `${heights[i]}px`;
      });
    }, 0);
  },
};
