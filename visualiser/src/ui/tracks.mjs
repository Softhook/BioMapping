/**
 * Track Library Management — the track object, switching and deleting
 * tracks, and each track's saved slider settings. File loading lives in
 * track_loading.mjs and the sidebar list in track_list.mjs; both are spread
 * into GSRTrackManager below.
 */

import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { cleanupTrackMedia } from '../media/track_media.mjs';
import { windowResized } from '../render/sketch.mjs';
import { GSRAnalyzer } from '../signal/analyzer.mjs';
import { CvxedaCache } from '../signal/cvxeda_cache.mjs';
import { GSRStorage, writeGsrSlidersToDom } from './storage.mjs';
import { TrackList } from './track_list.mjs';
import { TrackLoading } from './track_loading.mjs';
import { GSRTrackQualityPopup } from './track_quality_popup.mjs';

export const GSRTrackManager = {
  ...TrackLoading,
  ...TrackList,

  /**
   * Buttons that only make sense once at least one track is loaded — kept in
   * one place so renderTrackList()'s empty-state branch and
   * switchActiveTrack() can't drift apart when a button gets added/removed.
   */
  EXPORT_BUTTON_IDS: [
    'exportCsvBtn',
    'exportImageBtn',
    'exportMapBtn',
    'exportSvgBtn',
    'exportCzmlBtn',
    'exportKmlBtn',
    'exportProjectBtn',
  ],

  /**
   * Get all enabled tracks — delegates to GSRCollectiveManager.
   */
  getActiveTracks() {
    return AppState.collectiveManager.getActiveTracks();
  },

  createTrackObject(trackId, trackName, trackColor, analyzer) {
    const filterParams =
      analyzer.importedFilterParams ||
      JSON.parse(JSON.stringify(GSR_CONST.GSR_DEFAULT));
    const gpsFilterParams =
      analyzer.importedGpsFilterParams ||
      JSON.parse(JSON.stringify(GSR_CONST.GPS_DEFAULT));
    // Every walk is shown at the project's one Response delay.
    analyzer.setResponseDelay(AppState.responseDelay);

    return {
      id: trackId,
      name: trackName,
      color: trackColor,
      enabled: true,
      analyzer: analyzer,
      filterParams: filterParams,
      gpsFilterParams: gpsFilterParams,
      // The track's single Leaflet rendering handle — an
      // L.layerGroup() owning this track's path/peak/hotspot layers. Lazily
      // created by GSRMapManager._getTrackLayerGroup() on first render; null
      // when the track owns nothing on the map. Removing the track = removing
      // this group from the map.
      layerGroup: null,
      // The full registry of this track's render layers
      // (visible + hidden) so visibility toggles can restore hidden ones. The
      // layerGroup only holds the currently-visible layers. Populated by
      // GSRMapManager._registerTrackLayer().
      _ownedLayers: [],
      // Optional FileSystemFileHandle from the File System Access API (when
      // loaded via showOpenFilePicker or drag-and-drop in Chromium). Passed as
      // `startIn` to showSaveFilePicker or written directly on Overwrite.
      sourceFileHandle: null,
      // True for built-in demo / zip-imported tracks that have no standalone
      // CSV file on disk to overwrite.
      isMemoryOnly: false,
      // Photos and voice notes taken on this walk (media/track_media.mjs):
      // the items, the seconds that they are all moved by, whether they are
      // hidden, and whether any of that is not in a saved project yet.
      mediaItems: [],
      mediaOffsetSec: 0,
      mediaHidden: false,
      hasUnsavedMedia: false,
    };
  },

  /**
   * Collective view's track-list click: fit the map to that walk without
   * selecting it or touching any settings.
   */
  zoomToTrack(trackId) {
    const track = AppState.collectiveManager.getTrack(trackId);
    const mm = AppState.mapManager;
    if (!track || typeof mm?.zoomToTrack !== 'function') return;
    if (!mm.zoomToTrack(track)) {
      GSRNotices.warn(`"${track.name}" has no GPS path to zoom to.`, 'zoom');
    }
  },

  _setExportButtonsDisabled(disabled) {
    for (const id of GSRTrackManager.EXPORT_BUTTON_IDS) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (disabled) el.setAttribute('disabled', 'true');
      else el.removeAttribute('disabled');
    }
  },

  switchActiveTrack(trackId) {
    GSRTrackQualityPopup.hide();
    AppState.activeTrackId = trackId;
    const track = AppState.collectiveManager.getTrack(trackId);
    if (!track) return;

    AppState.analyzer = track.analyzer;
    AppState.totalDuration =
      AppState.analyzer.raw.length > 0 &&
      AppState.analyzer.raw[AppState.analyzer.raw.length - 1] &&
      AppState.analyzer.raw[0]
        ? AppState.analyzer.raw[AppState.analyzer.raw.length - 1].time -
          AppState.analyzer.raw[0].time
        : 0;

    GSRTrackManager.loadActiveTrackParams(track);
    GSRTrackManager.loadActiveGpsParams(track);
    Controllers.events.initializeLabels();
    GSRTrackManager.syncMapPanelForSpatialData(track);
    Controllers.ui.resetView({ draw: false }); // runAnalysis() draws it
    Controllers.ui.runAnalysis();
    Controllers.ui.refreshOsmControls();

    GSRTrackManager._setExportButtonsDisabled(false);

    const placeholder = document.getElementById('canvasPlaceholder');
    if (placeholder) placeholder.style.display = 'none';

    GSRTrackManager.renderTrackList();
    Controllers.mediaUi?.sync();
    // No loop() here — the canvas renders on demand: runAnalysis() above
    // draws it, and windowResized() draws again only if the graph's box
    // changed size (the first walk replaces the placeholder). Looping would
    // repaint the whole graph ~60 times a second for nothing.
    requestAnimationFrame(() => windowResized());
  },

  /**
   * Wipe the entire track library back to a fresh-session state — every track,
   * the active-track pointer, and the map's rendered layers. Used by
   * GSRCollectiveProject.importProject() to clear the deck before restoring
   * tracks from a project zip; unlike deleteTrack() in a loop, this skips the
   * per-track teardown work (switching active track, re-analysing, etc.)
   * since the caller is about to rebuild everything from scratch anyway.
   */
  clearAllTracks() {
    GSRTrackQualityPopup.hide();
    Controllers.ui?.cancelCollectiveMapUpdate?.();
    Controllers.ui?.cancelPeaksTableSoon?.();
    for (const t of AppState.collectiveManager.tracks) {
      cleanupTrackMedia(t);
    }
    AppState.collectiveManager.tracks = [];
    AppState.activeTrackId = null;
    AppState.analyzer = new GSRAnalyzer();
    AppState.trackColorIndex = 0; // restart the colour palette, matching a fresh page load
    // The cvxEDA answers belong to walks that are going away.
    CvxedaCache.clear();
    // A project without saved Places settings must not inherit the last one's.
    GSRStorage.resetCollectivePlaces();

    if (AppState.mapManager) {
      AppState.mapManager.clearAll();
    }
    // The OSM overlay outlives clearAll(): switch it off and clear it too.
    if (Controllers.ui?.syncOsmOverlay) {
      Controllers.ui._osmOverlayOn = false;
      Controllers.ui.syncOsmOverlay();
    }
    Controllers.mediaUi?.sync();
  },

  deleteTrack(trackId) {
    GSRTrackQualityPopup.hide();
    const track = AppState.collectiveManager.getTrack(trackId);
    if (!track) return;

    const performDelete = () => {
      // Take the walk's layer group off the map, and out of the map manager's
      // rendered set, before removing the walk from the manager, so the
      // switch-active-track / clearAll paths below never leave it behind.
      if (AppState.mapManager?.map && track.layerGroup) {
        if (AppState.mapManager.map.hasLayer(track.layerGroup)) {
          AppState.mapManager.map.removeLayer(track.layerGroup);
        }
        track.layerGroup = null;
        AppState.mapManager._forgetTrackGroup(trackId);
      }

      cleanupTrackMedia(track);
      AppState.collectiveManager.removeTrack(trackId);

      if (AppState.activeTrackId === trackId) {
        if (AppState.collectiveManager.tracks.length > 0) {
          GSRTrackManager.switchActiveTrack(
            AppState.collectiveManager.tracks[0].id,
          );
        } else {
          AppState.activeTrackId = null;
          AppState.analyzer = new GSRAnalyzer();
        }
      }

      // Notify interested modules instead of calling them directly by name.
      // GSRTrackManager (renderTrackList), GSRMapManager (clearAll when the
      // library goes empty), and GSRUI (updateCollectiveMap in collective
      // view) each subscribe to 'trackRemoved' independently — see the
      // AppState.on(...) registrations in sketch.mjs's setup().
      AppState.emit('trackRemoved', trackId);
      GSRTrackManager.syncMapPanelForSpatialData();
      Controllers.ui?.refreshOsmControls?.();
      Controllers.ui?.updateEnvironmentalDashboard?.();
    };

    if (track.hasUnsavedMedia) {
      Controllers.ui.showUnsavedMediaModal(track, performDelete);
    } else if (track.hasUnsavedLabels) {
      Controllers.ui.showUnsavedLabelsModal(track.name, trackId, performDelete);
    } else {
      performDelete();
    }
  },

  /**
   * Show a walk's GSR settings on the sliders. Keys the walk's settings lack
   * show the shipped defaults, so no slider keeps the last walk's value.
   */
  loadActiveTrackParams(track) {
    if (!track?.filterParams) return;
    writeGsrSlidersToDom(track.filterParams, AppState.sliders, {
      withDefaults: true,
    });
  },

  /**
   * The open walk takes the GSR sliders' values. Called only when the person
   * changes a GSR control; everything else reads track.filterParams.
   */
  saveActiveTrackParams() {
    const track = AppState.activeTrack;
    if (track) track.filterParams = GSRStorage.readGsrSliderValues();
  },

  /**
   * The open walk takes the GPS and Places sliders' values. Called only when
   * the person moves one of them. Single view only: Collective view's Places
   * settings are its own (GSRStorage.saveCollectivePlaces).
   */
  saveActiveGpsParams() {
    if (AppState.viewMode !== 'single') return;
    const track = AppState.activeTrack;
    if (track) track.gpsFilterParams = GSRStorage.readGpsSliderValues();
  },

  loadActiveGpsParams(track) {
    if (!track?.gpsFilterParams) return;
    // Slider-key mapping lives once in GSRStorage.writeGpsSliderValues (its
    // mirror of saveActiveGpsParams' readGpsSliderValues). Outside Single view
    // the Places sliders are not the walk's (Collective view shows its own
    // settings there); in Single view a walk saved before it had Places
    // settings gets the defaults rather than the previous slider value.
    if (AppState.viewMode !== 'single') {
      GSRStorage.writeGpsSliderValues(track.gpsFilterParams, {
        skipKeys: GSRStorage.PLACE_KEYS,
      });
      return;
    }
    const AP = GSR_CONST.AROUSAL_PLACES;
    GSRStorage.writeGpsSliderValues({
      placeMergeDistance: AP.mergeM,
      maxArousalPlaces: AP.maxPlaces,
      ...track.gpsFilterParams,
    });
  },

  /**
   * Sync map window collapse state based on active track's spatial data.
   * Delegates to GSRUI.syncMapPanelForSpatialData if available.
   *
   * @param {object} [track]
   */
  syncMapPanelForSpatialData(track) {
    Controllers.ui?.syncMapPanelForSpatialData?.(track);
  },
};

Controllers.trackManager = GSRTrackManager;
