#!/usr/bin/env python3
"""Tests the C tests: breaks the lines changed since the last push, one small
break at a time, and lists the breaks no test noticed.

    python3 firmware/tests/break_check.py
    python3 firmware/tests/break_check.py --since=HEAD~3 --seconds=120

The project's files are never touched. Each break goes into a copy of its file
in a temporary folder, and the test programs that use that file are built from
the copy, with the gcc lines in run_tests.sh. The pre-push hook runs this too,
only as advice. visualiser/tests/manual/break_check does the same for the app.
"""
import argparse
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKERS = max(2, (os.cpu_count() or 4) - 4)
OPPOSITE = {"<": ">=", ">": "<=", "<=": ">", ">=": "<", "==": "!=", "!=": "==",
            "&&": "||", "||": "&&", "+": "-", "-": "+", "*": "/"}
# What to leave alone: comments, strings, characters and # lines.
SKIP = re.compile(r'/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\''
                  r'|^[ \t]*#(?:[^\n\\]|\\.|\\\n)*', re.S | re.M)
OPERATOR = re.compile(r" (<=|>=|==|!=|&&|\|\||<|>|\+|-|\*) (?=[\w(\-!&*])")
STATEMENT = re.compile(r"^[ \t]+((?:[\w\->.\[\]]+(?: [+\-|&]?= |\+\+|--)|[a-z_]\w+\()[^;{}]*;)[ \t]*$",
                       re.M)
TRUE_FALSE = re.compile(r"\breturn (true|false);")
# Not worth taking out: it can't be, or it only writes to the log.
LEAVE = re.compile(r"(return|break|continue|assert|core_check|printf|\w*_log|furi_log_\w)\b", re.I)


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def changed_lines(base):
    """The line numbers changed since `base`, by source file."""
    changed, lines = {}, set()
    diff = git("diff", "-U0", "--no-ext-diff", "--relative", base, "--", "*.c", "*.cpp",
               ":!tests", ":!vendor")
    for text in diff.splitlines():
        if text.startswith("+++ "):
            lines = set()
            if text != "+++ /dev/null":
                changed[re.sub("^b/", "", text[4:])] = lines
        hunk = re.match(r"@@ \S+ \+(\d+)(?:,(\d+))? @@", text)
        if hunk:
            first, count = int(hunk[1]), int(hunk[2] or 1)
            lines.update(range(first, first + count))
    for file in git("ls-files", "--others", "--exclude-standard", "*.c", "*.cpp").splitlines():
        if not file.startswith(("tests/", "vendor/")):
            changed[file] = set(range(1, (ROOT / file).read_text().count("\n") + 2))
    return changed


def breaks_in(source):
    """(line, start, end, new text, what) for each small break in a C file."""
    bare = SKIP.sub(lambda m: re.sub(r"[^\n]", " ", m[0]), source)
    found = []

    def add(start, end, text, what):
        found.append((source.count("\n", 0, start) + 1, start, end, text, what))

    for m in OPERATOR.finditer(bare):
        before = bare[:m.start()].rstrip()
        if before[-1:] in "(,=;{":
            continue  # a sign or a pointer, not a sum
        if m[1] == "*" and re.search(r"\b(char|void|int|float|const|u?int\d+_t|[A-Z]\w+)$", before):
            continue  # a pointer type
        add(m.start(1), m.end(1), OPPOSITE[m[1]], f"{m[1]} made {OPPOSITE[m[1]]}")
    for m in STATEMENT.finditer(bare):
        if not LEAVE.match(m[1]):
            add(m.start(1), m.end(1), ";", "taken out")
    for m in TRUE_FALSE.finditer(bare):
        other = "false" if m[1] == "true" else "true"
        add(m.start(1), m.end(1), other, f"{m[1]} made {other}")
    return found


def test_programs():
    """Each test program's build line in run_tests.sh, and the files it uses."""
    script = (ROOT / "run_tests.sh").read_text().replace("\\\n", " ")
    programs = {}
    for line in script.splitlines():
        out = re.match(r"\s*(?:gcc|g\+\+) .*-o build/(test_\w+) ", line)
        if not out or "$" in line or "-fsanitize" in line:
            continue
        files = set(re.findall(r"\b[\w/]+\.(?:cpp|c)\b", line))
        for test in [f for f in files if f.startswith("tests/")]:
            files |= set(re.findall(r'#include "([\w/]+\.c)"', (ROOT / test).read_text()))
        programs[out[1]] = (" ".join(line.split()), files)
    return programs


def fails(program, build, folder, changed=None, limit=60):
    """Builds and runs one test program in `folder`. None if it doesn't build.

    `changed` is a (file, text) to use in place of the project's own file.
    """
    (folder / "build").mkdir(parents=True, exist_ok=True)
    for flag in ("-Werror", "-Wall", "-Wextra"):
        build = build.replace(f"{flag} ", "")
    build = build.replace(f"-o build/{program}", f"-w -o {folder}/build/{program}")
    if changed:
        file, text = changed
        copy = folder / file
        copy.parent.mkdir(parents=True, exist_ok=True)
        copy.write_text(text)
        build = build.replace(f" {file}", f" {copy}")
        # The copy is found first by a test that #includes the file, and still
        # finds the headers beside the real one.
        compiler, rest = build.split(" ", 1)
        build = f"{compiler} -iquote {folder} -iquote {(ROOT / file).parent} {rest}"
    if subprocess.run(build, shell=True, cwd=ROOT, capture_output=True).returncode:
        return None
    try:
        run = subprocess.run([f"build/{program}"], cwd=folder, capture_output=True, timeout=limit)
    except subprocess.TimeoutExpired:
        return True
    return run.returncode != 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--since", default="origin/main")
    parser.add_argument("--seconds", type=float, default=60)
    options = parser.parse_args()

    changed = changed_lines(git("merge-base", options.since, "HEAD").strip())
    programs = test_programs()
    planned, untested = [], []
    for file, lines in sorted(changed.items()):
        users = [name for name, (_, files) in programs.items() if file in files]
        source = (ROOT / file).read_text()
        breaks = [b for b in breaks_in(source) if b[0] in lines]
        if breaks and not users:
            untested.append(file)
        turns = {}
        for b in breaks if users else []:
            turns[b[0]] = turns.get(b[0], 0) + 1
            planned.append((turns[b[0]], file, source, users, b))
    if not planned and not untested:
        print(f"Break check: no C code to break since {options.since}.")
        return
    # Mixed up, the same way each time, so that running out of time leaves some
    # tried in every file; and the first of each line before any second.
    random.Random(1).shuffle(planned)
    planned.sort(key=lambda p: p[0])

    os.nice(10)  # give way to whatever else the computer is doing
    results, broken = [], set()
    top = Path(tempfile.mkdtemp(prefix="break-check-"))
    try:
        with ThreadPoolExecutor(WORKERS) as pool:
            needed = sorted({name for p in planned for name in p[3]})
            if needed:
                print(f"Break check: {len(planned)} possible breaks on the C lines changed since "
                      f"{options.since}.", flush=True)
            asis = list(pool.map(lambda n: fails(n, programs[n][0], top / n), needed))
            broken = {name for name, failed in zip(needed, asis) if failed is not False}
            stop_at = time.time() + options.seconds

            def attempt(job):
                number, (_, file, source, users, (line, start, end, text, what)) = job
                folder = top / f"break_{number}"
                result, built = "missed", False
                for name in users:
                    if name in broken:
                        continue
                    if time.time() > stop_at:
                        return None
                    failed = fails(name, programs[name][0], folder,
                                   (file, source[:start] + text + source[end:]))
                    built = built or failed is not None
                    if failed:
                        result = "noticed"
                        break
                shutil.rmtree(folder, ignore_errors=True)
                row = source.splitlines()[line - 1].strip()
                return (result if built else "no build", file, line, what, row)

            results = list(pool.map(attempt, enumerate(planned)))
    finally:
        shutil.rmtree(top, ignore_errors=True)

    tried = [r for r in results if r and r[0] != "no build"]
    missed = sorted(r[1:] for r in tried if r[0] == "missed")
    if planned:
        print(f"Tests noticed {len(tried) - len(missed)} of the {len(tried)} breaks tried.")
    if None in results:
        print(f"Out of time for {results.count(None)} more: --seconds=120 gives it longer.")
    if missed:
        print("\nNo test noticed, or none runs the line:")
        for file, line, what, row in missed:
            print(f"  {file}:{line}  {what}\n      {row[:90]}")
    script = (ROOT / "run_tests.sh").read_text()
    for heading, files in (
            ("Changed, but in no test program:", [f for f in untested if f not in script]),
            ("Has a test, but one this can't build:", [f for f in untested if f in script])):
        if files:
            print(f"\n{heading}")
            for file in files:
                print(f"  {file}")
    if broken:
        print(f"\nNot used, as they fail anyway: {', '.join(sorted(broken))}")
    if missed:
        print("\nOnly pointers: some of these make no difference to anyone. "
              "Read the line, and add a check if breaking it would matter.")


if __name__ == "__main__":
    sys.exit(main())
