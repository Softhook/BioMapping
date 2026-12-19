#pragma once

// The recording session on the Cardputer: allocating and freeing the
// modules, the device functions the shared session (core/biomap_session.c)
// calls, and feeding it keys and the 10 Hz tick from the main loop.
//
// Everything here runs on the main loop. The GSR sensor has its own thread
// (gsr_cardputer.cpp); GPS bytes are parsed on the main loop
// (gps_cardputer.cpp).

#include "biomap_screen.h"
#include "biomap_session.h"
#include "sd_logger.h"

// The session and what the screen shows besides it.
struct CardputerSession {
    SessionCore core;
    SdLogger*   logger = nullptr;
    ScreenCache screen;
    bool        bt_active = false;
    bool        open = false;  // between session_cardputer_begin() and _end()
    uint32_t    last_graph_tick_ms = 0;  // when the graph last took a tick; drives the smooth scroll
    int32_t     recording_utc_offset_s = 0;  // UTC offset at recording start, kept for stop
};

extern CardputerSession g_session;

// Starts a session in `mode`: the modules, then the session itself.
void session_cardputer_begin(BioMapMode mode);

// Call every pass of the main loop, with or without a session. Parses
// GPS bytes, sets the clock from GPS time, and runs the 10 Hz tick when it
// is due. Once Back has finished the session, it closes any recording
// still open and frees the modules. Returns true when the screen should
// be redrawn.
bool session_cardputer_poll(void);

// True while a session is showing: begun, and Back not yet pressed.
bool session_cardputer_running(void);

// One of the six buttons. Returns true when the screen should be redrawn.
// In a GPS mode, OK before the GPS is ready arms a recording, which then
// starts by itself, or cancels an armed one (armed_start.h).
bool session_cardputer_key(SessionKey key);

// True while an armed recording waits for the GPS.
bool session_cardputer_armed(void);

// Closes the session as Back does, but with no sound: before the
// Cardputer goes to sleep (sleep_cardputer.h), when nobody is there.
void session_cardputer_close_quietly(void);

// The session lock, for the screen (see core/biomap_session.h).
void session_cardputer_lock(void);
void session_cardputer_unlock(void);
