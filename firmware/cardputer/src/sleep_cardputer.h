#pragma once

// Deep sleep for a Cardputer left switched on and forgotten.
//
// On its battery, after an hour with no key press on a screen that may
// sleep (the menu, or a session that isn't recording or sending to a
// phone: main.cpp; battery_cardputer_sleep_due()), the Cardputer puts the
// GPS, motion sensor, sound chip and screen to sleep and goes into deep
// sleep. Any key wakes it (the keyboard chip pulls G11 low), so does the G0
// button, and so does switching it off and on: each way it starts up from
// the beginning, as at power-on.
//
// Asleep, four wires are held where they were: the line to the GPS (G13)
// high, so the sleeping GPS isn't woken by it floating low; the SD card's
// select line high, so the card stays idle; the backlight (G38) and the IR
// LED (G44) low, so neither glows.

#include <stdint.h>

// First thing in setup(), before anything uses those wires or the two
// wake pins: lets go of them after a wake from deep sleep (harmless after
// a power-on).
void sleep_cardputer_release_pins(void);

// After a wake from deep sleep, logs what woke it. At the end of setup():
// the start-up animation gives a computer time to find the USB port again.
void sleep_cardputer_log_wake(void);

// Puts everything to sleep and goes into deep sleep; does not return. A key
// or G0 wakes it, and so does wake_after_ms if it isn't 0 (for the USB
// test).
void sleep_cardputer_now(uint32_t wake_after_ms);
