#pragma once

// The screen's brightness, decided in one place (save core_fatal(), which
// always lights the red stop screen):
//   - off while the Cardputer lies face down (orientation.h). On a walk it
//     is carried that way, GPS to the sky, so nobody can see the screen,
//     and the light and the drawing only cost battery;
//   - off once the menu has been left alone for a while
//     (battery_cardputer.cpp decides when), until a key, turning it face
//     up, or a new battery answer. Charging overnight, the screen would
//     otherwise stay lit all night. Face down always wins: nothing lights
//     the screen face down;
//   - full while Wi-Fi Files shows its QR codes, which phone cameras need
//     bright;
//   - otherwise the Options > Backlight setting.
// While the screen is off its own chip sleeps too, and the main loop doesn't
// draw. Turned back over, the screen comes on with what is happening now
// (within 0.13 s: the chip has timing rules, see the .cpp).
//
// Everything here runs on the main loop.

// Sets the brightness the rules above give now. Call after anything they
// depend on changes: the setting, or Wi-Fi Files starting or stopping.
void backlight_cardputer_apply(void);

// Call every pass of the main loop, after motion_cardputer_poll(): follows
// the Cardputer being turned over. Returns true when the screen has just
// come back on, so it is redrawn at once.
bool backlight_cardputer_poll(void);

// True while the screen is off: face down, or the menu left alone.
bool backlight_cardputer_dark(void);

// True while the panel is mid-transition between dark and lit (waiting out
// ST7789V2 sleep/wake timing). Callers shouldn't start a blocking load test
// during this window.
bool backlight_cardputer_transitioning(void);

// Before deep sleep (sleep_cardputer.h): the light off and the screen's
// chip asleep now, waiting out its timing rule if it only just woke.
void backlight_cardputer_off_for_sleep(void);

// The menu's screen timeout: off = true turns the screen off (at the next
// backlight_cardputer_poll()), false lets it come back on unless face down.
void backlight_cardputer_set_menu_off(bool off);
bool backlight_cardputer_menu_off(void);
