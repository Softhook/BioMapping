// Copyright (c) 2026 Christian Nold
// Licensed under the Bio Mapping Community Licence 1.0.
// See LICENCE.md in the project root for terms.

/**
 * GSRTrackManager — the sidebar track list: drawing each row, the integrity
 * icon, and renaming. Merged into GSRTrackManager by tracks.mjs; reaches the
 * rest of it through Controllers.trackManager.
 */
import { AppState } from '../core/app_state.mjs';
import { Controllers } from '../core/controllers.mjs';
import { editName } from '../core/name_box.mjs';
import { GSRGlobe3DView } from '../map/globe3d_view.mjs';
import { GSRRenderer } from '../render/renderer.mjs';
import { GSRAnalyzer } from '../signal/analyzer.mjs';
import { buildListRow } from './list_row.mjs';
import { GSRTrackQualityPopup } from './track_quality_popup.mjs';

export const TrackList = {
  /**
   * Small status icon for the CSV integrity bracket (see docs/csv_schema.md
   * and GSRCSVParser._verifyIntegrity). Returns null for files that carry no
   * integrity data at all, so pre-integrity tracks show nothing rather than
   * a scary marker.
   */
  _buildIntegrityMark(track) {
    const info = track.analyzer?.integrity;
    if (!info || info.status === 'none') return null;

    const SPEC = {
      verified: { icon: 'fa-circle-check', label: 'Integrity verified' },
      incomplete: {
        icon: 'fa-triangle-exclamation',
        label: 'Recording did not end cleanly',
      },
      corrupt: { icon: 'fa-circle-xmark', label: 'Integrity check failed' },
    };
    const spec = SPEC[info.status];
    if (!spec) return null;

    const mark = document.createElement('span');
    mark.className = `track-integrity track-integrity-${info.status}`;
    mark.innerHTML = `<i class="fa-solid ${spec.icon}"></i>`;
    mark.title = info.detail ? `${spec.label} — ${info.detail}` : spec.label;
    return mark;
  },

  renderTrackList() {
    const TM = Controllers.trackManager;
    const container = document.getElementById('trackListContainer');
    const listElement = document.getElementById('trackList');
    const dropZone = AppState.dropZone;

    if (AppState.collectiveManager.tracks.length === 0) {
      noLoop();
      container.style.display = 'none';
      dropZone.style.display = 'flex';
      dropZone.classList.remove('compact');

      AppState.analyzer = new GSRAnalyzer();
      AppState.activeTrackId = null;

      Controllers.ui.updatePeaksTable();
      Controllers.ui.updateStatsPanel();
      Controllers.ui.updateDeconvTruncationWarning();
      Controllers.ui?.syncMapPanelForSpatialData?.();

      TM._setExportButtonsDisabled(true);

      if (AppState.mapManager) {
        AppState.mapManager.clearAll();
      }
      if (GSRGlobe3DView?.manager) {
        GSRGlobe3DView.manager.clearAll();
        if (GSRGlobe3DView.els.legend) GSRGlobe3DView.els.legend.innerHTML = '';
      }
      // Nothing is loaded: the OSM overlay outlives clearMap(), so switch it
      // off and clear it too.
      if (Controllers.ui?.syncOsmOverlay) {
        Controllers.ui._osmOverlayOn = false;
        Controllers.ui.syncOsmOverlay();
      }

      const placeholder = document.getElementById('canvasPlaceholder');
      if (placeholder) placeholder.style.display = 'flex';
      GSRRenderer.drawPlaceholder();
      return;
    }

    container.style.display = 'block';
    dropZone.style.display = 'flex';
    dropZone.classList.add('compact');

    listElement.innerHTML = '';

    // Collective and Street views have no selected track: every walk keeps
    // its own settings, and clicking one only zooms the map to it.
    // activeTrackId still records the walk Single view shows.
    const collective =
      AppState.viewMode === 'collective' || AppState.viewMode === 'street';

    AppState.collectiveManager.tracks.forEach((track) => {
      const isEditing = !collective && track.id === AppState.activeTrackId;

      const badge = document.createElement('span');
      badge.className = 'track-color-badge';
      badge.style.backgroundColor = track.color;
      badge.title = 'Click to pin track details';
      badge.setAttribute('role', 'button');
      badge.setAttribute('aria-label', `Track details for ${track.name}`);
      badge.tabIndex = 0;

      const row = buildListRow({
        what: 'track',
        icon: badge,
        hint: collective
          ? 'Click to zoom the map to this walk'
          : 'Click to analyse and tweak',
        onOpen: () => {
          if (collective) TM.zoomToTrack(track.id);
          else TM.switchActiveTrack(track.id);
        },
        onRename: () => {
          GSRTrackQualityPopup.hide();
          editName(row.name, track.name, (typed) => {
            track.name = typed || track.name;
            row.name.textContent = track.name;
          });
        },
        onRemove: () => TM.deleteTrack(track.id),
      });
      const li = row.el;
      li.classList.toggle('active', isEditing);
      li.dataset.trackId = track.id;
      row.name.textContent = track.name;
      const a = track.analyzer;
      const hasClock = a.recordingStartTime && a.recordingStartTime >= 86400;
      row.meta.textContent = hasClock
        ? `${a.formatDateUK(0)}, ${a.formatTimeOnly(0)}`
        : '';
      const integrityMark = TM._buildIntegrityMark(track);
      if (integrityMark) row.actions.before(integrityMark);

      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        if (listElement.querySelector('.name-box')) return;
        GSRTrackQualityPopup.togglePin(track, li);
      });
      badge.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (listElement.querySelector('.name-box')) return;
        GSRTrackQualityPopup.togglePin(track, li);
      });
      li.addEventListener('mouseenter', () => {
        // Not over a name that is being typed.
        if (listElement.querySelector('.name-box')) return;
        GSRTrackQualityPopup.show(track, li);
      });
      li.addEventListener('mouseleave', () => {
        GSRTrackQualityPopup.hideHover();
      });

      listElement.appendChild(li);
    });
  },
};
