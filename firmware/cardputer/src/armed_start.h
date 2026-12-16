#pragma once

// Starting a GPS recording: Enter arms it, the GPS lock starts it.
// Plain C with no Arduino code, so the host tests can run it
// (tests/test_cardputer_rules.c); session_cardputer.cpp feeds it and plays
// and starts what it says.
//
// The device is carried face down, so nobody sees the GPS lock on. Enter
// pressed before then doesn't start a recording: it arms one, and a strip on
// the screen says so. When the GPS is ready, the fanfare plays and the
// recording starts by itself. Enter again while armed cancels it.
//
// "Ready" means a position and a known time, so every recording opens with
// both, and its file name and start time are right. With the GPS already
// ready, Enter starts the recording at once.
//
// The fanfare also plays once per visit to the screen with nothing armed, so
// a walker who hasn't pressed Enter knows they can. With a recording armed
// it always plays, even when it has been heard before on this visit.

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

// All zeros on opening the screen.
typedef struct {
    bool armed;         // Enter was pressed; waiting for the GPS
    bool fanfare_done;  // played on this visit, or a recording has started
} ArmedStart;

typedef enum {
    ArmedStartNow,        // the GPS is ready: start recording now
    ArmedStartArmed,      // armed: wait for the GPS
    ArmedStartCancelled,  // was armed, now isn't
} ArmedStartKey;

typedef enum {
    ArmedStartNothing,
    ArmedStartFanfare,           // play the fanfare
    ArmedStartFanfareAndRecord,  // play the fanfare, then start recording
} ArmedStartEvent;

// Enter was pressed with no recording running.
ArmedStartKey armed_start_enter(ArmedStart* a, bool ready);

// Call every pass of the main loop while the screen is open.
ArmedStartEvent armed_start_poll(ArmedStart* a, bool ready, bool recording);

#ifdef __cplusplus
}
#endif
