#!/usr/bin/env python3
"""Check what six 100 ms averages keep, compared with the full motion log.

Usage:
    python3 firmware/cardputer_motion/tools/check_columns.py LOG.csv

Needs numpy, scipy and matplotlib (pip install numpy scipy matplotlib);
matplotlib only because this borrows helpers from draw_route.py.

The main firmware saves one row every 100 ms. The suggestion is to save the
average of each of the motion sensor's six readings in every row: pull along
x, y and z (1 mg) and turning around x, y and z (0.01 deg/s). This script
cuts a 200-a-second motion log into 100 ms rows, keeps only those averages,
and prints how well they keep:

  1. steps, step timing, how even the steps are, and left against right
  2. stops
  3. the turning, worked out several ways (the ways disagree, and only a
     walk with GPS can say which is right), from all readings and from
     the six averages
  4. the turning when rows go missing, for a single turning column
  5. rounding of the turning columns
  6. whether the gyro and the pull sensor agree on which way each
     direction points (if not, the drawn route would be a mirror image)

The numbers are the ones quoted in docs/findings/motion_walk_2026_11_29.md. The
complementary-filter part loops over every reading in Python, so a 22-minute
log takes a minute or two.
"""

import argparse

import numpy as np
import scipy.signal as ss

import draw_route as dr

STILL_ROW_G = 0.015   # 1 s spread of the row averages below this = still
STILL_G = 0.025       # the same from all readings (as the other scripts)
STEP_DT_S = (0.4, 0.8)  # step times outside this are stops or missed steps
DROP_EVERY_ROWS = 150   # drop test: lose 2 rows about every 15 s (1.3%)
CHECK_START_S = (780, 900)  # minutes 13-15, where the route passes the start
TILTED_Z = 0.85  # down this far from the z direction (about 32 deg) = tilted


# ---- which way is down, in the sensor's own directions -------------------

def down_smoothed(acc, fs, cut_hz=0.3):
    """Slow part of the pull, smoothed forwards and backwards (no delay).

    Needs the whole walk, so only the visualiser can do it."""
    b, a = ss.butter(2, cut_hz / (fs / 2))
    u = ss.filtfilt(b, a, acc, axis=0)
    return u / np.linalg.norm(u, axis=1)[:, None]


def down_live(acc, fs, cut_hz=0.3):
    """The same smoothing done forwards only, as the Cardputer would have to."""
    b, a = ss.butter(2, cut_hz / (fs / 2))
    u = ss.lfilter(b, a, acc, axis=0)
    return u / np.linalg.norm(u, axis=1)[:, None]


def down_combined(acc, gyr, fs, tau_s):
    """Gyro turns the last estimate of down; the pull slowly corrects it."""
    g = acc[0] / np.linalg.norm(acc[0])
    out = np.empty_like(acc)
    k = 1 / (tau_s * fs)
    for i in range(len(acc)):
        g = g - np.cross(np.deg2rad(gyr[i]) / fs, g)
        g = (1 - k) * g + k * acc[i] / np.linalg.norm(acc[i])
        g /= np.linalg.norm(g)
        out[i] = g
    return out


def direction(down, gyr, fs):
    """Direction faced, deg, from the turning around the up-down line."""
    return np.cumsum((gyr * down).sum(1)) / fs


# ---- steps ---------------------------------------------------------------

def row_steps(pull, interpolate):
    """Step times from 10 Hz rows of pull; optionally between rows."""
    lo, hi = dr.STEP_BAND_HZ
    b, a = ss.butter(2, [lo / 5, hi / 5], "band")
    x = ss.filtfilt(b, a, pull)
    pk, _ = ss.find_peaks(x, height=dr.STEP_MIN_G_ROW,
                          distance=int(dr.STEP_MIN_GAP_S / dr.ROW_S))
    pk = pk[(pk > 0) & (pk < len(x) - 1)]
    if not interpolate:
        return pk * 1.0
    # Fit a curve through each peak row and its two neighbours, and take
    # the top of the curve as the moment of the step.
    curve = x[pk - 1] - 2 * x[pk] + x[pk + 1]
    with np.errstate(invalid="ignore", divide="ignore"):
        shift = 0.5 * (x[pk - 1] - x[pk + 1]) / curve
    return pk + np.nan_to_num(shift)


def timing_error(ref, est):
    """Each reference step's distance to the nearest found step, s."""
    j = np.clip(np.searchsorted(est, ref), 1, len(est) - 1)
    near = np.where(np.abs(est[j] - ref) < np.abs(est[j - 1] - ref), est[j], est[j - 1])
    e = near - ref
    e = e[np.abs(e) < 0.25]
    return e - np.median(e)


def step_times(ts):
    dt = np.diff(ts)
    ok = (dt > STEP_DT_S[0]) & (dt < STEP_DT_S[1])
    return dt, ok


def evenness(ts):
    dt, ok = step_times(ts)
    return 100 * dt[ok].std() / dt[ok].mean()


def left_right(ts):
    dt, ok = step_times(ts)
    return dt[::2][ok[::2]].mean(), dt[1::2][ok[1::2]].mean()


# ---- main ----------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("log")
    args = ap.parse_args()

    t, fs, acc, gyr = dr.load(args.log)
    amag = np.linalg.norm(acc, axis=1)
    pk = dr.find_steps(amag, fs, dr.STEP_MIN_G)
    tp = t[pk]

    # The six row averages, rounded as they would be saved.
    tr, cols = dr.to_rows(t, *acc.T, *gyr.T)
    A = np.round(np.c_[cols[:3]].T * 1000) / 1000
    G_exact = np.c_[cols[3:]].T
    G = np.round(G_exact, 2)
    rows = len(tr)
    print(f"{len(t)} readings, {t[-1] / 60:.1f} min, cut into {rows} rows of 100 ms\n")

    # 1. Steps.
    pull = np.linalg.norm(A, axis=1)
    print("== Steps ==")
    print(f"all readings: {len(pk)} steps")
    for name, interp in (("nearest row", False), ("between rows", True)):
        ts = tr[0] + row_steps(pull, interp) * dr.ROW_S
        e = timing_error(tp, ts)
        lft, rgt = left_right(ts)
        print(f"six averages, step time to the {name}: {len(ts)} steps, "
              f"timing within {1000 * e.std():.0f} ms (sd), "
              f"step times vary by {evenness(ts):.1f}%, "
              f"left {lft:.3f} s / right {rgt:.3f} s")
    lft, rgt = left_right(tp)
    print(f"all readings: step times vary by {evenness(tp):.1f}%, "
          f"left {lft:.3f} s / right {rgt:.3f} s\n")

    # 2. Stops.
    w = int(round(fs))
    nsec = min(len(amag) // w, rows // 10)
    still = amag[: nsec * w].reshape(nsec, w).std(1) < STILL_G
    still_rows = pull[: nsec * 10].reshape(nsec, 10).std(1) < STILL_ROW_G
    print("== Stops ==")
    print(f"still seconds: {still.sum()} from all readings, {still_rows.sum()} from the rows; "
          f"the rows agree on {100 * np.mean(still == still_rows):.1f}% of seconds "
          f"(missed {np.sum(still & ~still_rows)} s, wrongly still {np.sum(~still & still_rows)} s)\n")

    # 3. Turning, several ways, from all readings and from the six averages.
    def route_check(tt, H):
        P = dr.route(np.interp(tp, tt, H), 0.72)
        sel = (tp > CHECK_START_S[0]) & (tp < CHECK_START_S[1])
        return np.min(np.linalg.norm(P[sel], axis=1)) if sel.any() else np.nan

    ways = [
        ("smoothed forwards and backwards",
         lambda a, g, f: down_smoothed(a, f)),
        ("same smoothing done live",
         lambda a, g, f: down_live(a, f)),
        ("stronger live smoothing (1 Hz)",
         lambda a, g, f: down_live(a, f, 1.0)),
    ] + [(f"gyro and pull combined ({tau:g} s)",
          lambda a, g, f, tau=tau: down_combined(a, g, f, tau)) for tau in (1, 2, 5)]
    print("== Turning: direction at the end, and how close the route passes the start ==")
    print(f"{'how down is found':34s} {'all readings':>22s}   {'six averages':>22s}")
    ref = None
    for name, down in ways:
        H = direction(down(acc, gyr, fs), gyr, fs)
        H6 = direction(down(A, G, 10), G, 10)
        if ref is None:
            ref = H[-1]
        print(f"{name:34s} {H[-1] - ref:+7.1f} deg {route_check(t, H):6.1f} m"
              f"   {H6[-1] - ref:+7.1f} deg {route_check(tr, H6):6.1f} m")
    print("(degrees are compared with the first line from all readings)\n")

    # 4. A single turning column when rows go missing.
    down6 = down_smoothed(A, 10)
    rate = np.round((G_exact * down6).sum(1), 1)
    rng = np.random.default_rng(1)
    lost = np.zeros(rows, bool)
    for s in rng.choice(rows - 3, size=rows // DROP_EVERY_ROWS, replace=False):
        lost[s:s + 2] = True
    full = np.cumsum(rate)[-1] * dr.ROW_S
    dropped = np.cumsum(np.where(lost, 0, rate))[-1] * dr.ROW_S
    print("== A turning column with rows lost ==")
    print(f"{100 * lost.mean():.1f}% of rows lost: direction at the end moves by "
          f"{dropped - full:+.1f} deg\n")

    # 5. Rounding of the turning columns.
    H_exact = direction(down6, G_exact, 10)
    print("== Rounding the three turning columns ==")
    for step in (0.1, 0.01):
        H = direction(down6, np.round(G_exact / step) * step, 10)
        print(f"to {step:g} deg/s: direction at the end moves by {H[-1] - H_exact[-1]:+.2f} deg, "
              f"at most {np.max(np.abs(H - H_exact)):.2f} deg")
    print()

    # 6. Do the gyro and the pull sensor agree on the directions? If down
    # (from the pull) changes the way the gyro says it should, the signs
    # match. Try every flip of the gyro's three directions.
    b, a = ss.butter(2, 2.0 / (fs / 2))
    u = ss.filtfilt(b, a, acc, axis=0)
    u /= np.linalg.norm(u, axis=1)[:, None]
    du = np.gradient(u, axis=0) * fs
    # Turning around the line down itself doesn't move down, so while the
    # sensor is flat (down along z) the z direction can't be checked. Only
    # the moments it is tilted well away from flat can check z, and z is
    # the one that decides left from right on the drawn route.
    tilted = np.abs(u[:, 2]) < TILTED_Z
    print("== Gyro and pull sensor directions (smallest mismatch should be + + +) ==")
    print(f"tilted well away from flat for {tilted.sum() / fs:.1f} s")
    res = []
    for sx in (1, -1):
        for sy in (1, -1):
            for sz in (1, -1):
                g = gyr * np.array([sx, sy, sz])
                p = ss.filtfilt(b, a, -np.cross(np.deg2rad(g), u), axis=0)
                miss = np.sum((du - p) ** 2, 1)
                res.append((miss[tilted].mean(), miss.mean(), sx, sy, sz))
    for err_t, err, sx, sy, sz in sorted(res)[:3]:
        print(f"  {'+' if sx > 0 else '-'} {'+' if sy > 0 else '-'} {'+' if sz > 0 else '-'}: "
              f"mismatch {err_t:.3f} while tilted, {err:.3f} over the whole walk")


if __name__ == "__main__":
    main()
