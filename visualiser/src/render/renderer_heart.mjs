// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRRenderer — Fast Ripple and Pulse & Steps views (from HeartRate).
 * Composed onto `GSRRenderer` in renderer.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { HeartRate } from '../signal/heart_rate.mjs';

export const RendererHeart = {
  /** Y range for the heart views: from found stretches in view where there are any. */
  heartRange(frame, mode) {
    const A = AppState.analyzer;
    const { idxStart, idxEnd } = frame;
    const rate = A.heartRate;
    const steps = A.stepRate || [];
    const pulse = A.heartPulse;
    const found = (i) =>
      Number.isFinite(rate[i]?.val) || Number.isFinite(steps[i]?.val);
    if (mode === 'heartRate') {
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
    }
    let m = 0;
    for (let i = idxStart; i <= idxEnd; i++) {
      if (!found(i)) continue;
      const v = Math.abs(pulse[i]?.val ?? 0);
      if (v > m) m = v;
    }
    if (m === 0) {
      const abs = [];
      const step = Math.max(1, Math.floor((idxEnd - idxStart) / 4000));
      for (let i = idxStart; i <= idxEnd; i += step)
        if (pulse[i]) abs.push(Math.abs(pulse[i].val));
      abs.sort((p, q) => p - q);
      m = abs.length ? abs[Math.floor(abs.length * 0.98)] : 1;
    }
    m = Math.max(m, 0.5) * 1.15;
    return { yMin: -m, yMax: m };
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
        }
        v(x, y);
        last = [x, y];
      } else if (open) {
        if (smooth && last) curveVertex(last[0], last[1]);
        endShape();
        open = false;
      }
    }
  },

  drawHeartView(frame, { yMin, yMax }, grid) {
    const { viewStartTime, viewEndTime, bodyStartTime, bodyEndTime } = frame;
    const { plotTop, plotBottom, idxStart, idxEnd } = frame;
    const A = AppState.analyzer;
    const mode = frame.view;
    const cfg = GSR_CONST.LOWER_GRAPH_MODES[mode];
    const rate = A.heartRate || [];
    const steps = A.stepRate || [];
    const pulse = A.heartPulse || [];
    const yOf = (val) => map(val, yMin, yMax, plotBottom, plotTop);
    const colorHeart = this.getThemeColor(cfg.colorVar, cfg.colorDefault);
    const colorSteps = this.getThemeColor('--color-steps', '#2563eb');
    const colorMuted = this.getThemeColor('--color-raw', '#7c7c76');
    const pulseFound = (i) => Number.isFinite(rate[i]?.val);
    const stepsFound = (i) => Number.isFinite(steps[i]?.val);
    const found = (i) => pulseFound(i) || stepsFound(i);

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

    push();
    const left = GSR_CONST.MARGIN.left;
    drawingContext.beginPath();
    drawingContext.rect(
      left,
      plotTop,
      width - GSR_CONST.MARGIN.right - left,
      plotBottom - plotTop,
    );
    drawingContext.clip();

    let anyFound = false;
    for (let i = idxStart; i <= idxEnd && !anyFound; i++)
      if (found(i)) anyFound = true;

    if (mode === 'heartPulse') {
      this._drawHeartLine(
        pulse,
        (i) => !found(i),
        frame,
        yOf,
        color(`${colorMuted}66`),
        1,
      );
      this._drawHeartLine(pulse, pulseFound, frame, yOf, colorHeart, 1.6);
      this._drawHeartLine(pulse, stepsFound, frame, yOf, colorSteps, 1.6);
      const pxPerSec =
        (width - GSR_CONST.MARGIN.right - left) / (bodyEndTime - bodyStartTime);
      const marks = [
        [A.heartBeats || [], colorHeart],
        [A.stepBeats || [], colorSteps],
      ];
      for (const [beats, colorMark] of pxPerSec >= 15 ? marks : []) {
        noStroke();
        fill(colorMark);
        for (const b of beats) {
          if (b.time < bodyStartTime || b.time > bodyEndTime) continue;
          const i = b.index;
          const i1 = Math.min(pulse.length - 1, i + 1);
          const f =
            pulse[i1].time > pulse[i].time
              ? (b.time - pulse[i].time) / (pulse[i1].time - pulse[i].time)
              : 0;
          const val = pulse[i].val + f * (pulse[i1].val - pulse[i].val);
          circle(
            map(
              b.time,
              bodyStartTime,
              bodyEndTime,
              left,
              width - GSR_CONST.MARGIN.right,
            ),
            yOf(val),
            5,
          );
        }
      }
    } else {
      this._drawHeartLine(rate, pulseFound, frame, yOf, colorHeart, 2);
      this._drawHeartLine(steps, stepsFound, frame, yOf, colorSteps, 2);
    }
    pop();

    const s = A.heartSummary;
    const st = A.stepSummary;
    const parts = [];
    if (s && Number.isFinite(s.bpm) && s.foundSec > 0) {
      const share = Math.round((100 * s.foundSec) / s.totalSec);
      let p = `Pulse ${Math.round(s.bpm)}/min · ${share}% of the recording`;
      if (HeartRate.mayBeFootsteps(s))
        p += ' · no GPS speed: may be steps if walking indoors';
      parts.push([p, colorHeart]);
    }
    if (st && Number.isFinite(st.bpm) && st.foundSec > 0 && s?.totalSec > 0) {
      const share = Math.min(100, Math.round((100 * st.foundSec) / s.totalSec));
      const label =
        st.source === 'motion' && st.stepCount > 0
          ? `Steps ${Math.round(st.bpm)}/min · ${st.stepCount.toLocaleString()} steps · ${share}% of the recording`
          : `Steps ${Math.round(st.bpm)}/min · ${share}% of the recording`;
      parts.push([label, colorSteps]);
    }
    if (parts.length && !anyFound) parts.push(['none here', colorMuted]);
    if (!parts.length)
      parts.push([
        'No clear pulse or steps found · the pulse only shows when sitting still',
        colorHeart,
      ]);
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
};
