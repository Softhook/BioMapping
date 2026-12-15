/**
 * GSRMapManager — peak / hotspot marker rendering (one link of the class
 * chain in map/map.mjs).
 *
 * Covers the single-track peak dots + labels + Response delay connectors
 * (_renderPeakMarkers), the memorable-event hotspot stars
 * (_renderHotspotMarkers / _createHotspotMarker), and the collective/multi-track
 * counterparts (_renderCollectiveTrackPeaks / _renderCollectiveTrackHotspots /
 * refreshCollectivePeakMarkers).
 *
 * The Arousal Places layer lives in its own split (manager/arousal_places.mjs);
 * _renderPeakMarkers() and renderCollectiveData() both feed it via
 * _renderArousalPlacesFor().
 *
 * Cartographic label placement + HTML builders live in GSRLabelManager
 * (render/label_placement.mjs); peak-popup DOM builders in MapPopups
 * (map_popups.mjs).
 */

import { GSRNotices } from '../../core/notices.mjs';
import {
  getCollectiveMediaObstacleBoxes,
  refreshCollectiveMediaOnZoom,
} from '../../media/collective_media_layer.mjs';
import { getSingleMediaObstacleBoxes } from '../../media/media_map_layer.mjs';
import { GSRLabelManager } from '../../render/label_placement.mjs';
import { ResponseDelay } from '../../signal/response_delay.mjs';
import { GSRUI } from '../../ui/ui.mjs';
import { GSRMapMarkers } from '../map_markers.mjs';
import { MapPopups } from '../map_popups.mjs';
import { GSRMapPath } from './path.mjs';

/**
 * GSRMapManager: the whole class chain, for calls to methods that later links define.
 * @import { GSRMapManager } from '../map.mjs'
 */

/**
 * Attach a constructed peak marker to its track layer group, dim if excluded,
 * and wire its popup and click handler. Module-private (rather than `this.*`)
 * so tests that borrow `_renderTrackPeaksCore` onto a plain mock object work.
 */
function attachPeakMarker(
  mgr,
  marker,
  { track, layerGroup, peakKind, peak, index, coords, buildPopup, onClick },
) {
  marker._gsrPeakIndex = index;
  const shouldAdd = Boolean(
    mgr.showPeaks || (mgr.showLabels && marker.hasLabel),
  );
  mgr._attachTrackLayer(track, marker, peakKind, shouldAdd, layerGroup);
  if (peak.excluded) GSRMapMarkers.dimPeakMarker(marker);
  marker.bindPopup(() => buildPopup(peak, index, coords, marker), {
    closeButton: false,
    minWidth: 300,
    maxWidth: 300,
  });
  if (onClick) marker.on('click', () => onClick(index));
}

/**
 * Text too long for its block is cropped with "…": show all of it on hover,
 * and nothing when the block already says it all. Leaflet renders a string
 * tooltip as HTML, and labels can come from an imported CSV, so escape it.
 */
function syncCroppedTooltip(marker, text, cropped) {
  if (!cropped) {
    marker.unbindTooltip?.();
    return;
  }
  marker.bindTooltip(GSRNotices.escapeHtml(text), {
    direction: 'top',
    offset: [0, -6],
  });
}

/** Compact signature of a placed label's relative offset & shape. */
function labelLayoutSig(dirResult, px, py) {
  if (!dirResult?.box) return 'unplaced';
  const b = dirResult.box;
  return `${dirResult.dir}:${Math.round(b.left - px)},${Math.round(b.top - py)},${Math.round(b.right - b.left)}x${Math.round(b.bottom - b.top)}:${dirResult.gap ?? 0}`;
}

/**
 * Collect fixed screen-space obstacle rects (media pins and hotspot stars) so text blocks steer clear of them.
 */
function collectLabelObstacles(
  mgr,
  tracksOrTrack,
  { collective = false } = {},
) {
  const boxes = collective
    ? getCollectiveMediaObstacleBoxes(mgr, tracksOrTrack, { pad: 8 })
    : getSingleMediaObstacleBoxes(mgr, tracksOrTrack, { pad: 8 });
  if (!mgr?.map || mgr.showHotspots === false) return boxes;
  // Hotspot stars matter most, so text steers clear of them. The box is the
  // star's glyph, small enough that a peak's own label can still sit beside
  // its own star at the second-closest gap.
  const tracks = Array.isArray(tracksOrTrack) ? tracksOrTrack : [tracksOrTrack];
  const HALF = 9;
  for (const t of tracks) {
    const analyzer = t?.analyzer;
    for (const peak of analyzer?.memorableEvents || []) {
      const coords = analyzer.placeOf(peak.index);
      if (!coords) continue;
      const pt = mgr.map.latLngToLayerPoint([coords.lat, coords.lon]);
      boxes.push({
        left: pt.x - HALF,
        top: pt.y - HALF,
        right: pt.x + HALF,
        bottom: pt.y + HALF,
      });
    }
  }
  return boxes;
}

export class GSRMapPeaks extends GSRMapPath {
  /**
   * Shared single-track & collective peak-dot + label + response-delay-connector
   * renderer. Computes 360° collision-avoiding label positions per track, builds
   * markers via `_buildPeakMarker`, attaches popups/click handlers, draws delay
   * connectors, and optionally pushes active peaks into `activePeaksSink`.
   * @private
   */
  _renderTrackPeaksCore(analyzer, track, cfg) {
    const {
      layerGroup,
      peakKind,
      connectorKind,
      connectorStyle,
      buildPopup,
      onClick,
      activePeaksSink,
      trackId,
      obstacles = null,
      precomputedLabels = null,
    } = cfg;
    const map = this.map;
    const labelCandidates = [];
    const allPeaks = [];

    analyzer.peaks.forEach((peak, index) => {
      // Where the peak was recorded — used for the connector line
      const origCoords = analyzer.getCoordinates(peak.index);
      // Where it is drawn: the Response delay back along the route
      const coords = analyzer.placeOf(peak.index);
      if (!coords) return;
      const pt = map.latLngToLayerPoint([coords.lat, coords.lon]);
      const origLatLon = origCoords ? [origCoords.lat, origCoords.lon] : null;
      allPeaks.push({
        peak,
        index,
        coords,
        px: pt.x,
        py: pt.y,
        origLatLon,
      });
      if (peak.label?.trim()) {
        labelCandidates.push({
          idx: index,
          px: pt.x,
          py: pt.y,
          text: peak.label,
        });
      }
      if (activePeaksSink && !peak.excluded) {
        activePeaksSink.push({
          lat: coords.lat,
          lon: coords.lon,
          amplitude: peak.amplitude,
          trackId,
          // Place time (when the walker was where the peak is drawn), the
          // clock the graph shows.
          time: peak.time - (analyzer.responseDelay || 0),
        });
      }
    });

    const labelPositions = precomputedLabels
      ? null
      : GSRLabelManager.computeLabelPositions(
          labelCandidates,
          obstacles ? { obstacles } : undefined,
        );

    // Track labelled peak markers so zoomend can update their icons in place
    // without removing/re-adding dots, connectors, or Arousal Places.
    if (!this._labelledPeakEntries) this._labelledPeakEntries = [];

    allPeaks.forEach(({ peak, index, coords, px, py }) => {
      const key = `${trackId}:${index}`;
      const dirResult = precomputedLabels
        ? precomputedLabels.get(key)
        : labelPositions.get(index);
      const marker = this._buildPeakMarker(
        coords.lat,
        coords.lon,
        peak.label || '',
        dirResult,
        px,
        py,
      );
      attachPeakMarker(this, marker, {
        track,
        layerGroup,
        peakKind,
        peak,
        index,
        coords,
        buildPopup,
        onClick,
      });

      if (marker.hasLabel) {
        this._labelledPeakEntries.push({
          key,
          track,
          layerGroup,
          peakKind,
          peak,
          index,
          coords,
          marker,
          dirResult: dirResult || null,
          sig: labelLayoutSig(dirResult, px, py),
          buildPopup,
          onClick,
        });
      }
    });

    // Draw connector lines from where each peak was recorded to where it is drawn
    if (analyzer.responseDelay > 0) {
      for (const ap of allPeaks) {
        if (!ap.origLatLon) continue;
        const conn = L.polyline(
          [ap.origLatLon, [ap.coords.lat, ap.coords.lon]],
          connectorStyle,
        );
        this._attachTrackLayer(
          track,
          conn,
          connectorKind,
          this.showPeaks !== false,
          layerGroup,
        );
      }
    }
  }

  /** @protected */
  _collectLabelObstacles(tracksOrTrack, opts) {
    return collectLabelObstacles(this, tracksOrTrack, opts);
  }

  _renderPeakMarkers(analyzer, _data, track, options) {
    options = options || {};
    const trackId = track ? track.id : 'single';
    const activePeaks = options.skipClustering ? null : [];

    this._labelledPeakEntries = [];
    this._lastLabelRelayout = { mode: 'single', analyzer, track };
    this._renderTrackPeaksCore(analyzer, track, {
      layerGroup: track ? track.layerGroup : null,
      peakKind: 'peak',
      connectorKind: 'connector',
      connectorStyle: {
        color: '#f43f5e',
        weight: 1.5,
        opacity: 0.35,
        dashArray: '3, 5',
      },
      buildPopup: (peak, index, coords, marker) =>
        MapPopups.buildSinglePeakPopup(analyzer, peak, index, coords, marker),
      onClick: (index) => GSRUI.focusOnPeak(index, 'map'),
      activePeaksSink: activePeaks,
      trackId,
      obstacles: track
        ? collectLabelObstacles(this, track, { collective: false })
        : null,
    });

    if (!options.skipClustering && activePeaks) {
      /** @type {GSRMapManager} */ (
        /** @type {unknown} */ (this)
      )._renderArousalPlacesFor(
        activePeaks,
        [this._placesTrack(trackId, analyzer)],
        { collective: false, activeTrackCount: 1 },
      );
    }
  }

  /**
   * Build a peak dot/label marker: label-collision icon selection (a
   * labelled icon when `dirResult` has room, a plain dot with a hover
   * tooltip when all 8 label positions overlapped, or a plain dot when
   * there's no label at all). Plain dots are canvas dots
   * (GSRMapMarkers.buildPeakDot): small, subdued and no pulse, so hotspots
   * stay the visually dominant layer, mirroring the graph's peaks-vs-hotspots
   * hierarchy. Shared by _renderPeakMarkers() (single-track)
   * and _renderCollectiveTrackPeaks() (collective) so the two can't drift
   * apart visually — same pattern as _createHotspotMarker() below. Callers
   * differ on _gsrKind/_gsrPeakIndex tagging, popup binding and how the
   * marker gets added to the map, so this only builds and returns it.
   * @private
   */
  _buildPeakMarker(lat, lon, displayLabel, dirResult, px, py) {
    const hasLabel = !!displayLabel?.trim();
    if (!hasLabel) {
      const marker = GSRMapMarkers.buildPeakDot(L, [lat, lon]);
      marker.hasLabel = false;
      return marker;
    }
    if (dirResult) {
      const marker = L.marker([lat, lon], {
        icon: GSRLabelManager.buildLabelledIcon(
          px,
          py,
          displayLabel,
          dirResult,
          { showGlow: false, dotPx: 6 },
        ),
      });
      if (dirResult.truncated) syncCroppedTooltip(marker, displayLabel, true);
      marker.setZIndexOffset(1000);
      marker.hasLabel = true;
      return marker;
    }
    // All 8 positions overlapped — no room for a text label, but the peak
    // still HAS one. Keep hasLabel true (so it survives a showPeaks-off/
    // showLabels-on filter) and surface the text on hover instead of
    // dropping it with no trace.
    const marker = GSRMapMarkers.buildPeakDot(L, [lat, lon]);
    syncCroppedTooltip(marker, displayLabel, true);
    marker.hasLabel = true;
    return marker;
  }

  /**
   * Internal helper to construct and initialise a Leaflet hotspot marker.
   * @private
   */
  _createHotspotMarker(analyzer, peak, popupCallback, clickCallback, track) {
    const index = analyzer.peaks.indexOf(peak);
    if (index < 0) return null;

    const coords = analyzer.placeOf(peak.index);
    if (!coords) return null;

    const marker = L.marker([coords.lat, coords.lon], {
      icon: GSRMapMarkers.buildHotspotIcon(L),
    });
    marker.setZIndexOffset(900); // Below labelled peaks (1000) so a star never covers text
    this._attachTrackLayer(
      track,
      marker,
      'hotspot',
      Boolean(this.showHotspots),
    );

    // closeButton: false — see the matching comment on the peak-marker
    // bindPopup() in _renderTrackPeaksCore(); click-away already dismisses it.
    marker.bindPopup(() => popupCallback(index, coords, marker), {
      closeButton: false,
      minWidth: 300,
      maxWidth: 300,
    });
    if (clickCallback) {
      marker.on('click', () => clickCallback(index));
    }

    // Dim excluded hotspots the same way _renderTrackPeaksCore() dims excluded
    // peak dots — a hotspot IS a peak (memorableEvents holds the same object
    // references as analyzer.peaks), so excluding it must be visible here too.
    if (peak.excluded) {
      marker.setOpacity(0.35);
    }
    return marker;
  }

  _renderHotspotMarkers(analyzer, track) {
    const events = analyzer.memorableEvents;
    if (!events || events.length === 0) return;

    events.forEach((peak) => {
      this._createHotspotMarker(
        analyzer,
        peak,
        (index, coords, m) =>
          MapPopups.buildSinglePeakPopup(analyzer, peak, index, coords, m),
        (index) => GSRUI.focusOnPeak(index, 'map'),
        track,
      );
    });
  }

  /**
   * Collective/multi-track counterpart to _renderHotspotMarkers() — same
   * shared icon (GSRMapMarkers.buildHotspotIcon()) and position
   * (analyzer.placeOf()), so the two views can't visually drift apart.
   * @protected
   */
  _renderCollectiveTrackHotspots(track) {
    const analyzer = track.analyzer;
    const events = analyzer.memorableEvents;
    if (!events || events.length === 0) return;

    events.forEach((peak) => {
      this._createHotspotMarker(
        analyzer,
        peak,
        (index, coords, m) =>
          MapPopups.buildCollectivePeakPopup(
            track,
            peak,
            index,
            coords.lat,
            coords.lon,
            m,
          ),
        null,
        track,
      );
    });
  }

  /**
   * Render one track's collective-mode peak dot markers + connector lines,
   * with 360° label-collision avoidance scoped to just this track's own
   * peaks. Shared by renderCollectiveData() and refreshCollectivePeakMarkers().
   * @protected
   */
  _renderCollectiveTrackPeaks(
    track,
    layerGroup,
    trackColor,
    activePeaksSink,
    precomputedLabels = null,
  ) {
    this._renderTrackPeaksCore(track.analyzer, track, {
      layerGroup,
      peakKind: 'collectivePeak',
      connectorKind: 'collectiveConnector',
      connectorStyle: {
        color: trackColor,
        weight: 1,
        opacity: 0.25,
        dashArray: '2, 4',
      },
      buildPopup: (peak, index, coords, marker) =>
        MapPopups.buildCollectivePeakPopup(
          track,
          peak,
          index,
          coords.lat,
          coords.lon,
          marker,
        ),
      onClick: null,
      activePeaksSink,
      trackId: track.id,
      precomputedLabels,
      obstacles: precomputedLabels
        ? null
        : collectLabelObstacles(this, [track], { collective: true }),
    });
  }

  /**
   * Re-render ONLY one track's collective-mode peak dot markers + connector
   * lines — used by updatePeakLabel() in collective view. A label edit only
   * ever changes that one peak's label chip/popup plus this track's own
   * 360° label-collision layout (see _renderCollectiveTrackPeaks's doc
   * comment: that layout is computed per-track, not globally) — nothing
   * else in collective mode reads peak.label. Path, hotspots, clusters, and
   * the contour surface are all left untouched by reference.
   *
   * Deliberately NOT reused for togglePeakExclusion() in collective mode:
   * `excluded` IS read by both the global clustering pass
   * (allActivePeaksAcrossTracks in renderCollectiveData()) and
   * generateContourSurface() (collective_manager.mjs, when topographySource
   * is 'peaks') — both full-dataset computations across every active track,
   * not per-track, so an exclusion toggle still needs the full
   * renderCollectiveData() rebuild to stay correct.
   *
   * Falls back to GSRUI.updateCollectiveMap() (the full rebuild) when the
   * track isn't a currently-active/rendered one (no layerGroup to refresh
   * into) — same reasoning as refreshPeakMarkers()'s no-track fallback.
   */
  refreshCollectivePeakMarkers(track) {
    if (!this.map) return;
    if (!track?.layerGroup) {
      GSRUI.updateCollectiveMap();
      return;
    }

    const layerGroup = track.layerGroup;
    const trackColor = track.color || '#0ea5e9';
    if (this._labelledPeakEntries) {
      this._labelledPeakEntries = this._labelledPeakEntries.filter(
        (e) => e.track !== track,
      );
    }

    /** @type {GSRMapManager} */ (
      /** @type {unknown} */ (this)
    )._refreshTrackLayers(
      track,
      new Set(['collectivePeak', 'collectiveConnector']),
      () =>
        this._renderCollectiveTrackPeaks(track, layerGroup, trackColor, null),
      true,
    );
  }

  /**
   * Re-compute screen-space peak label positions once a zoom settles, updating
   * each marker's icon IN PLACE (zero marker/connector/Arousal-Place teardown,
   * so zooming never flickers).
   */
  _relayoutPeakLabelsOnZoom() {
    if (!this.map) return;
    // Update Collective media pins in place first so label obstacle boxes reuse
    // that single layout pass rather than computing media layout twice.
    refreshCollectiveMediaOnZoom(this);
    this.relayoutPeakLabels();
  }

  /**
   * Re-place the labelled peaks around the photo pins, voice-note pins and
   * hotspot stars as they are now, updating markers in place. Used after a
   * zoom, and whenever pins or stars appear, move or go without the peaks
   * themselves being redrawn.
   */
  relayoutPeakLabels() {
    if (!this.map) return;
    const info = this._lastLabelRelayout;
    const entries = this._labelledPeakEntries;
    if (!info || !entries?.length) return;
    // Don't touch markers while a peak popup/editor is open.
    if (/** @type {any} */ (this.map)._popup?.isOpen?.()) return;

    const candidates = [];
    const projected = new Map();
    for (const entry of entries) {
      const text = entry.peak?.label;
      if (!text?.trim()) continue;
      const pt = this.map.latLngToLayerPoint([
        entry.coords.lat,
        entry.coords.lon,
      ]);
      projected.set(entry.key, pt);
      candidates.push({
        idx: entry.key,
        px: pt.x,
        py: pt.y,
        text,
      });
    }
    if (!candidates.length) return;

    const isCollective = info.mode === 'collective';
    const tracksOrTrack = isCollective
      ? (info.drawnTracks || []).map((d) => d.track)
      : info.track;
    const obstacles = tracksOrTrack
      ? this._collectLabelObstacles(tracksOrTrack, { collective: isCollective })
      : null;
    const nextPositions = GSRLabelManager.computeLabelPositions(
      candidates,
      obstacles ? { obstacles } : undefined,
    );

    for (const entry of entries) {
      const pt = projected.get(entry.key);
      if (!pt) continue;
      const nextDir = nextPositions.get(entry.key) || null;
      const nextSig = labelLayoutSig(nextDir, pt.x, pt.y);
      if (nextSig === entry.sig) continue;

      const wasPlaced = Boolean(entry.dirResult);
      const isPlaced = Boolean(nextDir);

      if (
        wasPlaced &&
        isPlaced &&
        typeof entry.marker?.setIcon === 'function'
      ) {
        // Fast, flicker-free in-place icon update.
        entry.marker.setIcon(
          GSRLabelManager.buildLabelledIcon(
            pt.x,
            pt.y,
            entry.peak.label || '',
            nextDir,
            { showGlow: false, dotPx: 6 },
          ),
        );
        if (Boolean(nextDir.truncated) !== Boolean(entry.dirResult.truncated)) {
          syncCroppedTooltip(entry.marker, entry.peak.label, nextDir.truncated);
        }
        entry.dirResult = nextDir;
        entry.sig = nextSig;
        continue;
      }

      // Flipped between placed label <-> unplaced dot: swap just this marker.
      const oldMarker = entry.marker;
      if (entry.layerGroup?.hasLayer?.(oldMarker)) {
        entry.layerGroup.removeLayer(oldMarker);
      } else if (this.map.hasLayer?.(oldMarker)) {
        this.map.removeLayer(oldMarker);
      }
      if (entry.track?._ownedLayers) {
        const idx = entry.track._ownedLayers.indexOf(oldMarker);
        if (idx >= 0) entry.track._ownedLayers.splice(idx, 1);
      }

      const fresh = this._buildPeakMarker(
        entry.coords.lat,
        entry.coords.lon,
        entry.peak.label || '',
        nextDir,
        pt.x,
        pt.y,
      );
      attachPeakMarker(this, fresh, entry);

      entry.marker = fresh;
      entry.dirResult = nextDir;
      entry.sig = nextSig;
    }
  }

  /**
   * One walk as Arousal Places (GSRArousalPlaces.buildPlaces) takes it: its
   * positions and phasic, its Response delay pairing (placeRowOf) so a
   * place's energy is filed where its peaks are drawn, and which readings
   * are real (connected: the cuffs were on).
   */
  _placesTrack(id, analyzer) {
    return {
      id,
      sampleRate: analyzer?.sampleRate,
      raw: analyzer?.raw,
      filteredGps: analyzer?.filteredGps,
      pathKey: analyzer?._pathKey,
      phasic: analyzer?.phasic,
      responseDelay: analyzer?.responseDelay ?? 0,
      placeRowOf: analyzer ? ResponseDelay.placeRowLookup(analyzer) : null,
      connected: analyzer?.gsrConnectedMask ?? null,
      osmVersion: analyzer?._osmVersion ?? 0,
    };
  }
}
