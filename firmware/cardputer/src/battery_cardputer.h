#pragma once

// The battery in the main firmware: running on its battery, charging, full,
// or plugged in with the switch off. battery_rules.h turns each test into an
// answer, load_test.h is the test itself and battery_icon.h the pictures.
// This file decides when tests run and what is done with the answers. The
// tests behind it are in docs/findings/cardputer_charge_detection_2026_12_11.md.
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
// The first tests run in the big battery view, after the start-up animation
// finishes, on a quiet screen (so display rendering doesn't disturb the
// readings).
//
// It also:
//   - shows the big battery view after the start-up animation;
//   - turns the screen off once the menu has been left alone for a while
//     (backlight_cardputer.h);
//   - remembers the battery level last seen with the switch on, in the
//     chip's own memory (NVS), so that plugging in with the switch off can
//     say "Turn on" after a walk;
//   - with Options > Battery Log on, writes every test (at start-up and on
//     the menu) to /biomapping/battery_NNNN.csv on the SD card, for building
//     each Cardputer's own battery curves.
//
// Everything here runs on the main loop.

#include <M5Cardputer.h>

#include "battery_rules.h"

// Sets up the test, the remembered level and the Battery Log setting. Call
// once at start-up, after the SD card is mounted.
void battery_cardputer_begin(void);

// The start-up view, after the animation: a big battery, running tests on a
// quiet screen until the first answer, then showing the answer for a few
// seconds (at most 8 s in all). The first check cannot be skipped.
void battery_cardputer_start_view(M5Canvas& canvas);

// Call every pass of the main loop. `on_menu`: one of the menu screens
// above is showing and no session is open. `can_test`: false when a screen
// redraw or backlight wake/sleep transition is already pending on this pass,
// so a 1.2 s load test never freezes a key response or screen wake. `idle`
// is called about every 20 ms while a test holds up the loop (the motion
// sensor, the status line). Runs a test when one is due and turns the screen
// off when the menu has been left alone. Returns true when the menu should be
// redrawn (once a second for the clock and the battery, more often while the
// charging picture moves).
bool battery_cardputer_poll(bool on_menu, bool can_test, void (*idle)(void));

// Left alone long enough, on its battery, to go to sleep
// (battery_rules_sleep_due())? "Left alone" counts from the last key, the
// return to the menu, the USB cable coming out, or may_sleep_since_ms: when
// the screen showing became one that may sleep (main.cpp decides which). So
// a phone dropping out of Live Stream, or a recording stopped by a card
// fault, starts a fresh hour. Turning it face up doesn't.
bool battery_cardputer_sleep_due(uint32_t may_sleep_since_ms);

// A key was pressed (keyboard or USB). Returns true if the screen is dark
// (menu timed out or still settling awake): wakes the screen, and a key from
// the keyboard should then do nothing else so it can't act blind.
bool battery_cardputer_key(void);

// A recording has just stopped: remembers the battery level (a 128 ms
// reading), if the switch is known to be on, so switching off straight
// after a walk still leaves it (not during the recording: writing to the
// chip's memory briefly pauses the processor). The percentage is brought
// up to date too. The reading is taken while the Cardputer still works,
// so it is a little low; BATTERY_LOW_BEFORE_MV leaves room for that.
void battery_cardputer_recording_ended(void);

// The battery at the right of the menu's header bar, whose middle is at
// y_mid; large for Large Interface's taller header. Returns the x where its
// text starts.
int battery_cardputer_draw_header(M5Canvas& canvas, int y_mid, bool large = false);

// The battery percentage (battery_pct(): a measured table) from the
// last test that counted, or from a 128 ms reading taken on coming back to
// the menu or at the end of a recording with the switch known to be on,
// whichever is newer; -1 before the first.
int battery_cardputer_pct(void);

// Before a recording starts (on the menu, and again as each recording
// starts): too low for one? See battery_rules_low_for_recording(). With no
// level yet, or in a session opened on USB power, it takes a 128 ms reading
// first.
bool battery_cardputer_low_for_recording(void);

// True on USB power. A computer is known at once, anywhere; a charger only
// on the menu, by its last test. The calibration wizard and the Resistor
// Test don't start then, as it makes the readings noisy.
bool battery_cardputer_on_usb(void);

// For the status line: the answer's name (checking, battery, charging,
// full, full_or_switch_off, switch_off) and the last counted level in mV
// (NAN before the first).
const char* battery_cardputer_state_name(void);
float battery_cardputer_level_mv(void);

// Options > Battery Log, kept in the chip's memory.
bool battery_cardputer_logging(void);
void battery_cardputer_set_logging(bool on);

// Options > Screen Timeout (menu only; recordings never time out), kept in
// the chip's memory.
ScreenTimeout battery_cardputer_screen_timeout(void);
void          battery_cardputer_set_screen_timeout(ScreenTimeout timeout);
