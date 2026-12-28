#!/bin/sh
# run_tests.sh — build and run the host-side unit test binaries.
# These compile firmware source files against a host C compiler (not the
# Flipper Zero ARM toolchain). test_gps_uart.c and test_sd_logger.c compile
# the real, unmodified core/gps_uart.c (with flipper/gps_uart_flipper.c) and
# core/sd_logger.c (with flipper/sd_logger_flipper.c) against
# tests/shims/ — a set of headers that fake just enough of the Flipper SDK
# (furi.h, furi_hal.h, expansion/expansion.h, storage/storage.h) for them to
# run on a host compiler, plus the _mock.c files that simulate USART1, I2C,
# and an in-memory filesystem so each test can inject bytes/values/files.
set -eu
cd "$(dirname "$0")"

mkdir -p build

run_tsan() {
    if [ "$(uname -s)" = "Linux" ] && command -v setarch >/dev/null 2>&1; then
        setarch "$(uname -m)" -R "$@"
    else
        "$@"
    fi
}

MODE="${RUN_TESTS_MODE:-full}"
RUN_TSAN="${RUN_TESTS_TSAN:-auto}"

while [ "$#" -gt 0 ]; do
    case "$1" in
        --quick)
            MODE="quick"
            ;;
        --full)
            MODE="full"
            ;;
        --tsan)
            RUN_TSAN="yes"
            ;;
        --no-tsan)
            RUN_TSAN="no"
            ;;
        -h|--help)
            cat <<'EOF'
Usage: ./run_tests.sh [--quick|--full] [--tsan|--no-tsan]

Modes:
  --quick   Run fast suite (skips ThreadSanitizer pass)
  --full    Run full suite (default)

TSAN override:
  --tsan    Force TSAN pass on
  --no-tsan Force TSAN pass off

Env alternatives:
  RUN_TESTS_MODE=quick|full
  RUN_TESTS_TSAN=auto|yes|no
EOF
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            echo "Run ./run_tests.sh --help" >&2
            exit 2
            ;;
    esac
    shift
done

if [ "$RUN_TSAN" = "auto" ]; then
    if [ "$MODE" = "quick" ]; then
        RUN_TSAN="no"
    else
        RUN_TSAN="yes"
    fi
fi

if [ "$MODE" != "quick" ] && [ "$MODE" != "full" ]; then
    echo "Invalid RUN_TESTS_MODE: $MODE (expected quick or full)" >&2
    exit 2
fi

if [ "$RUN_TSAN" != "yes" ] && [ "$RUN_TSAN" != "no" ]; then
    echo "Invalid RUN_TESTS_TSAN: $RUN_TSAN (expected auto, yes, or no)" >&2
    exit 2
fi

echo "== every C test checks something =="
python3 -B tests/must_check.py
python3 -B tests/test_checkers.py

echo
echo "== test_firmware (pipeline / CSV / calibration) =="
# core/ is plain C, so this build needs no Flipper shims.
gcc -Wall -Wextra -Werror -I . -I vendor/minmea -o build/test_firmware \
    core/biomap_pipeline.c core/biomap_format.c tests/test_firmware.c -lm
./build/test_firmware

echo
echo "== test_session (shared session logic and screen, fake device) =="
gcc -Wall -Wextra -Werror -I . -I vendor/minmea -o build/test_session \
    tests/test_session.c core/biomap_session.c core/cal_wizard.c core/biomap_screen.c \
    core/biomap_format.c core/biomap_pipeline.c \
    core/gsr_sensor.c core/gps_uart.c tests/minmea_host.c -lm
./build/test_session

echo
echo "== core/ builds with no Flipper headers =="
# Compile only: core/gsr_sensor.c and core/gps_uart.c are linked and tested
# through the Flipper side below. Without tests/shims on the include path,
# any Flipper call that crept into core/ fails here.
for f in core/*.c; do
    gcc -Wall -Wextra -Werror -c -o "build/core_$(basename "$f" .c).o" "$f"
done
# minmea, which core/gps_uart.c uses (see tests/minmea_host.c).
gcc -Wall -Wextra -Werror -I vendor/minmea -c -o build/minmea.o tests/minmea_host.c
echo "ok"

echo
echo "== core/ headers usable from C++ (the Cardputer's Arduino code) =="
g++ -std=c++17 -Wall -Wextra -Werror -I . -c -o build/cpp_link_check.o tests/core_cpp_link.cpp
g++ -o build/cpp_link_check build/cpp_link_check.o build/core_*.o build/minmea.o -lm
./build/cpp_link_check

echo
echo "== test_gps_uart (NMEA dispatch / RX framing) =="
gcc -Wall -Wextra -Werror -DFURI_SHIM_TRACK_DELAYS -I . -I flipper -I vendor/minmea -I tests/shims -o build/test_gps_uart \
    tests/test_gps_uart.c core/gps_uart.c flipper/gps_uart_flipper.c \
    flipper/core_fatal.c tests/shims/furi_hal_mock.c -lm
./build/test_gps_uart

echo
echo "== test_gsr_sensor (autoranging / TIA / disconnect debounce) =="
gcc -Wall -Wextra -Werror -I . -I flipper -I tests/shims -o build/test_gsr_sensor \
    tests/test_gsr_sensor.c core/gsr_sensor.c flipper/gsr_sensor_flipper.c \
    flipper/core_fatal.c flipper/em_scan_sampler.c \
    tests/shims/furi_hal_mock.c -lm -lpthread
./build/test_gsr_sensor

echo
if [ "$RUN_TSAN" = "yes" ]; then
    echo "== test_gsr_sensor, ThreadSanitizer pass (mutex/race verification) =="
    # One of two test binaries with genuine cross-thread concurrency (a real
    # background pthread running gsr_sensor_worker() against the main test
    # thread; the other is test_card_writer below) — gps_uart.c and sd_logger.c's
    # tests are single-threaded by design, so a TSAN pass adds nothing there.
    # This isn't a stand-in for the functional assertions above: TSAN doesn't
    # check VALUES are correct, only that no two threads touch the same memory
    # without a synchronization edge between them — exactly the property a
    # passing functional test can satisfy while still hiding a race (as
    # the GSR worker's `running`/`rf_enabled`/`rf_spi_busy` flags did, and as
    # this file's own `furi_test_tick` global did, both found by this exact
    # pass during the 2026-07-30 mutex review and fixed by making them
    # _Atomic). Keep this passing whenever the GSR threading changes.
    gcc -Wall -Wextra -Werror -fsanitize=thread -g -O1 -I . -I flipper -I tests/shims -o build/test_gsr_sensor_tsan \
        tests/test_gsr_sensor.c core/gsr_sensor.c flipper/gsr_sensor_flipper.c \
        flipper/core_fatal.c flipper/em_scan_sampler.c \
        tests/shims/furi_hal_mock.c -lm -lpthread
    run_tsan ./build/test_gsr_sensor_tsan
else
    echo "== skipping ThreadSanitizer pass (RUN_TESTS_TSAN=no) =="
fi

echo
echo "== test_sd_logger (auto-index / header / batch write) =="
gcc -Wall -Wextra -Werror -I . -I flipper -I tests/shims -o build/test_sd_logger \
    tests/test_sd_logger.c core/sd_logger.c flipper/sd_logger_flipper.c flipper/core_fatal.c \
    core/biomap_format.c tests/shims/storage_mock.c -lm
./build/test_sd_logger

echo
echo "== test_sd_blocks (shared SD logger, whole-block writes as on the Cardputer) =="
gcc -Wall -Wextra -Werror -I . -I tests/shims -o build/test_sd_blocks \
    tests/test_sd_blocks.c core/sd_logger.c core/biomap_format.c flipper/core_fatal.c -lm
./build/test_sd_blocks

echo
echo "== test_card_file (Cardputer recording file: carrying on after a failed card write) =="
# card_file.c is built into the test, with its file calls going to a pretend card.
gcc -Wall -Wextra -Werror -I . -o build/test_card_file tests/test_card_file.c
./build/test_card_file

echo
echo "== test_card_writer (Cardputer recordings: a slow, failing, stuck or dead card) =="
# card_writer.c and card_file.c are built into the test, as above.
gcc -Wall -Wextra -Werror -pthread -I . -I core -I tests/shims -o build/test_card_writer \
    tests/test_card_writer.c cardputer/src/write_queue.c core/sd_logger.c \
    core/biomap_format.c flipper/core_fatal.c -lm
./build/test_card_writer

if [ "$RUN_TSAN" = "yes" ]; then
    echo
    echo "== test_card_writer, ThreadSanitizer pass (writer-thread race verification) =="
    gcc -Wall -Wextra -Werror -fsanitize=thread -g -O1 -pthread -I . -I core -I tests/shims -o build/test_card_writer_tsan \
        tests/test_card_writer.c cardputer/src/write_queue.c core/sd_logger.c \
        core/biomap_format.c flipper/core_fatal.c -lm
    run_tsan ./build/test_card_writer_tsan
fi

echo
echo "== test_settings_store (Cardputer settings and calibration: failing card, power cuts) =="
# settings_store.c is built into the test, as above.
gcc -Wall -Wextra -Werror -I . -I core -o build/test_settings_store \
    tests/test_settings_store.c core/biomap_format.c -lm
./build/test_settings_store

echo
echo "== test_recording_list (Cardputer Wi-Fi Files list: a card that fails part-way) =="
# recording_list.c is built into the test, as above.
gcc -Wall -Wextra -Werror -I . -I core -o build/test_recording_list \
    tests/test_recording_list.c cardputer/src/wifi_files_rules.c -lm
./build/test_recording_list
python3 -c '
import json
whole, newest, short, empty = [json.loads(line) for line in open("build/test_recording_list.json")]
assert whole["ssid"] == "scary-\"cozy\"" and whole["battery"] == -1
assert (whole["total"], whole["truncated"], whole["incomplete"]) == (5, False, False)
assert whole["files"][0] == {"name": "biomap_0011_nodate.csv", "size": 1100}
assert len(whole["files"]) == 5
assert (newest["total"], newest["truncated"], len(newest["files"])) == (5, True, 2)
assert short["incomplete"] is True
assert empty["files"] == [] and empty["incomplete"] is False
print("  Python json verification: ok")
'

echo
echo "== test_resistor_test (Cardputer GSR Resistor Test: the steps, the file, and the graph drawn from it) =="
# resistor_test.c and card_file.c are built into the test, as above.
gcc -Wall -Wextra -Werror -I . -I core -o build/test_resistor_test \
    tests/test_resistor_test.c core/biomap_format.c -lm
./build/test_resistor_test
python3 -B ../scripts/make_error_svg.py build/gsr_test_scary-cozy_0001.csv
python3 -c '
import subprocess, sys
import xml.etree.ElementTree as ET
svg = open("build/gsr_test_scary-cozy_0001.svg", encoding="utf-8").read()
ET.fromstring(svg)
assert svg.count("<circle") == 20 and "scary-cozy, 17 December 2026, 14:32" in svg
assert "No resistor: leads -1.9 nS" in svg
# Cut short, between two rows and part-way through the last one: refused.
whole = open("build/gsr_test_scary-cozy_0001.csv", encoding="utf-8").read()
for cut in (whole[:whole.rindex("9M,")], whole[:-12]):
    open("build/gsr_test_cut.csv", "w", encoding="utf-8").write(cut)
    r = subprocess.run([sys.executable, "-B", "../scripts/make_error_svg.py", "build/gsr_test_cut.csv"],
                       capture_output=True, text=True)
    assert r.returncode != 0 and "cut short" in r.stderr, r
print("  graph: ok")
'

echo
echo "== test_card_driver (Cardputer SD card: ESP-IDF's driver with a pretend card) =="
# ESP-IDF's own files are unchanged, so their warnings (-w) aren't ours to fix.
for f in vendor/esp_sd/*.c; do
    gcc -w -I tests/shims/esp -I vendor/esp_sd/include -c -o "build/esp_sd_$(basename "$f" .c).o" "$f"
done
gcc -Wall -Wextra -Werror -isystem tests/shims/esp -isystem vendor/esp_sd/include \
    -c -o build/card_driver.o cardputer/src/card_driver.c
g++ -std=c++17 -Wall -Wextra -Werror -I . -isystem tests/shims/esp -isystem vendor/esp_sd/include \
    -o build/test_card_driver tests/test_card_driver.cpp build/card_driver.o build/esp_sd_*.o
./build/test_card_driver

echo
echo "== test_em_scan_cal (EM Scanner RF noise calibration & persistence) =="
gcc -Wall -Wextra -Werror -I . -I flipper -I tests/shims -o build/test_em_scan_cal \
    tests/test_em_scan_cal.c flipper/em_scan_cal.c core/biomap_format.c \
    tests/shims/storage_mock.c -lm
./build/test_em_scan_cal

echo
echo "== test_em_scan_rf (CC1101 sub-GHz sweep: init/deinit sequencing, peak-hold, per-band snapshot) =="
# Own dedicated mock (furi_hal_subghz_mock.c), not furi_hal_mock.c — see that
# file's banner for why the two are mutually exclusive per test binary.
gcc -Wall -Wextra -Werror -I . -I flipper -I tests/shims -o build/test_em_scan_rf \
    tests/test_em_scan_rf.c flipper/em_scan_rf.c \
    tests/shims/furi_hal_subghz_mock.c -lm
./build/test_em_scan_rf

echo
echo "== test_cues (each cue's light and tones on the Flipper) =="
gcc -Wall -Wextra -Werror -I . -I tests/shims -o build/test_cues \
    tests/test_cues.c flipper/biomap_cues_flipper.c tests/shims/cue_mock.c -lm
./build/test_cues

echo
echo "== test_cardputer_time (Cardputer: setting the clock, waking the GPS, the 10 Hz ticks, local time, processor speed) =="
gcc -Wall -Wextra -Werror -I . -I core -I vendor/minmea -o build/test_cardputer_time \
    tests/test_cardputer_time.c cardputer/src/clock_rule.c cardputer/src/wake_watch.c \
    cardputer/src/tick_schedule.c cardputer/src/clock_local.c core/biomap_pipeline.c \
    core/biomap_format.c tests/minmea_host.c -lm
./build/test_cardputer_time

echo
echo "== test_cardputer_keys (Cardputer: keyboard, G0 button, hold to stop, armed start) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_cardputer_keys \
    tests/test_cardputer_keys.c cardputer/src/tca8418_keys.c cardputer/src/button_debounce.c \
    cardputer/src/hold_to_stop.c cardputer/src/armed_start.c -lm
./build/test_cardputer_keys

echo
echo "== test_cardputer_motion (Cardputer: which way up it is, and the motion sums in each row) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_cardputer_motion \
    tests/test_cardputer_motion.c cardputer/src/orientation.c cardputer/src/motion_sums.c -lm
./build/test_cardputer_motion

echo
echo "== test_cardputer_sound (Cardputer: beeps and the start-up chime) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_cardputer_sound \
    tests/test_cardputer_sound.c cardputer/src/speaker_dsp.c cardputer/src/splash_chime.c -lm
./build/test_cardputer_sound

echo
echo "== test_cardputer_splash (Cardputer: the start-up animation) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_cardputer_splash \
    tests/test_cardputer_splash.c cardputer/src/splash_anim.c -lm
./build/test_cardputer_splash

echo
echo "== test_gsr_audio (Cardputer: the skin signal played as sound) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_gsr_audio \
    tests/test_gsr_audio.c cardputer/src/gsr_audio.c core/biomap_pipeline.c core/biomap_format.c \
    -lm
./build/test_gsr_audio

echo
echo "== test_cardputer_files (Cardputer: file and device names, Wi-Fi Files, ZIP, the card queue) =="
gcc -Wall -Wextra -Werror -I . -I core -o build/test_cardputer_files \
    tests/test_cardputer_files.c cardputer/src/wifi_files_rules.c cardputer/src/zip_stream.c \
    cardputer/src/write_queue.c core/device_name.c core/biomap_format.c -lm
./build/test_cardputer_files
python3 -c '
import zipfile
with zipfile.ZipFile("build/test_zip_stream.zip", "r") as zf:
    assert zf.testzip() is None
    assert zf.namelist() == ["biomap_2026-11-21_14-32-06.csv", "empty.csv"]
    assert zf.read("biomap_2026-11-21_14-32-06.csv") == b"123456789"
    assert zf.read("empty.csv") == b""
    info = zf.getinfo("biomap_2026-11-21_14-32-06.csv")
    assert info.date_time == (2026, 11, 21, 14, 32, 6)
print("  Python zipfile verification: ok")
'

echo
echo "== test_battery_rules (Cardputer battery: on battery, charging, full, switch off) =="
gcc -Wall -Wextra -Werror -I . -o build/test_battery_rules \
    tests/test_battery_rules.c cardputer/src/battery_rules.c -lm
./build/test_battery_rules

echo
echo "== test_load_test (Cardputer battery: never read during a recording) =="
g++ -std=c++17 -Wall -Wextra -Werror -I . -I core -isystem tests/shims/arduino \
    -o build/test_load_test tests/test_load_test.cpp cardputer/src/load_test.cpp
./build/test_load_test
# load_test.cpp holds the block, so no other file may read the battery.
if grep -rnE "analogRead|adc_oneshot|adc1_get|getBattery" cardputer/src | grep -v "^cardputer/src/load_test.cpp:"; then
    echo "The battery is read outside load_test.cpp, which holds the block during recordings" >&2
    exit 1
fi
echo "  only load_test.cpp reads the battery: ok"

echo
echo "== test_sound_level (sound logger: A-weighting and loudness maths) =="
gcc -Wall -Wextra -Werror -I . -o build/test_sound_level \
    tests/test_sound_level.c cardputer_sound/src/sound_level.c -lm
./build/test_sound_level

echo
echo "== test_audio_recorder (audio recorder: 10s delay, flip-to-record, WAV header, peak limiter) =="
gcc -Wall -Wextra -Werror -I . -o build/test_audio_recorder \
    tests/test_audio_recorder.c cardputer_audio/src/flip_recorder.c \
    cardputer_audio/src/wav_header.c cardputer_audio/src/audio_limiter.c -lm
./build/test_audio_recorder

echo
echo "== test_bt_stream (BLE serial profile lifecycle / send-or-drop logic) =="
gcc -Wall -Wextra -Werror -I . -I flipper -I tests/shims -o build/test_bt_stream \
    tests/test_bt_stream.c flipper/bt_stream.c core/biomap_format.c \
    tests/shims/bt_ble_mock.c -lm
./build/test_bt_stream


echo
echo "== contract artifacts (real C BLE packet + CSVs verified by JS & Python) =="
gcc -Wall -Wextra -Werror -I . -I core -I tests/shims -o build/emit_contract_artifacts \
    tests/emit_contract_artifacts.c core/sd_logger.c core/biomap_format.c \
    flipper/core_fatal.c -lm
./build/emit_contract_artifacts build/contract
python3 -B ../scripts/tests/verify_firmware_artifacts.py build
node ../visualiser/tests/support/verify_firmware_artifacts.mjs build

echo
echo "== test_build_rev (the build code in each recording's \"# Firmware\" line) =="
python3 -B tests/test_build_rev.py

echo
echo "== test_make_header (Cardputer screen layout: the header made from screens.json) =="
python3 -B -m unittest discover -s cardputer/layout/check -p 'test_make_header.py'
