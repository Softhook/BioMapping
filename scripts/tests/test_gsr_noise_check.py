import contextlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import gsr_noise_check as noise


class GsrNoiseCheckTest(unittest.TestCase):
    def run_main(self, contents):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "recording.csv"
            path.write_text(contents, encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = noise.main([str(path)])
            return code, stderr.getvalue()

    def test_empty_and_header_only_files_report_errors(self):
        for contents in ("", "timestamp,gsr_raw\n"):
            with self.subTest(contents=contents):
                code, stderr = self.run_main(contents)
                self.assertEqual(code, 1)
                self.assertIn("error:", stderr)

    def test_sensor_loss_on_first_row_reports_too_few_rows(self):
        contents = "timestamp,gsr_raw\n0.0,0\n"
        code, stderr = self.run_main(contents)
        self.assertEqual(code, 1)
        self.assertIn("usable rows", stderr)

    def test_missing_values_and_gaps_are_rejected(self):
        for bad_index in (10, 11):
            rows = [
                f"{i / 10:.1f},{'' if i == 10 and bad_index == 10 else 1000}"
                for i in range(30)
                if i != bad_index or bad_index == 10
            ]
            code, stderr = self.run_main("timestamp,gsr_raw\n" + "\n".join(rows))
            self.assertEqual(code, 1)
            self.assertIn("finite" if bad_index == 10 else "10 Hz", stderr)

    def test_one_bad_file_does_not_hide_a_later_file_error(self):
        with tempfile.TemporaryDirectory() as td:
            paths = [Path(td) / "empty.csv", Path(td) / "header.csv"]
            paths[0].write_text("", encoding="utf-8")
            paths[1].write_text("timestamp,gsr_raw\n", encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = noise.main([str(path) for path in paths])
            self.assertEqual(code, 1)
            self.assertEqual(stderr.getvalue().count("error:"), 2)


if __name__ == "__main__":
    unittest.main()
