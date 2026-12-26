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
            stdout = io.StringIO()
            stderr = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = noise.main([str(path)])
            return code, stdout.getvalue(), stderr.getvalue()

    def test_empty_and_header_only_files_report_errors(self):
        for contents in ("", "timestamp,gsr_raw\n"):
            with self.subTest(contents=contents):
                code, _out, stderr = self.run_main(contents)
                self.assertEqual(code, 1)
                self.assertIn("error:", stderr)

    def test_sensor_loss_on_first_row_reports_too_few_rows(self):
        contents = "timestamp,gsr_raw\n0.0,0\n"
        code, _out, stderr = self.run_main(contents)
        self.assertEqual(code, 1)
        self.assertIn("usable rows", stderr)

    def test_missing_values_and_gaps_are_rejected(self):
        for bad_index in (10, 11):
            rows = [
                f"{i / 10:.1f},{'' if i == 10 and bad_index == 10 else 1000}"
                for i in range(30)
                if i != bad_index or bad_index == 10
            ]
            code, _out, stderr = self.run_main("timestamp,gsr_raw\n" + "\n".join(rows))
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

    def test_valid_30s_recording_reports_all_sections(self):
        rows = [
            f"{i / 10:.1f},{1000.0 + (i % 7) * 0.5:.1f},{2.0 + (i % 3) * 0.2:.1f}"
            for i in range(300)
        ]
        csv_text = "# GSR Bias: used_mv:500\ntimestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("noise", out)
        self.assertIn("SD-write row", out)
        self.assertIn("slow wave:", out)
        self.assertIn("jumps:", out)
        self.assertIn("frozen rows", out)
        self.assertIn("spread: mean", out)
        self.assertNotIn("nan", out.lower())

    def test_short_3s_recording_reports_cleanly_without_nan(self):
        rows = [f"{i / 10:.1f},{1000.0 + (i % 5) * 0.3:.1f}" for i in range(30)]
        csv_text = "timestamp,gsr_raw\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("not enough data (< 10 s)", out)
        self.assertNotIn("nan", out.lower())

    def test_constant_flat_signal_does_not_divide_by_zero(self):
        rows = [f"{i / 10:.1f},1000.0,1.5" for i in range(150)]
        csv_text = "timestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("slow wave: 0 %", out)
        self.assertIn("jumps: none", out)
        self.assertIn("n/a (flat)", out)
        self.assertNotIn("nan", out.lower())

    def test_nonzero_start_time_reports_cleanly_without_nan(self):
        rows = [
            f"{35.0 + i / 10:.1f},{1000.0 + (i % 5) * 0.4:.1f}"
            for i in range(350)
        ]
        csv_text = "timestamp,gsr_raw\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("30 s stretches:", out)
        self.assertNotIn("nan", out.lower())

    def test_part_second_at_the_end_is_left_out_of_the_hum_by_second(self):
        def hum_line(count):
            rows = [
                f"{i / 10:.1f},{1000.0 + (i % 7) * 0.5:.1f},{50.0 if i >= 200 else 2.0 + (i // 10 % 3) * 0.2:.1f}"
                for i in range(count)
            ]
            code, out, stderr = self.run_main("timestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n")
            self.assertEqual(code, 0, stderr)
            return [line for line in out.splitlines() if "second by second" in line]

        # Rows 200-202 are a wild three-row start to second 20.
        self.assertEqual(len(hum_line(203)), 1)
        self.assertIn("±0.16 nS", hum_line(203)[0])
        # Three whole seconds always line up perfectly, so nothing is said.
        self.assertEqual(hum_line(35), [])

    def test_step_jump_is_detected(self):
        rows = [f"{i / 10:.1f},{1000.0 if i < 100 else 1020.0:.1f}" for i in range(200)]
        csv_text = "timestamp,gsr_raw\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("jumps (over", out)
        self.assertIn("+20.0", out)

    def test_sensor_loss_midway_uses_prefix(self):
        rows = [f"{i / 10:.1f},{1000.0 if i < 120 else 0.0:.1f}" for i in range(150)]
        csv_text = "timestamp,gsr_raw\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("sensor lost at 12.0 s", out)

    def test_single_empty_spread_cell_does_not_mask_frozen_stall(self):
        rows = []
        for i in range(150):
            if 50 <= i < 66:
                gsr = 1000.0
                spread = 0.0
            else:
                gsr = 1002.0 + (i % 7) * 0.8
                spread = 1.5 + (i % 5) * 0.4
            spread_str = "" if i == 10 else f"{spread:.1f}"
            rows.append(f"{i / 10:.1f},{gsr:.1f},{spread_str}")
        csv_text = "timestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertIn("frozen rows (hum column still too): 16 rows from 5.0 s", out)
        self.assertNotIn("nan", out.lower())

    def test_mostly_empty_spread_inside_stall_falls_back_cleanly(self):
        rows = []
        for i in range(150):
            if 50 <= i < 66:
                gsr = 1000.0
                spread_str = "0.0" if i in (50, 51) else ""
            else:
                gsr = 1002.0 + (i % 7) * 0.8
                spread_str = f"{1.5 + (i % 5) * 0.4:.1f}"
            rows.append(f"{i / 10:.1f},{gsr:.1f},{spread_str}")
        csv_text = "timestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n"
        code, out, stderr = self.run_main(csv_text)
        self.assertEqual(code, 0, stderr)
        self.assertNotIn("nan", out.lower())

    def test_equal_rows_at_the_first_sd_write_with_gaps_in_the_hum_column(self):
        def out_for(hum):
            rows = [
                f"{i / 10:.1f},{1001.0 if 98 <= i <= 104 else 1000 + (i * 37 % 11):.1f},{hum(i)}"
                for i in range(300)
            ]
            code, out, stderr = self.run_main("timestamp,gsr_raw,gsr_spread_ns\n" + "\n".join(rows) + "\n")
            self.assertEqual(code, 0, stderr)
            self.assertIn("at the first SD write: 7 nearly equal rows from 9.8 s", out)
            self.assertNotIn("nan", out.lower())
            return out

        # One value in the whole column: nothing to compare, so the odds decide.
        self.assertIn("no hum column, by chance odds", out_for(lambda i: "2.0" if i == 5 else ""))
        # One blank inside the run: the other values still count.
        out = out_for(lambda i: "" if i == 100 else f"{2 + i * 7 % 5 / 10:.1f}")
        self.assertIn("hum column changes by at most", out)


if __name__ == "__main__":
    unittest.main()
