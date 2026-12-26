/**
 * Peak-marker popup DOM builders for GSRMapManager.
 *
 * These build the editable "peak popup card" (a header saying which peak it
 * is, a label textarea, Street View link, and save/exclude buttons) and hold no
 * map state. Used by the 2D Leaflet view (GSRMapManager peak/hotspot markers)
 * and by the 3D globe (globe3d_view.mjs _editPeakLabel, which shows the
 * identical card).
 *
 * Depends on the global L (Leaflet), GSRUI (label/exclude handlers, reached
 * via the Controllers registry — see core/controllers.mjs), and GeoUtils
 * (bearing) — all resolved when a popup opens, not at load time.
 */
import { Controllers } from '../core/controllers.mjs';
import { GeoUtils } from '../gps/geo_utils.mjs';
import { RoadTypes } from '../osm/road_types.mjs';
import { buildPopupHeader } from './popup_header.mjs';

export const MapPopups = {
  /**
   * Resize+reposition an open popup to fit its current content WITHOUT
   * Leaflet's public Popup.update(), which also calls _updateContent() —
   * that re-invokes the bindPopup(fn) content function, discarding and
   * rebuilding the whole DOM subtree (a fresh textarea replaces the one the
   * user is typing into, killing focus mid-keystroke; see the auto-resize
   * handlers below, which call this on every keystroke). _updateLayout() +
   * _updatePosition() do the same resize/reposition Popup.update() does,
   * reading the EXISTING _contentNode's measured size, with no content
   * rebuild. Leaflet-internal (`_`-prefixed) API — guarded so a future
   * Leaflet upgrade that removes them just skips the resize rather than
   * reintroducing the content-rebuild bug via a .update() fallback.
   * @private
   */
  _reflowPopup(popup) {
    if (!popup) return;
    if (typeof popup._updateLayout === 'function') popup._updateLayout();
    if (typeof popup._updatePosition === 'function') popup._updatePosition();
  },

  /**
   * The way the walker was facing at the place the peak is drawn (the
   * Response delay back along the route), so Street View looks at what was
   * in front of them when the response was caused.
   */
  getHeadingAtPeak(analyzer, peak) {
    if (!analyzer || !peak) return 0;

    const placeRow = analyzer.placeRowOf ? analyzer.placeRowOf(peak.index) : -1;
    const idx = placeRow >= 0 ? placeRow : peak.index;
    const rawPoint = analyzer.raw[idx];
    if (rawPoint && !isNaN(rawPoint.course) && rawPoint.course !== null) {
      return rawPoint.course;
    }

    const n = analyzer.raw.length;
    const offset = Math.max(1, Math.round(analyzer.sampleRate || 10.0));

    let pCurrent = analyzer.getCoordinates(idx);
    if (!pCurrent) return 0;

    let pNext = null;
    let idxNext = idx;
    while (idxNext < n - 1 && idxNext - idx < offset) {
      idxNext++;
      const p = analyzer.getCoordinates(idxNext);
      if (p && (p.lat !== pCurrent.lat || p.lon !== pCurrent.lon)) {
        pNext = p;
        break;
      }
    }

    if (!pNext) {
      let idxPrev = idx;
      while (idxPrev > 0 && idx - idxPrev < offset) {
        idxPrev--;
        const p = analyzer.getCoordinates(idxPrev);
        if (p && (p.lat !== pCurrent.lat || p.lon !== pCurrent.lon)) {
          pNext = pCurrent;
          pCurrent = p;
          break;
        }
      }
    }

    if (pCurrent && pNext) {
      return GeoUtils.bearingDeg(
        pCurrent.lat,
        pCurrent.lon,
        pNext.lat,
        pNext.lon,
      );
    }

    return 0;
  },

  _buildStreetViewButton(lat, lon, label, heading) {
    const btn = L.DomUtil.create(
      'button',
      'btn-external-link btn-icon-only streetview',
    );
    btn.type = 'button';
    btn.title = 'View street-level imagery';
    btn.setAttribute('aria-label', 'View street-level imagery');
    btn.innerHTML = '<i class="fa-solid fa-street-view"></i>';
    L.DomEvent.on(btn, 'click', (e) => {
      L.DomEvent.stopPropagation(e);
      Controllers.ui.openStreetView(lat, lon, label, heading);
    });
    L.DomEvent.disableClickPropagation(btn);
    return btn;
  },

  /**
   * Shared popup builder used by both single-track and collective views.
   * @param {Object} opts
   * @param {Object} opts.analyzerRef    - GSRAnalyzer instance (hotspots, and the heading for Street View)
   * @param {Object} opts.peak           - Peak event object
   * @param {number} opts.index          - Peak index
   * @param {number} opts.lat            - Latitude
   * @param {number} opts.lon            - Longitude
   * @param {Object} opts.marker         - Leaflet marker for 2D, or a plain
   *   { closePopup } shim for the 3D globe (globe3d_view.mjs _editPeakLabel)
   * @param {string} [opts.trackId]      - Track ID (collective); omitted for single
   * @param {string} [opts.trackName]    - Track name shown in collective popup header
   * @param {string} [opts.trackColor]   - Track colour dot shown in collective popup header
   * @param {string} [opts.extraClass]   - Extra CSS class, e.g. 'compact'
   * @param {Function} [opts.onResize]   - Called after the textarea's height
   *   changes, so the caller can reflow its OWN wrapper to fit: the 2D
   *   Leaflet popup (card/tip position — see MapPopups._reflowPopup) and the
   *   3D globe's floating div (re-clamped screen position — see
   *   GSRGlobe3DView._reflowPeakPopup) resize completely differently, so this
   *   builder stays agnostic and just tells whichever one is listening.
   */
  buildPeakPopup(opts) {
    const {
      analyzerRef,
      peak,
      index,
      lat,
      lon,
      marker,
      trackId,
      trackName,
      trackColor,
      extraClass,
      onResize,
    } = opts;
    const displayLabel = peak.label || '';

    const container = L.DomUtil.create('div');
    container.className = `map-popup-card${extraClass ? ` ${extraClass}` : ''}`;

    const isHotspot = Boolean(analyzerRef?.memorableEvents?.includes(peak));
    const kindLabel = `${isHotspot ? 'Hotspot' : 'Peak'} #${index + 1}`;
    container.append(
      trackName
        ? buildPopupHeader(`${trackName} · ${kindLabel}`, {
            dot: trackColor || '#0ea5e9',
          })
        : buildPopupHeader(
            kindLabel,
            isHotspot
              ? { icon: 'fa-star is-hotspot' }
              : { dot: 'var(--color-peak)' },
          ),
    );

    // Compact one-line summary of the peak's measurements.
    // Match graph scrubber/tooltip and map marker placement by showing place time.
    const metaParts = [];
    if (Number.isFinite(peak.time)) {
      const placeTime = peak.time - (analyzerRef.responseDelay || 0);
      metaParts.push(analyzerRef.formatClockTime(placeTime));
    }
    if (Number.isFinite(peak.amplitude)) {
      metaParts.push(`${peak.amplitude.toFixed(3)} µS`);
    }
    const riseTime = peak.riseTime ?? peak.time - peak.onsetTime;
    if (Number.isFinite(riseTime)) {
      metaParts.push(`${riseTime.toFixed(1)} s rise`);
    }
    if (Number.isFinite(peak.qualityScore)) {
      metaParts.push(`${Math.round(peak.qualityScore * 100)}% quality`);
    }
    if (metaParts.length > 0) {
      const meta = L.DomUtil.create('div', 'popup-peak-meta', container);
      meta.textContent = metaParts.join(' · ');
    }

    // Empty (peak still at its default numbered name) shows the "Enter label…"
    // placeholder; a previously-entered label shows as the value.
    const input = L.DomUtil.create(
      'textarea',
      'popup-label-input peak-popup-label-input peak-popup-label-input-main',
      container,
    );
    input.rows = 4;
    input.value = displayLabel;
    input.placeholder = 'Enter label…';
    input.setAttribute('aria-label', 'Peak label');
    input.dataset.peakIdx = String(index);
    if (trackId != null) input.dataset.trackId = String(trackId);

    // Auto-size on render. onResize() lets the caller reflow its wrapper to
    // the new height — without it a multi-line label gets clipped (2D: the
    // popup card/tip stays at its original size; 3D: the floating div can
    // grow past the point its position was clamped to).
    setTimeout(() => {
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
      if (typeof onResize === 'function') onResize();
    }, 0);

    // --- Bottom row: external links (left) + exclude button (right) ---
    const bottomRow = L.DomUtil.create('div', 'popup-bottom-row', container);
    const links = L.DomUtil.create('div', 'popup-external-links', bottomRow);
    const headingVal = MapPopups.getHeadingAtPeak(analyzerRef, peak);
    links.appendChild(
      MapPopups._buildStreetViewButton(
        lat,
        lon,
        displayLabel || kindLabel,
        headingVal,
      ),
    );

    // Right-hand action group: Save + Exclude. The label also saves itself on
    // Enter and on a click elsewhere, but nothing on screen says so.
    const actions = L.DomUtil.create('div', 'popup-actions', bottomRow);

    const saveBtn = L.DomUtil.create('button', 'btn-save-popup', actions);
    saveBtn.type = 'button';
    saveBtn.title = 'Save label';
    saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> Save';

    const excludeBtn = L.DomUtil.create('button', 'btn-exclude-popup', actions);
    excludeBtn.type = 'button';
    excludeBtn.title = peak.excluded ? 'Include peak' : 'Exclude peak';
    excludeBtn.innerHTML = peak.excluded
      ? '<i class="fa-solid fa-plus"></i> Include'
      : '<i class="fa-solid fa-xmark"></i> Exclude';

    // --- Event handlers ---
    L.DomEvent.on(input, 'input', () => {
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
      if (typeof onResize === 'function') onResize();
      Controllers.ui.handleLiveLabelInput(index, input.value, trackId);
    });
    L.DomEvent.on(input, 'change', () =>
      Controllers.ui.updatePeakLabel(index, input.value, trackId),
    );
    L.DomEvent.on(input, 'keydown', (e) => {
      if (/** @type {KeyboardEvent} */ (e).key === 'Enter') {
        e.preventDefault();
        // Close BEFORE committing the label — updatePeakLabel() rebuilds the
        // peak-marker layer (a new marker replaces this one), so closing
        // after that would be acting on an already-discarded marker.
        marker.closePopup();
        Controllers.ui.updatePeakLabel(index, input.value, trackId);
      }
    });
    L.DomEvent.disableClickPropagation(input);

    // mousedown preventDefault — WITHOUT this, clicking either button first
    // moves focus away from the textarea, firing the textarea's own 'change'
    // handler above and committing the label BEFORE the button's click
    // handler runs its own commit, double-rebuilding the peak-marker layer
    // (closing an already-stale marker on the second call) for what should
    // be one commit. Keeping focus on the textarea suppresses that blur
    // entirely — a click event still fires normally without the element
    // taking focus.
    L.DomEvent.on(saveBtn, 'mousedown', (e) => e.preventDefault());
    L.DomEvent.on(saveBtn, 'click', () => {
      // Same ordering reason as the Enter/Exclude handlers: closing after
      // updatePeakLabel() would act on an already-discarded marker.
      marker.closePopup();
      Controllers.ui.updatePeakLabel(index, input.value, trackId);
    });
    L.DomEvent.disableClickPropagation(saveBtn);

    L.DomEvent.on(excludeBtn, 'mousedown', (e) => e.preventDefault());
    L.DomEvent.on(excludeBtn, 'click', () => {
      // Same ordering reason as the Enter handler above: togglePeakExclusion()
      // rebuilds the peak-marker layer, so this marker must close its own
      // popup before that swap happens.
      marker.closePopup();
      Controllers.ui.togglePeakExclusion(index, trackId);
    });
    L.DomEvent.disableClickPropagation(excludeBtn);

    return container;
  },

  buildSinglePeakPopup(analyzer, peak, index, coords, marker) {
    return MapPopups.buildPeakPopup({
      analyzerRef: analyzer,
      peak: peak,
      index: index,
      lat: coords.lat,
      lon: coords.lon,
      marker: marker,
      onResize: () => MapPopups._reflowPopup(marker.getPopup()),
    });
  },

  buildCollectivePeakPopup(track, peak, index, lat, lon, marker) {
    return MapPopups.buildPeakPopup({
      analyzerRef: track.analyzer,
      peak: peak,
      index: index,
      lat: lat,
      lon: lon,
      marker: marker,
      trackId: track.id,
      trackName: track.name,
      trackColor: track.color,
      extraClass: 'compact',
      onResize: () => MapPopups._reflowPopup(marker.getPopup()),
    });
  },

  /**
   * Popup for an Arousal Place (manager/arousal_places.mjs _renderArousalPlaces). Shows
   * the dwell-normalised score plus the aggregates behind it and, when OSM
   * enrichment has run, the street context at the place centroid.
   * @param {Object} place - Record from GSRArousalPlaces.buildPlaces().
   * @param {{collective:boolean, activeTrackCount:number}} ctx
   */
  buildArousalPlacePopup(place, ctx) {
    const multiTrack = ctx?.collective && ctx.activeTrackCount > 1;

    const container = L.DomUtil.create('div');
    container.className = 'map-popup-card compact';

    container.append(
      buildPopupHeader(
        `${place.label} — ${place.memberCount} ${place.memberCount === 1 ? 'peak' : 'peaks'}`,
      ),
    );

    const addRow = (tbl, k, v) => {
      const tr = L.DomUtil.create('tr', '', tbl);
      L.DomUtil.create('td', '', tr).textContent = k;
      L.DomUtil.create('td', '', tr).textContent = v;
    };
    const table = L.DomUtil.create('table', 'popup-table', container);

    if (multiTrack) {
      addRow(
        table,
        'Walks reacted:',
        `${place.trackCount} of ${place.visitCount} that passed${place.provisional ? ' (provisional)' : ''}`,
      );
    }
    addRow(table, 'Arousal rate:', `${place.rate.toFixed(2)} µS·s/min`);
    addRow(table, 'Arousal energy:', `${place.energy.toFixed(2)} µS·s`);
    addRow(table, 'Dwell:', formatMMSS(place.dwellSeconds));
    addRow(
      table,
      'Peak amplitude:',
      `${place.meanAmp.toFixed(3)} µS mean / ${place.maxAmp.toFixed(3)} µS max`,
    );
    if (place.firstTime != null)
      addRow(table, 'First visit:', formatMMSS(place.firstTime));

    if (place.osm) {
      L.DomUtil.create('div', 'popup-subhead', container).textContent =
        'Street context';
      const t2 = L.DomUtil.create('table', 'popup-table', container);
      if (place.osm.roadClass != null)
        addRow(t2, 'Road type:', RoadTypes.label(place.osm.roadClass));
      if (place.osm.distGreen != null)
        addRow(t2, 'Dist. to green:', `${Math.round(place.osm.distGreen)} m`);
      if (place.osm.canopyPct != null)
        addRow(t2, 'Tree canopy:', `${place.osm.canopyPct.toFixed(0)} %`);
    } else {
      L.DomUtil.create('div', 'popup-note', container).textContent =
        'Run OSM enrichment for street context.';
    }

    return container;
  },
};

function formatMMSS(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
