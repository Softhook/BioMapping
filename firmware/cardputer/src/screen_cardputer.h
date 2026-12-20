#pragma once

// The recording screen on the Cardputer. GPS + GSR and GSR Only, normal and
// Large Interface, are drawn here, with every position and size from the
// layout editor's file (screen_layout.h, layout/README.md): the normal
// screens show the graph under a line with the reading and the time, the
// Large Interface's GPS + GSR shows only whether it is recording, the time
// recorded and the GPS, and its GSR Only keeps the graph under bigger
// text. Live Stream and Diagnostics come from the shared 128 × 64 screens
// (core/biomap_screen.h), stretched to the 240 × 135 display.

#include <M5Cardputer.h>

void screen_cardputer_draw_session(M5Canvas& canvas);

// The hold-to-stop strip along the bottom, over the session screen
// (hold_to_stop.h): a bar filling while a stop key is held, or the "Hold
// to stop" hint after a tap. `live_stream`: only Esc stops there, so the
// hint names only Esc. Draws nothing when neither is showing.
void screen_cardputer_draw_hold(M5Canvas& canvas, bool holding, float progress, bool hint,
                                bool live_stream);
