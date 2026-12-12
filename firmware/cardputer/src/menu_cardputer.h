#pragma once

// The Cardputer's colour menus (240 × 135): the main menu, Options and the
// GSR Calibration menu. The screens opened from them (the calibration
// wizard, Wi-Fi Files, GSR Audio) show inside the menus too; a recording
// session is the one thing that takes the screen over instead
// (session_cardputer.h). Everything runs on the main loop without
// blocking it, so the keyboard check and the GPS keep running on every pass.

#include <M5Cardputer.h>
#include "biomap_session.h"

// Initialises the menu state at start-up.
void menu_cardputer_begin(void);

// Handles one of the six buttons while no session is open. Returns true
// when the screen should be redrawn.
bool menu_cardputer_key(SessionKey key, M5Canvas& canvas);

// A typed character that is not one of the six buttons, from the keyboard
// or USB serial. Only GSR Audio uses any (gsr_audio_cardputer_char());
// everywhere else this returns false. Returns true when the screen should
// be redrawn.
bool menu_cardputer_char(int ch);

// Call once every pass of loop(). Drives the calibration wizard's ticks,
// the Wi-Fi Files web server and GSR Audio while they are open. Returns
// true when the screen should be redrawn.
bool menu_cardputer_poll(M5Canvas& canvas);

// Draws the current menu screen into `canvas`.
void menu_cardputer_draw(M5Canvas& canvas);

// True on the screens where nothing else is running: the main menu,
// Options and the GSR Calibration menu (not its wizard, nor Wi-Fi Files or
// GSR Audio). Only there do battery tests run (battery_cardputer.h).
bool menu_cardputer_quiet(void);
