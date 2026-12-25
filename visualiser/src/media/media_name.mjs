// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * The name of a photo or voice note on screen, which can be changed there. The
 * new name is the app's own (`item.label`): the file keeps its name.
 */

import { Controllers } from '../core/controllers.mjs';
import { editName } from '../core/name_box.mjs';
import { mediaName } from './track_media.mjs';

function fillName(button, item) {
  button.firstElementChild.textContent = mediaName(item);
  button.title = `${mediaName(item)}\nClick to rename`;
}

/** An item's name and a pencil, as a button that lets it be typed anew. */
export function buildMediaName(item) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'media-name';
  button.dataset.mediaId = item.id;
  button.innerHTML =
    '<span class="media-name-text"></span><i class="fa-solid fa-pencil" aria-hidden="true"></i>';
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    editMediaName(item, button);
  });
  fillName(button, item);
  return button;
}

/** Bring every name button of `item` that is on screen up to date. */
export function refreshMediaNames(item) {
  const selector = `.media-name[data-media-id="${item.id}"]`;
  for (const button of document.querySelectorAll(selector)) {
    fillName(button, item);
  }
}

/** Let an item be renamed in the place of `shown`, which shows its name. */
export function editMediaName(item, shown) {
  editName(shown, mediaName(item), (typed) =>
    Controllers.mediaUi?.renameItem(item, typed),
  );
}
