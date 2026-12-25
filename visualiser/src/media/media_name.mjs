// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * The name of a photo or voice note on screen, which can be changed there. It
 * works like renaming a walk in the Track Library (ui/track_list.mjs). The new
 * name is the app's own (`item.label`): the file keeps its name.
 */

import { Controllers } from '../core/controllers.mjs';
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

/**
 * Show a text box with the item's name in place of `button`, which shows it
 * now. Enter, or a click anywhere else, keeps what was typed; Escape does not.
 * @param {any} item
 * @param {HTMLButtonElement} button
 */
export function editMediaName(item, button) {
  const input = document.createElement('input');
  input.type = 'text';
  input.name = 'mediaName';
  input.className = 'track-name-input';
  input.value = mediaName(item);
  input.setAttribute('aria-label', 'Name');
  let open = true;
  const finish = (keep) => {
    if (!open) return; // taking the box away also blurs it
    open = false;
    input.remove();
    button.hidden = false;
    if (keep) Controllers.mediaUi?.renameItem(item, input.value);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // not a shortcut, and Escape shuts only the box
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    finish(e.key === 'Enter');
    button.focus();
  });
  input.addEventListener('blur', () => finish(true));
  // A click in the box moves the cursor; on a list's row it opens the item.
  input.addEventListener('click', (e) => e.stopPropagation());
  button.hidden = true;
  button.after(input);
  input.focus();
  input.select();
}
