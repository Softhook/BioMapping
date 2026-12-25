/**
 * Track Quality Report Popup (Hover Card)
 *
 * Displays a visual summary of recording quality, integrity status (green tick),
 * sensor health (GSR, GPS, RF), and validation warnings when hovering over
 * a track item in the Track Library (#trackList).
 */

import { GSR_CONST } from '../core/constants.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { AnalyzerTimeFormat } from '../signal/analyzer_time_format.mjs';

const INTEGRITY_BADGES = {
  verified: {
    icon: 'fa-circle-check',
    label: 'Verified',
    fallback: 'CRC32 checksum verified',
  },
  incomplete: {
    icon: 'fa-triangle-exclamation',
    label: 'Incomplete',
    fallback: 'Recording did not end cleanly',
  },
  corrupt: {
    icon: 'fa-circle-xmark',
    label: 'Corrupt',
    fallback: 'Checksum failure',
  },
};

const RF_BANDS = [815, 868, 915, 434, 446];

// Both keyed weakly so entries vanish with the track / raw array.
const _summaryCache = new WeakMap(); // track -> {version,name,color,summary,html}
const _rawScanCache = new WeakMap(); // analyzer.raw -> {length,hasGps,hasRf,scan}

export const GSRTrackQualityPopup = {
  _popupEl: null,
  _activeTrackId: null,
  _renderedHtml: null,
  _pinned: false,
  _pinListenersBound: false,

  /**
   * Format elapsed duration into human-readable text (e.g. "38m 12s" or "1h 14m").
   */
  formatDuration(seconds) {
    if (isNaN(seconds) || seconds < 0) return '0s';
    const s = Math.round(seconds);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}h ${mins}m`;
    }
    if (mins > 0) {
      return `${mins}m ${secs}s`;
    }
    return `${secs}s`;
  },

  /**
   * Format distance in meters or kilometers.
   */
  formatDistance(meters) {
    if (isNaN(meters) || meters <= 0) return '0 m';
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${Math.round(meters)} m`;
  },

  /**
   * The Setup row's facts from the file's "# GSR Calibration" and "# GSR
   * Bias" lines, or null when it has neither (a file from elsewhere, or one
   * recorded before the lines existed).
   *   calibrated: true / false, or null when the file can't say. Every
   *     recording from a device that writes the bias line also writes the
   *     calibration line when it is calibrated, so bias without calibration
   *     means not calibrated.
   *   bias: 'ok', 'failed' (the check read nothing, so 500 mV was assumed)
   *     or 'unused' (outside 450–550 mV, so the last good value was used).
   * @param {GSRSetup|null} setup
   */
  _gsrSetupSummary(setup) {
    if (!setup) return null;
    const cal = setup.calibration;
    const bias = setup.bias;
    let calibrated = null;
    if (cal) calibrated = true;
    else if (bias) calibrated = false;
    // The Calibrated tag's tooltip (the row stays one line). Only what the
    // line holds: an older calibration line has the gain alone (plus an
    // offset this card doesn't show), and no date.
    const calDetail = [];
    if (cal) {
      if (cal.calTime > 0) {
        calDetail.push(
          `Calibrated ${AnalyzerTimeFormat.dateUK(cal.calTime, 0)}`,
        );
      }
      calDetail.push(`Gain ${cal.gain.toFixed(4)}`);
      if (Number.isFinite(cal.r2))
        calDetail.push(`fit R² ${cal.r2.toFixed(4)}`);
      if (cal.noiseNs.length === 3 && cal.noiseNs.every(Number.isFinite)) {
        calDetail.push(
          `noise ${cal.noiseNs.map((v) => v.toFixed(1)).join(' / ')} nS (470k / 100k / 47k)`,
        );
      }
    }
    return {
      calibrated,
      calDetail: calDetail.join(' · '),
      bias: !bias
        ? null
        : bias.measuredMv === null
          ? 'failed'
          : bias.measuredMv !== bias.usedMv
            ? 'unused'
            : 'ok',
      biasMeasuredMv: bias ? bias.measuredMv : null,
      biasUsedMv: bias ? bias.usedMv : null,
    };
  },

  /**
   * Single-pass scan of the raw rows for GSR / GPS / RF health. Depends only
   * on the raw samples, so it is cached per raw array (see _rawScan) and
   * survives re-analysis (slider drags bump _dataVersion but never touch raw).
   */
  _scanRaw(raw, hasGps, hasRf) {
    const n = raw.length;

    let gsrMin = Infinity;
    let gsrMax = -Infinity;
    let gsrSum = 0;
    let validGsrCount = 0;
    let zeroGsrCount = 0;

    let gpsDistanceM = 0;
    let validGpsFixes = 0;
    let dropouts = 0;
    let prevFix = null;
    const haccList = [];
    const hdopList = [];

    const rfSeen = new Set();

    for (let i = 0; i < n; i++) {
      const row = raw[i];
      const v = row.val;
      if (typeof v === 'number' && !isNaN(v)) {
        validGsrCount++;
        gsrSum += v;
        if (v < gsrMin) gsrMin = v;
        if (v > gsrMax) gsrMax = v;
        if (v <= 0.001) zeroGsrCount++;
      }

      if (hasGps && row._isGpsFix && !isNaN(row.lat) && !isNaN(row.lon)) {
        validGpsFixes++;
        if (row.hacc > 0 && row.hacc < 50) haccList.push(row.hacc);
        if (row.hdop > 0 && row.hdop < 50) hdopList.push(row.hdop);
        if (prevFix) {
          const dt = row.time - prevFix.time;
          const dist = GeoUtils.haversineMeters(
            prevFix.lat,
            prevFix.lon,
            row.lat,
            row.lon,
          );
          gpsDistanceM += dist;
          if (dt > 30 && !GpsPipeline.isImpossibleJump(dist, dt)) dropouts++;
        }
        prevFix = row;
      }

      if (hasRf && rfSeen.size < RF_BANDS.length) {
        for (const b of RF_BANDS) {
          if (!rfSeen.has(b) && !isNaN(row[`rssi_${b}`])) rfSeen.add(b);
        }
      }
    }

    return {
      gsrMin,
      gsrMax,
      validGsrCount,
      zeroGsrCount,
      rawGsrMean: validGsrCount > 0 ? gsrSum / validGsrCount : 0,
      gpsDistanceM,
      validGpsFixes,
      dropouts,
      medianHacc: median(haccList),
      medianHdop: median(hdopList),
      rfBandsSeen: RF_BANDS.filter((b) => rfSeen.has(b)).map((b) => `${b} MHz`),
    };
  },

  /**
   * Raw-scan result cached against the raw array identity + length.
   */
  _rawScan(a) {
    const hit = _rawScanCache.get(a.raw);
    if (
      hit &&
      hit.length === a.raw.length &&
      hit.hasGps === !!a.hasGpsData &&
      hit.hasRf === !!a.hasRfData
    ) {
      return hit.scan;
    }
    const scan = this._scanRaw(a.raw, !!a.hasGpsData, !!a.hasRfData);
    _rawScanCache.set(a.raw, {
      length: a.raw.length,
      hasGps: !!a.hasGpsData,
      hasRf: !!a.hasRfData,
      scan,
    });
    return scan;
  },

  /**
   * Run peak detection if the track has never been analysed, so the popup can
   * report peak counts. No-op for any track that already has results.
   */
  _ensureAnalysed(track) {
    const a = track.analyzer;
    const hasPeaks =
      (Array.isArray(a.peaks) && a.peaks.length > 0) ||
      (Array.isArray(a._peaks) && a._peaks.length > 0);
    if (
      hasPeaks ||
      (Array.isArray(a.filtered) && a.filtered.length > 0) ||
      typeof a.analyze !== 'function' ||
      a.raw.length === 0
    ) {
      return;
    }
    try {
      const filterParams =
        track.filterParams || a.importedFilterParams || GSR_CONST.GSR_DEFAULT;
      a.analyze(filterParams);
    } catch (_err) {
      // Fall back gracefully if analysis fails
    }
  },

  /**
   * Quality summary for a track. Cached per track (WeakMap, so nothing is
   * added to the track object and entries die with it). An entry is reused
   * while analyzer._dataVersion, name and colour are unchanged — the version
   * is bumped by analyze(), peak exclusion, label edits and enrichment.
   */
  computeSummary(track) {
    if (!track) return null;
    const a = track.analyzer;
    if (!a || !Array.isArray(a.raw)) return null;

    const hit = _summaryCache.get(track);
    if (
      hit &&
      hit.version === a._dataVersion &&
      hit.name === track.name &&
      hit.color === track.color
    ) {
      return hit.summary;
    }

    const summary = this._buildSummary(track);
    _summaryCache.set(track, {
      version: a._dataVersion,
      name: track.name,
      color: track.color,
      summary,
      html: null,
    });
    return summary;
  },

  _buildSummary(track) {
    const a = track.analyzer;
    const raw = a.raw;
    const n = raw.length;
    const scan = this._rawScan(a);

    // ── Metadata & duration ──────────────────────────────────────────────────
    const durationSec = n > 0 ? Math.max(0, raw[n - 1].time - raw[0].time) : 0;
    const durationStr = this.formatDuration(durationSec);

    let dateTimeStr = '';
    if (a.recordingStartTime && a.recordingStartTime >= 86400) {
      const dateStr = a.formatDateUK(0);
      const timeStr = a.formatTimeOnly(0);
      dateTimeStr = timeStr ? `${dateStr}, ${timeStr}` : dateStr;
    } else if (n > 0) {
      dateTimeStr = `${durationStr} recording`;
    }

    const integrityInfo = a.integrity || { status: 'none', detail: '' };

    // hasGsrData is false for a GPS + RF recording, and for one whose every
    // GSR reading is 0 (no sensor found).
    const hasGsr = a.hasGsrData !== false;
    const trackType = [
      a.hasGpsData ? 'GPS' : null,
      hasGsr ? 'GSR' : null,
      a.hasRfData ? 'RF' : null,
    ]
      .filter(Boolean)
      .join(' + ');

    // ── GSR ──────────────────────────────────────────────────────────────────
    const { gsrMin, gsrMax, validGsrCount, zeroGsrCount } = scan;
    const gsrRange = isFinite(gsrMin) && isFinite(gsrMax) ? gsrMax - gsrMin : 0;

    const warnings = Array.isArray(a._csvWarnings) ? [...a._csvWarnings] : [];
    let isFlatline = gsrRange < 0.001 || validGsrCount === 0;
    let isDisconnected = zeroGsrCount > validGsrCount * 0.5 || isFlatline;
    for (const w of warnings) {
      if (
        w.includes('flat') ||
        w.includes('Electrode was likely not in skin contact')
      ) {
        isFlatline = true;
        isDisconnected = true;
      }
      // The near-zero and too-high warnings. Not the stretch warning
      // ("The sensor looks disconnected for …"): that one can cover a few
      // seconds of a long walk, so it is judged by length below.
      if (
        w.includes('near-zero values') ||
        w.includes('Sensor may have been disconnected') ||
        w.includes('more than skin conducts')
      ) {
        isDisconnected = true;
      }
    }

    this._ensureAnalysed(track);

    // Share of the recording the cuffs were off (the analyser's disconnect
    // stretches). Over half: the track is shown as disconnected. Less: it
    // still has usable data, so it is shown as partly disconnected, with its
    // peak rate.
    let offSec = 0;
    for (const sp of a.gsrDisconnectSpans || []) {
      if (raw[sp.startIdx] && raw[sp.endIdx]) {
        offSec += raw[sp.endIdx].time - raw[sp.startIdx].time;
      }
    }
    const offFraction = durationSec > 0 ? Math.min(1, offSec / durationSec) : 0;
    if (offFraction > 0.5) isDisconnected = true;
    const isPartlyDisconnected = !isDisconnected && offFraction > 0;

    let stats = null;
    try {
      stats = a.getStats();
    } catch (_err) {
      // Fall back gracefully
    }

    const peakList = Array.isArray(a.peaks)
      ? a.peaks
      : Array.isArray(a._peaks)
        ? a._peaks
        : [];
    // getStats' count leaves out peaks inside disconnected stretches; the
    // fallback (no getStats) counts every active peak.
    let peaksCount = 0;
    if (stats && typeof stats.peakCount === 'number') {
      peaksCount = stats.peakCount;
    } else {
      for (const p of peakList) if (!p.excluded) peaksCount++;
    }

    const durationMinutes = durationSec / 60.0;
    const peaksPerMin =
      stats && typeof stats.peakFrequency === 'number'
        ? +stats.peakFrequency.toFixed(1)
        : durationMinutes > 0
          ? +(peaksCount / durationMinutes).toFixed(1)
          : 0;

    const gsrMean =
      stats && typeof stats.meanSCL === 'number' && stats.meanSCL > 0
        ? stats.meanSCL
        : scan.rawGsrMean;

    // ── GPS ──────────────────────────────────────────────────────────────────
    const validGpsFixes = scan.validGpsFixes;
    const gpsRetentionPct =
      validGpsFixes === 0
        ? 0
        : durationSec > 0
          ? Math.min(100, Math.round((validGpsFixes / durationSec) * 100))
          : 100;

    // ── RF ───────────────────────────────────────────────────────────────────
    let rfActiveBands = [];
    let rfHotspotCount = 0;
    if (a.hasRfData) {
      if (a.bandFloors) {
        rfActiveBands = Object.keys(a.bandFloors).map((k) => `${k} MHz`);
      } else {
        rfActiveBands =
          scan.rfBandsSeen.length > 0 ? scan.rfBandsSeen : ['RF Active'];
      }
      rfHotspotCount = a.rfPeakIndices ? a.rfPeakIndices.size : 0;
    }

    return {
      name: track.name,
      color: track.color,
      trackType,
      dateTimeStr,
      durationStr,
      distanceStr: this.formatDistance(scan.gpsDistanceM),
      notesCount: a._userPeakLabels ? a._userPeakLabels.size : 0,
      integrity: {
        status: integrityInfo.status, // 'verified' | 'incomplete' | 'corrupt' | 'none'
        detail: integrityInfo.detail || '',
      },
      gsr: {
        valid: hasGsr && validGsrCount > 0,
        notRecorded: a.recordingMode === GSR_CONST.GPS_RF_MODE,
        setup: hasGsr ? this._gsrSetupSummary(a.gsrSetup) : null,
        isFlatline,
        isDisconnected,
        isPartlyDisconnected,
        offPct: Math.round(offFraction * 100),
        min: isFinite(gsrMin) ? +gsrMin.toFixed(2) : 0,
        max: isFinite(gsrMax) ? +gsrMax.toFixed(2) : 0,
        mean: +gsrMean.toFixed(2),
        peaksCount,
        peaksPerMin,
      },
      gps: {
        hasGps: a.hasGpsData,
        notRecorded: a.recordingMode === GSR_CONST.GSR_ONLY_MODE,
        fixCount: validGpsFixes,
        retentionPct: gpsRetentionPct,
        medianHacc: scan.medianHacc ? +scan.medianHacc.toFixed(1) : null,
        medianHdop: scan.medianHdop ? +scan.medianHdop.toFixed(1) : null,
        dropouts: scan.dropouts,
      },
      rf: {
        hasRf: a.hasRfData,
        bands: rfActiveBands,
        hotspots: rfHotspotCount,
      },
      warnings,
    };
  },

  /**
   * Render HTML for the popup card based on the computed summary.
   */
  renderCardHtml(s) {
    if (!s) return '';

    const esc = GSRNotices.escapeHtml;
    const badge = INTEGRITY_BADGES[s.integrity.status];
    const integrityHtml = badge
      ? `<span class="tq-badge tq-badge-${s.integrity.status}" title="${esc(s.integrity.detail || badge.fallback)}"><i class="fa-solid ${badge.icon}"></i> ${badge.label}</span>`
      : '';

    // Notes pill
    const notesHtml =
      s.notesCount > 0
        ? `<span class="tq-meta-item"><i class="fa-solid fa-tag"></i> ${s.notesCount} note${s.notesCount === 1 ? '' : 's'}</span>`
        : `<span class="tq-meta-item tq-text-muted">Unannotated</span>`;

    // GSR sensor status: Good tag, mean GSR (µS), and peaks per min on 1 line
    let gsrStatsHtml = '';
    if (s.gsr.notRecorded) {
      gsrStatsHtml = `<span class="tq-tag tq-tag-muted">Not recorded</span>`;
    } else if (!s.gsr.valid) {
      gsrStatsHtml = `<span class="tq-tag tq-tag-muted">No Data</span>`;
    } else if (s.gsr.isDisconnected || s.gsr.isFlatline) {
      gsrStatsHtml = `<span class="tq-tag tq-tag-bad"><i class="fa-solid fa-triangle-exclamation"></i> Disconnected</span> <span class="tq-sensor-detail">${s.gsr.mean} µS</span>`;
    } else if (s.gsr.isPartlyDisconnected) {
      gsrStatsHtml = `<span class="tq-tag tq-tag-warn" title="Cuffs off for about ${s.gsr.offPct}% of the recording"><i class="fa-solid fa-triangle-exclamation"></i> Partly disconnected</span> <span class="tq-sensor-detail">${s.gsr.mean} µS · <b>${s.gsr.peaksPerMin}</b> peaks/m</span>`;
    } else {
      gsrStatsHtml = `<span class="tq-tag tq-tag-good"><i class="fa-solid fa-check"></i> Good</span> <span class="tq-sensor-detail">${s.gsr.mean} µS · <b>${s.gsr.peaksPerMin}</b> peaks/m</span>`;
    }

    // GSR setup: calibration and the 0.5 V bias check (only when the file
    // records them)
    let setupRowHtml = '';
    const setup = s.gsr.setup;
    if (setup && (setup.calibrated !== null || setup.bias)) {
      const parts = [];
      if (setup.calibrated === true) {
        parts.push(
          `<span class="tq-tag tq-tag-good" title="${esc(setup.calDetail)}"><i class="fa-solid fa-check"></i> Calibrated</span>`,
        );
      } else if (setup.calibrated === false) {
        parts.push(
          `<span class="tq-tag tq-tag-warn" title="Readings use the circuit's resistor values only. Run Options › GSR Calibration on the device."><i class="fa-solid fa-triangle-exclamation"></i> Not calibrated</span>`,
        );
      }
      if (setup.bias === 'failed') {
        parts.push(
          `<span class="tq-tag tq-tag-warn" title="The 0.5 V bias check failed when the recording started, so the readings assume exactly 500 mV."><i class="fa-solid fa-triangle-exclamation"></i> Bias check failed</span>`,
        );
      } else if (setup.bias === 'unused') {
        parts.push(
          `<span class="tq-tag tq-tag-warn" title="Measured ${setup.biasMeasuredMv.toFixed(1)} mV, outside 450–550 mV, so ${setup.biasUsedMv.toFixed(1)} mV was used."><i class="fa-solid fa-triangle-exclamation"></i> Bias ${Math.round(setup.biasMeasuredMv)} mV</span>`,
        );
      } else if (setup.bias === 'ok') {
        parts.push(
          `<span class="tq-sensor-detail" title="The 0.5 V bias measured when the recording started">Bias ${Math.round(setup.biasUsedMv)} mV</span>`,
        );
      }
      setupRowHtml = `
          <div class="tq-sensor-row">
            <div class="tq-sensor-label"><i class="fa-solid fa-sliders"></i> Setup:</div>
            <div class="tq-sensor-value">${parts.join(' ')}</div>
          </div>`;
    }

    // GPS sensor status
    let gpsContentHtml = '';
    if (s.gps.notRecorded) {
      gpsContentHtml = `<span class="tq-tag tq-tag-muted">Not recorded</span>`;
    } else if (s.gps.hasGps && s.gps.fixCount > 0) {
      const accStr = s.gps.medianHacc
        ? `±${s.gps.medianHacc}m acc`
        : s.gps.medianHdop
          ? `HDOP ${s.gps.medianHdop}`
          : 'Fix lock';
      const dropStr =
        s.gps.dropouts === 0
          ? 'Solid path'
          : `${s.gps.dropouts} gap${s.gps.dropouts > 1 ? 's' : ''}`;
      const gpsBadge = s.gps.dropouts === 0 ? 'tq-tag-good' : 'tq-tag-warn';
      gpsContentHtml = `<span class="tq-tag ${gpsBadge}"><i class="fa-solid fa-location-dot"></i> ${accStr}</span> <span class="tq-sensor-detail">${s.gps.retentionPct}% fixes · ${dropStr}</span>`;
    } else {
      gpsContentHtml = `<span class="tq-tag tq-tag-muted">No Fixes</span>`;
    }

    // RF sensor status (only if RF is present)
    let rfRowHtml = '';
    if (s.rf.hasRf) {
      const bandsStr = s.rf.bands.length > 0 ? s.rf.bands.join(', ') : 'Active';
      rfRowHtml = `
        <div class="tq-sensor-row">
          <div class="tq-sensor-label"><i class="fa-solid fa-tower-broadcast"></i> RF:</div>
          <div class="tq-sensor-value">
            <span class="tq-tag tq-tag-info">${esc(bandsStr)}</span>
          </div>
        </div>
      `;
    }

    // Warnings Banner
    let warningsHtml = '';
    if (s.warnings && s.warnings.length > 0) {
      const cleanWarnings = s.warnings
        .map((w) => `<li>${esc(w)}</li>`)
        .join('');
      warningsHtml = `
        <div class="tq-warnings">
          <div class="tq-warnings-title"><i class="fa-solid fa-triangle-exclamation"></i> Notices</div>
          <ul>${cleanWarnings}</ul>
        </div>
      `;
    }

    return `
      <div class="tq-card">
        <div class="tq-header">
          <div class="tq-title-group">
            <span class="tq-color-dot" style="background-color: ${esc(s.color)};"></span>
            <span class="tq-name">${esc(s.name)}</span>
          </div>
          <div class="tq-status-group">
            <span class="tq-type-badge">${s.trackType}</span>
            ${integrityHtml}
            <button type="button" class="popup-close-btn popup-close-btn--inline tq-close-btn" title="Close" aria-label="Close"></button>
          </div>
        </div>

        <div class="tq-meta-bar">
          <span class="tq-meta-item"><i class="fa-regular fa-clock"></i> ${s.durationStr}</span>
          ${s.gps.hasGps ? `<span class="tq-meta-item"><i class="fa-solid fa-route"></i> ${s.distanceStr}</span>` : ''}
          ${notesHtml}
          ${s.dateTimeStr ? `<span class="tq-meta-item tq-date"><i class="fa-regular fa-calendar"></i> ${esc(s.dateTimeStr)}</span>` : ''}
        </div>

        <div class="tq-sensors">
          <div class="tq-sensor-row">
            <div class="tq-sensor-label"><i class="fa-solid fa-wave-square"></i> GSR:</div>
            <div class="tq-sensor-value">${gsrStatsHtml}</div>
          </div>${setupRowHtml}
          <div class="tq-sensor-row">
            <div class="tq-sensor-label"><i class="fa-solid fa-satellite"></i> GPS:</div>
            <div class="tq-sensor-value">${gpsContentHtml}</div>
          </div>
          ${rfRowHtml}
        </div>

        ${warningsHtml}
      </div>
    `;
  },

  /**
   * Show the quality card anchored to targetEl.
   */
  show(track, targetEl, { pinned = false } = {}) {
    if (!track || !targetEl) return;
    // Keep a pinned card open when hovering other rows until explicitly closed
    // or another track's dot is clicked.
    if (this._pinned && !pinned && this._activeTrackId !== track.id) return;
    this._activeTrackId = track.id;
    if (pinned) this._pinned = true;
    this._ensurePinListeners();

    if (!this._popupEl) {
      this._popupEl = document.createElement('div');
      this._popupEl.id = 'trackQualityHoverCard';
      this._popupEl.className = 'track-quality-popup';
      this._popupEl.addEventListener?.('click', (e) => {
        if (
          /** @type {HTMLElement|null} */ (e.target)?.closest?.('.tq-close-btn')
        )
          this.hide();
      });
      document.body.appendChild(this._popupEl);
    }

    const summary = this.computeSummary(track);
    if (!summary) return;

    // Reuse the rendered HTML while the summary entry is unchanged.
    const entry = _summaryCache.get(track);
    if (entry.html === null) entry.html = this.renderCardHtml(summary);
    if (this._renderedHtml !== entry.html) {
      this._popupEl.innerHTML = entry.html;
      this._renderedHtml = entry.html;
    }
    this._popupEl.classList?.toggle('is-pinned', !!this._pinned);
    this._popupEl.style.display = 'block';
    this._popupEl.style.opacity = '1';

    // Position adjacent to the hovered track item
    const rect = targetEl.getBoundingClientRect();
    const popupRect = this._popupEl.getBoundingClientRect();

    // Prefer placing to the right of the track item
    let left = rect.right + 12;
    let top = rect.top + rect.height / 2 - popupRect.height / 2;

    // If overflowing viewport right edge, flip to left of track item
    if (left + popupRect.width > window.innerWidth - 10) {
      left = rect.left - popupRect.width - 12;
    }

    // Keep within vertical viewport bounds
    if (top < 10) top = 10;
    if (top + popupRect.height > window.innerHeight - 10) {
      top = window.innerHeight - popupRect.height - 10;
    }

    this._popupEl.style.left = `${Math.max(10, Math.round(left))}px`;
    this._popupEl.style.top = `${Math.round(top)}px`;
  },

  /**
   * Toggle pinning the quality card for `track` (used when clicking the colour dot).
   */
  togglePin(track, targetEl) {
    if (!track || !targetEl) return;
    if (this._pinned && this._activeTrackId === track.id) {
      this.hide();
      return;
    }
    this._pinned = true;
    this.show(track, targetEl, { pinned: true });
  },

  hideHover() {
    if (!this._pinned) this.hide();
  },

  _ensurePinListeners() {
    if (
      this._pinListenersBound ||
      typeof document === 'undefined' ||
      typeof document.addEventListener !== 'function'
    )
      return;
    this._pinListenersBound = true;
    document.addEventListener('pointerdown', (e) => {
      if (!this._pinned) return;
      const target = /** @type {HTMLElement|null} */ (e.target);
      if (target?.closest?.('#trackQualityHoverCard, .track-color-badge'))
        return;
      this.hide();
    });
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        // Let higher-layer dialogs/modals handle Escape first.
        if (document.querySelector?.('.notice-dialog-overlay')) return;
        if (
          /** @type {HTMLDialogElement|null} */ (
            document.getElementById('mediaViewer')
          )?.open
        )
          return;
        const sv = document.getElementById('streetviewModal');
        if (sv && sv.style.display !== 'none') return;
        const visible =
          this._activeTrackId && this._popupEl?.style.display === 'block';
        if (!visible) return;
        e.preventDefault();
        e.stopPropagation();
        this.hide();
      },
      true,
    );
  },

  /**
   * Hide the hover card.
   */
  hide() {
    this._pinned = false;
    this._activeTrackId = null;
    if (this._popupEl) {
      this._popupEl.classList?.remove('is-pinned');
      this._popupEl.style.opacity = '0';
      this._popupEl.style.display = 'none';
    }
  },
};

function median(list) {
  if (list.length === 0) return null;
  const sorted = Float64Array.from(list).sort();
  return sorted[sorted.length >> 1];
}
