/**
 * GSRMapManager — layer visibility toggles (one link of the class chain in
 * map/map.mjs). They own the show/hide state (this.showPeaks / showLabels /
 * showHotspots / showClusters / showIsolines / showSurface / showTracks) and
 * drive Leaflet layer inclusion + the .hide-map-* CSS classes on the map
 * container.
 */
import { GSRMapCollective } from './collective.mjs';

export class GSRMapToggles extends GSRMapCollective {
  /**
   * Toggle the visibility of the stress peak markers on the map layer.
   */
  togglePeaks(visible) {
    this.showPeaks = visible;
    this.updateMarkerVisibility();
  }

  /**
   * Toggle the visibility of the stress peak labels (text) on the map layer.
   */
  toggleLabels(visible) {
    this.showLabels = visible;
    this.updateMarkerVisibility();
  }

  /**
   * Toggle the visibility of the hotspot (memorable-event) markers on the map layer.
   */
  toggleHotspots(visible) {
    this.showHotspots = visible;
    this.updateMarkerVisibility();
  }

  /**
   * Update Leaflet map layer inclusion and CSS class styles based on current peak/label toggles.
   */
  updateMarkerVisibility() {
    if (!this.map) return;

    const mapEl = document.getElementById(this.containerId);
    if (mapEl) {
      mapEl.classList.toggle('hide-map-peaks', !this.showPeaks);
      mapEl.classList.toggle('hide-map-labels', !this.showLabels);
      mapEl.classList.toggle('hide-map-hotspots', !this.showHotspots);
    }

    // Markers owned by a track's layerGroup are toggled through that group
    // (child in/out of the group — the group is on the map, so the marker
    // appears/disappears with it). Collective markers live in per-track
    // groups too; any layer without a group (legacy) is toggled directly
    // against the map.
    for (const m of this._allTrackLayers()) {
      const kind = m._gsrKind;
      if (this._isPeakFamilyKind(kind)) {
        this._toggleLayer(m, this.showPeaks || (this.showLabels && m.hasLabel));
      } else if (kind === 'hotspot') {
        this._toggleLayer(m, this.showHotspots);
      }
    }
  }

  /**
   * Show/hide a single layer. If the layer is owned by a
   * track's layerGroup, toggle it in/out of that group (the group is on the
   * map, so the layer follows). Layers without a group (legacy direct-add) are
   * toggled against the map directly.
   */
  _toggleLayer(m, show) {
    const group = m._gsrLayerGroup;
    if (group) {
      if (show) {
        if (!group.hasLayer(m)) group.addLayer(m);
      } else {
        if (group.hasLayer(m)) group.removeLayer(m);
      }
    } else if (show) {
      if (!this.map.hasLayer(m)) m.addTo(this.map);
    } else {
      if (this.map.hasLayer(m)) this.map.removeLayer(m);
    }
  }

  /**
   * Toggle the visibility of the stress peak clusters on the map layer.
   */
  toggleClusters(visible) {
    this.showClusters = visible;
    this.clusterLayers.forEach((m) => {
      this._toggleLayer(m, visible);
    });
    // Re-apply badge de-clutter: the loop above re-added every badge, including
    // ones a previous pass had folded away.
    if (visible) {
      this._declutterArousalPlaceBadges();
    }
  }

  /**
   * Toggle the visibility of the collective topographic isoline (contour line) layer.
   */
  toggleIsolines(visible) {
    this.showIsolines = visible;
    this.contourLayers.forEach((m) => {
      this._toggleLayer(m, visible);
    });
  }

  /**
   * Toggle the visibility of the collective shaded surface overlay.
   */
  toggleSurface(visible) {
    this.showSurface = visible;
    if (this.surfaceOverlay) this._toggleLayer(this.surfaceOverlay, visible);
    if (this.coverageOverlay) this._toggleLayer(this.coverageOverlay, visible);
  }

  /**
   * Toggle the visibility of the individual track polylines drawn in collective mode.
   */
  toggleTracks(visible) {
    this.showTracks = visible;
    // The GPS "Tracks" toggle controls the COLLECTIVE track
    // paths (which live inside each track's layerGroup); iterate the full
    // registry rather than a flat array so paths can be restored after being
    // hidden. The single-track path ('path') is deliberately NOT toggled — it
    // always renders in single-track mode (it is the active track's essential
    // data view, and the Tracks button is hidden there anyway).
    for (const m of this._allTrackLayers()) {
      if (m._gsrKind === 'collectivePath') this._toggleLayer(m, visible);
    }
  }

  /**
   * Toggle the visibility of the collective photos & voice notes layer.
   */
  toggleMedia(visible) {
    this.showMedia = visible;
  }
}
