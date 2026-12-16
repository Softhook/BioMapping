#pragma once

// Pure-C decoder for the Cardputer ADV's TCA8418 keypad matrix controller.
// Maps raw TCA8418 FIFO events (7x8 physical matrix) onto the Cardputer's
// 4x14 keyboard layout, tracks currently held keys without heap allocation,
// and reports the exact key from the most recent press event.
// Plain C so the host test suite can verify it directly.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TCA8418_MAX_HELD 16
// How many key events the chip can keep waiting. Any more are lost.
#define TCA8418_FIFO_EVENTS 10

typedef struct {
    // Currently held keys, packed as (row << 4) | col, in press order.
    uint8_t held[TCA8418_MAX_HELD];
    uint8_t held_count;

    // Currently held snapshot (recomputed on every event).
    bool    tab;
    bool    fn;
    bool    shift;
    bool    ctrl;
    bool    opt;
    bool    alt;
    bool    del;
    bool    enter;
    bool    space;
    char    word[TCA8418_MAX_HELD];
    uint8_t word_len;

    // Edge state from the most recent tca8418_apply_event() call.
    bool just_pressed;
    bool pressed_enter;
    bool pressed_del;
    bool pressed_tab;
    char pressed_char;

    // The chip's queue was full, so a press or release may have been lost.
    bool maybe_lost;
} Tca8418Keys;

// Resets all held and edge state.
void tca8418_keys_init(Tca8418Keys* st);

// Clears only the per-poll edge fields (just_pressed / pressed_*).
void tca8418_keys_clear_edge(Tca8418Keys* st);

// Applies one raw byte read from TCA8418 REG_KEY_EVENT_A (0x04).
// Bit 7 = 1 is press, bit 7 = 0 is release; bits 6:0 are 1..80 for matrix
// keys (0 = FIFO empty, >80 = GPIO events, ignored).
// The chip never repeats a held key, so a press of a key that already counts
// as held means its release was lost: it is a new press.
// Returns true if the event was a valid matrix key press or release.
bool tca8418_keys_apply_event(Tca8418Keys* st, uint8_t raw_event);

// Call after each event read, with how many are still waiting in the chip.
// If the queue had filled up, a release may be among the lost events, and
// that key would look held for good. So once the queue is empty again, every
// key counts as up (the press just read, if any, still counts as a press).
void tca8418_keys_events_left(Tca8418Keys* st, uint8_t left);

#ifdef __cplusplus
}
#endif
