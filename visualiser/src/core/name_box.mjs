// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Put a text box in the place of an element that shows a name, to type a new
 * one. Enter, or a click anywhere else, keeps what was typed; Escape does not.
 *
 * @param {HTMLElement} shown - hidden meanwhile
 * @param {string} name - what the box starts with
 * @param {(typed: string) => void} keep
 */
export function editName(shown, name, keep) {
  const input = document.createElement('input');
  input.type = 'text';
  input.name = 'itemName';
  input.className = 'name-box';
  input.value = name;
  input.setAttribute('aria-label', 'Name');
  let open = true;
  const finish = (kept) => {
    if (!open) return; // taking the box away also blurs it
    open = false;
    input.remove();
    shown.hidden = false;
    if (kept) keep(input.value.trim());
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // not a shortcut, and Escape shuts only the box
    if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
    e.preventDefault();
    finish(e.key === 'Enter');
    shown.focus();
  });
  input.addEventListener('blur', () => finish(true));
  // A click in the box moves the cursor; on a list's row it opens the item.
  input.addEventListener('click', (e) => e.stopPropagation());
  shown.hidden = true;
  shown.after(input);
  input.focus();
  input.select();
}
