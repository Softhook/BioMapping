#pragma once

// The motion sensor's readings, added up for each recording row: bytes
// from the BMI270's FIFO in, the six row averages (MotionRow,
// core/biomap_types.h) out. Plain C with no Arduino code, so the host
// tests can run it (tests/test_cardputer_rules.c); motion_cardputer.cpp
// reads the bytes off the sensor.
//
// The FIFO is set up without headers, with both sensors at the same rate.
// Each frame is the gyroscope's x, y, z, then the accelerometer's, as
// little-endian 16-bit counts. When one of them has no new reading for a
// frame, its six bytes are a marker instead, and that part is left out
// (read as numbers it would be about +16 g or +2000 °/s).

#include <stdint.h>

#include "biomap_types.h"  // MotionRow (core/)

#ifdef __cplusplus
extern "C" {
#endif

#define MOTION_FRAME_BYTES 12

// The ranges motion_cardputer.cpp sets, and what one count is worth in
// each. The same as the motion logger's (firmware/cardputer_motion/), whose
// walk the six columns were chosen from (docs/motion_sensing.md): wide
// enough that a knock or a drop isn't cut off, still 0.5 mg and 0.06 °/s
// a count.
#define MOTION_ACC_RANGE_16G     0x03
#define MOTION_GYR_RANGE_2000DPS 0x00
#define MOTION_ACC_MG_PER_COUNT  (1000.0f / 2048.0f)
#define MOTION_GYR_DPS_PER_COUNT (2000.0f / 32768.0f)

typedef struct {
    int64_t  acc[3];  // sums of counts along x, y and z
    int64_t  gyr[3];
    uint32_t acc_n;   // readings in each
    uint32_t gyr_n;
} MotionSums;

// Adds one FIFO frame, leaving out a part that is a "no new reading"
// marker.
void motion_sums_add_frame(MotionSums* s, const uint8_t frame[MOTION_FRAME_BYTES]);

// Adds everything in `more` to `s`.
void motion_sums_add(MotionSums* s, const MotionSums* more);

// The gyroscope's x needs one correction (BMI270 datasheet §4.6.10,
// GYR_CAS): a little of the turning around z shows up in x. Each sensor
// stores how much, in 512ths of the z reading, as a 7-bit signed number;
// motion_cardputer.cpp reads it at start-up. This turns the stored byte
// (bits 6:0, bit 6 the sign) into that number, -64 to 63.
int8_t motion_gyr_cas_zx(uint8_t raw);

// The averages of everything added since the last take, in mg and °/s, NAN
// where nothing was, with the gyroscope's x corrected by `gyr_cas_zx`
// (above); then empties `s`.
void motion_sums_take(MotionSums* s, int8_t gyr_cas_zx, MotionRow* out);

#ifdef __cplusplus
}
#endif
