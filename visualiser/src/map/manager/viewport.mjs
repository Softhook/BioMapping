/**
 * GSRMapManager — viewport / navigation (one link of the class chain in
 * map/map.mjs).
 *
 * Auto-zoom-to-extent (_fitBounds / _flyOrFitBounds), the toolbar zoom/fit
 * buttons (zoomIn / zoomOut / fitToTrack), the graph-scrub position indicator
 * (setScrubPosition, moving this.scrubMarker), and _getTrackSetSignature (the
 * "did the active track set change" check the fit-bounds heuristic uses).
 */
import { GSRMapProcess } from './process.mjs';

/** @import { GSRAnalyzer } from '../../signal/analyzer.mjs' */

export class GSRMapViewport extends GSRMapProcess {
  _getTrackSetSignature(collectiveManager) {
    if (!collectiveManager) return '';
    const active = collectiveManager.getActiveTracks
      ? collectiveManager.getActiveTracks()
      : [];
    return active
      .map((t) => t.id)
      .sort()
      .join(',');
  }

  /**
   * After the map frames one walk: when that walk is the whole active set,
   * note the set as framed, so going to Collective with just this walk
   * doesn't re-frame (and jump). A framing of one walk doesn't show any
   * other walk, so with several loaded nothing is noted and Collective fits
   * them all. Only the first framing is noted.
   *
   * @param {string} trackId the walk just framed
   * @param {*} collectiveManager
   */
  _noteFramedWalk(trackId, collectiveManager) {
    if (this._lastFitBoundsTrackSet || !collectiveManager) return;
    const set = this._getTrackSetSignature(collectiveManager);
    if (set === trackId) this._lastFitBoundsTrackSet = set;
  }

  /**
   * The share of a walk's route (0 to 1) inside the map as it is now, or null
   * when the map is hidden or the walk has no route.
   */
  _shareInView(track) {
    const size = this.map?.getSize?.();
    if (!size?.x || !size.y || !track?.analyzer?.raw?.length) return null;
    const { drawPoints } = this._getOrBuildDrawPoints(
      track.id,
      track.analyzer,
      track.gpsFilterParams || {},
    );
    if (!drawPoints?.length) return null;
    const bounds = this.map.getBounds();
    const inside = drawPoints.filter((p) => bounds.contains([p.lat, p.lon]));
    return inside.length / drawPoints.length;
  }

  /** The map's top-left corner and zoom. They stay the same when the panel
   * changes height for another view. */
  _cornerAndZoom() {
    return {
      corner: this.map.containerPointToLatLng([0, 0]),
      zoom: this.map.getZoom(),
    };
  }

  /**
   * The app is about to leave `view`, and the map panel to change size. Note
   * what the map showed, for frameWalkIfCutOff().
   */
  noteViewLeft(view, track) {
    this._shareWhenLeft = this._shareInView(track);
    if (view === 'single' && this._shareWhenLeft !== null) {
      this._singleViewLeft = this._cornerAndZoom();
    }
  }

  /**
   * Single view has just opened from another map view, and its map is shorter:
   * the bottom of the picture is cut off, and the open walk may be there. Have
   * the next renderData() frame the walk when
   *  - most of it was in view before, and less of it is now, or
   *  - none of it is in view.
   * Someone zoomed in on part of the walk keeps that, and a map that hasn't
   * moved since Single view was last open stays just as it was left.
   */
  frameWalkIfCutOff(track) {
    const before = this._shareWhenLeft;
    const now = this._shareInView(track);
    if (now === null) return;
    const left = this._singleViewLeft;
    if (left && Math.abs(left.zoom - this.map.getZoom()) < 0.001) {
      const at = this.map.latLngToContainerPoint(left.corner);
      if (Math.abs(at.x) < 2 && Math.abs(at.y) < 2) return;
    }
    if (now === 0 || (before >= 0.5 && now < before)) {
      this._lastFitBoundsTrackId = null;
    }
  }

  /**
   * Fit the map to one track's drawn path — Collective view's track-list
   * click. Reuses the per-track draw-point cache the collective render fills.
   *
   * @param {{id: *, analyzer: GSRAnalyzer, gpsFilterParams?: Partial<GSRGpsParams>}} track
   * @returns {boolean} false when the track has no drawable GPS path
   */
  zoomToTrack(track) {
    if (!this.map || !track?.analyzer) return false;
    const { drawPoints } = this._getOrBuildDrawPoints(
      track.id,
      track.analyzer,
      track.gpsFilterParams || {},
    );
    if (!drawPoints || drawPoints.length === 0) return false;
    this._fitBounds(drawPoints, { padding: [40, 40] });
    return true;
  }

  _fitBounds(drawPoints, opts = {}) {
    if (!this.map || !drawPoints || drawPoints.length === 0) return;
    this._flyOrFitBounds(
      drawPoints.map((p) => [p.lat, p.lon]),
      opts,
    );
  }

  /**
   * Animate the map to a bounds (LatLngBounds or a [lat, lon] pair array),
   * preferring flyToBounds and degrading to fitBounds. Pass `fly: false` in
   * opts to force fitBounds. Shared by every auto-zoom-to-extent call site.
   *
   * When the map container isn't laid out — it's display:none because the 3D
   * globe surface is showing — getSize() reads (0,0), and Leaflet's
   * getBoundsZoom() turns that into a NaN zoom and then a LatLng(NaN, NaN) it
   * throws on ("Invalid LatLng object"). Stash the request instead and replay
   * it from _applyPendingFit() once the 2D surface is visible again.
   */
  _flyOrFitBounds(bounds, opts = {}) {
    if (!this.map || !bounds) return;
    const size =
      typeof this.map.getSize === 'function' ? this.map.getSize() : null;
    if (size && (!size.x || !size.y)) {
      this._pendingFit = { bounds, opts };
      return;
    }
    this._pendingFit = null;
    /** @type {L.FitBoundsOptions & {fly?: boolean}} */
    const fitOpts = {
      padding: [30, 30],
      maxZoom: 17,
      animate: true,
      duration: 0.45,
      easeLinearity: 0.25,
      ...opts,
    };
    const below = this.fitRoomBelow();
    if (below > 0) {
      const { x, y } = L.point(fitOpts.padding);
      fitOpts.paddingTopLeft = [x, y];
      fitOpts.paddingBottomRight = [x, y + below];
    }
    if (typeof this.map.flyToBounds === 'function' && fitOpts.fly !== false) {
      this.map.flyToBounds(bounds, fitOpts);
    } else if (typeof this.map.fitBounds === 'function') {
      this.map.fitBounds(bounds, fitOpts);
    }
  }

  /**
   * Replay a fit that _flyOrFitBounds() deferred because the map was hidden
   * (3D globe surface showing). Call after invalidateSize() once the 2D map is
   * back on screen — e.g. a track loaded while the globe was up still frames
   * itself on return. No-op when nothing is pending or the map is still hidden.
   */
  _applyPendingFit() {
    const pending = this._pendingFit;
    if (!pending || !this.map) return;
    const size =
      typeof this.map.getSize === 'function' ? this.map.getSize() : null;
    if (size && (!size.x || !size.y)) return;
    this._pendingFit = null;
    this._flyOrFitBounds(pending.bounds, { ...pending.opts, fly: false });
  }

  /**
   * Zoom the map in by one level.
   */
  zoomIn() {
    if (this.map) {
      this.map.zoomIn();
    }
  }

  /**
   * Zoom the map out by one level.
   */
  zoomOut() {
    if (this.map) {
      this.map.zoomOut();
    }
  }

  /**
   * Zoom and pan the map to fit the current polyline track extent.
   */
  fitToTrack() {
    const paths = this.getRenderLayers().paths;
    if (this.map && paths.length > 0) {
      const group = L.featureGroup(paths);
      this._flyOrFitBounds(group.getBounds());
    }
  }

  /**
   * Jump the map straight to a peak's location and park the scrub dot there.
   * Driven by the SCR Events table: a row click takes the user directly to the
   * spot, with no popup. Reuses the graph-scrub marker as the single "you are
   * here" indicator, so it shows even when the peak-marker layer is hidden (the
   * next graph hover repositions it). A bad index / NaN coords is a no-op.
   */
  focusOnPeakLocation(peakIdx, analyzer) {
    if (!this.map || !analyzer?.peaks) return;
    const peak = analyzer.peaks[peakIdx];
    if (!peak) return;
    const coords = analyzer.placeOf(peak.index);
    if (!coords || isNaN(coords.lat) || isNaN(coords.lon)) return;

    this.setScrubPosition(coords.lat, coords.lon, false);

    // Pan at the current zoom rather than flyTo(): a pure pan moves _mapPane by
    // one CSS transform, carrying every pane (base tiles, GSR path, and the RF
    // fluid canvas in rfFluidPane) in lockstep. flyTo()'s zoom-flight animation
    // drives a per-frame _move() loop that never fires zoomanim/moveend, so the
    // RF surface — which only re-anchors on those — visibly lags the track and
    // snaps into place at the end.
    /** @type {L.LatLngTuple} */
    const latlng = [coords.lat, coords.lon];
    if (typeof this.map.panTo === 'function') {
      this.map.panTo(latlng, {
        animate: true,
        duration: 0.6,
        easeLinearity: 0.25,
      });
    } else {
      this.map.setView(latlng, this.map.getZoom());
    }
  }

  /**
   * Set scrubbing indicator dot position
   */
  setScrubPosition(lat, lon, panTo = false) {
    if (isNaN(lat) || isNaN(lon)) {
      if (this.map.hasLayer(this.scrubMarker)) {
        this.map.removeLayer(this.scrubMarker);
      }
      return;
    }

    this.scrubMarker.setLatLng([lat, lon]);
    if (!this.map.hasLayer(this.scrubMarker)) {
      this.scrubMarker.addTo(this.map);
    }

    if (panTo) {
      /** @type {L.LatLngTuple} */
      const pos = [lat, lon];
      if (!this.map.getBounds().contains(pos)) {
        this.map.panTo(pos);
      }
    }
  }
}
