#pragma once

// The Cardputer's keys as the Flipper's six buttons: the characters in
// key_map.h, plus Enter for OK and Del for Back (the bigger key, easier to
// find by feel than `). The G0 button on the top edge is OK as well
// (main.cpp).

#include <M5Cardputer.h>

#include "biomap_session.h"

// The button for the key just pressed, or false if the key isn't one of
// the six. `st` is M5Cardputer.Keyboard.keysState() after a change.
bool keys_to_session(const Keyboard_Class::KeysState& st, SessionKey* out);

// Whether a key for button `key` is down right now: in `st` (Enter for OK;
// Del, ` or ~ for Back; the arrow characters for the arrows), or the
// G0 button for OK. For timing a long press (hold_to_stop.h).
bool keys_session_key_down(const Keyboard_Class::KeysState& st, SessionKey key);

// Call once a loop pass, after M5Cardputer.update(). Restarts the keyboard
// if it has stopped (keys.cpp says why it can).
void keys_unstick_poll(void);

// True while a key is waiting to be read, from the keyboard (the ADV's
// keyboard chip holds G11 low while it has events), the G0 button or over
// USB, without reading it: the main loop still gets it. Something that
// blocks the main loop for a while (a battery test, battery_cardputer.cpp)
// can stop early and leave the key to the menu.
bool keys_waiting(void);

// Reads the next character from USB Serial, folding "\r\n" into a single '\r'
// so Enter from any serial terminal counts once across all callers.
bool keys_serial_read_char(int* out_ch);

// Polls M5Cardputer.update() + keys_unstick_poll() + USB Serial during a
// blocking transfer (Wi-Fi Files streaming) and returns true if Back / Esc
// was pressed.
bool keys_poll_back_escape(void);

// After a start-up screen (animation or battery view) finishes: if it was
// skipped with a key or G0, waits briefly for that key to be released, then
// syncs the keyboard's change state so a skip press never triggers a menu
// item in loop().
void keys_drain_skip(bool skipped);
