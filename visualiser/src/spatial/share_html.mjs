// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * Self-opening shareable HTML project generator.
 *
 * Wraps a BioMapping project .zip (encoded as base64) inside a standalone
 * .html file. Double-clicking the file or dragging it into any browser opens
 * the live BioMapping visualiser in a full-viewport iframe, hands over the
 * embedded .zip via postMessage, and lets the recipient launch the 3D Replay
 * Tour from a clean title card (giving the iframe a real user gesture so
 * voice notes / audio play reliably).
 */

export const SHARE_VISUALISER_URL =
  'https://softhook.github.io/BioMapping/visualiser/';

export const SHARE_MSG_READY = 'biomapping:share-ready';
export const SHARE_MSG_PING = 'biomapping:share-ping';
export const SHARE_MSG_LOAD = 'biomapping:share-load';
export const SHARE_MSG_ACK = 'biomapping:share-ack';

/**
 * Escape text for safe insertion into HTML content and attributes.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Serialize JSON safely for embedding inside a `<script>` tag.
 * @param {unknown} value
 * @returns {string}
 */
function safeJsonScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Append `share=1` to the target visualiser URL.
 * @param {string} baseUrl
 * @returns {string}
 */
function buildIframeUrl(baseUrl) {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}share=1`;
}

/**
 * The origin (scheme + host) of the visualiser page, so the wrapper hands the
 * walk only to that site, even if its frame were ever navigated elsewhere.
 * '*' only when the URL has no real origin (a relative or file:// URL), where
 * there is nothing narrower to name.
 * @param {string} url
 * @returns {string}
 */
function targetOriginOf(url) {
  try {
    const origin = new URL(url).origin;
    return origin && origin !== 'null' ? origin : '*';
  } catch (_e) {
    return '*';
  }
}

/**
 * Build a standalone self-opening HTML document containing an embedded project
 * zip.
 *
 * @param {{
 *   zipBase64: string,
 *   filename: string,
 *   title: string,
 *   subtitle?: string,
 *   trackCount?: number,
 *   hasMedia?: boolean,
 *   hasAudio?: boolean,
 *   autoTour?: 'replay' | 'hotspot' | null,
 *   visualiserUrl?: string,
 * }} options
 * @returns {string}
 */
export function buildShareableHtml(options) {
  const visualiserUrl = options.visualiserUrl || SHARE_VISUALISER_URL;
  const iframeSrc = buildIframeUrl(visualiserUrl);
  const targetOrigin = targetOriginOf(visualiserUrl);
  const title = options.title || 'Bio Mapping Walk';
  const subtitle = options.subtitle || '';
  const meta = {
    filename: options.filename || 'biomapping_project.zip',
    title,
    subtitle,
    trackCount: options.trackCount ?? 1,
    hasMedia: Boolean(options.hasMedia),
    hasAudio: Boolean(options.hasAudio),
    autoTour: options.autoTour === undefined ? 'replay' : options.autoTour,
  };
  // Strip whitespace defensively; base64 characters cannot contain `</script>`.
  const cleanBase64 = String(options.zipBase64 || '').replace(/\s+/g, '');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Bio Mapping 2</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #fcfbf9;
      color: #1a1918;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    #app {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      border: 0;
      display: block;
      background: #fcfbf9;
    }
    #loader {
      position: fixed;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: #fcfbf9;
      z-index: 10;
      transition: opacity 0.25s ease;
    }
    #loader.hidden {
      opacity: 0;
      pointer-events: none;
    }
    .card {
      max-width: 440px;
      width: 100%;
      text-align: center;
      padding: 32px 28px;
      background: #ffffff;
      border: 1px solid rgba(26, 25, 24, 0.12);
      border-radius: 14px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.06);
    }
    .kicker {
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #666;
      margin: 0 0 8px;
    }
    h1 {
      font-size: 22px;
      line-height: 1.25;
      margin: 0 0 8px;
      word-break: break-word;
    }
    .subtitle {
      font-size: 14px;
      color: #555;
      margin: 0 0 22px;
    }
    .status {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-size: 14px;
      color: #444;
    }
    .spinner {
      width: 16px;
      height: 16px;
      border: 2px solid rgba(26, 25, 24, 0.18);
      border-top-color: #111;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .offline {
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid rgba(26, 25, 24, 0.1);
      font-size: 13px;
      color: #555;
      display: none;
    }
    .offline.visible { display: block; }
    .btn {
      display: inline-block;
      margin-top: 12px;
      padding: 9px 16px;
      border-radius: 8px;
      border: 1px solid #111;
      background: #111;
      color: #fff;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    .btn:hover { background: #333; }
  </style>
</head>
<body>
  <iframe id="app" src="${escapeHtml(iframeSrc)}" allow="autoplay; fullscreen" allowfullscreen></iframe>

  <div id="loader" role="status" aria-live="polite">
    <div class="card">
      <p class="kicker">Bio Mapping 2</p>
      <h1>${escapeHtml(title)}</h1>
      ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}
      <div class="status" id="statusRow">
        <span class="spinner" aria-hidden="true"></span>
        <span id="statusText">Opening in Bio Mapping visualiser…</span>
      </div>
      <div class="offline" id="offlineBox">
        <p>Could not reach the online visualiser right now. Check your internet connection, or download the raw project zip below.</p>
        <button class="btn" id="downloadZipBtn" type="button">Download .zip project</button>
      </div>
    </div>
  </div>

  <script id="biomap-meta" type="application/json">${safeJsonScript(meta)}</script>
  <script id="biomap-zip-data" type="text/plain">${cleanBase64}</script>
  <script>
    (function () {
      var MSG_READY = ${safeJsonScript(SHARE_MSG_READY)};
      var MSG_PING = ${safeJsonScript(SHARE_MSG_PING)};
      var MSG_LOAD = ${safeJsonScript(SHARE_MSG_LOAD)};
      var MSG_ACK = ${safeJsonScript(SHARE_MSG_ACK)};
      var TARGET_ORIGIN = ${safeJsonScript(targetOrigin)};

      var iframe = document.getElementById('app');
      var loader = document.getElementById('loader');
      var statusText = document.getElementById('statusText');
      var offlineBox = document.getElementById('offlineBox');
      var downloadBtn = document.getElementById('downloadZipBtn');
      var meta = JSON.parse(document.getElementById('biomap-meta').textContent);
      var acked = false;
      var sent = false;

      function decodeBase64() {
        var b64 = document.getElementById('biomap-zip-data').textContent.trim();
        var bin = atob(b64);
        var len = bin.length;
        var bytes = new Uint8Array(len);
        for (var i = 0; i < len; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        return bytes;
      }

      function sendProject() {
        if (acked || !iframe || !iframe.contentWindow) return;
        sent = true;
        if (statusText) statusText.textContent = 'Sending walk data…';
        try {
          var bytes = decodeBase64();
          var payload = {
            filename: meta.filename,
            title: meta.title,
            subtitle: meta.subtitle,
            trackCount: meta.trackCount,
            hasMedia: meta.hasMedia,
            hasAudio: meta.hasAudio,
            autoTour: meta.autoTour,
            zipBuffer: bytes.buffer
          };
          iframe.contentWindow.postMessage(
            { type: MSG_LOAD, payload: payload },
            TARGET_ORIGIN,
            [bytes.buffer]
          );
        } catch (_err) {
          if (offlineBox) offlineBox.classList.add('visible');
        }
      }

      window.addEventListener('message', function (ev) {
        if (!ev.data || typeof ev.data !== 'object') return;
        if (ev.source !== iframe.contentWindow) return;
        if (TARGET_ORIGIN !== '*' && ev.origin !== TARGET_ORIGIN) return;
        if (ev.data.type === MSG_READY) {
          sendProject();
        } else if (ev.data.type === MSG_ACK) {
          acked = true;
          if (loader) {
            loader.classList.add('hidden');
            setTimeout(function () { loader.style.display = 'none'; }, 280);
          }
        }
      });

      iframe.addEventListener('load', function () {
        if (!sent && !acked && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: MSG_PING }, TARGET_ORIGIN);
        }
      });

      setTimeout(function () {
        if (!acked && offlineBox) {
          offlineBox.classList.add('visible');
        }
      }, 10000);

      if (downloadBtn) {
        downloadBtn.addEventListener('click', function () {
          var bytes = decodeBase64();
          var blob = new Blob([bytes], { type: 'application/zip' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = meta.filename || 'biomapping_project.zip';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        });
      }
    })();
  </script>
</body>
</html>
`;
}
