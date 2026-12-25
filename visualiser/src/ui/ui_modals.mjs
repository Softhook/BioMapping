/**
 * GSRUI — modal dialogs. Service object spread into GSRUI (ui.mjs), so `this`
 * is GSRUI at call time. The Escape/backdrop/button listeners live in
 * events_modals.mjs.
 *
 * Covers the Street View modal (tabbed embed + API key entry).
 */
import { SafeStorage } from '../core/safe_storage.mjs';

export const ModalsUI = {
  /**
   * Open the street-level imagery modal overlay at the given coordinates.
   * Shows Mapillary by default; Google Street View embed if API key is set.
   */
  openStreetView(lat, lon, label, heading) {
    const modal = document.getElementById('streetviewModal');
    const mapillaryIframe = /** @type {HTMLIFrameElement} */ (
      document.getElementById('svIframe')
    );
    const googleIframe = /** @type {HTMLIFrameElement} */ (
      document.getElementById('svGoogleIframe')
    );
    const googleLink = /** @type {HTMLAnchorElement} */ (
      document.getElementById('svGoogleLink')
    );
    const mapillaryExtLink = /** @type {HTMLAnchorElement} */ (
      document.getElementById('svMapillaryExtLink')
    );
    const coordsEl = document.getElementById('svModalCoords');
    const titleEl = document.getElementById('streetviewModalTitle');

    if (!modal || !mapillaryIframe) return;

    // Resolve heading defensively to a finite number
    let cleanHeading = 0;
    if (typeof heading === 'number' && !isNaN(heading) && isFinite(heading)) {
      cleanHeading = heading;
    } else if (typeof heading === 'string') {
      const parsed = parseFloat(heading);
      if (!isNaN(parsed) && isFinite(parsed)) cleanHeading = parsed;
    }

    // Store coords and heading for tab switching
    this._svLat = lat;
    this._svLon = lon;
    this._svHeading = cleanHeading;

    titleEl.textContent = label
      ? `Street-Level View — ${label}`
      : 'Street-Level View';
    coordsEl.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

    // Set Google Maps external link (fallback) using viewpoint API to support heading orientation
    googleLink.href =
      'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' +
      lat +
      ',' +
      lon +
      '&heading=' +
      cleanHeading.toFixed(0);

    // Set Mapillary external link
    mapillaryExtLink.href = `https://www.mapillary.com/app/?lat=${lat}&lng=${lon}&z=18`;

    // Remember what had focus so it can be restored when the modal closes.
    this._svPreviouslyFocused = /** @type {HTMLElement|null} */ (
      document.activeElement
    );

    // Show the modal first so that the browser does not pause/optimise away the iframe loading
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';

    // Set Mapillary embed URL (now loaded while modal is visible)
    mapillaryIframe.src = `https://www.mapillary.com/embed?lat=${lat}&lng=${lon}&z=18`;

    // Reset Google iframe
    if (googleIframe) googleIframe.src = '';

    // Start on Google tab (left)
    this.switchStreetViewTab('google');

    // Restore saved API key into input field
    const keyInput = /** @type {HTMLInputElement} */ (
      document.getElementById('svApiKeyInput')
    );
    const savedKey =
      SafeStorage.get('bioMappingGoogleMapsKey') || this._svApiKey;
    if (keyInput && savedKey) {
      keyInput.value = savedKey;
    }

    // Move keyboard focus into the modal.
    document.getElementById('svTabGoogle')?.focus();
  },

  /**
   * Close the street-level imagery modal overlay.
   */
  closeStreetViewModal() {
    const modal = document.getElementById('streetviewModal');
    const mapillaryIframe = /** @type {HTMLIFrameElement} */ (
      document.getElementById('svIframe')
    );
    const googleIframe = /** @type {HTMLIFrameElement} */ (
      document.getElementById('svGoogleIframe')
    );
    if (modal) modal.style.display = 'none';
    if (mapillaryIframe) mapillaryIframe.src = '';
    if (googleIframe) googleIframe.src = '';
    this._svLat = null;
    this._svLon = null;
    this._svHeading = null;
    document.body.style.overflow = '';
    if (this._svPreviouslyFocused?.isConnected) {
      this._svPreviouslyFocused.focus();
    }
    this._svPreviouslyFocused = null;
  },

  /**
   * Switch between Mapillary (embedded) and Google Street View tabs.
   * If a Google Maps API key is saved, embeds Street View via the free Maps Embed API.
   */
  switchStreetViewTab(tab) {
    const mapillaryTab = document.getElementById('svTabMapillary');
    const googleTab = document.getElementById('svTabGoogle');
    const iframeContainer = document.getElementById('svIframeContainer');
    const googleContainer = document.getElementById('svGoogleContainer');
    const googleIframeContainer = document.getElementById(
      'svGoogleIframeContainer',
    );
    const googleIframe = /** @type {HTMLIFrameElement} */ (
      document.getElementById('svGoogleIframe')
    );
    const googleFallback = document.getElementById('svGoogleFallback');
    const mapillaryExtLink = document.getElementById('svMapillaryExtLink');
    const changeKeyBtn = document.getElementById('svChangeKeyBtn');
    const apiKey = SafeStorage.get('bioMappingGoogleMapsKey') || this._svApiKey;

    mapillaryTab.classList.toggle('active', tab === 'mapillary');
    googleTab.classList.toggle('active', tab === 'google');
    iframeContainer.style.display = tab === 'mapillary' ? '' : 'none';
    googleContainer.style.display = tab === 'google' ? '' : 'none';
    if (mapillaryExtLink) {
      mapillaryExtLink.style.display = tab === 'mapillary' ? '' : 'none';
    }
    if (changeKeyBtn) {
      changeKeyBtn.style.display = tab === 'google' && apiKey ? '' : 'none';
    }

    if (tab === 'google' && this._svLat != null && this._svLon != null) {
      if (apiKey) {
        googleIframeContainer.style.display = '';
        googleFallback.style.display = 'none';

        const cleanHeading = this._svHeading || 0;

        const embedUrl =
          'https://www.google.com/maps/embed/v1/streetview?key=' +
          encodeURIComponent(apiKey) +
          '&location=' +
          this._svLat +
          ',' +
          this._svLon +
          '&heading=' +
          cleanHeading.toFixed(0) +
          '&pitch=0&fov=90';

        // Defer setting the source to allow the browser layout engine to paint
        // the newly visible iframe container first. This resolves lazy-loading deferrals in modern browsers.
        setTimeout(() => {
          googleIframe.src = embedUrl;
        }, 0);
      } else {
        googleIframeContainer.style.display = 'none';
        googleFallback.style.display = '';
        googleIframe.src = '';
      }
    }
  },

  /**
   * Bring the key box back in place of the embedded view, so a wrong key can be
   * put right: the page can't tell that Google refused one. The Google tab, or
   * saving, goes back to the view.
   */
  changeGoogleMapsKey() {
    const input = /** @type {HTMLInputElement} */ (
      document.getElementById('svApiKeyInput')
    );
    document.getElementById('svGoogleIframeContainer').style.display = 'none';
    document.getElementById('svGoogleFallback').style.display = '';
    document.getElementById('svChangeKeyBtn').style.display = 'none';
    input.focus();
    input.select();
  },

  /**
   * Save the Google Maps API key from the input field to localStorage.
   */
  saveGoogleMapsKey() {
    const input = /** @type {HTMLInputElement} */ (
      document.getElementById('svApiKeyInput')
    );
    if (!input) return;
    const key = input.value.trim();
    if (key) {
      this._svApiKey = key;
      SafeStorage.set('bioMappingGoogleMapsKey', key);
      this.switchStreetViewTab('google');
    }
  },
};
