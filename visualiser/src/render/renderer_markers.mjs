/**
 * GSRRenderer — peak markers (+ pulse-ring animation) and memorable-event
 * hotspot markers. Composed onto `GSRRenderer` in renderer.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { ResponseDynamics } from '../signal/response_dynamics.mjs';
import { EXCLUDED_STYLE, getQualityColor } from './renderer_constants.mjs';

export const RendererMarkers = {
  /**
   * Pixel-per-unit scale factors for the active full-height plot.
   * @private
   */
  _computeGraphScales(tMin, tMax, yMin, yMax, plotTop, plotBottom) {
    const tSpan = tMax - tMin;
    const xSpan = width - GSR_CONST.MARGIN.right - GSR_CONST.MARGIN.left;
    return {
      xScale: tSpan > 0 ? xSpan / tSpan : 0,
      yScale: yMax - yMin > 0 ? (plotTop - plotBottom) / (yMax - yMin) : 0,
    };
  },

  /**
   * True when a peak's onset-through-recovery span falls entirely outside
   * [tMin, tMax] and can be skipped without drawing.
   * @private
   */
  _peakOutOfView(p, tMin, tMax) {
    if (p.onsetTime > tMax) return true;
    if (
      p.time < tMin &&
      p.onsetTime < tMin &&
      (p.recoveryIndex === -1 ||
        p.recoveryIndex === undefined ||
        !AppState.analyzer.phasic ||
        !AppState.analyzer.phasic[p.recoveryIndex] ||
        AppState.analyzer.phasic[p.recoveryIndex].time < tMin)
    ) {
      return true;
    }
    return false;
  },

  /**
   * Screen-space position of a peak's apex and onset on the active plot.
   * @private
   */
  _computePeakScreenPos(
    p,
    tMin,
    scales,
    yMin,
    plotBottom,
    showPhasicRegion,
    markerSeries,
  ) {
    const xPeak = GSR_CONST.MARGIN.left + (p.time - tMin) * scales.xScale;
    const xOnset = GSR_CONST.MARGIN.left + (p.onsetTime - tMin) * scales.xScale;
    if (showPhasicRegion) {
      return {
        xPeak,
        xOnset,
        yPeak: plotBottom + (p.value - yMin) * scales.yScale,
        yOnset: plotBottom + (p.onsetValue - yMin) * scales.yScale,
      };
    }
    const series = markerSeries?.[p.index]
      ? markerSeries
      : AppState.analyzer.filtered;
    const yPeak = plotBottom + (series[p.index].val - yMin) * scales.yScale;
    return { xPeak, xOnset, yPeak, yOnset: yPeak };
  },

  /** @private */
  _drawPeakShadedRegion(
    p,
    tMin,
    scales,
    plotBottom,
    yMin,
    fillColor,
    xOnset,
    xPeak,
  ) {
    this._clipToPlot(() => {
      fill(fillColor);
      noStroke();
      beginShape();
      vertex(xOnset, plotBottom);
      for (let i = p.onsetIndex; i <= p.index; i++) {
        const xVal =
          GSR_CONST.MARGIN.left +
          (AppState.analyzer.phasic[i].time - tMin) * scales.xScale;
        const yVal =
          plotBottom + (AppState.analyzer.phasic[i].val - yMin) * scales.yScale;
        vertex(xVal, yVal);
      }
      vertex(xPeak, plotBottom);
      endShape(CLOSE);
    });
  },

  /**
   * Draw discrete SCR peak markers on the active full-height plot.
   * @param {number} tMin
   * @param {number} tMax
   * @param {number} yMin
   * @param {number} yMax
   * @param {number} plotTop
   * @param {number} plotBottom
   * @param {{ showPhasicRegion?: boolean, markerSeries?: Array<{time:number,val:number}>|null }} [opts]
   */
  drawPeakMarkers(tMin, tMax, yMin, yMax, plotTop, plotBottom, opts = {}) {
    const showPhasicRegion = !!opts.showPhasicRegion;
    const markerSeries = opts.markerSeries || null;

    // Reset before the guards below so a skipped pass (peaks toggle off) still
    // clears stale targets, and drawHotspotMarkers() appends to a clean list.
    AppState._peakExcludeButtons = [];
    AppState._peakClickTargets = [];

    if (
      !AppState.showPeaks ||
      !AppState.analyzer.peaks ||
      AppState.analyzer.peaks.length === 0
    )
      return;

    const scales = this._computeGraphScales(
      tMin,
      tMax,
      yMin,
      yMax,
      plotTop,
      plotBottom,
    );
    const canvasBg = this.getThemeColor('--canvas-bg', '#ffffff');

    for (let pIdx = 0; pIdx < AppState.analyzer.peaks.length; pIdx++) {
      const p = AppState.analyzer.peaks[pIdx];
      if (this._peakOutOfView(p, tMin, tMax)) continue;

      const { xPeak, xOnset, yPeak, yOnset } = this._computePeakScreenPos(
        p,
        tMin,
        scales,
        yMin,
        plotBottom,
        showPhasicRegion,
        markerSeries,
      );

      const isActive = pIdx === AppState.activePeakIndex;
      const isHovered =
        AppState.hoveredIndex >= p.onsetIndex &&
        AppState.hoveredIndex <= p.index;
      const isEmphasized = isActive || isHovered;

      const isExcluded = p.excluded === true;
      const qScore = p.qualityScore !== undefined ? p.qualityScore : 0.5;
      let peakColor = isExcluded
        ? EXCLUDED_STYLE.color
        : getQualityColor(qScore);
      if (
        !isExcluded &&
        (AppState.graphView === 'responseDynamics' ||
          AppState.lowerGraphMode === 'responseDynamics') &&
        p.speedLabel
      ) {
        peakColor = ResponseDynamics.getSpeedColor(p.speedLabel);
      }
      const lineClr = isExcluded ? EXCLUDED_STYLE.lineColor : peakColor;
      const dotWt = isExcluded ? EXCLUDED_STYLE.dotWeight : 1.2;
      const markerWt = isExcluded
        ? EXCLUDED_STYLE.weight
        : isEmphasized
          ? 1.5
          : 1;

      // Resting-state dot fill/stroke: a visibly-coloured (not fully
      // transparent) small dot so the full peak census reads as present at a
      // glance, while staying clearly lighter-weight than a hotspot (which
      // is solid-filled, larger, and carries a shaded region + connector).
      const restStroke = isExcluded ? color(lineClr) : color(`${peakColor}d0`);
      const restFill = isExcluded ? color(canvasBg) : color(`${peakColor}70`);

      if (showPhasicRegion && isEmphasized) {
        const fillClr = isExcluded
          ? color(lineClr + EXCLUDED_STYLE.fillAlpha)
          : color(`${peakColor}4b`);
        this._drawPeakShadedRegion(
          p,
          tMin,
          scales,
          plotBottom,
          yMin,
          fillClr,
          xOnset,
          xPeak,
        );

        stroke(
          isExcluded
            ? lineClr
            : this.getThemeColor('--color-phasic', '#008f3c'),
        );
        strokeWeight(dotWt);
        fill(canvasBg);
        circle(xOnset, yOnset, 6);
      }

      // Minor resting dot: small, visibly-coloured fill; solid + larger
      // only when hovered/active (exclusion state stays legible via its
      // own grey hollow treatment even at rest).
      stroke(
        isEmphasized
          ? isExcluded
            ? color(lineClr)
            : color(peakColor)
          : restStroke,
      );
      strokeWeight(markerWt);
      fill(
        isActive ? (isExcluded ? color(lineClr) : color(peakColor)) : restFill,
      );
      circle(xPeak, yPeak, isEmphasized ? 7 : 4);

      if (
        xPeak >= GSR_CONST.MARGIN.left &&
        xPeak <= width - GSR_CONST.MARGIN.right
      ) {
        AppState._peakClickTargets.push({
          idx: pIdx,
          x: xPeak,
          y: yPeak,
          r: 10,
        });
        if (
          !AppState.tourRunning &&
          (AppState.viewDuration < 300 || isActive || isHovered)
        ) {
          noStroke();
          if (isExcluded) fill(color(EXCLUDED_STYLE.color));
          else fill(peakColor);
          textSize(10);
          textStyle(BOLD);
          textAlign(CENTER, BOTTOM);
          let labelText = p.label || `#${pIdx + 1}`;
          if (labelText.length > 22) {
            labelText = `${labelText.substring(0, 19)}...`;
          }
          text(labelText, xPeak, yPeak - 8);
          textStyle(NORMAL);
        }
      }

      if (
        isHovered &&
        !AppState.tourRunning &&
        xPeak >= GSR_CONST.MARGIN.left &&
        xPeak <= width - GSR_CONST.MARGIN.right
      ) {
        this._addExcludeButton(xPeak, plotBottom, pIdx, isExcluded);
      }
    }
  },

  /**
   * DOM/CSS overlay for the expanding, fading pulse ring behind a hotspot
   * dot — restores the animation peak markers originally had before they
   * were deliberately made static/minor (see drawPeakMarkers()'s doc
   * comment), applied instead to the much smaller, curated hotspot set.
   *
   * The pulse is real DOM elements using styles.css's @keyframes
   * pulse-glow (also used by the map's .hotspot-glow-ring), so it runs on
   * the compositor and the canvas keeps rendering on demand rather than
   * repainting at ~60 fps for a few pulsing circles. One absolutely-
   * positioned div per ring, repositioned only when drawHotspotMarkers()
   * actually runs (pan/zoom/track-switch/toggle), not every frame.
   */
  _ensurePulseOverlay() {
    if (this._pulseOverlay?.isConnected) return this._pulseOverlay;
    const container = document.getElementById('canvasContainer');
    if (!container) return null;
    const overlay = document.createElement('div');
    overlay.id = 'hotspotPulseOverlay';
    overlay.style.cssText =
      'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; overflow:hidden;';
    container.appendChild(overlay);
    this._pulseOverlay = overlay;
    this._pulseRingEls = new Map();
    return overlay;
  },

  /**
   * Create/update the DOM ring for one hotspot pulse, keyed so repeated
   * calls across frames reuse the same element instead of re-creating it.
   * @private
   */
  _syncPulseRing(key, x, y, baseD, hotspotColor) {
    const overlay = this._ensurePulseOverlay();
    if (!overlay) return;
    const d = baseD * 2.33; // ring's natural size ~2.33x the dot, same ratio as the map's 28px ring around a 12px dot
    let el = this._pulseRingEls.get(key);
    if (!el) {
      el = document.createElement('div');
      el.className = 'graph-hotspot-pulse';
      overlay.appendChild(el);
      this._pulseRingEls.set(key, el);
    }
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.left = `${x - d / 2}px`;
    el.style.top = `${y - d / 2}px`;
    el.style.backgroundColor = hotspotColor;
    // Shown again on every draw; hidePulseRingsUnder() hides it if this
    // draw's tooltip covers it.
    el.style.visibility = '';
    el._box = { x: x - d / 2, y: y - d / 2, d };
  },

  /**
   * Hide the pulse rings that overlap a box drawn on the canvas (the hover
   * tooltip). The rings are DOM elements above the canvas, so they would
   * otherwise show through anything the canvas draws over them.
   */
  hidePulseRingsUnder(x, y, w, h) {
    if (!this._pulseRingEls) return;
    for (const el of this._pulseRingEls.values()) {
      const b = el._box;
      if (b && b.x < x + w && b.x + b.d > x && b.y < y + h && b.y + b.d > y) {
        el.style.visibility = 'hidden';
      }
    }
  },

  /**
   * Remove any pulse-ring divs not touched by the current
   * drawHotspotMarkers() pass (e.g. a hotspot that scrolled out of view or
   * belonged to a now-inactive track).
   * @private
   */
  _prunePulseRings(seenKeys) {
    if (!this._pulseRingEls) return;
    for (const [key, el] of this._pulseRingEls) {
      if (!seenKeys.has(key)) {
        el.remove();
        this._pulseRingEls.delete(key);
      }
    }
  },

  /**
   * Remove every pulse-ring div — called whenever there's nothing to show
   * (drawPlaceholder()) so a stale ring from a previous track/view can't be
   * left floating over an empty canvas.
   */
  clearPulseRings() {
    if (!this._pulseRingEls) return;
    for (const el of this._pulseRingEls.values()) el.remove();
    this._pulseRingEls.clear();
  },

  /**
   * peak object → its index in analyzer.peaks, memoised on the analyzer.
   *
   * Rebuilt only when the peaks array *reference* changes. analyzer.peaks is
   * always reassigned wholesale on a re-analysis and never spliced/sorted/
   * emptied in place (see analyzer.mjs), so identity is a sound cache key. Lets
   * drawHotspotMarkers() resolve memorableEvents entries — which are direct
   * peak object references — without a per-frame O(n) indexOf scan.
   */
  _peakIndexByObject(analyzer) {
    if (
      analyzer._peakIndexMap &&
      analyzer._peakIndexMapRef === analyzer.peaks
    ) {
      return analyzer._peakIndexMap;
    }
    const map = new Map();
    const peaks = analyzer.peaks;
    for (let i = 0; i < peaks.length; i++) map.set(peaks[i], i);
    analyzer._peakIndexMap = map;
    analyzer._peakIndexMapRef = peaks;
    return map;
  },

  /**
   * Draw "Hotspots" — analyzer.memorableEvents, the curated subset of peaks
   * likely to actually be noticed/remembered (fast, high-amplitude; see
   * computeSalienceScore()'s doc comment in signal/peak_shape.mjs). Deliberately
   * carries the bold, high-contrast styling drawPeakMarkers() used to apply
   * to every single peak: shaded elevated region, open onset dot, dashed
   * connector line, larger solid dots on both panels. That styling reads
   * fine at hotspot density (a handful to a few dozen per recording) in a
   * way it stopped being appropriate for the full peak census once that
   * census could run into the thousands.
   *
   * memorableEvents entries are the *same objects* as their corresponding
   * entries in analyzer.peaks (a filtered view, not a copy), so clicking a
   * hotspot reuses the normal peak focus/selection machinery by looking up
   * that real index — no separate selection state needed.
   */
  drawHotspotMarkers(tMin, tMax, yMin, yMax, plotTop, plotBottom, opts = {}) {
    const showPhasicRegion = !!opts.showPhasicRegion;
    const markerSeries = opts.markerSeries || null;
    if (
      !AppState.showHotspots ||
      !AppState.analyzer.memorableEvents ||
      AppState.analyzer.memorableEvents.length === 0
    ) {
      this.clearPulseRings();
      return;
    }

    const scales = this._computeGraphScales(
      tMin,
      tMax,
      yMin,
      yMax,
      plotTop,
      plotBottom,
    );

    const hotspotColor = this.getThemeColor('--color-hotspot', '#ff1744');
    const colorPhasic = this.getThemeColor('--color-phasic', '#008f3c');
    const canvasBg = this.getThemeColor('--canvas-bg', '#ffffff');
    // Pulse-ring positions are synced into DOM elements (see _syncPulseRing())
    // that animate via styles.css's own @keyframes pulse-glow instead of being
    // repainted into the canvas every frame — this set tracks which of those
    // elements are still current so stale ones (hotspot scrolled out of view,
    // track switched) get pruned at the end of this pass.
    const seenPulseKeys = new Set();
    // peak object → peaks[] index, so the per-hotspot realIdx lookup below is
    // O(1) instead of a per-frame indexOf scan (see _peakIndexByObject()).
    const peakIndexMap = this._peakIndexByObject(AppState.analyzer);

    for (const p of AppState.analyzer.memorableEvents) {
      if (this._peakOutOfView(p, tMin, tMax) || p.excluded) continue;

      const { xPeak, xOnset, yPeak, yOnset } = this._computePeakScreenPos(
        p,
        tMin,
        scales,
        yMin,
        plotBottom,
        showPhasicRegion,
        markerSeries,
      );

      const realIdx = peakIndexMap.has(p) ? peakIndexMap.get(p) : -1;
      const isActive = realIdx !== -1 && realIdx === AppState.activePeakIndex;

      if (showPhasicRegion) {
        this._drawPeakShadedRegion(
          p,
          tMin,
          scales,
          plotBottom,
          yMin,
          color(`${hotspotColor}4b`),
          xOnset,
          xPeak,
        );

        stroke(colorPhasic);
        strokeWeight(1.5);
        fill(canvasBg);
        circle(xOnset, yOnset, isActive ? 8 : 5);
      }

      const ringKey = `${realIdx}:${showPhasicRegion ? 'lower' : 'upper'}`;
      this._syncPulseRing(
        ringKey,
        xPeak,
        yPeak,
        isActive ? 9 : 6,
        hotspotColor,
      );
      seenPulseKeys.add(ringKey);
      stroke(hotspotColor);
      strokeWeight(2);
      fill(isActive ? color(hotspotColor) : color(canvasBg));
      circle(xPeak, yPeak, isActive ? 9 : 6);

      if (
        xPeak >= GSR_CONST.MARGIN.left &&
        xPeak <= width - GSR_CONST.MARGIN.right &&
        realIdx !== -1
      ) {
        AppState._peakClickTargets.push({
          idx: realIdx,
          x: xPeak,
          y: yPeak,
          r: 10,
        });
        noStroke();
        fill(hotspotColor);
        textSize(9);
        textStyle(BOLD);
        textAlign(CENTER, BOTTOM);
        text('★', xPeak, yPeak - 20);
        textStyle(NORMAL);
      }
    }

    this._prunePulseRings(seenPulseKeys);
  },

  /**
   * Draw synchronized photo and voice-note markers along the top edge of the
   * active GSR plot, plus translucent duration bands for voice notes.
   * Populates `AppState._mediaClickTargets` for click + horizontal drag in
   * `sketch_input.mjs`.
   */
  drawMediaMarkers(tMin, tMax, plotTop, plotBottom) {
    AppState._mediaClickTargets = [];
    const track = AppState.activeTrack;
    const items = track?.mediaItems;
    if (!items || items.length === 0 || track?.mediaHidden) return;

    const tSpan = tMax - tMin;
    const xSpan = width - GSR_CONST.MARGIN.right - GSR_CONST.MARGIN.left;
    if (tSpan <= 0 || xSpan <= 0) return;
    const xScale = xSpan / tSpan;
    const leftEdge = GSR_CONST.MARGIN.left;
    const rightEdge = width - GSR_CONST.MARGIN.right;
    const badgeY = plotTop + 12;

    for (const item of items) {
      if (!item.matched || !Number.isFinite(item.time)) continue;
      const endTime = item.time + (item.durationSec || 0);
      if (endTime < tMin || item.time > tMax) continue;

      const xStart = leftEdge + (item.time - tMin) * xScale;
      const isSelected = AppState.selectedMediaId === item.id;
      const isPhoto = item.type === 'photo';
      const accent = isPhoto ? '#0d9488' : '#7c3aed';

      // For voice notes, draw a subtle shaded duration span across the plot
      if (!isPhoto && item.durationSec > 0) {
        const xEnd = leftEdge + (endTime - tMin) * xScale;
        const rx0 = Math.max(leftEdge, xStart);
        const rx1 = Math.min(rightEdge, xEnd);
        if (rx1 > rx0) {
          noStroke();
          fill(
            isSelected
              ? 'rgba(124, 58, 237, 0.18)'
              : 'rgba(124, 58, 237, 0.08)',
          );
          rect(rx0, plotTop, rx1 - rx0, plotBottom - plotTop);
        }
      }

      if (xStart < leftEdge - 6 || xStart > rightEdge + 6) continue;

      // Subtle vertical guide line from badge down through the curve
      stroke(
        isSelected
          ? accent
          : isPhoto
            ? 'rgba(13, 148, 136, 0.35)'
            : 'rgba(124, 58, 237, 0.35)',
      );
      strokeWeight(isSelected ? 1.8 : 1);
      line(xStart, badgeY + 7, xStart, plotBottom);

      // Circular badge at the top of the plot
      const r = isSelected ? 9 : 7.5;
      stroke('#ffffff');
      strokeWeight(1.8);
      fill(accent);
      circle(xStart, badgeY, r * 2);

      // Crisp glyph inside badge
      noStroke();
      fill('#ffffff');
      textSize(isSelected ? 9 : 8);
      textAlign(CENTER, CENTER);
      text(isPhoto ? '●' : '♪', xStart, badgeY + 0.5);

      AppState._mediaClickTargets.push({
        id: item.id,
        x: xStart,
        y: badgeY,
        r: 12,
      });
    }
  },

  /**
   * Hit-test a canvas pointer coordinate against drawn media badges.
   * @returns {{ id: string, x: number, y: number, r: number } | null}
   */
  hitTestMediaMarker(mx, my) {
    const targets = AppState._mediaClickTargets;
    if (!targets || targets.length === 0) return null;
    for (let i = targets.length - 1; i >= 0; i--) {
      const t = targets[i];
      if (Math.hypot(mx - t.x, my - t.y) <= t.r) return t;
    }
    return null;
  },
};
