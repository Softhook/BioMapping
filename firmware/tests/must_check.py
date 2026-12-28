#!/usr/bin/env python3
"""Fails if a C test checks nothing.

run_tests.sh runs this first. Each test_...() function in tests/, and each
main(), must contain an assert(), or call a function in the same file that
does. It reads the text only, so it can't see an assert inside an `if` that
never runs.
"""
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
# Comments, strings and characters, blanked so a brace inside one doesn't count.
SKIP = re.compile(r'/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'', re.S)
FUNCTION = re.compile(r"^(?:static )?(?:[\w*]+ )+\*?(\w+)\([^;{}]*\)\s*\{", re.M)
MACRO = re.compile(r"^#define (\w+)\((?:[^\n\\]|\\.|\\\n)*", re.M)


def blocks(text):
    """Each function's and macro's name, with the text inside it."""
    found = {m[1]: m[0] for m in MACRO.finditer(text)}
    for m in FUNCTION.finditer(text):
        depth, end = 1, m.end()
        while depth and end < len(text):
            depth += {"{": 1, "}": -1}.get(text[end], 0)
            end += 1
        found[m[1]] = text[m.end():end]
    return found


def without_checks(text):
    """The names of the tests in this file that never reach an assert()."""
    inside = blocks(SKIP.sub(" ", text))
    calls = {name: set(re.findall(r"\b(\w+)\s*\(", body)) for name, body in inside.items()}
    checking = {"assert", "exit"}  # exit: test_load_test.cpp's own check() ends the program
    while True:
        more = {name for name, called in calls.items() if called & checking} - checking
        if not more:
            break
        checking |= more
    tests = [name for name in inside if name.startswith("test_") or name == "main"]
    return [name for name in tests if name not in checking]


def main():
    bad = []
    files = [p for p in sorted(HERE.glob("test_*.c*")) if p.suffix in (".c", ".cpp")]
    for path in files:
        bad += [f"  {path.name}: {name}()" for name in without_checks(path.read_text())]
    if bad:
        print("These tests check nothing (no assert):", *bad, sep="\n")
        return 1
    print(f"every test in {len(files)} files checks something")
    return 0


if __name__ == "__main__":
    sys.exit(main())
