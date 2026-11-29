#!/usr/bin/env python3
"""Draw the route of a walk from one motion test log, with no GPS.

Usage:
    python3 firmware/cardputer_motion/tools/draw_route.py LOG.csv --out PREFIX

Needs numpy, scipy and matplotlib (pip install numpy scipy matplotlib).

How it works:
  - Gravity (the slow part of the accelerometer) says which way is down.
  - The gyro reading around that up-down direction is how fast the walker
    turns left or right. Adding it up gives the direction they face.
  - At every step, the route moves one step length in that direction. With
    no GPS the step length is a guess (--step, 0.72 m) and north is unknown,
    so the drawing may be turned or slightly too big or too small.

The gyro is used as it is. Its drift while walking is tiny; the turning it
shows during stops is the hand moving, and taking that off bends the route.

Writes:
  PREFIX_route.png       the route coloured by steps a minute, with stops
                         and slow-downs marked
  PREFIX_route_10hz.png  the route from all readings next to the route from
                         one row every 100 ms (average pull and average
                         turning per row; check_columns.py tests the six
                         per-direction averages the main firmware would save)
and prints the numbers behind them.
"""

import argparse

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import scipy.signal as ss  # noqa: E402

STILL_G = 0.025        # 1 s spread of |a| below this = held still
STEP_BAND_HZ = (0.6, 3.0)
STEP_MIN_G = 0.15      # step peak height after the band-pass, 200 Hz
STEP_MIN_G_ROW = 0.08  # the same from 100 ms rows (averaging lowers peaks)
STEP_MIN_GAP_S = 0.3
WALK_MAX_STEP_S = 1.0  # a longer gap between steps is a stop, not a step
TURN_DEG = 50          # direction change over 4 s that counts as a corner
SLOW_FRACTION = 0.92   # pace below this share of the minute around it...
SLOW_MIN_S = 3         # ...for at least this long = a slow-down
ROW_S = 0.1


def load(path):
    """Time in s (from the Cardputer clock), acceleration in g, gyro in deg/s."""
    with open(path) as f:
        lines = [ln for ln in f if ln[:1].isdigit()]
    d = np.genfromtxt(lines, delimiter=",")
    d = d[~np.isnan(d).any(1)]  # rows with an empty field
    # Columns: sample, ms, ax, ay, az (mg), gx, gy, gz (deg/s).
    # Readings come off the sensor in batches that share one ms value, and
    # the sensor's own clock runs a little fast, so spread the readings
    # evenly over the Cardputer's clock.
    dur = (d[-1, 1] - d[0, 1]) / 1000.0
    n = len(d)
    t = np.arange(n) * dur / (n - 1)
    return t, (n - 1) / dur, d[:, 2:5] / 1000.0, d[:, 5:8]


def turn_rate(acc, gyr, fs):
    """Turning around the up-down direction, deg/s, anticlockwise from above."""
    b, a = ss.butter(2, 0.3 / (fs / 2))
    up = ss.filtfilt(b, a, acc, axis=0)
    up /= np.linalg.norm(up, axis=1)[:, None]
    return (gyr * up).sum(1)


def find_steps(amag, fs, min_g):
    lo, hi = STEP_BAND_HZ
    b, a = ss.butter(2, [lo / (fs / 2), hi / (fs / 2)], "band")
    x = ss.filtfilt(b, a, amag)
    pk, _ = ss.find_peaks(x, height=min_g, distance=max(1, int(STEP_MIN_GAP_S * fs)))
    return pk


def route(heading_deg, step_m):
    h = np.deg2rad(heading_deg)
    return np.c_[np.cumsum(step_m * np.cos(h)), np.cumsum(step_m * np.sin(h))]


def runs(mask, min_len):
    """(start, end) index pairs of True runs at least min_len long."""
    out, i, n = [], 0, len(mask)
    while i < n:
        if mask[i]:
            j = i
            while j < n and mask[j]:
                j += 1
            if j - i >= min_len:
                out.append((i, j))
            i = j
        else:
            i += 1
    return out


def to_rows(t, *series):
    """Average each series over 100 ms rows, like the main firmware."""
    edges = np.arange(0, t[-1], ROW_S)
    bi = np.digitize(t, edges) - 1
    cnt = np.bincount(bi)
    ok = cnt > 0
    out = [np.bincount(bi, s)[ok] / cnt[ok] for s in series]
    return edges[: len(cnt)][ok] + ROW_S / 2, out


def label_minutes(ax, P, tstep, every=2):
    for m in range(0, int(tstep[-1] / 60) + 1, every):
        j = np.searchsorted(tstep, m * 60)
        if j < len(P):
            ax.annotate(f"{m} min", P[j], fontsize=8, xytext=(4, 4),
                        textcoords="offset points")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("log")
    ap.add_argument("--out", required=True, help="start of the picture file names")
    ap.add_argument("--step", type=float, default=0.72, help="step length in m")
    args = ap.parse_args()

    t, fs, acc, gyr = load(args.log)
    amag = np.linalg.norm(acc, axis=1)
    yr = turn_rate(acc, gyr, fs)
    heading = np.cumsum(yr) / fs

    # Still seconds: |a| hardly changes over the second.
    w = int(round(fs))
    nsec = len(amag) // w
    still_s = amag[: nsec * w].reshape(nsec, w).std(1) < STILL_G
    still = np.repeat(still_s, w)
    still = np.r_[still, np.zeros(len(t) - len(still), bool)]

    # Gyro drift: slope of the direction over straight 10 s stretches.
    h1 = heading[: nsec * w].reshape(nsec, w).mean(1)
    slopes = []
    for i in range(0, nsec - 10, 10):
        x = np.arange(10)
        p = np.polyfit(x, h1[i:i + 10], 1)
        if np.std(h1[i:i + 10] - np.polyval(p, x)) < 1.5 and abs(p[0]) < 3:
            slopes.append(p[0])

    pk = find_steps(amag, fs, STEP_MIN_G)
    tp = t[pk]
    P = route(heading[pk], args.step)

    # The same from 100 ms rows: average pull and average turning per row,
    # turning rounded to 0.1 deg/s as a CSV column would be.
    t10, (a10, y10) = to_rows(t, amag, yr)
    y10 = np.round(y10, 1)
    a10 = np.round(a10 * 1000) / 1000
    h10 = np.cumsum(y10) * ROW_S
    pk10 = find_steps(a10, 1 / ROW_S, STEP_MIN_G_ROW)
    P10 = route(h10[pk10], args.step)

    print(f"readings {len(t)}, {t[-1] / 60:.1f} min, {fs:.2f} a second")
    print(f"gyro drift on {len(slopes)} straight 10 s stretches: "
          f"median {np.median(slopes):+.3f} deg/s" if slopes else
          "gyro drift: no straight 10 s stretches found")
    print(f"turning during stops (hand movement, not drift): {yr[still].mean():+.2f} deg/s"
          if still.any() else "no stops")
    print(f"steps: {len(pk)} from all readings, {len(pk10)} from 100 ms rows")
    print(f"route length at {args.step} m a step: {len(pk) * args.step / 1000:.2f} km")
    print(f"end of walk: direction from 100 ms rows differs by "
          f"{heading[-1] - h10[-1]:+.1f} deg")

    # Pace: median steps a minute over 6 s, each second.
    dt = np.diff(tp)
    ts = tp[1:]
    walk = dt < WALK_MAX_STEP_S
    cad = 60 / dt
    secs = np.arange(int(t[-1]))
    pace = np.full(len(secs), np.nan)
    for k, s in enumerate(secs):
        m = (ts >= s - 3) & (ts < s + 3) & walk
        if m.sum() >= 4:
            pace[k] = np.median(cad[m])

    print("each minute: steps a minute, step-time spread")
    for m in range(int(t[-1] // 60) + 1):
        sel = (ts >= m * 60) & (ts < (m + 1) * 60) & walk
        d = dt[sel]
        if len(d) > 20:
            print(f"  {m:2d}: {60 / np.median(d):4.0f}  {100 * d.std() / d.mean():4.1f}%")

    # Corners: direction changes by more than TURN_DEG over 4 s.
    hs = np.interp(secs, t, heading)
    corners = [secs[a] + 2 + (b - a) / 2
               for a, b in runs(np.abs(hs[4:] - hs[:-4]) > TURN_DEG, 1)]
    # Pace from 20 s before to 20 s after each corner, as a share of the
    # pace 40 to 15 s before it; the typical (median) curve over all corners.
    rel = []
    for c in corners:
        c = int(c)
        if 40 <= c <= len(secs) - 21:
            base = pace[c - 40:c - 15]
            if np.isfinite(base).any():
                rel.append(pace[c - 20:c + 21] / np.nanmedian(base))
    with np.errstate(invalid="ignore"):
        dip = 1 - np.nanmin(np.nanmedian(np.array(rel), 0)) if rel else np.nan
    print(f"corners: {len(corners)}; around a corner the pace dips by "
          f"{100 * dip:.1f}% (typical curve over {len(rel)} corners)")

    base = np.array([np.nanmedian(pace[max(0, i - 60):i + 60]) for i in secs])
    with np.errstate(invalid="ignore"):
        slow = runs(pace < SLOW_FRACTION * base, SLOW_MIN_S)
    stops = runs(still_s[: len(secs)], 3)
    print("slow-downs without stopping: " +
          (", ".join(f"{a // 60}:{a % 60:02d} for {b - a} s" for a, b in slow) or "none"))

    def pos(s):
        return P[min(np.searchsorted(tp, s), len(P) - 1)]

    # Picture 1: the route coloured by pace.
    fig, ax = plt.subplots(figsize=(11, 9))
    c = np.interp(tp, secs, np.nan_to_num(pace, nan=np.nanmedian(pace)))
    sc = ax.scatter(P[:, 0], P[:, 1], c=c, cmap="coolwarm_r", vmin=92, vmax=115, s=6)
    for a, b in stops:
        ax.plot(*pos(a), "ks", ms=4 + (b - a) / 1.5, mfc="none", mew=2)
    for a, b in slow:
        ax.plot(*pos((a + b) / 2), "^", color="orange", ms=10, mec="k")
    ax.plot(0, 0, "g*", ms=16)
    ax.set_aspect("equal")
    ax.grid(alpha=0.3)
    label_minutes(ax, P, tp)
    plt.colorbar(sc, label="steps a minute")
    ax.set_title("The walk drawn from the motion sensor alone\n"
                 "squares = stops, triangles = slow-downs without stopping", fontsize=11)
    ax.set_xlabel("metres (east-west guessed)")
    ax.set_ylabel("metres")
    fig.savefig(f"{args.out}_route.png", dpi=80)

    # Picture 2: all readings next to 100 ms rows.
    fig, axs = plt.subplots(1, 2, figsize=(16, 8))
    for ax, Pk, T, title in ((axs[0], P, tp, "From all readings"),
                             (axs[1], P10, t10[pk10], "From one row every 100 ms")):
        sc = ax.scatter(Pk[:, 0], Pk[:, 1], c=T / 60, s=3)
        ax.plot(0, 0, "r*", ms=14)
        ax.set_aspect("equal")
        ax.grid(alpha=0.3)
        ax.set_title(title)
        label_minutes(ax, Pk, T)
    plt.colorbar(sc, label="minutes into the walk")
    fig.savefig(f"{args.out}_route_10hz.png", dpi=75)
    print(f"wrote {args.out}_route.png and {args.out}_route_10hz.png")


if __name__ == "__main__":
    main()
