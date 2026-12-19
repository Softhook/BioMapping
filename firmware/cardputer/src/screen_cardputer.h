#pragma once

// The recording screen on the Cardputer: supplies the ScreenDraw calls
// (core/biomap_screen.h) that stretch the 128 × 64 layout onto the
// Cardputer's 240 × 135 colour display, its own smooth GSR graph, colour for
// the recording mark and "REC STOPPED" banner, and the Cardputer's
// strip saying a recording is armed and waiting for the GPS. With Large
// Interface on, GPS + GSR and GSR Only have big screens of their own:
// GPS + GSR shows only whether it is recording, the time recorded and the
// GPS; GSR Only keeps its graph under bigger text.

#include <M5Cardputer.h>

void screen_cardputer_draw_session(M5Canvas& canvas);

// The hold-to-stop strip along the bottom, over the session screen
// (hold_to_stop.h): a bar filling while a stop key is held, or the "Hold
// to stop" hint after a tap. `live_stream`: only Esc stops there, so the
// hint names only Esc. Draws nothing when neither is showing.
void screen_cardputer_draw_hold(M5Canvas& canvas, bool holding, float progress, bool hint,
                                bool live_stream);
