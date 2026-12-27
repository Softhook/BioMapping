/**
 * BioMapping 2.0 — 3D Globe view controller (embedded in index.html).
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * Leaflet and Cesium are equivalent render engines swapped inside the one
 * #mapPanel (GSREvents.setSurface toggles #map ⇄ #globe3dContainer). This
 * controller owns the Cesium half: it lazy-loads CesiumJS the first time the 3D
 * surface is opened, mounts one warm GSRGlobeManager, and keeps it paused
 * (render loop off) while the 2D map is showing.
 *
 * The 3D globe is a READ-ONLY view of the 2D state. It never writes back:
 *   - geometry, colour metric and colour range come from GSRMapManager
 *     (_lastDrawPoints / activeColoringMetric / _legendMinVal|_legendMaxVal),
 *     pushed on every 'map:rendered';
 *   - the single map-panel header (zoom / RF + band / Peaks / Hotspots /
 *     Labels / metric / the OSM button, which toggles 3D buildings
 *     here) is the 2D map's; events_map_panel.mjs dispatches it via applyToggle /
 *     applyRfMode / applyBuildings / zoom / fitTrack while 3D is mounted;
 *   - the 3D-only settings sub-section (#mapDisplay3DGroup: wall-height scale,
 *     replay track fade, basemap, building style, RF ceiling/opacity, camera)
 *     mutates only this controller's manager.
 *
 * One exception: clicking a peak spire opens the peak-label editor and calls
 * GSRUI.updatePeakLabel() — the same path the 2D map's peak popup uses.
 *
 * Cesium is absent in the jsdom smoke harness — every path here degrades to a
 * no-op when window.Cesium / the manager isn't there.
 */

import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GpsPipeline } from '../gps/gps_pipeline.mjs';
import { GSRGlobe3DMedia } from '../media/globe3d_media.mjs';
import { OsmCache } from '../osm/osm_cache.mjs';
import { OSMEnricher } from '../osm/osm_enrichment.mjs';
import { GSRStorage } from '../ui/storage.mjs';
import { BASEMAP_ATTRIBUTION } from './globe3d/globe3d_base.mjs';
import { GSRGlobeManager } from './globe3d.mjs';
import { MapPopups } from './map_popups.mjs';

// CesiumJS is vendored under visualiser/vendor/cesium/ (the 1.120 release build)
// so the 3D globe works with no network at all — BioMapping is offline field
// kit. Refresh it with: npm i --no-save cesium@<ver> && cp -R
// node_modules/cesium/Build/Cesium visualiser/vendor/cesium (drop index.*).
const CESIUM_BASE = 'vendor/cesium/';

export const GSRGlobe3DView = {
  manager: null,
  isActive: false,
  _initDone: false,
  _cesiumPromise: null,
  els: {},

  // Last track id pushed into the globe. When _pushFromMap sees this change
  // (the user picked a different track in the left library list), it frames the
  // new track instead of leaving the camera where it was.
  _lastTrackId: null,

  // Last scrub lat/lon pushed into the globe, for dedupe (see _onScrub).
  _lastScrubKey: null,

  // Replay-head time of the last replay-tour graph sync (see
  // _onReplayTourProgress).
  _lastReplayTime: null,

  // `{ start, time }` the graph was last drawn at during a replay: the left
  // edge of its view, and the playhead (see _followReplayOnGraph).
  _replayOnGraph: null,

  // ── Init & wiring ──────────────────────────────────────────────────────────

  init() {
    if (GSRGlobe3DView._initDone) return;
    GSRGlobe3DView._initDone = true;

    const $ = (id) => document.getElementById(id);
    // Only the 3D globe's own surface + its 3D-only settings sub-section
    // (#mapDisplay3DGroup). The shared header controls (zoom / RF + band /
    // Peaks / Hotspots / Labels / metric / the OSM button, which
    // toggles 3D buildings while the globe is mounted) are the 2D map's —
    // src/ui/events_map_panel.mjs dispatches them here via applyToggle / applyRfMode /
    // applyBuildings / zoom.
    const els = {
      container: $('globe3dContainer'),
      status: $('globe3dStatus'),
      legend: $('g3dLegend'),
      attribution: $('g3dAttribution'),
      // 3D-only settings sub-section widgets (#mapDisplay3DGroup)
      extrusion: $('g3dExtrusionScale'),
      extrusionVal: $('g3dExtrusionScaleVal'),
      trail: $('g3dTrail'),
      trailVal: $('g3dTrailVal'),
      basemap: $('g3dBasemap'),
      buildingStyle: $('g3dBuildingStyle'),
      rfRow: $('g3dRfControlsRow'),
      rfHeight: $('g3dRfHeight'),
      rfHeightVal: $('g3dRfHeightVal'),
      rfOpacity: $('g3dRfOpacity'),
      rfOpacityVal: $('g3dRfOpacityVal'),
      btnOrbit: $('g3dBtnOrbit'),
      btnTour: $('g3dBtnTour'),
      btnHotspotTour: $('g3dBtnHotspotTour'),
      btnPersp3D: $('g3dBtnPersp3D'),
      btnNorth: $('g3dBtnNorth'),
    };
    GSRGlobe3DView.els = els;

    GSRGlobe3DView._bindCard(els);
    GSRGlobe3DView._updateAttribution();

    // Trailing debounce — a GSR/GPS slider drag fires 'map:rendered' dozens of
    // times a second and each push tears down and rebuilds the whole 3D wall
    // primitive. Rebuild once, ~0.25s after the user stops moving.
    AppState.on('map:rendered', () => {
      if (!GSRGlobe3DView.isActive || AppState.viewMode === 'collective')
        return;
      clearTimeout(GSRGlobe3DView._pushTimer);
      GSRGlobe3DView._pushTimer = setTimeout(() => {
        if (GSRGlobe3DView.isActive && AppState.viewMode !== 'collective')
          GSRGlobe3DView._pushFromMap();
      }, 250);
    });

    // Graph/map scrub cursor -> 3D globe. The single 'scrub' channel every
    // surface shares (the GSR graph emits it on hover, events_timeline.mjs relays
    // it to the 2D map). A 'graph'-sourced scrub also drives the follow-cam.
    AppState.on('scrub', (p) => GSRGlobe3DView._onScrub(p));

    // Photos and voice notes were added, moved or removed.
    GSRGlobe3DMedia.init();
    AppState.on('media:updated', () => {
      if (GSRGlobe3DView.isActive && GSRGlobe3DView.manager) {
        GSRGlobe3DMedia.render(GSRGlobe3DView.manager, AppState.activeTrack);
      }
    });
    AppState.on('trackRemoved', () => {
      if (
        GSRGlobe3DView.isActive &&
        GSRGlobe3DView.manager &&
        !AppState.activeTrack
      ) {
        GSRGlobe3DMedia.render(GSRGlobe3DView.manager, null);
        GSRGlobe3DMedia.onTourEnd();
      }
    });

    // Document-level, bound once for the page's lifetime — same pattern as
    // layout_manager.mjs's setupKeyboardShortcuts() and live_view.mjs's
    // bindLiveKeyboardShortcuts(), so no teardown is needed here either.
    document.addEventListener('keydown', GSRGlobe3DView._onKeyDown);
  },

  // ── Keyboard shortcuts (3D globe only) ────────────────────────────────────

  /**
   * Every keyboard shortcut scoped to the 3D globe lives here, in one place,
   * rather than spread across GSRGlobeManager. That's also why the manager's
   * own WASD/arrow keyboardFlight is constructed with keyboardFlight:false
   * (see activate() below) — this controller owns every key binding for the
   * embedded globe, so there's no risk of two handlers fighting over the
   * same arrow key.
   *
   *   Space        pause / resume the running tour (either kind)
   *   ArrowLeft    previous hotspot (hotspot tour: fly back a stop; replay:
   *                jump the clock back to just before it)
   *   ArrowRight   next hotspot (same)
   *   ArrowUp      speed up (either tour, or a running 360° orbit)
   *   ArrowDown    slow down (same)
   *
   * Each binding is a no-op unless the 3D globe is the active surface, the
   * user isn't typing into a text field, and (for every key here) the
   * relevant thing — a tour, or for Up/Down an orbit too — is actually
   * running; there is deliberately no "idle" behaviour (e.g. Left/Right
   * kicking off a tour from a standstill).
   */
  _onKeyDown(e) {
    if (!GSRGlobe3DView.isActive) return;
    if (
      typeof document !== 'undefined' &&
      document.getElementById('mapPanel')?.classList?.contains('collapsed')
    ) {
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const mgr = GSRGlobe3DView.manager;
    if (!mgr) return;

    switch (e.key) {
      case ' ':
      case 'Spacebar': // older browsers
        if (!mgr._isTouring) return;
        // Also with a button or dropdown last clicked, which Space would
        // otherwise press again.
        e.preventDefault();
        mgr.toggleTourPause();
        break;
      case 'ArrowLeft':
        if (!mgr._isTouring) return;
        e.preventDefault();
        mgr.tourPrevious();
        break;
      case 'ArrowRight':
        if (!mgr._isTouring) return;
        e.preventDefault();
        mgr.tourNext();
        break;
      case 'ArrowUp':
      case 'ArrowDown': {
        if (!mgr._isTouring && !mgr._isOrbiting) return;
        e.preventDefault();
        const speed = mgr.setAutoCameraSpeed(
          e.key === 'ArrowUp' ? 1.25 : 1 / 1.25,
        );
        GSRGlobe3DView._flashStatus(`Speed: ${speed}×`);
        break;
      }
      default:
        return;
    }
  },

  // ── Scrub sync (2D graph <-> 3D globe) ────────────────────────────────────

  _setGlobeScrub(lat, lon) {
    const mgr = GSRGlobe3DView.manager;
    if (!mgr) return;
    mgr.setScrubPosition?.(lat, lon);
    if (isNaN(lat) || isNaN(lon)) mgr.releaseFollowScrub?.();
    mgr._requestRender?.();
  },

  _applyRf(mode) {
    const mgr = GSRGlobe3DView.manager;
    if (!mgr?.showRfVolumetric) return;
    mgr.toggle3DRf(
      true,
      mode ?? GSRGlobe3DView._headerRfMode(),
      GSRGlobe3DView._rfHeight(),
      GSRGlobe3DView._rfOpacity(),
    );
  },

  _pauseViewer() {
    const mgr = GSRGlobe3DView.manager;
    if (mgr) {
      mgr.stopTour?.();
      mgr.stopOrbit?.();
      if (mgr.viewer) mgr.viewer.useDefaultRenderLoop = false;
    }
    GSRGlobe3DView._updateTourBtn(false);
    GSRGlobe3DView.els?.btnOrbit?.classList?.remove('active');
  },

  /**
   * A scrub position arrived on the shared channel. Walk the 3D ground cursor
   * to it (parity with the flat 2D map dot) and, when it came from the graph,
   * keep the camera centred on it. Ignored unless the 3D surface is showing;
   * self-sourced ('globe') scrubs never move the camera.
   */
  _onScrub(p) {
    const mgr = GSRGlobe3DView.manager;
    if (!GSRGlobe3DView.isActive || !mgr) return;

    if (!p || p.clear || isNaN(p.lat) || isNaN(p.lon)) {
      // 'scrub' clears fire on every idle graph redraw: do nothing (and don't
      // schedule a repaint) unless a cursor was actually showing.
      if (GSRGlobe3DView._lastScrubKey === null) return;
      GSRGlobe3DView._lastScrubKey = null;
      GSRGlobe3DView._setGlobeScrub(NaN, NaN);
      return;
    }

    // The replay tour's own cursor: the replay puts the dot on the wall's
    // growing tip itself (see replay_tour.mjs _replayTick), so leave it. The
    // key only marks the dot as showing, so the tour's closing clear hides it.
    if (mgr._replay && p.source !== 'graph') {
      GSRGlobe3DView._lastScrubKey = 'replay';
      return;
    }

    const key = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
    if (key === GSRGlobe3DView._lastScrubKey && p.source !== 'graph') return;
    GSRGlobe3DView._lastScrubKey = key;

    mgr.setScrubPosition(p.lat, p.lon);
    if (p.source === 'graph') mgr.followScrub(p.lat, p.lon);
    mgr._wakeRenderLoop();
    mgr._requestRender();
  },

  // ── Tours -> graph cursor / GSR graph sync ────────────────────────────────

  /**
   * Put the graph cursor and the 2D map dot on a tour's current position —
   * shared by both tours' progress callbacks.
   */
  _emitTourCursor(lat, lon, origIdx) {
    // origIdx is a place on the route; the graph cursor shows the reading that
    // place is paired with (the Response delay later). 'tour' ownership keeps
    // the graph's own per-frame hover check from wiping it while the pointer
    // is off the graph (see renderer_interaction.mjs handleScrubber).
    AppState.scrubSource = 'tour';
    AppState.hoveredIndex = AppState.analyzer?.readingAt?.(origIdx) ?? origIdx;
    AppState.emit('scrub', { lat, lon, index: origIdx, source: 'globe' });
  },

  /**
   * Either tour (replay or hotspot) stopped: drop the playhead and the
   * tour's cursor, reset the tour button and redraw the graph.
   */
  _endTour() {
    AppState.tourRunning = false;
    AppState.tourHeadTime = null;
    GSRGlobe3DMedia.onTourEnd();
    GSRGlobe3DView._releaseScrubSource('tour');
    GSRGlobe3DView._updateTourBtn(false);
    if (typeof redraw === 'function') redraw();
  },

  /** The running tour was paused or set going again (by Space, the arrow keys,
   * clicking Resume, or opening a photo). */
  _onTourPauseChange(paused) {
    if (paused) GSRGlobe3DView._cancelGraphTween();
    GSRGlobe3DView._updateTourBtn(true, paused);
  },

  /** Release cursor ownership when held by `source`, optionally scheduling a graph redraw. */
  _releaseScrubSource(source, shouldRedraw = false) {
    if (AppState.scrubSource !== source) return;
    AppState.scrubSource = null;
    AppState.hoveredIndex = -1;
    AppState.emit('scrub', { clear: true, source: 'globe' });
    if (shouldRedraw && typeof redraw === 'function') redraw();
  },

  /**
   * One hotspot-tour hop from the manager (see globe3d/hotspot_tour.mjs):
   * cursor to the waypoint and pan/zoom the graph onto its hotspot window
   * over the same duration as the camera flight. A null waypoint means the
   * tour stopped.
   */
  _onHotspotTourStep(_stepIdx, _totalSteps, wp, flightDurationSec) {
    if (!wp) {
      GSRGlobe3DView._cancelGraphTween();
      GSRGlobe3DView._endTour();
      return;
    }
    AppState.tourRunning = true;
    // Playhead at the stop's place on the graph's (place) time axis.
    const prevHead = AppState.tourHeadTime;
    const head = AppState.analyzer?.raw?.[wp.origIdx]?.time;
    AppState.tourHeadTime = typeof head === 'number' ? head : null;
    GSRGlobe3DView._updateTourBtn(true);
    GSRGlobe3DView._emitTourCursor(wp.lat, wp.lon, wp.origIdx);
    GSRGlobe3DView._keepTourHeadInView(wp);
    GSRGlobe3DView._tweenGraphToTourStep(wp, flightDurationSec, prevHead);
    GSRGlobe3DMedia.onHotspotStep(
      GSRGlobe3DView.manager,
      AppState.activeTrack,
      wp,
    );
    if (typeof redraw === 'function') redraw();
  },

  /**
   * A stop with no hotspot window of its own (the fallback stops along a
   * walk without hotspots) leaves the graph where it is; if the playhead
   * would then be off screen, centre the graph on it. Hotspot stops are
   * framed by _tweenGraphToTourStep instead.
   */
  _keepTourHeadInView(wp) {
    const t = AppState.tourHeadTime;
    if (t == null || wp.graphWinStart != null) return;
    if (!GSRGlobe3DView._graphVisible()) return;
    const start = AppState.viewStartTime;
    const dur = AppState.viewDuration;
    if (t >= start && t <= start + dur) return;
    AppState.viewStartTime = AppState.clampViewStart(t - dur * 0.5);
  },

  /**
   * Animate the GSR graph's visible time window (AppState.viewStartTime /
   * viewDuration) from wherever it currently sits onto a tour waypoint's
   * pre-computed hotspot window (wp.graphWinStart/graphWinDuration, set in
   * hotspot_tour.mjs), over the same duration as the camera's flight to that waypoint —
   * one continuous cinematic move instead of a jump-cut. The playhead
   * (AppState.tourHeadTime) glides along with it. No-op for fallback
   * (non-hotspot) waypoints, which carry no graph window.
   */
  _tweenGraphToTourStep(wp, flightDurationSec, prevHead = null) {
    if (!wp || wp.graphWinStart == null || wp.graphWinDuration == null) return;
    GSRGlobe3DView._cancelGraphTween();
    // The graph is offscreen (collapsed, or the panel is fullscreen) —
    // nothing would be seen panning, so skip the per-frame rAF loop and
    // AppState churn entirely rather than tweening a view nobody can see.
    if (!GSRGlobe3DView._graphVisible()) return;

    const fromStart = AppState.viewStartTime;
    const fromDuration = AppState.viewDuration;
    // Kept inside the walk: a stop near the end would otherwise frame empty
    // graph past the last reading (and a very short walk is shown whole).
    const toDuration = Math.min(wp.graphWinDuration, AppState.timeAxisSpan);
    const toStart = Math.max(
      AppState.timeAxisStart,
      Math.min(wp.graphWinStart, AppState.totalDuration - toDuration),
    );
    // The playhead glides with the graph so it never leaves the screen: from
    // the previous stop (or, if that isn't on screen, the graph edge nearest
    // the new stop) to the new stop.
    const toHead = AppState.tourHeadTime;
    let fromHead = toHead;
    if (toHead != null) {
      const lo = fromStart;
      const hi = fromStart + fromDuration;
      fromHead =
        prevHead != null && prevHead >= lo && prevHead <= hi
          ? prevHead
          : Math.min(hi, Math.max(lo, toHead));
    }
    const durationMs = Math.max(300, (flightDurationSec || 2) * 1000);
    const raf =
      typeof window !== 'undefined' && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : null;
    if (!raf) {
      // No rAF (headless/test environment) — snap straight to the target.
      AppState.viewStartTime = toStart;
      AppState.viewDuration = toDuration;
      if (typeof redraw === 'function') redraw();
      return;
    }

    const now = () =>
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const startTs = now();

    const step = () => {
      // The panel can collapse mid-flight (e.g. the user hides the GSR graph
      // while a tour is running) — stop paying for the rAF loop the moment
      // there's nothing on screen to see it pan.
      if (!GSRGlobe3DView._graphVisible()) {
        GSRGlobe3DView._graphTweenHandle = null;
        return;
      }
      const t = Math.min(1, (now() - startTs) / durationMs);
      // Ease-in-out cubic, matching the camera flight's own easing feel.
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      AppState.viewStartTime = fromStart + (toStart - fromStart) * e;
      AppState.viewDuration = fromDuration + (toDuration - fromDuration) * e;
      if (toHead != null) {
        AppState.tourHeadTime = fromHead + (toHead - fromHead) * e;
      }
      if (typeof redraw === 'function') redraw();
      GSRGlobe3DView._graphTweenHandle = t < 1 ? raf(step) : null;
    };
    AppState.tourHeadTime = fromHead;
    GSRGlobe3DView._graphTweenHandle = raf(step);
  },

  /** Cancel any in-flight tour->graph pan tween (tour stopped/paused). */
  _cancelGraphTween() {
    if (
      GSRGlobe3DView._graphTweenHandle != null &&
      typeof window !== 'undefined' &&
      window.cancelAnimationFrame
    ) {
      window.cancelAnimationFrame(GSRGlobe3DView._graphTweenHandle);
    }
    GSRGlobe3DView._graphTweenHandle = null;
  },

  /**
   * One replay-tour tick from the manager (see globe3d/replay_tour.mjs): move the
   * graph cursor / 2D map dot to the replay head and scroll the GSR graph so
   * the head sits three-quarters of the way across the current zoom window.
   * `null` means the tour stopped.
   */
  _onReplayTourProgress(p) {
    if (!p) {
      GSRGlobe3DView._lastReplayTime = null;
      GSRGlobe3DView._replayOnGraph = null;
      GSRGlobe3DView._endTour();
      return;
    }
    // A paused replay still ticks every frame with the head standing still,
    // so skip those.
    if (p.time === GSRGlobe3DView._lastReplayTime) return;
    GSRGlobe3DView._lastReplayTime = p.time;
    AppState.tourHeadTime = p.time;
    AppState.tourRunning = true;

    GSRGlobe3DView._emitTourCursor(p.lat, p.lon, p.origIdx);
    GSRGlobe3DMedia.onReplayProgress(
      GSRGlobe3DView.manager,
      AppState.activeTrack,
      p.time,
      { jumped: Boolean(p.jumped) },
    );
    GSRGlobe3DView._followReplayOnGraph(p.time);
  },

  /**
   * Keep the replay's playhead in view on the graph, and redraw the graph if
   * that shows. A graph zoomed in scrolls, so it is drawn every frame, in even
   * steps in time with the screen (a fixed-interval throttle lands on 3 frames,
   * then 4, at 60 Hz, which stutters). On one showing the whole walk only the
   * playhead moves, by far less than a pixel a frame, so it is drawn once that
   * comes to half a screen pixel. One that is hidden is not drawn at all.
   */
  _followReplayOnGraph(time) {
    if (!GSRGlobe3DView._graphVisible()) return;
    const dur = AppState.viewDuration;
    if (dur < AppState.timeAxisSpan) {
      AppState.viewStartTime = AppState.clampViewStart(time - dur * 0.75);
    }
    const start = AppState.viewStartTime;
    const drawn = GSRGlobe3DView._replayOnGraph;
    // Not a number if the canvas isn't there yet, and then it always draws.
    const pixelsPerS =
      ((AppState.myCanvas?.width ?? NaN) * (window.devicePixelRatio || 1)) /
      dur;
    if (
      drawn?.start === start &&
      Math.abs(time - drawn.time) * pixelsPerS < 0.5
    )
      return;
    GSRGlobe3DView._replayOnGraph = { start, time };
    if (typeof redraw === 'function') redraw();
  },

  /** Re-sync and redraw the graph at the latest replay time (e.g. after it becomes visible again). */
  syncReplayGraph() {
    if (GSRGlobe3DView._lastReplayTime == null) return;
    GSRGlobe3DView._replayOnGraph = null;
    GSRGlobe3DView._followReplayOnGraph(GSRGlobe3DView._lastReplayTime);
  },

  /**
   * True unless the GSR graph is off screen: the map/globe panel is in its
   * own panel-fullscreen overlay (hides the GSR graph and the 2D map;
   * browser fullscreen keeps them visible, so it doesn't count), or the GSR
   * panel itself is collapsed (#gsrPanel.collapsed — the same class
   * btnGsrCollapse toggles, see events_map_panel.mjs).
   */
  _graphVisible() {
    const c = GSRGlobe3DView.els.container;
    if (
      c &&
      typeof c.closest === 'function' &&
      c.closest('.panel-fullscreen-overlay')
    )
      return false;
    const gsrPanel = document.getElementById('gsrPanel');
    return !gsrPanel?.classList.contains('collapsed');
  },

  /**
   * Panel fullscreen entered / exited (wired from GSRLayoutManager). Entering
   * hides the GSR graph, so drop any globe-driven scrub cursor and hand the
   * graph scrubber back — reverse-hover scrubbing resumes on exit, where the
   * graph is drawn again: a replay leaves it alone while it is hidden.
   */
  onPanelFullscreenChange(on) {
    if (!on) {
      GSRGlobe3DView.syncReplayGraph();
      return;
    }
    GSRGlobe3DView._replayOnGraph = null;
    if (!GSRGlobe3DView.manager?._replay) {
      GSRGlobe3DView._setGlobeScrub(NaN, NaN);
      GSRGlobe3DView._lastScrubKey = null;
    }
    GSRGlobe3DView._releaseScrubSource('globe', true);
  },

  /**
   * Pointer moved over (or off) the 3D track — the reverse direction. Walk the
   * graph scrubber to that moment via the shared channel; AppState.scrubSource
   * is the ownership token that stops the graph's per-frame handleScrubber()
   * from wiping the hover. Single-track scope only (no graph in collective).
   * No-op while the panel is fullscreen — the graph (and its blue ground
   * cursor) isn't on screen, so there's nothing to scrub.
   */
  _onScrubHover(idx, ll) {
    if (!GSRGlobe3DView.isActive) return;
    if (AppState.viewMode !== 'single') return;
    if (!GSRGlobe3DView._graphVisible()) return;

    if (idx == null || !ll) {
      GSRGlobe3DView._releaseScrubSource('globe', true);
      return;
    }

    AppState.scrubSource = 'globe';
    // idx is a place on the route; the graph cursor shows the reading that
    // place is paired with (the Response delay later), −1 if none yet.
    AppState.hoveredIndex = AppState.analyzer?.readingAt?.(idx) ?? idx;
    AppState.emit('scrub', {
      lat: ll.lat,
      lon: ll.lon,
      index: idx,
      source: 'globe',
    });
    if (typeof redraw === 'function') redraw();
  },

  /** The Replay Track Fade slider in walk seconds; its far end is no fading. */
  _trailSeconds() {
    const { trail } = GSRGlobe3DView.els;
    if (!trail) return undefined;
    return trail.value === trail.max ? Infinity : parseFloat(trail.value) * 60;
  },

  _bindCard(els) {
    const m = () => GSRGlobe3DView.manager;

    if (els.extrusion) {
      els.extrusion.addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (els.extrusionVal) els.extrusionVal.textContent = `${v.toFixed(1)}×`;
        if (m()) {
          m().setExtrusionScale(v);
          GSRGlobe3DMedia.render(m(), AppState.activeTrack);
        }
      });
    }
    if (els.trail) {
      els.trail.addEventListener('input', () => {
        const seconds = GSRGlobe3DView._trailSeconds();
        if (els.trailVal)
          els.trailVal.textContent =
            seconds === Infinity ? 'No fading' : `${seconds / 60} min`;
        // A running replay reads this every frame.
        if (m()) m().trailSeconds = seconds;
      });
    }
    if (els.basemap) {
      els.basemap.addEventListener('change', (e) => {
        if (m()) m().setBasemap(e.target.value);
        GSRGlobe3DView._updateAttribution();
      });
    }
    // Buildings on/off is the map header's OSM button (see applyBuildings); this
    // just restyles whatever is showing.
    if (els.buildingStyle) {
      els.buildingStyle.addEventListener('change', (e) => {
        if (m()) m().apply3DBuildingStyle(e.target.value);
      });
    }

    // The RF ceiling-height / cloud-opacity sliders are 3D-volumetric-only (on/
    // off + band are the map header's RF button + #rfFluidMode). They just
    // re-apply the field with the current header band.
    const applyRfParams = () => GSRGlobe3DView._applyRf();
    if (els.rfHeight)
      els.rfHeight.addEventListener('input', (e) => {
        if (els.rfHeightVal)
          els.rfHeightVal.textContent = `${e.target.value} m`;
        applyRfParams();
      });
    if (els.rfOpacity)
      els.rfOpacity.addEventListener('input', (e) => {
        if (els.rfOpacityVal)
          els.rfOpacityVal.textContent = `${Math.round(parseFloat(e.target.value) * 100)}%`;
        applyRfParams();
      });

    if (els.btnOrbit)
      els.btnOrbit.addEventListener('click', () => {
        if (m()) {
          const isOrbiting = m().toggleOrbit();
          els.btnOrbit.classList.toggle('active', isOrbiting);
          if (isOrbiting) GSRGlobe3DView._updateTourBtn(false);
        }
      });
    for (const [btn, toggle, mode] of [
      [els.btnTour, 'toggleReplayTour', 'replay'],
      [els.btnHotspotTour, 'toggleHotspotTour', 'hotspot'],
    ]) {
      btn?.addEventListener('click', () => {
        const mgr = m();
        if (!mgr) return;
        // Paused, the button says Resume: carry on from there.
        if (mgr._isTouring && mgr._tourMode === mode && mgr._isPaused) {
          mgr.resumeTour();
          return;
        }
        const isTouring = mgr[toggle]();
        GSRGlobe3DView._updateTourBtn(isTouring, false, mode);
        if (isTouring && els.btnOrbit) els.btnOrbit.classList.remove('active');
      });
    }
    if (els.btnPersp3D)
      els.btnPersp3D.addEventListener('click', () => {
        if (m()) {
          m().setViewPerspective('3d');
          GSRGlobe3DView._updateTourBtn(false);
          if (els.btnOrbit) els.btnOrbit.classList.remove('active');
        }
      });
    if (els.btnNorth)
      els.btnNorth.addEventListener('click', () => {
        if (m()) m().resetNorth();
      });
  },

  /**
   * Sync both tour buttons (replay = #g3dBtnTour, hotspot =
   * #g3dBtnHotspotTour). The button for `mode` — by default whichever tour
   * the manager says is running, falling back to the replay — shows the
   * running/paused state; the other goes back to idle. While running, clicking
   * stops the tour (Space pauses it); while paused, clicking resumes it.
   */
  _updateTourBtn(isTouring, isPaused, mode) {
    const which = mode || GSRGlobe3DView.manager?._tourMode || 'replay';
    const els = GSRGlobe3DView.els || {};
    const buttons = [
      {
        mode: 'replay',
        btn: els.btnTour || document.getElementById('g3dBtnTour'),
        icon: 'fa-route',
        name: 'Replay Tour',
      },
      {
        mode: 'hotspot',
        btn: els.btnHotspotTour || document.getElementById('g3dBtnHotspotTour'),
        icon: 'fa-star',
        name: 'Hotspot Tour',
      },
    ];
    for (const { mode: m, btn, icon, name } of buttons) {
      if (!btn) continue;
      const on = !!isTouring && m === which;
      btn.classList.toggle('active', on);
      if (on && isPaused) {
        btn.innerHTML = '<i class="fa-solid fa-play"></i>';
        btn.title = `Resume ${name} (Space)`;
      } else if (on) {
        btn.innerHTML = '<i class="fa-solid fa-stop"></i>';
        btn.title = `Stop ${name} (Space to pause)`;
      } else {
        btn.innerHTML = `<i class="fa-solid ${icon}"></i>`;
        btn.title = name;
      }
    }
  },

  /**
   * Focus camera on a peak in 3D and open its interactive popup card.
   * @param {number} peakIdx  index into AppState.analyzer.peaks
   */
  focusOnPeak(peakIdx) {
    if (!GSRGlobe3DView.isActive) return;
    const analyzer = AppState.analyzer;
    if (!analyzer?.peaks?.[peakIdx]) return;

    if (
      GSRGlobe3DView.manager &&
      typeof GSRGlobe3DView.manager.flyToPeak === 'function'
    ) {
      GSRGlobe3DView.manager.flyToPeak(peakIdx, analyzer);
    }
    GSRGlobe3DView._editPeakLabel(peakIdx);
  },

  /**
   * Fly to a peak's location and park the scrub dot there, with no popup — the
   * 3D counterpart of GSRMapManager.focusOnPeakLocation, driven by the SCR
   * Events table.
   * @param {number} peakIdx  index into AppState.analyzer.peaks
   */
  focusOnPeakLocation(peakIdx) {
    if (!GSRGlobe3DView.isActive) return;
    const analyzer = AppState.analyzer;
    if (!analyzer?.peaks?.[peakIdx]) return;
    if (
      GSRGlobe3DView.manager &&
      typeof GSRGlobe3DView.manager.focusOnPeakLocation === 'function'
    ) {
      GSRGlobe3DView.manager.focusOnPeakLocation(peakIdx, analyzer);
    }
  },

  /**
   * Peak clicked in 3D — open the EXACT same popup the 2D map uses for a peak
   * marker (MapPopups.buildPeakPopup: editable label textarea, Street View
   * link, exclude button). Its inputs are already wired to
   * GSRUI.handleLiveLabelInput / updatePeakLabel / togglePeakExclusion, so the
   * label persists and both surfaces update.
   * @param {number} peakIdx    index into AppState.analyzer.peaks
   * @param {{x:number,y:number}} [windowPos]  click position within the canvas
   */
  _editPeakLabel(peakIdx, windowPos) {
    const analyzer = AppState.analyzer;
    const peak = analyzer?.peaks?.[peakIdx];
    if (!peak || typeof MapPopups.buildPeakPopup !== 'function') return;

    const coords =
      analyzer.placeOf?.(peak.index) ||
      analyzer.getCoordinates?.(peak.index) ||
      {};
    const card = MapPopups.buildPeakPopup({
      analyzerRef: analyzer,
      peak,
      index: peakIdx,
      lat: coords.lat,
      lon: coords.lon,
      marker: { closePopup: () => GSRGlobe3DView._closePeakPopup() },
      onResize: () => GSRGlobe3DView._reflowPeakPopup(),
    });
    GSRGlobe3DView._showPeakPopup(card, windowPos);
  },

  _showPeakPopup(card, windowPos) {
    const container = GSRGlobe3DView.els.container;
    if (!container || !card?.nodeType) return; // no real DOM node -> nothing to show
    GSRGlobe3DView._closePeakPopup();

    const pop = document.createElement('div');
    pop.className = 'globe3d-peak-popup';
    pop.id = 'globe3dPeakPopup';

    // The same corner cross as on the 2D map's popups.
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'popup-close-btn';
    closeBtn.title = 'Close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', () => GSRGlobe3DView._closePeakPopup());
    pop.appendChild(closeBtn);
    pop.appendChild(card);
    container.appendChild(pop);

    // Anchor is the click position; kept for _reflowPeakPopup() to re-clamp
    // against as the label textarea grows (parity with the 2D map, where
    // MapPopups._reflowPopup keeps Leaflet's popup positioned as it resizes —
    // this one isn't a Leaflet popup, so it needs its own equivalent).
    GSRGlobe3DView._popupAnchor = windowPos || null;
    GSRGlobe3DView._positionPeakPopup(pop);

    const ta = pop.querySelector('textarea');
    if (ta) {
      ta.focus();
      ta.select();
    }

    // Dismiss on Escape or a click/drag anywhere outside the popup.
    GSRGlobe3DView._popupDismiss = (e) => {
      if (e.type === 'keydown' && e.key !== 'Escape') return;
      if (e.type !== 'keydown' && pop.contains(e.target)) return;
      GSRGlobe3DView._closePeakPopup();
    };
    setTimeout(() => {
      document.addEventListener('keydown', GSRGlobe3DView._popupDismiss, true);
      document.addEventListener(
        'pointerdown',
        GSRGlobe3DView._popupDismiss,
        true,
      );
    }, 0);
  },

  /**
   * Position (or re-clamp) the floating peak popup against its stored click
   * anchor (_popupAnchor) and the container bounds. Shared by _showPeakPopup
   * (initial placement) and _reflowPeakPopup (re-run after the label textarea
   * inside it changes height), so both use the exact same clamping math.
   * @private
   */
  _positionPeakPopup(pop) {
    const container = GSRGlobe3DView.els.container;
    if (!container || !pop) return;
    const cw = container.clientWidth || 400;
    const ch = container.clientHeight || 400;
    const pw = pop.offsetWidth || 280;
    const pht = pop.offsetHeight || 160;
    const anchor = GSRGlobe3DView._popupAnchor;
    const x = anchor ? anchor.x : cw / 2;
    const y = anchor ? anchor.y : ch / 3;
    pop.style.left = `${Math.max(8, Math.min(x + 12, cw - pw - 8))}px`;
    pop.style.top = `${Math.max(8, Math.min(y + 12, ch - pht - 8))}px`;
  },

  /** Re-clamp the open peak popup's position — see _positionPeakPopup. @private */
  _reflowPeakPopup() {
    const pop = document.getElementById('globe3dPeakPopup');
    if (pop) GSRGlobe3DView._positionPeakPopup(pop);
  },

  _closePeakPopup() {
    if (GSRGlobe3DView._popupDismiss) {
      document.removeEventListener(
        'keydown',
        GSRGlobe3DView._popupDismiss,
        true,
      );
      document.removeEventListener(
        'pointerdown',
        GSRGlobe3DView._popupDismiss,
        true,
      );
      GSRGlobe3DView._popupDismiss = null;
    }
    const pop = document.getElementById('globe3dPeakPopup');
    if (pop?.parentNode) pop.parentNode.removeChild(pop);
  },

  // ── Shared header controls, dispatched from the 2D map (events_map_panel.mjs) ──
  //
  // There is one map-panel header now; Leaflet and Cesium are swapped inside
  // the panel. The header's zoom / RF + band / Peaks / Hotspots / Labels /
  // metric controls (and the OSM button) belong to the 2D map (still
  // "chief"). events_map_panel.mjs drives the 2D map + button state, then calls the
  // methods below to mirror the result onto the globe whenever it is mounted.

  /** The map header's RF band (#rfFluidMode) — the single band source now. */
  _headerRfMode() {
    const sel = /** @type {HTMLSelectElement} */ (
      document.getElementById('rfFluidMode')
    );
    return sel?.value || GSRGlobe3DView.manager?.rfMode || 'triband';
  },

  _rfHeight() {
    const s = GSRGlobe3DView.els.rfHeight;
    return s ? parseFloat(s.value) : 25;
  },

  _rfOpacity() {
    const s = GSRGlobe3DView.els.rfOpacity;
    return s ? parseFloat(s.value) : 0.45;
  },

  /**
   * A shared layer toggle was flipped. events_map_panel.mjs has already driven the 2D map
   * and the button's .active class; mirror it onto the globe. No-op unless the
   * 3D surface is mounted.
   * @param {'peaks'|'hotspots'|'labels'|'rf'} name
   * @param {boolean} on
   */
  applyToggle(name, on) {
    const mgr = GSRGlobe3DView.manager;
    if (!GSRGlobe3DView.isActive || !mgr) return;
    const els = GSRGlobe3DView.els;
    switch (name) {
      case 'peaks':
        mgr.togglePeaks(on);
        break;
      case 'hotspots':
        mgr.toggleHotspots(on);
        break;
      case 'labels':
        mgr.toggleLabels(on);
        break;
      case 'rf':
        if (els.rfRow) els.rfRow.style.display = on ? 'flex' : 'none';
        mgr.toggle3DRf(
          on,
          GSRGlobe3DView._headerRfMode(),
          GSRGlobe3DView._rfHeight(),
          GSRGlobe3DView._rfOpacity(),
        );
        break;
    }
  },

  /**
   * The map header's RF band (#rfFluidMode) changed — re-apply the volumetric
   * field if it is showing, else just remember the band on the manager.
   */
  applyRfMode(mode) {
    const mgr = GSRGlobe3DView.manager;
    if (!GSRGlobe3DView.isActive || !mgr) return;
    if (mgr.showRfVolumetric) GSRGlobe3DView._applyRf(mode);
    else mgr.rfMode = mode;
  },

  /**
   * The active colouring metric changed in the map panel header.
   * Forward to the globe manager and refresh legend. This only recolours what
   * the globe already holds, so it must leave a waiting _pushFromMap alone:
   * that one may carry a slider change the globe hasn't got yet.
   */
  applyColorMetric(metric) {
    const mgr = GSRGlobe3DView.manager;
    if (!GSRGlobe3DView.isActive || !mgr) return;
    mgr.setColoringMetric(
      metric,
      GSRGlobe3DView._mapColorRange(AppState.mapManager),
    );
    GSRGlobe3DView._updateLegend();
  },

  /** How the 2D map colours its path, so the wall is coloured the same. */
  _mapColorRange(mm) {
    if (!mm) return null;
    return {
      min: mm._legendMinVal,
      max: mm._legendMaxVal,
      scale: mm._legendScale,
      gradient: mm.gradient,
    };
  },

  /**
   * The map header's OSM button was clicked while the 3D globe is mounted — it
   * toggles the extruded OSM buildings (the 3D equivalent of the 2D OSM vector
   * shapes). Style comes from the #g3dBuildingStyle select.
   *
   * The OSM data is the SAME as the 2D "Spatial Data" enrichment: resolved via
   * _resolveOsmJson() (reuse analyzer.osmJson → shared OsmCache → one Overpass
   * fetch that is then stored back), so a 2D enrich and a 3D buildings toggle
   * never double-download, and either one makes the 2D OSM shapes button live.
   */
  async applyBuildings(on) {
    const mgr = GSRGlobe3DView.manager;
    if (!GSRGlobe3DView.isActive || !mgr) return;
    const style = GSRGlobe3DView.els.buildingStyle?.value || 'monochrome';

    try {
      if (!on) {
        await mgr.toggle3DBuildings(false, style, (m) =>
          GSRGlobe3DView._setStatus(m),
        );
        return;
      }
      const osmJson = await GSRGlobe3DView._resolveOsmJson();
      if (!GSRGlobe3DView.isActive || !GSRGlobe3DView.manager) return;
      if (osmJson) GSRGlobe3DView.manager.cachedOsmJson = osmJson;
      await GSRGlobe3DView.manager.toggle3DBuildings(true, style, (m) =>
        GSRGlobe3DView._setStatus(m),
      );
    } catch (e) {
      if (on) console.warn('3D buildings OSM fetch failed:', e);
    } finally {
      GSRGlobe3DView._setStatus('');
      GSRGlobe3DView._updateAttribution();
    }
  },

  /**
   * The bbox buffer (metres) the 2D "Spatial Data" enrichment uses —
   * GSRStorage.enrichmentBufferM. Matching it exactly is what makes
   * OsmCache's contains-match hit both ways: whichever of the 2D enrich / 3D
   * buildings toggle runs first, the other reuses its cache.
   */
  _osmBboxBufferM() {
    return GSRStorage.enrichmentBufferM();
  },

  /**
   * Resolve the Overpass JSON for the active track's area, sharing every layer
   * of the 2D enrichment's cache:
   *   1. analyzer.osmJson (in memory from a 2D enrich or a prior toggle), if
   *      it still covers the current radius (OSMEnricher.osmJsonFor)
   *   2. OsmCache.getForBBox (the persistent cross-session cache)
   *   3. one Overpass fetch via OsmCache.planFetch, then OsmCache.store
   * On a fresh fetch it also stashes analyzer.osmJson and reconstructs
   * analyzer.osmGeoms (geometry only — no per-point metadata / no isEnriched),
   * which is all the 2D OSM vector-shapes button needs.
   * @returns {Promise<Object|null>}
   */
  async _resolveOsmJson() {
    const analyzer = AppState.analyzer;
    if (!analyzer?.raw || analyzer.raw.length === 0) return null;

    const bbox = OSMEnricher.calculateBBox(
      analyzer.raw,
      GSRGlobe3DView._osmBboxBufferM(),
    );
    // In-memory JSON only while it still covers the current radius.
    let osmJson = bbox ? OSMEnricher.osmJsonFor(analyzer, bbox) : null;
    if (!osmJson && bbox) {
      let coveredBBox = bbox;
      osmJson = await OsmCache.getForBBox(bbox);
      if (!osmJson) {
        const plan = await OsmCache.planFetch(bbox);
        osmJson = await OSMEnricher.fetchOSMData(plan.fetchBBox, (m) =>
          GSRGlobe3DView._setStatus(m),
        );
        if (osmJson) OsmCache.store(plan.fetchBBox, osmJson, plan.mergeIds);
        coveredBBox = plan.fetchBBox;
      }
      // shared with GSRUI.enrichTrack's in-memory reuse
      if (osmJson)
        OSMEnricher.setAnalyzerOsmJson(analyzer, osmJson, coveredBBox);
    }
    // Last resort when the cache/fetch came up empty: the narrower in-memory
    // JSON. Fine for 3D buildings (a few edge ones may be missing); the 2D
    // enrichment paths re-check coverage via osmJsonFor() before reusing it.
    if (!osmJson) osmJson = analyzer.osmJson || null;

    // Reconstruct geometry whenever we have json but no geoms (a cache load or a
    // fresh fetch) — this is all the 2D OSM vector-shapes button needs.
    if (osmJson && !analyzer.osmGeoms) {
      analyzer.osmGeoms = OSMEnricher.reconstructGeometries(osmJson);
    }
    return osmJson;
  },

  /** Header zoom in/out (dir < 0 zooms in). Drives the Cesium camera. */
  zoom(dir) {
    const v = GSRGlobe3DView.manager?.viewer;
    if (!v) return;
    const h = v.camera.positionCartographic.height;
    const step = Math.max(20, h * 0.35);
    if (dir < 0) v.camera.zoomIn(step);
    else v.camera.zoomOut(step);
    v.scene.requestRender(); // programmatic camera move needs a nudge in requestRenderMode
  },

  /** Header "zoom to extent" — frame the whole track. */
  fitTrack() {
    if (GSRGlobe3DView.manager) GSRGlobe3DView.manager.flyToTrack();
  },

  // ── Mirror 2D toggle state onto the globe ────────────────────────────────

  /**
   * Re-read the 2D map's layer-toggle + RF state and mirror it onto the globe
   * manager (and the 3D-only RF widgets). Runs at the top of every _pushFromMap
   * so opening the 3D surface — or any 2D re-render — starts from the same
   * state. Sets manager flags only; the caller's renderData() does the drawing.
   */
  _mirrorToggleState() {
    const mm = AppState.mapManager;
    if (!mm) return;
    const els = GSRGlobe3DView.els;
    const mgr = GSRGlobe3DView.manager;

    if (mgr) {
      mgr.showPeaks = !!mm.showPeaks;
      mgr.showHotspots = !!mm.showHotspots;
      mgr.showLabels = !!mm.showLabels;
    }

    const rfBtn2d = document.getElementById('btnToggleRFFluid');
    const rfDisabled = rfBtn2d ? rfBtn2d.hasAttribute('disabled') : false;
    const rfOn =
      !rfDisabled &&
      (rfBtn2d ? rfBtn2d.classList.contains('active') : !!mm.showRFFluid);
    const rfMode2d = /** @type {HTMLSelectElement} */ (
      document.getElementById('rfFluidMode')
    );
    const rfMode = rfMode2d ? rfMode2d.value : mgr ? mgr.rfMode : 'triband';
    if (els.rfRow) els.rfRow.style.display = rfOn ? 'flex' : 'none';
    if (mgr) {
      mgr.showRfVolumetric = rfOn;
      mgr.rfMode = rfMode;
    }
  },

  // ── Cesium lazy load ──────────────────────────────────────────────────────

  _ensureCesium() {
    if (typeof window !== 'undefined' && window.Cesium)
      return Promise.resolve();
    if (GSRGlobe3DView._cesiumPromise) return GSRGlobe3DView._cesiumPromise;

    GSRGlobe3DView._cesiumPromise = /** @type {Promise<void>} */ (
      new Promise((resolve, reject) => {
        try {
          window.CESIUM_BASE_URL = CESIUM_BASE;
          if (!document.querySelector('link[data-cesium-widgets]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = `${CESIUM_BASE}Widgets/widgets.css`;
            link.setAttribute('data-cesium-widgets', '1');
            document.head.appendChild(link);
          }
          const s = document.createElement('script');
          s.src = `${CESIUM_BASE}Cesium.js`;
          s.async = true;
          s.onload = () => resolve();
          s.onerror = () => {
            GSRGlobe3DView._cesiumPromise = null;
            reject(new Error('Failed to load CesiumJS'));
          };
          document.head.appendChild(s);
        } catch (e) {
          GSRGlobe3DView._cesiumPromise = null;
          reject(e);
        }
      })
    );
    return GSRGlobe3DView._cesiumPromise;
  },

  // ── Activate / deactivate ────────────────────────────────────────────────

  async activate() {
    if (AppState.viewMode === 'collective') return;
    GSRGlobe3DView.isActive = true;

    try {
      await GSRGlobe3DView._ensureCesium();
    } catch (_e) {
      GSRGlobe3DView._setStatus(
        'Could not load the 3D globe engine (offline?). The 2D map still works.',
      );
      return;
    }
    if (!GSRGlobe3DView.isActive) return;

    if (!GSRGlobe3DView.manager) {
      const mm = AppState.mapManager;
      GSRGlobe3DView.manager = new GSRGlobeManager('globe3dContainer', {
        keyboardFlight: false,
        doubleClickFly: true,
        // Render continuously while the 3D surface is showing — render-on-demand
        // added a cold first frame on grab that read as sticky. deactivate()
        // parks the viewer (useDefaultRenderLoop=false) the moment 2D is shown,
        // so this only costs frames while you're actually looking at the globe.
        requestRenderMode: false,
        metric: mm?.activeColoringMetric || 'phasic',
        heightMetric: 'phasic', // fixed — the wall auto-uses a magnitude colour metric, else phasic
        extrusionScale: GSRGlobe3DView.els.extrusion
          ? parseFloat(GSRGlobe3DView.els.extrusion.value)
          : 8.0,
        trailSeconds: GSRGlobe3DView._trailSeconds(),
      });
      GSRGlobe3DView.manager.onPeakClick((peakIdx, windowPos) => {
        if (
          Controllers.ui &&
          typeof Controllers.ui.focusOnPeak === 'function'
        ) {
          Controllers.ui.focusOnPeak(peakIdx, 'map');
        }
        GSRGlobe3DView._editPeakLabel(peakIdx, windowPos);
      });
      GSRGlobe3DView.manager.onMediaClick((mediaId) =>
        Controllers.mediaUi?.selectItem(mediaId),
      );
      GSRGlobe3DView.manager.onTourPauseChange((paused) =>
        GSRGlobe3DView._onTourPauseChange(paused),
      );
      GSRGlobe3DView.manager.onScrubHover((idx, ll) =>
        GSRGlobe3DView._onScrubHover(idx, ll),
      );
      GSRGlobe3DView.manager.onBasemapChange = () =>
        GSRGlobe3DView._updateAttribution();
      GSRGlobe3DView.manager.onBuildingsChange = () =>
        GSRGlobe3DView._updateAttribution();
      GSRGlobe3DView.manager.onReplayTourProgress((p) =>
        GSRGlobe3DView._onReplayTourProgress(p),
      );
      GSRGlobe3DView.manager.onHotspotTourStep((...args) =>
        GSRGlobe3DView._onHotspotTourStep(...args),
      );
    } else if (GSRGlobe3DView.manager.viewer) {
      GSRGlobe3DView.manager.viewer.useDefaultRenderLoop = true;
    }

    // The container was display:none until this click, so its box isn't laid
    // out yet — Cesium would come up as a thin strip (only the pole of the
    // globe showing). Wait two frames for layout, THEN resize the viewer and
    // frame the track.
    const raf =
      typeof window !== 'undefined' && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
    raf(() =>
      raf(() => {
        if (!GSRGlobe3DView.isActive) return;
        GSRGlobe3DView.onResize();
        GSRGlobe3DView._pushFromMap({ fly: true });
        GSRGlobe3DView._updateAttribution();
        // Guarantee at least one paint even when there's no track to push.
        const v = GSRGlobe3DView.manager?.viewer;
        if (v?.scene && typeof v.scene.requestRender === 'function')
          v.scene.requestRender();

        // The globe manager is now built — re-sync the shared OSM overlay so the
        // 3D buildings match the toggle. setSurface's own syncOsmOverlay() call
        // ran before this (manager didn't exist yet), so this is the one that
        // actually takes effect on a 2D→3D switch. Handles both directions: an
        // overlay turned off in 2D hides the warm manager's stale tileset here.
        if (Controllers.ui?.syncOsmOverlay) Controllers.ui.syncOsmOverlay();
      }),
    );
  },

  /**
   * Force one resize+repaint. Only needed at the moments Cesium can't see for
   * itself — the panel going from display:none to visible, and the
   * fullscreen-overlay DOM move. Cesium's own render loop already calls
   * viewer.resize() every tick, so a ResizeObserver here is both redundant and
   * a feedback-loop risk (resize -> layout -> observer -> resize …).
   */
  onResize() {
    const v = GSRGlobe3DView.manager?.viewer;
    if (!v) return;
    try {
      if (typeof v.resize === 'function') v.resize();
      if (v.scene && typeof v.scene.requestRender === 'function')
        v.scene.requestRender();
    } catch (_e) {
      /* no-op */
    }
  },

  deactivate() {
    GSRGlobe3DView.isActive = false;
    GSRGlobe3DMedia.onTourEnd();
    GSRGlobe3DView._closePeakPopup();
    GSRGlobe3DView._setStatus('');
    GSRGlobe3DView._lastScrubKey = null;
    const mgr = GSRGlobe3DView.manager;
    if (mgr) {
      mgr.setScrubPosition?.(NaN, NaN);
      mgr.releaseFollowScrub?.();
    }
    GSRGlobe3DView._pauseViewer();
    // Hand cursor ownership back to the graph if the 3D track had it.
    GSRGlobe3DView._releaseScrubSource('globe', true);
  },

  /** Pause/resume the 3D viewer and tours when `#mapPanel` collapses or expands. */
  onMapCollapseChange(collapsed) {
    const mgr = GSRGlobe3DView.manager;
    if (!mgr) return;
    if (collapsed) {
      GSRGlobe3DView._pauseViewer();
    } else if (GSRGlobe3DView.isActive && mgr.viewer) {
      mgr.viewer.useDefaultRenderLoop = true;
      GSRGlobe3DView.onResize();
    }
  },

  // ── Data push (2D → 3D) ──────────────────────────────────────────────────

  _pushFromMap(opts = {}) {
    const mgr = GSRGlobe3DView.manager;
    if (!mgr) return;
    if (AppState.viewMode === 'collective') return;
    const mm = AppState.mapManager;
    if (!mm) return;

    // Mirror the 2D map's layer toggles onto the globe manager first, so the
    // state is right whether or not there's a track to draw yet.
    GSRGlobe3DView._mirrorToggleState();
    if (!AppState.analyzer) return;

    const metric = mm.activeColoringMetric || 'gsr';
    const colorRange = GSRGlobe3DView._mapColorRange(mm);
    const gpsParams = AppState.activeTrack?.gpsFilterParams;

    // Single-track scope: the line the 2D view draws, with every reading on it.
    const drawPoints = GpsPipeline.withDroppedPositions(
      mm._lastDrawPoints || [],
      AppState.analyzer,
    );

    // Frame the track when the caller asked (surface first opened) OR when the
    // active track changed since the last push — picking a different track in
    // the left library list should pan the globe to fit it, like the 2D map.
    const trackId = AppState.activeTrackId ?? null;
    const trackChanged =
      trackId !== null && trackId !== GSRGlobe3DView._lastTrackId;
    GSRGlobe3DView._lastTrackId = trackId;

    mgr.renderData(AppState.analyzer, gpsParams, {
      drawPoints: drawPoints && drawPoints.length >= 2 ? drawPoints : undefined,
      colorMetric: metric,
      colorRange,
      isPreview: !(opts.fly || trackChanged),
    });
    GSRGlobe3DMedia.render(mgr, AppState.activeTrack);
    GSRGlobe3DView._updateLegend();
  },

  // ── Small UI bits ────────────────────────────────────────────────────────

  _updateLegend() {
    const els = GSRGlobe3DView.els;
    const mm = AppState.mapManager;

    // Render the exact same legend the 2D map shows — title, gradient/swatches,
    // formatted range, RF sub-legend and all (see GSRMapManager.buildLegendHtml).
    if (els.legend && mm) {
      els.legend.innerHTML = mm.buildLegendHtml();
      const a = AppState.analyzer;
      const hasGps = !!a && (a.hasSpatialData || a.raw?.some((d) => d.hasGps));
      els.legend.style.display = hasGps ? '' : 'none';
    }
  },

  _updateAttribution() {
    const el = GSRGlobe3DView.els?.attribution;
    if (!el) return;
    const html = GSRGlobe3DView.buildAttributionHtml();
    el.innerHTML = html;
    el.style.display = html ? 'block' : 'none';
  },

  buildAttributionHtml() {
    const basemapType =
      GSRGlobe3DView.els?.basemap?.value ||
      GSRGlobe3DView.manager?._currentBasemap ||
      'satellite';
    const mgr = GSRGlobe3DView.manager;
    const hasBuildings = !!mgr?.show3DBuildings;

    const basemapCredit =
      BASEMAP_ATTRIBUTION[basemapType] ?? BASEMAP_ATTRIBUTION.dark;

    let buildingsCredit = '';
    if (hasBuildings) {
      if (!basemapCredit.includes('OpenStreetMap')) {
        const prefix = basemapCredit ? ' | ' : '';
        buildingsCredit = `${prefix}Buildings © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>`;
      }
    }

    return basemapCredit + buildingsCredit;
  },

  _statusTimer: null, // set while a short message is showing

  /** A short message that goes by itself; never in place of a lasting one
   * (loading buildings). */
  _flashStatus(msg) {
    if (GSRGlobe3DView.els.status?.textContent && !GSRGlobe3DView._statusTimer)
      return;
    GSRGlobe3DView._setStatus(msg);
    GSRGlobe3DView._statusTimer = setTimeout(
      () => GSRGlobe3DView._setStatus(''),
      1500,
    );
  },

  _setStatus(msg) {
    clearTimeout(GSRGlobe3DView._statusTimer);
    GSRGlobe3DView._statusTimer = null;
    const el = GSRGlobe3DView.els.status;
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
  },
};
