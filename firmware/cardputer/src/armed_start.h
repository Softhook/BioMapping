#pragma once

// Starting a GPS recording: Enter arms it, the GPS being ready starts it.
// Plain C with no Arduino code, so the host tests can run it
// (tests/test_cardputer_rules.c); session_cardputer.cpp feeds it and plays
// and starts what it says.
//
// The device is carried face down, so nobody sees the GPS lock on. Enter
// pressed before then doesn't start a recording: it arms one, and a strip on
// the screen says so. When the GPS is ready, the fanfare plays and the
// recording starts by itself. Enter again while armed cancels it.
//
// "Ready" means a known time and a position that has settled, so every
// recording opens with both, and its file name and start time are right.
// The first positions after a lock are the module's worst: in recordings
// begun before the lock, often 16 to 86 m off by its own figure (hAcc), and
// nearly always down to 10 m within 10 s. So a lock counts once hAcc is down to
// ARMED_START_HACC_M, or after ARMED_START_SETTLE_MS of lock whatever it
// says, so that a poor spot delays a walk but never stops it. With the GPS
// already ready, Enter starts the recording at once.
//
// The fanfare also plays once per visit to the screen with nothing armed, so
// a walker who hasn't pressed Enter knows they can. With a recording armed
// it always plays, even when it has been heard before on this visit.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ARMED_START_HACC_M    10.0f
#define ARMED_START_SETTLE_MS 10000u

// All zeros on opening the screen.
typedef struct {
    bool armed;         // Enter was pressed; waiting for the GPS
    bool fanfare_done;  // played on this visit, or a recording has started
    bool locked;        // the GPS had a lock at the last look
    uint32_t locked_ms; // when that lock began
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

// Whether the GPS is ready. `locked`: it has a position, and the time is
// known. hacc_m is the module's own accuracy figure, GPS_UNKNOWN_DOP (99.9)
// when it hasn't given one. Call every pass of the main loop while the
// screen is open, so the time since the lock is right.
bool armed_start_gps_ready(ArmedStart* a, bool locked, float hacc_m, uint32_t now_ms);

// Enter was pressed with no recording running.
ArmedStartKey armed_start_enter(ArmedStart* a, bool ready);

// Call every pass of the main loop while the screen is open.
ArmedStartEvent armed_start_poll(ArmedStart* a, bool ready, bool recording);

#ifdef __cplusplus
}
#endif
