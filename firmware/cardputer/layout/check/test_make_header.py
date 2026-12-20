import os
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


if __name__ == "__main__":
    unittest.main()
