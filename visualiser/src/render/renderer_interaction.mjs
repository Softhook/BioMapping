/**
 * GSRRenderer — click/hit-testing (peak targets, the exclude button) and
 * graph-scrub hover handling.
 * Extracted module for GSRRenderer click/hit-testing (peak targets, the exclude button)
 * and graph-scrub hover handling. Exported as `RendererInteraction` and composed
 * onto `GSRRenderer` in renderer.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRMediaGraph } from '../media/media_graph.mjs';
import { MovementJolts } from '../signal/movement_jolts.mjs';
import { ResponseDynamics } from '../signal/response_dynamics.mjs';
import { EXCLUDE_BTN } from './renderer_constants.mjs';

export const RendererInteraction = {
  /**
   * Queue a small exclude ✕ or re-include ＋ button for drawExcludeButtons().
   * Called per-peak from drawPeakMarkers when the scrub line is near.
   */
  _addExcludeButton(xPeak, yBottomU, peakIdx, isExcluded) {
    // Stored for hit-testing in mousePressed and hover cursor
    AppState._peakExcludeButtons.push({
      idx: peakIdx,
      x: xPeak,
      y: yBottomU + EXCLUDE_BTN.offsetY,
      r: EXCLUDE_BTN.r + 4,
      isExcluded,
    });
  },

  /**
   * Draw the queued exclude buttons. Separate from the peak markers so they
   * go on top of the greyed start of the graph, which is drawn over the
   * markers.
   */
  drawExcludeButtons() {
    const btnR = EXCLUDE_BTN.r;
    for (const btn of AppState._peakExcludeButtons || []) {
      const btnColor = btn.isExcluded ? '#008f3c' : '#d10024';

      noStroke();
      fill(color(`${btnColor}1a`));
      circle(btn.x, btn.y, btnR * 2 + 3);

      stroke(btnColor);
      strokeWeight(1);
      noFill();
      circle(btn.x, btn.y, btnR * 2 + 1);
      noStroke();

      fill(btnColor);
      textSize(8);
      textStyle(BOLD);
      textAlign(CENTER, CENTER);
      text(btn.isExcluded ? '+' : EXCLUDE_BTN.symbol, btn.x, btn.y);
      textStyle(NORMAL);
    }
  },

  /**
   * Return the exclude button under a canvas (mx, my), or null. Pure hit-test
   * shared by the click handler and the hover-cursor probe.
   */
  _hitExcludeButton(mx, my) {
    const btns = AppState._peakExcludeButtons;
    if (!btns || btns.length === 0) return null;
    for (const btn of btns) {
      const dx = mx - btn.x;
      const dy = my - btn.y;
      if (dx * dx + dy * dy <= btn.r * btn.r) return btn;
    }
    return null;
  },

  /**
   * Return the peak click-target under a canvas (mx, my), or null.
   */
  _hitPeakTarget(mx, my) {
    const targets = AppState._peakClickTargets;
    if (!targets || targets.length === 0) return null;
    for (const target of targets) {
      const dx = mx - target.x;
      const dy = my - target.y;
      if (dx * dx + dy * dy <= target.r * target.r) return target;
    }
    return null;
  },

  /**
   * Check if a canvas (mouseX, mouseY) click hits any exclude button.
   * If so, toggle exclusion for that peak and return true.
   * Called from mousePressed (sketch_input.mjs) before starting any drag.
   */
  checkExcludeHit(mx, my) {
    const btn = this._hitExcludeButton(mx, my);
    if (btn) {
      Controllers.ui?.togglePeakExclusion?.(btn.idx);
      return true;
    }
    return false;
  },

  /**
   * Check if canvas pointer is hovering over any exclude button without triggering a toggle.
   */
  isOverExclude(mx, my) {
    return this._hitExcludeButton(mx, my) !== null;
  },

  /**
   * Check if a canvas (mouseX, mouseY) click hits any peak dot or line on the graph.
   * If so, focus/highlight the peak across all views and return true.
   */
  checkPeakClick(mx, my) {
    const target = this._hitPeakTarget(mx, my);
    if (target) {
      Controllers.ui?.focusOnPeak?.(target.idx, 'graph');
      return true;
    }
    return false;
  },

  /**
   * Check if canvas pointer is hovering over any peak target without focusing.
   */
  isOverPeak(mx, my) {
    return this._hitPeakTarget(mx, my) !== null;
  },

  // Hide every surface's scrub cursor and release graph ownership of it. Used
  // by handleScrubber()'s early-return branches. The 3D globe and 2D map both
  // listen on the 'scrub' event (see events_timeline.mjs / globe3d_view.mjs).
  _clearScrub() {
    AppState.hoveredIndex = -1;
    if (AppState.scrubSource === 'graph') AppState.scrubSource = null;
    AppState.emit('scrub', { clear: true, source: 'graph' });
  },

  handleScrubber(tMin, tMax, yMin, yMax, plotTop, plotBottom) {
    const view = AppState.graphView || 'signal';
    // When the 3D globe owns the cursor (the user is hovering the 3D track),
    // draw the scrubber from AppState.hoveredIndex directly and skip the mouse
    // hit-testing below — otherwise this per-frame pass would immediately wipe
    // the hover the globe just set (the mouse isn't over this canvas).
    // A running 3D tour ('tour') owns it too, but only while the pointer is
    // off the graph: pointing at the graph shows that moment instead, and
    // the tour takes the cursor back on its next step.
    let externalHover =
      AppState.scrubSource === 'globe' && AppState.hoveredIndex >= 0;
    const tourHover =
      AppState.scrubSource === 'tour' && AppState.hoveredIndex >= 0;

    if (!externalHover) {
      // Whatever the reason the canvas isn't reachable — collapsed panel
      // (visibility:hidden), collective view (display:none), the map's
      // fullscreen overlay sitting on top (z-index 9999) — a real hit-test at
      // the cursor's screen position is the one check that stays correct
      // without needing a dedicated AppState flag per hiding mechanism. p5's
      // own mouseX/mouseY and the mouseenter/mouseleave-driven mouseOverCanvas
      // flag are computed from the canvas' own layout box, which can go stale
      // or keep overlapping whatever took its place once the canvas is hidden
      // by CSS rather than actually moved/removed.
      const onCanvas =
        AppState.myCanvas &&
        (typeof document.elementFromPoint !== 'function' ||
          document.elementFromPoint(winMouseX, winMouseY) ===
            AppState.myCanvas.elt);
      const onPlot =
        onCanvas &&
        mouseX >= GSR_CONST.MARGIN.left &&
        mouseX <= width - GSR_CONST.MARGIN.right &&
        mouseY >= GSR_CONST.MARGIN.top &&
        mouseY <= plotBottom &&
        !AppState.isDragging &&
        !GSRMediaGraph.dragging;
      if (!onPlot) {
        if (!tourHover) {
          this._clearScrub();
          return;
        }
        externalHover = true;
      }
    }

    if (
      !AppState.analyzer.raw ||
      AppState.analyzer.raw.length === 0 ||
      !AppState.analyzer.filtered ||
      AppState.analyzer.filtered.length === 0 ||
      !AppState.analyzer.tonic ||
      AppState.analyzer.tonic.length === 0 ||
      !AppState.analyzer.phasic ||
      AppState.analyzer.phasic.length === 0
    ) {
      if (!externalHover) this._clearScrub();
      return;
    }

    if (!externalHover) {
      const hoverTime = map(
        mouseX,
        GSR_CONST.MARGIN.left,
        width - GSR_CONST.MARGIN.right,
        tMin,
        tMax,
      );
      AppState.hoveredIndex = AppState.analyzer.findClosestIndex(hoverTime);
      if (AppState.hoveredIndex === -1) return;
      AppState.scrubSource = 'graph';
    }

    const dRaw = AppState.analyzer.raw[AppState.hoveredIndex];
    if (!dRaw) return;

    // A graph hover drives the other surfaces' cursors through the 'scrub'
    // event. A globe-owned (external) hover already emitted its own 'scrub',
    // so don't echo it back.
    if (!externalHover) {
      // The reading's place (Response delay back along the smoothed path the
      // map draws), so the dot sits on the drawn line where its peak marker is.
      const coords = AppState.analyzer.placeOf(AppState.hoveredIndex);
      if (coords) {
        AppState.emit('scrub', {
          lat: coords.lat,
          lon: coords.lon,
          index: AppState.hoveredIndex,
          source: 'graph',
        });
      } else {
        AppState.emit('scrub', { clear: true, source: 'graph' });
      }
    }

    const dFilt = AppState.analyzer.filtered[AppState.hoveredIndex];
    const dTonic = AppState.analyzer.tonic[AppState.hoveredIndex];
    const dPhasic = AppState.analyzer.phasic[AppState.hoveredIndex];
    // An external (globe-owned) index can briefly outrun a just-reanalysed
    // series on a track switch — bail rather than throw on the .val reads.
    if (!dFilt || !dTonic || !dPhasic) return;

    // Lower graph may be showing phasic or one of the continuous alternatives
    // (peak density / phasic AUC / arousal index) — track the scrubber dot
    // and tooltip row against whichever series is actually plotted.
    const lowerMode =
      (GSR_CONST.LOWER_GRAPH_MODES && AppState.lowerGraphMode) || 'phasic';
    let lowerCfg = GSR_CONST.LOWER_GRAPH_MODES?.[lowerMode] || {
      label: 'Phasic (SCR)',
      unit: 'μS',
      decimals: 4,
      colorVar: '--color-phasic',
      colorDefault: '#008f3c',
    };
    // Matching pursuit's driver and cvxEDA's driver are different physical
    // quantities (µS vs µS/s — see GSR_CONST.DRIVER_UNIT_BY_ALGORITHM's
    // comment); pick the tooltip's unit/decimals by whichever detector
    // actually produced the currently-plotted series.
    if (lowerMode === 'phasicDriver' && GSR_CONST.DRIVER_UNIT_BY_ALGORITHM) {
      const driverCfg =
        GSR_CONST.DRIVER_UNIT_BY_ALGORITHM[
          AppState.analyzer._driverAlgorithm
        ] || GSR_CONST.DRIVER_UNIT_BY_ALGORITHM.matching_pursuit;
      lowerCfg = {
        ...lowerCfg,
        unit: driverCfg.unit,
        decimals: driverCfg.decimals,
      };
    }
    const lowerSeries =
      lowerMode === 'responseDynamics'
        ? AppState.analyzer.phasic
        : AppState.analyzer[lowerMode] || AppState.analyzer.phasic;
    let dLower = lowerSeries[AppState.hoveredIndex] || dPhasic;
    // Pulse & Steps view: one dot, on whichever rate is found here.
    // Guarded on lowerMode so hovering in other views doesn't synchronously
    // trigger the lazy HeartRate FFT/Viterbi pipeline.
    const dSteps =
      lowerMode === 'heartRate'
        ? AppState.analyzer.stepRate?.[AppState.hoveredIndex]
        : null;
    const onSteps =
      lowerMode === 'heartRate' &&
      !Number.isFinite(dLower.val) &&
      Number.isFinite(dSteps?.val);
    if (onSteps) dLower = dSteps;

    const xScrub = map(
      dRaw.time,
      tMin,
      tMax,
      GSR_CONST.MARGIN.left,
      width - GSR_CONST.MARGIN.right,
    );

    const scrubberColor = this.getThemeColor(
      '--canvas-scrubber',
      'rgba(17, 17, 17, 0.25)',
    );
    const colorFiltered = this.getThemeColor('--color-filtered', '#005bc4');
    const colorSteps = this.getThemeColor('--color-steps', '#2563eb');
    const textSec = this.getThemeColor('--text-secondary', '#444444');
    let colorLower = onSteps
      ? colorSteps
      : this.getThemeColor(lowerCfg.colorVar, lowerCfg.colorDefault);
    let motionState = null;
    if (lowerMode === 'motion') {
      const m = AppState.analyzer.motionSummary;
      const idx = AppState.hoveredIndex;
      if (!m?.valid[idx] || !Number.isFinite(dLower.val)) {
        colorLower = textSec;
      } else if (MovementJolts.isMotionJolt(m, idx)) {
        motionState = 'handling';
        colorLower = this.getThemeColor('--warning', '#cf7900');
      } else if (m.isMoving[idx]) {
        motionState = 'walking';
        colorLower = colorSteps;
      } else {
        motionState = m.isStill[idx] ? 'still' : 'moving';
        colorLower = textSec;
      }
    }

    stroke(scrubberColor);
    strokeWeight(1);
    line(xScrub, GSR_CONST.MARGIN.top, xScrub, plotBottom);

    // Time label on scrubber — in the top margin above the single plot
    const gapCenter = GSR_CONST.MARGIN.top - 6;
    fill(color(colorFiltered));
    noStroke();
    textSize(10);
    textStyle(BOLD);
    textAlign(CENTER, CENTER);
    // The axis is place time: the reading's time less the Response delay.
    const labelTime = dRaw.time - (AppState.analyzer.responseDelay || 0);
    text(`${labelTime.toFixed(1)}s`, xScrub, gapCenter);
    textStyle(NORMAL);

    const yOf = (val) => map(val, yMin, yMax, plotBottom, plotTop);

    if (view === 'signal') {
      stroke(colorFiltered);
      fill(colorFiltered);
      circle(xScrub, yOf(dFilt.val), 6);
      // Phasic dot on the same µS axis, only while that overlay is shown
      if (AppState.showPhasic && dPhasic) {
        const cPhasic = this.getThemeColor('--color-phasic', '#008f3c');
        stroke(cPhasic);
        fill(cPhasic);
        circle(xScrub, yOf(dPhasic.val), 6);
      }
    } else if (Number.isFinite(dLower.val)) {
      // Pulse and step rates are blank where none was found: no dot there.
      stroke(colorLower);
      fill(colorLower);
      circle(xScrub, yOf(dLower.val), 6);
    }

    // The floating tooltip is anchored to mouseX/mouseY; when the hover is
    // driven from the 3D globe the mouse is off this canvas, so the scrubber
    // line + dots + time label above are the readout and the tooltip is skipped.
    if (externalHover) return;

    // Check if hovered index is near a detected peak — show quality info
    let nearPeakInfo = null;
    if (AppState.analyzer.peaks && AppState.analyzer.peaks.length > 0) {
      const halfSec = Math.round(AppState.analyzer.sampleRate * 0.5);
      for (const pk of AppState.analyzer.peaks) {
        if (Math.abs(AppState.hoveredIndex - pk.index) <= halfSec) {
          nearPeakInfo = pk;
          break;
        }
      }
    }

    // Only attach an extra tooltip row when the lower graph isn't showing
    // plain Phasic — the Phasic row already covers that case below.
    // 'Phasic AUC' becomes 'Phasic AUC (ISCR)' when the series integrated the
    // deconvolved driver (see analyzer.computePhasicAUC).
    const lowerLabel =
      lowerMode === 'responseDynamics'
        ? 'Rise speed:'
        : lowerMode === 'heartRate'
          ? onSteps
            ? 'Steps:'
            : 'Heart rate:'
          : lowerCfg.label +
            (lowerMode === 'phasicAUC' && AppState.analyzer.phasicAUCIsISCR
              ? ' (ISCR)'
              : '') +
            ':';
    let extraValStr = `${dLower.val.toFixed(lowerCfg.decimals)} ${lowerCfg.unit}`;
    let extraColor = colorLower;
    if (lowerMode === 'responseDynamics') {
      const dynSeries = AppState.analyzer.responseDynamics || [];
      const dDyn = dynSeries[AppState.hoveredIndex];
      const dynVal = dDyn ? dDyn.val : 0;
      const tip = ResponseDynamics.formatTooltip(dynVal, textSec);
      extraValStr = tip.valueStr;
      extraColor = tip.color;
    }
    // Motion view: show dynamic acceleration in mg, movement state, and 5 s effort (MAD).
    if (lowerMode === 'motion') {
      if (!motionState) {
        extraValStr = 'no data';
      } else {
        const sign = dLower.val > 0 ? '+' : '';
        const mad =
          AppState.analyzer.motionSummary?.madMg?.[AppState.hoveredIndex];
        const effortPart = Number.isFinite(mad)
          ? ` · effort ${Math.round(mad)} mg`
          : '';
        extraValStr = `${sign}${Math.round(dLower.val)} mg (${motionState}${effortPart})`;
      }
    }
    // Pulse & Steps view: say so where neither a pulse nor steps were found.
    if (lowerMode === 'heartRate') {
      const r = AppState.analyzer.heartRate?.[AppState.hoveredIndex]?.val;
      const st = dSteps?.val;
      const rate = Number.isFinite(r) ? r : Number.isFinite(st) ? st : NaN;
      extraValStr = Number.isFinite(rate)
        ? `${Math.round(rate)}/min`
        : 'no clear pulse or steps';
    }
    const extraMetric =
      lowerMode !== 'phasic'
        ? {
            label: lowerLabel,
            color: extraColor,
            valueStr: extraValStr,
          }
        : null;

    // Extra tooltip rows for whichever background-band overlays are on —
    // one {label, color, valueStr} entry each, in display order. Drawing a
    // new overlay's row is just pushing another entry here; drawTooltip()
    // itself doesn't need to know how many there are or what they mean.
    // They are place data, so they come from the row at the cursor's place
    // time (the same row the band under the cursor is drawn from), not from
    // the hovered reading. Before 0 there is no place.
    const A = AppState.analyzer;
    const placeTime = dRaw.time - (A.responseDelay || 0);
    const dPlace =
      placeTime >= A.raw[0].time ? A.raw[A.findClosestIndex(placeTime)] : null;
    const extraRows = [];
    if (extraMetric) extraRows.push(extraMetric);
    // Movement jolts are skin data, so they're read at the hovered reading's time.
    if (MovementJolts.spanAt(A.movementJolts, dRaw.time))
      extraRows.push({
        label: 'Movement:',
        color: this.getThemeColor('--warning', '#cf7900'),
        valueStr: 'jolts in reading',
      });
    if (AppState.showOsmContext && dPlace) {
      const osmClass = this._classifyOsmContext(dPlace);
      if (osmClass)
        extraRows.push({
          label: 'Context:',
          color: osmClass.color,
          valueStr: osmClass.label,
        });
    }
    if (AppState.showNdviContext && dPlace) {
      const ndvi = this._ndviColorAt(A, dPlace);
      if (ndvi)
        extraRows.push({
          label: 'NDVI:',
          color: ndvi.color,
          valueStr: ndvi.value.toFixed(2),
        });
    }
    if (AppState.showEmFogContext && dPlace) {
      const emFog = this._emFogColorAt(A, dPlace);
      if (emFog)
        extraRows.push({
          label: 'EM Fog:',
          color: emFog.color,
          valueStr: emFog.value.toFixed(1),
        });
    }

    this.drawTooltip(
      placeTime,
      dRaw.val,
      dFilt.val,
      dTonic.val,
      dPhasic.val,
      nearPeakInfo,
      extraRows,
    );
  },
};
