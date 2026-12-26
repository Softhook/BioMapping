"""Verify real compiled firmware artifacts through scripts/workshop_collect.py.

Usage: python3 -B scripts/tests/verify_firmware_artifacts.py firmware/build
"""

import json
import sys
import zipfile
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import workshop_collect as wc


def main() -> int:
    build_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "build").resolve()
    contract_dir = build_dir / "contract"

    for name in ("gps_gsr.csv", "gps_gsr_rf.csv", "gsr_only.csv", "cardputer_motion.csv"):
        csv_path = contract_dir / name
        res = wc.verify_csv_file(csv_path)
        assert res.ok and res.status == "checksum_ok", f"{name}: {res}"
        assert res.warnings == (), f"{name}: unexpected warnings {res.warnings}"

    listing_path = build_dir / "test_recording_list.json"
    assert listing_path.exists(), f"missing {listing_path}"
    records = [json.loads(line) for line in listing_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    for rec in records:
        for entry in rec.get("files", []):
            assert wc.remote_name_valid(entry["name"]), f"invalid filename from recording_list.c: {entry['name']}"

    zip_path = build_dir / "test_zip_stream.zip"
    assert zip_path.exists(), f"missing {zip_path}"
    with zipfile.ZipFile(zip_path, "r") as zf:
        assert zf.testzip() is None, "test_zip_stream.zip failed CRC check"
        for name in zf.namelist():
            assert wc.remote_name_valid(name), f"invalid filename from zip_stream.c: {name}"

    print("  Python contract verification (4 CSV modes + recording_list + zip_stream): ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
