// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRTrackManager — getting recordings into the track library: the file
 * picker, drag & drop, project zips, and the demo track. Merged into
 * GSRTrackManager by tracks.mjs.
 *
 * Methods reach the rest of the manager through Controllers.trackManager, not
 * `this`: handleFileSelect is passed to addEventListener unbound, so its
 * `this` is the <input>.
 */
import { AppState } from '../core/app_state.mjs';
import { BusyOverlay } from '../core/busy_overlay.mjs';
import { Controllers } from '../core/controllers.mjs';
import { GSRFullscreen } from '../core/fullscreen.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { isMediaFile, isUnsupportedHeicFile } from '../media/media_files.mjs';
import { GSRAnalyzer } from '../signal/analyzer.mjs';

/** A recording. The CSV reader makes a walk out of almost anything it is
 * given, so other files (a phone's videos, the .AAE files next to its
 * photos) must not get that far. */
function isWalkFile(file) {
  return /\.(csv|txt)$/i.test(file.name) || file.type === 'text/csv';
}

/** Say which files were not opened, naming the first few. */
function tellLeftOut(files) {
  if (!files.length) return;
  const names = files.slice(0, 3).map((f) => `“${f.name}”`);
  if (files.length > 3) names.push(`${files.length - 3} more`);
  GSRNotices.warn(
    `Left out ${names.join(', ')}: only walks (.csv), projects (.zip), photos and voice notes can be opened.`,
  );
}

export const TrackLoading = {
  /** Saved before file dialog opens (browser exits fullscreen on dialog open). */
  _browserFsSave: false,

  handleFileSelect(e) {
    const TM = Controllers.trackManager;
    if (e.target.files.length > 0) {
      const wasFs = TM._browserFsSave;
      TM._browserFsSave = false;
      TM.handleIncomingFiles(Array.from(e.target.files));
      if (wasFs) {
        // Chrome blocks programmatic requestFullscreen from change events — show restore pill
        GSRFullscreen.showRestorePill('.app-container');
      }
    }
  },

  /**
   * Open files via the File System Access API (`showOpenFilePicker`) when
   * available so each loaded track keeps a reference to its source file handle.
   * That handle is later passed as `startIn` to `showSaveFilePicker` so
   * re-saving defaults to the same folder where the track was loaded from.
   */
  async openFilesWithPicker() {
    const TM = Controllers.trackManager;
    const wasFs = TM._browserFsSave;
    TM._browserFsSave = false;
    let handles;
    let fellBackToInput = false;
    try {
      handles = await window.showOpenFilePicker({
        multiple: true,
        types: [
          {
            description: 'Walks, projects, photos and voice notes',
            accept: {
              'text/csv': ['.csv'],
              'application/zip': ['.zip'],
              'image/*': ['.jpg', '.jpeg', '.png', '.webp'],
              'audio/*': [
                '.m4a',
                '.mp4',
                '.mp3',
                '.ogg',
                '.oga',
                '.aac',
                '.wav',
                '.webm',
                '.3gp',
              ],
            },
          },
        ],
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn(
          'showOpenFilePicker failed, falling back to file input:',
          err,
        );
        TM._browserFsSave = wasFs;
        fellBackToInput = true;
        AppState.fileInput?.click();
      }
      return;
    } finally {
      if (wasFs && !fellBackToInput) {
        GSRFullscreen.showRestorePill('.app-container');
      }
    }

    const files = [];
    const fileHandles = new Map();
    for (const handle of handles) {
      try {
        const file = await handle.getFile();
        files.push(file);
        fileHandles.set(file, handle);
      } catch (err) {
        GSRNotices.report(
          `Could not read "${handle?.name || 'selected file'}": ${err.message}`,
        );
      }
    }
    if (files.length > 0) {
      TM.handleIncomingFiles(files, fileHandles);
    }
  },

  /**
   * Single entry point for both the file-browser input and drag & drop. A
   * .zip is a saved project (see collective_project.mjs) and replaces the
   * whole track library, so anything that came with it is left out. Photos
   * and voice notes go on the open walk — or, when walks come with them, on
   * the last of those; in Collective view, on whichever walk they were made
   * on. Any other kind of file is left out, with a message.
   * @param {File[]} files
   * @param {Map<File, FileSystemFileHandle>} [fileHandles]
   */
  handleIncomingFiles(files, fileHandles) {
    const zipFile = files.find((f) => /\.zip$/i.test(f.name));
    if (zipFile) {
      if (files.length > 1) {
        GSRNotices.warn(
          `Opening only the project “${zipFile.name}”. Add the other files once it is open.`,
        );
      }
      if (Controllers.collectiveProject) {
        Controllers.collectiveProject.importProject(zipFile);
      }
      if (AppState.fileInput) AppState.fileInput.value = '';
      return;
    }

    const heicFiles = files.filter((f) => isUnsupportedHeicFile(f));
    if (heicFiles.length > 0) {
      GSRNotices.warn(
        `${heicFiles.length === 1 ? 'One photo was' : `${heicFiles.length} photos were`} left out: browsers can’t show iPhone .heic photos. Save ${heicFiles.length === 1 ? 'it' : 'them'} as JPEG first.`,
      );
    }

    const mediaFiles = files.filter(
      (f) => isMediaFile(f) && !isUnsupportedHeicFile(f),
    );
    const otherFiles = files.filter(
      (f) => !isMediaFile(f) && !isUnsupportedHeicFile(f),
    );
    const trackFiles = otherFiles.filter(isWalkFile);
    tellLeftOut(otherFiles.filter((f) => !isWalkFile(f)));

    if (trackFiles.length === 0) {
      if (AppState.fileInput) AppState.fileInput.value = '';
      if (mediaFiles.length > 0) {
        Controllers.mediaUi?.addFiles(mediaFiles);
      }
      return;
    }

    Controllers.trackManager.loadFilesSequentially(
      trackFiles,
      fileHandles,
      (lastTrackId) => {
        if (!mediaFiles.length) return;
        // Not onto whichever walk was open before, if none of these loaded.
        if (lastTrackId) Controllers.mediaUi?.addFiles(mediaFiles);
        else {
          GSRNotices.warn(
            'The photos and voice notes were not added, because the walk with them could not be opened.',
          );
        }
      },
    );
  },

  /**
   * Load each file as a new walk, then open the last one. Each walk is
   * analysed as it arrives, but only the last is opened: opening every one
   * in turn drew its map, graph and events table only for the next file to
   * replace them (and in Collective view re-analysed and redrew every walk
   * once per file).
   * @param {File[]} files
   * @param {Map<File, FileSystemFileHandle>} [fileHandles]
   * @param {((lastTrackId: string|null) => void) | null} [onComplete]
   */
  loadFilesSequentially(files, fileHandles, onComplete = null) {
    const TM = Controllers.trackManager;
    const total = files.length;
    const canYield =
      typeof window !== 'undefined' &&
      typeof window.HTMLCanvasElement === 'function';
    let index = 0;
    let lastTrackId = null;
    let deadline =
      (typeof performance !== 'undefined' ? performance.now() : 0) + 32;
    const releaseBusy = BusyOverlay.begin(
      total > 1 ? `Loading walk 1 of ${total}…` : 'Loading track…',
    );
    const readCurrent = () => {
      if (index >= total) {
        try {
          if (lastTrackId) TM.switchActiveTrack(lastTrackId);
          else TM.renderTrackList();
        } finally {
          if (AppState.fileInput) AppState.fileInput.value = '';
          releaseBusy();
        }
        onComplete?.(lastTrackId);
        return;
      }
      if (total > 1) {
        BusyOverlay.setLabel(`Loading walk ${index + 1} of ${total}…`);
      }
      const file = files[index];
      const reader = new FileReader();
      reader.onload = (event) => {
        let track = null;
        try {
          track = TM._addTrackFromCsv(
            event.target.result,
            `track_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            file.name,
          );
        } catch (err) {
          GSRNotices.report(`Error parsing "${file.name}": ${err.message}`);
        }
        if (track) {
          if (fileHandles?.has(file)) {
            track.sourceFileHandle = fileHandles.get(file);
          }
          lastTrackId = track.id;
          try {
            track.analyzer.analyze(track.filterParams);
          } catch (err) {
            GSRNotices.report(
              `Error running analysis on "${file.name}": ${err.message}`,
            );
          }
        }
        index++;
        loadNext();
      };
      reader.onerror = () => {
        GSRNotices.report(`Could not read "${file.name}".`);
        index++;
        loadNext();
      };
      reader.readAsText(file);
    };
    const loadNext = () => {
      if (
        index > 0 &&
        index < total &&
        canYield &&
        typeof performance !== 'undefined' &&
        performance.now() >= deadline
      ) {
        TM.renderTrackList();
        BusyOverlay.yieldToBrowser().then(() => {
          deadline = performance.now() + 32;
          readCurrent();
        });
        return;
      }
      readCurrent();
    };
    readCurrent();
  },

  /**
   * Parse one CSV into a new track, add it to the library and switch to it,
   * so the user sees it immediately. No separate list or collective-map
   * refresh is needed: switchActiveTrack() ends with renderTrackList(), and
   * its GSRUI.runAnalysis() calls updateCollectiveMap() whenever
   * AppState.viewMode isn't 'single'. Throws if the CSV can't be parsed.
   */
  _addParsedTrack(csvText, trackId, trackName) {
    const TM = Controllers.trackManager;
    TM._addTrackFromCsv(csvText, trackId, trackName);
    TM.switchActiveTrack(trackId);
  },

  /**
   * Parse one CSV into a new track and add it to the library, without
   * analysing or opening it. Returns the track. Throws if the CSV can't be
   * parsed.
   */
  _addTrackFromCsv(csvText, trackId, trackName) {
    const TM = Controllers.trackManager;
    const analyzer = new GSRAnalyzer();
    analyzer.parseCSV(csvText);
    const track = TM.createTrackObject(
      trackId,
      trackName,
      AppState.getNextTrackColor(),
      analyzer,
    );
    AppState.collectiveManager.addTrack(track);
    return track;
  },

  /**
   * Load the default demo track from fixtures/default_processed.csv.
   */
  loadDefaultTrack() {
    fetch('fixtures/default_processed.csv')
      .then((response) => {
        if (!response.ok)
          throw new Error(`HTTP ${response.status} — could not load demo data`);
        return response.text();
      })
      .then((csvText) => {
        try {
          const trackId = `track_demo_${Date.now()}`;
          Controllers.trackManager._addParsedTrack(
            csvText,
            trackId,
            'default_processed.csv',
          );
          const demoTrack = AppState.collectiveManager.getTrack(trackId);
          if (demoTrack) demoTrack.isMemoryOnly = true;
        } catch (err) {
          GSRNotices.report(`Error parsing demo data: ${err.message}`);
        }
      })
      .catch((err) => {
        GSRNotices.report(`Error loading demo data: ${err.message}`);
      });
  },
};
