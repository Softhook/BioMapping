/**
 * GSRMapManager — single-track render orchestration. The last link of the
 * class chain described in map/map.mjs.
 *
 * renderData() is the full single-track rebuild: clear, resolve the active
 * track's layerGroup, run the GPS pipeline, draw path + peak + hotspot layers
 * (via the manager/path.mjs / manager/peaks.mjs methods), fit the
 * viewport on a track change, emit 'map:rendered'. refreshPeakMarkers() /
 * refreshPath() are the partial re-renders (label edit, colour-metric change)
 * that strip one kind-family and re-run a single renderer via
 * _refreshTrackLayers() / _stripOwnedLayersByKind(); both fall back to a full
 * renderData() when there is no managed track.
 */
import { AppState } from '../../core/app_state.mjs';
import { renderTrackMediaOnMap } from '../../media/media_map_layer.mjs';
import { recomputeTrackMedia } from '../../media/track_media.mjs';
import { MapColors } from '../map_colors.mjs';
import { GSRMapToggles } from './toggles.mjs';

/** @import { GSRAnalyzer } from '../../signal/analyzer.mjs' */

export class GSRMapRender extends GSRMapToggles {
  /**
   * Resolve the managed track object for the currently active single track, if any.
   * @private
   */
  _getActiveTrack() {
    return AppState.activeTrack;
  }

  /**
   * Render color-coded path segments and add stress peak markers.
   *
   * @param {GSRAnalyzer} analyzer
   * @param {Partial<GSRGpsParams>} [gpsParams] - GPS filter settings
   * @param {{fitBounds?: boolean}} [options] - force the auto-zoom-to-extent regardless
   *   of the new-track heuristic below. Not currently passed by any caller (the "Zoom to
   *   Extent" button calls fitToTrack() directly instead) — kept as an escape hatch for a
   *   future caller that needs to force a re-fit without faking a track-id change.
   */
  renderData(analyzer, gpsParams, options) {
    if (!gpsParams) gpsParams = {};
    options = options || {};
    this.clearMap();

    const p = gpsParams;
    const data = analyzer.raw;
    if (!data || data.length === 0) return;

    // Make sure the active track has its layerGroup on the map — its single
    // render handle. Path/peak/hotspot layers below are added INTO this group
    // (which is on the map), never directly onto the map. When there is no
    // managed track for this analyzer (e.g. cacheKey 'single' fallback), the
    // renderers fall back to the legacy direct-to-map path.
    const activeTrack = this._getActiveTrack();
    this._getTrackLayerGroup(activeTrack);

    // Use cached GPS pipeline result (cache keyed by active track id)
    const cacheKey = AppState.activeTrackId || 'single';
    const { drawPoints } = this._getOrBuildDrawPoints(cacheKey, analyzer, p);
    const hasPath = drawPoints.length > 0;

    // Only auto-fit the viewport when a different track just became active (or the caller
    // explicitly asks for it) — not on every re-render, otherwise nudging a GSR/GPS filter
    // slider yanks the map back out to full-extent zoom and you lose whatever detail view
    // you'd zoomed into to actually see the slider's effect.
    const isNewTrack = cacheKey !== this._lastFitBoundsTrackId;
    if (hasPath) {
      if (options.fitBounds || isNewTrack) {
        this._fitBounds(drawPoints, { animate: true, duration: 0.45 });
        this._lastFitBoundsTrackId = cacheKey;
        this._noteFramedWalk(cacheKey, AppState.collectiveManager);
      }
      this._lastDrawPoints = drawPoints;
      if (this.rfFluidRenderer) {
        this.rfFluidRenderer.setData(drawPoints, analyzer.osmGeoms);
      }
      this._updateRfFluidButtonState(!!analyzer?.hasRfData);
      this._renderPathSegments(
        drawPoints,
        p.trackWeight || 5,
        analyzer,
        activeTrack,
      );
    } else {
      // Every GPS fix was dropped by the quality gates (e.g. all HDOP values
      // exceed the gate), so there is no filtered path to draw. Peak/hotspot
      // markers resolve their own coordinates from the RAW data (independent of
      // the filter pipeline — see analyzer.getCoordinates), so they can still
      // be placed: never leave a blank map for a track that has detectable
      // peaks. (Beware regression risk: any earlier `drawPoints.length === 0`
      // early-return here silently hid every layer for such tracks.)
      this._lastDrawPoints = [];
      if (this.rfFluidRenderer) {
        this.rfFluidRenderer.setData([], null);
      }
      this._updateRfFluidButtonState(false);
    }

    // Peak markers, placed through the Response delay
    this._renderPeakMarkers(analyzer, data, activeTrack);

    // Hotspot markers — the small top-2%-by-amplitude "memorable event" subset,
    // rendered as a separate, visually distinct layer (see _renderHotspotMarkers).
    this._renderHotspotMarkers(analyzer, activeTrack);

    // Apply the active peak/label/hotspot toggle styles
    this.updateMarkerVisibility();

    // Synchronized photos (spherical orbs) & voice notes attached to this track
    if (activeTrack?.mediaItems?.length) {
      recomputeTrackMedia(activeTrack, this._lastDrawPoints);
      renderTrackMediaOnMap(this, activeTrack);
    }

    // When the path was fully gated out but peaks/hotspots rendered, fit the
    // view to them so the user can actually see the track's events (otherwise
    // the map would stay at whatever stale viewport it had).
    if (!hasPath && (options.fitBounds || isNewTrack)) {
      const peakLayers = this.getRenderLayers().peakMarkers;
      const coords = peakLayers
        .filter(
          (m) => m._latlng && !isNaN(m._latlng.lat) && !isNaN(m._latlng.lng),
        )
        .map((m) => [m._latlng.lat, m._latlng.lng]);
      if (coords.length > 0) {
        this._flyOrFitBounds(coords);
        this._lastFitBoundsTrackId = cacheKey;
      }
    }

    // Let the 3D globe (if mounted) pull the fresh drawPoints / metric / legend
    // range. See src/map/globe3d_view.mjs.
    AppState.emit('map:rendered');
  }

  /**
   * Remove every layer whose `_gsrKind` is in `kindSet` from the map and from
   * the track's layerGroup, and drop it from the track's `_ownedLayers`
   * registry (the surviving layers are kept). Shared by the refresh*()
   * partial-render methods below, which each strip one kind-family before
   * re-running a single renderer.
   */
  _stripOwnedLayersByKind(track, kindSet) {
    const keep = [];
    for (const layer of track._ownedLayers || []) {
      if (kindSet.has(layer._gsrKind)) {
        if (this.map.hasLayer(layer)) this.map.removeLayer(layer);
        if (track.layerGroup?.hasLayer(layer)) {
          track.layerGroup.removeLayer(layer);
        }
      } else {
        keep.push(layer);
      }
    }
    track._ownedLayers = keep;
  }

  /**
   * Helper to strip track layers by kind set, run a render callback, and emit map:rendered.
   * Consolidates the partial-render pipeline for single-track and collective-track refreshes.
   */
  _refreshTrackLayers(track, kindSet, renderFn, updateVisibility = false) {
    this._stripOwnedLayersByKind(track, kindSet);
    renderFn();
    if (updateVisibility) this.updateMarkerVisibility();
    AppState.emit('map:rendered');
  }

  /**
   * Re-render ONLY the active track's peak markers (+ connector lines +
   * spatial-cluster blobs) instead of the full renderData() path/peak/hotspot
   * rebuild. For changes that only affect peak data — e.g. a label edit, which
   * changes at most one on-map label chip plus label-collision layout for the
   * rest — renderData()'s full clearMap()+rebuild is disproportionate cost:
   * rebuilding every path polyline segment and every hotspot marker for a
   * text-only change on tracks with hundreds/thousands of peaks.
   *
   * Falls back to the full renderData() when there's no resolvable managed
   * track (the legacy no-track fallback — see _getTrackLayerGroup's doc
   * comment): that path's layers aren't tagged per-track, so a scoped
   * removal isn't possible, and it's rare enough not to be worth a second
   * removal mechanism.
   *
   * Cluster blobs (`this.clusterLayers`) are a manager-wide array, not
   * track-scoped — _renderPeakMarkers() always appends to it without
   * clearing first (clearMap()/clearCollectiveLayers() own that job), so it
   * must be cleared here too or a second call would leave duplicate blobs on
   * the map. UNLESS options.skipClustering is set (see below), in which
   * case the existing cluster blobs are already correct and left untouched
   * — same reasoning as leaving path/hotspot layers alone.
   *
   * @param {{skipClustering?: boolean, refreshHotspots?: boolean}} [options].
   *   skipClustering: true only when the caller's change is provably
   *   invisible to the Arousal Places clusterer (GSRSpatialClustering
   *   .compactClusters() + GSRArousalPlaces.buildPlaces() — lat/lon/amplitude
   *   per non-excluded peak plus phasic, see _renderArousalPlacesFor()) — a
   *   label edit qualifies (ui_peaks_table.mjs: updatePeakLabel()), an exclusion toggle
   *   does NOT (togglePeakExclusion() must omit this / pass false,
   *   since excluding a peak changes the active-peak set). Measured:
   *   clustering was ~33ms of a ~36ms single-track refresh, the
   *   reason this method was only ~1.1x faster than a full renderData()
   *   rebuild for a label edit despite already skipping path/hotspot work.
   *   (The compute is now also fingerprint-cached — see
   *   _renderArousalPlacesFor.)
   *   refreshHotspots: true when the caller's change can flip whether a peak
   *   should render as a hotspot star (a label edit can't; an exclusion
   *   toggle can, since a hotspot IS a peak — see togglePeakExclusion()).
   *   Defaults to false/omitted so a label edit keeps skipping the hotspot
   *   rebuild.
   */
  refreshPeakMarkers(analyzer, gpsParams, options) {
    if (!this.map || !analyzer) return;
    const opts = options || {};

    const activeTrack = this._getActiveTrack();

    if (!activeTrack) {
      this.renderData(analyzer, gpsParams);
      return;
    }

    if (!opts.skipClustering) {
      this._clearArousalPlaceLayers();
    }

    // 'hotspot' only joins the stripped/rebuilt kind set when the caller
    // says so (opts.refreshHotspots) — a hotspot star is the same peak
    // object as its plain-peak marker (analyzer.memorableEvents references
    // analyzer.peaks), so an exclusion toggle must rebuild it too, or a
    // stale hotspot marker survives on the map after its peak is excluded
    // (togglePeakExclusion() passes refreshHotspots: true). A label edit
    // can't change which peaks are hotspots, so it leaves this false and
    // keeps skipping the hotspot rebuild, same as before.
    const kinds = opts.refreshHotspots
      ? new Set(['peak', 'connector', 'hotspot'])
      : new Set(['peak', 'connector']);

    this._refreshTrackLayers(
      activeTrack,
      kinds,
      () => {
        this._renderPeakMarkers(analyzer, analyzer.raw, activeTrack, {
          skipClustering: !!opts.skipClustering,
        });
        if (opts.refreshHotspots) {
          this._renderHotspotMarkers(analyzer, activeTrack);
        }
      },
      true,
    );
  }

  /**
   * Re-render ONLY the active track's path segments — used by the map-
   * colouring-metric dropdown, which changes how the path is coloured but
   * leaves peak/hotspot positions and popups untouched. Same shape as
   * refreshPeakMarkers(): remove just the 'path' layers from the track's
   * owned-layers registry and layerGroup, then re-run the path renderer.
   *
   * Falls back to the full renderData() for the legacy no-track case, same
   * reason as refreshPeakMarkers() — those layers aren't tagged per-track.
   */
  refreshPath(analyzer, gpsParams) {
    if (!this.map || !analyzer) return;
    const p = gpsParams || {};

    const activeTrack = this._getActiveTrack();

    if (!activeTrack) {
      this.renderData(analyzer, gpsParams);
      return;
    }

    const cacheKey = AppState.activeTrackId || 'single';
    const { drawPoints } = this._getOrBuildDrawPoints(cacheKey, analyzer, p);
    // No path today (e.g. every GPS fix gated out) — nothing to recolor, and
    // renderData()'s own no-path branch already left peak/hotspot markers as
    // the only rendered layers, so there's nothing here to touch either.
    if (drawPoints.length === 0) return;

    this._refreshTrackLayers(
      activeTrack,
      new Set(['path']),
      () =>
        this._renderPathSegments(
          drawPoints,
          p.trackWeight || 5,
          analyzer,
          activeTrack,
        ),
      false,
    );
  }

  _hasOnlySingleTrackLayers(track) {
    return !track?._ownedLayers?.some(
      (l) => l._gsrKind === 'collectivePath' || l._gsrKind === 'collectivePeak',
    );
  }

  /**
   * True when the open walk already has its path on the map and the active
   * colouring metric does not depend on detected peaks, so peak-threshold
   * drags can refresh only peak/hotspot/place layers without rebuilding paths.
   */
  canRefreshPeaksWithoutPath(track) {
    const cacheKey = AppState.activeTrackId || 'single';
    return Boolean(
      this.map &&
        track?.layerGroup &&
        this._lastFitBoundsTrackId === cacheKey &&
        this._hasOnlySingleTrackLayers(track) &&
        !MapColors.PEAK_DEPENDENT_METRICS.has(
          this.activeColoringMetric || 'gsr',
        ),
    );
  }

  /**
   * Re-render ONLY the active track's hotspot stars — used by the Hotspot
   * Ratio slider, which changes how many top peaks are starred without
   * changing peaks, paths, or Arousal Places.
   */
  refreshHotspots(analyzer, gpsParams) {
    if (!this.map || !analyzer) return;
    const activeTrack = this._getActiveTrack();
    const cacheKey = AppState.activeTrackId || 'single';
    if (
      !activeTrack?.layerGroup ||
      this._lastFitBoundsTrackId !== cacheKey ||
      !this._hasOnlySingleTrackLayers(activeTrack)
    ) {
      this.renderData(analyzer, gpsParams);
      return;
    }

    this._refreshTrackLayers(
      activeTrack,
      new Set(['hotspot']),
      () => this._renderHotspotMarkers(analyzer, activeTrack),
      true,
    );
  }
}
