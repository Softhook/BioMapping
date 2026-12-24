/**
 * BioMapping 2.0 - 3D Globe Manager (CesiumJS)
 * Copyright (c) 2026 Christian Nold
 * Licensed under the Bio Mapping Community Licence 1.0.
 *
 * GSRGlobeBase — the root of GSRGlobeManager's class chain (see
 * ../globe3d.mjs): the Cesium viewer, basemaps and terrain, the track ribbon
 * and the camera. CARTO basemap keys come from GSRBasemap (../basemap.mjs).
 */

import { GSRNotices } from '../../core/notices.mjs';
import { ResponseDelay } from '../../signal/response_delay.mjs';
import { GSRBasemap } from '../basemap.mjs';
import { MapColors } from '../map_colors.mjs';
import { GlobeCameraControls } from './camera_controls.mjs';
import {
  GlobeTrackWall,
  HEIGHT_CAPABLE_METRICS,
  WALL_MAX_SEGMENTS,
} from './track_wall.mjs';

export { HEIGHT_CAPABLE_METRICS };

/**
 * @import { GSRAnalyzer } from '../../signal/analyzer.mjs'
 * @import { GSRGlobeManager } from '../globe3d.mjs'
 */

/** basemap id -> factory producing a fresh Cesium imagery provider (no API key required) */
export const BASEMAP_PROVIDERS = {
  satellite: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      maximumLevel: 19,
      credit: 'Esri, Maxar, Earthstar Geographics',
    }),
  sentinel: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg',
      maximumLevel: 16,
      credit:
        'Sentinel-2 cloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data)',
    }),
  nasa: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg',
      maximumLevel: 8,
      credit: 'NASA GIBS / Landsat / Blue Marble',
    }),
  osm: () =>
    new Cesium.OpenStreetMapImageryProvider({
      url: 'https://tile.openstreetmap.org/',
    }),
  dark: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: GSRBasemap.cartoTileUrl('dark_all'),
      subdomains: ['a', 'b', 'c', 'd'],
      maximumLevel: 19,
    }),
  positron: () =>
    new Cesium.UrlTemplateImageryProvider({
      url: GSRBasemap.cartoTileUrl('light_all'),
      subdomains: ['a', 'b', 'c', 'd'],
      maximumLevel: 19,
    }),
};

/**
 * HTML attribution credits co-located with BASEMAP_PROVIDERS.
 * NASA is US Public Domain (17 U.S.C. § 105) — no legal attribution required.
 */
export const BASEMAP_ATTRIBUTION = {
  satellite:
    '© <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar',
  sentinel:
    '© <a href="https://s2maps.eu/" target="_blank" rel="noopener">Sentinel-2 cloudless / EOX</a>',
  nasa: '',
  osm: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  dark: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>',
  positron:
    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>',
};

/**
 * Colouring metric -> analyzer per-sample series field. Shared via MapColors;
 * anything not listed falls back to the raw GSR series.
 */
export const SERIES_FIELD = MapColors.SERIES_FIELD;

/** Unwrap one analyzer series sample ({time,val} | number) to a plain float. */
export const seriesValue = (d) =>
  d && typeof d === 'object' && 'val' in d
    ? d.val
    : typeof d === 'number'
      ? d
      : 0;

/**
 * Resolve the colouring-metric series from `analyzer` as plain floats.
 * Shared by GSRGlobeBase._getMetricSeries and GSRGlobe3DExport.resolveSeries.
 */
export function resolveMetricSeries(
  analyzer,
  metric,
  { allowRawFields = true, allowResponseDynamics = true } = {},
) {
  const field =
    !allowResponseDynamics && metric === 'responseDynamics'
      ? undefined
      : SERIES_FIELD[metric];
  const useDerived = !!(field && analyzer[field] && analyzer[field].length > 0);
  const emptyNonBodyDerived =
    !!field && !useDerived && !MapColors.BODY_METRICS.has(metric);
  const src = useDerived ? analyzer[field] : analyzer.raw || null;
  const rawField =
    !allowRawFields || useDerived || emptyNonBodyDerived
      ? null
      : rawMetricField(metric);
  const isBody = emptyNonBodyDerived
    ? false
    : MapColors.BODY_METRICS.has(metric) || (!useDerived && !rawField);

  let out;
  if (emptyNonBodyDerived) {
    out = new Array(src ? src.length : 0).fill(null);
  } else if (useDerived) {
    out = src.map(seriesValue);
  } else if (src && src.length > 0) {
    if (rawField && rawField !== 'gsr') {
      out = src.map((d) => {
        const v = d[rawField];
        return v === undefined ||
          v === null ||
          (typeof v === 'number' && isNaN(v))
          ? null
          : v;
      });
    } else {
      out = src.map((d) =>
        d.gsr !== undefined ? d.gsr : d.val !== undefined ? d.val : 0,
      );
    }
  } else {
    out = [];
  }
  return isBody ? ResponseDelay.byPlace(analyzer, out) : out;
}

/**
 * Resolve the analyzer.raw row field a non-derived colouring metric reads —
 * mirrors GSRMapBase's `_getMetricKey` for the OSM/Satellite enrichment fields,
 * plus the two special cases (`gsr` → raw GSR, `hdopQuality` → hdop). Returns
 * null when the metric has no raw-field mapping (e.g. an unknown metric or a
 * derived SERIES_FIELD metric, which callers resolve elsewhere).
 */
const rawMetricField = (metric) => {
  const field = MapColors.rawFieldFor(metric);
  return field === 'val' ? 'gsr' : field;
};

// Share of the view's half-height the follow-cam lets the wall at the cursor
// fill (see _scrubFitRange): the rest is room for the scrub dot on top and
// a little air below the base.
const SCRUB_FIT_MARGIN = 0.8;

/**
 * True on a high-resolution (HiDPI / Retina) screen, where the 3D canvas
 * renders a little above 1x and labels use the thinner font (see
 * peaks.mjs _markerConst).
 */
export const isHiDpi = () =>
  ((typeof window !== 'undefined' && window.devicePixelRatio) || 1) > 1;

// ─────────────────────────────────────────────────────────────────────────────
// GSRGlobeManager
// ─────────────────────────────────────────────────────────────────────────────

export class GSRGlobeBase {
  // Subclasses override these
  clearAll() {}
  stopOrbit() {}
  stopTour() {}
  _applyReplayReveal() {}

  /**
   * @param {string} containerId  DOM id of the element to mount the Cesium viewer in.
   * @param {object} [options]
   * @param {string}  [options.metric='phasic']       initial colouring metric
   * @param {number}  [options.extrusionScale=8.0]    initial wall-height scale
   * @param {boolean} [options.keyboardFlight=true]   bind window WASD/arrow flight keys
   * @param {boolean} [options.doubleClickFly=true]   double-click canvas to fly to point
   * @param {boolean} [options.requestRenderMode=false]  render only on scene change /
   *   explicit requestRender() instead of every frame — big idle-cost win for an
   *   embedded panel.
   * @param {number}  [options.resolutionScale]         canvas render-resolution
   *   multiplier on top of devicePixelRatio (see initViewer). Defaults to 1.2
   *   on HiDPI displays (devicePixelRatio > 1) and 1.0 on 1x displays so the
   *   WebGL buffer stays 1:1 with physical pixels without fractional downsampling.
   * @param {number}  [options.orbitResolutionScale]    render-resolution
   *   multiplier while the 360° turntable orbit runs (restored on stop).
   *   Defaults to 0.85 on HiDPI displays and 1.0 on 1x displays.
   * @param {number}  [options.idleRenderMs=2200]   how long rendering stays
   *   continuous after the camera stops (see _wakeRenderLoop).
   * @param {number}  [options.tileCacheSize=500]   map tiles kept in memory.
   * @param {string}  [options.heightMetric='phasic']  series the wall height follows.
   * @param {number}  [options.wallMaxSegments]     wall thinning budget.
   * @param {boolean} [options.showGroundPath=false]  draw the flat ground trace.
   * @param {number}  [options.trackWidth=5]        ground trace width, px.
   */
  constructor(containerId, options = {}) {
    this.containerId = containerId;
    this.viewer = null;
    this.options = options;

    // Embedding contract — a host that shares the page (index.html view tab) turns
    // keyboardFlight off so the 3D engine's window key listeners don't fight the 2D view.
    this.keyboardFlight = options.keyboardFlight !== false;
    this.doubleClickFly = options.doubleClickFly !== false;
    this.requestRenderMode = options.requestRenderMode === true;

    // Smoothness bridge for a render-on-demand host. On-demand rendering idles
    // cheaply but makes clock-driven motion — inertia glide, wheel-zoom ramp,
    // camera flights, tile fade-in — visibly steppy, because a frame is only
    // drawn on a discrete scene change. _wakeRenderLoop() drops the scene to
    // continuous rendering from the first interaction and holds it there until
    // ~this long after all camera motion stops, then hands back to on-demand.
    // No-op for a continuously rendering host.
    this._idleRenderMs = options.idleRenderMs || 2200;
    this._idleRenderTimer = null;
    // True while an animation the camera runs every tick (orbit, replay tour)
    // holds the scene in continuous rendering — see _holdContinuousRender().
    this._renderHeld = false;

    // Canvas render resolution — see initViewer. A single constant multiplier:
    // varying it per-interaction reallocates Cesium's drawing buffer on every
    // change, and that one-frame stall at the start/end of a gesture read as
    // clunkier than just holding a fixed resolution.
    // On 1x displays (devicePixelRatio <= 1), 1.2x forces a fractional 5:6
    // compositor downsample that blurs thin 14px SDF text; hold 1.0 so the
    // canvas stays 1:1 with physical LCD pixels.
    const hiDpi = isHiDpi();
    this._resolutionScale =
      options.resolutionScale > 0 ? options.resolutionScale : hiDpi ? 1.2 : 1.0;
    // The 360° turntable is continuous motion for its whole duration — render it
    // softer while it runs on HiDPI (restored in stopOrbit). On 1x displays
    // keep 1.0 so orbit does not upscale a 0.85x buffer.
    this._orbitResolutionScale =
      options.orbitResolutionScale > 0
        ? options.orbitResolutionScale
        : hiDpi
          ? 0.85
          : 1.0;

    // Retain cached tiles in memory across pan/orbit gestures to prevent thrashing
    // and eliminate satellite tile reload pop-in when rotating the view.
    this.tileCacheSize =
      options.tileCacheSize > 0 ? options.tileCacheSize : 500;

    // Active track data cache
    this.currentAnalyzer = null;
    this.currentDrawPoints = [];
    this.currentPeaks = [];

    // Configuration & styling
    this.activeColoringMetric = options.metric || 'phasic'; // 'phasic' | 'gsr' | 'tonic' | 'arousalIndex' | 'peakDensity'
    // Wall height is driven by this series, independent of the colour metric —
    // so a host showing a non-magnitude metric (road class, EM fog, HDOP) in 2D
    // still gets a meaningful extrusion in 3D. See GlobeTrackWall.render
    // (./track_wall.mjs).
    this.heightMetric = options.heightMetric || 'phasic';
    // When the host owns colour normalisation (2D view is the source of truth),
    // it pushes its legend range in here via renderData({ colorRange }); null
    // means "compute my own min/max over the drawn points".
    this.externalColorRange = null;
    this.extrusionScale = options.extrusionScale || 8.0; // Meters of height per metric unit
    this.baseHeight = 2.0; // Minimum base wall height in meters
    this.wallMaxSegments = options.wallMaxSegments || WALL_MAX_SEGMENTS; // wall thinning budget
    this.showPeaks = true;
    // The flat clamp-to-ground polyline tracing the walk. Off by default — the
    // 3D view is the extruded wall; the ground trace duplicates it and adds
    // z-fighting shimmer over terrain. Opt in with `{ showGroundPath: true }`.
    this.showGroundPath = options.showGroundPath === true;
    // Mirror of the 2D sidebar's Track Width slider (gpsTrackWeight, px) for
    // the ground path, refreshed from the gpsParams the host passes into
    // renderData(). Markers follow the analyzer's Response delay
    // (GSRAnalyzer.placeOf).
    this.trackWidth = options.trackWidth || 5;
    // Panel-header layer toggles that mirror the 2D map's. Hotspots are
    // analyzer.memorableEvents (same set the flat map dots use); cluster blobs
    // are the 2D map's already-computed concave hulls, handed in via
    // renderData({ clusterPolygons }) so the 2D view stays the source of truth.
    this.showHotspots = true;
    this.showLabels = true;
    this.showClusters = true;
    this.currentClusterPolygons = [];

    // Entity / primitive collections
    this.trackEntities = [];
    this.wallPrimitive = null;
    this.peakEntities = [];
    this.hotspotEntities = [];
    this.clusterEntities = [];
    this.scrubEntity = null;
    this.buildingsTileset = null;
    this.buildingPrimitive = null;
    this.cachedOsmJson = null;

    // Batched Primitive Collections for high-performance markers
    this._peakPoints = null;
    this._peakLabels = null;
    this._hotspotLabels = null;

    // Peak interaction — the host registers a callback and this class calls it
    // with the analyzer.peaks index when the user clicks a peak spire, mirroring
    // the 2D map's peak-marker click. See onPeakClick() / _renderPeakSpires().
    this._peakClickCb = null;
    this._mediaClickCb = null;
    // The voice note a tour is playing, or null: the replay's clock follows
    // it and the hotspot tour waits for it. Set by media/globe3d_media.mjs.
    this.tourVoice = null;
    this._tourPauseCallback = null;

    // Scrub-hover interaction — the host registers a callback and this class
    // calls it as (drawPointOrigIdx, {lat, lon}) while the pointer is over the
    // 3D track, or (null) when it leaves. The 3D counterpart of hovering the 2D
    // map path. See onScrubHover() and GlobeCameraControls.
    this._scrubHoverCb = null;

    // Optional callbacks the host sets (globe3d_view.mjs) to hear about a
    // basemap or 3D-buildings change made from inside the globe.
    /** @type {((type: string) => void)|undefined} */
    this.onBasemapChange = undefined;
    /** @type {((show: boolean) => void)|undefined} */
    this.onBuildingsChange = undefined;
    /** @type {Map<string, *>|undefined} Per-render memo (_getMetricSeries). */
    this._metricSeriesCache = undefined;

    this._extrusionRaf = 0;
    this._currentBasemap = null;

    // Collaborators: camera/pointer/keyboard controls and 3D wall renderer.
    this._cameraControls = new GlobeCameraControls(this);
    this._trackWall = new GlobeTrackWall(this);

    // 3D Volumetric RF Expanse settings
    this.showRfVolumetric = false;
    this.rfMode = 'triband'; // 'triband' | '815' | '868' | '915' | 'fog'
    this.rfHeight = 25.0; // Volumetric ceiling in meters
    this.rfOpacity = 0.45;
    this.rfPrimitive = null;

    // Orbit camera animation
    this._isOrbiting = false;
    this._orbitRemoveCallback = null;

    // Follow-cam: true while the camera is locked onto the scrub cursor (a
    // Cesium lookAt transform is active and must be released — see
    // followScrub() / releaseFollowScrub()).
    this._followingScrub = false;
    // Its aim point and range as last set, and the user's own range (see
    // followScrub()).
    this._scrubTarget = null;
    this._scrubRange = null;
    this._scrubUserRange = null;

    // Tour state, shared by the replay tour (globe3d/replay_tour.mjs) and the
    // hotspot tour (globe3d/hotspot_tour.mjs); `_tourMode` says which one is
    // running ('replay' | 'hotspot' | null) — see globe3d/tour.mjs.
    this._isTouring = false;
    this._isPaused = false;
    this._tourMode = null;

    // Replay tour. `_replay` is non-null only while the replay runs — the wall
    // builder and _rebuildLayers key off it.
    this._replay = null;
    this._replaySegs = [];
    this._replayHeadEntity = null;
    this._replayRemoveTick = null;
    this._replayCallback = null;

    // Hotspot tour.
    this._tourStepTimeout = null;
    this._tourStepIndex = 0;
    this._tourWaypoints = [];
    this._hotspotTourCallback = null;
    // Set true only for the duration of a deliberate camera.cancelFlight()
    // call (pause/jump navigation — see hotspot_tour.mjs's _cancelTourFlight),
    // so the interrupted flight's own `cancel` handler doesn't mistake it for
    // an externally-stopped tour.
    this._tourManualInterrupt = false;

    // Shared speed multiplier for automated camera motion — the replay tour's
    // clock speed (replay_tour.mjs), the hotspot tour's flight/dwell timing
    // (hotspot_tour.mjs) and the 360° orbit's rotation rate
    // (navigation.mjs) read this same value, adjusted by the Up/Down arrow
    // shortcuts (globe3d_view.mjs). See setAutoCameraSpeed().
    this._autoCameraSpeed = 1.0;

    this.initViewer();
  }

  /**
   * Create a reliable, key-free tile imagery provider for a basemap id.
   * Falls back to OpenStreetMap for an unknown id. See BASEMAP_PROVIDERS.
   */
  _createImageryProvider(type) {
    return (BASEMAP_PROVIDERS[type] || BASEMAP_PROVIDERS.osm)();
  }

  /**
   * Initialize Cesium Viewer with open satellite imagery (no API key required)
   */
  initViewer() {
    if (typeof Cesium === 'undefined') {
      console.error('Cesium library not loaded.');
      return;
    }

    // Disable Cesium Ion default key check warning
    Cesium.Ion.defaultAccessToken = window.BIOMAP_CONFIG?.cesiumIonToken || '';

    try {
      this.viewer = new Cesium.Viewer(this.containerId, {
        baseLayer: false,
        baseLayerPicker: false,
        geocoder: false,
        homeButton: false,
        infoBox: false,
        selectionIndicator: false,
        timeline: false,
        animation: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        fullscreenButton: false,
        vrButton: false,
        creditContainer: document.createElement('div'), // Hide default credit container to manage cleanly
        scene3DOnly: true,
        shadows: false,
        // Render-on-demand for the embedded panel — idle frames cost ~nothing.
        requestRenderMode: this.requestRenderMode,
        maximumRenderTimeChange: this.requestRenderMode ? Infinity : 0.0,
      });
    } catch (err) {
      // WebGL context creation can fail outright (no GPU, blocklisted driver,
      // too many live contexts). Leave this.viewer null — every method guards
      // on it and the host (globe3d_view.activate) shows a degrade message.
      this.viewer = null;
      GSRNotices.report(err, 'globe3d');
      return;
    }

    // Retina/HiDPI sharpness. Cesium's default (useBrowserRecommendedResolution
    // = true) renders the canvas at CSS-pixel size and lets the browser upscale
    // it, which is soft on a >1x display. false makes it honour
    // window.devicePixelRatio; resolutionScale is a further multiplier on top
    // (1.2 = a touch of supersampling over native — crisper walls/labels at a
    // low fragment cost, snappy in motion). Held constant on purpose: see
    // constructor.
    this.viewer.useBrowserRecommendedResolution = false;
    this.viewer.resolutionScale = this._resolutionScale;

    // Set initial ArcGIS satellite basemap immediately
    this.setBasemap('satellite');

    const scene = this.viewer.scene;
    const globe = scene.globe;

    // Fast, lightweight rendering settings
    globe.enableLighting = false;
    globe.depthTestAgainstTerrain = false;
    scene.fog.enabled = true;
    scene.fog.density = 0.0001;

    // Peak circles / labels / hotspot stars flicker against the extruded wall
    // whenever the camera moves (360° orbit, fly-to, drag) with Cesium's
    // logarithmic depth buffer on: the billboard's eye-space depth is recomputed
    // each frame at reduced precision and its position relative to the wall keeps
    // crossing the resolution threshold, so it winks in and out even though
    // disableDepthTestDistance is Infinity. This is a low-altitude urban view —
    // nothing of interest sits beyond a few km — so the plain depth buffer has
    // ample precision and holds the markers rock-steady in motion.
    scene.logarithmicDepthBuffer = false;

    // Strip the space scenery — this is a top-down data view, none of it is
    // useful and each one costs shader passes and slows the first paint.
    if (scene.skyBox) scene.skyBox.show = false;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = false;
    if (scene.sun) scene.sun.show = false;
    if (scene.moon) scene.moon.show = false;
    scene.backgroundColor = Cesium.Color.fromCssColorString('#0b0c10');
    globe.showGroundAtmosphere = false;
    // Slightly coarser tiles: fewer/faster imagery requests, no visible loss at
    // the altitudes this view uses.
    globe.maximumScreenSpaceError = 2.0;
    // Cache tiles in memory across pan/orbit gestures to prevent network thrashing
    // and eliminate satellite tile reload pop-in when rotating the view.
    globe.tileCacheSize = this.tileCacheSize;
    globe.preloadSiblings = true;

    // Optional Cesium Ion Terrain if token provided
    if (
      Cesium.Ion.defaultAccessToken &&
      typeof Cesium.Terrain !== 'undefined'
    ) {
      try {
        scene.setTerrain(Cesium.Terrain.fromWorldTerrain());
      } catch (err) {
        console.warn('Could not load Cesium World Terrain:', err);
      }
    }

    // Initialize scrub indicator
    this._initScrubEntity();

    // Setup Google Earth style mouse & keyboard flight controls
    this._cameraControls.attach();
  }

  /**
   * Drop the scene to continuous rendering and (re)arm the idle timer that hands
   * it back to render-on-demand once camera motion has settled. No-op unless the
   * host asked for requestRenderMode, and never fights a held render loop (a
   * running orbit or replay tour owns it). See constructor notes.
   */
  _wakeRenderLoop() {
    if (!this.requestRenderMode || this._renderHeld || !this.viewer) return;
    const scene = this.viewer.scene;
    if (scene.requestRenderMode) scene.requestRenderMode = false;
    if (this._idleRenderTimer) clearTimeout(this._idleRenderTimer);
    this._idleRenderTimer = setTimeout(() => {
      this._idleRenderTimer = null;
      if (this.viewer && !this._renderHeld)
        this.viewer.scene.requestRenderMode = true;
    }, this._idleRenderMs);
  }

  /**
   * Hold continuous rendering for an animation the camera runs every tick (the
   * 360° orbit, the replay tour) — render-on-demand makes that visibly steppy.
   * Cancels any pending idle-retire so _wakeRenderLoop's timer can't flip the
   * scene back to on-demand mid-animation. Undo with _releaseContinuousRender().
   */
  _holdContinuousRender() {
    if (this._idleRenderTimer) {
      clearTimeout(this._idleRenderTimer);
      this._idleRenderTimer = null;
    }
    this._renderHeld = true;
    this.viewer.scene.requestRenderMode = false;
  }

  /** Hand the render loop back to the host's own mode. */
  _releaseContinuousRender() {
    this._renderHeld = false;
    if (this.viewer)
      this.viewer.scene.requestRenderMode = this.requestRenderMode;
  }

  /**
   * Tear down the viewer and every listener/primitive this manager created.
   * Safe to call more than once. Required by any host that mounts and unmounts
   * the 3D view repeatedly (e.g. an index.html view tab).
   */
  destroy() {
    this.stopTour();
    this.stopOrbit();
    this.releaseFollowScrub();
    this.clearAll();

    this._cameraControls.destroy();
    this._scrubHoverCb = null;

    if (
      typeof window !== 'undefined' &&
      window.cancelAnimationFrame &&
      this._extrusionRaf
    ) {
      window.cancelAnimationFrame(this._extrusionRaf);
    }
    this._extrusionRaf = 0;

    if (this._idleRenderTimer) {
      clearTimeout(this._idleRenderTimer);
      this._idleRenderTimer = null;
    }
    this._peakClickCb = null;
    this._mediaClickCb = null;
    this.tourVoice = null;
    this._tourPauseCallback = null;

    if (this.viewer && !this.viewer.isDestroyed()) {
      if (this._peakPoints && this.viewer.scene?.primitives) {
        this.viewer.scene.primitives.remove(this._peakPoints);
      }
      if (this._peakLabels && this.viewer.scene?.primitives) {
        this.viewer.scene.primitives.remove(this._peakLabels);
      }
      if (this._hotspotLabels && this.viewer.scene?.primitives) {
        this.viewer.scene.primitives.remove(this._hotspotLabels);
      }
      this.viewer.destroy();
    }
    this._peakPoints = null;
    this._peakLabels = null;
    this._hotspotLabels = null;
    this.viewer = null;
    this.currentAnalyzer = null;
    this.currentDrawPoints = [];
    this.currentPeaks = [];
    if (this._metricSeriesCache) this._metricSeriesCache.clear();
    this._mc = null;
    this._clusterBlobSig = null;
  }

  /** Surface a recoverable problem to the user via GSRNotices, falling back to console. */
  _notifyWarn(message) {
    GSRNotices.warn(message, 'globe3d');
  }

  _enforceCameraPitchBounds() {
    this._cameraControls.enforcePitchBounds();
  }

  /**
   * Reset camera heading to 0° True North
   */
  resetNorth() {
    if (!this.viewer) return;
    this._wakeRenderLoop();
    const camera = this.viewer.camera;
    camera.flyTo({
      destination: camera.position,
      orientation: {
        heading: 0.0,
        pitch: camera.pitch,
        roll: 0.0,
      },
      duration: 0.8,
    });
  }

  /**
   * Switch perspective preset ('3d' | 'top')
   */
  setViewPerspective(mode) {
    if (!this.viewer) return;
    this.stopTour();
    this.stopOrbit?.();
    this.releaseFollowScrub?.();
    this._wakeRenderLoop();
    const camera = this.viewer.camera;
    const pitchDeg = mode === 'top' ? -89.9 : -45.0; // top-down 2D vs isometric 3D

    if (this.currentDrawPoints && this.currentDrawPoints.length > 0) {
      const boundingSphere = this._trackBoundingSphere();
      const pitch = Cesium.Math.toRadians(pitchDeg);
      const heading = camera.heading;
      const range = Math.max(boundingSphere.radius * 2.2, 350.0);

      this.viewer.camera.flyToBoundingSphere(boundingSphere, {
        offset: new Cesium.HeadingPitchRange(heading, pitch, range),
        duration: 0.8,
      });
    } else {
      camera.flyTo({
        destination: camera.position,
        orientation: {
          heading: camera.heading,
          pitch: Cesium.Math.toRadians(pitchDeg),
          roll: 0.0,
        },
        duration: 0.8,
      });
    }
  }
  setBasemap(type) {
    if (!this.viewer) return;
    const layers = this.viewer.imageryLayers;
    // Build the new provider BEFORE dropping the old layer, so a bad tile URL /
    // provider ctor throw leaves the current imagery on screen rather than a
    // blank globe.
    let provider;
    try {
      provider = this._createImageryProvider(type);
    } catch (_err) {
      this._notifyWarn('Could not switch basemap — keeping the current one.');
      return;
    }
    layers.removeAll();
    if (provider) {
      layers.addImageryProvider(provider);
      this._currentBasemap = type;
    }
    this._requestRender();
    if (typeof this.onBasemapChange === 'function') {
      try {
        this.onBasemapChange(type);
      } catch (_e) {
        /* ignore */
      }
    }
  }

  /**
   * Initialize the 3D scrub marker — a black dot with a white ring, matching
   * the 2D map's .scrub-dot (--accent-primary #111111), including its
   * `scrub-pulse` animation: an eased scale 0.8<->1.2 bounce, 1s each way.
   *
   * Cost: the pixelSize CallbackProperty is a handful of float ops, run once
   * per frame ONLY while this entity is showing and the scene is rendering.
   * In-app the scene already renders continuously while the globe is visible
   * (requestRenderMode:false) and deactivate() parks the render loop
   * (useDefaultRenderLoop=false) the moment the 2D map is shown — so this adds
   * no frames and nothing at all when the globe is hidden. Cesium's
   * PointVisualizer skips hidden entities, so it's also free whenever the
   * scrub dot itself is not on screen.
   */
  _initScrubEntity() {
    const basePx = 12;
    const pulse = () => {
      const t = (Date.now() % 2000) / 2000; // 0..1 over 2s
      const tri = t < 0.5 ? t * 2 : (1 - t) * 2; // 0..1..0
      const eased = tri * tri * (3 - 2 * tri); // smoothstep, ~CSS ease
      return basePx * (0.8 + eased * 0.4); // 0.8x..1.2x
    };
    this.scrubEntity = this.viewer.entities.add({
      id: 'biomap-scrub-marker',
      show: false,
      position: Cesium.Cartesian3.ZERO,
      point: {
        // CSS equivalent: `animation: scrub-pulse 1s infinite alternate`.
        pixelSize: new Cesium.CallbackProperty(pulse, false),
        color: Cesium.Color.fromCssColorString('#111111'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  /**
   * Put the 3D scrub dot on top of the wall at lat/lon (NaN hides it).
   * `height` is the wall height there; left out, it is the nearest drawn
   * point's.
   */
  setScrubPosition(lat, lon, height) {
    if (!this.scrubEntity) return;
    if (isNaN(lat) || isNaN(lon)) {
      this.scrubEntity.show = false;
      return;
    }

    let resolvedHeight = height ?? 0;
    if (height == null && this.currentDrawPoints?.length > 0) {
      resolvedHeight = this._getTrackHeightAt(lat, lon);
    }

    const terrainAlt = Math.max(0, this._groundHeightAt(lat, lon));
    const pos = Cesium.Cartesian3.fromDegrees(
      lon,
      lat,
      terrainAlt + Math.max(0, resolvedHeight) + 2.5,
    );
    // Cesium wraps a plain Cartesian3 in a position property; its type
    // declarations only list the property.
    this.scrubEntity.position = /** @type {*} */ (pos);
    this.scrubEntity.show = true;
  }

  /**
   * Nearest drawn track point to (lat, lon), using geodesic metre distance.
   * @protected
   */
  _nearestDrawPoint(lat, lon) {
    const pts = this.currentDrawPoints;
    if (!pts || pts.length === 0) return null;
    const R = 6378137;
    const deg2rad = Math.PI / 180;
    const cosLat = Math.cos(lat * deg2rad);
    let best = null;
    let bestIdx = -1;
    let bestSq = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const dx = (p.lon - lon) * deg2rad * cosLat * R;
      const dy = (p.lat - lat) * deg2rad * R;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestSq) {
        bestSq = dSq;
        best = p;
        bestIdx = i;
      }
    }
    return best ? { point: best, index: bestIdx, distSqM: bestSq } : null;
  }

  /**
   * Resolve extrusion wall height at a given lat/lon based on closest drawn track point.
   */
  _getTrackHeightAt(lat, lon) {
    const hit = this._nearestDrawPoint(lat, lon);
    if (!hit || hit.point.origIdx == null) return this.baseHeight || 2.0;
    return this._getPointHeight(hit.point.origIdx);
  }

  /**
   * Active metric used for 3D wall extrusion height.
   * Falls back to `this.heightMetric` when the colour metric isn't magnitude-based.
   */
  _heightMetric() {
    return HEIGHT_CAPABLE_METRICS.has(this.activeColoringMetric)
      ? this.activeColoringMetric
      : this.heightMetric || 'phasic';
  }

  /**
   * Calculate 3D wall height for a single sample index.
   */
  _getPointHeight(origIdx) {
    if (origIdx == null || !this.currentAnalyzer) return this.baseHeight || 2.0;
    const series = this._getMetricSeries(
      this.currentAnalyzer,
      this._heightMetric(),
    );
    const val = series ? series[origIdx] : 0;
    const extScale = this.extrusionScale || 8.0;
    const baseH = this.baseHeight || 2.0;
    return baseH + Math.max(0, val || 0) * extScale;
  }

  /**
   * Register a callback fired as (peakIndex, {x, y}) when the user clicks a
   * peak spire — the 3D counterpart of a peak-marker click on the 2D map.
   * peakIndex is the index into analyzer.peaks; {x, y} is the click position
   * within the canvas so the host can place its popup. See globe3d_view.mjs.
   */
  onPeakClick(cb) {
    this._peakClickCb = typeof cb === 'function' ? cb : null;
  }

  /**
   * Register a callback fired as (mediaId) when the user clicks a photo or
   * voice-note pin.
   */
  onMediaClick(cb) {
    this._mediaClickCb = typeof cb === 'function' ? cb : null;
  }

  /**
   * Register a callback fired as (drawPointOrigIdx, {lat, lon}) while the
   * pointer is over the 3D track, or (null) when it leaves — the 3D
   * counterpart of hovering the 2D map path. See step 5c of
   * GlobeCameraControls.attach() (./camera_controls.mjs).
   */
  onScrubHover(cb) {
    this._scrubHoverCb = typeof cb === 'function' ? cb : null;
  }

  /**
   * The ground point in the middle of the view (terrain if loaded, else the
   * ellipsoid), or null when the view centre is sky.
   * @private
   */
  _viewCentrePoint() {
    const scene = this.viewer.scene;
    const centre = new Cesium.Cartesian2(
      scene.canvas.clientWidth / 2,
      scene.canvas.clientHeight / 2,
    );
    const ray = this.viewer.camera.getPickRay(centre);
    return (
      (ray && scene.globe.pick(ray, scene)) ||
      this.viewer.camera.pickEllipsoid(centre, scene.globe.ellipsoid) ||
      null
    );
  }

  /**
   * Ellipsoid-pick at a canvas position, then return the nearest drawn track
   * point ({origIdx, lat, lon}) when the pointer is within a camera-height
   * scaled radius of the line, else null.
   */
  _pickTrackPoint(windowPos) {
    if (!this.viewer || !windowPos || this.currentDrawPoints.length === 0)
      return null;
    const scene = this.viewer.scene;
    const cart = this.viewer.camera.pickEllipsoid(
      windowPos,
      scene.globe.ellipsoid,
    );
    if (!cart) return null;
    const carto = Cesium.Cartographic.fromCartesian(cart);
    const lat = Cesium.Math.toDegrees(carto.latitude);
    const lon = Cesium.Math.toDegrees(carto.longitude);

    const hit = this._nearestDrawPoint(lat, lon);
    if (!hit) return null;

    const camH = this.viewer.camera.positionCartographic.height || 1000;
    const thresh = Math.max(15, camH * 0.03);
    if (hit.distSqM > thresh * thresh) return null;
    return {
      origIdx: hit.point.origIdx,
      lat: hit.point.lat,
      lon: hit.point.lon,
    };
  }

  /**
   * Follow-cam: recentre the camera on the scrub cursor, keeping the user's
   * current heading, pitch and distance. Driven from a graph hover (see
   * globe3d_view.mjs _onScrub). No-op while orbiting or during either tour
   * (replay or hotspot), running or paused — those own the camera.
   * lookAt() installs a reference-frame transform that stays until
   * releaseFollowScrub() clears it, so ordinary mouse-drag rotation is paused
   * for as long as the graph is being scrubbed.
   */
  followScrub(lat, lon) {
    if (
      !this.viewer ||
      this._isOrbiting ||
      this._isTouring ||
      this._replay ||
      isNaN(lat) ||
      isNaN(lon)
    )
      return;
    const camera = this.viewer.camera;
    // The wall at the cursor runs from the ground up to the scrub dot, which
    // sits on its top (same heights as setScrubPosition). Aim at the middle
    // of that, so both ends are framed alike.
    const ground = Math.max(0, this._groundHeightAt(lat, lon));
    const top = ground + Math.max(0, this._getTrackHeightAt(lat, lon)) + 2.5;
    const mid = (ground + top) / 2;
    const target = Cesium.Cartesian3.fromDegrees(lon, lat, mid);

    // The user's own distance: adopted when following starts (to what's in
    // the middle of the view — the hovered place may be well off to one
    // side), and again whenever the camera is no longer where this last put
    // it (they zoomed).
    if (!this._followingScrub || this._scrubRange == null) {
      this._scrubUserRange = Cesium.Cartesian3.distance(
        camera.positionWC,
        this._viewCentrePoint() || target,
      );
    } else {
      const dist = Cesium.Cartesian3.distance(
        camera.positionWC,
        this._scrubTarget,
      );
      if (Math.abs(dist - this._scrubRange) > Math.max(1, dist * 0.01)) {
        this._scrubUserRange = dist;
      }
    }
    const range = this._scrubFitRange(
      Math.max(50, this._scrubUserRange),
      camera.pitch,
      (top - ground) / 2,
    );
    camera.lookAt(
      target,
      new Cesium.HeadingPitchRange(camera.heading, camera.pitch, range),
    );
    this._scrubTarget = target;
    this._scrubRange = range;
    this._followingScrub = true;
    this._wakeRenderLoop();
    this._requestRender();
  }

  /**
   * The follow-cam range: `range`, or further out if that's needed to keep
   * a wall running `halfHeight` metres above and below the aim point inside
   * the view's height (with SCRUB_FIT_MARGIN to spare, so the dot isn't
   * clipped either), seen at `pitch` (radians, negative = looking down).
   * @private
   */
  _scrubFitRange(range, pitch, halfHeight) {
    // Only a perspective frustum has fovy.
    const fovy =
      /** @type {{fovy?: number}} */ (this.viewer.camera.frustum)?.fovy || 0.6;
    const limit = (fovy / 2) * SCRUB_FIT_MARGIN;
    const fits = (r) => {
      for (const v of [halfHeight, -halfHeight]) {
        // Angle between the view axis and the wall end, in the vertical plane.
        const off =
          Math.atan2(v + r * Math.sin(pitch), r * Math.cos(pitch)) - pitch;
        if (Math.abs(off) > limit) return false;
      }
      return true;
    };
    let r = range;
    for (let i = 0; i < 60 && !fits(r); i++) r *= 1.1;
    return r;
  }

  /** Release the follow-cam lookAt transform installed by followScrub(). */
  releaseFollowScrub() {
    if (!this.viewer || !this._followingScrub) return;
    this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    this._followingScrub = false;
    this._scrubTarget = null;
    this._scrubRange = null;
    this._requestRender();
  }

  /**
   * Render a BioMapping track in 3D.
   * @param {GSRAnalyzer} analyzer  Analysed track instance.
   * @param {GSRGpsParams} [gpsParams] The open walk's GPS settings
   *                                (track.gpsFilterParams). This class never
   *                                runs the GPS chain — the host supplies
   *                                `opts.drawPoints` — but `trackWeight`
   *                                (ground-path width, px) is read so the 3D
   *                                view tracks the 2D sidebar slider.
   * @param {object} [opts]
   * @param {string}  [opts.colorMetric]  Colour the wall/path by this metric instead of
   *                                      the manager's own activeColoringMetric — the
   *                                      embedded host passes the 2D view's active metric
   *                                      so both surfaces match.
   * @param {{min:number,max:number}} [opts.colorRange]  Host-owned colour normalisation
   *                                      range (the 2D legend's min/max). When given, the
   *                                      wall isn't re-normalised over its own points.
   * @param {Array}   [opts.drawPoints]  Display points from the host (the exact
   *                                     array the 2D map drew). Required — at least
   *                                     2 points, or nothing renders.
   * @param {Array}   [opts.clusterPolygons]  Spatial-cluster hulls the 2D map has
   *                                     already computed — [{ ring:[[lat,lon],…],
   *                                     color, fillOpacity }]. Drawn as ground
   *                                     blobs when the Clusters toggle is on.
   * @param {boolean} [opts.isPreview=false]  Suppress the initial fly-to-track.
   */
  renderData(analyzer, gpsParams, opts = {}) {
    if (!this.viewer) return;
    // analyze() may have refilled the analyzer's series buffers in place since
    // the last render — drop the memo so this rebuild reads fresh values.
    this._invalidateMetricSeriesCache();
    if (!analyzer?.raw || analyzer.raw.length === 0) {
      this.stopTour();
      this.stopOrbit?.();
      this.clearAll();
      this.currentAnalyzer = null;
      this.currentDrawPoints = [];
      this.currentPeaks = [];
      this._requestRender();
      return;
    }

    const {
      drawPoints: providedDrawPoints,
      isPreview = false,
      colorMetric,
      colorRange,
      clusterPolygons,
    } = opts;
    this.currentClusterPolygons = Array.isArray(clusterPolygons)
      ? clusterPolygons
      : [];

    if (colorMetric) this.activeColoringMetric = colorMetric;
    this.externalColorRange =
      colorRange && isFinite(colorRange.min) && isFinite(colorRange.max)
        ? colorRange
        : null;

    // The open walk's line width, the same as on the 2D map.
    if (gpsParams) {
      const tw = +gpsParams.trackWeight;
      if (isFinite(tw) && tw > 0) this.trackWidth = tw;
    }

    this.currentAnalyzer = analyzer;

    const drawPoints = Array.isArray(providedDrawPoints)
      ? providedDrawPoints
      : [];
    this.currentDrawPoints = drawPoints;

    if (drawPoints.length < 2) {
      this.stopTour();
      this.stopOrbit?.();
      this.currentPeaks = [];
      this.clearAll();
      if (
        typeof document?.getElementById !== 'function' ||
        !document.getElementById('mapPanel')?.classList?.contains('collapsed')
      ) {
        this._notifyWarn(
          'Track contains insufficient GPS coordinates to render in 3D.',
        );
      }
      return;
    }

    // Filter peaks by quality threshold
    this.currentPeaks = (analyzer.peaks || []).filter((pk) => !pk.excluded);

    // Clear every layer from any previous track (peaks/RF leaked before) and
    // rebuild from the now-cached track — see _rebuildLayers().
    this._rebuildLayers();

    if (!isPreview) {
      // Defined further down the class chain (globe3d/navigation.mjs).
      /** @type {GSRGlobeManager} */ (
        /** @type {unknown} */ (this)
      ).flyToTrack();
    }
  }

  /**
   * Force one repaint when running in requestRenderMode — raw scene.primitives
   * changes (the arousal wall, RF field, buildings) don't schedule one on their
   * own the way the Entity API does. No-op in continuous-render mode.
   */
  _requestRender() {
    if (this.requestRenderMode && this.viewer?.scene) {
      this.viewer.scene.requestRender();
    }
  }

  _decimateForWall(drawPoints, colorSeries, heightAt, bucketOf, minVal) {
    return this._trackWall.decimate(
      drawPoints,
      colorSeries,
      heightAt,
      bucketOf,
      minVal,
    );
  }

  _render3DWallAndPath(analyzer, drawPoints) {
    this._trackWall.render(analyzer, drawPoints);
  }

  _trackBoundingSphere() {
    const positions = this.currentDrawPoints.map((p) =>
      Cesium.Cartesian3.fromDegrees(p.lon, p.lat),
    );
    return Cesium.BoundingSphere.fromPoints(positions);
  }

  /**
   * Terrain elevation (m) at lat/lon, or 0 when terrain isn't loaded / the tile
   * isn't ready. Mirrors setScrubPosition()'s sampling. @protected
   */
  _groundHeightAt(lat, lon) {
    try {
      const globe = this.viewer?.scene?.globe;
      if (globe && typeof globe.getHeight === 'function') {
        const h = globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
        if (typeof h === 'number' && isFinite(h)) return h;
      }
    } catch (_e) {
      /* terrain not ready */
    }
    return 0;
  }

  /**
   * Retrieve the colouring-metric series from the analyzer as plain floats.
   * Derived metrics (SERIES_FIELD) come from per-sample analyzer arrays; anything
   * else falls back to the raw GSR series.
   *
   * Memoised per render: `_renderPeakSpires` / `_renderHotspots` ask for the
   * height series once per peak, and each miss was a full `.map()` over the
   * whole ~35k-sample track — ~320 ms of a rebuild on a 900-peak walk. The
   * cache is keyed by field and by the source array's identity, and is dropped
   * outright at the top of `renderData` / `_refreshTrack` because `analyze()`
   * refills the analyzer's series buffers in place (same array ref, new values).
   */
  _getMetricSeries(analyzer, metric) {
    const field = SERIES_FIELD[metric];
    const useDerived = !!(
      field &&
      analyzer[field] &&
      analyzer[field].length > 0
    );
    // A known non-body derived metric (e.g. motionEffort on a non-motion track)
    // with an empty series has no data — don't silently paint it as raw GSR.
    const emptyNonBodyDerived =
      !!field && !useDerived && !MapColors.BODY_METRICS.has(metric);
    const src = useDerived ? analyzer[field] : analyzer.raw || null;
    // Raw-field metrics each key their own cache entry: two colour metrics
    // (e.g. greenPct vs distWater) read different raw columns, so a single
    // '__raw__' key would collide within one render.
    const rawField =
      useDerived || emptyNonBodyDerived ? null : rawMetricField(metric);
    // Skin data is drawn along the route by place: each place shows the
    // reading its Response delay later (ResponseDelay.byPlace). Place and
    // inertial data (motionEffort, EM fog, OSM, HDOP) stays where measured.
    const isBody = emptyNonBodyDerived
      ? false
      : MapColors.BODY_METRICS.has(metric) || (!useDerived && !rawField);
    const delay = isBody ? analyzer.responseDelay || 0 : 0;
    const key = emptyNonBodyDerived
      ? `empty:${field}`
      : `${useDerived ? field : `raw:${rawField || 'gsr'}`}|${delay}`;

    this._metricSeriesCache ??= new Map();
    const cache = this._metricSeriesCache;
    const hit = cache.get(key);
    if (hit && hit.src === src) return hit.out;

    const out = resolveMetricSeries(analyzer, metric);
    cache.set(key, { src, out });
    return out;
  }

  /** Drop the per-render metric-series memo (see _getMetricSeries). @private */
  _invalidateMetricSeriesCache() {
    if (this._metricSeriesCache) this._metricSeriesCache.clear();
  }

  /**
   * Run `fn` (a clear + rebuild of the entity layers) inside one
   * EntityCollection event batch, so Cesium's Visualizers process the whole
   * add/remove churn in a single diff instead of once per entity. `fn` only
   * ever `entities.add`s / `entities.remove`s and pushes to our own arrays, so
   * deferring the collection events is safe. suspendEvents is refcounted —
   * the finally guarantees the pairing even if a rebuild throws.
   * @private
   */
  _withEntityBatch(fn) {
    const ents = this.viewer?.entities;
    const batch = ents && typeof ents.suspendEvents === 'function';
    if (batch) ents.suspendEvents();
    try {
      fn();
    } finally {
      if (batch) ents.resumeEvents();
    }
  }

  /**
   * Clear and rebuild every 3D layer (wall + path, peak spires, hotspots,
   * cluster ground-blobs, RF volume) from the cached track, all inside one
   * EntityCollection batch so the Cesium Visualizers diff the add/remove churn
   * once rather than per entity.
   *
   * Shared by renderData() (a fresh track — currentAnalyzer/currentDrawPoints/
   * currentPeaks are assigned just before the call) and _refreshTrack() (a
   * slider-driven refresh from the same cached track). Both had grown a
   * byte-identical copy of this sequence, so a fix to one — the batch, the
   * clear order, _syncClusterBlobs — had to be mirrored into the other by hand.
   * @protected
   */
  _rebuildLayers() {
    // Most layers' clear and render methods are defined further down the
    // class chain (globe3d/osm.mjs, rf.mjs, peaks.mjs, toggles.mjs).
    // biome-ignore lint/complexity/noUselessThisAlias: `this` typed as the whole class chain, for the type checker
    const self = /** @type {GSRGlobeManager} */ (/** @type {unknown} */ (this));
    this._invalidateMetricSeriesCache();
    this._withEntityBatch(() => {
      self.clearTrackEntities();
      self.clearPeakEntities();
      self.clearHotspotEntities();
      self.clearRfEntities();
      this._render3DWallAndPath(this.currentAnalyzer, this.currentDrawPoints);
      if (this.showPeaks || this.showLabels) {
        self._renderPeakSpires(this.currentAnalyzer, this.currentPeaks);
      }
      if (this.showHotspots) self._renderHotspots(this.currentAnalyzer);
      // Ground blobs only when the hulls / Clusters toggle actually changed — a
      // GSR/GPS/extrusion/metric slider push never touches them, and
      // clamp-to-ground primitives blink on remove+add (see _syncClusterBlobs).
      self._syncClusterBlobs();
      // Replay tour: hide the wall segments / markers the clock hasn't reached.
      if (this._replay) this._applyReplayReveal();
      // RF volume: its raw Primitive is lost on context restore and stale after
      // a slider-driven metric/extrusion change, so re-upload it here.
      if (this.showRfVolumetric)
        self.render3DRfExpanse(this.currentAnalyzer, this.currentDrawPoints);

      // OSM buildings: clearAll() (a track being removed, or a context loss)
      // drops the extruded primitive but leaves show3DBuildings set. Re-assert
      // it here, but ONLY when it is genuinely gone — present buildings are
      // left alone so a slider drag doesn't blink them.
      if (
        self.show3DBuildings &&
        this.cachedOsmJson &&
        !this.buildingPrimitive &&
        !this.buildingsTileset?.show &&
        !self._buildingsFetching
      ) {
        self.renderOsm3DBuildings(
          this.cachedOsmJson,
          self.buildingStyle || 'monochrome',
        );
      }
    });
    this._raiseMarkerCollections();
    this._requestRender();
  }

  /**
   * Keep the batched peak/hotspot marker collections at the top of the scene's
   * primitive list. They are added once (lazily, on the first render) and then
   * persist, but the arousal wall primitive is removed and re-added on every
   * rebuild, so after the first rebuild the wall sits ABOVE them in primitive
   * order. The wall is translucent (85% alpha), and for near-equal depths that
   * primitive order is what decides overdraw — leaving the markers underneath
   * lets the wall wash over them from some camera angles. @private
   */
  _raiseMarkerCollections() {
    const prims = this.viewer?.scene?.primitives;
    if (!prims || typeof prims.raiseToTop !== 'function') return;
    if (this._peakPoints) prims.raiseToTop(this._peakPoints);
    if (this._peakLabels) prims.raiseToTop(this._peakLabels);
    if (this._hotspotLabels) prims.raiseToTop(this._hotspotLabels);
  }

  /** Re-draw the wall + the peak/hotspot/cluster/RF layers from the cached track. */
  _refreshTrack() {
    // May run a frame late now (setExtrusionScale coalesces via rAF), so guard
    // the viewer explicitly in case a destroy()/context-loss landed in between.
    if (
      !this.viewer ||
      !this.currentAnalyzer ||
      this.currentDrawPoints.length < 2
    )
      return;
    this._rebuildLayers();
  }

  /** Set active colouring metric and refresh. */
  setColoringMetric(metric) {
    this.activeColoringMetric = metric;
    this._refreshTrack();
  }

  /**
   * Adjust extruded wall-height scale and refresh. The scale changes on every
   * `input` event of a slider drag — faster than a wall rebuild — so the
   * rebuild is coalesced to at most one per animation frame with the latest
   * value. The number in the UI still updates live (the host owns that label).
   */
  setExtrusionScale(scale) {
    this.extrusionScale = scale;
    if (this._extrusionRaf) return;
    const raf =
      typeof window !== 'undefined' && window.requestAnimationFrame
        ? window.requestAnimationFrame.bind(window)
        : (fn) => setTimeout(fn, 16);
    this._extrusionRaf = raf(() => {
      this._extrusionRaf = 0;
      this._refreshTrack();
    });
  }

  /**
   * Nudge the shared auto-camera speed multiplier — the replay tour's clock
   * speed (replay_tour.mjs's _replayTick), the hotspot tour's flight/dwell timing
   * (hotspot_tour.mjs's _executeTourStep) and the 360° orbit's rotation rate
   * (navigation.mjs's orbitStep) all read `this._autoCameraSpeed`, so one dial
   * covers whichever is running. The replay and orbit re-read it every tick;
   * the hotspot tour picks it up from its next hop (Cesium can't retarget an
   * in-flight camera.flyTo's duration).
   * `factor` multiplies the current speed (e.g. 1.25 to speed up, 1/1.25 to
   * slow down); the result is clamped to [0.25x, 4x] and rounded to 2dp to
   * avoid float drift across repeated presses.
   */
  setAutoCameraSpeed(factor) {
    const next = (this._autoCameraSpeed || 1.0) * factor;
    this._autoCameraSpeed =
      Math.round(Math.min(4.0, Math.max(0.25, next)) * 100) / 100;
    return this._autoCameraSpeed;
  }
}
