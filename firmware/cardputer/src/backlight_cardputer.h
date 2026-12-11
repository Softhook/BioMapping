#pragma once

// The screen's brightness, decided in one place (save core_fatal(), which
// always lights the red stop screen):
//   - off while the Cardputer lies face down (orientation.h). On a walk it
//     is carried that way, GPS to the sky, so nobody can see the screen,
//     and the light and the drawing only cost battery;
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

// True while the screen is off because the Cardputer is face down.
bool backlight_cardputer_dark(void);
