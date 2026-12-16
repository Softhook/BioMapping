#pragma once

// Debounce for a single push button read straight from a pin (G0, keys.cpp).
// Plain C with no Arduino code, so the host tests can run it
// (tests/test_cardputer_rules.c).
//
// A change counts once the pin has read the same for BUTTON_DEBOUNCE_MS.
// After a longer gap between polls (the main loop was busy drawing or
// playing a sound) it counts at once: any bounce is long over, and waiting
// for a second look would miss a quick tap, or leave the button looking held
// after it was let go during the gap. M5Unified's buttons work the same way.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define BUTTON_DEBOUNCE_MS 10u

typedef struct {
    bool     raw;           // the pin at the last poll (true = down)
    bool     pressed;       // debounced state
    bool     just_pressed;  // `pressed` went from up to down on the last poll
    uint32_t changed_ms;    // when `raw` last changed
    uint32_t polled_ms;     // when it was last polled
} ButtonDebounce;

// Starts from the button's present state, so one already held down at
// start-up doesn't count as a press.
void button_debounce_init(ButtonDebounce* b, bool down, uint32_t now_ms);

// Call every pass of the main loop with whether the button is down.
void button_debounce_poll(ButtonDebounce* b, bool down, uint32_t now_ms);

#ifdef __cplusplus
}
#endif
