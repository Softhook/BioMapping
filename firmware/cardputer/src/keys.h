#pragma once

// Direct TCA8418 keyboard driver for the Cardputer ADV, plus USB Serial key
// input and the Flipper's six-button mapping: the characters in key_map.h,
// Enter for OK, Del for Back, and the G0 button on the top edge as OK.
//
// M5Cardputer.Keyboard is disabled (M5Cardputer.begin(cfg, false)) so its
// interrupt-based reader never runs or races on G11. Instead, keys_update()
// checks the G11 level directly on the main loop and reads the TCA8418 over
// M5.In_I2C (same bus and thread as motion_cardputer.cpp).

#include <M5Cardputer.h>
#include <driver/gpio.h>

#include "biomap_session.h"
#include "tca8418_keys.h"

// Initialises the TCA8418 over M5.In_I2C (0x34) and configures G11 and G0 as
// inputs. Call once at start-up after M5Cardputer.begin(cfg, false).
bool keys_begin(void);

// Polls the debounced G0 button and at most one pending TCA8418 FIFO event
// when G11 is low (zero I2C traffic when idle). Call once per loop pass.
void keys_update(void);

// Current decoded keyboard state (valid until the next keys_update()).
const Tca8418Keys* keys_state(void);

// True while one or more keys on the keyboard matrix are held down.
bool keys_is_pressed(void);

// True if the most recent keys_update() popped a fresh key-press event.
bool keys_just_pressed(void);

// True while the top-edge G0 button is held down (debounced).
bool keys_g0_pressed(void);

// True if the most recent keys_update() saw a fresh debounced G0 press.
bool keys_g0_just_pressed(void);

// The button for the key just pressed in `st`, or false if it isn't one of
// the six.
bool keys_to_session(const Tca8418Keys* st, SessionKey* out);

// Whether a key for button `key` is down right now: in the held keyboard
// state (Enter for OK; Del, ` or ~ for Back; the arrow characters for the
// arrows), or the G0 button for OK. For timing a long press (hold_to_stop.h).
bool keys_session_key_down(SessionKey key);

// True while a key is waiting to be read, from the keyboard (G11 held low),
// the G0 button or over USB, without consuming it: the main loop still gets
// it. Something that blocks the main loop for a while (a battery test,
// battery_cardputer.cpp) can stop early and leave the key to the menu.
bool keys_waiting(void);

// Before deep sleep (sleep_cardputer.h): throws away any key events still
// in the keyboard chip and clears its interrupt, so that its G11 line goes
// high and the next key pulls it low again to wake the Cardputer.
void keys_clear_for_sleep(void);

// The pin the keyboard chip pulls low when a key is pressed.
gpio_num_t keys_int_pin(void);

// The G0 button's pin (low while pressed).
gpio_num_t keys_g0_pin(void);

// Reads the next character from USB Serial, folding "\r\n" into a single '\r'
// so Enter from any serial terminal counts once across all callers.
bool keys_serial_read_char(int* out_ch);

// Polls keys_update() + USB Serial during a blocking transfer (Wi-Fi Files
// streaming) and returns true if Back / Esc was pressed.
bool keys_poll_back_escape(void);

// Polls keys_update() and returns true on a fresh keyboard press (ignoring any
// key already held when *prev_kb_pressed was initialised) or a fresh G0 press.
// Used by start-up screens (splash animation and battery view) for skip detection.
bool keys_poll_fresh_press(bool* prev_kb_pressed);

// After a start-up screen (animation or battery view) finishes: if it was
// skipped with a key or G0, waits briefly for that key to be released, then
// clears the edge state so a still-held key never triggers a menu item.
void keys_drain_skip(bool skipped);
