#pragma once

// The battery in the main firmware: running on its battery, charging, full,
// or plugged in with the switch off. battery_rules.h turns each test into an
// answer (shared with the battery logger, ../../cardputer_battery),
// load_test.h is the test itself and battery_icon.h the pictures. This file
// decides when tests run and what is done with the answers. The tests
// behind it are in docs/findings/cardputer_charge_detection_2026_12_11.md.
//
// Tests run only on the menu screens where nothing else is running (the main
// menu, Options and the GSR Calibration menu: the GSR sensor is off there).
// A test switches about 40 mA on and off every 100 ms, the GSR's own rhythm,
// so it is kept well away from it. During a recording, Live Stream, GSR
// Audio, Wi-Fi Files or the calibration wizard no tests run; back on the
// menu the check starts again (battery_rules_restart()). Each test runs at
// 240 MHz, and stops the moment a key is pressed, leaving the key for the
// menu.
//
// The first tests run at start-up, while the animation plays
// (splash_cardputer.h), so the answer is usually in when it ends. Not while
// the animation's bells ring: the speaker's current would spoil the
// reading. With Options > Sound on, they start once its opening chime has
// died away, about 2 s in. A test cut off by the animation ending (a key,
// or its end) is thrown away, and the big battery view runs the next one
// at once.
//
// It also:
//   - shows the big battery view after the start-up animation;
//   - turns the screen off once the menu has been left alone for a while,
//     as the battery logger does (backlight_cardputer.h);
//   - remembers the battery level last seen with the switch on, in the
//     chip's own memory (NVS), so that plugging in with the switch off can
//     say "Turn on" after a walk;
//   - with Options > Battery Log on, writes every test (at start-up and on
//     the menu) to /biomapping/battery_NNNN.csv on the SD card, in the
//     battery logger's columns.
//
// Everything here runs on the main loop.

#include <M5Cardputer.h>

// Sets up the test, the remembered level and the Battery Log setting. Call
// once at start-up, after the SD card is mounted.
void battery_cardputer_begin(void);

// At start-up, between the animation's frames (a SplashWork,
// splash_cardputer.h): runs a test when one is due and `quiet` is true, as
// on the menu (the first at once, then one every 1.5 s until there is an
// answer). Meanwhile the test calls `frame` every 20 ms, and stops if it
// returns true.
void battery_cardputer_during_splash(bool quiet, bool (*frame)(void));

// The start-up view, after the animation: a big battery, tests going on
// until the first answer, then the answer for a few seconds (at most 8 s
// in all, or until a key or G0).
void battery_cardputer_start_view(M5Canvas& canvas);

// Call every pass of the main loop. `on_menu`: one of the menu screens
// above is showing and no session is open. `idle` is called about every
// 20 ms while a test holds up the loop (the motion sensor, the status
// line). Runs a test when one is due and turns the screen off when the menu
// has been left alone. Returns true when the menu should be redrawn (once a
// second for the clock and the battery, more often while the charging
// picture moves).
bool battery_cardputer_poll(bool on_menu, void (*idle)(void));

// A key was pressed (keyboard or USB). Returns true if the screen was off
// because the menu had been left alone: it comes back on, and a key from
// the keyboard should then do nothing else.
bool battery_cardputer_key(void);

// A recording has just stopped: remembers the battery level (a 128 ms
// reading), if the switch is known to be on, so switching off straight
// after a walk still leaves it (not during the recording: writing to the
// chip's memory briefly pauses the processor). The percentage is brought
// up to date too. The reading is taken while the Cardputer still works,
// so it is a little low; BATTERY_LOW_BEFORE_MV leaves room for that.
void battery_cardputer_recording_ended(void);

// The battery at the right of the menu's header bar, whose middle is at
// y_mid. Returns the x where its text starts.
int battery_cardputer_draw_header(M5Canvas& canvas, int y_mid);

// The battery percentage (M5Stack's straight line, 3.30-4.10 V) from the
// last test that counted, or from a 128 ms reading taken on coming back to
// the menu or at the end of a recording with the switch known to be on,
// whichever is newer; -1 before the first.
int battery_cardputer_pct(void);

// For the status line: the answer's name (checking, battery, charging,
// full, full_or_switch_off, switch_off) and the last counted level in mV
// (NAN before the first).
const char* battery_cardputer_state_name(void);
float battery_cardputer_level_mv(void);

// Options > Battery Log, kept in the chip's memory.
bool battery_cardputer_logging(void);
void battery_cardputer_set_logging(bool on);
