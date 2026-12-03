#pragma once

// The Bio Mapping board's GPS (SAM-M10Q) on the EXT header's serial pins.
// It starts listening at power-on, so by the time the test reaches its GPS
// steps the module has had a few minutes to find satellites.
//
// gps_poll() on every loop pass, gps_second() once a second.

#include <stdint.h>

struct GpsStatus {
    bool     locked = false;    // valid NMEA arriving at the current speed
    bool     ever_locked = false;  // valid NMEA has arrived at some point since start-up
    uint32_t locked_ms = 0;     // millis() when the current speed was found
    // The GPS has answered a command (UBX ACK or NAK) since start-up, which
    // proves the wire from the Cardputer (G13) to the GPS's RX works. Valid
    // NMEA only proves the wire back.
    bool     replied = false;
    uint32_t baud = 0;
    // The last full second.
    uint32_t bytes_per_s = 0, good_per_s = 0, bad_per_s = 0;
    int      fix = -1;          // GGA fix quality, -1 = no GGA yet
    int      used = -1;         // satellites used in the fix (GGA)
    float    hdop = 0.0f;       // NAN until a GGA with HDOP
    char     utc[9] = "--:--:--";
    char     date_time[20] = "";   // "2026-12-03 14:05:22" (UTC) from the last RMC with a date, "" = none yet
    uint32_t date_time_ms = 0;     // millis() when date_time arrived
    bool     gsv_seen = false;
    int      in_view = 0;       // satellites the module knows are up
    int      heard = 0;         // satellites it hears (with a signal)
    int      best_cno = 0;      // strongest signal, dB-Hz
    float    top4_cno = 0.0f;   // mean of the four strongest, NAN if fewer than four
    uint32_t ttff_s = 0;        // seconds from start-up to the first fix, 0 = none yet
};

const GpsStatus& gps_status(void);

void gps_begin(void);
void gps_poll(void);
void gps_second(void);
