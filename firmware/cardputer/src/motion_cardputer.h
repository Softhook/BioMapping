#pragma once

// The Cardputer ADV's built-in motion sensor (BMI270). It gives two
// things: the six averages on every recording row (motion_sums.h) and
// which way up the Cardputer is (orientation.h), which turns the screen
// off face down (backlight_cardputer.h).
//
// Read straight from its registers, as the motion logger does
// (firmware/cardputer_motion/), not through M5.Imu. At every start-up
// M5Unified takes one reading as "lying still" and shifts every later
// reading by it, so a Cardputer handled while it starts would read wrong
// until the next restart (docs/motion_sensing.md). Here every recording
// gets the sensor's own factory values, plus the one correction Bosch asks
// for on the gyroscope's x (motion_sums.h), whose size the sensor stores.
//
// The sensor keeps its readings in its own memory (its 2 KB FIFO, about
// 0.85 s at 200 a second with M5Unified's standard BMI270 set-up file).
// The main loop empties it every MOTION_DRAIN_MS into a running sum, and
// right before each recording tick (motion_cardputer_drain_slice()), so each
// row takes every reading since the row before. After a short stall (under
// ~0.85 s), the buffered FIFO frames are sliced across the caught-up ticks;
// only if the FIFO overflowed do caught-up rows stay empty. The sensor shares
// the internal bus with the keyboard, and both are read only from the main
// loop, so they never wait for each other.
//
// Everything here runs on the main loop.

#include <stdint.h>

#include "biomap_types.h"  // MotionRow (core/)
#include "orientation.h"

#define MOTION_DRAIN_MS 20

// Finds the sensor and sets it up. Call once, after the start-up animation,
// so its FIFO starts empty when the main loop starts emptying it. Logs a
// warning and returns false if it isn't working: recordings then have no
// motion columns, and the screen stays on face down.
bool motion_cardputer_begin(void);

// True once motion_cardputer_begin() has set the sensor up.
bool motion_cardputer_ok(void);

// Call every pass of the main loop: empties the FIFO every MOTION_DRAIN_MS.
void motion_cardputer_poll(void);

// Empties the FIFO right now (keeping orientation and rate up to date) and
// discards the running row sums so row 0 of a new recording begins fresh.
void motion_cardputer_reset_row(void);

// Drains the slice of the FIFO belonging to tick k of `due` (k from 1).
// On a normal tick (due == 1) or the final caught-up tick (k == due), empties
// the whole FIFO up to now; on earlier caught-up ticks, drains that tick's
// share so each row gets its own 100 ms window.
void motion_cardputer_drain_slice(uint32_t due, uint32_t k);

// The averages since the last call, then starts new ones (the session's
// SessionPlatform.motion_take).
void motion_cardputer_take(MotionRow* out);

// Which way up the Cardputer is. Tilted until it is known, and always
// when the sensor isn't working.
OrientationSide motion_cardputer_side(void);

// Accelerometer readings in the last whole second (about 200), for the
// USB status line.
uint32_t motion_cardputer_rate(void);

// Before deep sleep (sleep_cardputer.h): switches the sensor's
// accelerometer and gyroscope off (about 1 mA at 200 a second) and puts it
// into suspend (3.5 uA), then reads both settings back and logs them. The
// sensor keeps its power, so it stays off until the next start-up.
void motion_cardputer_sleep(void);
