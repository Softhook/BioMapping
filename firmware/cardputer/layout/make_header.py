#!/usr/bin/env python3
"""Makes screen_layout_values.h, the recording screens' layout as the
firmware reads it, from screens.json.

PlatformIO runs it before every firmware build (pio_make_header.py), and the
layout editor runs it when it saves, so the firmware always has what
screens.json says. The check (check/check.mjs) runs it for its test
layouts.

    python3 make_header.py [--layout FILE] [--out FILE]

Each element in screens.json is either a box (x, y, w, h) or a text (x, y,
align, size, maxw, and x_rec for the normal screens' skin reading). The
firmware names each one it draws (src/screen_cardputer.cpp), so one missing
from screens.json stops the build there.
"""

import argparse
import json
import os
import re
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
LAYOUT = os.path.join(HERE, "screens.json")
HEADER = os.path.join(HERE, "screen_layout_values.h")
RULES = os.path.join(HERE, "rules.json")

ALIGN = {"left": "LargeAlign::Left", "centre": "LargeAlign::Centre", "right": "LargeAlign::Right"}
SIZES = (0, 9, 12, 18, 24)
BOX = {"x", "y", "w", "h"}
TEXT = {"x", "y", "align", "size", "maxw"}
NAME = re.compile(r"^[a-z_][a-z0-9_]*$")

# Each pair lists the boxes and texts referenced by the Cardputer firmware.
REQUIRED = {
    "menu_normal": (("row",), ("label", "value")),
    "menu_large": ((), ("label", "label_with_value", "value")),
    "gps_gsr": (
        ("graph", "mark", "sd_band", "armed_bar", "hold_bar"),
        ("zoom", "gps", "reading", "time", "cuffs1", "cuffs2", "sd_text", "armed_text", "hold_text"),
    ),
    "gsr_only": (
        ("graph", "mark", "sd_band", "hold_bar"),
        ("zoom", "span", "reading", "time", "cuffs1", "cuffs2", "sd_text", "hold_text"),
    ),
    "gps_gsr_large": (
        ("band", "hold_bar"),
        ("status", "time", "message", "gps", "cuffs", "hold_text"),
    ),
    "gsr_only_large": (
        ("graph", "mark", "sd_band", "hold_bar"),
        ("zoom", "span", "reading", "time", "cuffs1", "cuffs2", "sd_text", "hold_text"),
    ),
}

SQUARE_BOXES = {
    ("gps_gsr", "mark"),
    ("gsr_only", "mark"),
    ("gsr_only_large", "mark"),
}

with open(RULES, encoding="utf-8") as _rules_file:
    SHARED_GROUPS = json.load(_rules_file)["groups"]


def _int(where, v):
    if isinstance(v, bool) or not isinstance(v, int) or not -1000 <= v <= 1000:
        raise ValueError(f"{where} should be a whole number of pixels, not {v!r}")
    return v


def header_text(screens):
    if not isinstance(screens, dict):
        raise ValueError("screens must be a list of screens")
    for sid, (boxes, texts) in REQUIRED.items():
        if not isinstance(screens.get(sid), dict):
            raise ValueError(f"missing screen {sid}")
        for eid in boxes + texts:
            if not isinstance(screens[sid].get(eid), dict):
                raise ValueError(f"missing layout item {sid}.{eid}")
            keys = set(screens[sid][eid])
            if (eid in boxes and keys != BOX) or (
                    eid in texts and not TEXT <= keys <= TEXT | {"x_rec"}):
                raise ValueError(f"{sid}.{eid} must be a {'box' if eid in boxes else 'text'}")
            if (sid, eid) in SQUARE_BOXES:
                if _int(f"{sid}.{eid}.w", screens[sid][eid]["w"]) != _int(
                        f"{sid}.{eid}.h", screens[sid][eid]["h"]):
                    raise ValueError(f"{sid}.{eid} must stay square (width and height must match)")
    for group in SHARED_GROUPS:
        source_sid, source_eid = group["items"][0]
        fields = group.get("fields")
        source = screens[source_sid][source_eid]
        for sid, eid in group["items"][1:]:
            current = screens[sid][eid]
            if fields:
                mismatch = any(source.get(field) != current.get(field) for field in fields)
            else:
                mismatch = source != current
            if mismatch:
                raise ValueError(
                    f"{sid}.{eid} must match {source_sid}.{source_eid} for "
                    f"the shared rule '{group['id']}'")
    out = [
        "// The recording screens' layout, made from screens.json by make_header.py",
        "// at every firmware build and whenever the layout editor saves: don't change",
        "// it here, change screens.json with the editor (README.md in this folder).",
        "// The types are in src/screen_layout.h.",
        "#pragma once",
        "",
        "namespace screen_layout {",
    ]
    for sid, els in screens.items():
        if not NAME.match(sid):
            raise ValueError(f"screen name {sid!r} can't be a C++ name")
        out += ["", f"namespace {sid} {{"]
        width = max((len(e) for e in els), default=0)
        for eid, el in els.items():
            where = f"{sid}.{eid}"
            if not NAME.match(eid):
                raise ValueError(f"{where}: the name can't be a C++ name")
            keys = set(el)
            if keys == BOX:
                v = [_int(f"{where}.{k}", el[k]) for k in ("x", "y", "w", "h")]
                if v[2] < 1 or v[3] < 1:
                    raise ValueError(f"{where}: width and height must be at least 1")
                out.append(f"constexpr LayoutBox  {eid:<{width}} = {{{v[0]}, {v[1]}, {v[2]}, {v[3]}}};")
            elif TEXT <= keys <= TEXT | {"x_rec"}:
                x = _int(f"{where}.x", el["x"])
                x_rec = _int(f"{where}.x_rec", el.get("x_rec", x))
                y = _int(f"{where}.y", el["y"])
                maxw = _int(f"{where}.maxw", el["maxw"])
                if el["align"] not in ALIGN:
                    raise ValueError(f"{where}.align should be left, centre or right")
                if el["size"] not in SIZES:
                    raise ValueError(f"{where}.size should be one of {', '.join(map(str, SIZES))}")
                out.append(
                    f"constexpr LayoutText {eid:<{width}} = "
                    f"{{{x}, {x_rec}, {y}, {ALIGN[el['align']]}, {el['size']}, {maxw}}};")
            else:
                raise ValueError(f"{where} is neither a box (x, y, w, h) nor a text "
                                 "(x, y, align, size, maxw)")
        out.append(f"}}  // namespace {sid}")
    out += ["", "}  // namespace screen_layout", ""]
    return "\n".join(out)


def write_atomic(path, text):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(path)), prefix=".layout-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def write_header(layout=LAYOUT, out=HEADER):
    """Writes the header if it would change. Returns True if it did."""
    with open(layout, encoding="utf-8") as f:
        screens = json.load(f)["screens"]
    text = header_text(screens)
    if os.path.exists(out):
        with open(out, encoding="utf-8") as f:
            if f.read() == text:
                return False
    write_atomic(out, text)
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--layout", default=LAYOUT, help="the layout (default: screens.json here)")
    ap.add_argument("--out", default=HEADER, help="the header (default: screen_layout_values.h here)")
    args = ap.parse_args()
    try:
        changed = write_header(args.layout, args.out)
    except (OSError, ValueError, KeyError) as e:
        print(f"make_header.py: {e}", file=sys.stderr)
        return 1
    print(f"{'Made' if changed else 'Already up to date:'} {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
