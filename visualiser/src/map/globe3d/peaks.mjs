/**
 * GSRGlobeManager — peak spires and memorable-event hotspots.
 * Class layer for GSRGlobeManager peak spires and memorable-event hotspots
 * (`GSRGlobePeaks extends GSRGlobeRf`).
 *
 * Reads the batched marker collections (this._peakPoints / this._peakLabels /
 * this._hotspotLabels) and entity arrays (this.peakEntities / hotspotEntities)
 * set up by the base class; _getMetricSeries and its cache stay in
 * globe3d_base.mjs since the wall renderer and the tour waypoint builder read
 * it too.
 */
import { isHiDpi } from './globe3d_base.mjs';
import { GSRGlobeRf } from './rf.mjs';

export class GSRGlobePeaks extends GSRGlobeRf {
  /**
   * Calculate 3D wall extrusion height for a peak sample.
   */
  _peakWallHeight(analyzer, peak) {
    // The series is arranged by place (_getMetricSeries); the peak's spire
    // stands at its place.
    const heightSeries = this._getMetricSeries(analyzer, this._heightMetric());
    const at = analyzer.responseDelay
      ? analyzer.placeRowOf(peak.index)
      : peak.index;
    const val = heightSeries
      ? (heightSeries[at] ?? peak.amplitude ?? 0)
      : (peak.amplitude ?? 0);
    return this.baseHeight + Math.max(0, val) * this.extrusionScale;
  }

  /**
   * Cesium constants reused for every peak/hotspot marker — parsed once, not
   * once per marker (a 900-peak rebuild was re-parsing the same three CSS
   * colours 900 times). Cesium treats these as constant property values, so
   * sharing one instance across entities is safe. Rebuilt lazily so the tests'
   * per-instance Cesium stub is honoured.
   * @private
   */
  _markerConst() {
    if (!this._mc) {
      const hiDpi = isHiDpi();
      this._mc = {
        peakRed: Cesium.Color.fromCssColorString('#d10024'),
        delayRose: Cesium.Color.fromCssColorString('#f43f5e').withAlpha(0.35),
        labelOutline: Cesium.Color.fromCssColorString('#0b0c10'),
        hotspotRed: Cesium.Color.fromCssColorString('#ff1744'),
        labelOffset: new Cesium.Cartesian2(0, -14),
        labelFont: `600 ${hiDpi ? 14 : 15}px Inter, "Helvetica Neue", Arial, sans-serif`,
        labelOutlineWidth: hiDpi ? 3 : 2,
        labelDDC: new Cesium.DistanceDisplayCondition(0.0, 6000.0),
        // Pull every label ~10 m toward the camera in eye space. Labels keep
        // disableDepthTestDistance (never occluded by geometry), but Cesium
        // still distance-sorts the no-depth-test overlay back-to-front, so a
        // label 3 m above its wall could tie and let the translucent wall wash
        // over it as the camera orbits. A small constant eye-offset makes the
        // label win that sort every frame; at any real viewing distance the
        // size change is well under a pixel, so it does not "breathe".
        labelEyeOffset: new Cesium.Cartesian3(0.0, 0.0, -10.0),
      };
    }
    return this._mc;
  }

  /**
   * `peak object -> its index in analyzer.peaks`. Peak and hotspot markers are
   * click-tagged with this index (NOT the filtered render list's) — it's what
   * GSRUI.updatePeakLabel()/togglePeakExclusion() and _peakClickCb expect. Built
   * as a Map because `indexOf` per rendered peak was O(peaks²), ~800k scans on a
   * 900-peak walk. @protected
   */
  _peakIndexMap(analyzer) {
    const allPeaks = analyzer?.peaks || [];
    const m = new Map();
    for (let k = 0; k < allPeaks.length; k++) m.set(allPeaks[k], k);
    return m;
  }

  /**
   * Lazily initialize batched primitive collections for peak markers and hotspots.
   * @private
   */
  _ensureMarkerCollections() {
    if (!this.viewer?.scene?.primitives) return;
    if (
      !this._peakPoints &&
      typeof Cesium.PointPrimitiveCollection === 'function'
    ) {
      this._peakPoints = this.viewer.scene.primitives.add(
        new Cesium.PointPrimitiveCollection(),
      );
    }
    if (!this._peakLabels && typeof Cesium.LabelCollection === 'function') {
      this._peakLabels = this.viewer.scene.primitives.add(
        new Cesium.LabelCollection(),
      );
    }
    if (!this._hotspotLabels && typeof Cesium.LabelCollection === 'function') {
      this._hotspotLabels = this.viewer.scene.primitives.add(
        new Cesium.LabelCollection(),
      );
    }
  }

  /**
   * Render the 3D peak markers (a small circle just above the wall top, no
   * vertical stalk) and their labels.
   */
  _renderPeakSpires(analyzer, peaks) {
    if (!peaks || peaks.length === 0) return;
    if (!this.showPeaks && !this.showLabels) return;

    this._ensureMarkerCollections();
    const peakIndexOf = this._peakIndexMap(analyzer);
    const C = this._markerConst();
    const usePrimitives = Boolean(
      this._peakPoints && typeof this._peakPoints.add === 'function',
    );

    peaks.forEach((peak, i) => {
      // Only labelled peaks get floating text — an unlabelled peak is just its
      // circle (click it to add a label).
      const labelText = peak.label?.trim() ? peak.label.trim() : '';

      // With peaks off, the "Labels" toggle still keeps labelled peaks on
      // screen — the 2D map does the same (a labelled marker survives turning
      // "Peaks" off).
      if (!this.showPeaks && !(this.showLabels && labelText)) return;

      // Index into analyzer.peaks (NOT the filtered `peaks` arg) — this is what
      // GSRUI.updatePeakLabel()/togglePeakExclusion() expect, and what the
      // click handler reports via _peakClickCb.
      const peakIdx = peakIndexOf.has(peak) ? peakIndexOf.get(peak) : -1;

      // Peak position — placed through the Response delay, like the 2D map.
      // Its height and value still come from peak.index, the peak's own reading.
      const coords = analyzer.placeOf(peak.index);
      if (!coords || isNaN(coords.lat) || isNaN(coords.lon)) return;
      const lat = coords.lat;
      const lon = coords.lon;

      const wallHeight = this._peakWallHeight(analyzer, peak);
      // Circle sits just above the wall top — no vertical stalk.
      const markerPos = Cesium.Cartesian3.fromDegrees(
        lon,
        lat,
        wallHeight + 3.0,
      );

      // Faint connector from where the peak was recorded to where it is drawn
      // — the 3D counterpart of the 2D dashed rose line (map/manager/peaks.mjs).
      if (analyzer.responseDelay > 0 && this.viewer && this.viewer.entities) {
        const orig = analyzer.getCoordinates(peak.index);
        if (
          orig &&
          !isNaN(orig.lat) &&
          !isNaN(orig.lon) &&
          (orig.lat !== lat || orig.lon !== lon)
        ) {
          const conn = this.viewer.entities.add({
            name: `Peak ${i + 1} delay`,
            polyline: {
              positions: [
                Cesium.Cartesian3.fromDegrees(orig.lon, orig.lat, 1.0),
                Cesium.Cartesian3.fromDegrees(lon, lat, 1.0),
              ],
              width: 1.5,
              material: C.delayRose,
              clampToGround: true,
            },
          });
          conn._biomapPeakIndex = peakIdx;
          this.peakEntities.push(conn);
        }
      }

      // Small circle marking the peak — the main click target. Depth-tested
      // (no disableDepthTestDistance): the circle occludes correctly behind
      // walls/terrain AND, crucially, stays out of Cesium's "always on top"
      // billboard overlay so it can never be drawn over a peak label. The
      // label is the strict top layer; the circle is not.
      if (usePrimitives) {
        const pt = this._peakPoints.add({
          position: markerPos,
          pixelSize: 5,
          color: C.peakRed,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1,
          id: { _biomapPeakIndex: peakIdx },
        });
        pt._biomapPeakIndex = peakIdx;
        // Marks this entry as the batched circle primitive (not a delay
        // connector entity) for clearPeakEntities() and focusOnPeakLocation().
        pt._isPeakPointPrimitive = true;
        this.peakEntities.push(pt);
      } else if (this.viewer?.entities) {
        const beaconEntity = this.viewer.entities.add({
          name: `Peak ${i + 1}`,
          position: markerPos,
          point: {
            pixelSize: 5,
            color: C.peakRed,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 1,
          },
        });
        beaconEntity._biomapPeakIndex = peakIdx;
        this.peakEntities.push(beaconEntity);
      }

      if (labelText && this.showLabels) {
        const label = {
          text: labelText,
          font: C.labelFont,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          fillColor: Cesium.Color.WHITE,
          outlineColor: C.labelOutline,
          outlineWidth: C.labelOutlineWidth,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: C.labelOffset,
          eyeOffset: C.labelEyeOffset,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          distanceDisplayCondition: C.labelDDC,
        };
        if (this._peakLabels && typeof this._peakLabels.add === 'function') {
          this._peakLabels.add({
            position: markerPos,
            ...label,
            id: { _biomapPeakIndex: peakIdx },
          });
        } else if (this.viewer?.entities) {
          this.viewer.entities.add({
            name: `Peak ${i + 1} label`,
            position: markerPos,
            label,
          });
        }
      }
    });
  }

  /**
   * Render the "memorable event" hotspots — analyzer.memorableEvents, the same
   * amplitude-selected subset the 2D map and the GSR graph mark. Each is drawn
   * as a single camera-facing red star (★) — the one glyph language shared
   * across all three surfaces (small circle = peak, red star = hotspot) — and is
   * click-tagged with its analyzer.peaks index so the label popup opens from it
   * too (a hotspot IS a peak).
   */
  _renderHotspots(analyzer) {
    const events = analyzer?.memorableEvents;
    if (!events || events.length === 0 || !this.viewer) return;

    this._ensureMarkerCollections();
    const peakIndexOf = this._peakIndexMap(analyzer);
    const C = this._markerConst();
    const useLabels = Boolean(
      this._hotspotLabels && typeof this._hotspotLabels.add === 'function',
    );

    events.forEach((peak) => {
      // A hotspot IS a peak (memorableEvents references analyzer.peaks), and
      // _renderPeakSpires()'s caller already filters excluded peaks out of
      // `currentPeaks` before drawing spires — mirror that here so an
      // excluded peak's star doesn't keep showing as curated/important after
      // memorableEvents itself may not have been recomputed since the toggle.
      if (peak.excluded) return;

      const coords = analyzer.placeOf(peak.index);
      if (!coords || isNaN(coords.lat) || isNaN(coords.lon)) return;

      const peakIdx = peakIndexOf.has(peak) ? peakIndexOf.get(peak) : -1;
      const wallHeight = this._peakWallHeight(analyzer, peak);
      const tipHeight = wallHeight + 11.0; // sits above the regular peak circle

      const position = Cesium.Cartesian3.fromDegrees(
        coords.lon,
        coords.lat,
        tipHeight,
      );
      const label = {
        text: '★',
        font: '700 14px "Helvetica Neue", Arial, sans-serif',
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        fillColor: C.hotspotRed,
        outlineColor: C.labelOutline,
        outlineWidth: 2,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        eyeOffset: C.labelEyeOffset,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      };
      if (useLabels) {
        const star = this._hotspotLabels.add({
          position,
          ...label,
          id: { _biomapPeakIndex: peakIdx },
        });
        star._biomapPeakIndex = peakIdx;
        star._isHotspotLabelPrimitive = true; // batched label, not an entity
        this.hotspotEntities.push(star);
      } else if (this.viewer?.entities) {
        const star = this.viewer.entities.add({
          name: 'Hotspot',
          position,
          label,
        });
        star._biomapPeakIndex = peakIdx;
        this.hotspotEntities.push(star);
      }
    });
  }
}
