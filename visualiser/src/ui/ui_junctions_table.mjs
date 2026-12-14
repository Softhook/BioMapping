/**
 * GSRUI — junction turn-vs-straight contrast table & visual cards.
 * Merged into GSRUI by ui.mjs.
 */
import { AppState } from '../core/app_state.mjs';
import { JunctionResponse } from '../gps/junction_response.mjs';
import { toggleSortState, updateSortHeaders } from './table_sort.mjs';

/**
 * @typedef {{passages?: Array<*>, overview?: Array<*>, responses?: Array<*>,
 *   comparison?: Array<*>, tracksNeedingGeoms?: number}} JunctionStats
 *   The environmental dashboard's junction results.
 */

const WINDOW = `${JunctionResponse.WINDOW_S} s`;
const neutralBand = (metric) => (metric === 'peakRate' ? 0.5 : 0.02);
const fmtP = (v) => {
  if (!Number.isFinite(v)) return '—';
  return v < 0.001 ? '< 0.001' : v.toFixed(3);
};

export const JunctionsTableUI = {
  /**
   * Sort the Junctions contrast table by column key.
   */
  sortJunctionsTable(col) {
    if (
      !toggleSortState(
        'junctionSortColumn',
        'junctionSortDirection',
        col,
        (c) =>
          c === 'phase' || c === 'metric' || c === 'pVal' ? 'asc' : 'desc',
      )
    ) {
      return;
    }
    const cacheTarget = this.getEnvCacheTarget();
    if (cacheTarget?._cachedJunctionStats?.stats) {
      this.renderJunctionsTable(cacheTarget._cachedJunctionStats.stats);
    }
  },

  /**
   * Update header icons and classes on junctionsTable according to active sort state.
   */
  updateJunctionsTableSortHeaders() {
    updateSortHeaders(
      'junctionsTable',
      AppState.junctionSortColumn,
      AppState.junctionSortDirection || 'asc',
    );
  },

  /**
   * Overview box: arousal near ANY junction (turn, straight, U-turn or unclear)
   * vs on plain road. Fed by JunctionResponse.compareJunctionVsRoad.
   *
   * @param {JunctionStats} junctionStats
   */
  renderJunctionOverview(junctionStats) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('junctionOverviewBox');
    if (!box) return;
    box.innerHTML = '';
    box.style.display = 'none';
    const rows = junctionStats?.overview || [];
    if (rows.length === 0) return;

    const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '—');
    const labels = {
      meanPhasic: { name: 'Mean Phasic', unit: ' μS', digits: 3 },
      peakRate: { name: 'Peak Rate', unit: ' /min', digits: 2 },
      change: {
        name: 'Change (after − before)',
        unit: ' μS',
        digits: 3,
      },
    };

    const supported = rows.filter((r) => r.verdict === 'supported');
    const suggestive = rows
      .filter((r) => r.verdict === 'suggestive')
      .sort((a, b) => a.p - b.p);
    const first = rows[0];

    // The test needs at least two of each, from walks that have both. Say so
    // plainly instead of showing an empty table and a meaningless p = 1.
    if (first.nJunction < 2 || first.nRoad < 2) {
      const resp = junctionStats?.responses || [];
      const availRoad = resp.filter((r) => r.decision === 'control').length;
      const availJunction = resp.length - availRoad;
      const why =
        availRoad === 0
          ? 'No plain-road spot was found (needs a straight stretch at least 30&nbsp;m from any junction).'
          : availJunction === 0
            ? 'No junction passage has enough clean GSR either side of it.'
            : 'Too few passages of one kind in the same walk to compare.';
      box.innerHTML = `
        <div class="junction-section-kicker">Part 1 · Near any junction vs. plain road</div>
        <div class="junction-insight-headline">
          <i class="fa-solid fa-ban"></i> Can't compare junctions with plain road here
        </div>
        <p class="junction-insight-text">
          ${why} Usable so far: ${availJunction} junction passage(s) and ${availRoad} plain-road spot(s).
        </p>`;
      box.style.display = 'block';
      return;
    }
    const lowPower = Math.min(first.nJunction, first.nRoad) < 30;

    let icon = 'fa-equals';
    let headline = 'No clear difference between junctions and plain road';
    if (supported.length) {
      const r = [...supported].sort((a, b) => a.q - b.q)[0];
      icon = r.diff > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down';
      headline = `Arousal differs near junctions vs. plain road (${supported.length} of ${rows.length} measures)`;
    } else if (suggestive.length) {
      icon = 'fa-circle-question';
      const r = suggestive[0];
      headline = `No clear difference — slight hint of ${r.diff > 0 ? 'higher' : 'lower'} ${labels[r.metric].name.toLowerCase()} near junctions`;
    }
    const powerNote =
      lowPower && !supported.length
        ? ' <strong>Small sample — a null here is not evidence of no effect.</strong>'
        : '';

    const body = rows
      .map((r) => {
        const l = labels[r.metric];
        const badge =
          r.verdict === 'none' || Math.abs(r.diff) <= neutralBand(r.metric)
            ? 'neutral'
            : r.diff > 0
              ? 'higher'
              : 'lower';
        const sign = r.diff > 0 ? '+' : '';
        const chip =
          r.verdict === 'supported'
            ? `<span class="mag-chip mag-strong" title="Supported after multiple-test correction (p=${fmtP(r.p)}, adjusted q=${fmtP(r.q)})">Supported</span>`
            : r.verdict === 'suggestive'
              ? `<span class="mag-chip mag-moderate" title="Uncorrected p=${fmtP(r.p)} &lt; 0.05, but adjusted q=${fmtP(r.q)} &gt;= 0.05 after correcting for ${rows.length} tests">Weak hint</span>`
              : `<span class="mag-chip mag-negligible mag-ns" title="Not statistically reliable (p=${fmtP(r.p)}, adjusted q=${fmtP(r.q)})">No clear difference</span>`;
        return `<tr>
          <td><strong>${l.name}</strong></td>
          <td>${fmt(r.meanJunction, l.digits)}${l.unit}</td>
          <td>${fmt(r.meanRoad, l.digits)}${l.unit}</td>
          <td><span class="junction-diff-badge ${badge}">${Number.isFinite(r.diff) ? `${sign}${r.diff.toFixed(l.digits)}${l.unit}` : '—'}</span></td>
          <td>${chip}</td>
        </tr>`;
      })
      .join('');

    box.innerHTML = `
      <div class="junction-section-kicker">Part 1 · Near any junction vs. plain road</div>
      <div class="junction-insight-headline">
        <i class="fa-solid ${icon}"></i> ${headline}
      </div>
      <p class="junction-insight-text">
        ${first.nJunction} junction passages vs. ${first.nRoad} plain-road spots across ${first.nTracks || 1} walk(s) (±${JunctionResponse.WINDOW_S}&nbsp;s window, walk-centred).${powerNote}
      </p>
      <div class="table-container" style="margin-top: 10px;">
        <table class="peaks-table">
          <thead><tr>
            <th>Metric</th><th>Near junction</th><th>Plain road</th><th>Difference</th><th>Verdict</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>`;
    box.style.display = 'block';
  },

  /**
   * Render cached junction stats to HTML (headline banner, 3 moment cards, and detailed table).
   *
   * @param {JunctionStats} junctionStats
   */
  renderJunctionsTable(junctionStats) {
    if (typeof document === 'undefined') return;

    const tbody = document.querySelector('#junctionsTable tbody');
    const summaryContainer = document.getElementById('junctionSummaryRow');
    const bannerContainer = document.getElementById('junctionInsightBanner');
    const cardsContainer = document.getElementById('junctionCardsGrid');
    if (!tbody) return;

    this.renderJunctionOverview(junctionStats);
    tbody.innerHTML = '';
    if (cardsContainer) cardsContainer.innerHTML = '';
    if (bannerContainer) {
      bannerContainer.innerHTML = '';
      bannerContainer.style.display = 'none';
    }

    const passages = junctionStats?.passages || [];
    const comparison = junctionStats?.comparison || [];

    // Summary counts
    const nTurn = passages.filter((p) => p.decision === 'turn').length;
    const nStraight = passages.filter((p) => p.decision === 'straight').length;
    const nControl = passages.filter((p) => p.decision === 'control').length;
    const nReverse = passages.filter((p) => p.decision === 'reverse').length;
    const nAmbiguous = passages.filter(
      (p) => p.decision === 'ambiguous',
    ).length;

    // Paired junctions: count distinct keys with at least one turn and one straight response
    const byKey = new Map();
    (junctionStats?.responses || []).forEach((r) => {
      if (r.decision === 'turn' || r.decision === 'straight') {
        if (!byKey.has(r.key)) byKey.set(r.key, new Set());
        byKey.get(r.key).add(r.decision);
      }
    });
    // Confident passages that lost their window to clipping / too little GSR.
    const respKey = (r) =>
      r.trackId != null
        ? `${r.trackId}@${r.key}@${r.time}`
        : `${r.key}@${r.time}`;
    const haveResponse = new Set((junctionStats?.responses || []).map(respKey));
    const lost = (dec) =>
      passages.filter(
        (p) => p.decision === dec && !haveResponse.has(respKey(p)),
      ).length;
    const nDroppedTurn = lost('turn');
    const nDroppedStraight = lost('straight');
    const nDroppedControl = lost('control');
    // Turns cluster in dense areas, so they can lose far more windows than
    // straights — which biases who is left to compare.
    const keptFrac = (n, dropped) => (n ? (n - dropped) / n : 1);
    const skewedLoss =
      Math.abs(
        keptFrac(nTurn, nDroppedTurn) - keptFrac(nStraight, nDroppedStraight),
      ) > 0.2;
    let nPaired = 0;
    for (const decs of byKey.values()) {
      if (decs.has('turn') && decs.has('straight')) nPaired++;
    }

    if (summaryContainer) {
      const nDropped = nDroppedTurn + nDroppedStraight + nDroppedControl;
      const nSkippedDir = nReverse + nAmbiguous;
      const nExcluded = nDropped + nSkippedDir;
      const excludedTip = `No clean window: ${nDroppedTurn} of ${nTurn} turns, ${nDroppedStraight} of ${nStraight} straights, ${nDroppedControl} of ${nControl} plain-road spots · ${nSkippedDir} reverse/ambiguous not compared`;
      summaryContainer.innerHTML = `
        <span><strong>Passages:</strong> ${passages.length} total</span>
        <span class="junction-stat-chip turn" title="Turn angle ≥ 40°"><i class="fa-solid fa-arrow-turn-up"></i> ${nTurn} Turns</span>
        <span class="junction-stat-chip straight" title="Turn angle ≤ 25°"><i class="fa-solid fa-arrow-up"></i> ${nStraight} Straight</span>
        <span class="junction-stat-chip control" title="Mid-block straight road segments ≥ 30 m from any junction"><i class="fa-solid fa-road"></i> ${nControl} Plain road</span>
        ${nPaired > 0 ? `<span class="junction-stat-chip" style="background: rgba(0,85,204,0.1); color: #0055cc; font-weight: 600;" title="Junctions visited both ways (turn and straight)"><i class="fa-solid fa-code-compare"></i> ${nPaired} Paired</span>` : ''}
        ${nExcluded > 0 ? `<span class="junction-stat-chip ambiguous" title="${excludedTip}"><i class="fa-solid fa-filter"></i> ${nExcluded} excluded</span>` : ''}
        ${skewedLoss ? '<span class="junction-stat-chip warning" title="One class lost many more windows than the other (usually turns in dense areas), so the passages compared may not be representative."><i class="fa-solid fa-triangle-exclamation"></i> Uneven loss of turns vs. straights</span>' : ''}
        ${
          junctionStats?.tracksNeedingGeoms > 0
            ? `<button class="junction-stat-chip btn-fetch-junction-geoms" style="background: rgba(255,123,0,0.12); color: #c45d00; border: 1px solid rgba(255,123,0,0.4); cursor: pointer;" title="Retrieve OpenStreetMap road network geometry to snap and detect junctions on ${junctionStats.tracksNeedingGeoms} walk(s)"><i class="fa-solid fa-wand-magic-sparkles"></i> ${junctionStats.tracksNeedingGeoms} walk(s) need road geometries — click to retrieve</button>`
            : ''
        }
      `;
    }

    if (comparison.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td colspan="6" style="text-align: center; color: var(--text-muted); padding: 24px;">
          ${
            passages.length === 0
              ? junctionStats?.tracksNeedingGeoms > 0
                ? `<span>${junctionStats.tracksNeedingGeoms} walk(s) have spatial metrics but need OpenStreetMap road geometries to detect junctions.</span><br>
                   <button class="btn-primary btn-fetch-junction-geoms" style="margin-top: 12px; padding: 6px 14px; font-size: 0.85rem; cursor: pointer;">
                     <i class="fa-solid fa-wand-magic-sparkles"></i> Retrieve Road Geometries & Detect Junctions (${junctionStats.tracksNeedingGeoms} Walks)
                   </button>`
                : 'No junction passages detected. Ensure tracks are enriched with OpenStreetMap road data and road snapping is enabled.'
              : `Passages detected, but insufficient clean ${WINDOW} non-overlapping GSR windows around junctions for comparison.`
          }
        </td>
      `;
      tbody.appendChild(tr);
      this.updateJunctionsTableSortHeaders();
      return;
    }

    // ── Helper formatters ──────────────────────────────────────────────────
    const fmt = (v, digits = 3) =>
      Number.isFinite(v) ? v.toFixed(digits) : '—';
    // A percentage is only meaningful when the difference is backed by the
    // statistics and the baseline is a level well away from zero (never for a
    // change row, whose baseline can be negative).
    const safePct = (r, diff, base, verdict = r?.verdict) =>
      r.phase !== 'delta' &&
      verdict !== 'none' &&
      Number.isFinite(base) &&
      Math.abs(base) > neutralBand(r.metric) * 5
        ? (diff / Math.abs(base)) * 100
        : null;
    const unitOf = (metric) => (metric === 'peakRate' ? ' /min' : ' μS');
    const fmtDiff = (diff, pct, metric) => {
      if (!Number.isFinite(diff)) return '—';
      const cleanDiff =
        Math.abs(diff) < (metric === 'peakRate' ? 0.005 : 0.0005) ? 0 : diff;
      const sign = cleanDiff > 0 ? '+' : '';
      const unit = unitOf(metric);
      const digits = metric === 'peakRate' ? 2 : 3;
      const diffStr = `${sign}${cleanDiff.toFixed(digits)}${unit}`;
      if (pct != null && Number.isFinite(pct)) {
        const cleanPct = Math.abs(pct) < 0.5 ? 0 : pct;
        const pctSign = cleanPct > 0 ? '+' : '';
        return `${diffStr} (${pctSign}${cleanPct.toFixed(0)}%)`;
      }
      return diffStr;
    };

    // ── 1. Headline verdict ────────────────────────────────────────────────
    // Decided on the BH-corrected q across every test, never on one chosen row
    // or an uncorrected p.
    const phaseLabels = {
      before: `Before (${WINDOW})`,
      after: `After (${WINDOW})`,
      delta: 'Change (after − before)',
    };
    const metricLabels = {
      peakRate: 'Peak Rate',
      meanPhasic: 'Mean Phasic',
      meanTonic: 'Mean Tonic',
    };
    if (bannerContainer) {
      const byQ = (a, b) => a.q - b.q;
      const supported = comparison
        .filter((r) => r.verdict === 'supported')
        .sort(byQ);
      const suggestive = comparison
        .filter((r) => r.verdict === 'suggestive')
        .sort((a, b) => a.p - b.p);
      const first = comparison[0];
      const nT = first.nTurn;
      const nS = first.nStraight;
      const lowPower = nPaired < 15 || Math.min(nT, nS) < 30;
      let icon = 'fa-equals';
      let headline = 'No clear difference between turning and going straight';
      let detail = '';
      const describe = (r) =>
        `${metricLabels[r.metric] || r.metric} ${(phaseLabels[r.phase] || r.phase).toLowerCase()}: turn ${fmt(r.meanTurn, r.metric === 'peakRate' ? 2 : 3)} vs. straight ${fmt(r.meanStraight, r.metric === 'peakRate' ? 2 : 3)}${unitOf(r.metric)}`;
      if (supported.length) {
        const r = supported[0];
        icon = r.diff > 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down';
        headline = `Turns and straights differ in ${supported.length} of ${comparison.length} measures`;
        detail = `Strongest: ${describe(r)}. This is an association — it does not prove turning caused the response.`;
      } else if (suggestive.length) {
        icon = 'fa-circle-question';
        headline = 'No clear difference — slight hint only';
        detail = `Largest hint: ${describe(suggestive[0])}. Does not survive correction for ${comparison.length} tests; check with more walks.`;
      }

      const powerNote =
        lowPower && !supported.length
          ? ' <strong>Small sample — a null here is not evidence of no effect.</strong>'
          : '';
      const pairedNote = nPaired > 0 ? `; ${nPaired} paired junction(s)` : '';

      bannerContainer.innerHTML = `
        <div class="junction-section-kicker">Part 2 · Turning vs. going straight</div>
        <div class="junction-insight-headline">
          <i class="fa-solid ${icon}"></i> ${headline}
        </div>
        <p class="junction-insight-text">
          ${detail ? `${detail}<br>` : ''}${nT} turns vs. ${nS} straights across ${first.nTracks || 1} walk(s)${pairedNote}.${powerNote}
        </p>
      `;
      bannerContainer.style.display = 'block';
    }

    // ── 2. The 3 Moment Cards ──────────────────────────────────────────────
    if (cardsContainer) {
      const appPhasic = comparison.find(
        (r) => r.phase === 'before' && r.metric === 'meanPhasic',
      );
      const consPhasic = comparison.find(
        (r) => r.phase === 'after' && r.metric === 'meanPhasic',
      );
      const deltaPhasic = comparison.find(
        (r) => r.phase === 'delta' && r.metric === 'meanPhasic',
      );

      const renderCard = (title, sub, r) => {
        if (!r) return '';
        const tVal = r.meanTurn ?? 0;
        const sVal = r.meanStraight ?? 0;
        const cVal = r.meanControl;
        const hasControl = Number.isFinite(cVal);
        const isDelta = r.phase === 'delta';
        // A class with no usable windows has a NaN mean: no bar, not a NaN width.
        const mag = (v) => (Number.isFinite(v) ? Math.abs(v) : 0);
        const maxVal = Math.max(mag(tVal), mag(sVal), mag(cVal), 0.001);
        const barTrack = (val, cls) => {
          if (isDelta) {
            const halfPct = Math.min(50, (mag(val) / maxVal) * 50);
            const posStyle =
              Number.isFinite(val) && val < 0
                ? `right: 50%; width: ${halfPct.toFixed(1)}%;`
                : `left: 50%; width: ${halfPct.toFixed(1)}%;`;
            return `<div class="junction-bar-track is-delta"><div class="junction-bar-zero"></div><div class="junction-bar-fill ${cls}" style="${posStyle}"></div></div>`;
          }
          const pct = Math.min(100, (mag(val) / maxVal) * 100);
          return `<div class="junction-bar-track"><div class="junction-bar-fill ${cls}" style="width: ${pct}%;"></div></div>`;
        };

        const diff = Number.isFinite(r.diff) ? r.diff : tVal - sVal;
        const pctDiff = safePct(r, diff, sVal);
        // Only colour a difference the statistics back up.
        const band = neutralBand(r.metric);
        const badgeClass =
          r.verdict === 'none'
            ? 'neutral'
            : diff > band
              ? 'higher'
              : diff < -band
                ? 'lower'
                : 'neutral';
        const badgeText = fmtDiff(diff, pctDiff, r.metric);
        const evidence = `${r.test} test, p=${fmtP(r.p)}, q=${fmtP(r.q)}`;
        const fmtCardVal = (v) => {
          if (!Number.isFinite(v)) return '—';
          const clean = Math.abs(v) < 0.0005 ? 0 : v;
          const sign = isDelta && clean > 0 ? '+' : '';
          return `${sign}${clean.toFixed(3)}`;
        };
        return `
          <div class="junction-moment-card" title="${evidence}">
            <div class="junction-moment-header">
              <span class="junction-moment-title">${title}</span>
              <span class="junction-diff-badge ${badgeClass}">${badgeText}</span>
            </div>
            <span class="junction-moment-sub">${sub}</span>
            <div class="junction-moment-values">
              <div class="junction-value-row">
                <span style="font-weight:600; min-width:74px;"><i class="fa-solid fa-arrow-turn-up" style="color:#e8590c;"></i> Turn</span>
                ${barTrack(tVal, 'turn')}
                <span style="font-family:monospace; min-width:58px; text-align:right;">${fmtCardVal(tVal)} μS</span>
              </div>
              <div class="junction-value-row">
                <span style="font-weight:600; min-width:74px;"><i class="fa-solid fa-arrow-up" style="color:#1c7ed6;"></i> Straight</span>
                ${barTrack(sVal, 'straight')}
                <span style="font-family:monospace; min-width:58px; text-align:right;">${fmtCardVal(sVal)} μS</span>
              </div>
              ${
                hasControl
                  ? `
              <div class="junction-value-row">
                <span style="font-weight:600; min-width:74px;"><i class="fa-solid fa-road" style="color:#2f9e44;"></i> Plain road</span>
                ${barTrack(cVal, 'control')}
                <span style="font-family:monospace; min-width:58px; text-align:right;">${fmtCardVal(cVal)} μS</span>
              </div>`
                  : ''
              }
            </div>
          </div>
        `;
      };

      cardsContainer.innerHTML = [
        renderCard(
          `1. Before (${WINDOW})`,
          'Level just before the junction',
          appPhasic,
        ),
        renderCard(
          `2. After (${WINDOW})`,
          'Level just after the junction',
          consPhasic,
        ),
        renderCard(
          '3. Change (After − Before)',
          'How much the level moved across the junction',
          deltaPhasic,
        ),
      ].join('');
    }

    // ── 3. Detailed Results Table ──────────────────────────────────────────
    const rows = [...comparison];
    if (AppState.junctionSortColumn) {
      const col = AppState.junctionSortColumn;
      const dir = AppState.junctionSortDirection === 'desc' ? -1 : 1;
      const toNum = (v) =>
        Number.isFinite(v) ? v : dir === 1 ? Infinity : -Infinity;
      rows.sort((a, b) => {
        if (col === 'phase' || col === 'metric') {
          return dir * (a[col] || '').localeCompare(b[col] || '');
        }
        if (col === 'diff') {
          return dir * (toNum(a.diff) - toNum(b.diff));
        }
        if (col === 'diffJunction') {
          return dir * (toNum(a.diffJunction) - toNum(b.diffJunction));
        }
        if (col === 'pVal') {
          const diffQ = toNum(a.q) - toNum(b.q);
          if (diffQ !== 0) return dir * diffQ;
          return dir * (toNum(a.p) - toNum(b.p));
        }
        return dir * (toNum(a[col]) - toNum(b[col]));
      });
    }

    const isDefaultOrder = !AppState.junctionSortColumn;
    let prevPhase = null;

    rows.forEach((r, idx) => {
      const tr = document.createElement('tr');
      const isNewStage = isDefaultOrder && idx > 0 && r.phase !== prevPhase;
      const isRepeatStage = isDefaultOrder && r.phase === prevPhase;
      prevPhase = r.phase;
      if (isNewStage) tr.className = 'junction-stage-start';

      const diff = Number.isFinite(r.diff)
        ? r.diff
        : (r.meanTurn ?? 0) - (r.meanStraight ?? 0);
      const pct = safePct(r, diff, r.meanStraight);

      // Verdict rests on the BH-corrected q across all rows, not the raw p.
      // Paired (within-junction) is used only with enough paired junctions;
      // otherwise the pooled permutation test on per-walk-adjusted values.
      const testNote =
        r.test === 'paired'
          ? `Turn vs Straight: Paired permutation test within each junction and walk (k=${r.pairedN} junctions)`
          : `Turn vs Straight: Pooled permutation test (n=${r.nTurnUsed ?? r.nTurn} vs ${r.nStraightUsed ?? r.nStraight}, ${r.nTracks || 1} walk(s), levels adjusted per walk). Passages within a walk are correlated, so treat as indicative`;
      const badgeClass =
        r.verdict === 'none'
          ? 'neutral'
          : diff > neutralBand(r.metric)
            ? 'higher'
            : diff < -neutralBand(r.metric)
              ? 'lower'
              : 'neutral';
      const diffFormatted = fmtDiff(diff, pct, r.metric);

      const verdictChip =
        r.verdict === 'supported'
          ? `<span class="mag-chip mag-strong" title="${testNote}; p=${fmtP(r.p)}, adjusted q=${fmtP(r.q)}">Supported</span>`
          : r.verdict === 'suggestive'
            ? `<span class="mag-chip mag-moderate" title="${testNote}. Uncorrected p=${fmtP(r.p)} &lt; 0.05, but adjusted q=${fmtP(r.q)} &gt;= 0.05">Weak hint</span>`
            : `<span class="mag-chip mag-negligible mag-ns" title="${testNote}; p=${fmtP(r.p)}, adjusted q=${fmtP(r.q)}">No clear difference</span>`;

      const digits = r.metric === 'peakRate' ? 2 : 3;
      const unit = r.metric === 'peakRate' ? ' /min' : ' μS';
      const nTUsed = r.nTurnUsed ?? r.nTurn;
      const nSUsed = r.nStraightUsed ?? r.nStraight;
      const plainTip =
        Number.isFinite(r.meanControl) || Number.isFinite(r.diffJunction)
          ? ` · Plain road baseline: ${fmt(r.meanControl, digits)}${unit} (straight vs. plain: ${Number.isFinite(r.diffJunction) ? fmtDiff(r.diffJunction, null, r.metric) : '—'}, p=${fmtP(r.pJunction)}, q=${fmtP(r.qJunction)})`
          : '';
      const stageText = phaseLabels[r.phase] || r.phase;
      const stageHtml = isRepeatStage
        ? `<span class="junction-stage-repeat">${stageText}</span>`
        : `<strong>${stageText}</strong>`;

      tr.innerHTML = `
        <td>${stageHtml}</td>
        <td>${metricLabels[r.metric] || r.metric}</td>
        <td title="${nTUsed} usable turn passage(s)"><span class="junction-turn-val"><i class="fa-solid fa-arrow-turn-up"></i> ${fmt(r.meanTurn, digits)}${unit}</span></td>
        <td title="${nSUsed} usable straight passage(s)${plainTip}"><span class="junction-straight-val"><i class="fa-solid fa-arrow-up"></i> ${fmt(r.meanStraight, digits)}${unit}</span></td>
        <td><span class="junction-diff-badge ${badgeClass}">${diffFormatted}</span></td>
        <td>${verdictChip}</td>
      `;
      tbody.appendChild(tr);
    });

    this.updateJunctionsTableSortHeaders();
  },
};
