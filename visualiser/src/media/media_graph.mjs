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
import { getActivePlayhead } from './media_playback.mjs';

const PHOTO_RGB = '13, 148, 136';
const VOICE_RGB = '124, 58, 237';
const HIT_RADIUS_PX = 12;
// The mouse must move this far before a press counts as a drag.
const DRAG_START_PX = 3;
const BADGE_GAP_PX = 18;
const BADGE_ROW_HEIGHT_PX = 18;
const BADGE_ROWS = 3;

// The badges as last drawn: {id, x, y, item, pinned}.
let badges = [];
// The badge being held: {id, pressX, grabDx, moved, pinned}.
let held = null;

const plotLeft = () => GSR_CONST.MARGIN.left;
const plotWidth = () => width - GSR_CONST.MARGIN.left - GSR_CONST.MARGIN.right;
const xAt = (t, frame) =>
  plotLeft() +
  ((t - frame.viewStartTime) / (frame.viewEndTime - frame.viewStartTime)) *
    plotWidth();

function pickRow(rowLastX, x) {
  const row = rowLastX.findIndex((last) => x - last >= BADGE_GAP_PX);
  const idx = row >= 0 ? row : 0;
  rowLastX[idx] = x;
  return idx;
}

function drawBadge(item, x, y, selected, pinned) {
  const isPhoto = item.type === 'photo';
  stroke('#ffffff');
  strokeWeight(1.8);
  fill(`rgb(${isPhoto ? PHOTO_RGB : VOICE_RGB})`);
  circle(x, y, selected ? 18 : 15);
  noStroke();
  fill('#ffffff');
  textSize(selected ? 9 : 8);
  textAlign(CENTER, CENTER);
  text(isPhoto ? '●' : '♪', x, y + 0.5);
  badges.push({ id: item.id, x, y, item, pinned });
}

function drawItem(item, frame, selected, rowLastX) {
  const { plotTop, plotBottom } = frame;
  const left = plotLeft();
  const right = left + plotWidth();
  const x = xAt(item.time, frame);
  const isPhoto = item.type === 'photo';
  const rgb = isPhoto ? PHOTO_RGB : VOICE_RGB;

  let bandTo = -Infinity;
  if (!isPhoto) {
    const from = Math.max(left, x);
    bandTo = Math.min(
      right,
      xAt(item.time + item.durationSec - item.leadSec, frame),
    );
    if (bandTo > from) {
      noStroke();
      fill(`rgba(${rgb}, ${selected ? 0.18 : 0.08})`);
      rect(from, plotTop, bandTo - from, plotBottom - plotTop);
    }
  }

  // Off-screen voice note whose span is visible: pin a clickable badge on the left edge.
  if (x < left - 6 || x > right + 6) {
    if (!isPhoto && x < left - 6 && bandTo > left + 16) {
      const px = left + 10;
      drawBadge(
        item,
        px,
        plotTop + 12 + pickRow(rowLastX, px) * BADGE_ROW_HEIGHT_PX,
        selected,
        true,
      );
    }
    return;
  }

  const y = plotTop + 12 + pickRow(rowLastX, x) * BADGE_ROW_HEIGHT_PX;
  stroke(`rgba(${rgb}, ${selected ? 1 : 0.35})`);
  strokeWeight(selected ? 1.8 : 1);
  line(x, y + 7, x, plotBottom);
  drawBadge(item, x, y, selected, false);
}

function drawPlayhead(frame) {
  const playhead = getActivePlayhead();
  if (
    !playhead ||
    playhead.time < frame.viewStartTime ||
    playhead.time > frame.viewEndTime
  ) {
    return;
  }
  const px = xAt(playhead.time, frame);
  stroke(`rgb(${VOICE_RGB})`);
  strokeWeight(2);
  line(px, frame.plotTop, px, frame.plotBottom);
  stroke('#ffffff');
  strokeWeight(1.5);
  fill(`rgb(${VOICE_RGB})`);
  circle(px, frame.plotTop + 12, 8);
}

function drawHoverLabel(frame) {
  if (
    held ||
    !AppState.mouseOverCanvas ||
    typeof mouseX !== 'number' ||
    typeof mouseY !== 'number'
  ) {
    return;
  }
  const hovered = badgeAt(mouseX, mouseY);
  if (!hovered?.item?.name) return;
  textSize(10);
  const boxW =
    (typeof textWidth === 'function'
      ? Number(textWidth(hovered.item.name)) || 60
      : 60) + 12;
  const boxH = 18;
  const left = plotLeft();
  const right = left + plotWidth();
  const preferred =
    hovered.x + 12 + boxW > right ? hovered.x - 12 - boxW : hovered.x + 12;
  const bx = Math.max(left, Math.min(preferred, right - boxW));
  const by = Math.max(frame.plotTop, hovered.y - boxH / 2);

  noStroke();
  fill('rgba(15, 23, 42, 0.88)');
  rect(bx, by, boxW, boxH, 4);
  fill('#f8fafc');
  textAlign(LEFT, CENTER);
  text(hovered.item.name, bx + 6, by + boxH / 2 + 0.5);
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
        const rowLastX = Array(BADGE_ROWS).fill(-Infinity);
        for (const item of track.mediaItems) {
          if (!item.matched) continue;
          drawItem(item, frame, item.id === AppState.selectedMediaId, rowLastX);
        }
        drawPlayhead(frame);
        drawHoverLabel(frame);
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
          pinned: Boolean(badge.pinned),
        };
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
        if (!held || held.pinned || plotWidth() <= 0) return false;
        if (!held.moved) {
          if (Math.abs(mx - held.pressX) <= DRAG_START_PX) return false;
          held.moved = true;
          Controllers.mediaUi?.beginMove(held.id);
        }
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
    if (!held) return false;
    const { id, moved } = held;
    held = null;
    guard('letting go of one on the graph', () => {
      if (moved) Controllers.mediaUi?.endMove();
      Controllers.mediaUi?.selectItem(id, { popup: !moved });
    });
    return true;
  },
};
