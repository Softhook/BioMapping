// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Shared playback helpers for photos and voice notes: skipping the pre-walk
 * lead-in, safe autoplay, load-error notes, and tracking the one active voice
 * note so the GSR graph can draw a moving playhead over it.
 */

/** @type {{ audio: HTMLAudioElement, item: any, raf: number, onRedraw: () => void } | null} */
let active = null;

const redrawGraph = () => {
  if (typeof window !== 'undefined' && typeof window.redraw === 'function') {
    window.redraw();
  }
};

function safePause(audio) {
  try {
    audio?.pause?.();
  } catch {
    // Ignore pause errors on detached or stub elements.
  }
}

function clearActive(audio, notify = true) {
  if (!active || (audio && active.audio !== audio)) return;
  const prev = active;
  if (prev.raf && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(prev.raf);
  }
  active = null;
  if (notify) prev.onRedraw();
}

function scheduleTick() {
  if (!active || typeof requestAnimationFrame !== 'function') return;
  const current = active;
  const tick = () => {
    if (active !== current) return;
    if (current.audio.paused || current.audio.ended || current.audio.error) {
      clearActive(current.audio, true);
      return;
    }
    current.onRedraw();
    current.raf = requestAnimationFrame(tick);
  };
  current.raf = requestAnimationFrame(tick);
}

/** Skip the seconds of a voice note recorded before the walk began. */
export function seekAudioLead(audio, leadSec) {
  if (!audio || !(leadSec > 0)) return;
  const seek = () => {
    try {
      audio.currentTime = leadSec;
    } catch {
      // Ignore if the element cannot seek (e.g. unplayable stub in tests).
    }
  };
  if (audio.readyState >= 1) seek();
  else audio.addEventListener?.('loadedmetadata', seek, { once: true });
}

/** Start playing an audio element without unhandled autoplay rejections. */
export function tryPlayAudio(audio) {
  audio?.play?.()?.catch?.(() => {});
}

/** Show a plain-language note beside a photo or audio that fails to load. */
export function attachMediaErrorFallback(el, item) {
  el?.addEventListener?.('error', () => {
    const parent = el.parentElement;
    if (!parent || parent.querySelector('.media-load-error')) return;
    const note = document.createElement('div');
    note.className = 'media-load-error';
    note.textContent =
      item?.type === 'photo'
        ? 'Could not display this photo.'
        : 'Could not play this recording.';
    el.insertAdjacentElement?.('afterend', note);
  });
}

/** Track an `<audio>` element for the GSR graph playhead (one active at a time). */
export function bindPlayheadAudio(audio, item, onRedraw = redrawGraph) {
  if (!audio || !item) return;
  const draw = onRedraw || redrawGraph;
  audio.addEventListener?.('play', () => {
    if (active && active.audio !== audio) {
      const prev = active.audio;
      clearActive(prev, false);
      safePause(prev);
    }
    active = { audio, item, raf: 0, onRedraw: draw };
    draw();
    scheduleTick();
  });
  const refresh = () => {
    if (active?.audio === audio) draw();
  };
  audio.addEventListener?.('timeupdate', refresh);
  audio.addEventListener?.('seeked', refresh);
  const stop = () => clearActive(audio, true);
  audio.addEventListener?.('pause', stop);
  audio.addEventListener?.('ended', stop);
  audio.addEventListener?.('error', stop);
}

/** Stop tracking (and pause if playing) the active audio, or `audio` if given. */
export function stopPlayheadAudio(audio = null) {
  if (!active || (audio && active.audio !== audio)) return;
  const prev = active.audio;
  clearActive(prev, true);
  if (!prev.paused) safePause(prev);
}

/** Current walk time being played, or null when no tracked clip is playing. */
export function getActivePlayhead() {
  if (!active) return null;
  const { audio, item } = active;
  if (
    audio.paused ||
    audio.ended ||
    audio.error ||
    !Number.isFinite(item?.time)
  ) {
    return null;
  }
  const elapsed = Math.max(
    0,
    (Number(audio.currentTime) || 0) - (item.leadSec || 0),
  );
  return { itemId: item.id, time: item.time + elapsed };
}
