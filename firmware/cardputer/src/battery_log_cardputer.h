#pragma once

// Battery Log (Options > Battery Log): writes every battery test to
// /biomapping/battery_NNNN.csv on the SD card, one file per power-on, for
// building each Cardputer's own battery curves. Kept separate from
// battery_cardputer.cpp so the scheduling and start-up view stay small.
//
// The file is open only while the menu shows: Wi-Fi Files can delete files,
// and a recording has the card to itself. Back on the menu it carries on in
// the same file, or starts a new one if that has gone.
//
// Everything here runs on the main loop.

#include <stdbool.h>
#include <stdint.h>

#include "battery_rules.h"

struct BatteryLogTiming {
    uint32_t cycle_ms;
    uint32_t fast_cycle_ms;
    uint32_t watch_pause_ms;
};

// Sets up the log with the saved enabled state and the start-up context
// written into the file header. Call once at start-up.
void battery_log_begin(bool enabled, int boot_last_mv, bool boot_forgot,
                       const BatteryLogTiming& timing);

// Writes one completed test row if logging is enabled, opening (or
// reopening) the file on the SD card as needed.
void battery_log_write(uint32_t cycle, const BatteryRules& rules,
                       const BatteryTest& test, bool used, const char* why);

// Closes the open file when leaving the quiet menu screens.
void battery_log_close(void);

// Current enabled state; turning it off closes the current file so turning
// it on again later starts a new one.
bool battery_log_enabled(void);
void battery_log_set_enabled(bool on);
