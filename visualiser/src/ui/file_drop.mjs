// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Dropping files on the page: walks, projects, photos and voice notes, on the
 * Track Library's box or anywhere else. An overlay says what will happen to
 * them. Not in Live view, which has its own recordings.
 */
import { AppState } from '../core/app_state.mjs';

const $ = (id) => document.getElementById(id);

/** What the overlay says. While files are over the page the browser tells their
 * types, but not their names. */
function overlayText(transfer) {
  const types = Array.from(transfer?.items ?? [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.type);
  const allMedia =
    types.length > 0 && types.every((t) => /^(image|audio|video)\//.test(t));
  if (!allMedia) return 'Drop to open';
  if (
    AppState.viewMode === 'collective' &&
    AppState.collectiveManager?.getActiveTracks().length
  ) {
    return 'Drop to add each one to the walk it was made on';
  }
  const track = AppState.activeTrack;
  return track
    ? `Drop to add to “${track.name}”`
    : 'Open a walk first, then drop photos or voice notes on it';
}

function showOverlay(transfer) {
  const overlay = $('fileDropOverlay');
  if (!overlay) return;
  const text = $('fileDropText');
  if (text) text.textContent = overlayText(transfer);
  // Only what is inside the full-screen element can be seen.
  const host = document.fullscreenElement ?? document.body;
  if (overlay.parentElement !== host) host.append(overlay);
  overlay.hidden = false;
}

function hideOverlay() {
  const overlay = $('fileDropOverlay');
  if (overlay) overlay.hidden = true;
}

const MAX_DROP_DIR_DEPTH = 3;

/** Collect files inside a dropped folder, skipping dotfiles and deep trees. */
async function collectFromDirectory(dirHandle, files, handles, depth = 0) {
  if (depth >= MAX_DROP_DIR_DEPTH || typeof dirHandle?.values !== 'function') {
    return;
  }
  try {
    for await (const entry of dirHandle.values()) {
      if (!entry?.name || entry.name.startsWith('.')) continue;
      if (entry.kind === 'file') {
        const file = await entry.getFile().catch(() => null);
        if (file) {
          files.push(file);
          handles.set(file, entry);
        }
      } else if (entry.kind === 'directory') {
        await collectFromDirectory(entry, files, handles, depth + 1);
      }
    }
  } catch (err) {
    console.warn('Could not read dropped folder:', err);
  }
}

/**
 * The dropped files and, where the browser gives them, their handles (so a
 * walk can be saved back where it came from). Everything must be taken from
 * the event before the first await: the browser empties it afterwards.
 * @param {DataTransfer} transfer
 * @returns {Promise<{files: File[], handles: Map<File, FileSystemFileHandle>}>}
 */
async function readDrop(transfer) {
  const plain = Array.from(transfer.files ?? []);
  const entries = Array.from(transfer.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => ({
      file: item.getAsFile?.() ?? null,
      handle: item.getAsFileSystemHandle?.().catch(() => null) ?? null,
    }));
  const files = [];
  const handles = new Map();
  for (const entry of entries) {
    const handle = await entry.handle;
    if (handle?.kind === 'directory') {
      await collectFromDirectory(handle, files, handles);
      continue;
    }
    let file = null;
    if (handle?.kind === 'file') {
      const fileHandle = /** @type {FileSystemFileHandle} */ (handle);
      file = await fileHandle.getFile().catch(() => null);
      if (file) handles.set(file, fileHandle);
    }
    file ??= entry.file;
    if (file) files.push(file);
  }
  return { files: files.length ? files : plain, handles };
}

/**
 * @param {(files: File[], handles: Map<File, FileSystemFileHandle>) => void} onFiles
 */
export function installFileDrop(onFiles) {
  // Dragging one of the page's own pictures also looks like a file.
  let fromPage = false;
  // dragenter / dragleave fire for every element the mouse crosses.
  let depth = 0;

  const isOurs = (e) =>
    !fromPage && Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const isLive = () => AppState.viewMode === 'live';
  const markZone = (e) =>
    AppState.dropZone?.classList.toggle(
      'dragover',
      e !== null && AppState.dropZone.contains(/** @type {Node} */ (e.target)),
    );
  const end = () => {
    depth = 0;
    hideOverlay();
    markZone(null);
  };

  document.addEventListener('dragstart', () => {
    fromPage = true;
  });
  document.addEventListener('dragend', () => {
    fromPage = false;
  });
  document.addEventListener('pointerdown', () => {
    fromPage = false;
  });
  document.addEventListener('dragenter', (e) => {
    if (!isOurs(e)) return;
    e.preventDefault();
    depth++;
    if (!isLive()) showOverlay(e.dataTransfer);
  });
  document.addEventListener('dragleave', (e) => {
    if (!isOurs(e)) return;
    depth--;
    if (depth <= 0) end();
  });
  document.addEventListener('dragover', (e) => {
    if (!isOurs(e)) return;
    // Without this the browser would leave the page and open the file.
    e.preventDefault();
    if (isLive()) e.dataTransfer.dropEffect = 'none';
    markZone(e);
  });
  document.addEventListener('drop', async (e) => {
    const ours = isOurs(e);
    const wanted = ours && !isLive();
    fromPage = false;
    if (ours) e.preventDefault();
    end();
    if (!wanted) return;
    try {
      const { files, handles } = await readDrop(e.dataTransfer);
      if (files.length) onFiles(files, handles);
    } catch (err) {
      console.warn('Could not read dropped files:', err);
    }
  });
}
