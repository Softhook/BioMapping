// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRRenderer — Motion and Pulse & Steps views.
 * Composed onto `GSRRenderer` in renderer.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { HeartRate } from '../signal/heart_rate.mjs';
import { MovementJolts } from '../signal/movement_jolts.mjs';

// Cached whole-recording motion banner stats keyed by MotionSummary, so hover
// redraws don't re-scan every row or force a lazy HeartRate FFT computation.
const _motionBannerCache = new WeakMap();

function motionBannerStats(m) {
  let cached = _motionBannerCache.get(m);
  if (cached) return cached;
  let validCnt = 0;
  let walkCnt = 0;
  let stillCnt = 0;
  let handleCnt = 0;
  const allMads = [];
  const walkMads = [];
  for (let i = 0; i < m.valid.length; i++) {
    if (!m.valid[i]) continue;
    validCnt++;
    const hasMad = !!(m.madMg && Number.isFinite(m.madMg[i]));
    if (hasMad) allMads.push(m.madMg[i]);
    if (MovementJolts.isMotionJolt(m, i)) {
      handleCnt++;
    } else if (m.isMoving[i]) {
      walkCnt++;
      if (hasMad) walkMads.push(m.madMg[i]);
    } else if (m.isStill[i]) {
      stillCnt++;
    }
  }
  const effortWalking = walkMads.length > 0;
  const effortSrc = effortWalking ? walkMads : allMads;
  let effortMg = NaN;
  if (effortSrc.length > 0) {
    effortSrc.sort((a, b) => a - b);
    effortMg = effortSrc[effortSrc.length >> 1];
  }
  const rates = [];
  for (let s = 1; s < m.steps.length; s++) {
    const dt = m.steps[s].time - m.steps[s - 1].time;
    if (
      dt >= HeartRate.MOTION_STEP_MIN_GAP_S &&
      dt <= HeartRate.MOTION_STEP_MAX_GAP_S
    ) {
      rates.push(60 / dt);
    }
  }
  let paceBpm = NaN;
  if (rates.length > 0) {
    rates.sort((a, b) => a - b);
    paceBpm = rates[rates.length >> 1];
  }
  cached = {
    validCnt,
    walkPct: validCnt > 0 ? Math.round((100 * walkCnt) / validCnt) : 0,
    stillPct: validCnt > 0 ? Math.round((100 * stillCnt) / validCnt) : 0,
    handlePct: validCnt > 0 ? Math.round((100 * handleCnt) / validCnt) : 0,
    paceBpm,
    effortMg,
    effortWalking,
  };
  _motionBannerCache.set(m, cached);
  return cached;
}

export const RendererHeart = {
  /** Y range for the Motion and Pulse & Steps views. */
  heartRange(frame, mode) {
    const A = AppState.analyzer;
    const { idxStart, idxEnd } = frame;
    if (mode === 'motion') {
      const series = A.motion || [];
      let m = 0;
      for (let i = idxStart; i <= idxEnd; i++) {
        const v = series[i]?.val;
        if (Number.isFinite(v)) {
          const av = Math.abs(v);
          if (av > m) m = av;
        }
      }
      m = Math.max(m, 200) * 1.15;
      return { yMin: -m, yMax: m };
    }
    const rate = A.heartRate;
    const steps = A.stepRate || [];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = idxStart; i <= idxEnd; i++) {
      for (const v of [rate[i]?.val, steps[i]?.val]) {
        if (Number.isFinite(v)) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    if (lo === Infinity) return { yMin: 40, yMax: 140 };
    const mid = (lo + hi) / 2;
    const half = Math.max(10, (hi - lo) / 2 + 5);
    return { yMin: Math.max(0, mid - half), yMax: mid + half };
  },

  /**
   * Draw one series over samples where `keep(i)` is true: a min–max pixel-column
   * band when zoomed out, or a smooth curve when zoomed in.
   */
  _drawHeartLine(series, keep, frame, yOf, strokeColor, weight) {
    const { bodyStartTime, bodyEndTime, idxStart, idxEnd } = frame;
    const left = GSR_CONST.MARGIN.left;
    const right = width - GSR_CONST.MARGIN.right;
    const xOf = (t) => map(t, bodyStartTime, bodyEndTime, left, right);
    const count = idxEnd - idxStart + 1;
    noFill();
    stroke(strokeColor);
    strokeWeight(weight);
    if (count > (right - left) * 1.5) {
      let col = -1;
      let lo = 0;
      let hi = 0;
      let prev = null;
      const flush = () => {
        if (col < 0) return;
        const yLo = yOf(lo);
        const yHi = yOf(hi);
        line(col, yLo, col, yHi);
        if (prev && prev.col === col - 1)
          line(prev.col, prev.y, col, (yLo + yHi) / 2);
        prev = { col, y: (yLo + yHi) / 2 };
      };
      for (let i = idxStart; i <= idxEnd; i++) {
        const d = series[i];
        if (!d || !keep(i) || !Number.isFinite(d.val)) {
          flush();
          col = -1;
          prev = null;
          continue;
        }
        const c = Math.round(xOf(d.time));
        if (c !== col) {
          flush();
          col = c;
          lo = hi = d.val;
        } else {
          if (d.val < lo) lo = d.val;
          if (d.val > hi) hi = d.val;
        }
      }
      flush();
      return;
    }
    const smooth = count < GSR_CONST.SPLINE_THRESHOLD;
    const v = smooth ? curveVertex : vertex;
    let open = false;
    let runLen = 0;
    let last = null;
    for (let i = idxStart; i <= idxEnd + 1; i++) {
      const d = i <= idxEnd ? series[i] : null;
      const ok = d && keep(i) && Number.isFinite(d.val);
      if (ok) {
        const x = xOf(d.time);
        const y = yOf(d.val);
        if (!open) {
          beginShape();
          if (smooth) curveVertex(x, y);
          open = true;
          runLen = 0;
        }
        v(x, y);
        runLen++;
        last = [x, y];
      } else if (open) {
        if (smooth && last) curveVertex(last[0], last[1]);
        endShape();
        // A 1-sample run (e.g. a single-sample hard knock in handling mask)
        // emits only one vertex and draws nothing in beginShape/endShape.
        if (runLen === 1 && last) {
          point(last[0], last[1]);
        }
        open = false;
        runLen = 0;
      }
    }
  },

  /**
   * Draw the Cardputer Motion view: dynamic acceleration (|a| − 1 g, in mg)
   * coloured by walking / handling / still state, plus step markers along the
   * bottom edge when zoomed in. Returns banner `[text, color]` entries.
   * @private
   */
  _drawMotionView(frame, yOf, left, right, { steps, muted, warn }) {
    const { bodyStartTime, bodyEndTime, plotBottom } = frame;
    const A = AppState.analyzer;
    const series = A.motion || [];
    const m = A.motionSummary;
    const parts = [];

    // Subtle 0 mg (1 g gravity) baseline.
    const yZero = yOf(0);
    stroke(color(`${muted}44`));
    strokeWeight(1);
    line(left, yZero, right, yZero);

    if (m && series.length > 0) {
      const isHandling = (i) => MovementJolts.isMotionJolt(m, i);
      const isWalking = (i) =>
        m.valid[i] === 1 && m.isMoving[i] === 1 && !isHandling(i);
      const isOther = (i) =>
        m.valid[i] === 1 && !isWalking(i) && !isHandling(i);

      this._drawHeartLine(
        series,
        isOther,
        frame,
        yOf,
        color(`${muted}88`),
        1.2,
      );
      this._drawHeartLine(series, isWalking, frame, yOf, steps, 1.6);
      this._drawHeartLine(series, isHandling, frame, yOf, warn, 1.6);

      const effortSeries = A.motionEffort || [];
      const effortColor = this.getThemeColor('--color-effort', '#0d9488');
      if (effortSeries.length === series.length) {
        this._drawHeartLine(
          effortSeries,
          (i) => Number.isFinite(effortSeries[i]?.val),
          frame,
          yOf,
          effortColor,
          1.8,
        );
      }

      const pxPerSec = (right - left) / (bodyEndTime - bodyStartTime);
      if (pxPerSec >= 15 && m.steps.length > 0) {
        // Draw step dots in a fixed horizontal row near the bottom of the
        // plot so they mark step timing without implying a vertical value.
        const yStep = plotBottom - 7;
        noStroke();
        fill(steps);
        for (const b of m.steps) {
          if (b.time < bodyStartTime || b.time > bodyEndTime) continue;
          circle(
            map(b.time, bodyStartTime, bodyEndTime, left, right),
            yStep,
            4.5,
          );
        }
      }

      const ms = motionBannerStats(m);
      if (ms.validCnt > 0) {
        if (m.steps.length > 0) {
          const pace = Number.isFinite(ms.paceBpm)
            ? ` · ${Math.round(ms.paceBpm)}/min`
            : '';
          parts.push([
            `Walking ${ms.walkPct}% · ${m.steps.length.toLocaleString()} steps${pace}`,
            steps,
          ]);
        } else {
          parts.push([`Walking ${ms.walkPct}%`, steps]);
        }
        parts.push([`Still ${ms.stillPct}%`, muted]);
        if (Number.isFinite(ms.effortMg)) {
          const effortLabel = ms.effortWalking ? 'Walk effort' : 'Effort';
          parts.push([
            `${effortLabel} ${Math.round(ms.effortMg)} mg`,
            effortColor,
          ]);
        }
        if (ms.handlePct > 0)
          parts.push([`Handling / jolts ${ms.handlePct}%`, warn]);
      }
    } else {
      parts.push(['No motion sensor data in this recording', muted]);
    }
    return parts;
  },

  /**
   * Draw the Pulse & Steps rate view (heart rate + step rate curves).
   * Returns banner `[text, color]` entries.
   * @private
   */
  _drawHeartRateView(frame, yOf, { heart, steps, muted }) {
    const { idxStart, idxEnd } = frame;
    const A = AppState.analyzer;
    const rate = A.heartRate || [];
    const stepSeries = A.stepRate || [];
    const pulseFound = (i) => Number.isFinite(rate[i]?.val);
    const stepsFound = (i) => Number.isFinite(stepSeries[i]?.val);
    const found = (i) => pulseFound(i) || stepsFound(i);
    let anyFound = false;
    for (let i = idxStart; i <= idxEnd && !anyFound; i++)
      if (found(i)) anyFound = true;

    this._drawHeartLine(rate, pulseFound, frame, yOf, heart, 2);
    this._drawHeartLine(stepSeries, stepsFound, frame, yOf, steps, 2);

    const parts = [];
    const s = A.heartSummary;
    const st = A.stepSummary;
    if (s && Number.isFinite(s.bpm) && s.foundSec > 0) {
      const share = Math.round((100 * s.foundSec) / s.totalSec);
      let p = `Pulse ${Math.round(s.bpm)}/min · ${share}% of the recording`;
      if (HeartRate.mayBeFootsteps(s))
        p += ' · no GPS speed: may be steps if walking indoors';
      parts.push([p, heart]);
    }
    const stepTotalSec = st?.totalSec || s?.totalSec || 0;
    if (st && Number.isFinite(st.bpm) && st.foundSec > 0 && stepTotalSec > 0) {
      const share = Math.min(
        100,
        Math.round((100 * st.foundSec) / stepTotalSec),
      );
      const label =
        st.source === 'motion' && st.stepCount > 0
          ? `Steps ${Math.round(st.bpm)}/min · ${st.stepCount.toLocaleString()} steps · ${share}% of the recording`
          : `Steps ${Math.round(st.bpm)}/min · ${share}% of the recording`;
      parts.push([label, steps]);
    }
    if (parts.length && !anyFound) parts.push(['none here', muted]);
    if (!parts.length)
      parts.push([
        'No clear pulse or steps found · the pulse only shows when sitting still',
        heart,
      ]);
    return parts;
  },

  /** Draw the translucent summary pill in the top-left of the plot. @private */
  _drawViewBanner(parts, left, plotTop) {
    if (!parts.length) return;
    noStroke();
    textSize(10);
    textAlign(LEFT, TOP);
    const pad = 4;
    const gap = 12;
    const widths = parts.map(([t]) => textWidth(t));
    const tw =
      widths.reduce((sum, w) => sum + w, 0) +
      gap * (parts.length - 1) +
      pad * 2;
    fill(color(`${this.getThemeColor('--bg-card', '#ffffff')}d9`));
    rect(left + 6, plotTop + 4, tw, 16, 2);
    let tx = left + 6 + pad;
    parts.forEach(([t, c], k) => {
      fill(c);
      text(t, tx, plotTop + 7);
      tx += widths[k] + gap;
    });
  },

  drawHeartView(frame, { yMin, yMax }, grid) {
    const { viewStartTime, viewEndTime, plotTop, plotBottom } = frame;
    const mode = frame.view;
    const cfg = GSR_CONST.LOWER_GRAPH_MODES[mode];
    const yOf = (val) => map(val, yMin, yMax, plotBottom, plotTop);
    const colors = {
      heart: this.getThemeColor(cfg.colorVar, cfg.colorDefault),
      steps: this.getThemeColor('--color-steps', '#2563eb'),
      muted: this.getThemeColor('--color-raw', '#7c7c76'),
      warn: this.getThemeColor('--warning', '#cf7900'),
    };

    this.clearPulseRings();
    AppState._peakExcludeButtons = [];
    AppState._peakClickTargets = [];

    this.drawGridX(viewStartTime, viewEndTime, plotBottom);
    this.drawGridY(
      yMin,
      yMax,
      plotBottom,
      plotTop,
      grid.steps,
      grid.defaultStep,
      grid.unit,
    );

    const left = GSR_CONST.MARGIN.left;
    const right = width - GSR_CONST.MARGIN.right;
    push();
    drawingContext.beginPath();
    drawingContext.rect(left, plotTop, right - left, plotBottom - plotTop);
    drawingContext.clip();

    const parts =
      mode === 'motion'
        ? this._drawMotionView(frame, yOf, left, right, colors)
        : this._drawHeartRateView(frame, yOf, colors);
    pop();

    this._drawViewBanner(parts, left, plotTop);
  },
};
