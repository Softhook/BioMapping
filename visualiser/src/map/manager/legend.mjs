/**
 * GSRMapManager — the bottom-right map legend (one link of the class chain
 * in map/map.mjs).
 *
 * `_initLegend()` mounts an L.Control; `updateLegend()` rewrites its inner HTML
 * from `buildLegendHtml()`, which reads the current colouring metric / data
 * range / view mode off instance state (this.activeColoringMetric,
 * this._legendMinVal / _legendMaxVal / _legendUniqueVals,
 * this._collectiveTopographySource / _collectiveNormalised,
 * this.showRFFluid / rfFluidRenderer / hasRfData). `buildLegendHtml()` is
 * also called by GSRGlobe3DView._updateLegend (globe3d_view.mjs) so the 3D
 * globe shows the same legend.
 */
import { AppState } from '../../core/app_state.mjs';
import { GSR_CONST } from '../../core/constants.mjs';
import { RoadTypes } from '../../osm/road_types.mjs';
import { ResponseDynamics } from '../../signal/response_dynamics.mjs';
import { DEFAULT_GRADIENT, Gradients } from '../gradients.mjs';
import { MapColors } from '../map_colors.mjs';
import { GSRMapViewport } from './viewport.mjs';

const TWO_STOP_METRICS = new Set([
  'greenPct',
  'distWater',
  'distGreen',
  'canopyPct',
  'treeDensity',
  'em_fog',
]);

/**
 * GSRMapManager: the whole class chain, for calls to methods that later links define.
 * @import { GSRMapManager } from '../map.mjs'
 */

/**
 * Formatter for a legend's end values: one precision for both ends, picked
 * from the larger magnitude, so a scale never reads "0.000 … 4.8". `finer`
 * gives small numbers a second decimal, for a middle value that would
 * otherwise round to the same as an end.
 */
function rangeFormatter(minV, maxV, fixedDecimals, finer = false) {
  const mag = Math.max(Math.abs(minV), Math.abs(maxV));
  const decimals =
    fixedDecimals ??
    (mag >= 100 ? 0 : mag >= 1 ? (finer && mag < 10 ? 2 : 1) : 3);
  return (v) => v.toFixed(decimals);
}

/**
 * Display unit for a single-walk colouring metric, or '' when it has none
 * (NDVI, HDOP, counts). Shown once, after the legend's max value.
 */
function metricUnit(metric) {
  if (metric === 'gsr') return 'μS';
  if (metric === 'motionEffort') return 'mg';
  if (metric === 'greenPct' || metric === 'canopyPct') return '%';
  const graphUnit = GSR_CONST.LOWER_GRAPH_MODES[metric]?.unit;
  if (graphUnit) return graphUnit;
  const envMetric = [
    ...GSR_CONST.OSM_METRICS,
    ...GSR_CONST.SATELLITE_METRICS,
  ].find((m) => m.key === metric);
  return envMetric?.unit && envMetric.unit !== 'index' ? envMetric.unit : '';
}

/**
 * Display unit for a Collective surface. With Normalise Tracks on, a value is
 * how far it is above or below that walk's own usual level (a z-score), no
 * longer an amount in μS or peaks a minute.
 * @param {string} source - a GSR_CONST.TOPOGRAPHY_SOURCES key
 * @param {boolean} normalised
 */
export function topographyUnit(source, normalised) {
  const unit = GSR_CONST.TOPOGRAPHY_SOURCES[source]?.unit ?? 'μS';
  return normalised && unit ? 'z' : unit;
}

/** Append a unit to a legend end value ('%' hugs the number, others spaced). */
function withUnit(text, unit) {
  if (!unit) return text;
  return unit === '%' ? text + unit : `${text} ${unit}`;
}

/**
 * The values under a gradient bar: its two ends, and between them the reading
 * at the middle colour when the steps aren't equal. "≤" and "+" mark an end
 * that readings beyond it share.
 * @param {import('../color_spreads.mjs').ColorScale|null} scale
 * @param {number} minV
 * @param {number} maxV
 * @param {string} unit
 * @param {number} [decimals]
 */
function scaleLabels(scale, minV, maxV, unit, decimals) {
  const fmt = rangeFormatter(
    scale ? scale.low : minV,
    scale ? scale.high : maxV,
    decimals,
    !!scale,
  );
  if (!scale) return [fmt(minV), withUnit(fmt(maxV), unit)];
  return [
    (scale.cutLow ? '≤' : '') + fmt(scale.low),
    fmt(scale.mid),
    withUnit(fmt(scale.high) + (scale.cutHigh ? '+' : ''), unit),
  ];
}

function barHtml(title, gradient, labels) {
  const middle = labels.length === 3 ? ' with-middle' : '';
  return `
        <div class="legend-title">${title}</div>
        <div class="legend-scale">
          <div class="legend-gradient" style="background:${gradient}"></div>
          <div class="legend-labels${middle}">${labels.map((l) => `<span>${l}</span>`).join('')}</div>
        </div>`;
}

export class GSRMapLegend extends GSRMapViewport {
  /**
   * Initialise the Leaflet legend control in the bottom-right corner.
   */
  _initLegend() {
    const LegendControl = L.Control.extend({
      onAdd: () => {
        const div = L.DomUtil.create('div', 'map-legend');
        div.style.display = 'none'; // shown by updateLegend() once there is data
        div.innerHTML =
          '<div class="legend-title">GSR Signal</div><div class="legend-scale"><div class="legend-gradient" style="background: linear-gradient(90deg, hsl(120,90%,50%), hsl(60,90%,50%), hsl(0,90%,50%));"></div><div class="legend-labels"><span>Low</span><span>High</span></div></div>';
        return div;
      },
    });
    this._legendControl = new LegendControl({ position: 'bottomright' });
    this._legendControl.addTo(this.map);
  }

  /**
   * Update the legend to reflect the current colouring metric and data range.
   */
  updateLegend() {
    if (!this._legendControl) return;
    const el = this._legendControl.getContainer();
    if (!el) return;
    el.innerHTML = this.buildLegendHtml();
    // Nothing to explain on an empty map or when active walk(s) have no GPS.
    const hasGps = (a) =>
      !!a && (a.hasSpatialData || a.raw?.some((d) => d.hasGps));
    const hasData =
      AppState.viewMode === 'collective'
        ? (AppState.collectiveManager?.getActiveTracks?.() ?? []).some((t) =>
            hasGps(t.analyzer),
          )
        : hasGps(AppState.analyzer);
    el.style.display = hasData ? '' : 'none';
  }

  /**
   * Build the legend's inner HTML for the current colouring metric / data range /
   * view mode. Split out of updateLegend() so the 3D globe can render the exact
   * same legend (see globe3d_view.mjs _updateLegend).
   * @returns {string}
   */
  buildLegendHtml() {
    const isCollective = AppState.viewMode === 'collective';
    let html = '';

    if (isCollective) {
      const { _collectiveTopographySource, _collectiveNormalised } =
        /** @type {GSRMapManager} */ (/** @type {unknown} */ (this));
      const topoSource = _collectiveTopographySource || 'phasic';
      const title =
        GSR_CONST.TOPOGRAPHY_SOURCES[topoSource]?.label || 'Topography';
      const unit = topographyUnit(topoSource, _collectiveNormalised);

      html = barHtml(
        title,
        Gradients.css(this.gradient),
        scaleLabels(
          this._legendScale,
          this._legendMinVal,
          this._legendMaxVal,
          unit,
        ),
      );
    } else {
      const metric = this.activeColoringMetric || 'gsr';

      // OSM entries (roadClass..amenityCount) come from the shared
      // GSR_CONST.OSM_METRICS table (constants.mjs) — single source of truth
      // for the key<->field<->label mapping, also used by GSRMapBase's
      // _getMetricKey() and the correlation dashboard.
      const metricNames = {
        gsr: 'GSR Signal',
        phasic: 'Phasic (SCR)',
        tonic: 'Tonic (SCL)',
        peakDensity: 'Peak Density',
        phasicAUC: `Phasic AUC${AppState.analyzer?.phasicAUCIsISCR ? ' (ISCR)' : ''}`,
        arousalIndex: 'Arousal Index',
        triIndex: 'Tri Index',
        edasymp: 'EDASymp',
        responseDynamics: 'Rise Speed',
        motionEffort: 'Physical Effort (MAD)',
        em_fog: 'EM Fog Index (0-100)',
        hdopQuality: 'GPS Accuracy (HDOP)',
      };
      GSR_CONST.OSM_METRICS.forEach((m) => {
        metricNames[m.key] = m.label;
      });
      if (GSR_CONST.SATELLITE_METRICS) {
        GSR_CONST.SATELLITE_METRICS.forEach((m) => {
          metricNames[m.key] = m.label;
        });
      }

      const title = metricNames[metric] || metric;

      if (metric === 'roadClass') {
        const allRoadLabels = MapColors.ROAD_COLORS;
        html = `<div class="legend-title">${title}</div><div class="legend-swatches">`;
        let count = 0;
        for (const [name, color] of Object.entries(allRoadLabels)) {
          if (this._legendUniqueVals && !this._legendUniqueVals.has(name))
            continue;
          const label = RoadTypes.label(name);
          const tier = RoadTypes.tierFor(name);
          const tip = tier?.description
            ? `OSM: ${name} · ${tier.label} — ${tier.description}`
            : `OSM: ${name}`;
          html += `<div class="legend-swatch-row" title="${tip}"><span class="legend-swatch" style="background:${color}"></span>${label}</div>`;
          count++;
        }
        if (count === 0)
          html +=
            '<div class="legend-swatch-row" style="color:#999">No data</div>';
        html += '</div>';
      } else if (metric === 'inPark') {
        const hasYes = this._legendUniqueVals?.has(1);
        const hasNo = this._legendUniqueVals?.has(0);
        const yesColor = MapColors.getColorForMetric('inPark', 1, 0, 1);
        html = `<div class="legend-title">${title}</div><div class="legend-swatches">`;
        if (hasYes)
          html += `<div class="legend-swatch-row"><span class="legend-swatch" style="background:${yesColor}"></span>Yes</div>`;
        if (hasNo)
          html +=
            '<div class="legend-swatch-row"><span class="legend-swatch" style="background:#666666"></span>No</div>';
        if (!hasYes && !hasNo)
          html +=
            '<div class="legend-swatch-row" style="color:#999">No data</div>';
        html += '</div>';
      } else if (metric === 'responseDynamics') {
        html = `<div class="legend-title">${title}</div><div class="legend-swatches">`;
        for (const band of ResponseDynamics.BANDS) {
          html += `<div class="legend-swatch-row"><span class="legend-swatch" style="background:${band.color}"></span>${band.label}</div>`;
        }
        html += '</div>';
      } else {
        // Continuous metrics — build gradient bar
        const sampleMetric =
          MapColors.getColorForMetric(metric, 0, 0, 1) === '#666666'
            ? 'gsr'
            : metric;
        const stops = TWO_STOP_METRICS.has(sampleMetric) ? [0, 1] : [0, 0.5, 1];
        const ownColours = `linear-gradient(90deg, ${stops
          .map((t) =>
            MapColors.getColorForMetric(sampleMetric, t, 0, 1).replace(
              /\s+/g,
              '',
            ),
          )
          .join(', ')})`;
        const chosen =
          MapColors.CHOICE_METRICS.has(metric) &&
          this.gradient !== DEFAULT_GRADIENT;

        // EDASymp is µS² (band power ~0.001–0.08), so it needs more decimals
        // than the 3-decimal fallback to not round the whole range to a
        // couple of coarse steps.
        const labels = scaleLabels(
          this._legendScale,
          this._legendMinVal,
          this._legendMaxVal,
          metricUnit(metric),
          metric === 'edasymp' ? 4 : undefined,
        );
        // The title already says HDOP, so the ends only need best/worst.
        if (metric === 'hdopQuality') {
          labels[0] += ' (best)';
          labels[1] += ' (worst)';
        }
        html = barHtml(
          title,
          chosen ? Gradients.css(this.gradient) : ownColours,
          labels,
        );
      }
    }

    // Append RF Fluid Legend if active and active track has RF data:
    if (this.showRFFluid && this.rfFluidRenderer && this.hasRfData) {
      const rfMode = this.rfFluidRenderer.options.mode;
      const rfBands = [
        {
          key: '815',
          color: '#ff0000',
          triLabel: '815 MHz (LTE)',
          singleLabel: '815 MHz Active',
        },
        {
          key: '868',
          color: '#00ff00',
          triLabel: '868 MHz (Grid)',
          singleLabel: '868 MHz Active',
        },
        {
          key: '915',
          color: '#0000ff',
          triLabel: '915 MHz (ISM)',
          singleLabel: '915 MHz Active',
        },
      ];
      const swatchRow = (color, label) => `
            <div class="legend-swatch-row">
              <span class="legend-swatch" style="background:${color}; border-radius:3px;"></span>
              ${label}
            </div>`;
      const singleBand = rfBands.find((b) => b.key === rfMode);
      let rfHtml = '';
      if (rfMode === 'triband') {
        rfHtml = `
          <hr style="margin: 8px 0; border: 0; border-top: 1px dashed #ccc;" />
          <div class="legend-title" style="margin-bottom: 6px;">RF Fluid (Tri-Band)</div>
          <div class="legend-swatches">${rfBands.map((b) => swatchRow(b.color, b.triLabel)).join('')}
          </div>`;
      } else if (singleBand) {
        rfHtml = `
          <hr style="margin: 8px 0; border: 0; border-top: 1px dashed #ccc;" />
          <div class="legend-title" style="margin-bottom: 6px;">RF Fluid (${singleBand.key} MHz)</div>
          <div class="legend-swatches">${swatchRow(singleBand.color, singleBand.singleLabel)}
          </div>`;
      } else if (rfMode === 'fog') {
        rfHtml = `
          <hr style="margin: 8px 0; border: 0; border-top: 1px dashed #ccc;" />
          <div class="legend-title" style="margin-bottom: 6px;">EM Fog Intensity</div>
          <div class="legend-scale">
            <div class="legend-gradient" style="background: linear-gradient(90deg, #0000ff, #ff0000);"></div>
            <div class="legend-labels"><span>Low</span><span>High</span></div>
          </div>`;
      }
      html += rfHtml;
    }

    return html;
  }
}
