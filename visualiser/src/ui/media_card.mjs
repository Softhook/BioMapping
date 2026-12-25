// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * The "Photos & audio" card in the sidebar. It only draws what it is
 * given and passes clicks on; media_ui.mjs decides what happens.
 */

import { AppState } from '../core/app_state.mjs';
import {
  describeItemTime,
  formatOffsetSeconds,
  formatSpan,
  mediaName,
  suggestHourOffset,
  unmovedItems,
  usesClock,
} from '../media/track_media.mjs';

const $ = (id) => document.getElementById(id);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 photos and 1 voice note". */
export function countText(items) {
  const photos = items.filter((m) => m.type === 'photo').length;
  const notes = items.length - photos;
  return [
    photos && plural(photos, 'photo'),
    notes && plural(notes, 'voice note'),
  ]
    .filter(Boolean)
    .join(' and ');
}

let actions = null;
let bound = false;
let sliderActive = false;
let sliderAnchorOffset = 0;
// Rows on show, by item id. Kept between redraws so that a row keeps the
// keyboard focus and its picture while its time changes.
let rows = new Map();
let bannerKey = '';

function smallButton(label, title, className, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function makeRow(item) {
  const el = document.createElement('li');
  el.className = 'media-row';

  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'media-row-main';
  main.addEventListener('click', () => actions.openItem(item.id));
  let icon;
  if (item.type === 'photo') {
    icon = document.createElement('img');
    icon.src = item.thumbUrl || item.objectUrl || '';
    icon.alt = '';
    icon.draggable = false;
  } else {
    icon = document.createElement('span');
    icon.innerHTML = '<i class="fa-solid fa-microphone"></i>';
  }
  icon.className = 'media-row-icon';
  const text = document.createElement('span');
  text.className = 'media-row-text';
  const name = document.createElement('span');
  name.className = 'media-row-name';
  name.textContent = mediaName(item);
  name.title = mediaName(item);
  const time = document.createElement('span');
  time.className = 'media-row-time';
  text.append(name, time);
  main.append(icon, text);

  const place = smallButton(
    'Place',
    'Put it on the walk, in the middle of what the graph shows. Then drag it to the right place.',
    'media-row-btn',
    () => actions.placeItem(item.id),
  );
  const remove = smallButton(
    '×',
    `Remove ${mediaName(item)}`,
    'media-row-btn media-row-remove',
    () => actions.removeItem(item.id),
  );
  el.append(main, place, remove);
  return { el, time, place };
}

/** The lists, reusing the rows that are already there. */
function drawRows(track) {
  const next = new Map();
  const fill = (listId, items) => {
    const els = items.map((item) => {
      const row = rows.get(item.id) ?? makeRow(item);
      next.set(item.id, row);
      const when = describeItemTime(track, item);
      if (row.time.textContent !== when) row.time.textContent = when;
      row.place.hidden = item.matched;
      row.el.classList.toggle('selected', AppState.selectedMediaId === item.id);
      return row.el;
    });
    const list = $(listId);
    const same =
      list?.childElementCount === els.length &&
      els.every((el, i) => list.children[i] === el);
    if (!same) list?.replaceChildren(...els);
  };
  const outside = track.mediaItems.filter((m) => !m.matched);
  fill(
    'mediaItemList',
    track.mediaItems.filter((m) => m.matched),
  );
  fill('mediaOutsideList', outside);
  rows = next;

  const wrap = $('mediaOutsideWrap');
  if (wrap) wrap.hidden = outside.length === 0;
  const title = $('mediaOutsideTitle');
  if (title) title.textContent = `Not on this walk (${outside.length})`;
}

/** What the strip at the top of the card says and offers, if anything. */
function bannerFor(track, lastMove) {
  if (lastMove) {
    const { item } = lastMove;
    const own = usesClock(track, item) ? item.itemOffsetSec : 0;
    const buttons = [];
    let text = `“${mediaName(item)}” moved.`;
    if (Math.abs(own) >= 0.5) {
      const by = `${formatSpan(own)} ${own > 0 ? 'later' : 'earlier'}`;
      text = `“${mediaName(item)}” is now ${by} than its own clock says.`;
      const others = unmovedItems(track).filter((m) => m !== item).length;
      if (others > 0) {
        buttons.push([
          others === 1
            ? 'Move the other one too'
            : `Move the other ${others} too`,
          'moveOthers',
        ]);
      }
    }
    buttons.push(['Undo', 'undoMove'], ['Keep', 'keepMove']);
    return { tone: 'info', text, buttons };
  }
  const hours = suggestHourOffset(track);
  if (hours) {
    const n = Math.abs(hours.shiftHours);
    const by = `${plural(n, 'hour')} ${hours.shiftHours > 0 ? 'later' : 'earlier'}`;
    const fit =
      hours.wouldMatch === hours.of
        ? hours.of === 1
          ? 'it fits'
          : 'they all fit'
        : `${hours.wouldMatch} of ${hours.of} fit`;
    return {
      tone: 'warn',
      text: `Nothing matches this walk by its clock time, but ${fit} if moved ${by}. Was the phone set to another time zone?`,
      buttons: [[`Move ${by}`, 'acceptHours']],
    };
  }
  return null;
}

function drawBanner(track, lastMove) {
  const el = $('mediaBanner');
  if (!el) return;
  const banner = track ? bannerFor(track, lastMove) : null;
  const key = JSON.stringify(banner);
  if (key === bannerKey) return;
  bannerKey = key;
  el.hidden = !banner;
  el.replaceChildren();
  if (!banner) return;
  el.className = `media-banner ${banner.tone}`;
  const text = document.createElement('span');
  text.textContent = banner.text;
  const row = document.createElement('div');
  row.className = 'media-banner-actions';
  banner.buttons.forEach(([label, action], i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn-sm ${i === 0 && banner.buttons.length !== 2 ? 'btn-primary' : 'btn-secondary'}`;
    b.textContent = label;
    b.addEventListener('click', () => actions[action]());
    row.append(b);
  });
  el.append(text, row);
}

export const GSRMediaCard = {
  /** @param {Record<string, (...args: any[]) => void>} handlers */
  init(handlers) {
    actions = handlers;
    if (bound) return;
    bound = true;
    const on = (id, fn) => $(id)?.addEventListener('click', fn);
    on('btnMediaToggleVisible', () => actions.toggleHidden());
    on('btnMediaRemoveOutside', () => actions.removeOutside());
    on('btnMediaOffsetReset', () => actions.resetShift());
    on('btnSaveMediaProject', () => actions.save());
    for (const b of document.querySelectorAll('[data-media-shift]')) {
      b.addEventListener('click', () =>
        actions.shiftAll(
          Number(/** @type {HTMLElement} */ (b).dataset.mediaShift),
        ),
      );
    }
    const fineSlider = /** @type {HTMLInputElement|null} */ (
      $('mediaOffsetSlider')
    );
    if (fineSlider) {
      // Anchor the slider to the track's current offset on grab so sliding
      // ±60 s works smoothly from any offset without jumping backwards.
      const beginSlide = () => {
        if (sliderActive) return;
        sliderActive = true;
        sliderAnchorOffset = AppState.activeTrack?.mediaOffsetSec || 0;
      };
      const endSlide = () => {
        if (!sliderActive) return;
        sliderActive = false;
        fineSlider.value = '0';
      };
      fineSlider.addEventListener('pointerdown', beginSlide);
      fineSlider.addEventListener('mousedown', beginSlide);
      fineSlider.addEventListener('keydown', beginSlide);
      fineSlider.addEventListener('blur', endSlide);
      fineSlider.addEventListener('change', endSlide);
      window.addEventListener('pointerup', endSlide);
      window.addEventListener('mouseup', endSlide);
      fineSlider.addEventListener('input', () => {
        if (!AppState.activeTrack) return;
        if (!sliderActive) beginSlide();
        actions.setAllOffset(sliderAnchorOffset + Number(fineSlider.value));
      });
    }
  },

  /**
   * Show `track`'s photos and voice notes; no card when there are none.
   * @param {any} track
   * @param {any} [lastMove] - the last move made by hand, while it can be undone
   */
  draw(track, lastMove = null) {
    const card = $('mediaCard');
    if (!card) return;
    const items = track?.mediaItems ?? [];
    card.hidden = items.length === 0;
    if (!items.length) {
      rows.clear();
      $('mediaItemList')?.replaceChildren();
      $('mediaOutsideList')?.replaceChildren();
      drawBanner(null);
      return;
    }

    const count = $('mediaCount');
    if (count) count.textContent = String(items.length);
    const eye = $('btnMediaToggleVisible');
    if (eye) {
      eye.title = track.mediaHidden
        ? 'Show on the map and graph'
        : 'Hide from the map and graph';
      eye.setAttribute('aria-label', eye.title);
      const icon = eye.querySelector('i');
      if (icon) {
        icon.className = `fa-regular ${track.mediaHidden ? 'fa-eye-slash' : 'fa-eye'}`;
      }
    }
    drawBanner(track, lastMove);
    drawRows(track);

    const offsetBox = $('mediaOffsetBox');
    if (offsetBox) offsetBox.hidden = !items.some((m) => usesClock(track, m));
    const offset = track.mediaOffsetSec || 0;
    const value = $('valMediaOffset');
    if (value) value.textContent = formatOffsetSeconds(offset);
    const reset = $('btnMediaOffsetReset');
    if (reset) reset.hidden = offset === 0;

    const unsaved = $('mediaUnsaved');
    if (unsaved) unsaved.hidden = !track.hasUnsavedMedia;
  },

  /** Open the card. */
  expand() {
    $('mediaCard')?.classList.remove('collapsed');
  },

  /** Scroll the list to an item's row. */
  reveal(itemId) {
    rows.get(itemId)?.el.scrollIntoView?.({ block: 'nearest' });
  },
};
