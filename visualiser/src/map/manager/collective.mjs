/**
 * GSRMapManager — collective / multi-track view rendering (one link of the
 * class chain in map/map.mjs).
 *
 * renderCollectiveData() overlays every active track (dashed paths + per-track
 * peak/hotspot markers via the manager/peaks.mjs methods), runs one global
 * spatial-clustering pass, frames the combined bounds, and calls
 * renderContours(); renderContours() turns collectiveManager.generateContourSurface()
 * output into the shaded surface overlay (+ optional hillshade relief and
 * coverage hatch) and the smoothed isoline polylines. clearCollectiveLayers() /
 * clearContours() tear those down.
 */
import { AppState } from '../../core/app_state.mjs';
import { GSR_CONST } from '../../core/constants.mjs';
import { GeoUtils } from '../../gps/geo_utils.mjs';
import { resyncCollectiveMedia } from '../../media/collective_media_layer.mjs';
import { GSRLabelManager } from '../../render/label_placement.mjs';
import { StatsMath } from '../../signal/stats_math.mjs';
import { GSRSpatialClustering } from '../../spatial/spatial_clustering.mjs';
import { Hillshade } from '../hillshade.mjs';
import { MapColors } from '../map_colors.mjs';
import { GSRMapArousalPlaces } from './arousal_places.mjs';

/**
 * GSRMapManager: the whole class chain, for calls to methods that later links define.
 * @import { GSRMapManager } from '../map.mjs'
 */

export class GSRMapCollective extends GSRMapArousalPlaces {
  /**
   * Remove all collective track paths and peak markers from the map.
   */
  clearCollectiveLayers() {
    // The collective per-track layers live in the track
    // layerGroups — clear them here too (idempotent with clearMap) so the
    // "uncheck the last track" path (which calls this without a re-render)
    // can't leave a stale group behind.
    this._clearRenderedTrackGroups();
    this._clearArousalPlaceLayers();
    this._lastArousalInput = null;
    this._lastCollectiveSignature = null;
    this._lastLabelRelayout = null;
    this._labelledPeakEntries = [];
    this.clearContours();
    this._clearRfFluid();
    // There is no graph to scrub in collective view — drop any scrub indicator
    // left over from single-track hover. clearMap covers the full clearAll()
    // path; this covers the 0-active-tracks path, which only calls
    // clearCollectiveLayers() (and noLoop() stops handleScrubber from hiding it).
    if (this.scrubMarker && this.map?.hasLayer(this.scrubMarker)) {
      this.map.removeLayer(this.scrubMarker);
    }
  }

  /**
   * Remove only the topographic isolines layer from the map.
   */
  clearContours() {
    this.contourLayers = this._clearLayerGroup(this.contourLayers);
    // The SVG export draws from this: kept, it would put Collective view's
    // surface into a later export of one walk.
    this.surfaceData = null;
    if (this.surfaceOverlay) {
      this.map.removeLayer(this.surfaceOverlay);
      this.surfaceOverlay = null;
    }
    if (this.coverageOverlay) {
      this.map.removeLayer(this.coverageOverlay);
      this.coverageOverlay = null;
    }
  }

  /**
   * Update just the shaded contour overlay opacity during slider drags without
   * rebuilding contours or per-track layers.
   * @param {number} opacity
   */
  setSurfaceOpacity(opacity) {
    if (
      this.surfaceOverlay &&
      typeof this.surfaceOverlay.setOpacity === 'function'
    ) {
      this.surfaceOverlay.setOpacity(opacity);
    }
  }

  /**
   * Recompute and redraw only the collective contour surface and isolines,
   * keeping each walk's dashed path, peak markers, hotspots, and Arousal Places
   * untouched. Falls back to renderCollectiveData() when nothing is drawn yet.
   */
  refreshCollectiveContours(collectiveManager, contourParams = {}) {
    const activeTracks = collectiveManager?.getActiveTracks?.() || [];
    const sig = this._getTrackSetSignature?.(collectiveManager);
    if (
      !this.map ||
      activeTracks.length === 0 ||
      !this._renderedTrackGroups ||
      this._renderedTrackGroups.size === 0 ||
      !sig ||
      this._lastCollectiveSignature !== sig
    ) {
      this.renderCollectiveData(collectiveManager, contourParams);
      return;
    }

    this.renderContours(collectiveManager, contourParams);
    this.updateLegend();
    AppState.emit('map:rendered');
  }

  /**
   * Render all active tracks overlaid simultaneously, then draw contour lines.
   */
  renderCollectiveData(collectiveManager, contourParams = {}) {
    this.clearAll(); // Clear single-track drawing + prior collective layers

    const activeTracks = collectiveManager.getActiveTracks();
    if (activeTracks.length === 0) {
      // Force a re-fit next time any track becomes active again — otherwise if the user
      // pans/zooms elsewhere while the collective view is empty, then reactivates the exact
      // same track set later, the stale signature below would wrongly look "unchanged" and
      // skip re-framing them.
      this._lastFitBoundsTrackSet = null;
      this._lastCollectiveSignature = null;
      return;
    }

    // Signature of which tracks are active — used below to only auto-fit the viewport when
    // the active track set actually changed, not on every contour/cluster slider re-render.
    const trackSetSignature = this._getTrackSetSignature(collectiveManager);

    const allActivePeaksAcrossTracks = [];
    const collectiveDrawPoints = [];
    // Per-track drawPoints/osmGeoms references (not concatenated) so
    // RFFluidRenderer.setDataForTracks() can reuse cached fan-cast geometry
    // for tracks whose data didn't change (see that method's doc comment).
    const rfTracksData = [];

    // 1. Draw dashed, semi-transparent paths for each track and gather active
    //    peaks for Arousal Places. Label projection runs after auto-fit below
    //    so screen-space layout uses the fitted zoom on first entry.
    const drawnTracks = [];

    activeTracks.forEach((track) => {
      const p = track.gpsFilterParams || {};

      // Each active track owns a layerGroup; all of this
      // track's collective layers (path, peaks, connectors, hotspots) render
      // into it, so removal/deactivation of the track reduces to
      // map.removeLayer(track.layerGroup).
      const layerGroup = this._getTrackLayerGroup(track);

      // Use cached GPS pipeline (cache keyed by track id)
      const { drawPoints } = this._getOrBuildDrawPoints(
        track.id,
        track.analyzer,
        p,
      );
      if (drawPoints.length > 0) {
        collectiveDrawPoints.push(...drawPoints);
        rfTracksData.push({
          id: track.id,
          drawPoints,
          osmGeoms: track.analyzer?.osmGeoms,
        });
      }

      if (drawPoints.length < 2) return;

      const latlngs = drawPoints.map((pt) => [pt.lat, pt.lon]);
      const trackColor = track.color || '#0ea5e9';

      const poly = L.polyline(latlngs, {
        color: trackColor,
        weight: 3,
        opacity: 0.35,
        dashArray: '5, 8',
      });
      this._attachTrackLayer(
        track,
        poly,
        'collectivePath',
        Boolean(this.showTracks),
        layerGroup,
      );

      // Collect active peaks for Arousal Places.
      track.analyzer.peaks.forEach((peak) => {
        const coords = track.analyzer.placeOf(peak.index);
        if (!coords || peak.excluded) return;
        allActivePeaksAcrossTracks.push({
          lat: coords.lat,
          lon: coords.lon,
          amplitude: peak.amplitude,
          trackId: track.id,
          time: peak.time - (track.analyzer.responseDelay || 0),
        });
      });

      drawnTracks.push({ track, layerGroup, trackColor });

      // Hotspot markers for this track — same shared icon/styling as the
      // single-track view (_renderHotspotMarkers), deliberately NOT
      // track-coloured like the regular collective peak dots above: a
      // hotspot's whole point is to stand out as "one of the biggest events,
      // in any track," so it keeps the fixed hotspot-red across every track
      // rather than blending into that track's own color scheme.
      this._renderCollectiveTrackHotspots(track);
    });

    if (collectiveDrawPoints.length > 0) {
      this._lastDrawPoints = collectiveDrawPoints;
    }
    this._lastCollectiveSignature = trackSetSignature;
    if (this.rfFluidRenderer && rfTracksData.length > 0) {
      this.rfFluidRenderer.setDataForTracks(rfTracksData);
    }
    this._updateRfFluidButtonState(
      activeTracks.some((t) => t.analyzer?.hasRfData),
    );

    // Collective Arousal Places across every active track (manager/arousal_places.mjs).
    // Rendered before the global label pass so media-pin halo boxes reflect the
    // current Arousal Places and labels step cleanly around them.
    this._renderArousalPlacesFor(
      allActivePeaksAcrossTracks,
      activeTracks.map((t) => this._placesTrack(t.id, t.analyzer)),
      { collective: true, activeTrackCount: activeTracks.length },
    );

    // 2. Zoom and Pan Map to fit collective bounding envelope BEFORE projecting
    //    screen-space text labels and media obstacle boxes — only when the active
    //    track set actually changed, not on every slider tweak.
    if (trackSetSignature !== this._lastFitBoundsTrackSet) {
      const bounds = collectiveManager.getBounds();
      if (bounds && this.map) {
        const bbox = [
          [bounds.minLat, bounds.minLon],
          [bounds.maxLat, bounds.maxLon],
        ];
        this._flyOrFitBounds(bbox, { padding: [40, 40] });
      }
      this._lastFitBoundsTrackSet = trackSetSignature;
      if (!this._lastFitBoundsTrackId && AppState.activeTrackId) {
        this._lastFitBoundsTrackId = AppState.activeTrackId;
      }
    }

    // 3. One global cross-track label layout pass avoiding other walks'
    //    text blocks, Collective media pins and hotspot stars.
    const globalLabelCandidates = [];
    for (const { track } of drawnTracks) {
      track.analyzer.peaks.forEach((peak, index) => {
        if (!peak.label?.trim()) return;
        const coords = track.analyzer.placeOf(peak.index);
        if (!coords) return;
        const pt = this.map.latLngToLayerPoint([coords.lat, coords.lon]);
        globalLabelCandidates.push({
          idx: `${track.id}:${index}`,
          px: pt.x,
          py: pt.y,
          text: peak.label,
        });
      });
    }
    // Bring the media pins up to date first, so the boxes labels avoid are the
    // pins as they will actually be drawn, not those of an earlier render.
    resyncCollectiveMedia(this, activeTracks);
    const collectiveObstacles = this._collectLabelObstacles(activeTracks, {
      collective: true,
    });
    const globalLabelPositions = GSRLabelManager.computeLabelPositions(
      globalLabelCandidates,
      { obstacles: collectiveObstacles },
    );
    this._labelledPeakEntries = [];
    this._lastLabelRelayout = { mode: 'collective', drawnTracks };
    for (const { track, layerGroup, trackColor } of drawnTracks) {
      this._renderCollectiveTrackPeaks(
        track,
        layerGroup,
        trackColor,
        null,
        globalLabelPositions,
      );
    }

    // 4. Calculate and render topographic contour lines
    this.renderContours(collectiveManager, contourParams);

    // Apply the active peak/label toggle styles
    /** @type {GSRMapManager} */ (
      /** @type {unknown} */ (this)
    ).updateMarkerVisibility();

    // Update legend for collective view
    this.updateLegend();

    AppState.emit('map:rendered');
  }

  /**
   * Call contour generation math and draw vector polyline boundaries
   */
  renderContours(collectiveManager, contourParams) {
    this.clearContours();

    const surfaceData = collectiveManager.generateContourSurface(contourParams);
    if (!surfaceData?.contours) {
      this._collectiveTopographySource = null;
      this._legendMinVal = 0;
      this._legendMaxVal = 0;
      return;
    }
    this.surfaceData = surfaceData;

    const {
      contours,
      grid,
      minVal,
      maxVal,
      bounds,
      sortedVals,
      upsampledCoverageRatioGrid,
    } = surfaceData;
    this._collectiveTopographySource = contourParams.topographySource;
    this._legendMinVal = minVal;
    this._legendMaxVal = maxVal;
    const { surfaceOpacity = 0.4 } = contourParams;
    const hillshadeStrength =
      contourParams.hillshadeStrength !== undefined
        ? contourParams.hillshadeStrength
        : 0.0;
    const coverageWeighting =
      contourParams.coverageWeighting !== undefined
        ? contourParams.coverageWeighting
        : 0.0;

    // 1. Draw shaded continuous surface overlay.
    //    The overlay is created whenever there is surface data — it is NOT gated
    //    on the button's showShadedSurface state. Gating creation meant a
    //    re-render while the surface was hidden (e.g. deleting a track with the
    //    surface off) ran clearContours() (which nulls surfaceOverlay) and then
    //    skipped recreating it, so toggleSurface(true)'s `if (!this.surfaceOverlay)
    //    return;` had nothing to re-add and the surface never came back. Visibility
    //    is a pure add/remove of this overlay via this.showSurface — same pattern
    //    as the isoline/track toggles, which also always create their layers.
    const activeGrid = surfaceData.upsampledGrid || grid;
    if (activeGrid && activeGrid.length > 0 && bounds) {
      const rows = activeGrid.length;
      const cols = activeGrid[0].length;

      const canvas = document.createElement('canvas');
      canvas.width = cols;
      canvas.height = rows;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Remember for GSRMapExporter's SVG export, which recomputes this same
      // shading over its own vector mesh (map_exporter.mjs _buildVectorMesh)
      // and needs to match what's currently on screen.
      this._hillshadeStrength = hillshadeStrength;

      // Paint straight into one ImageData buffer when the canvas supports it
      // (much faster than thousands of 1x1 fillRect + string parses); keep
      // the fillRect fallback for minimal test canvas stubs.
      const canPutImageData =
        typeof ctx.createImageData === 'function' &&
        typeof ctx.putImageData === 'function';
      const imgData = canPutImageData ? ctx.createImageData(cols, rows) : null;
      const pixels = imgData ? imgData.data : null;

      const drawCell = (r, c, ratio, lightness) => {
        if (pixels) {
          const rClamped = Math.max(0, Math.min(1, Number(ratio) || 0));
          const [cr, cg, cb] = MapColors.hslToRgb(
            (1.0 - rClamped) * 120,
            100,
            lightness,
          );
          const pIdx = ((rows - 1 - r) * cols + c) * 4;
          pixels[pIdx] = cr;
          pixels[pIdx + 1] = cg;
          pixels[pIdx + 2] = cb;
          pixels[pIdx + 3] = 255;
        } else {
          ctx.fillStyle = MapColors.getHslColor(ratio, 100, lightness);
          ctx.fillRect(c, rows - 1 - r, 1, 1);
        }
      };

      if (hillshadeStrength <= 0) {
        // True zero-overhead path at 0% strength: no ratio grid, no
        // Hillshade.compute() slope/aspect pass, no per-cell shade blend —
        // just Hillshade.valueRatio() (an O(1), allocation-free lookup) per
        // cell at a fixed 50% lightness, the same cost class as the
        // pre-hillshade single-pass loop this replaced.
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const val = activeGrid[r][c];
            if (val === null || isNaN(val)) continue;
            drawCell(
              r,
              c,
              Hillshade.valueRatio(
                val,
                minVal,
                maxVal,
                sortedVals,
                StatsMath.percentileRank,
              ),
              50,
            );
          }
        }
      } else {
        // ratioGrid is the SAME field that drives both the fill hue below
        // and, in generateContourSurface(), where the isoline levels
        // themselves land (both percentile-based, not linear-value-based —
        // see that method's comment on why: it keeps bands/lines spread
        // across where the distribution actually varies instead of bunching
        // on a flat majority). shadeValueGrid() hillshades that SAME ratio
        // field, not the raw value, so the relief is the literal same
        // surface the isolines and colors are drawn from.
        const hc = GSR_CONST.HILLSHADE;
        const { ratioGrid, shade } = Hillshade.shadeValueGrid(
          activeGrid,
          rows,
          cols,
          {
            minVal,
            maxVal,
            sortedVals,
            rankFn: StatsMath.percentileRank,
            exaggeration: hc.exaggeration,
            azimuthDeg: hc.azimuthDeg,
            altitudeDeg: hc.altitudeDeg,
          },
        );

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const ratio = ratioGrid[r][c];
            if (ratio === null) continue;
            // Lightness carries the hillshade relief (dark = shadowed, bright =
            // sun-facing); hue/saturation still carry the data value via `ratio`.
            const lightness = Hillshade.blendLightness(
              shade[r * cols + c],
              hillshadeStrength,
              hc.minLightness,
              hc.maxLightness,
            );
            drawCell(r, c, ratio, lightness);
          }
        }
      }

      if (imgData) {
        ctx.putImageData(imgData, 0, 0);
      }

      /** @type {L.LatLngBoundsLiteral} */
      const imageBounds = [
        [bounds.minLat, bounds.minLon],
        [bounds.maxLat, bounds.maxLon],
      ];

      this.surfaceOverlay = L.imageOverlay(canvas.toDataURL(), imageBounds, {
        opacity: surfaceOpacity,
        interactive: false,
        className: 'collective-surface-overlay',
      });
      if (this.showSurface) this.surfaceOverlay.addTo(this.map);

      // 1b. Coverage hatch — a SEPARATE raster layer, not baked into the color canvas
      // above. That canvas is intentionally small and gets stretched with smooth
      // interpolation (bicubic-upsampled, blurred) so the color gradient looks continuous —
      // exactly the wrong scaling mode for a crisp overlay pattern, which would blur into
      // grey mush at most zoom levels if it shared that canvas. Instead this draws its own
      // raster at a finer resolution, and .collective-coverage-hatch (styles.css) forces
      // nearest-neighbour scaling on just this layer, so the lines stay crisp at any zoom
      // while the color layer underneath keeps its smooth blur.
      //
      // Diagonal lines, not a checkerboard: a checkerboard's alternating cells read via
      // brightness CONTRAST BETWEEN NEIGHBORING cells — which the color data underneath
      // (itself varying cell to cell) visually collides with, breaking the grid up into
      // noise. A continuous diagonal stroke carries its own orientation regardless of what
      // color it crosses, so it stays legible as "this is a texture laid over the data"
      // instead of blending into the data's own variation.
      if (coverageWeighting > 0 && upsampledCoverageRatioGrid) {
        // Rendered at a multiple of the data grid's own resolution — fine, dense lines read
        // as "quite high resolution" hatching rather than a handful of chunky diagonal
        // staircase steps; the coverage lookup below just maps each hatch pixel back down to
        // its data cell, so this costs more canvas fill calls but no extra coverage math.
        const HATCH_SCALE = 3;
        const hatchCols = cols * HATCH_SCALE;
        const hatchRows = rows * HATCH_SCALE;
        const LINE_SPACING = 5; // hatch-canvas px between diagonal line starts
        const LINE_WIDTH = 2; // hatch-canvas px wide

        const hatchCanvas = document.createElement('canvas');
        hatchCanvas.width = hatchCols;
        hatchCanvas.height = hatchRows;
        const hctx = hatchCanvas.getContext('2d');
        if (!hctx) return;
        const canPutHatchImageData =
          typeof hctx.createImageData === 'function' &&
          typeof hctx.putImageData === 'function';
        const hatchImg = canPutHatchImageData
          ? hctx.createImageData(hatchCols, hatchRows)
          : null;
        const hatchPixels = hatchImg ? hatchImg.data : null;
        if (!hatchPixels) hctx.fillStyle = 'rgba(43, 40, 35, 0.6)';
        for (let hr = 0; hr < hatchRows; hr++) {
          const r = Math.floor(hr / HATCH_SCALE);
          const covRow = upsampledCoverageRatioGrid[r];
          if (!covRow) continue;
          const destRowOffset = (hatchRows - 1 - hr) * hatchCols;
          // Points where (hr + hc) is constant form a 45° diagonal; testing that sum modulo
          // a period draws repeating parallel diagonal bands with no separate pattern tile.
          for (let hc = 0; hc < hatchCols; hc++) {
            if ((hr + hc) % LINE_SPACING >= LINE_WIDTH) continue;
            const c = Math.floor(hc / HATCH_SCALE);
            const covRatio = covRow[c];
            // Below the confidence threshold — the slider value, read directly as a
            // percentile rank (see generateContourSurface()'s coverage block).
            if (
              covRatio === null ||
              covRatio === undefined ||
              covRatio >= coverageWeighting
            )
              continue;
            if (hatchPixels) {
              const pIdx = (destRowOffset + hc) * 4;
              hatchPixels[pIdx] = 43;
              hatchPixels[pIdx + 1] = 40;
              hatchPixels[pIdx + 2] = 35;
              hatchPixels[pIdx + 3] = 153;
            } else {
              hctx.fillRect(hc, hatchRows - 1 - hr, 1, 1);
            }
          }
        }
        if (hatchImg) {
          hctx.putImageData(hatchImg, 0, 0);
        }
        this.coverageOverlay = L.imageOverlay(
          hatchCanvas.toDataURL(),
          imageBounds,
          {
            opacity: 1,
            interactive: false,
            className: 'collective-coverage-hatch',
          },
        );
        if (this.showSurface) this.coverageOverlay.addTo(this.map);
      }
    }

    // 2. Draw isoline curves. Marching Squares returns raw, unordered 2-point segments —
    // stitch them into continuous paths first (same stitching used for cluster blob
    // boundaries), then apply a light Chaikin smoothing pass so the grid-aligned corners
    // read as smooth curves rather than a jagged staircase. This also collapses what used
    // to be hundreds of separate thick, disconnected strokes per level into a handful of
    // thin, continuous lines.
    contours.forEach((c) => {
      const color = MapColors.getHslColor(c.ratio, 100, 55);
      const formattedVal = c.level.toFixed(3);
      const unit =
        GSR_CONST.TOPOGRAPHY_SOURCES[contourParams.topographySource]?.unit ??
        'μS';

      const stitchedPaths = GSRSpatialClustering.stitchSegments(c.segments);

      stitchedPaths.forEach((path) => {
        if (!path || path.length < 2) return;

        const isClosed =
          path.length > 2 &&
          Math.abs(path[0].lat - path[path.length - 1].lat) < 1e-9 &&
          Math.abs(path[0].lon - path[path.length - 1].lon) < 1e-9;

        const smoothed = GeoUtils.chaikinSmooth(path, 3, isClosed);

        const poly = L.polyline(
          smoothed.map((p) => /** @type {L.LatLngTuple} */ ([p.lat, p.lon])),
          {
            color: color,
            weight: 0.75,
            opacity: 0.85,
            lineCap: 'round',
            lineJoin: 'round',
            // Leaflet simplifies polyline vertices for rendering performance by default
            // (smoothFactor: 1.0). That simplification would strip out the extra points
            // Chaikin smoothing just added, undoing the smoothing. Disable it so every
            // smoothed vertex actually renders.
            smoothFactor: 0,
          },
        );

        poly.bindTooltip(`Level: ${formattedVal}${unit ? ` ${unit}` : ''}`, {
          sticky: true,
          className: 'contour-tooltip-label',
        });

        // Aggregate layer (owned by GSRMapManager, not any single track) — tagged
        // so tests/exporter can tell it apart from per-track render layers.
        poly._gsrKind = 'contour';
        if (this.showIsolines) poly.addTo(this.map);
        this.contourLayers.push(poly);
      });
    });
  }
}
