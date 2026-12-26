/**
 * Global notice layer for the GSR track visualiser — the single place the app
 * talks to the user about errors, warnings, and decisions.
 *
 * Three levels, all of which create their own DOM and never block page load:
 *   - report() → red toast for errors (also wired to window 'error' and
 *                'unhandledrejection' so uncaught errors can't fail silently).
 *   - warn()   → amber toast for warnings.
 *   - dialog() → a centred modal that asks the user to choose (Promise-based);
 *                the place future pop-ups should go.
 *
 * Loaded first in index.html (before any app file) so it is in place for
 * anything that throws later. It owns its own DOM (toast container / dialog
 * overlay) rather than depending on index.html elements or GSRTrackManager,
 * so there is no load-order coupling to the app UI. All methods no-op
 * gracefully under Node / jsdom-less tests.
 */

export const GSRNotices = {
  /**
   * Report an error. Logs consistently and, in a DOM environment, shows a
   * red, non-blocking toast.
   * @param {Error|string} err - The error or message to report.
   * @param {string} [context=''] - Where it came from, e.g. 'map_exporter'.
   *   For the console only; the toast doesn't show it.
   * @param {string} [failed=''] - What didn't work, in plain words, e.g.
   *   'Could not start 3D globe'. The toast starts with it. Pass the error
   *   itself as `err`, so the console keeps its stack trace.
   */
  report(err, context = '', failed = '') {
    const label = context ? `[GSRNotices:${context}]` : '[GSRNotices]';
    console.error(label, err);
    const msg = /** @type {any} */ (err)?.message || String(err);
    GSRNotices._toast('error', failed ? `${failed}: ${msg}` : msg);
  },

  /**
   * Report a non-fatal warning. Logs via console.warn and (unless
   * options.toast === false) shows an amber, non-blocking toast.
   * @param {string} message - The warning message.
   * @param {string} [context=''] - Where it came from, e.g. 'unsaved-labels'.
   * @param {{toast?: boolean}} [options={}] - Pass { toast: false } to log
   *   only, e.g. when another UI element is already showing the warning.
   */
  warn(message, context = '', options = {}) {
    const label = context ? `[GSRNotices:${context}]` : '[GSRNotices]';
    console.warn(label, message);
    if (options.toast !== false) {
      GSRNotices._toast('warn', message);
    }
  },

  /**
   * Show a non-blocking informational/confirmation toast (e.g. after an
   * in-place file overwrite completes). No-op when there is no DOM.
   * @param {string} message - The confirmation message.
   * @param {string} [_context=''] - Where it came from; not shown.
   */
  info(message, _context = '') {
    GSRNotices._toast('info', message);
  },

  /**
   * Show a blocking decision dialog. Creates its own overlay + card on the
   * fly, so no index.html elements are needed; the look is in styles.css
   * (.notice-dialog-*). This is the single place future pop-ups should go.
   *
   * @param {{
   *   title?: string,
   *   message?: string,
   *   buttons?: Array<{label: string, value: *, style?: 'primary'|'danger'|'secondary'}>,
   *   dismissLabel?: string|null,
   *   tone?: 'info'|'warn'|'error'
   * }} options
   * @returns {Promise<*|null>} Resolves with the clicked button's value, or
   *   null when dismissed (Escape / overlay click / dismiss button / no DOM).
   */
  dialog(options = {}) {
    return new Promise((resolve) => {
      if (typeof document === 'undefined' || !document.body) {
        resolve(null);
        return;
      }

      const title = options.title || '';
      const message = options.message || '';
      const buttons = options.buttons || [];
      const tone = options.tone || 'warn';

      // Remember what had focus so it can be restored when the dialog closes.
      const previouslyFocused = /** @type {HTMLElement} */ (
        document.activeElement
      );

      const overlay = document.createElement('div');
      overlay.className = 'notice-dialog-overlay';

      const card = document.createElement('div');
      card.className = `notice-dialog-card notice-dialog--${tone}`;
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');

      const header = document.createElement('div');
      header.className = 'notice-dialog-header';

      const titleEl = document.createElement('h3');
      titleEl.className = 'notice-dialog-title';
      titleEl.id = 'gsr-notice-dialog-title';
      titleEl.textContent = title;
      card.setAttribute('aria-labelledby', titleEl.id);
      header.appendChild(titleEl);

      const msgEl = document.createElement('p');
      msgEl.className = 'notice-dialog-message';
      msgEl.textContent = message;

      const btnRow = document.createElement('div');
      btnRow.className = 'notice-dialog-actions';

      // All focusable controls in the dialog, in DOM order, for the Tab trap.
      const focusables = [];

      const finish = (value) => {
        overlay.remove();
        document.removeEventListener('keydown', onKey, true);
        if (
          previouslyFocused &&
          typeof previouslyFocused.focus === 'function' &&
          previouslyFocused.isConnected
        ) {
          previouslyFocused.focus();
        }
        resolve(value);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
          return;
        }
        // Lightweight focus trap: keep Tab cycling inside the dialog.
        if (e.key === 'Tab' && focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          if (e.shiftKey) {
            if (active === first) {
              e.preventDefault();
              last.focus();
            }
          } else if (active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };

      buttons.forEach((b) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          b.style === 'primary'
            ? 'btn btn-primary'
            : b.style === 'danger'
              ? 'btn notice-dialog-btn--danger'
              : 'btn btn-secondary';
        btn.textContent = b.label;
        btn.addEventListener('click', () => finish(b.value));
        btnRow.appendChild(btn);
        focusables.push(btn);
      });

      if (options.dismissLabel !== null) {
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn-secondary';
        cancel.textContent = options.dismissLabel || 'Cancel';
        cancel.addEventListener('click', () => finish(null));
        btnRow.appendChild(cancel);
        focusables.push(cancel);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'popup-close-btn popup-close-btn--inline';
        closeBtn.title = 'Close';
        closeBtn.setAttribute('aria-label', 'Close');
        closeBtn.addEventListener('click', () => finish(null));
        header.appendChild(closeBtn);
        focusables.unshift(closeBtn);
      }

      card.appendChild(header);
      card.appendChild(msgEl);
      card.appendChild(btnRow);
      overlay.appendChild(card);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) finish(null);
      });
      document.body.appendChild(overlay);
      // Heard before the page's other keys (capture), so Esc shuts only this:
      // it is marked used, and a full-screen panel stays full screen.
      document.addEventListener('keydown', onKey, true);
      // Move focus into the dialog so keyboard users are where the action is:
      // on the first choice, not on the close cross.
      btnRow.querySelector('button')?.focus();
    });
  },

  /**
   * Append a non-blocking toast for a notice. No-op when there is no DOM.
   * @param {'error'|'warn'|'info'} level - Controls the toast styling.
   * @param {string} msg - The words to show.
   * @private
   */
  _toast(level, msg) {
    if (typeof document === 'undefined' || !document.body) return;

    const isWarn = level === 'warn';
    const isInfo = level === 'info';

    let container = document.getElementById('gsr-error-toasts');
    if (!container) {
      container = document.createElement('div');
      container.id = 'gsr-error-toasts';
      Object.assign(container.style, {
        position: 'fixed',
        top: '12px',
        right: '12px',
        zIndex: '10003', // above the busy and question overlays (10001)
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        maxWidth: '380px',
      });
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    Object.assign(toast.style, {
      background: isInfo ? '#166534' : isWarn ? '#92400e' : '#7f1d1d',
      color: '#fff',
      padding: '8px 12px',
      borderRadius: '6px',
      font: '12px/1.4 system-ui, sans-serif',
      boxShadow: '0 2px 8px rgba(0,0,0,.35)',
      cursor: 'pointer',
      whiteSpace: 'pre-line',
    });
    toast.textContent = msg;
    toast.title = 'Click to dismiss';
    toast.addEventListener('click', () => toast.remove());
    container.appendChild(toast);

    // Auto-dismiss after 4s (info) or 8s (warn/error); cap the stack so a burst
    // can't flood the screen. Unref in Node so test runners never hang on timers.
    const timer = setTimeout(() => toast.remove(), isInfo ? 4000 : 8000);
    if (typeof timer === 'object' && typeof timer.unref === 'function') {
      timer.unref();
    }
    while (container.children.length > 5) container.firstChild.remove();
  },

  /**
   * Escape HTML special characters (&, <, >, ", ') for safe inclusion in markup.
   * @param {*} str - Input to escape.
   * @returns {string} Escaped string.
   */
  escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },
};

if (
  typeof window !== 'undefined' &&
  typeof window.addEventListener === 'function'
) {
  // Known-benign browser diagnostics that fire through window.onerror but are
  // NOT app errors. Surfacing these as red toasts is noise (a resize burst can
  // emit hundreds). Kept in one list so the "don't fail silently" guarantee
  // stays intact for everything else.
  const BENIGN_ONERROR_PATTERNS = [
    // Fired by browsers when a ResizeObserver callback synchronously triggers a
    // resize of an observed element in the same frame. Harmless diagnostic —
    // see layout_manager.mjs (which also debounces to avoid it in the first
    // place).
    /ResizeObserver loop completed with undelivered notifications/,
  ];

  window.addEventListener('error', (event) => {
    const msg = String(
      (event &&
        (event.error ? event.error.message || event.error : event.message)) ||
        '',
    );
    if (BENIGN_ONERROR_PATTERNS.some((re) => re.test(msg))) {
      return; // known-benign browser diagnostic — log nothing, toast nothing
    }
    GSRNotices.report(event.error || event.message, 'window.onerror');
  });
  window.addEventListener('unhandledrejection', (event) => {
    GSRNotices.report(event.reason, 'unhandledrejection');
  });
}
