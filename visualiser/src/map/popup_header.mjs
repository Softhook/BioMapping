// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * The top row shared by the map popups and the graph's photo card: a coloured
 * dot or an icon, then a title. A title too long for the row is cut short with
 * "…"; holding the mouse on it shows all of it.
 *
 * @param {string|HTMLElement} title - text, or an element that shows it
 * @param {{ dot?: string, icon?: string }} [mark] - `dot`: a CSS colour;
 *   `icon`: Font Awesome class names
 * @returns {HTMLDivElement}
 */
export function buildPopupHeader(title, { dot, icon } = {}) {
  const header = document.createElement('div');
  header.className = 'popup-header';
  if (dot || icon) {
    const mark = document.createElement(icon ? 'i' : 'span');
    mark.className = icon ? `popup-header-icon fa-solid ${icon}` : 'popup-dot';
    if (dot) mark.style.backgroundColor = dot;
    mark.setAttribute('aria-hidden', 'true');
    header.append(mark);
  }
  const text = document.createElement('span');
  text.className = 'popup-header-title';
  text.append(title);
  if (typeof title === 'string') text.title = title;
  header.append(text);
  return header;
}
