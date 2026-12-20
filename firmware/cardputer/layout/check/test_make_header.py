import os
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import make_header


class AtomicWriteTest(unittest.TestCase):
    def test_existing_file_stays_complete_until_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "screen_layout_values.h"
            target.write_text("old header", encoding="utf-8")
            replace = os.replace
            observed = []

            def replace_after_check(source, destination):
                observed.append(target.read_text(encoding="utf-8"))
                observed.append(Path(source).read_text(encoding="utf-8"))
                replace(source, destination)

            with mock.patch.object(make_header.os, "replace", side_effect=replace_after_check):
                make_header.write_header(make_header.LAYOUT, str(target))

            self.assertEqual(observed[0], "old header")
            self.assertEqual(observed[1], target.read_text(encoding="utf-8"))
            self.assertIn("namespace screen_layout", observed[1])

    def test_failed_replace_leaves_existing_file_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "screens.json"
            target.write_text("old layout", encoding="utf-8")
            with mock.patch.object(make_header.os, "replace", side_effect=OSError("write failed")):
                with self.assertRaisesRegex(OSError, "write failed"):
                    make_header.write_atomic(str(target), "new layout")
            self.assertEqual(target.read_text(encoding="utf-8"), "old layout")
            self.assertEqual(list(Path(directory).iterdir()), [target])

    def test_recording_marks_must_stay_square(self):
        with open(make_header.LAYOUT, encoding="utf-8") as f:
            screens = json.load(f)["screens"]
        for sid, eid in make_header.SQUARE_BOXES:
            changed = copy.deepcopy(screens)
            changed[sid][eid]["w"] += 1
            with self.subTest(screen=sid):
                with self.assertRaisesRegex(ValueError, "must stay square"):
                    make_header.header_text(changed)

    def test_shared_layout_rules_are_enforced(self):
        with open(make_header.LAYOUT, encoding="utf-8") as f:
            screens = json.load(f)["screens"]
        for group in make_header.SHARED_GROUPS:
            first, second = group["items"][:2]
            changed = copy.deepcopy(screens)
            field = group.get("fields", ["y"])[0]
            if field in ("w", "h", "x_rec", "size", "maxw"):
                changed[second[0]][second[1]][field] += 1
            else:
                if field == "align":
                    changed[second[0]][second[1]][field] = "right"
                else:
                    changed[second[0]][second[1]][field] += 1
            with self.subTest(rule=group["id"], first=first, second=second):
                with self.assertRaisesRegex(ValueError, group["id"]):
                    make_header.header_text(changed)


if __name__ == "__main__":
    unittest.main()
