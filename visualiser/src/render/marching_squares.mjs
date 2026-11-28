/**
 * Marching Squares Algorithm for Isolines Extraction. A pure spatial algorithm
 * with no dependencies on GSR analysis or map rendering.
 */

function interpEdge(lat1, lon1, v1, ok1, lat2, lon2, v2, ok2, isolevel) {
  if (!ok1 && !ok2) return { lat: lat1, lon: lon1 };
  if (!ok1 || !ok2) return { lat: (lat1 + lat2) / 2, lon: (lon1 + lon2) / 2 };
  if (Math.abs(v1 - v2) < 1e-9) return { lat: lat1, lon: lon1 };
  const t = Math.max(0, Math.min(1, (isolevel - v1) / (v2 - v1)));
  return {
    lat: lat1 + t * (lat2 - lat1),
    lon: lon1 + t * (lon2 - lon1),
  };
}

/**
 * Push one crossed cell's contour segment(s) for its 4-bit corner index
 * (NW 8, NE 4, SE 2, SW 1; 0 and 15 never reach here). Shared by both
 * extractors so the case table exists once.
 *
 * Kept as its own function, called only for cells the contour crosses: the
 * edge-point closures below would otherwise live in the scanning loop, and
 * the engine then sets up their captured variables for every cell scanned,
 * not just the few crossed ones — about twice the cost of the whole pass.
 */
function pushCellSegments(
  segs,
  cellIndex,
  isolevel,
  latR,
  latR1,
  lonC,
  lonC1,
  vNW,
  vNE,
  vSE,
  vSW,
  okNW,
  okNE,
  okSE,
  okSW,
) {
  // Each edge point is worked out once, on first use.
  let pT = null;
  let pR = null;
  let pB = null;
  let pL = null;
  const getT = () =>
    (pT ??= interpEdge(
      latR,
      lonC,
      vNW,
      okNW,
      latR,
      lonC1,
      vNE,
      okNE,
      isolevel,
    ));
  const getR = () =>
    (pR ??= interpEdge(
      latR,
      lonC1,
      vNE,
      okNE,
      latR1,
      lonC1,
      vSE,
      okSE,
      isolevel,
    ));
  const getB = () =>
    (pB ??= interpEdge(
      latR1,
      lonC,
      vSW,
      okSW,
      latR1,
      lonC1,
      vSE,
      okSE,
      isolevel,
    ));
  const getL = () =>
    (pL ??= interpEdge(
      latR,
      lonC,
      vNW,
      okNW,
      latR1,
      lonC,
      vSW,
      okSW,
      isolevel,
    ));
  // Saddle cells (5, 10): the mean of the valid corners picks the pairing.
  const centreAbove = () =>
    MarchingSquares._saddleMean(vNW, vNE, vSE, vSW, okNW, okNE, okSE, okSW) >=
    isolevel;

  switch (cellIndex) {
    case 1:
      segs.push([getB(), getL()]);
      break;
    case 2:
      segs.push([getR(), getB()]);
      break;
    case 3:
      segs.push([getR(), getL()]);
      break;
    case 4:
      segs.push([getT(), getR()]);
      break;
    case 5:
      if (centreAbove()) {
        segs.push([getT(), getL()]);
        segs.push([getB(), getR()]);
      } else {
        segs.push([getT(), getR()]);
        segs.push([getB(), getL()]);
      }
      break;
    case 6:
      segs.push([getT(), getB()]);
      break;
    case 7:
      segs.push([getT(), getL()]);
      break;
    case 8:
      segs.push([getL(), getT()]);
      break;
    case 9:
      segs.push([getB(), getT()]);
      break;
    case 10:
      if (centreAbove()) {
        segs.push([getL(), getB()]);
        segs.push([getT(), getR()]);
      } else {
        segs.push([getL(), getT()]);
        segs.push([getB(), getR()]);
      }
      break;
    case 11:
      segs.push([getR(), getT()]);
      break;
    case 12:
      segs.push([getL(), getR()]);
      break;
    case 13:
      segs.push([getB(), getR()]);
      break;
    case 14:
      segs.push([getL(), getB()]);
      break;
  }
}

/** Latitude of each grid row and longitude of each grid column. */
function gridCoords(rows, cols, bounds) {
  const latGrid = new Float64Array(rows);
  const lonGrid = new Float64Array(cols);
  const latSpan = bounds.maxLat - bounds.minLat;
  const lonSpan = bounds.maxLon - bounds.minLon;
  for (let r = 0; r < rows; r++)
    latGrid[r] = bounds.minLat + (r / (rows - 1)) * latSpan;
  for (let c = 0; c < cols; c++)
    lonGrid[c] = bounds.minLon + (c / (cols - 1)) * lonSpan;
  return { latGrid, lonGrid };
}

export const MarchingSquares = {
  /**
   * Saddle disambiguation: mean of a cell's valid (non-null) corner values,
   * used to decide which way the two segments connect for the ambiguous
   * cellIndex 5 / 10 cases. Returns 0 when every corner is masked.
   */
  _saddleMean(vNW, vNE, vSE, vSW, okNW, okNE, okSE, okSW) {
    let sum = 0;
    let count = 0;
    if (okNW) {
      sum += vNW;
      count++;
    }
    if (okNE) {
      sum += vNE;
      count++;
    }
    if (okSE) {
      sum += vSE;
      count++;
    }
    if (okSW) {
      sum += vSW;
      count++;
    }
    return count > 0 ? sum / count : 0;
  },

  /**
   * Run marching squares on a 2D grid to extract contour line segments for a
   * single isolevel. Its own loop rather than a one-level call to
   * getContourLinesMulti: without the per-level pruning, Map and level loop
   * it is about twice as fast, and the Arousal Places blob outline
   * (getConcaveBlob) calls it for every place on each map rebuild. Segment
   * order and direction match getContourLinesMulti's exactly.
   *
   * @param {number[][]} grid  — 2D array [rows][cols] of values (or null for masked cells)
   * @param {number} rows
   * @param {number} cols
   * @param {{minLat:number, minLon:number, maxLat:number, maxLon:number}} bounds
   * @param {number} isolevel  — threshold value for the contour line
   * @returns {Array<Array<{lat:number, lon:number}>>} array of 2-point segments
   */
  getContourLines(grid, rows, cols, bounds, isolevel) {
    const lines = [];
    const { latGrid, lonGrid } = gridCoords(rows, cols, bounds);

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const vNW = grid[r][c];
        const vNE = grid[r][c + 1];
        const vSE = grid[r + 1][c + 1];
        const vSW = grid[r + 1][c];

        const okNW = vNW !== null && !isNaN(vNW);
        const okNE = vNE !== null && !isNaN(vNE);
        const okSE = vSE !== null && !isNaN(vSE);
        const okSW = vSW !== null && !isNaN(vSW);

        // A masked corner counts as below the isolevel (bit 0).
        const cellIndex =
          (okNW && vNW >= isolevel ? 8 : 0) |
          (okNE && vNE >= isolevel ? 4 : 0) |
          (okSE && vSE >= isolevel ? 2 : 0) |
          (okSW && vSW >= isolevel ? 1 : 0);
        if (cellIndex === 0 || cellIndex === 15) continue;

        pushCellSegments(
          lines,
          cellIndex,
          isolevel,
          latGrid[r],
          latGrid[r + 1],
          lonGrid[c],
          lonGrid[c + 1],
          vNW,
          vNE,
          vSE,
          vSW,
          okNW,
          okNE,
          okSE,
          okSW,
        );
      }
    }
    return lines;
  },

  /**
   * Single-pass multi-isolevel contour extraction.
   *
   * @param {number[][]} grid     — 2D array [rows][cols] (null = masked)
   * @param {number}     rows
   * @param {number}     cols
   * @param {{minLat,minLon,maxLat,maxLon}} bounds
   * @param {number[]}   levels   — sorted ascending (caller's responsibility)
   * @returns {Map<number, Array<Array<{lat,lon}>>>}  level → segment array
   */
  getContourLinesMulti(grid, rows, cols, bounds, levels) {
    if (!levels || levels.length === 0) return new Map();

    const { latGrid, lonGrid } = gridCoords(rows, cols, bounds);
    const result = new Map();
    for (const lv of levels) result.set(lv, []);

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const vNW = grid[r][c];
        const vNE = grid[r][c + 1];
        const vSE = grid[r + 1][c + 1];
        const vSW = grid[r + 1][c];

        const okNW = vNW !== null && !isNaN(vNW);
        const okNE = vNE !== null && !isNaN(vNE);
        const okSE = vSE !== null && !isNaN(vSE);
        const okSW = vSW !== null && !isNaN(vSW);

        if (!okNW && !okNE && !okSE && !okSW) continue;

        // Cell value range, so levels outside it are skipped cheaply.
        let cellMin = Infinity;
        let cellMax = -Infinity;
        const hasNull = !okNW || !okNE || !okSE || !okSW;
        if (okNW) {
          if (vNW < cellMin) cellMin = vNW;
          if (vNW > cellMax) cellMax = vNW;
        }
        if (okNE) {
          if (vNE < cellMin) cellMin = vNE;
          if (vNE > cellMax) cellMax = vNE;
        }
        if (okSE) {
          if (vSE < cellMin) cellMin = vSE;
          if (vSE > cellMax) cellMax = vSE;
        }
        if (okSW) {
          if (vSW < cellMin) cellMin = vSW;
          if (vSW > cellMax) cellMax = vSW;
        }

        for (const isolevel of levels) {
          // Null corners act as < isolevel (bit 0), so only prune isolevel < cellMin
          // when there are no null corners in this cell.
          if (isolevel > cellMax || (!hasNull && isolevel < cellMin)) continue;
          const cellIndex =
            (okNW && vNW >= isolevel ? 8 : 0) |
            (okNE && vNE >= isolevel ? 4 : 0) |
            (okSE && vSE >= isolevel ? 2 : 0) |
            (okSW && vSW >= isolevel ? 1 : 0);
          if (cellIndex === 0 || cellIndex === 15) continue;

          pushCellSegments(
            result.get(isolevel),
            cellIndex,
            isolevel,
            latGrid[r],
            latGrid[r + 1],
            lonGrid[c],
            lonGrid[c + 1],
            vNW,
            vNE,
            vSE,
            vSW,
            okNW,
            okNE,
            okSE,
            okSW,
          );
        }
      }
    }

    return result;
  },
};
