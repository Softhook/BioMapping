#pragma once

// Animated start-up screen for Bio Mapping 2 on the Cardputer ADV (240 x 135):
// one continuous zoom from outer space to the 3D Earth, down into London,
// into a person's body, where the Bio Mapping 2 square-wave symbol traces
// and grows into the title. A short bell chime plays as it starts (only
// when Options > Sound is on).
//
// It plays while the GPS module is woken and its backup RTC is polled at
// power-up, and the first battery tests run (battery_cardputer.h). Any key
// or G0 skips it; a press before GPS start-up finishes takes effect once it
// is done. Nothing stays in RAM once it returns.

#include <M5Cardputer.h>

// Work done while the animation plays, called between its frames. `quiet`
// is true when no bell is ringing or still to come and the animation isn't
// ending. Work that takes longer than a frame calls `frame` every 20 ms or
// so meanwhile: it draws the next frame when one is due, and returns true
// once the animation is ending (a key, or its end), when the work should
// stop.
typedef void (*SplashWork)(bool quiet, bool (*frame)(void));

// Plays the start-up animation on `canvas`. If `is_background_done` is
// non-null, the animation holds on its last frame until it returns true.
// `work` may be nullptr.
void splash_cardputer_play(M5Canvas& canvas,
                           bool (*is_background_done)(void),
                           bool sound_enabled,
                           SplashWork work);
