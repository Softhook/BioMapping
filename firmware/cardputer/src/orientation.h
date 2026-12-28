#pragma once

// Which way up the Cardputer is: face up (screen to the sky), face down
// (screen to the ground, as it is carried on a walk, GPS to the sky) or
// tilted (on its edge, upright, or held at a slant to read). Plain C with
// no Arduino code, so the host tests can run it
// (tests/test_cardputer_motion.c); motion_cardputer.cpp feeds it the motion
// sensor's pull.
//
// Only the direction of the pull counts, not its size. Walking with the
// Cardputer flat, each step pushes it up and down: the pull grows and
// shrinks but keeps pointing the same way. The sensor's +z comes out of
// the screen, so the pull is along +z when face up and along -z when face
// down.
//
// Face up and face down are within about 49° of flat (ORIENTATION_FLAT).
// A new way up only counts once every reading has agreed with it for
// ORIENTATION_HOLD_MS, so a knock or a wobble never changes it. Both
// figures are the flip-to-record test firmware's
// (firmware/cardputer_audio/src/flip_recorder.h), which the device test
// also uses for its turn-over step.

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ORIENTATION_FLAT    0.65f  // share of the pull along z: cos 49°
#define ORIENTATION_HOLD_MS 300u

typedef enum {
    OrientationTilted,    // also the start, before anything is known
    OrientationFaceUp,
    OrientationFaceDown,
} OrientationSide;

typedef struct {
    OrientationSide side;      // the way up that counts
    OrientationSide pending;   // a different way up, waiting out the hold
    bool            timing;    // pending is being timed
    uint32_t        since_ms;  // when pending was first seen
} Orientation;

void orientation_init(Orientation* o);

// One reading of the pull along the sensor's x, y and z (any one unit) at
// now_ms. Returns true when `side` has just changed.
bool orientation_feed(Orientation* o, float x, float y, float z, uint32_t now_ms);

// "up", "down" or "tilted", for the USB status line.
const char* orientation_side_name(OrientationSide side);

#ifdef __cplusplus
}
#endif
