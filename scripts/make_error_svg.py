"""Draw the GSR error graph: how far out each known resistor reads.

Usage, from the repo root:
    python3 scripts/make_error_svg.py gsr_test_scary-cozy_0001.csv
        Draws a file from the Cardputer's Resistor Test (Options > GSR
        Calibration > Resistor Test) as an .svg next to it.
    python3 scripts/make_error_svg.py
        Redraws the README's graph, docs/images/error.svg, from README_TEST
        below.

Options:
    --readme     draw the given file as the README's graph instead. To keep
                 it there, change README_TEST too
    -o FILE      where to write the .svg

Reads both kinds of file: the Resistor Test's, and the sweeps typed in by hand
(docs/gsr_sweeps/reference_test_results*.csv). What the Resistor Test read with
no resistor is in the line under the title. Point colours: green up to
0.2 %, blue up to 0.5 %, amber up to 1 %, red above. The green zone runs from
the 10 kΩ point to the 1 MΩ point, ±0.5 % high. If the zone limits change,
update the README's accuracy zones to match.
"""
import argparse, csv, datetime, math, os, re, sys
from html import escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, "docs")
README_SVG = os.path.join(DOCS, "images", "error.svg")
README_TEST = os.path.join(DOCS, "gsr_sweeps", "gsr_test_affix-kitty_0004.csv")

# The plot area, in the picture's units.
LEFT, RIGHT, HEIGHT = 30, 755, 325
OHMS_MAX = 9e6
ZONE_OHMS, ZONE_TOP_OHMS, ZONE_PCT = 1e4, 1e6, 0.5


def read_typed_sweep(lines):
    """A sweep typed in by hand: (points, subtitle)."""
    rows = [r for r in csv.reader(lines) if len(r) >= 4 and r[1].isdigit()]
    points = [(r[0].replace(" kΩ", "k").replace(" MΩ", "M"), 1e9 / float(r[1]),
               (float(r[2]) - float(r[1])) / float(r[1]) * 100) for r in rows]
    m = re.search(r"on (.+?) \((.+)\)", lines[0].strip())
    title = f"Reference sweep {m.group(1)} ({m.group(2).split(':')[0]})" if m else "Reference sweep"
    return points, title + ", 0.1 % resistors from 10 kΩ to 9 MΩ"


def read_resistor_test(lines):
    """A file from the Cardputer's Resistor Test: (points, subtitle)."""
    info = {
        k.strip(): v.strip()
        for l in lines
        if l.startswith("# ") and ":" in l
        for k, v in (l[2:].rstrip("\r\n").split(":", 1),)
    }
    rows = list(csv.DictReader(l for l in lines if not l.startswith("#")))
    said = re.match(r"(\d+) of", info.get("Measured", ""))
    if not said or int(said.group(1)) != len(rows) or not lines[-1].endswith("\n"):
        sys.exit(f"this file was cut short: it has {len(rows)} rows (the last perhaps only in part) "
                 f"of {said.group(1) if said else 'an unknown number'}")
    points = [(r["resistor"], float(r["ohms"]), float(r["error_pct"])) for r in rows if r["ohms"]]
    no_resistor = [f"{r['resistor']} {float(r['reading_ns']):+.1f} nS" for r in rows if not r["ohms"]]
    started = info.get("TestStarted", "").strip()
    try:
        when = datetime.datetime.fromisoformat(started)
        # A date added by hand may have no time.
        when = f"{when.day} {when:%B %Y}" + (f", {when:%H:%M}" if ":" in started else "")
    except ValueError:
        when = "date not known"
    subtitle = f"{info.get('OwnName', 'unknown')}, {when}, {info.get('Firmware', 'unknown firmware')}"
    if info.get("GSR Calibration", "").strip() == "none":
        subtitle += ", not calibrated"
    if no_resistor:
        subtitle += f". No resistor: {', '.join(no_resistor)}"
    kept = [r["resistor"] for r in rows if r["note"]]
    if kept:
        subtitle += f". Doubtful: {', '.join(kept)}"
    return points, subtitle


def read_sweep(path):
    with open(path, encoding="utf-8") as f:
        lines = f.readlines()
    if not lines:
        sys.exit(f"empty file: {path}")
    if any(l.startswith("# GSR Resistor Test:") for l in lines[:3]):
        points, subtitle = read_resistor_test(lines)
    else:
        points, subtitle = read_typed_sweep(lines)
    if not points:
        sys.exit(f"no resistors found in {path}")
    return points, subtitle


def colour(e):
    a = abs(e)
    if a <= 0.2: return "#16a34a", "#15803d"
    if a <= 0.5: return "#2563eb", "#1e293b"
    if a <= 1.0: return "#d97706", "#b45309"
    return "#dc2626", "#b91c1c"


def draw(points, subtitle):
    errors = [e for _, _, e in points]
    # The scale: +3.25 % to about -0.8 %, or further if a point needs it.
    top = max(3.25, max(errors) * 1.1)
    bottom = min(-0.8125, min(errors) * 1.35)
    per_pct = HEIGHT / (top - bottom)
    zero = top * per_pct
    def y(e): return zero - e * per_pct
    # 10 kΩ (or a lower resistor) at LEFT, 9 MΩ at RIGHT, on a true log scale.
    lo, hi = math.log10(min([ZONE_OHMS] + [ohms for _, ohms, _ in points])), math.log10(OHMS_MAX)
    def x(ohms):
        return round(LEFT + (math.log10(ohms) - lo) / (hi - lo) * (RIGHT - LEFT), 1)

    # Where each point's label goes. They take turns above and below the line
    # up to 1 MΩ, clear of the green zone's edges; past it they go outside the
    # curve. 4.7 MΩ / 5 MΩ and 7 MΩ go the other way, as they have no room next
    # to 3 MΩ / 3.3 MΩ's and 9 MΩ's.
    label_ys = []
    for i, (name, ohms, e) in enumerate(points):
        if ohms <= ZONE_TOP_OHMS:
            outside = abs(e) > ZONE_PCT
            if i % 2 == 0:
                label_ys.append(min(y(ZONE_PCT) - 6, y(e) - 10 if outside else HEIGHT))
            else:
                label_ys.append(max(y(-ZONE_PCT) + 13, y(e) + 20 if outside else 0))
        else:
            label_ys.append(y(e) - 10 if (e >= 0) == (name not in ("4.7M", "5M", "7M")) else y(e) + 20)

    # Lines and their labels: every one that is on the scale and at least 12
    # units from the ones before it, the more useful ones first.
    ticks = [0.0]
    for e in (0.5, -0.5, 0.2, 1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 5.0, -5.0, 10.0, -10.0, 20.0, -20.0,
              50.0, -50.0, 100.0, -100.0):
        if bottom <= e <= top and all(abs(y(e) - y(t)) >= 12 for t in ticks):
            ticks.append(e)
    ticks.sort(reverse=True)

    o = []
    o.append('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 450" style="background: #ffffff; font-family: system-ui, -apple-system, sans-serif;">')
    o.append('  <rect width="900" height="450" fill="#ffffff" />')
    o.append('  <text x="50" y="40" fill="#1e293b" font-size="18" font-weight="700">BioMapping 2.0 — Measurement Error (%) Across Resistance Range</text>')
    o.append(f'  <text x="50" y="65" fill="#64748b" font-size="12">{escape(subtitle)}</text>')
    o.append('  <g transform="translate(80, 95)">')
    o.append('    <g stroke="#e2e8f0" stroke-width="1">')
    for e in ticks:
        if e: o.append(f'      <line x1="0" y1="{y(e):g}" x2="760" y2="{y(e):g}" stroke-dasharray="4" />')
    o.append(f'      <line x1="0" y1="{zero:g}" x2="760" y2="{zero:g}" stroke="#cbd5e1" stroke-width="2" />')
    o.append('    </g>')
    o.append('    <g fill="#64748b" font-size="11" text-anchor="end">')
    for e in ticks: o.append(f'      <text x="-12" y="{y(e)+4:g}">{e:.1f}%</text>')
    o.append('    </g>')

    # The green zone: 10 kΩ to 1 MΩ across, ±0.5 % high.
    x0, x1 = x(ZONE_OHMS), x(ZONE_TOP_OHMS)
    o.append(f'    <rect x="{x0}" y="{y(ZONE_PCT):g}" width="{x1-x0}" height="{y(-ZONE_PCT)-y(ZONE_PCT):g}" fill="#16a34a" fill-opacity="0.12" stroke="#15803d" stroke-dasharray="4" stroke-width="1" stroke-opacity="0.4" />')
    in_zone = [e for _, ohms, e in points if ZONE_OHMS <= ohms <= ZONE_TOP_OHMS]
    worst = max(in_zone, key=abs, default=None)
    if worst is not None:
        says = f"≤ ±{ZONE_PCT}% Error" if abs(worst) <= ZONE_PCT else f"worst {worst:+.2f}%"
        # Along the bottom, or above the zone if the labels reach down there.
        zone_labels = [ly for ly, (_, ohms, _) in zip(label_ys, points) if ohms <= ZONE_TOP_OHMS]
        says_y = 318 if max(zone_labels) <= 304 else min(zone_labels) - 18
        o.append(f'    <text x="{(x0+x1)/2:g}" y="{says_y:g}" fill="#14532d" font-size="11" font-weight="700" text-anchor="middle">Primary Zone: 10 kΩ – 1 MΩ ({says})</text>')

    d = " ".join(("M" if i == 0 else "L") + f" {x(ohms)},{y(e):.1f}" for i, (_, ohms, e) in enumerate(points))
    o.append(f'    <path d="{d}" fill="none" stroke="#2563eb" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />')
    o.append('    <g font-size="10" font-weight="500" fill="#1e293b">')
    for i, (name, ohms, e) in enumerate(points):
        fill, text = colour(e)
        # A label with its error needs more room if the next one is level with it.
        room = i + 1 == len(points) or x(points[i + 1][1]) - x(ohms) >= (
            48 if abs(label_ys[i + 1] - label_ys[i]) < 12 else 36)
        label = f"{name} ({e:+.2f}%)" if name in ("10k", "47k", "50k", "1M", "3M", "3.3M", "9M") and room else name
        if name == "9M": label = f"9MΩ ({e:+.1f}%)"
        bold = ' font-weight="700"' if name in ("47k", "50k", "9M") else ""
        safe_comment_name = re.sub(r"-{2,}", lambda m: " ".join(m.group(0)), name)
        o.append(f'      <!-- {safe_comment_name} ({e:+.2f}%) -->')
        o.append(f'      <circle cx="{x(ohms)}" cy="{y(e):.1f}" r="4.5" fill="{fill}" /><text x="{x(ohms)}" y="{label_ys[i]:.1f}" text-anchor="middle" fill="{text}"{bold}>{escape(label)}</text>')
    o.append('    </g>')
    o.append(f'    <line x1="0" y1="{HEIGHT}" x2="760" y2="{HEIGHT}" stroke="#64748b" stroke-width="1.5" />')
    o.append('  </g>')
    o.append('</svg>')
    return "\n".join(o) + "\n"


def main():
    p = argparse.ArgumentParser(description="Draw the GSR error graph. See the top of this file.")
    p.add_argument("csv", nargs="?", help="a Resistor Test file, or a typed-in sweep")
    p.add_argument("--readme", action="store_true", help="draw it as the README's graph")
    p.add_argument("-o", "--out", help="where to write the .svg")
    args = p.parse_args()
    src = args.csv or README_TEST
    out = args.out or (README_SVG if args.readme or not args.csv else os.path.splitext(src)[0] + ".svg")
    svg = draw(*read_sweep(src))
    with open(out, "w", encoding="utf-8") as f:
        f.write(svg)
    print("wrote", out, "from", src)


if __name__ == "__main__":
    main()
