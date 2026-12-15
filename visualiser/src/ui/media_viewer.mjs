// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * One photo full size, or one voice note with its player, over the whole page.
 * A <dialog> opened with showModal(), because the browser then puts it above
 * everything else, including a panel or the page shown full screen.
 */

const $ = (id) => document.getElementById(id);

let onClosed = null;
let bound = false;

export const GSRMediaViewer = {
  init() {
    if (bound) return;
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    if (!dialog) return;
    bound = true;
    $('btnMediaViewerClose')?.addEventListener('click', () => this.close());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close(); // the dark area around it
    });
    // Keys pressed here are not shortcuts for the app behind: Esc would also
    // leave a full-screen panel.
    dialog.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    dialog.addEventListener('close', () => {
      if (!dialog.open) this._closed();
    });
  },

  /**
   * @param {any} item
   * @param {string} caption
   * @param {() => void} [whenClosed]
   */
  open(item, caption, whenClosed) {
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    const body = $('mediaViewerBody');
    if (!dialog || !body) {
      whenClosed?.();
      return;
    }
    if (dialog.open) this.close();
    onClosed = whenClosed ?? null;

    let content;
    if (item.type === 'photo') {
      content = document.createElement('img');
      content.alt = item.name;
    } else {
      content = document.createElement('audio');
      content.controls = true;
      content.autoplay = true;
    }
    content.src = item.objectUrl || item.thumbUrl || '';
    body.replaceChildren(content);
    const text = $('mediaViewerCaption');
    if (text) text.textContent = caption;

    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  },

  close() {
    const dialog = /** @type {HTMLDialogElement|null} */ ($('mediaViewer'));
    if (!dialog?.open) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    this._closed();
  },

  /** Runs once per opening, however it was closed. */
  _closed() {
    $('mediaViewerBody')?.replaceChildren(); // stops the sound
    const tell = onClosed;
    onClosed = null;
    tell?.();
  },
};
