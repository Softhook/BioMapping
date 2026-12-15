// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Photo and voice-note badges along the top of the skin graph, with a shaded
 * band for as long as each voice note lasts, and dragging a badge sideways to
 * move its photo or note in time. render/sketch.mjs draws it and
 * render/sketch_input.mjs passes on the mouse; nothing here can stop either
 * (see media_guard.mjs).
 */

import { AppState } from '../core/app_state.mjs';
import { GSR_CONST } from '../core/constants.mjs';
import { Controllers } from '../core/controllers.mjs';
import { guard } from './media_guard.mjs';

const PHOTO_RGB = '13, 148, 136';
const VOICE_RGB = '124, 58, 237';
const HIT_RADIUS_PX = 12;
// The mouse must move this far before a press counts as a drag.
const DRAG_START_PX = 3;

// The badges as last drawn: {id, x, y}.
let badges = [];
// The badge being held: {id, pressX, grabDx, moved}.
let held = null;

const plotLeft = () => GSR_CONST.MARGIN.left;
const plotWidth = () => width - GSR_CONST.MARGIN.left - GSR_CONST.MARGIN.right;

function drawItem(item, frame, selected) {
  const { viewStartTime: t0, viewEndTime: t1, plotTop, plotBottom } = frame;
  const left = plotLeft();
  const right = left + plotWidth();
  const xAt = (t) => left + ((t - t0) / (t1 - t0)) * (right - left);
  const x = xAt(item.time);
  const isPhoto = item.type === 'photo';
  const rgb = isPhoto ? PHOTO_RGB : VOICE_RGB;

  if (!isPhoto) {
    const heard = item.durationSec - item.leadSec;
    const from = Math.max(left, x);
    const to = Math.min(right, xAt(item.time + heard));
    if (to > from) {
      noStroke();
      fill(`rgba(${rgb}, ${selected ? 0.18 : 0.08})`);
      rect(from, plotTop, to - from, plotBottom - plotTop);
    }
  }
  if (x < left - 6 || x > right + 6) return;

  const y = plotTop + 12;
  stroke(`rgba(${rgb}, ${selected ? 1 : 0.35})`);
  strokeWeight(selected ? 1.8 : 1);
  line(x, y + 7, x, plotBottom);
  stroke('#ffffff');
  strokeWeight(1.8);
  fill(`rgb(${rgb})`);
  circle(x, y, selected ? 18 : 15);
  noStroke();
  fill('#ffffff');
  textSize(selected ? 9 : 8);
  textAlign(CENTER, CENTER);
  text(isPhoto ? '●' : '♪', x, y + 0.5);
  badges.push({ id: item.id, x, y });
}

function badgeAt(mx, my) {
  // Last drawn is on top.
  return badges.findLast(
    (b) => Math.hypot(mx - b.x, my - b.y) <= HIT_RADIUS_PX,
  );
}

export const GSRMediaGraph = {
  /** True while a badge is being held. */
  get dragging() {
    return held !== null;
  },

  /** @param {{viewStartTime: number, viewEndTime: number, plotTop: number, plotBottom: number}} frame */
  draw(frame) {
    guard('drawing them on the graph', () => {
      badges = [];
      const track = AppState.activeTrack;
      if (!track?.mediaItems?.length || track.mediaHidden) return;
      if (frame.viewEndTime <= frame.viewStartTime || plotWidth() <= 0) return;
      push();
      try {
        for (const item of track.mediaItems) {
          if (!item.matched) continue;
          drawItem(item, frame, item.id === AppState.selectedMediaId);
        }
      } finally {
        pop();
      }
    });
  },

  /** Whether a badge is under the mouse. */
  isOver(mx, my) {
    return guard('finding them on the graph', () => !!badgeAt(mx, my), false);
  },

  /** Take hold of the badge under the mouse. False when there is none. */
  press(mx, my) {
    return guard(
      'picking one up on the graph',
      () => {
        const badge = badgeAt(mx, my);
        if (!badge) return false;
        held = {
          id: badge.id,
          pressX: mx,
          grabDx: mx - badge.x,
          moved: false,
        };
        Controllers.mediaUi?.beginMove(badge.id);
        return true;
      },
      false,
    );
  },

  /** Move the held badge with the mouse. True when it moved. */
  drag(mx) {
    return guard(
      'moving one on the graph',
      () => {
        if (!held || plotWidth() <= 0) return false;
        held.moved ||= Math.abs(mx - held.pressX) > DRAG_START_PX;
        if (!held.moved) return false;
        const frac = (mx - held.grabDx - plotLeft()) / plotWidth();
        Controllers.mediaUi?.moveTo(
          AppState.viewStartTime +
            Math.max(0, Math.min(1, frac)) * AppState.viewDuration,
        );
        return true;
      },
      false,
    );
  },

  /** Let go: a drag keeps its new place, a plain click opens the item. */
  release() {
    if (!held) return;
    const { id, moved } = held;
    held = null;
    guard('letting go of one on the graph', () => {
      Controllers.mediaUi?.endMove();
      Controllers.mediaUi?.selectItem(id, { popup: !moved });
    });
  },
};
