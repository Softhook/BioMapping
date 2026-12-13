/**
 * GSRUI — road-arousal profile table. Merged into GSRUI by ui.mjs.
 *
 * Renders the walking-environment reactivity table, honest bar chart,
 * plain-English summary, and collapsible statistical details from the
 * environmental dashboard's road-profile data.
 */
import { AppState } from '../core/app_state.mjs';
import { GSRNotices } from '../core/notices.mjs';
import { RoadTypes } from '../osm/road_types.mjs';
import { toggleSortState, updateSortHeaders } from './table_sort.mjs';

// Road classes come from OSM tags or an imported CSV — escape before innerHTML.
const esc = (s) => GSRNotices.escapeHtml(s);

// Under 30 s of walking (or a 95% CI wider than half the mean) is too brief or
// noisy to compare confidently against long stretches.
const BRIEF_TIME_S = 30;
const isBriefRow = (p) => p.timeSpent < BRIEF_TIME_S;
const isRoughRow = (p) =>
  !isBriefRow(p) &&
  (p.effSamples < 5 || (p.meanPhasic > 0 && p.ciPhasic > p.meanPhasic * 0.5));

const CHART_METRICS = {
  meanPhasic: {
    title: 'Mean Phasic Arousal by Street Environment',
    value: (p) => p.meanPhasic ?? 0,
    format: (p) => `${(p.meanPhasic ?? 0).toFixed(3)} μS`,
    showTime: true,
  },
  meanTonic: {
    title: 'Mean Tonic by Street Environment',
    value: (p) => p.meanTonic ?? 0,
    format: (p) => `${(p.meanTonic ?? 0).toFixed(3)} μS`,
    showTime: true,
  },
  peakRate: {
    title: 'Peak Rate by Street Environment',
    value: (p) => p.peakRate ?? 0,
    format: (p) => `${(p.peakRate ?? 0).toFixed(1)} / min`,
    showTime: true,
  },
  timeSpent: {
    title: 'Time Spent by Street Environment',
    value: (p) => p.timeSpent ?? 0,
    format: (p, totalTime) => {
      const pct =
        totalTime > 0 ? Math.round(((p.timeSpent ?? 0) / totalTime) * 100) : 0;
      return `${RoadTypes.formatDuration(p.timeSpent ?? 0)} <span class="road-bar-time">(${pct}%)</span>`;
    },
    showTime: false,
  },
};

export const RoadProfileUI = {
  /**
   * Sort the Road Arousal table by a column key ('name'|'timeSpent'|'peakRate'|'meanPhasic'|'meanTonic').
   * Clicking a numeric column also switches the bar chart underneath to that metric.
   */
  sortRoadArousalTable(col) {
    if (
      !toggleSortState('roadSortColumn', 'roadSortDirection', col, (c) =>
        c === 'name' ? 'asc' : 'desc',
      )
    ) {
      return;
    }
    if (Object.hasOwn(CHART_METRICS, col)) {
      AppState.roadChartMetric = col;
    }
    const cacheTarget = this.getEnvCacheTarget();
    if (cacheTarget?._cachedEnvStats) {
      const stats = cacheTarget._cachedEnvStats;
      this.renderRoadProfile(stats.roadProfile, stats.roadComparison);
    }
  },

  /**
   * Update header icons and classes on roadArousalTable according to active sort state.
   */
  updateRoadArousalTableSortHeaders() {
    updateSortHeaders(
      'roadArousalTable',
      AppState.roadSortColumn || 'meanPhasic',
      AppState.roadSortDirection || 'desc',
    );
  },

  /**
   * Render cached road profile stats to HTML.
   */
  renderRoadProfile(profile, comparison) {
    const roadBody = document.querySelector('#roadArousalTable tbody');
    const roadChart = document.getElementById('roadBarChartContainer');
    if (!roadBody || !roadChart) return;

    roadBody.innerHTML = '';
    roadChart.innerHTML = '';

    const displayProfile = profile.slice();
    if (AppState.roadSortColumn) {
      const col = AppState.roadSortColumn;
      const dir = AppState.roadSortDirection === 'desc' ? -1 : 1;
      displayProfile.sort((a, b) => {
        if (col === 'name') {
          return dir * (a.name || '').localeCompare(b.name || '');
        }
        const valA = a[col] ?? 0;
        const valB = b[col] ?? 0;
        return dir * (valA - valB);
      });
    }

    const totalTime = profile.reduce((s, p) => s + (p.timeSpent || 0), 0);
    const activeMetricKey = Object.hasOwn(
      CHART_METRICS,
      AppState.roadSortColumn,
    )
      ? AppState.roadSortColumn
      : Object.hasOwn(CHART_METRICS, AppState.roadChartMetric)
        ? AppState.roadChartMetric
        : 'meanPhasic';
    const chartMetric = CHART_METRICS[activeMetricKey];
    const headingEl = document.getElementById('roadChartHeading');
    if (headingEl) headingEl.textContent = chartMetric.title;

    const maxChartVal =
      displayProfile.length > 0
        ? Math.max(
            ...displayProfile.map((p) => Math.max(0, chartMetric.value(p))),
          )
        : 1.0;

    displayProfile.forEach((p) => {
      const fmt = (v) => v.toFixed(3);
      const dur = RoadTypes.formatDuration(p.timeSpent);
      const pct =
        totalTime > 0 ? Math.round((p.timeSpent / totalTime) * 100) : 0;
      const brief = isBriefRow(p);
      const rough = isRoughRow(p);
      const limited = brief || rough;

      const tip = RoadTypes.tierTooltip(p);
      const hasDetail = Boolean(p.description || p.breakdown?.length);
      const nameStyle = hasDetail
        ? 'font-weight: 500; border-bottom: 1px dotted var(--text-muted); cursor: help;'
        : 'font-weight: 500;';

      let badgeHtml = '';
      if (brief) {
        badgeHtml = `<span class="road-badge" title="Only ${esc(dur)} spent here — treat as a rough guide">brief</span>`;
      } else if (rough) {
        badgeHtml = `<span class="road-badge" title="High spread across ~${p.effSamples} independent moments (±${fmt(p.ciPhasic)} μS) — treat as a rough guide">rough</span>`;
      }

      const timeTip = `${p.timeSpent} s total (~${p.effSamples} independent moments)`;
      const phasicTip = `95% confidence range: ±${fmt(p.ciPhasic)} μS · SD: ${fmt(p.stdPhasic)} μS`;
      const tonicTip = `95% confidence range: ±${fmt(p.ciTonic)} μS`;

      const tr = document.createElement('tr');
      if (limited) tr.className = 'road-row-limited';
      tr.innerHTML = `
        <td><span style="${nameStyle}" title="${esc(tip)}">${esc(p.name)}</span>${badgeHtml}</td>
        <td title="${esc(timeTip)}">${esc(dur)}<span class="road-meta">${pct}%</span></td>
        <td title="Arousal peaks per minute">${p.peakRate.toFixed(1)} / min</td>
        <td title="${esc(phasicTip)}">${fmt(p.meanPhasic)} μS</td>
        <td title="${esc(tonicTip)}">${fmt(p.meanTonic)} μS</td>
      `;
      roadBody.appendChild(tr);

      const barRow = document.createElement('div');
      barRow.className = limited ? 'road-bar-row is-limited' : 'road-bar-row';
      barRow.title = limited
        ? `${tip}\n(Limited data: ${dur} — shown faded)`
        : tip;
      const barVal = Math.max(0, chartMetric.value(p));
      const percent = maxChartVal > 0 ? (barVal / maxChartVal) * 100 : 0;
      const valHtml = chartMetric.showTime
        ? `${chartMetric.format(p, totalTime)} <span class="road-bar-time">· ${esc(dur)}</span>`
        : chartMetric.format(p, totalTime);
      barRow.innerHTML = `
        <div class="road-bar-label" title="${esc(tip)}">${esc(p.name)}</div>
        <div class="road-bar-track">
          <div class="road-bar-fill" style="width: ${percent}%;"></div>
        </div>
        <div class="road-bar-val">${valHtml}</div>
      `;
      roadChart.appendChild(barRow);
    });

    this.updateRoadArousalTableSortHeaders();

    // ── Plain-English summary ───────────────────────────────────────────
    const interpretEl = document.getElementById('roadInterpretationText');
    if (interpretEl && profile.length > 0) {
      const sorted = [...profile].sort((a, b) => b.meanPhasic - a.meanPhasic);
      const highest = sorted[0];
      const lowest = sorted[sorted.length - 1];
      const lines = [];

      if (highest !== lowest) {
        // A percentage only means something against a positive baseline: a
        // zero or negative mean (e.g. unclamped cvxEDA phasic) would give
        // "Infinity%" or a nonsense figure, so fall back to the gap in μS.
        const gap =
          lowest.meanPhasic > 0
            ? `${(((highest.meanPhasic - lowest.meanPhasic) / lowest.meanPhasic) * 100).toFixed(0)}% higher`
            : `${(highest.meanPhasic - lowest.meanPhasic).toFixed(3)} μS higher`;
        lines.push(
          `<strong>${esc(highest.name)}</strong> had the highest phasic arousal ` +
            `(${highest.meanPhasic.toFixed(3)} μS, ${highest.peakRate.toFixed(1)} peaks/min) — ` +
            `<strong>${gap}</strong> than <strong>${esc(lowest.name)}</strong> ` +
            `(${lowest.meanPhasic.toFixed(3)} μS, ${lowest.peakRate.toFixed(1)} peaks/min).`,
        );
      } else {
        lines.push(
          `Your walk was almost entirely in <strong>${esc(highest.name)}</strong> ` +
            `(${RoadTypes.formatDuration(highest.timeSpent)}, ${highest.peakRate.toFixed(1)} peaks/min), ` +
            `so there isn't another street type to compare it against.`,
        );
      }

      if (comparison && isFinite(comparison.pAdj)) {
        if (comparison.pAdj < 0.05) {
          if (comparison.nWalks > 1) {
            lines.push(
              `This difference holds up across your ${comparison.nWalks} walks, suggesting a consistent pattern rather than random noise.`,
            );
          } else {
            lines.push(
              `That's a clear gap on this walk, though a single walk can reflect specific moments (a loud siren, a steep hill, or a conversation) as much as the street itself.`,
            );
          }
        } else {
          lines.push(
            `This difference is small compared with the variation along the route — it could easily be chance, so treat the ranking as a rough guide.`,
          );
        }
      }

      const limitedRows = profile.filter((p) => isBriefRow(p) || isRoughRow(p));
      if (limitedRows.length > 0) {
        lines.push(
          `Limited time or high spread on ${limitedRows
            .map(
              (p) =>
                `<strong>${esc(p.name)}</strong> (${RoadTypes.formatDuration(p.timeSpent)})`,
            )
            .join(', ')} — treat those figures as rough estimates.`,
        );
      }

      interpretEl.innerHTML = lines.join('</p><p style="margin: 6px 0 0 0;">');
    } else if (interpretEl) {
      interpretEl.textContent = 'No street-environment data to summarise.';
    }

    // ── Collapsible statistical details for researchers ─────────────────
    const statsEl = document.getElementById('roadStatsDetails');
    if (statsEl) {
      if (comparison && isFinite(comparison.pAdj)) {
        const fmtP = (v) =>
          v < 0.001 ? 'p &lt; 0.001' : `p = ${v.toFixed(3)}`;
        const selNote =
          comparison.nGroups > 2
            ? ` (Bonferroni-adjusted for the widest gap among ${comparison.nGroups} tiers; raw ${fmtP(comparison.p)})`
            : '';
        statsEl.innerHTML =
          `<strong>Highest vs. lowest tier:</strong> Welch <em>t</em>-test on walk-aware effective standard errors gives ` +
          `${fmtP(comparison.pAdj)}, <em>t</em> = ${comparison.t.toFixed(2)}, df ≈ ${comparison.df.toFixed(0)}${selNote}.`;
      } else {
        statsEl.textContent =
          'At least two street environments with 5 s or more of data are needed for a statistical comparison.';
      }
    }

    if (profile.length === 0) {
      roadBody.innerHTML =
        '<tr><td colspan="5" class="empty-row">No street types with enough data to profile.</td></tr>';
    }
  },
};
