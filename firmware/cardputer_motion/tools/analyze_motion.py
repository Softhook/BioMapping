#!/usr/bin/env python3
"""Report on one motion test log (motion_NNNN_*.csv from the motion logger).

Usage:
    python3 firmware/cardputer_motion/tools/analyze_motion.py LOG.csv [--svg OUT.svg]

Standard library only. Prints:
  - the file's health: rows, the sensor's real rate, problem counts, gaps
  - how the Cardputer was held: which way gravity pointed, and when it turned
  - still and moving time, and each still stretch
  - steps: count, steps per minute, how even they were
  - the sensor at rest: total pull (should be 1000 mg), gyro offset
  - a check of the planned 10 Hz columns for the main firmware: can steps
    still be found from one value per 100 ms?
With --svg it also draws a timeline (movement, steps per minute, tilt).
"""

import argparse
import math
import sys

STILL_MG = 25.0          # 1 s spread of |a| below this = held still
STEP_MIN_GAP_S = 0.33    # steps closer than this are one step
STEP_MIN_MG = 120.0      # a step peak must stand this far above the 1 s mean
ROW_SAMPLES = 20         # 100 ms at 200 Hz, like one main-firmware row


def load(path):
    header, rows = [], []
    end = None
    with open(path) as f:
        for line in f:
            if line.startswith("#"):
                (header if not rows else [None]).append(line.rstrip())
                if line.startswith("# End:"):
                    end = dict(kv.split("=") for kv in line[6:].strip().split(","))
                continue
            if line.startswith("sample"):
                continue
            p = line.rstrip("\n").split(",")
            if len(p) != 8:
                continue
            rows.append([float(v) if v else math.nan for v in p])
    return header, rows, end


def moving_mean(x, w):
    """Centred mean over w points (shorter at the ends)."""
    n, h = len(x), w // 2
    c = [0.0]
    for v in x:
        c.append(c[-1] + v)
    out = []
    for i in range(n):
        a, b = max(0, i - h), min(n, i + h + 1)
        out.append((c[b] - c[a]) / (b - a))
    return out


def find_steps(mag, fs, moving, min_gap_s=STEP_MIN_GAP_S, min_mg=STEP_MIN_MG):
    """Peaks of |a| (smoothed over 0.1 s, minus its 1 s mean) while moving."""
    fast = moving_mean(mag, max(1, round(0.1 * fs)))
    slow = moving_mean(mag, max(1, round(1.0 * fs)))
    x = [f - s for f, s in zip(fast, slow)]
    gap = round(min_gap_s * fs)
    steps = []
    for i in range(1, len(x) - 1):
        if x[i] < min_mg or x[i] < x[i - 1] or x[i] < x[i + 1] or not moving(i):
            continue
        if steps and i - steps[-1] < gap:
            if x[i] > x[steps[-1]]:
                steps[-1] = i
            continue
        steps.append(i)
    return steps


def pct(v, p):
    s = sorted(v)
    if not s:
        return math.nan
    k = (len(s) - 1) * p / 100
    lo = int(k)
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


def mean(v):
    return sum(v) / len(v) if v else math.nan


def sd(v):
    m = mean(v)
    return math.sqrt(sum((x - m) ** 2 for x in v) / len(v)) if v else math.nan


def axis_name(g):
    """Which sensor axis points down, e.g. '+z down'."""
    k = max(range(3), key=lambda i: abs(g[i]))
    return ("-" if g[k] > 0 else "+") + "xyz"[k] + " down"


def write_svg(path, secs, move, cadence, tilt, steps_t, still_runs):
    W, H, L, R = 1000, 420, 60, 20
    panels = [("movement: 1 s spread of |a| (mg)", move, 0, max(600, max(move))),
              ("steps per minute (20 s window)", cadence, 0, 140),
              ("tilt from usual way up (deg)", tilt, 0, 180)]
    ph = 110
    tmax = secs[-1] if secs else 1
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
           f'font-family="sans-serif" font-size="11">',
           f'<rect width="{W}" height="{H}" fill="#fff"/>']
    for k, (title, ys, lo, hi) in enumerate(panels):
        top = 20 + k * (ph + 25)
        out.append(f'<text x="{L}" y="{top - 5}" fill="#333">{title}</text>')
        out.append(f'<rect x="{L}" y="{top}" width="{W - L - R}" height="{ph}" '
                   f'fill="none" stroke="#ccc"/>')
        for s, e in still_runs:
            x0 = L + (W - L - R) * s / tmax
            x1 = L + (W - L - R) * e / tmax
            out.append(f'<rect x="{x0:.1f}" y="{top}" width="{max(1, x1 - x0):.1f}" '
                       f'height="{ph}" fill="#e8f0ff"/>')
        out.append(f'<text x="{L - 5}" y="{top + 10}" text-anchor="end" fill="#666">{hi:.0f}</text>')
        out.append(f'<text x="{L - 5}" y="{top + ph}" text-anchor="end" fill="#666">{lo:.0f}</text>')
        pts = []
        for t, y in zip(secs, ys):
            if y is None or math.isnan(y):
                continue
            x = L + (W - L - R) * t / tmax
            yy = top + ph - ph * (min(max(y, lo), hi) - lo) / (hi - lo)
            pts.append(f"{x:.1f},{yy:.1f}")
        out.append(f'<polyline points="{" ".join(pts)}" fill="none" stroke="#2a6fdb" stroke-width="1"/>')
    for m in range(0, int(tmax // 60) + 1, 2):
        x = L + (W - L - R) * m * 60 / tmax
        out.append(f'<text x="{x:.1f}" y="{H - 8}" text-anchor="middle" fill="#666">{m} min</text>')
    out.append("</svg>")
    with open(path, "w") as f:
        f.write("\n".join(out))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("log")
    ap.add_argument("--svg", help="also draw a timeline to this file")
    args = ap.parse_args()

    header, rows, end = load(args.log)
    if not rows:
        sys.exit("no readings in the file")
    for h in header:
        if h.startswith(("# Firmware", "# StartTime", "# Sensor")):
            print(h[2:])

    sample = [r[0] for r in rows]
    ms = [r[1] for r in rows]
    acc = [r[2:5] for r in rows]
    gyr = [r[5:8] for r in rows]
    n = len(rows)
    dur = (ms[-1] - ms[0]) / 1000 or 1
    fs = (n - 1) / dur

    print("\n== File ==")
    print(f"readings {n}, {dur / 60:.1f} min, {fs:.2f} a second (set: 200)")
    drift = sample[-1] / 200 - (ms[-1] - ms[0]) / 1000
    print(f"sensor clock vs Cardputer clock: {drift:+.1f} s over the log "
          f"({100 * (fs / 200 - 1):+.2f}%), so time from ms, not sample/200")
    gaps = sum(1 for a, b in zip(sample, sample[1:]) if b - a != 1)
    empty = sum(1 for r in rows if any(math.isnan(v) for v in r[2:]))
    print(f"gaps in sample: {gaps}; rows with empty fields: {empty}")
    if end:
        bad = {k: v for k, v in end.items() if k not in ("samples", "duration_ms", "write_peak_ms") and v != "0"}
        print(f"# End: {'all problem counts 0' if not bad else bad}; "
              f"slowest card write {end.get('write_peak_ms')} ms (buffered, no loss)")
    else:
        print("# End: missing (log cut off)")
    drains = sorted(set(ms))
    dd = [b - a for a, b in zip(drains, drains[1:])]
    print(f"sensor emptied every {pct(dd, 50):.0f} ms (longest wait {max(dd):.0f} ms; "
          f"the sensor holds ~2500 ms)")

    # Fill empty fields with the last good value for the maths below.
    last_a, last_g = [0.0, 0.0, 1000.0], [0.0, 0.0, 0.0]
    for i in range(n):
        if any(math.isnan(v) for v in acc[i]):
            acc[i] = last_a
        last_a = acc[i]
        if any(math.isnan(v) for v in gyr[i]):
            gyr[i] = last_g
        last_g = gyr[i]
    mag = [math.sqrt(x * x + y * y + z * z) for x, y, z in acc]
    gmag = [math.sqrt(x * x + y * y + z * z) for x, y, z in gyr]

    # Per-second summaries.
    W = max(1, round(fs))
    nsec = n // W
    sec_sd, sec_g, sec_dir = [], [], []
    for s in range(nsec):
        sl = slice(s * W, (s + 1) * W)
        sec_sd.append(sd(mag[sl]))
        sec_g.append(mean(gmag[sl]))
        m = [mean([a[k] for a in acc[sl]]) for k in range(3)]
        norm = math.sqrt(sum(v * v for v in m)) or 1
        sec_dir.append([v / norm for v in m])
    still = [v < STILL_MG for v in sec_sd]

    print("\n== How it was held ==")
    counts = {}
    for g in sec_dir:
        counts[axis_name(g)] = counts.get(axis_name(g), 0) + 1
    usual = max(counts, key=counts.get)
    for k, v in sorted(counts.items(), key=lambda kv: -kv[1]):
        print(f"  {k}: {v} s ({100 * v / nsec:.0f}%)")
    ax = "xyz".index(usual[1])
    sign = -1 if usual[0] == "+" else 1   # gravity reading on that axis
    tilt_sec = [math.degrees(math.acos(max(-1, min(1, sign * g[ax])))) for g in sec_dir]
    moving_tilt = [t for t, s in zip(tilt_sec, still) if not s]
    print(f"tilt from '{usual}': median {pct(tilt_sec, 50):.0f} deg, 95% under "
          f"{pct(moving_tilt, 95):.0f} deg while moving; seconds over 45 deg: "
          f"{sum(1 for t in tilt_sec if t > 45)}")
    turned = [s for s in range(1, nsec) if (tilt_sec[s] > 45) != (tilt_sec[s - 1] > 45)]
    if turned:
        print("turned over (past 45 deg) at:", ", ".join(f"{s // 60}:{s % 60:02d}" for s in turned))

    print("\n== Still and moving ==")
    runs, s = [], 0
    while s < nsec:
        if still[s]:
            e = s
            while e < nsec and still[e]:
                e += 1
            runs.append((s, e))
            s = e
        else:
            s += 1
    print(f"still {sum(still)} s, moving {nsec - sum(still)} s "
          f"(still = 1 s spread of |a| under {STILL_MG:.0f} mg)")
    long_runs = [(s, e) for s, e in runs if e - s >= 3]
    print("still stretches of 3 s or more:",
          ", ".join(f"{s // 60}:{s % 60:02d} for {e - s} s" for s, e in long_runs) or "none")

    print("\n== Steps ==")
    steps = find_steps(mag, fs, lambda i: i // W < nsec and not still[i // W])
    iv = [(b - a) / fs for a, b in zip(steps, steps[1:])]
    iv_walk = [v for v in iv if v < 1.0]
    print(f"steps found: {len(steps)}")
    if iv_walk:
        med = pct(iv_walk, 50)
        print(f"time between steps: median {med:.3f} s = {60 / med:.0f} steps a minute "
              f"(middle half {pct(iv_walk, 25):.3f}-{pct(iv_walk, 75):.3f} s)")
        print(f"evenness: spread {100 * sd(iv_walk) / mean(iv_walk):.0f}% of a step; "
              f"every other step {mean(iv_walk[0::2]):.3f} s vs {mean(iv_walk[1::2]):.3f} s "
              f"(a limp would show a difference)")
        print(f"pull at each step: median {pct([mag[i] for i in steps], 50):.0f} mg, "
              f"highest {max(mag[i] for i in steps):.0f} mg")
    per_min = []
    for m in range(int(dur // 60) + 1):
        per_min.append(sum(1 for i in steps if m * 60 <= i / fs < (m + 1) * 60))
    print("steps each minute:", " ".join(str(c) for c in per_min))

    print("\n== At rest (still stretches of 5 s or more) ==")
    rest = [i for s, e in runs if e - s >= 5 for i in range(s * W + W // 2, e * W - W // 2)]
    if rest:
        print(f"total pull |a|: {mean([mag[i] for i in rest]):.1f} mg (exactly 1000 if the sensor "
              f"were perfect); spread {sd([mag[i] for i in rest]):.1f} mg")
        gm = [mean([gyr[i][k] for i in rest]) for k in range(3)]
        print("gyro when still: " + ", ".join(f"g{'xyz'[k]} {gm[k]:+.2f}" for k in range(3))
              + " deg/s (held in a hand, so not a true zero)")
    else:
        print("no still stretch of 5 s")
    print(f"largest readings: |a| {max(mag):.0f} mg (range 16000), "
          f"turning {max(gmag):.0f} deg/s (range 2000)")

    print("\n== Planned 10 Hz columns (one row per 100 ms) ==")
    nr = n // ROW_SAMPLES
    row_mean = [mean(mag[r * ROW_SAMPLES:(r + 1) * ROW_SAMPLES]) for r in range(nr)]
    row_fs = fs / ROW_SAMPLES
    steps10 = find_steps(row_mean, row_fs,
                         lambda r: (r * ROW_SAMPLES) // W < nsec and not still[(r * ROW_SAMPLES) // W],
                         min_mg=STEP_MIN_MG * 0.7)
    print(f"steps from the 100 ms mean of |a|: {len(steps10)} "
          f"(full rate: {len(steps)})")
    row_tilt = []
    for r in range(nr):
        sl = slice(r * ROW_SAMPLES, (r + 1) * ROW_SAMPLES)
        m = [mean([a[k] for a in acc[sl]]) for k in range(3)]
        norm = math.sqrt(sum(v * v for v in m)) or 1
        row_tilt.append(math.degrees(math.acos(max(-1, min(1, sign * m[ax] / norm)))))
    print(f"tilt per row while moving: 95% under "
          f"{pct([t for r, t in enumerate(row_tilt) if not still[min(nsec - 1, (r * ROW_SAMPLES) // W)]], 95):.0f} deg")

    if args.svg:
        secs = list(range(nsec))
        cad = []
        for s in secs:
            ins = [i for i in steps if (s - 10) * fs <= i < (s + 10) * fs]
            cad.append(60 * (len(ins) - 1) / ((ins[-1] - ins[0]) / fs) if len(ins) > 5 else math.nan)
        write_svg(args.svg, secs, sec_sd, cad, tilt_sec, steps, long_runs)
        print(f"\ntimeline drawn to {args.svg} (pale blue = still)")


if __name__ == "__main__":
    main()
