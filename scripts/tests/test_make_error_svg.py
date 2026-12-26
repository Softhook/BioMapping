import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import make_error_svg as mes


class MakeErrorSvgTest(unittest.TestCase):
    def _write(self, td: str, name: str, text: str) -> Path:
        p = Path(td) / name
        p.write_text(text, encoding="utf-8")
        return p

    def test_valid_resistor_test_csv_produces_valid_svg(self):
        csv_text = (
            "# GSR Resistor Test:v1\n"
            "# OwnName: scary-cozy\n"
            "# TestStarted: 2026-12-17T14:32\n"
            "# Firmware: abc123\n"
            "# Measured: 2 of 2\n"
            "resistor,ohms,reading_ns,error_pct,note\n"
            "10k,10000,99950.0,-0.05,\n"
            "1M,1000000,1002.0,0.20,\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "test.csv", csv_text)
            points, subtitle = mes.read_sweep(str(p))
            svg = mes.draw(points, subtitle)
            root = ET.fromstring(svg)
            self.assertTrue(root.tag.endswith("svg"))
            self.assertIn(">scary-cozy, 17 December 2026, 14:32, abc123<", svg)

    def test_valid_typed_sweep_csv_produces_valid_svg(self):
        csv_text = (
            "Sweep on bench (2026-12-01: notes)\n"
            "Resistor,True_nS,Read_nS,Diff\n"
            "10 kΩ,100000,100100,100\n"
            "1 MΩ,1000,998,-2\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "typed.csv", csv_text)
            points, subtitle = mes.read_sweep(str(p))
            svg = mes.draw(points, subtitle)
            ET.fromstring(svg)
            self.assertIn("Reference sweep bench", svg)

    def test_xml_escapes_special_chars_and_comment_dashes(self):
        csv_text = (
            "# GSR Resistor Test:v1\n"
            "# OwnName: name <1&2> -- ok\n"
            "# TestStarted: 2026-12-17T14:32\n"
            "# Firmware: fw <a&b>\n"
            "# Measured: 3 of 3\n"
            "resistor,ohms,reading_ns,error_pct,note\n"
            "10k---bad,10000,100100.0,0.10,note <c&d> -- y\n"
            "----,100000,10000.0,0.00,\n"
            "1M,1000000,998.0,-0.20,\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "escape.csv", csv_text)
            points, subtitle = mes.read_sweep(str(p))
            svg = mes.draw(points, subtitle)
            ET.fromstring(svg)
            self.assertIn("&lt;1&amp;2&gt;", svg)
            self.assertIn("<!-- 10k- - -bad", svg)
            self.assertIn("<!-- - - - -", svg)

    def test_no_resistors_found_exits_cleanly(self):
        csv_text = (
            "# GSR Resistor Test:v1\n"
            "# Measured: 0 of 0\n"
            "resistor,ohms,reading_ns,error_pct,note\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "none.csv", csv_text)
            with self.assertRaises(SystemExit) as ctx:
                mes.read_sweep(str(p))
            self.assertIn("no resistors", str(ctx.exception).lower())

    def test_non_iso_test_started_falls_back_to_date_not_known(self):
        csv_text = (
            "# GSR Resistor Test:v1\n"
            "# OwnName: scary-cozy\n"
            "# TestStarted: not-a-date\n"
            "# Firmware: abc123\n"
            "# Measured: 2 of 2\n"
            "resistor,ohms,reading_ns,error_pct,note\n"
            "10k,10000,99950.0,-0.05,\n"
            "1M,1000000,1002.0,0.20,\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "bad_date.csv", csv_text)
            points, subtitle = mes.read_sweep(str(p))
            svg = mes.draw(points, subtitle)
            ET.fromstring(svg)
            self.assertIn("scary-cozy", subtitle)
            self.assertIn("date not known", subtitle)

    def test_empty_file_exits_cleanly(self):
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "empty.csv", "")
            with self.assertRaises(SystemExit) as ctx:
                mes.read_sweep(str(p))
            self.assertIn("empty", str(ctx.exception).lower())

    def test_truncated_resistor_test_exits_cleanly(self):
        csv_text = (
            "# GSR Resistor Test:v1\n"
            "# Measured: 2 of 2\n"
            "resistor,ohms,reading_ns,error_pct,note\n"
            "10k,10000,99950.0,-0.05,\n"
        )
        with tempfile.TemporaryDirectory() as td:
            p = self._write(td, "trunc.csv", csv_text)
            with self.assertRaises(SystemExit) as ctx:
                mes.read_sweep(str(p))
            self.assertIn("cut short", str(ctx.exception).lower())


if __name__ == "__main__":
    unittest.main()
