#!/usr/bin/env python3
"""Download .wav recordings from the Cardputer audio recorder over USB serial.

Usage:
    ~/.platformio/penv/bin/python firmware/cardputer_audio/tools/pull_wav.py
    ~/.platformio/penv/bin/python firmware/cardputer_audio/tools/pull_wav.py --out tracks/audio
"""

import argparse
import glob
import os
import sys
import time

import serial


def find_port() -> str:
    candidates = sorted(glob.glob("/dev/cu.usbmodem*"))
    if not candidates:
        sys.exit("No Cardputer USB port found (/dev/cu.usbmodem*). Is it plugged in?")
    return candidates[0]


def read_line_skip_logs(ser: serial.Serial, timeout: float = 5.0) -> str:
    deadline = time.time() + timeout
    while time.time() < deadline:
        raw = ser.readline()
        if not raw:
            continue
        line = raw.decode("utf-8", "replace").strip()
        if not line or line.startswith("[Audio]"):
            continue
        return line
    raise TimeoutError("Timed out waiting for response from Cardputer")


def list_files(ser: serial.Serial) -> list[tuple[str, int]]:
    ser.reset_input_buffer()
    ser.write(b"LS\n")
    ser.flush()
    files: list[tuple[str, int]] = []
    while True:
        line = read_line_skip_logs(ser)
        if line == "END":
            return files
        if line.startswith("ERR"):
            raise RuntimeError(f"Device returned: {line}")
        if line.startswith("FILE "):
            parts = line.split()
            if len(parts) == 3:
                files.append((parts[1], int(parts[2])))


def download_file(ser: serial.Serial, name: str, out_path: str) -> int:
    ser.reset_input_buffer()
    ser.write(f"GET {name}\n".encode("ascii"))
    ser.flush()
    hdr = read_line_skip_logs(ser)
    if hdr.startswith("ERR"):
        raise RuntimeError(f"Device returned: {hdr}")
    if not hdr.startswith("DATA "):
        raise RuntimeError(f"Unexpected header: {hdr!r}")
    expected = int(hdr.split()[1])

    buf = bytearray()
    deadline = time.time() + max(15.0, expected / 20000.0)
    while len(buf) < expected:
        if time.time() > deadline:
            raise TimeoutError(f"Short read for {name}: got {len(buf)} of {expected} bytes")
        chunk = ser.read(min(4096, expected - len(buf)))
        if chunk:
            buf.extend(chunk)

    # Consume trailing DONE line
    try:
        read_line_skip_logs(ser, timeout=2.0)
    except TimeoutError:
        pass

    with open(out_path, "wb") as f:
        f.write(buf)
    return len(buf)


def main() -> None:
    ap = argparse.ArgumentParser(description="Pull WAV recordings from Cardputer over USB.")
    ap.add_argument("--port", default=None, help="Serial port (auto-detected if omitted)")
    ap.add_argument("--out", default="tracks/audio", help="Output folder (default: tracks/audio)")
    args = ap.parse_args()

    port = args.port or find_port()
    os.makedirs(args.out, exist_ok=True)

    with serial.Serial(port, 115200, timeout=0.5) as ser:
        time.sleep(0.5)
        files = list_files(ser)
        if not files:
            print("No .wav files found on the Cardputer.")
            return
        print(f"Found {len(files)} file(s) on {port}:")
        for name, size in files:
            dest = os.path.join(args.out, name)
            n = download_file(ser, name, dest)
            print(f"  saved {dest} ({n:,} bytes)")


if __name__ == "__main__":
    main()
