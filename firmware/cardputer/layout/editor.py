#!/usr/bin/env python3
"""The Cardputer screen layout editor.

Starts a small web server on this computer only and opens the editor in the
browser. The editor shows the Cardputer's recording screens, normal and Large
Interface, drawn pixel for pixel as the Cardputer draws them, with the same
letter shapes. Drag things about, change text sizes, then press Save: it
writes screens.json in this folder, and the firmware's copy of it
(screen_layout_values.h). Build and flash the firmware to see it on the
Cardputer.

    python3 firmware/cardputer/layout/editor.py

Stop it with Ctrl+C. Options: --port N (default 8737), --no-browser.

The letter shapes come from the screen library (M5GFX) that PlatformIO
downloads on the first firmware build, so build the firmware once first.
Needs only Python 3, nothing to install.
"""

import argparse
import http.server
import json
import os
import re
import socketserver
import sys
import tempfile
import threading
import webbrowser

import make_header

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "web")
LAYOUT = os.path.join(HERE, "screens.json")
FONTS_DIR = os.path.join(
    HERE, "..", ".pio", "libdeps", "cardputer", "M5GFX", "src", "lgfx", "Fonts")

ABOUT = ("The Cardputer's recording-screen layout, in pixels on its 240 x 135 "
         "screen, (0, 0) top left. Change it with the layout editor: "
         "python3 firmware/cardputer/layout/editor.py")

# ── Letter shapes ──────────────────────────────────────────────────────────


def _strip_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def _preprocess(text):
    """Keeps the lines a C compiler would: follows #ifdef / #ifndef / #else /
    #endif for the #defines in the same file, in order (the font files use
    them to choose between two versions of a letter)."""
    defined = set()
    keep = []
    stack = []
    for line in text.split("\n"):
        s = line.strip()
        if s.startswith("#define") and all(stack):
            defined.add(s.split()[1])
        if s.startswith("#ifdef") or s.startswith("#ifndef"):
            name = s.split()[1]
            on = (name in defined) == s.startswith("#ifdef")
            stack.append(on)
            continue
        if s.startswith("#else"):
            stack[-1] = not stack[-1]
            continue
        if s.startswith("#endif"):
            if stack:
                stack.pop()
            continue
        if all(stack):
            keep.append(line)
    return "\n".join(keep)


def _numbers(body):
    return [int(v, 0) for v in re.findall(r"-?(?:0x[0-9A-Fa-f]+|\d+)", body)]


def _array(text, name):
    m = re.search(re.escape(name) + r"\s*\[\s*\w*\s*\]\s*(?:PROGMEM\s*)?=\s*\{([^}]*)\}", text)
    if not m:
        raise ValueError(f"no {name} in the font file")
    return m.group(1)


def read_font2(path):
    """Font 2: the normal small text. One bitmap per letter, rows of bytes."""
    with open(path, encoding="utf-8", errors="replace") as f:
        text = _preprocess(_strip_comments(f.read()))
    height = int(re.search(r"#define\s+chr_hgt_f16\s+(\d+)", text).group(1))
    baseline = int(re.search(r"#define\s+baseline_f16\s+(\d+)", text).group(1))
    widths = _numbers(_array(text, "widtbl_f16"))
    names = re.findall(r"\w+", _array(text, "chrtbl_f16"))
    chars = [_numbers(_array(text, n)) for n in names]
    if len(widths) != 96 or len(chars) != 96:
        raise ValueError("Font 2 should have 96 letters")
    return {"type": "bmp", "height": height, "baseline": baseline,
            "widths": widths, "chars": chars}


def read_gfx_font(path):
    """A FreeSansBold size: one bit per pixel, letter after letter."""
    with open(path, encoding="utf-8", errors="replace") as f:
        text = _preprocess(_strip_comments(f.read()))
    bitmap = _numbers(re.search(r"Bitmaps\s*\[\s*\]\s*PROGMEM\s*=\s*\{([^}]*)\}", text).group(1))
    gm = re.search(r"Glyphs\s*\[\s*\]\s*PROGMEM\s*=\s*\{(.*?)\}\s*;", text, flags=re.S)
    glyphs = [list(map(int, g)) for g in re.findall(
        r"\{\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\}",
        gm.group(1))]
    fm = re.search(r"GFXfont\s+\w+\s+PROGMEM\s*=\s*\{[^,]*,[^,]*,\s*(\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\}",
                   text)
    first, last, y_advance = (int(v, 0) for v in fm.groups())
    if len(glyphs) != last - first + 1:
        raise ValueError(f"{os.path.basename(path)}: {len(glyphs)} letters, expected {last - first + 1}")
    return {"type": "gfx", "first": first, "last": last, "yAdvance": y_advance,
            "bitmap": bitmap, "glyphs": glyphs}


def read_fonts():
    if not os.path.isdir(FONTS_DIR):
        raise FileNotFoundError(
            "The screen library isn't downloaded yet. Build the Cardputer firmware once "
            "(cd firmware/cardputer && pio run), then start the editor again.")
    fonts = {"0": read_font2(os.path.join(FONTS_DIR, "Font16.h"))}
    for pt in (9, 12, 18, 24):
        fonts[str(pt)] = read_gfx_font(os.path.join(FONTS_DIR, "GFXFF", f"FreeSansBold{pt}pt7b.h"))
    return fonts


# ── The layout file ────────────────────────────────────────────────────────


def check_layout(data):
    """The page sends {"screens": {screen: {element: {field: value}}}}.
    Returns an error message, or None if it is the right shape."""
    if not isinstance(data, dict) or not isinstance(data.get("screens"), dict):
        return "no screens"
    for sid, screen in data["screens"].items():
        if not isinstance(screen, dict):
            return f"{sid} is not a list of elements"
        for eid, el in screen.items():
            if not isinstance(el, dict):
                return f"{sid}.{eid} has no settings"
            for k, v in el.items():
                if isinstance(v, bool) or not isinstance(v, (int, str)):
                    return f"{sid}.{eid}.{k} should be a whole number or a word"
                if isinstance(v, int) and not -1000 <= v <= 1000:
                    return f"{sid}.{eid}.{k} = {v} is far off the screen"
    return None


def format_layout(screens):
    """One element a line, so a change shows up as one line in git."""
    lines = ["{", f"  \"about\": {json.dumps(ABOUT)},", "  \"screens\": {"]
    sids = list(screens)
    for i, sid in enumerate(sids):
        lines.append(f"    {json.dumps(sid)}: {{")
        eids = list(screens[sid])
        width = max((len(json.dumps(e)) for e in eids), default=0)
        for j, eid in enumerate(eids):
            el = ", ".join(f"{json.dumps(k)}: {json.dumps(v)}" for k, v in screens[sid][eid].items())
            comma = "," if j < len(eids) - 1 else ""
            lines.append(f"      {json.dumps(eid) + ':':<{width + 1}} {{ {el} }}{comma}")
        lines.append("    }" + ("," if i < len(sids) - 1 else ""))
    lines += ["  }", "}", ""]
    return "\n".join(lines)


def save_layout(screens):
    """Writes screens.json, then the firmware's copy of it
    (screen_layout_values.h, made by make_header.py). Checks first that the
    header can be made, so a layout the firmware can't use isn't saved."""
    make_header.header_text(screens)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(LAYOUT), prefix=".screens-", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(format_layout(screens))
    os.chmod(tmp, 0o644)  # mkstemp makes it readable by its owner only
    os.replace(tmp, LAYOUT)
    if LAYOUT == make_header.LAYOUT:  # not a test's scratch copy
        make_header.write_header()


# ── The web server ─────────────────────────────────────────────────────────

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".json": "application/json"}


class Handler(http.server.BaseHTTPRequestHandler):
    fonts_json = b""

    def log_message(self, fmt, *args):
        pass  # quiet: the terminal only says where the editor is

    def _send(self, code, body, ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _error(self, code, message):
        self._send(code, json.dumps({"error": message}).encode())

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/fonts":
            return self._send(200, self.fonts_json)
        if path == "/api/layout":
            if not os.path.exists(LAYOUT):
                return self._send(200, b'{"screens": {}}')
            with open(LAYOUT, "rb") as f:
                return self._send(200, f.read())
        if path == "/":
            path = "/editor.html"
        full = os.path.realpath(os.path.join(WEB, path.lstrip("/")))
        if not full.startswith(os.path.realpath(WEB) + os.sep) or not os.path.isfile(full):
            return self._error(404, "not found")
        with open(full, "rb") as f:
            self._send(200, f.read(), TYPES.get(os.path.splitext(full)[1], "application/octet-stream"))

    def do_POST(self):
        if self.path != "/api/layout":
            return self._error(404, "not found")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length))
        except (ValueError, json.JSONDecodeError):
            return self._error(400, "that isn't a layout")
        problem = check_layout(data)
        if problem:
            return self._error(400, problem)
        try:
            save_layout(data["screens"])
        except ValueError as e:
            return self._error(400, str(e))
        except OSError as e:
            return self._error(500, f"couldn't write screens.json: {e}")
        self._send(200, b'{"saved": true}')


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def main():
    ap = argparse.ArgumentParser(description="The Cardputer screen layout editor.")
    ap.add_argument("--port", type=int, default=8737, help="port to use (0 = any free one)")
    ap.add_argument("--no-browser", action="store_true", help="don't open the browser")
    ap.add_argument("--layout", metavar="FILE", help=argparse.SUPPRESS)  # tests: a scratch copy
    ap.add_argument("--save-fonts", metavar="FILE",
                    help="save the letter shapes to FILE and stop (for check/check.mjs)")
    args = ap.parse_args()
    global LAYOUT
    if args.layout:
        LAYOUT = os.path.abspath(args.layout)

    try:
        Handler.fonts_json = json.dumps(read_fonts(), separators=(",", ":")).encode()
    except (OSError, ValueError, AttributeError) as e:
        print(f"Couldn't read the letter shapes: {e}", file=sys.stderr)
        return 1
    if args.save_fonts:
        with open(args.save_fonts, "wb") as f:
            f.write(Handler.fonts_json)
        return 0

    try:
        server = Server(("127.0.0.1", args.port), Handler)
    except OSError:
        if args.port == 0:
            raise
        server = Server(("127.0.0.1", 0), Handler)  # that port is busy: any free one
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    print(f"Layout editor: {url}", flush=True)
    print("Stop it with Ctrl+C.", flush=True)
    if not args.no_browser:
        threading.Timer(0.3, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
