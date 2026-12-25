// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * A row of a sidebar list: a walk in the Track Library, or a photo or voice
 * note. A click on it opens it, the pencil renames it, the bin removes it.
 */

/** A round button for the end of a row. */
export function rowButton(className, title, icon, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `track-action-btn ${className}`.trim();
  button.title = title;
  button.setAttribute('aria-label', title);
  button.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
  button.addEventListener('click', onClick);
  return button;
}

/**
 * @param {{
 *   what: string,
 *   icon: HTMLElement,
 *   hint: string,
 *   onOpen: () => void,
 *   onRename: () => void,
 *   onRemove: () => void,
 * }} row - `what` it is, for the buttons ("track"); `hint`: what a click does
 * @returns the row, and the parts of it to fill in: `name` and `meta` (the line
 *   below the name) are empty, `actions` holds the buttons
 */
export function buildListRow({ what, icon, hint, onOpen, onRename, onRemove }) {
  const el = document.createElement('li');
  el.className = 'track-item';
  icon.addEventListener('click', onOpen);

  const details = document.createElement('div');
  details.className = 'track-details';
  details.title = hint;
  details.addEventListener('click', () => {
    // Text selected in the name box by dragging, and let go of below the box,
    // is a click here as well.
    if (!details.querySelector('.name-box')) onOpen();
  });
  const name = document.createElement('button'); // for the keyboard
  name.type = 'button';
  name.className = 'track-name';
  const meta = document.createElement('span');
  meta.className = 'track-meta';
  details.append(name, meta);

  const actions = document.createElement('div');
  actions.className = 'track-actions';
  actions.append(
    rowButton('edit-btn', `Rename ${what}`, 'fa-pencil', onRename),
    rowButton('delete-btn', `Remove ${what}`, 'fa-trash-can', onRemove),
  );
  el.append(icon, details, actions);
  return { el, name, meta, actions };
}
