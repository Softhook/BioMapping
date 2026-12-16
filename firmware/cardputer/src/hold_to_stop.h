#pragma once

// Stopping a recording from the Cardputer's keyboard takes a long press.
// Plain C with no Arduino code, so the host tests can run it
// (tests/test_cardputer_rules.c); main.cpp feeds it the keys and draws
// what it says.
//
// The device is carried face down, so the keyboard is against a hand or a
// body, and a single tap must not end a walk. While a recording runs,
// Enter (or the G0 button), Del and ` have to be held for HOLD_TO_STOP_MS
// to stop it; a bar fills on the screen meanwhile. Letting go early stops
// nothing and shows a "Hold to stop" hint for HOLD_TO_STOP_HINT_MS.
//
// The key has to be seen still down once the time is up. After a long
// pause in the main loop, the let-go that happened during it is read
// first, so a tap followed by a pause never counts as a hold.
//
// Once a hold has stopped the recording (or the recording stopped some
// other way while the key was down), every key is ignored until all of
// them are up. The key reader reports the whole set of keys down, so
// without this a hand still on Enter would start a new recording the
// moment another key moved.
//
// While the Cardputer is face down (orientation.h), the screen is off and
// the keyboard does nothing at all: new presses are ignored, any hold in
// progress is dropped without a hint, and a key held while face down keeps
// the keyboard quiet after turning over until all keys are up.
//
// Live Stream has no file, but the visualiser on the phone or computer is
// recording what it sends, so Back (which ends the stream) needs the same
// hold there, connected or not. OK does nothing in Live Stream.
//
// Only the keyboard is gated here. Keys typed over the USB cable (a serial
// monitor, tools/hw_test.py) still act at once, face down or not: a cable
// can't be pressed by accident, and a serial monitor can't hold a key.
// With no recording running and the screen up, a tap still starts one or
// leaves the screen.

#include <stdbool.h>
#include <stdint.h>

#include "biomap_session.h"  // SessionKey (core/)

#ifdef __cplusplus
extern "C" {
#endif

#define HOLD_TO_STOP_MS      2000u
#define HOLD_TO_STOP_HINT_MS 1500u

typedef struct {
    bool       holding;        // a stop key is down and being timed
    SessionKey key;            // which one (still set after HoldDone)
    uint32_t   since_ms;       // when it went down
    bool       hint;           // the "Hold to stop" hint is showing
    uint32_t   hint_since_ms;  // when the hint came up
    bool       wait_release;   // ignore every key until all are up
    bool       face_down;      // carried face down: keyboard does nothing
} HoldToStop;

typedef enum {
    HoldIdle,       // nothing going on
    HoldWaiting,    // still held, not long enough yet
    HoldDone,       // held long enough: stop the recording with h->key now
    HoldLetGo,      // let go too early: nothing stopped, the hint is up
    HoldHintEnded,  // the hint has just gone
} HoldEvent;

// Whether `key`, pressed on the keyboard, has to be held: OK or Back while
// a recording runs, or Back in Live Stream.
bool hold_to_stop_needed(SessionKey key, bool live_stream, bool recording);

// A stop key has just gone down. Clears any hint.
void hold_to_stop_press(HoldToStop* h, SessionKey key, uint32_t now_ms);

// Call every pass of the main loop. `still_down`: whether the key passed
// to hold_to_stop_press() is still down (ignored when not holding).
HoldEvent hold_to_stop_poll(HoldToStop* h, bool still_down, uint32_t now_ms);

// Stops timing without a hint: the recording stopped some other way.
// Keys stay ignored until all are up, as after HoldDone.
void hold_to_stop_cancel(HoldToStop* h);

// Call every pass with whether any key is down and whether the Cardputer
// is face down; drops any hold when turned face down, and clears the wait
// once every key is up.
void hold_to_stop_keys(HoldToStop* h, bool any_down, bool face_down);

// Whether a newly pressed key should be ignored: the Cardputer is face
// down, a stop key is being held, or keys held during either haven't all
// been let go yet.
bool hold_to_stop_blocks_keys(const HoldToStop* h);

// How far the hold has got, 0 to 1 (0 when not holding).
float hold_to_stop_progress(const HoldToStop* h, uint32_t now_ms);

// Whether the "Hold to stop" hint is showing.
bool hold_to_stop_hint_shown(const HoldToStop* h, uint32_t now_ms);

#ifdef __cplusplus
}
#endif
