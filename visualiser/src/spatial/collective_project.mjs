/**
 * Collective Map Project Export/Import.
 *
 * Bundles every loaded track into a single re-importable .zip so a
 * multi-track collective-map session can be closed and resumed later —
 * "Save Project" / "Open Project" for the collective view.
 *
 * Deliberately reuses the existing single-track "processed CSV" round-trip
 * (GSRAnalyzer.exportToCSV() / parseCSV()) rather than inventing a new data
 * format: each track's CSV already embeds its own filter params, GPS filter
 * params, peak labels, and peak exclusions as comment-header metadata, and
 * parseCSV() already knows how to read all of that back out losslessly (see
 * analyzer.mjs). This module only adds what that per-track format can't carry:
 * a manifest.json listing which CSV belongs to which track (name/color/
 * enabled/order) plus the project-wide view state (Response delay, cluster
 * and contour sliders, map layer toggles) that isn't part of any one track.
 *
 * Zip format:
 *   manifest.json          — see _buildManifest()
 *   01_<track-name>.csv    — one processed CSV per track, in export order
 *   02_<track-name>.csv
 *   ...
 */
import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRFileSaver } from '../core/file_saver.mjs';
import { GSRNotices } from '../core/notices.mjs';
import {
  restoreTrackMediaFromZip,
  serializeTrackMediaForZip,
} from '../media/track_media.mjs';
import { GSRAnalyzer } from '../signal/analyzer.mjs';
import { GSRStorage } from '../ui/storage.mjs';
import { buildShareableHtml } from './share_html.mjs';

export const GSRCollectiveProject = {
  MANIFEST_VERSION: 2,

  // Map toggle buttons whose on/off state is collective-view-only chrome —
  // captured/restored verbatim so a re-imported project looks the same as
  // when it was saved. The buttons themselves are wired up in
  // events_map_panel.mjs.
  VIEW_TOGGLE_BUTTONS: {
    btnToggleMapPeaks: 'togglePeaks',
    btnToggleMapHotspots: 'toggleHotspots',
    btnToggleMapLabels: 'toggleLabels',
    btnToggleMapClusters: 'toggleClusters',
    btnToggleMapIsolines: 'toggleIsolines',
    btnToggleMapSurface: 'toggleSurface',
    btnToggleMapTracks: 'toggleTracks',
  },

  // Collective view's own Arousal Places settings (AppState.collectivePlaces),
  // saved under manifest.settings.sliders. Each walk keeps its own separate
  // Places settings in its gpsFilterParams (its own CSV).
  COLLECTIVE_SLIDER_KEYS: GSRStorage.PLACE_KEYS,
  CONTOUR_KEYS: GSRStorage.CONTOUR_KEYS,

  /** Same sanitization as GSRUI._exportFilenameBase(), applied per-track instead of to the active track only. */
  _sanitizeName(name) {
    return (name || 'track')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9._-]/g, '_');
  },

  _pickValues(controls, keys) {
    const out = {};
    if (!controls) return out;
    keys.forEach((key) => {
      const el = controls[key];
      if (!el) return;
      if (el.tagName === 'BUTTON') {
        out[key] = el.classList.contains('active');
      } else {
        out[key] = el.type === 'checkbox' ? el.checked : el.value;
      }
    });
    return out;
  },

  _applyValues(controls, values) {
    if (!controls || !values) return;
    Object.entries(values).forEach(([key, val]) => {
      const el = controls[key];
      if (!el || val === undefined) return;
      if (el.tagName === 'BUTTON') {
        el.classList.toggle('active', !!val);
      } else if (el.type === 'checkbox') {
        el.checked = !!val;
      } else {
        el.value = val;
      }
    });
  },

  /**
   * The saved slider values that are still collective settings
   * (COLLECTIVE_SLIDER_KEYS); anything else a project saved there is
   * ignored.
   */
  _collectiveSliderValues(saved) {
    const out = {};
    for (const key of this.COLLECTIVE_SLIDER_KEYS) {
      if (saved && key in saved) out[key] = saved[key];
    }
    return out;
  },

  /**
   * The view a project opens in. Street view stays in Street view (the
   * project's streets replace the last ones), and a project saved in Street
   * view opens in it; otherwise several walks open in Collective view, and
   * one walk in the view it was saved in.
   * @param {string} current - the view on screen now
   * @param {{viewMode?: string, tracks?: object[]}} manifest
   * @returns {'single'|'collective'|'street'}
   */
  openingView(current, manifest) {
    if (current === 'street' || manifest.viewMode === 'street') return 'street';
    if (manifest.tracks?.length > 1 || manifest.viewMode === 'collective')
      return 'collective';
    return 'single';
  },

  _buildManifest(manifestTracks) {
    const activeIndex = AppState.collectiveManager.tracks.findIndex(
      (t) => t.id === AppState.activeTrackId,
    );

    const viewToggles = {};
    Object.keys(this.VIEW_TOGGLE_BUTTONS).forEach((id) => {
      const el = document.getElementById(id);
      if (el) viewToggles[id] = el.classList.contains('active');
    });

    return {
      version: this.MANIFEST_VERSION,
      exportedAt: new Date().toISOString(),
      viewMode: AppState.viewMode,
      activeTrackIndex: activeIndex,
      tracks: manifestTracks,
      settings: {
        // Collective view's own Places settings, not the sliders (which show
        // the open walk's in Single view).
        sliders: this._collectiveSliderValues(AppState.collectivePlaces),
        contour: this._pickValues(AppState.contourControls, this.CONTOUR_KEYS),
        // The project's one Response delay (s).
        responseDelay: AppState.responseDelay,
      },
      viewToggles,
      // Street view's streets: { streets: [{ name, mode, points: [[lat, lon]] }], activeIndex }
      streets: Controllers.street?.exportStreets() ?? null,
    };
  },

  /**
   * Build the project JSZip archive and manifest for the given tracks.
   * Shared by exportProject() (.zip) and exportShareableHtml() (.html).
   */
  async _buildProjectZip(tracks) {
    const zip = new JSZip();
    const manifestTracks = [];

    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      // Defensive: a track that's disabled or was never switched to may
      // never have had analyze() run on it, in which case
      // filtered/tonic/phasic are still empty and exportToCSV() would
      // silently return "". Backfill using its own saved params so every
      // track round-trips regardless of which one happens to be active.
      if (!track.analyzer.filtered || track.analyzer.filtered.length === 0) {
        try {
          track.analyzer.analyze(track.filterParams);
        } catch (e) {
          console.warn(
            `Could not analyze track "${track.name}" for export:`,
            e,
          );
        }
      }

      const csvText =
        track.analyzer.exportToCSV(track.filterParams, track.gpsFilterParams) ||
        '';
      const slug = `${String(i + 1).padStart(2, '0')}_${this._sanitizeName(track.name)}`;
      const filename = `${slug}.csv`;
      zip.file(filename, csvText, {
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });

      const mediaMeta = await serializeTrackMediaForZip(track, slug, zip);
      const entry = {
        id: track.id,
        name: track.name,
        color: track.color,
        enabled: track.enabled,
        file: filename,
      };
      if (mediaMeta) Object.assign(entry, mediaMeta);
      manifestTracks.push(entry);
    }

    const manifest = this._buildManifest(manifestTracks);
    zip.file('manifest.json', JSON.stringify(manifest, null, 2), {
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    return { zip, manifest };
  },

  /**
   * Build display title, subtitle, and media flags for a shareable HTML
   * launcher.
   */
  _shareMetadata(tracks) {
    const first = tracks[0];
    const cleanName = (first?.name || 'Bio Mapping Walk')
      .replace(/\.csv$/i, '')
      .replace(/_/g, ' ')
      .trim();
    const title =
      tracks.length === 1
        ? cleanName || 'Bio Mapping Walk'
        : `Bio Mapping Project (${tracks.length} walks)`;

    let photoCount = 0;
    let audioCount = 0;
    for (const t of tracks) {
      for (const item of t.mediaItems || []) {
        if (item.type === 'audio') audioCount++;
        else if (item.type === 'photo') photoCount++;
      }
    }
    const parts = [];
    if (tracks.length > 1) parts.push(`${tracks.length} walks`);
    if (photoCount > 0)
      parts.push(`${photoCount} photo${photoCount === 1 ? '' : 's'}`);
    if (audioCount > 0)
      parts.push(`${audioCount} voice note${audioCount === 1 ? '' : 's'}`);

    return {
      title,
      subtitle: parts.join(' · '),
      trackCount: tracks.length,
      hasMedia: photoCount + audioCount > 0,
      hasAudio: audioCount > 0,
    };
  },

  async exportProject() {
    if (typeof JSZip === 'undefined') {
      GSRNotices.report(
        'Zip support failed to load (check your internet connection) — cannot export a project bundle right now.',
      );
      return;
    }

    const tracks = AppState.collectiveManager.tracks;
    if (tracks.length === 0) {
      GSRNotices.warn('No tracks loaded to export.');
      return;
    }

    const btn = document.getElementById('exportProjectBtn');
    const mediaBtn = document.getElementById('btnSaveMediaProject');
    const originalHtml = btn ? btn.innerHTML : null;
    const originalMediaHtml = mediaBtn ? mediaBtn.innerHTML : null;
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Zipping...';
      btn.setAttribute('disabled', 'true');
    }
    if (mediaBtn) {
      mediaBtn.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> Zipping...';
      mediaBtn.setAttribute('disabled', 'true');
    }

    const hasAnyMedia = tracks.some((t) => t.mediaItems?.length > 0);
    const releaseBusy = hasAnyMedia
      ? BusyOverlay.begin('Packaging walk & media…')
      : null;

    try {
      const { zip } = await this._buildProjectZip(tracks);
      const blob = await zip.generateAsync({ type: 'blob' });
      const stamp = new Date().toISOString().slice(0, 10);
      const suggestedName = `biomapping_project_${stamp}.zip`;
      const saved = await GSRFileSaver.saveFile(blob, suggestedName);
      if (saved !== false) {
        AppState.collectiveManager.tracks.forEach((t) => {
          t.hasUnsavedLabels = false;
        });
      }
    } catch (err) {
      console.error('Project export failed:', err);
      GSRNotices.report(`Error exporting project: ${err.message}`);
    } finally {
      releaseBusy?.();
      if (btn) {
        btn.innerHTML = originalHtml;
        btn.removeAttribute('disabled');
      }
      if (mediaBtn) {
        mediaBtn.innerHTML = originalMediaHtml;
        mediaBtn.removeAttribute('disabled');
      }
    }
  },

  /**
   * Export the loaded project as a standalone self-opening .html file.
   * Double-clicking or dragging the file into any browser opens the live
   * BioMapping visualiser, loads the embedded project, and presents a clean
   * title card to launch the 3D Replay Tour.
   */
  async exportShareableHtml() {
    if (typeof JSZip === 'undefined') {
      GSRNotices.report(
        'Zip support failed to load (check your internet connection) — cannot build a shareable HTML file right now.',
      );
      return;
    }

    const tracks = AppState.collectiveManager.tracks;
    if (tracks.length === 0) {
      GSRNotices.warn('No tracks loaded to share.');
      return;
    }

    const btn = document.getElementById('exportShareHtmlBtn');
    const mediaBtn = document.getElementById('btnShareHtmlProject');
    const originalHtml = btn ? btn.innerHTML : null;
    const originalMediaHtml = mediaBtn ? mediaBtn.innerHTML : null;
    if (btn) {
      btn.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> Packaging...';
      btn.setAttribute('disabled', 'true');
    }
    if (mediaBtn) {
      mediaBtn.innerHTML =
        '<i class="fa-solid fa-spinner fa-spin"></i> Packaging...';
      mediaBtn.setAttribute('disabled', 'true');
    }

    const releaseBusy = BusyOverlay.begin('Building shareable HTML…');

    try {
      const { zip } = await this._buildProjectZip(tracks);
      const zipBase64 = await zip.generateAsync({ type: 'base64' });
      const stamp = new Date().toISOString().slice(0, 10);
      const baseSlug =
        tracks.length === 1
          ? this._sanitizeName(tracks[0].name)
          : `biomapping_project_${stamp}`;
      const zipFilename = `${baseSlug}.zip`;
      const htmlFilename = `${baseSlug}_biomapping.html`;
      const meta = this._shareMetadata(tracks);
      const html = buildShareableHtml({
        zipBase64,
        filename: zipFilename,
        title: meta.title,
        subtitle: meta.subtitle,
        trackCount: meta.trackCount,
        hasMedia: meta.hasMedia,
        hasAudio: meta.hasAudio,
        autoTour: tracks.length === 1 ? 'replay' : null,
      });

      // Labels stay marked unsaved: a share file can't be loaded back into
      // the visualiser, so it doesn't count as saving them.
      await GSRFileSaver.saveFile(html, htmlFilename);
    } catch (err) {
      console.error('Shareable HTML export failed:', err);
      GSRNotices.report(`Error building shareable HTML: ${err.message}`);
    } finally {
      releaseBusy?.();
      if (btn) {
        btn.innerHTML = originalHtml;
        btn.removeAttribute('disabled');
      }
      if (mediaBtn) {
        mediaBtn.innerHTML = originalMediaHtml;
        mediaBtn.removeAttribute('disabled');
      }
    }
  },

  async importProject(file, options = {}) {
    if (typeof JSZip === 'undefined') {
      GSRNotices.report(
        'Zip support failed to load (check your internet connection) — cannot import a project bundle right now.',
      );
      return false;
    }
    if (!file) return false;

    if (!options.skipConfirm && AppState.collectiveManager.tracks.length > 0) {
      // Ask via the shared notices layer (decision dialog).
      const choice = await GSRNotices.dialog({
        title: 'Replace Loaded Tracks',
        message:
          'Importing this project will replace all currently loaded tracks. Continue?',
        buttons: [{ label: 'Import', value: 'import', style: 'primary' }],
        dismissLabel: 'Cancel',
        tone: 'warn',
      });
      if (choice !== 'import') return false;
    }

    // Tracks whether clearAllTracks() has already run — once true, the catch
    // block below must refresh the track-list UI no matter how import fails,
    // since AppState no longer matches whatever the DOM was last showing.
    let clearedExisting = false;

    const releaseBusy = BusyOverlay.begin('Importing project…');
    try {
      const canPaint =
        typeof window !== 'undefined' &&
        typeof window.HTMLCanvasElement === 'function';
      if (canPaint) await BusyOverlay.nextPaint();
      const zip = await JSZip.loadAsync(file);
      const manifestEntry = zip.file('manifest.json');
      if (!manifestEntry)
        throw new Error('Not a valid project file — manifest.json is missing.');

      const manifest = JSON.parse(await manifestEntry.async('string'));
      if (
        !manifest.tracks ||
        !Array.isArray(manifest.tracks) ||
        manifest.tracks.length === 0
      ) {
        throw new Error('Not a valid project file — manifest has no tracks.');
      }

      // Once we get past manifest validation we're committed to replacing the
      // session — clearedExisting flags that for the catch block below, so a
      // failure partway through still leaves the UI reflecting reality
      // (whatever tracks did load, or a clean empty state) instead of the
      // stale pre-import track list.
      Controllers.trackManager.clearAllTracks();
      clearedExisting = true;

      // The project's Response delay, before any walk is analysed (a project
      // saved without one opens at the default).
      AppState.setResponseDelay(manifest.settings?.responseDelay);
      GSRStorage.showResponseDelay();

      let newActiveId = null;
      const failedTracks = [];
      let deadline =
        (typeof performance !== 'undefined' ? performance.now() : 0) + 32;
      for (let i = 0; i < manifest.tracks.length; i++) {
        if (manifest.tracks.length > 1) {
          BusyOverlay.setLabel(
            `Importing walk ${i + 1} of ${manifest.tracks.length}…`,
          );
        }
        if (
          i > 0 &&
          canPaint &&
          typeof performance !== 'undefined' &&
          performance.now() >= deadline
        ) {
          await BusyOverlay.yieldToBrowser();
          deadline = performance.now() + 32;
        }
        const entry = manifest.tracks[i];
        try {
          const csvEntry = entry.file ? zip.file(entry.file) : null;
          if (!csvEntry) throw new Error(`missing CSV "${entry.file}" in zip`);
          const csvText = await csvEntry.async('string');

          const analyzer = new GSRAnalyzer();
          analyzer.parseCSV(csvText); // restores filterParams/gpsFilterParams/labels/exclusions from the CSV's own embedded headers

          const trackId = `track_${Date.now()}_${Math.floor(Math.random() * 1000)}_${i}`;
          const newTrack = Controllers.trackManager.createTrackObject(
            trackId,
            entry.name || entry.file,
            entry.color || AppState.getNextTrackColor(),
            analyzer,
          );
          newTrack.enabled = entry.enabled !== false;
          newTrack.isMemoryOnly = true;
          analyzer.analyze(newTrack.filterParams); // repopulate filtered/tonic/phasic/peaks so the track is ready to render immediately
          if (Array.isArray(entry.media) && entry.media.length > 0) {
            await restoreTrackMediaFromZip(newTrack, entry, zip);
          }
          AppState.collectiveManager.addTrack(newTrack);
          if (i === manifest.activeTrackIndex) newActiveId = trackId;
        } catch (trackErr) {
          // One bad track (corrupt CSV, missing file) shouldn't sink the
          // whole batch — skip it and keep going, same policy
          // loadFilesSequentially() already uses for ordinary CSV drops.
          console.warn(
            `Skipping track "${entry.name || entry.file}" — failed to load:`,
            trackErr,
          );
          failedTracks.push(entry.name || entry.file || `track #${i + 1}`);
        }
      }

      if (AppState.collectiveManager.tracks.length === 0) {
        throw new Error('No tracks could be recovered from this project file.');
      }

      if (failedTracks.length > 0) {
        GSRNotices.warn(
          `Imported with ${failedTracks.length} track(s) skipped (could not be read):\n` +
            failedTracks.join('\n'),
        );
      }

      // Make a track active first — this loads *that track's own* GSR/GPS
      // sliders and re-analyses, exactly like opening any track normally
      // would. In Collective view every track is analysed with its own
      // settings, so no track takes on the active one's.
      Controllers.trackManager.switchActiveTrack(
        newActiveId || AppState.collectiveManager.tracks[0].id,
      );

      // Restore Collective view's own settings: its Places settings (kept
      // apart from every walk's — see _collectiveSliderValues) and the
      // contour sliders. The Places sliders show them once the view is
      // Collective; contour applies *after* switchActiveTrack().
      if (manifest.settings) {
        for (const [key, val] of Object.entries(
          this._collectiveSliderValues(manifest.settings.sliders),
        )) {
          const n = Number(val);
          if (Number.isFinite(n)) AppState.collectivePlaces[key] = n;
        }
        this._applyValues(AppState.contourControls, manifest.settings.contour);
        // _applyValues() sets el.value directly, which does NOT fire an
        // 'input' event — so the on-screen text labels (e.g. "40 × 40" next
        // to Grid Resolution) and filter-off dim states never got the
        // memo, even though the slider thumb itself (native browser
        // behavior, always reflects the live .value) was already showing
        // the real restored value. Same fix storage.mjs's applyPreset()
        // already applies via syncSliderValueDisplays() after doing the
        // exact same direct .value assignment.
        Controllers.events?.initializeLabels?.();
      }
      // Even with no saved Places settings: clearAllTracks() reset them, and
      // the sliders must not keep showing the previous project's.
      if (AppState.viewMode === 'collective') {
        GSRStorage.showCollectivePlaces();
        Controllers.events?.initializeLabels?.();
      }

      // A project without streets clears the last one's.
      Controllers.street?.importStreets(manifest.streets);

      Controllers.events?.showView(
        this.openingView(AppState.viewMode, manifest),
      );

      if (manifest.viewToggles && AppState.mapManager) {
        Object.entries(manifest.viewToggles).forEach(([btnId, active]) => {
          const el = document.getElementById(btnId);
          const toggleMethod = this.VIEW_TOGGLE_BUTTONS[btnId];
          if (!el || !toggleMethod) return;
          el.classList.toggle('active', !!active);
          if (typeof AppState.mapManager[toggleMethod] === 'function') {
            AppState.mapManager[toggleMethod](!!active);
          }
        });
      }

      Controllers.trackManager.renderTrackList();

      if (AppState.viewMode === 'collective') {
        Controllers.ui.updateCollectiveMap();
      }
      Controllers.ui?.refreshOsmControls?.();
      Controllers.ui?.updateEnvironmentalDashboard?.();
      return true;
    } catch (err) {
      console.error('Project import failed:', err);
      GSRNotices.report(`Error importing project: ${err.message}`);

      if (clearedExisting) {
        // The old track list is already gone from AppState — make sure the
        // DOM agrees, whether that means showing whatever partial set of
        // tracks did load or falling back to the normal empty-library view.
        Controllers.trackManager.renderTrackList();
      }
      return false;
    } finally {
      releaseBusy();
    }
  },
};

Controllers.collectiveProject = GSRCollectiveProject;
