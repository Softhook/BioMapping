/**
 * GSRMapManager — per-track layer ownership + map teardown (the first link
 * of the class chain in map/map.mjs after GSRMapBase).
 *
 * Every render layer belongs to its track's L.layerGroup
 * (this._getTrackLayerGroup), and the full set — visible AND hidden — is
 * recorded in track._ownedLayers so visibility toggles can restore hidden ones
 * (layers rendered outside any track fall back to this._unownedLayers).
 * this._renderedTrackGroups tracks which groups this manager put on the map so
 * clearMap() can remove exactly those, even a track that has since left the
 * collective manager. getRenderLayers() / getPeakMarkerByIndex() are the read
 * side used by the SVG exporter, fitToTrack() and focusOnPeak(). clearMap() /
 * clearAll() are the teardown entry points.
 *
 * clearMap() also calls _clearRfFluid / updateLegend, and clearAll() calls
 * clearCollectiveLayers, which classes further down the chain define.
 */
import { GSRMapBase } from '../map_base.mjs';

/**
 * GSRMapManager: the whole class chain, for calls to methods that later links define.
 * @import { GSRMapManager } from '../map.mjs'
 */

export class GSRMapLayers extends GSRMapBase {
  /**
   * Remove all layers in the array from the map and return a fresh empty array.
   */
  _clearLayerGroup(arr) {
    if (this.map && arr) {
      for (const item of arr) {
        this.map.removeLayer(item);
      }
    }
    return [];
  }

  /**
   * True when `_gsrKind` belongs to the peak-dot / delay-connector family.
   * @protected
   */
  _isPeakFamilyKind(kind) {
    return (
      kind === 'peak' ||
      kind === 'connector' ||
      kind === 'collectivePeak' ||
      kind === 'collectiveConnector'
    );
  }

  /**
   * Tag a layer with its role and track group, add it to the group (or map
   * in the unowned fallback) when `visible` is true, and register ownership.
   * @protected
   */
  _attachTrackLayer(track, layer, kind, visible = true, groupOverride) {
    const layerGroup =
      groupOverride !== undefined
        ? groupOverride
        : track
          ? track.layerGroup
          : null;
    layer._gsrKind = kind;
    if (layerGroup) {
      layer._gsrLayerGroup = layerGroup;
      if (visible) layerGroup.addLayer(layer);
    } else if (visible && this.map) {
      layer.addTo(this.map);
    }
    this._registerTrackLayer(track, layer);
  }

  /**
   * Remove the Arousal Places layers.
   */
  _clearArousalPlaceLayers() {
    this.clusterLayers = this._clearLayerGroup(this.clusterLayers);
    this._renderedPlaceGeoms = [];
  }

  /**
   * Return (creating it if needed) the track's single
   * render handle — an L.layerGroup() added to the map that owns all of this
   * track's path/peak/hotspot layers. Null tracks (a bare analyzer rendered
   * outside the track manager) fall back to the legacy direct-to-map path.
   * @protected
   */
  _getTrackLayerGroup(track) {
    if (!track) return null;
    // Each track also owns the full registry of its render
    // layers (visible + hidden) so toggles can restore hidden ones; the group
    // itself only holds the currently-visible layers.
    if (!track._ownedLayers) track._ownedLayers = [];
    if (!track.layerGroup) {
      track.layerGroup = L.layerGroup().addTo(this.map);
    }
    // Remember what we rendered so clearMap can remove it even if the track is
    // no longer in the collective manager (see clearMap).
    this._renderedTrackGroups.set(track.id, track);
    return track.layerGroup;
  }

  /**
   * Forget a track's rendered group without touching the
   * map (used by deleteTrack after it has already removed the group).
   * @private
   */
  _forgetTrackGroup(trackId) {
    this._renderedTrackGroups.delete(trackId);
  }

  /**
   * The currently-rendered per-track layers, derived from
   * the track layerGroups this manager owns (the old flat arrays were
   * removed). The SVG exporter and fitToTrack rely on this.
   * @returns {{ paths: Array, peakMarkers: Array, hotspots: Array }}
   */
  getRenderLayers() {
    const paths = [];
    const peakMarkers = [];
    const hotspots = [];
    const classify = (l) => {
      const kind = l._gsrKind;
      if (kind === 'path' || kind === 'collectivePath') {
        paths.push(l);
      } else if (this._isPeakFamilyKind(kind)) {
        peakMarkers.push(l);
      } else if (kind === 'hotspot') {
        hotspots.push(l);
      }
    };
    for (const track of this._renderedTrackGroups.values()) {
      if (!track?.layerGroup) continue;
      for (const l of track.layerGroup.getLayers()) classify(l);
    }
    for (const l of this._unownedLayers) classify(l);
    return { paths, peakMarkers, hotspots };
  }

  /**
   * Resolve the rendered marker for a peak index (used by
   * focusOnPeak). Searches the track layerGroups; returns null when the peak's
   * marker isn't currently rendered (e.g. hidden or no group).
   */
  getPeakMarkerByIndex(idx) {
    for (const l of this._allTrackLayers()) {
      if (
        (l._gsrKind === 'peak' || l._gsrKind === 'collectivePeak') &&
        l._gsrPeakIndex === idx
      ) {
        return l;
      }
    }
    return null;
  }

  /**
   * Record a layer as owned by a track (or, in the legacy
   * no-track fallback, by this manager) so visibility toggles can find ALL
   * created layers — the layerGroup only holds the currently-visible ones.
   * @protected
   */
  _registerTrackLayer(track, layer) {
    if (track?._ownedLayers) track._ownedLayers.push(layer);
    else this._unownedLayers.push(layer);
  }

  /**
   * Every per-track render layer this manager has created
   * (visible or hidden), across all rendered tracks + the legacy fallback.
   * @protected
   */
  _allTrackLayers() {
    const layers = [];
    for (const track of this._renderedTrackGroups.values()) {
      if (track?._ownedLayers) layers.push(...track._ownedLayers);
    }
    if (this._unownedLayers) layers.push(...this._unownedLayers);
    return layers;
  }

  /**
   * Remove every per-track layerGroup this manager has
   * rendered from the map and null the track handle. Shared by clearMap and
   * clearCollectiveLayers so a group can't linger when either clear path runs.
   * @protected
   */
  _clearRenderedTrackGroups() {
    if (!this.map) return;
    for (const track of this._renderedTrackGroups.values()) {
      if (track?.layerGroup) {
        if (this.map.hasLayer(track.layerGroup))
          this.map.removeLayer(track.layerGroup);
        track.layerGroup = null;
      }
      if (track) track._ownedLayers = [];
    }
    this._renderedTrackGroups.clear();
    // Legacy no-track fallback layers were added straight to the map
    // (never into a group) — removeLayer() each one before dropping the
    // array, or they're stranded on the map forever with no reference left
    // to find or clear them by (see _registerTrackLayer/getRenderLayers).
    for (const layer of this._unownedLayers) {
      if (this.map.hasLayer(layer)) this.map.removeLayer(layer);
    }
    this._unownedLayers = [];
  }

  /**
   * Reset path and markers on map
   */
  clearMap() {
    if (!this.map) return;
    if (this._arousalSettleTimer) {
      clearTimeout(this._arousalSettleTimer);
      this._arousalSettleTimer = null;
    }
    if (this._pathRefreshTimer) {
      clearTimeout(this._pathRefreshTimer);
      this._pathRefreshTimer = null;
    }

    // Clear exactly what THIS manager rendered. Iterating
    // _renderedTrackGroups — rather than re-reading AppState.collectiveManager
    // .tracks — means a track removed from the manager can't leave an orphaned
    // layerGroup behind (the collective-view drift bug this slice fixes).
    // Removal = map.removeLayer(track.layerGroup), one call.
    this._clearRenderedTrackGroups();
    this._lastCollectiveSignature = null;

    // Aggregates (spatial clusters) + RF fluid + legend are map-level, owned by
    // GSRMapManager rather than any single track.
    this._clearArousalPlaceLayers();
    // The Arousal Places compute cache survives (fingerprint-guarded), but the
    // last input reference must not — refreshArousalPlaces() would otherwise
    // replay places for a track that's no longer rendered.
    this._lastArousalInput = null;
    this._lastLabelRelayout = null;
    this._labelledPeakEntries = [];

    // NOTE: the OSM vector overlay is deliberately NOT cleared here. It is
    // area-scoped, not path-scoped — a GSR/GPS slider re-render doesn't change
    // which buildings exist — and clearing+rebuilding thousands of rings on
    // every full renderData() was both wasted work and a source of the overlay
    // silently vanishing on a param change. renderData()/renderCollectiveData()
    // end by calling GSRUI.syncOsmOverlay(), which redraws it only when the
    // geometry actually changed (track switch) and clears it when the intent is
    // off or no track is loaded. The genuine "show nothing" paths (tracks.mjs /
    // track_list.mjs: last track removed) call syncOsmOverlay() themselves.

    if (this.map.hasLayer(this.scrubMarker)) {
      this.map.removeLayer(this.scrubMarker);
    }

    /** @type {GSRMapManager} */ (
      /** @type {unknown} */ (this)
    )._clearRfFluid();

    // Reset legend
    this._legendMinVal = 0;
    this._legendMaxVal = 0;
    this._legendScale = null;
    this._legendUniqueVals = null;
    this.hasRfData = false;
    /** @type {GSRMapManager} */ (
      /** @type {unknown} */ (this)
    )._syncRfModeVisibility();
    /** @type {GSRMapManager} */ (/** @type {unknown} */ (this)).updateLegend();
  }

  /**
   * Wipe every rendered map layer — single-track and collective, RF included.
   * The single entry point for "the map should show nothing" (no active track,
   * no active track set, whole library cleared) so callers never have to
   * remember which pair of clear*() methods to call together.
   */
  clearAll() {
    this.clearMap();
    /** @type {GSRMapManager} */ (
      /** @type {unknown} */ (this)
    ).clearCollectiveLayers();
  }
}
