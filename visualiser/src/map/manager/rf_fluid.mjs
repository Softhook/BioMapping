/**
 * GSRMapManager — RF Fluid overlay control (one link of the class chain in
 * map/map.mjs).
 *
 * Thin control surface over this.rfFluidRenderer (RFFluidRenderer) plus the
 * #btnToggleRFFluid / #rfFluidMode DOM controls: blank the canvas on clear,
 * enable/disable + re-sync the button for the active view, and the two
 * show/mode setters the UI calls. Own the show/hide state
 * (this.showRFFluid / this.hasRfData). updateLegend() is inherited from
 * manager/legend.mjs.
 */
import { GSRMapOsm } from './osm.mjs';

export class GSRMapRfFluid extends GSRMapOsm {
  /**
   * Clear the RF fluid canvas — shared by clearMap() and clearCollectiveLayers()
   * so the two "which layers am I clearing" branches can't drift apart and
   * leave one of them holding stale RF data (see clearAll()).
   *
   * Uses clear() rather than setData([], null): clearMap()/clearCollectiveLayers()
   * run at the START of every render pass (renderData()/renderCollectiveData()),
   * which then immediately calls setData()/setDataForTracks() again with the real
   * per-track data a few lines later in the same synchronous pass. setData([], null)
   * would prune RFFluidRenderer's per-track fan-cast cache via that empty
   * call's own active-track-set bookkeeping, forcing every track to recompute right
   * after — defeating the cache on every single re-render. clear() only blanks the
   * visible canvas; the fan cache survives until the real setData call right after.
   */
  _clearRfFluid() {
    if (this.rfFluidRenderer) {
      this.rfFluidRenderer.clear();
    }
  }

  /**
   * Show the RF band dropdown only while the active view has RF data and the
   * RF overlay is switched on.
   */
  _syncRfModeVisibility() {
    const rfFluidMode = document.getElementById('rfFluidMode');
    if (!rfFluidMode) return;
    if (!this.hasRfData) {
      rfFluidMode.setAttribute('disabled', 'disabled');
    } else {
      rfFluidMode.removeAttribute('disabled');
    }
    rfFluidMode.hidden = !(this.hasRfData && this.showRFFluid);
  }

  /**
   * Enable/disable the RF Fluid toggle button + mode select for the active
   * view (single-track or collective). Shared so collective mode doesn't
   * leave the button stuck disabled from whatever the last single-track
   * render happened to set it to.
   */
  _updateRfFluidButtonState(hasRf) {
    this.hasRfData = hasRf;
    const btnToggleRFFluid = document.getElementById('btnToggleRFFluid');
    if (btnToggleRFFluid) {
      if (!hasRf) {
        btnToggleRFFluid.classList.remove('active');
        btnToggleRFFluid.setAttribute('disabled', 'disabled');
        btnToggleRFFluid.title = 'No radio frequency data in active track';
        if (this.rfFluidRenderer) {
          this.rfFluidRenderer.setVisible(false);
        }
      } else {
        btnToggleRFFluid.removeAttribute('disabled');
        btnToggleRFFluid.title =
          'Toggle static ray-casted 3-frequency RF fluid background';
        // Re-sync the button's pressed state (and the renderer's visibility)
        // to the real RF-fluid toggle. Without this, a no-RF track earlier
        // cleared the button's 'active' class while showRFFluid stayed true
        // (and the renderer stayed visible), so a later RF render — e.g. a
        // collective view where one track has RF data — drew the fluid behind
        // an "unpressed" button with no way to turn it off.
        btnToggleRFFluid.classList.toggle('active', !!this.showRFFluid);
        if (this.rfFluidRenderer) {
          this.rfFluidRenderer.setVisible(!!this.showRFFluid);
        }
      }
    }
    this._syncRfModeVisibility();
  }

  toggleRFFluid(show) {
    this.showRFFluid = show !== undefined ? show : !this.showRFFluid;
    if (this.rfFluidRenderer) {
      this.rfFluidRenderer.setVisible(this.showRFFluid);
    }
    this._syncRfModeVisibility();
    this.updateLegend();
    return this.showRFFluid;
  }

  setRFFluidMode(mode) {
    if (this.rfFluidRenderer) {
      this.rfFluidRenderer.setMode(mode);
    }
    this.updateLegend();
  }
}
