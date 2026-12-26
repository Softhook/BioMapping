#pragma once

// One battery test: a short extra load, switched on and off, while the
// battery reading (G10) is watched. battery_rules.h turns the results into
// an answer.
//
// The load is the IR LED (G44, through 22 ohm to ground), lit steadily
// rather than with the 38 kHz flicker remote controls use, so nothing reacts
// to it, plus one busy processor core. Both work with the screen off.
//
// A test is the load off for LOAD_TEST_HALF_MS, then on for as long,
// LOAD_TEST_REPS times over, 1.2 s in all. In each half the reading is taken
// every 1 ms from LOAD_TEST_SKIP_MS on: on battery, nine tenths of the dip
// has arrived 12 ms after the load comes on (measured), so the rest of the
// half sits at the new level. The dip is the mean of the "off" readings
// minus the mean of the "on" readings; because they take turns, a battery
// slowly rising or falling doesn't count as a dip.
//
// Tests run at start-up (in the big battery view) and on the quiet menu
// screens, at 240 MHz (the dip is about 3 mV smaller at the menu's 80 MHz),
// and stop the moment a key is pressed (battery_cardputer.cpp).
//
// Never during a recording: a reading holds up the main loop, which could
// cost a row, and a test's load switches at the GSR's own rhythm. Every
// battery reading goes through the functions below, and all of them refuse
// while a recording runs. Nothing else may read the battery pin
// (run_tests.sh checks).

#include <stdint.h>

#include "battery_rules.h"

static const uint32_t LOAD_TEST_HALF_MS = 100;
static const uint32_t LOAD_TEST_SKIP_MS = 16;
static const int LOAD_TEST_REPS = 6;
// A test counts only if every half got at least this many readings. A
// half has room for about 80 (one a millisecond after LOAD_TEST_SKIP_MS),
// less whatever idle() takes. With fewer than this the dip is too unsure:
// the test is marked disturbed.
static const uint32_t LOAD_TEST_MIN_READINGS = 20;

// Sets up the LED pin, the battery pin and the busy-core task. Call once.
void load_test_begin(void);

// Runs one test, which takes 1.2 s. idle() is called about every 20 ms
// meanwhile (for the keys, the motion sensor); if it returns true, the test
// stops there, with the load off at once, and is thrown away. Returns false
// at once, with the load left off, during a recording. Returns true
// and fills in level_mv, dip_mv, spread_mv, readings and disturbed of *out
// once a whole test has run (disturbed when a half got fewer than
// LOAD_TEST_MIN_READINGS); start_ms and screen_on are the caller's.
bool load_test_run(BatteryTest* out, bool (*idle)(void));

// A reading with no extra load: the mean of `readings` readings 1 ms apart,
// in mV. NAN, with nothing read, during a recording.
float load_test_level(int readings);

// A quick reading with no extra load (32 ms), in mV. NAN during a recording.
float load_test_quick_level(void);
